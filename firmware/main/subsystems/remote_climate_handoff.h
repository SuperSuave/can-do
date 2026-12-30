#pragma once

#include <cmath>
#include <cstdint>

// ============================================================================
// E-GMP Remote Climate -> Drive Start (EV Ready) Handoff State Machine
//
// Zero ESP-IDF dependencies so both firmware/main/subsystems/remote_climate.cpp
// and host/Python-verified tests share the exact same deterministic logic.
//
// Problem solved:
//   Factory E-GMP DATC/BCM reverts cabin temperature, defrosters, heated
//   steering wheel, and seat comfort to the previous drive's settings the
//   moment the driver presses Start (EV Ready).
//
// Behavior:
//   1. Snapshots remote climate settings from either CAN Do starts (authoritative)
//      or passive OEM remote climate telemetry (Kia Connect / Bluelink / fob)
//      while the vehicle is not in EV Ready.
//   2. Retains the snapshot across a 120 s grace window if remote climate ends
//      naturally (door open or timer expiry) right before the driver presses
//      Start; an explicit user STOP clears the snapshot immediately.
//   3. When 0x038 EV Ready transitions 0 -> 1, waits SETTLE_DELAY_MS (2.2 s)
//      for DATC/BCM boot restore to finish, then returns the snapshot so
//      REMOTE_CLIM dispatches only the user-enabled split toggles via catalog
//      entity commands.
// ============================================================================

static constexpr uint16_t HANDOFF_OPT_FRONT_DEFROST = (1U << 0);
static constexpr uint16_t HANDOFF_OPT_REAR_DEFROST  = (1U << 1);
static constexpr uint16_t HANDOFF_OPT_STEERING_HEAT = (1U << 2);

static constexpr uint8_t HANDOFF_SEAT_NONE      = 0U;
static constexpr uint8_t HANDOFF_SEAT_OFF       = 2U;
static constexpr uint8_t HANDOFF_SEAT_COOL_LOW  = 3U;
static constexpr uint8_t HANDOFF_SEAT_COOL_MED  = 4U;
static constexpr uint8_t HANDOFF_SEAT_COOL_HIGH = 5U;
static constexpr uint8_t HANDOFF_SEAT_HEAT_LOW  = 6U;
static constexpr uint8_t HANDOFF_SEAT_HEAT_MED  = 7U;
static constexpr uint8_t HANDOFF_SEAT_HEAT_HIGH = 8U;

struct RemoteClimateHandoffConfig {
    bool enabled       = false;
    bool temperature   = true;
    bool steering_heat = true;
    bool seats         = true;
    bool rear_defrost  = true;
    bool front_defrost = false;

    bool any_enabled() const {
        return enabled && (temperature || steering_heat || seats || rear_defrost || front_defrost);
    }
};

enum class RemoteClimateSource : uint8_t {
    NONE        = 0,
    CANDO       = 1,
    OEM_PASSIVE = 2,
};

struct RemoteClimateHandoffSnapshot {
    bool                valid         = false;
    bool                active        = false;
    RemoteClimateSource source        = RemoteClimateSource::NONE;
    float               target_temp_c = 22.0f;
    bool                has_temp      = false;
    uint16_t            options       = 0U;
    uint8_t             front_seats   = 0U; // [7:4]=driver, [3:0]=passenger
    uint8_t             rear_seats    = 0U; // [7:4]=rear_left, [3:0]=rear_right
    uint32_t            ended_at_ms   = 0U;
};

struct RemoteClimateHandoffTracker {
    static constexpr uint32_t GRACE_WINDOW_MS = 120000U; // 2 minutes after natural/door-open stop
    static constexpr uint32_t SETTLE_DELAY_MS = 2200U;   // Wait for DATC/BCM boot restore after EV Ready

    RemoteClimateHandoffSnapshot snap;
    bool                         ev_ready      = false;
    bool                         ev_ready_seen = false;
    bool                         pending_apply = false;
    uint32_t                     apply_at_ms   = 0U;

