#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include "relay_proto.h"

// ============================================================================
// E-GMP Remote Climate Shared I-CAN (0x39B) Plan Emitter & Timing Helpers
//
// Zero ESP-IDF dependencies so both firmware/main/subsystems/remote_climate.cpp
// and host C++ unit tests compile and execute the exact same deterministic logic.
//
// Single emitter, two sinks (docs/relay_architecture.md §7.2):
//   - Local I-CAN:  emits directly to can_send() on each 40 ms tick
//   - Remote I-CAN: records RelayPlanEntry items for PLAN_INSTALL upload
// ============================================================================

static constexpr uint32_t CLIMATE_WAKE_FRAME_ID        = 0x4F1U;
static constexpr uint32_t CLIMATE_REQUEST_FRAME_ID     = 0x4A2U;
static constexpr uint32_t CLIMATE_OPCODE_FRAME_ID      = 0x0C7U;
static constexpr uint32_t CLIMATE_TMU_FRAME_ID         = 0x39BU;
static constexpr uint32_t CLIMATE_STATE_FRAME_ID       = 0x4DDU;
static constexpr uint32_t CLIMATE_HU_STATUS_FRAME_ID   = 0x4EBU;

// 40 ms base tick schedule (empirically verified E-GMP protocol)
static constexpr uint32_t CLIMATE_TICK_MS              = 40U;
static constexpr uint32_t CLIMATE_BURST_TICKS          = 3U;   // 120 ms (3x latch)
static constexpr uint32_t CLIMATE_WAKE_LEAD_TICKS      = 26U;  // ~1.04 s
static constexpr uint32_t CLIMATE_PREWAKE_TICKS        = 75U;  // 3.0 s of 0x4F1 00 C0
static constexpr uint32_t CLIMATE_SESSION_PERIOD_TICKS = 5U;   // 200 ms (5 Hz)
static constexpr uint32_t CLIMATE_KEEPALIVE_TICKS      = 25U;  // 1.0 s (1 Hz)
static constexpr uint32_t CLIMATE_SESSION_TICKS        = 170U; // ~6.8 s
static constexpr uint32_t CLIMATE_TRAILER_TICK         = CLIMATE_WAKE_LEAD_TICKS + 2U * CLIMATE_BURST_TICKS; // 32
static constexpr uint32_t CLIMATE_SESSION_TICK         = CLIMATE_TRAILER_TICK + CLIMATE_BURST_TICKS;         // 35
static constexpr uint32_t CLIMATE_SEQUENCE_TICKS       = CLIMATE_SESSION_TICK + CLIMATE_SESSION_TICKS;       // 205
static constexpr uint32_t CLIMATE_CLEAR_TICKS          = CLIMATE_SEQUENCE_TICKS + CLIMATE_BURST_TICKS;       // 208 (~8.32 s)

// Stop strobe window on I-CAN (in 40 ms ticks from 0x4F1 00 D0 burst):
// ticks < 26: 50 <sp> ... 03 10 (5 frames); ticks 26..35: 40 <sp> ... 03 14 (2 frames); ticks > 35: 40 <sp> ... 03 10
static constexpr uint32_t CLIMATE_STOP_STROBE_START    = CLIMATE_WAKE_LEAD_TICKS; // 26
static constexpr uint32_t CLIMATE_STOP_STROBE_END      = CLIMATE_SESSION_TICK;    // 35 (covers phase==3 ticks 28 & 33)

// Remote relay plan coordination timing constants (docs/relay_architecture.md §5.2, §7.2)
static constexpr uint16_t REMOTE_CLIMATE_PLAN_LEAD_FAST_MS    = 400U;     // Fallback if fast confirmed & params unknown
static constexpr uint16_t REMOTE_CLIMATE_PLAN_LEAD_SLOW_MS    = 800U;     // Fallback if warmup timed out & params unknown
static constexpr uint16_t REMOTE_CLIMATE_PLAN_LEAD_MIN_MS     = 250U;     // Floor on clean fast link (15 ms, latency 0)
static constexpr uint16_t REMOTE_CLIMATE_PLAN_LEAD_MAX_MS     = 1500U;    // Ceiling (within RELAY_MAX_LEAD_MS = 2000 ms)
static constexpr uint16_t REMOTE_CLIMATE_PLAN_LEAD_BASE_MS    = 160U;     // Decode + FreeRTOS + Wi-Fi/BLE coex safety margin
static constexpr uint16_t REMOTE_CLIMATE_PLAN_LEAD_ITVL_MULT  = 4U;       // 4x effective BLE interval (TX + ACK + retransmit)
static constexpr uint16_t REMOTE_CLIMATE_PLAN_RTT_HEADROOM_MS = 120U;     // Extra margin above 2x smoothed PLAN_ACK RTT
static constexpr uint16_t REMOTE_CLIMATE_PLAN_ACK_MARGIN_MS   = 50U;      // Wait up to lead_ms - 50 ms for PLAN_ACK
static constexpr uint32_t REMOTE_CLIMATE_FAST_WARMUP_MS       = 1500U;    // Max wait for RELAY_FAST confirmation
static constexpr uint16_t REMOTE_CLIMATE_FAST_MAX_ITVL_UNITS  = 24U;      // 24 * 1.25 ms = 30.0 ms
static constexpr int64_t  REMOTE_CLIMATE_PLAN_MAX_HALF_RTT_US = 200000LL; // Cap one-way shift at 200 ms

enum class ClimateCmd : uint8_t {
    NONE  = 0,
    START = 1,
    STOP  = 2,
};

struct IcanFrameSink {
    void (*emit)(uint32_t offset_ms, uint32_t can_id, const uint8_t data[8], void* ctx) = nullptr;
    void* ctx = nullptr;
};

// Total 40 ms ticks in one attempt of the sequence.
// - Awake START / STOP: 208 ticks (8.32 s)
// - Sleeping START (do_prewake): 75 + 3 + 208 = 286 ticks (11.44 s)
inline constexpr uint32_t remote_climate_total_ticks(ClimateCmd cmd, bool do_prewake) {
    if (cmd == ClimateCmd::START && do_prewake) {
        return CLIMATE_PREWAKE_TICKS + CLIMATE_BURST_TICKS + CLIMATE_CLEAR_TICKS;
    }
    return CLIMATE_CLEAR_TICKS;
}

// Convert a raw tick index into the standard post-wake schedule tick `t`.
// Returns false during the sleeping-car pre-wake preamble (raw_tick < 81).
inline constexpr bool remote_climate_raw_tick_to_schedule(ClimateCmd cmd,
                                                          uint32_t raw_tick,
                                                          bool do_prewake,
                                                          uint32_t& out_t) {
    if (cmd == ClimateCmd::START && do_prewake) {
        if (raw_tick < CLIMATE_PREWAKE_TICKS + 2U * CLIMATE_BURST_TICKS) {
            return false;
        }
        out_t = raw_tick - (CLIMATE_PREWAKE_TICKS + CLIMATE_BURST_TICKS);
        return true;
    }
    out_t = raw_tick;
    return true;
}