    void on_cando_start(float temp_c, uint16_t options, uint8_t front_seats, uint8_t rear_seats) {
        snap.valid         = true;
        snap.active        = true;
        snap.source        = RemoteClimateSource::CANDO;
        snap.target_temp_c = temp_c;
        snap.has_temp      = true;
        snap.options       = options;
        snap.front_seats   = front_seats;
        snap.rear_seats    = rear_seats;
        snap.ended_at_ms   = 0U;
        pending_apply      = false;
    }

    void on_session_ended(uint32_t now_ms, bool explicit_user_stop) {
        if (explicit_user_stop) {
            snap          = RemoteClimateHandoffSnapshot{};
            pending_apply = false;
            return;
        }
        if (snap.valid && snap.active) {
            snap.active      = false;
            snap.ended_at_ms = (now_ms != 0U) ? now_ms : 1U;
        }
    }

    void on_oem_remote_active(bool is_ev_ready) {
        if (is_ev_ready) {
            return;
        }
        if (snap.valid && snap.source == RemoteClimateSource::CANDO) {
            // Keep authoritative CAN Do start snapshot intact and active while remote climate runs
            snap.active      = true;
            snap.ended_at_ms = 0U;
            return;
        }
        if (!snap.valid || !snap.active) {
            snap.valid         = true;
            snap.active        = true;
            snap.source        = RemoteClimateSource::OEM_PASSIVE;
            snap.ended_at_ms   = 0U;
            pending_apply      = false;
        }
    }

    void observe_oem_temp_c(float temp_c) {
        if (!snap.valid || !snap.active || snap.source != RemoteClimateSource::OEM_PASSIVE) {
            return;
        }
        if (temp_c >= 14.0f && temp_c <= 32.0f) {
            snap.target_temp_c = temp_c;
            snap.has_temp      = true;
        }
    }

    void observe_oem_option(uint16_t opt_bit, bool enabled) {
        if (!snap.valid || !snap.active || snap.source != RemoteClimateSource::OEM_PASSIVE) {
            return;
        }
        if (enabled) {
            snap.options = static_cast<uint16_t>(snap.options | opt_bit);
        } else {
            snap.options = static_cast<uint16_t>(snap.options & ~opt_bit);
        }
    }

    // seat_slot: 0=driver, 1=passenger, 2=rear_left, 3=rear_right
    void observe_oem_seat(uint8_t seat_slot, uint8_t level) {
        if (!snap.valid || !snap.active || snap.source != RemoteClimateSource::OEM_PASSIVE) {
            return;
        }
        if (level < HANDOFF_SEAT_COOL_LOW || level > HANDOFF_SEAT_HEAT_HIGH) {
            return;
        }
        switch (seat_slot) {
            case 0:
                snap.front_seats = static_cast<uint8_t>((snap.front_seats & 0x0FU) | ((level & 0x0FU) << 4));
                break;
            case 1:
                snap.front_seats = static_cast<uint8_t>((snap.front_seats & 0xF0U) | (level & 0x0FU));
                break;
            case 2:
                snap.rear_seats = static_cast<uint8_t>((snap.rear_seats & 0x0FU) | ((level & 0x0FU) << 4));
                break;
            case 3:
                snap.rear_seats = static_cast<uint8_t>((snap.rear_seats & 0xF0U) | (level & 0x0FU));
                break;
            default:
                break;
        }
    }

    bool is_snapshot_eligible(uint32_t now_ms) const {
        if (!snap.valid) {
            return false;
        }
        if (snap.active) {
            return true;
        }
        if (snap.ended_at_ms == 0U) {
            return false;
        }
        return static_cast<uint32_t>(now_ms - snap.ended_at_ms) <= GRACE_WINDOW_MS;
    }