// Emit 0 or 1 I-CAN 0x39B frame for a given `raw_tick` (0..total_ticks-1).
// Guarantees byte-for-byte identical payloads and timestamps across local live TX
// and remote PLAN_INSTALL compilation.
inline void emit_ican_frames_for_tick(ClimateCmd cmd,
                                      uint32_t raw_tick,
                                      bool car_awake,
                                      bool do_prewake,
                                      uint8_t setpoint_raw,
                                      uint8_t& session_counter,
                                      const IcanFrameSink& sink,
                                      bool front_defrost = false) {
    if (!sink.emit) return;

    auto emit_tmu = [&](uint8_t b0, uint8_t sp, uint8_t tmu_class, uint8_t phase, bool defrost_on = false) {
        // D3[5:2] = 4-bit alive counter, D3[1:0] = TMU1_CF_TMU_DEFROSTCTR (1 = front defrost ON)
        const uint8_t d3 = static_cast<uint8_t>(session_counter | (defrost_on ? 0x01U : 0x00U));
        const uint8_t data[8] = {
            b0, sp, 0x00U, d3, 0x00U, tmu_class, phase, 0x00U
        };
        session_counter = static_cast<uint8_t>((session_counter + 4U) & 0x3FU);
        sink.emit(raw_tick * CLIMATE_TICK_MS, CLIMATE_TMU_FRAME_ID, data, sink.ctx);
    };

    // Sleeping-car pre-wake preamble: raw_tick 0..80
    if (cmd == ClimateCmd::START && do_prewake) {
        if (raw_tick < CLIMATE_PREWAKE_TICKS) {
            return;
        }
        const uint32_t since = raw_tick - CLIMATE_PREWAKE_TICKS;
        if (since < CLIMATE_BURST_TICKS) {
            if (since == 0U) {
                // I-CAN 0x39B opens idle with the setpoint alongside the F3 43 session envelope
                emit_tmu(0x00U, setpoint_raw, 0x00U, 0x00U);
            }
            return;
        }
        if (since < 2U * CLIMATE_BURST_TICKS) {
            return;
        }
    }

    uint32_t t = 0;
    if (!remote_climate_raw_tick_to_schedule(cmd, raw_tick, do_prewake, t)) {
        return;
    }
    if (t < CLIMATE_BURST_TICKS || t >= CLIMATE_SEQUENCE_TICKS) {
        return;
    }
    if ((t % CLIMATE_SESSION_PERIOD_TICKS) != 3U) {
        return;
    }

    if (cmd == ClimateCmd::START) {
        const bool idle_shape = !car_awake;
        const bool running = t >= (CLIMATE_WAKE_LEAD_TICKS + CLIMATE_BURST_TICKS);
        if (t < CLIMATE_WAKE_LEAD_TICKS) {
            emit_tmu(idle_shape ? 0x00U : 0x50U,
                     idle_shape ? 0x00U : setpoint_raw,
                     idle_shape ? 0x03U : 0x01U,
                     0x10U,
                     !idle_shape && front_defrost);
        } else if (t < CLIMATE_TRAILER_TICK) {
            emit_tmu(idle_shape ? 0x00U : 0x50U,
                     idle_shape ? 0x00U : setpoint_raw,
                     0x03U,
                     0x10U,
                     !idle_shape && front_defrost);
        } else {
            emit_tmu(running ? 0x50U : 0x00U, setpoint_raw, 0x00U, 0x00U,
                     running && front_defrost);
        }
    } else if (cmd == ClimateCmd::STOP) {
        if (t < CLIMATE_STOP_STROBE_START) {
            emit_tmu(0x50U, setpoint_raw, 0x03U, 0x10U);
        } else if (t <= CLIMATE_STOP_STROBE_END) {
            emit_tmu(0x40U, setpoint_raw, 0x03U, 0x14U);
        } else {
            emit_tmu(0x40U, setpoint_raw, 0x03U, 0x10U);
        }
    }
}

// Compile the full remote I-CAN RelayPlanEntry sequence using emit_ican_frames_for_tick().
// Always initializes session_counter = 0 at the start of each attempt.
// Returns entry count (41 for awake START / STOP, 42 for sleeping START), or 0 on overflow/error.
inline uint8_t build_remote_climate_ican_plan(ClimateCmd cmd,
                                              bool car_awake,
                                              bool do_prewake,
                                              uint8_t setpoint_raw,
                                              uint8_t relay_port,
                                              RelayPlanEntry* out_entries,
                                              uint8_t max_entries,
                                              bool front_defrost = false) {
    if (!out_entries || max_entries == 0 || cmd == ClimateCmd::NONE) {
        return 0;
    }

    struct PlanBuildCtx {
        RelayPlanEntry* entries;
        uint8_t max_entries;
        uint8_t count;
        uint8_t port;
        bool overflow;
    };

    PlanBuildCtx ctx = { out_entries, max_entries, 0, relay_port, false };
    IcanFrameSink sink = {
        [](uint32_t offset_ms, uint32_t can_id, const uint8_t data[8], void* raw_ctx) {
            PlanBuildCtx* c = static_cast<PlanBuildCtx*>(raw_ctx);
            if (c->count >= c->max_entries || offset_ms > RELAY_MAX_PLAN_OFFSET_MS) {
                c->overflow = true;
                return;
            }
            RelayPlanEntry& e = c->entries[c->count++];
            e.offset_ms   = static_cast<uint16_t>(offset_ms);
            e.port        = c->port;
            e.frame_flags = 0U; // 11-bit classic CAN, hardware retransmit (ss = 0)
            e.can_id      = can_id;
            e.len         = 8U;
            relay_zero_bytes(e.data, sizeof(e.data));
            relay_copy_bytes(e.data, data, 8U);
        },
        &ctx
    };

    uint8_t session_counter = 0U;
    const uint32_t total = remote_climate_total_ticks(cmd, do_prewake);
    for (uint32_t raw_tick = 0; raw_tick < total; ++raw_tick) {
        emit_ican_frames_for_tick(cmd, raw_tick, car_awake, do_prewake, setpoint_raw,
                                  session_counter, sink, front_defrost);
    }

    return ctx.overflow ? 0U : ctx.count;
}

// ============================================================================
// BLE Warmup, Adaptive Lead Time & Half-RTT Anchor Helpers (§7.2)
// ============================================================================
struct RelayConnTiming {
    bool     known            = false; // True once conn_itvl is populated from BLE GAP
    uint16_t conn_itvl        = 0;     // Negotiated interval in 1.25 ms BLE units
    uint16_t conn_latency     = 0;     // Negotiated peripheral latency (skipped events)
    uint16_t plan_rtt_ewma_ms = 0;     // Smoothed PLAN_INSTALL -> PLAN_ACK RTT (0 = no samples yet)
};

inline constexpr bool relay_conn_params_are_fast(uint16_t conn_itvl_units, uint16_t conn_latency) {
    return (conn_itvl_units > 0U) &&
           (conn_itvl_units <= REMOTE_CLIMATE_FAST_MAX_ITVL_UNITS) &&
           (conn_latency == 0U);
}

inline constexpr uint16_t remote_climate_select_plan_lead_ms(bool fast_confirmed) {
    return fast_confirmed ? REMOTE_CLIMATE_PLAN_LEAD_FAST_MS : REMOTE_CLIMATE_PLAN_LEAD_SLOW_MS;
}

// Smooth per-relay PLAN_INSTALL -> PLAN_ACK RTT via 75/25 EWMA so transient blips don't spike
// lead_ms while sustained cabin RF congestion widens lead_ms automatically.
inline constexpr uint16_t remote_climate_update_rtt_ewma_ms(uint16_t prev_ms, uint16_t sample_ms) {
    if (sample_ms == 0U) return prev_ms;
    const uint32_t clamped = (sample_ms > RELAY_MAX_LEAD_MS) ? RELAY_MAX_LEAD_MS : sample_ms;
    if (prev_ms == 0U) return static_cast<uint16_t>(clamped);
    return static_cast<uint16_t>((static_cast<uint32_t>(prev_ms) * 3U + clamped + 2U) / 4U);
}

// Compute adaptive lead_ms from actual negotiated BLE conn_itvl/conn_latency and observed RTT.
// Falls back cleanly to fast/slow defaults when BLE params are not yet known.
inline constexpr uint16_t remote_climate_compute_adaptive_lead_ms(bool fast_confirmed,
                                                                  const RelayConnTiming& timing) {
    uint32_t lead = 0U;
    if (timing.known && timing.conn_itvl > 0U) {
        // Ceiling of conn_itvl * 1.25 ms = (conn_itvl * 5 + 3) / 4
        const uint32_t itvl_ms = (static_cast<uint32_t>(timing.conn_itvl) * 5U + 3U) / 4U;
        const uint32_t eff_itvl_ms = itvl_ms * (1U + static_cast<uint32_t>(timing.conn_latency));
        lead = REMOTE_CLIMATE_PLAN_LEAD_BASE_MS + eff_itvl_ms * REMOTE_CLIMATE_PLAN_LEAD_ITVL_MULT;
    } else {
        lead = remote_climate_select_plan_lead_ms(fast_confirmed);
    }

    if (timing.plan_rtt_ewma_ms > 0U) {
        const uint32_t from_rtt = static_cast<uint32_t>(timing.plan_rtt_ewma_ms) * 2U +
                                  REMOTE_CLIMATE_PLAN_RTT_HEADROOM_MS;
        if (from_rtt > lead) {
            lead = from_rtt;
        }
    }

    if (lead < REMOTE_CLIMATE_PLAN_LEAD_MIN_MS) lead = REMOTE_CLIMATE_PLAN_LEAD_MIN_MS;
    if (lead > REMOTE_CLIMATE_PLAN_LEAD_MAX_MS) lead = REMOTE_CLIMATE_PLAN_LEAD_MAX_MS;
    return static_cast<uint16_t>(lead);
}