    // Returns true when a pending handoff apply was newly scheduled (caller should notify task).
    bool on_ev_ready_sample(bool ready_now, uint32_t now_ms, const RemoteClimateHandoffConfig& cfg) {
        const bool was_ready = ev_ready;
        ev_ready      = ready_now;
        ev_ready_seen = true;

        if (!ready_now) {
            pending_apply = false;
            return false;
        }

        if (!was_ready && ready_now) {
            if (cfg.any_enabled() && is_snapshot_eligible(now_ms)) {
                pending_apply = true;
                apply_at_ms   = now_ms + SETTLE_DELAY_MS;
                return true;
            }
            if (snap.valid && !snap.active && !is_snapshot_eligible(now_ms)) {
                snap = RemoteClimateHandoffSnapshot{};
            }
        }
        return false;
    }

    bool poll_ready_to_apply(uint32_t now_ms,
                             const RemoteClimateHandoffConfig& cfg,
                             RemoteClimateHandoffSnapshot& out_snap) {
        if (!pending_apply) {
            return false;
        }
        if (!ev_ready || !cfg.any_enabled() || !snap.valid) {
            pending_apply = false;
            return false;
        }
        if (static_cast<int32_t>(now_ms - apply_at_ms) < 0) {
            return false;
        }
        out_snap      = snap;
        pending_apply = false;
        snap          = RemoteClimateHandoffSnapshot{};
        return true;
    }
};

// Map remote climate Celsius setpoint to clamped cabin Fahrenheit (0x4A0 supports 62..82 °F).
inline int handoff_temp_c_to_cabin_f(float temp_c) {
    if (temp_c > 40.0f) {
        // Already Fahrenheit
        int f = static_cast<int>(lroundf(temp_c));
        if (f < 62) return 62;
        if (f > 82) return 82;
        return f;
    }
    int f = static_cast<int>(lroundf((temp_c * 9.0f / 5.0f) + 32.0f));
    if (f < 62) return 62;
    if (f > 82) return 82;
    return f;
}

// Decode raw 0x496 (driver) / 0x475 (M-CAN passenger) / 0x49C (I-CAN passenger) front seat D1 byte
// into HANDOFF_SEAT_* level. Uses D1 & 0x78 (state bits [6:3], trim option bits [2:0] masked out)
// while keeping legacy unmasked values for backwards compatibility.
inline uint8_t handoff_decode_front_seat_rx(uint8_t d1) {
    switch (d1) {
        case 0x02: return HANDOFF_SEAT_HEAT_HIGH;
        case 0x0A: return HANDOFF_SEAT_HEAT_MED;
        case 0x0E: return HANDOFF_SEAT_HEAT_LOW;
        case 0x10: return HANDOFF_SEAT_COOL_HIGH;
        case 0x12: return HANDOFF_SEAT_COOL_MED;
        case 0x14: return HANDOFF_SEAT_COOL_LOW;
        default: break;
    }
    switch (d1 & 0x78U) {
        case 0x40: return HANDOFF_SEAT_HEAT_HIGH;
        case 0x48: return HANDOFF_SEAT_HEAT_MED;
        case 0x30: return HANDOFF_SEAT_HEAT_LOW;
        case 0x28: return HANDOFF_SEAT_COOL_HIGH;
        case 0x20: return HANDOFF_SEAT_COOL_MED;
        case 0x18: return HANDOFF_SEAT_COOL_LOW;
        default: return HANDOFF_SEAT_NONE;
    }
}

// Decode raw 0x438 / 0x453 rear seat D1 byte into HANDOFF_SEAT_* level via D1 & 0x78.
inline uint8_t handoff_decode_rear_seat_rx(uint8_t d1) {
    switch (d1 & 0x78U) {
        case 0x40: return HANDOFF_SEAT_HEAT_HIGH;
        case 0x30: return HANDOFF_SEAT_HEAT_LOW;
        default: return HANDOFF_SEAT_NONE;
    }
}

// Check whether a live seat status byte (0x496/0x475/0x49C front, 0x438/0x453 rear)
// already matches the requested HANDOFF_SEAT_* target level.
inline bool handoff_seat_rx_matches_level(uint8_t d1, uint8_t target_level, bool is_rear) {
    if (target_level == HANDOFF_SEAT_NONE) {
        return true;
    }
    if (is_rear) {
        if (target_level == HANDOFF_SEAT_OFF) return (d1 & 0x78U) == 0x10U;
        const uint8_t actual = handoff_decode_rear_seat_rx(d1);
        if (target_level == HANDOFF_SEAT_HEAT_MED) {
            return actual == HANDOFF_SEAT_HEAT_HIGH;
        }
        return actual == target_level;
    }
    if (target_level == HANDOFF_SEAT_OFF) return d1 != 0x10U && (d1 & 0x78U) == 0x10U;
    return handoff_decode_front_seat_rx(d1) == target_level;
}