inline constexpr uint32_t remote_climate_plan_ack_timeout_ms(uint16_t lead_ms) {
    if (lead_ms <= REMOTE_CLIMATE_PLAN_ACK_MARGIN_MS) {
        return 50U;
    }
    return static_cast<uint32_t>(lead_ms - REMOTE_CLIMATE_PLAN_ACK_MARGIN_MS);
}

// Estimate one-way BLE transit time (t_end_rx - t_end_tx) as RTT / 2, clamped to
// min(REMOTE_CLIMATE_PLAN_MAX_HALF_RTT_US, lead_ms / 2) so a late ACK cannot over-shift t0_s3.
inline constexpr int64_t remote_climate_estimate_one_way_us(int64_t rtt_us, uint16_t lead_ms) {
    if (rtt_us <= 0LL) return 0LL;
    const int64_t half_us = rtt_us / 2LL;
    const int64_t max_from_lead_us = (static_cast<int64_t>(lead_ms) * 1000LL) / 2LL;
    const int64_t cap_us = (max_from_lead_us < REMOTE_CLIMATE_PLAN_MAX_HALF_RTT_US)
                               ? max_from_lead_us
                               : REMOTE_CLIMATE_PLAN_MAX_HALF_RTT_US;
    return (half_us > cap_us) ? cap_us : half_us;
}

// Anchor t0 directly to the final chunk's transmit timestamp + estimated one-way BLE transit + lead_ms.
// Do NOT subtract 120 ms (the 120 ms offset is already encoded in entry[0].offset_ms = 120).
inline constexpr int64_t remote_climate_compute_t0_us(int64_t t_end_tx_us,
                                                      uint16_t lead_ms,
                                                      int64_t rtt_us) {
    return t_end_tx_us + remote_climate_estimate_one_way_us(rtt_us, lead_ms)
                       + static_cast<int64_t>(lead_ms) * 1000LL;
}

inline constexpr int64_t remote_climate_compute_t0_us(int64_t t_end_tx_us, uint16_t lead_ms) {
    return remote_climate_compute_t0_us(t_end_tx_us, lead_ms, 0LL);
}

// ============================================================================
// Pending STOP TTL State Machine (docs/relay_architecture.md §7.3)
// ============================================================================
// When STOP is requested while the remote I-CAN relay is offline, arm pending_stop
// with a strict TTL bounded by the configured session duration. Automatically clears:
//   (a) when the configured session duration expires (TTL elapsed),
//   (b) when 0x2AD reports OFF (00 02), or
//   (c) when a new START is requested.
struct PendingStopTracker {
    bool     active      = false;
    uint32_t deadline_ms = 0;

    constexpr void clear() {
        active = false;
        deadline_ms = 0;
    }

    constexpr bool arm(uint32_t now_ms, uint32_t ttl_ms) {
        if (ttl_ms == 0U) {
            clear();
            return false;
        }
        active = true;
        uint32_t dl = now_ms + ttl_ms;
        if (dl == 0U) dl = 1U;
        deadline_ms = dl;
        return true;
    }

    constexpr bool is_expired(uint32_t now_ms) const {
        if (!active) return false;
        return static_cast<int32_t>(now_ms - deadline_ms) >= 0;
    }

    constexpr void on_car_climate_off() {
        clear();
    }

    constexpr void on_start_requested() {
        clear();
    }

    enum class PollAction : uint8_t {
        NONE    = 0,
        EXPIRED = 1,
        FIRE    = 2,
    };

    constexpr PollAction poll(uint32_t now_ms, bool relay_ready, bool car_reported_off) {
        if (!active) return PollAction::NONE;
        if (car_reported_off) {
            clear();
            return PollAction::EXPIRED;
        }
        if (is_expired(now_ms)) {
            clear();
            return PollAction::EXPIRED;
        }
        if (relay_ready) {
            clear();
            return PollAction::FIRE;
        }
        return PollAction::NONE;
    }
};