// Post-START confirmation tracker for remote climate seat comfort.
// Waits until 0x2AD confirms remote climate ON (up to CONFIRM_TIMEOUT_MS),
// then waits SETTLE_MS before applying any requested seats that didn't latch
// during the in-sequence 0x4A2 burst. Cancels immediately on STOP / 0x2AD OFF / EV Ready.
struct PostStartSeatTracker {
    static constexpr uint32_t CONFIRM_TIMEOUT_MS = 10000U; // Max wait for 0x2AD ON after START sequence
    static constexpr uint32_t SETTLE_MS          = 1500U;  // Post-confirmation settle before applying seats

    bool     pending      = false;
    bool     confirmed    = false;
    uint8_t  front_seats  = 0U;
    uint8_t  rear_seats   = 0U;
    uint32_t armed_at_ms  = 0U;
    uint32_t apply_at_ms  = 0U;

    void clear() {
        pending     = false;
        confirmed   = false;
        front_seats = 0U;
        rear_seats  = 0U;
        armed_at_ms = 0U;
        apply_at_ms = 0U;
    }

    bool arm(uint32_t now_ms, uint8_t front, uint8_t rear, bool already_confirmed) {
        clear();
        if (front == 0U && rear == 0U) {
            return false;
        }
        pending     = true;
        confirmed   = already_confirmed;
        front_seats = front;
        rear_seats  = rear;
        armed_at_ms = now_ms;
        apply_at_ms = already_confirmed ? (now_ms + SETTLE_MS) : 0U;
        return true;
    }

    void on_climate_confirmed(uint32_t now_ms) {
        if (pending && !confirmed) {
            confirmed   = true;
            apply_at_ms = now_ms + SETTLE_MS;
        }
    }

    bool poll_ready(uint32_t now_ms,
                    bool session_running,
                    bool ev_ready,
                    uint8_t& out_front,
                    uint8_t& out_rear) {
        if (!pending) {
            return false;
        }
        if (!session_running || ev_ready) {
            clear();
            return false;
        }
        if (!confirmed) {
            if (static_cast<uint32_t>(now_ms - armed_at_ms) >= CONFIRM_TIMEOUT_MS) {
                clear();
            }
            return false;
        }
        if (static_cast<int32_t>(now_ms - apply_at_ms) < 0) {
            return false;
        }
        out_front = front_seats;
        out_rear  = rear_seats;
        clear();
        return true;
    }
};

// Map HANDOFF_SEAT_* level to exact catalog option label. Returns nullptr when untouched/unsupported.
inline const char* handoff_seat_level_to_label(uint8_t level, bool is_rear) {
    if (is_rear) {
        switch (level) {
            case HANDOFF_SEAT_OFF:       return "Off";
            case HANDOFF_SEAT_HEAT_LOW:  return "Low Heat";
            case HANDOFF_SEAT_HEAT_MED:  return "High Heat";
            case HANDOFF_SEAT_HEAT_HIGH: return "High Heat";
            default:                     return nullptr;
        }
    }
    switch (level) {
        case HANDOFF_SEAT_OFF:       return "Off";
        case HANDOFF_SEAT_COOL_LOW:  return "Low Cool";
        case HANDOFF_SEAT_COOL_MED:  return "Medium Cool";
        case HANDOFF_SEAT_COOL_HIGH: return "High Cool";
        case HANDOFF_SEAT_HEAT_LOW:  return "Low Heat";
        case HANDOFF_SEAT_HEAT_MED:  return "Medium Heat";
        case HANDOFF_SEAT_HEAT_HIGH: return "High Heat";
        default:                     return nullptr;
    }
}
