#include "remote_climate.h"
#include "remote_climate_handoff.h"
#include "remote_climate_plan.h"
#include "can.h"
#include "can_engine.h"
#include "parser.h"
#include "api.h"
#include "mqtt_mgr.h"
#include "power_mgr.h"
#include "relay_link.h"
#include "track_popup.h"
#include "cJSON.h"
#include "driver/twai.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>

static const char* TAG = "REMOTE_CLIMATE";

// ============================================================================
// Empirically Verified E-GMP Dual-Bus Remote Climate Protocol (M-CAN + I-CAN)
// ============================================================================
// - M-CAN (car bus):  0x4F1 (IG3 session/wake), 0x4A2 (ALL_HU_GW_E_02 warmers/seats & pre-crank),
//                     0x4DD (HU latch-hold state), 0x4EB (HU TMU_RDY flag override)
// - I-CAN (TMU bus):  0x39B (session open, front defrost, 5 Hz running heartbeat, and stop telegram)
//                     Supports both local TWAI/MCP2518FD and remote BLE Relay timed plans.
// - Feedback (any):   0x2AD (or Ioniq 6 0x0A82AA03): D0[3:2]=0x04 ON, D0[3:2]=0x00 & D1[1:0]=0x02 OFF
// - Setpoint code:    raw = 2 * T_c - 28  (14.0 C = 0x00, 17.0 C = 0x06, 22.0 C = 0x10, 25.0 C = 0x16)

static constexpr uint8_t  CLIMATE_RETRIES             = 1U;
static constexpr int16_t  CLIMATE_SETPOINT_MIN_TENTHS = 140;  // 14.0 C -> 0x00
static constexpr int16_t  CLIMATE_SETPOINT_MAX_TENTHS = 320;  // 32.0 C -> 0x24
static constexpr uint32_t CLIMATE_AWAKE_WINDOW_MS     = 2000U;

// Fixed M-CAN payloads (0x0C7 intentionally omitted: D3[2:0]=1 is EV_HU_CHGINCURRSET_C = 100% AC limit)
static const uint8_t WAKE_DATA[8]           = { 0x00U, 0xD0U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t IDLE_DATA[8]           = { 0x00U, 0xC0U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t SESSION_OPEN_DATA[8]   = { 0x00U, 0x00U, 0xF3U, 0x43U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t SESSION_COMMIT_DATA[8] = { 0x00U, 0x00U, 0xF3U, 0xC3U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t STATE_DATA[8]          = { 0x00U, 0x00U, 0x00U, 0x00U, 0x08U, 0x00U, 0x00U, 0x00U };

static std::atomic<bool>     s_requested{false};
static std::atomic<bool>     s_replaying{false};
static std::atomic<bool>     s_session_running{false}; // True after a start until stop/timeout/0x2AD off
static std::atomic<bool>     s_pending_stop_active{false};
static std::atomic<uint8_t>  s_cmd{static_cast<uint8_t>(ClimateCmd::NONE)};
static std::atomic<uint32_t> s_tick{0};
static std::atomic<float>    s_target_temp_c{22.0f};
static std::atomic<uint8_t>  s_setpoint_raw{0x10U};    // 22.0 C -> (220 - 140) / 5 = 16 (0x10)
static std::atomic<uint16_t> s_options{0};
static std::atomic<uint8_t>  s_front_seats{0};         // 0x4A2 D5: [7:4]=driver, [3:0]=passenger
static std::atomic<uint8_t>  s_rear_seats{0};          // 0x4A2 D6: [7:4]=rear_left, [3:0]=rear_right
static std::atomic<uint32_t> s_duration_sec{900};
static std::atomic<uint32_t> s_start_time_ms{0};
static std::atomic<uint8_t>  s_car_climate{0};         // 0=unknown, 1=ON (0x2AD 04 01), 2=OFF (0x2AD 00 02)

static std::atomic<uint32_t> s_last_4f1_ms{0};         // last M-CAN HU 0x4F1 seen (0 = never)
static std::atomic<bool>     s_car_awake{false};       // HU was seen on 0x4F1 within 2 s at attempt start
static std::atomic<bool>     s_do_prewake{false};      // sleeping-car preamble for this START
static std::atomic<uint8_t>  s_4f1_target_bits{0x10U}; // desired 0x4F1 D1[5:4]: 0x00 (C0 prewake/close) or 0x10 (D0 active)
static std::atomic<uint16_t> s_next_plan_id{1};

// Protected by s_climate_mutex
static PendingStopTracker s_pending_stop;
static char               s_pending_stop_relay_id[13] = {0};

// Task-owned state (REMOTE_CLIM task only)
static uint8_t         s_session_counter = 0;
static uint8_t         s_retries = 0;
static RelayPlanEntry* s_plan_entries = nullptr; // PSRAM-allocated once in remote_climate_init()

static SemaphoreHandle_t s_climate_mutex{nullptr};
static TaskHandle_t      s_climate_task_handle{nullptr};

// Remote Climate -> Drive Start (EV Ready) handoff state (tiny POD guarded by spinlock)
static_assert(HANDOFF_OPT_FRONT_DEFROST == REMOTE_CLIMATE_OPT_FRONT_DEFROST, "Handoff front defrost bit mismatch");
static_assert(HANDOFF_OPT_REAR_DEFROST  == REMOTE_CLIMATE_OPT_REAR_DEFROST,  "Handoff rear defrost bit mismatch");
static_assert(HANDOFF_OPT_STEERING_HEAT == REMOTE_CLIMATE_OPT_STEERING_HEAT, "Handoff steering heat bit mismatch");
static_assert(HANDOFF_SEAT_OFF          == REMOTE_CLIMATE_SEAT_OFF,          "Handoff seat off mismatch");
static_assert(HANDOFF_SEAT_HEAT_HIGH    == REMOTE_CLIMATE_SEAT_HEAT_HIGH,    "Handoff seat heat high mismatch");

static portMUX_TYPE                s_handoff_mux = portMUX_INITIALIZER_UNLOCKED;
static RemoteClimateHandoffConfig  s_handoff_cfg;
static RemoteClimateHandoffTracker s_handoff_tracker;
static PostStartSeatTracker        s_post_start_seats;
static std::atomic<bool>           s_handoff_pending_flag{false};
static std::atomic<bool>           s_post_start_seats_pending{false};
static std::atomic<bool>           s_handoff_oem_observing{false};
static std::atomic<bool>           s_handoff_ev_ready{false};
static std::atomic<bool>           s_handoff_persist_dirty{false};
static std::atomic<bool>           s_preserve_handoff_on_next_stop{false};

static inline uint32_t now_ms_u32(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static uint16_t alloc_plan_id(void) {
    uint16_t id = s_next_plan_id.fetch_add(1U, std::memory_order_relaxed);
    if (id == 0U || id == RELAY_PLAN_ABORT_ANY) {
        s_next_plan_id.store(2U, std::memory_order_relaxed);
        id = 1U;
    }
    return id;
}

static bool is_sequence_active(void) {
    return s_requested.load(std::memory_order_acquire) ||
           s_replaying.load(std::memory_order_acquire);
}

static BusEndpoint resolve_ican_endpoint(void) {
    return resolve_logical_bus_endpoint(LogicalBus::I_CAN, parser_get_can_topology());
}

static bool is_ican_endpoint_ready(const BusEndpoint& ep) {
    if (ep.kind == BusEndpointKind::LOCAL) {
        return ep.port < CAN_BUS_COUNT && can_bus_is_available(static_cast<can_bus_t>(ep.port));
    }
    if (ep.kind == BusEndpointKind::REMOTE && ep.relay_id[0] != '\0') {
        return relay_link_is_ready(std::string(ep.relay_id));
    }
    return false;
}

static bool get_mcan_bus(can_bus_t* out_bus) {
    uint8_t port = resolve_logical_bus_port(LogicalBus::M_CAN, parser_get_can_topology());
    if (port >= CAN_BUS_COUNT) {
        return false;
    }
    can_bus_t bus = static_cast<can_bus_t>(port);
    if (!can_bus_is_available(bus)) {
        return false;
    }
    if (out_bus) *out_bus = bus;
    return true;
}

static bool get_mcan_mitm_buses(can_bus_t* out_vehicle_bus, can_bus_t* out_module_bus) {
    if (!can_is_mitm_bridge_active()) {
        return false;
    }
    const CanTopology topo = parser_get_can_topology();
    if (topo.can0 != LogicalBus::M_CAN || topo.can1 != LogicalBus::M_CAN) {
        return false;
    }
    const can_bus_t veh = can_get_mitm_vehicle_bus();
    const can_bus_t mod = can_get_mitm_module_bus();
    if (out_vehicle_bus) *out_vehicle_bus = veh;
    if (out_module_bus) *out_module_bus = mod;
    return true;
}

// TX diagnostics for the current sequence (task-owned), plus atomic reactive override counts
// written from the CAN RX task when shadowing conflicting head-unit frames on M-CAN.
static uint32_t  s_tx_ok[CAN_BUS_COUNT]        = {};
static uint32_t  s_tx_fail[CAN_BUS_COUNT]      = {};
static esp_err_t s_tx_first_err[CAN_BUS_COUNT] = {};
static uint32_t  s_tx_first_id[CAN_BUS_COUNT]  = {};

static std::atomic<uint32_t> s_ov_4f1{0};
static std::atomic<uint32_t> s_ov_4eb{0};
static std::atomic<uint32_t> s_ov_fail{0};

static void tx_stats_reset(void) {
    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        s_tx_ok[i] = 0;
        s_tx_fail[i] = 0;
        s_tx_first_err[i] = ESP_OK;
        s_tx_first_id[i] = 0;
    }
    s_ov_4f1.store(0U, std::memory_order_relaxed);
    s_ov_4eb.store(0U, std::memory_order_relaxed);
    s_ov_fail.store(0U, std::memory_order_relaxed);
}

static void tx_stats_log(const char* phase) {
    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        if (s_tx_ok[i] == 0U && s_tx_fail[i] == 0U) continue;
        ESP_LOGI(TAG, "TX summary (%s) bus %d: ok=%lu fail=%lu first_err=%s first_id=0x%03lX",
                 phase, i, (unsigned long)s_tx_ok[i], (unsigned long)s_tx_fail[i],
                 esp_err_to_name(s_tx_first_err[i]), (unsigned long)s_tx_first_id[i]);
    }
    ESP_LOGI(TAG, "HU overrides (%s): 4F1=%lu 4EB=%lu fail=%lu",
             phase,
             (unsigned long)s_ov_4f1.load(std::memory_order_relaxed),
             (unsigned long)s_ov_4eb.load(std::memory_order_relaxed),
             (unsigned long)s_ov_fail.load(std::memory_order_relaxed));
}

static void send_frame_on(can_bus_t bus, uint32_t id, const uint8_t data[8]) {
    if (!can_bus_is_available(bus)) {
        if (bus < CAN_BUS_COUNT) {
            if (s_tx_fail[bus]++ == 0U) {
                s_tx_first_err[bus] = ESP_ERR_NOT_FOUND;
                s_tx_first_id[bus] = id;
            }
        }
        return;
    }
    twai_message_t tx_msg = {};
    tx_msg.identifier = id;
    tx_msg.data_length_code = 8U;
    tx_msg.extd = 0;
    tx_msg.rtr = 0;
    tx_msg.ss = 0; // Standard CAN hardware retransmission so sleeping transceivers wake and ACK
    memcpy(tx_msg.data, data, 8U);
    const esp_err_t err = can_send(bus, &tx_msg, pdMS_TO_TICKS(2));
    if (bus < CAN_BUS_COUNT) {
        if (err == ESP_OK) {
            s_tx_ok[bus]++;
        } else if (s_tx_fail[bus]++ == 0U) {
            s_tx_first_err[bus] = err;
            s_tx_first_id[bus] = id;
            ESP_LOGW(TAG, "First TX failure on bus %d: id=0x%03lX err=%s", (int)bus,
                     (unsigned long)id, esp_err_to_name(err));
        }
    }
}

static void send_mcan_frame(uint32_t id, const uint8_t data[8]) {
    can_bus_t mcan = CAN_BUS_0;
    if (get_mcan_bus(&mcan)) {
        send_frame_on(mcan, id, data);
    }
}

static void local_ican_sink_emit(uint32_t offset_ms, uint32_t can_id, const uint8_t data[8], void* ctx) {
    (void)offset_ms;
    const can_bus_t bus = *static_cast<const can_bus_t*>(ctx);
    send_frame_on(bus, can_id, data);
}

// Inline MITM in-place patch: overwrite only the masked bits in `byte_idx` before
// forwarding Head Unit -> Vehicle, eliminating duplicate frames and bus contention.
static fwd_result_t patch_mcan_bits_in_place(twai_message_t* msg,
                                             uint8_t byte_idx, uint8_t value, uint8_t mask,
                                             std::atomic<uint32_t>& counter) {
    if (!msg || msg->data_length_code <= byte_idx || msg->data_length_code > 8U) {
        return FWD_PASSTHROUGH;
    }
    const uint8_t next = static_cast<uint8_t>((msg->data[byte_idx] & ~mask) | (value & mask));
    if (msg->data[byte_idx] == next) {
        return FWD_PASSTHROUGH;
    }
    msg->data[byte_idx] = next;
    counter.fetch_add(1U, std::memory_order_relaxed);
    return FWD_MODIFIED;
}

// Non-blocking parallel-tap shadow TX: copy the head unit's frame, overwrite only the
// masked bits in `byte_idx` when they differ (preserving adjacent signals and preventing
// duplicate/loopback storms), and queue right behind it.
static void override_mcan_bits(can_bus_t mcan, const twai_message_t* msg,
                               uint8_t byte_idx, uint8_t value, uint8_t mask,
                               std::atomic<uint32_t>& counter) {
    if (msg->data_length_code <= byte_idx || msg->data_length_code > 8U) {
        return;
    }
    const uint8_t next = static_cast<uint8_t>((msg->data[byte_idx] & ~mask) | (value & mask));
    if (msg->data[byte_idx] == next) {
        return;
    }
    twai_message_t tx_msg = {};
    tx_msg.identifier = msg->identifier;
    tx_msg.data_length_code = msg->data_length_code;
    tx_msg.extd = msg->extd;
    tx_msg.rtr = 0;
    tx_msg.ss = 0;
    memcpy(tx_msg.data, msg->data, msg->data_length_code);
    tx_msg.data[byte_idx] = next;
    if (can_send(mcan, &tx_msg, 0) == ESP_OK) {
        counter.fetch_add(1U, std::memory_order_relaxed);
    } else {
        s_ov_fail.fetch_add(1U, std::memory_order_relaxed);
    }
}

// Empirically verified raw = 2*T - 28 (14.0 C -> 0x00, 17.0 C -> 0x06, 22.0 C -> 0x10, 25.0 C -> 0x16)
static uint8_t encode_setpoint_raw(float temp_c) {
    if (temp_c > 40.0f) {
        temp_c = (temp_c - 32.0f) * 5.0f / 9.0f;
    }
    int16_t tenths = static_cast<int16_t>(roundf(temp_c * 10.0f));
    if (tenths < CLIMATE_SETPOINT_MIN_TENTHS) {
        tenths = CLIMATE_SETPOINT_MIN_TENTHS;
    } else if (tenths > CLIMATE_SETPOINT_MAX_TENTHS) {
        tenths = CLIMATE_SETPOINT_MAX_TENTHS;
    }
    return static_cast<uint8_t>((tenths - CLIMATE_SETPOINT_MIN_TENTHS + 2) / 5);
}

static uint8_t sanitize_seat_level(uint8_t level) {
    if (level >= REMOTE_CLIMATE_SEAT_OFF && level <= REMOTE_CLIMATE_SEAT_HEAT_HIGH) {
        return level;
    }
    return REMOTE_CLIMATE_SEAT_NONE;
}

// Build 0x4A2 (ALL_HU_GW_E_02) payload for rear/side defrost, steering heat, and front/rear seats.
// Front windshield defrost is sent on I-CAN 0x39B D3[1:0] (TMU1_CF_TMU_DEFROSTCTR).
// MICOM layout (FUN_0006bfc4): D1[1:0]=C_TeleHeatingCmdIBOX (0=off, 3=idle),
// D2[7:6]=defog (0=off, 1=on, 3=idle), D2[5:4]=strWhl (0=off, 1=on, 3=idle), D2[3:2]=profileId (3).
static void build_climate_payload(uint8_t out[8], bool apply, uint16_t options,
                                  uint8_t front_seats, uint8_t rear_seats) {
    const bool rear      = (options & REMOTE_CLIMATE_OPT_REAR_DEFROST) != 0U;
    const bool steer     = (options & REMOTE_CLIMATE_OPT_STEERING_HEAT) != 0U;
    const bool has_warm  = rear || steer;
    const bool has_seats = (front_seats != 0U) || (rear_seats != 0U);
    const uint8_t defog_bits = !has_warm ? 0x00U : (rear  ? 0x40U : 0xC0U);
    const uint8_t steer_bits = !has_warm ? 0x00U : (steer ? 0x10U : 0x30U);
    const uint8_t mask       = static_cast<uint8_t>(defog_bits | steer_bits | 0x0FU);
    const uint8_t commit     = (has_warm || has_seats) ? 0xC3U : 0x03U;
    const uint8_t extra      = (has_warm || has_seats) ? 0xF0U : 0x00U;

    out[0] = 0x00U;
    out[1] = (apply || has_warm) ? 0x03U : 0x00U;
    out[2] = apply ? 0xFFU : mask;
    out[3] = commit;
    out[4] = apply ? 0xFFU : front_seats;
    out[5] = apply ? 0xFFU : rear_seats;
    out[6] = extra;
    out[7] = 0x00U;
}

static bool is_mcan_awake(void) {
    const uint32_t last = s_last_4f1_ms.load(std::memory_order_relaxed);
    if (last == 0U) {
        return false;
    }
    const uint32_t cur_ms = now_ms_u32();
    const int32_t age_ms = static_cast<int32_t>(cur_ms - last);
    return age_ms <= static_cast<int32_t>(CLIMATE_AWAKE_WINDOW_MS);
}

static void publish_climate_state(bool active, bool include_tmu_ws = true) {
    mqtt_mgr_publish_entity_state("remote_climate", active ? "ON" : "OFF");
    mqtt_mgr_publish_entity_state("remote_climate_tmu", active ? "Remote Climate On" : "Remote Climate Off");
    broadcast_ws_state("remote_climate", active ? "ON" : "OFF");
    if (include_tmu_ws) {
        broadcast_ws_state("remote_climate_tmu", active ? "Remote Climate On" : "Remote Climate Off");
    }
}

// Emit all M-CAN frames for `raw_tick` (0..total_ticks-1).
// I-CAN 0x39B is handled separately via emit_ican_frames_for_tick() (local) or
// pre-installed RelayPlanEntry schedule (remote).
static void emit_mcan_frames_for_tick(ClimateCmd cmd, uint32_t raw_tick, bool do_prewake) {
    // Sleeping-car pre-wake preamble (when no M-CAN 0x4F1 seen within 2 s):
    // 3.0 s of 0x4F1 00 C0, then F3 43 / F3 C3 envelope
    if (cmd == ClimateCmd::START && do_prewake) {
        if (raw_tick < CLIMATE_PREWAKE_TICKS) {
            s_4f1_target_bits.store(0x00U, std::memory_order_relaxed);
            if (raw_tick < CLIMATE_BURST_TICKS || (raw_tick % CLIMATE_KEEPALIVE_TICKS) == 0U) {
                send_mcan_frame(CLIMATE_WAKE_FRAME_ID, IDLE_DATA);
            }
            return;
        }
        const uint32_t since = raw_tick - CLIMATE_PREWAKE_TICKS;
        if (since < CLIMATE_BURST_TICKS) {
            s_4f1_target_bits.store(0x00U, std::memory_order_relaxed);
            send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, SESSION_OPEN_DATA);
            return;
        }
        if (since < 2U * CLIMATE_BURST_TICKS) {
            s_4f1_target_bits.store(0x10U, std::memory_order_relaxed);
            send_mcan_frame(CLIMATE_WAKE_FRAME_ID, WAKE_DATA);
            send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, SESSION_COMMIT_DATA);
            return;
        }
    }

    uint32_t t = 0;
    if (!remote_climate_raw_tick_to_schedule(cmd, raw_tick, do_prewake, t)) {
        return;
    }

    const uint32_t req0 = CLIMATE_WAKE_LEAD_TICKS;          // 26
    const uint32_t app0 = req0 + CLIMATE_BURST_TICKS;       // 29
    const uint32_t tra0 = app0 + CLIMATE_BURST_TICKS;       // 32

    if (t < CLIMATE_BURST_TICKS) {
        s_4f1_target_bits.store(0x10U, std::memory_order_relaxed);
        send_mcan_frame(CLIMATE_WAKE_FRAME_ID, WAKE_DATA);
        return;
    }

    if (t < CLIMATE_SEQUENCE_TICKS) {
        s_4f1_target_bits.store(0x10U, std::memory_order_relaxed);
        if (t >= req0 && t < app0) {
            if (cmd == ClimateCmd::START) {
                uint8_t payload[8];
                build_climate_payload(payload, false,
                                      s_options.load(std::memory_order_relaxed),
                                      s_front_seats.load(std::memory_order_relaxed),
                                      s_rear_seats.load(std::memory_order_relaxed));
                send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, payload);
            }
        } else if (t >= app0 && t < tra0) {
            if (cmd == ClimateCmd::START) {
                uint8_t payload[8];
                build_climate_payload(payload, true,
                                      s_options.load(std::memory_order_relaxed),
                                      s_front_seats.load(std::memory_order_relaxed),
                                      s_rear_seats.load(std::memory_order_relaxed));
                send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, payload);
            }
        }

        const uint32_t phase = t % CLIMATE_SESSION_PERIOD_TICKS;
        if (phase == 4U) {
            send_mcan_frame(CLIMATE_STATE_FRAME_ID, STATE_DATA);
        }
        if ((t % CLIMATE_KEEPALIVE_TICKS) == 11U) {
            send_mcan_frame(CLIMATE_WAKE_FRAME_ID, WAKE_DATA);
        }
    } else if (t < CLIMATE_CLEAR_TICKS) {
        // Close the M-CAN session window (0x4F1 00 C0)
        s_4f1_target_bits.store(0x00U, std::memory_order_relaxed);
        send_mcan_frame(CLIMATE_WAKE_FRAME_ID, IDLE_DATA);
    }
}

void remote_climate_rx_hook(const twai_message_t* msg, can_bus_t rx_bus) {
    if (!msg || msg->data_length_code < 2U) {
        return;
    }

    can_bus_t mcan_veh_bus = CAN_BUS_0;
    can_bus_t mcan_mod_bus = CAN_BUS_1;
    const bool mitm_mcan = get_mcan_mitm_buses(&mcan_veh_bus, &mcan_mod_bus);

    can_bus_t mcan_bus = CAN_BUS_0;
    const bool on_mcan = mitm_mcan ? (rx_bus == mcan_veh_bus)
                                   : (get_mcan_bus(&mcan_bus) && (rx_bus == mcan_bus));
    // In inline MITM mode, Head Unit frames (0x4F1/0x4EB) originate on the module bus;
    // in parallel-tap mode, they arrive on the single shared M-CAN bus.
    const bool on_hu_mcan = mitm_mcan ? (rx_bus == mcan_mod_bus) : on_mcan;

    if (on_hu_mcan && !msg->extd && !msg->rtr) {
        const bool blocking = is_sequence_active();
        const uint8_t target_4f1 = s_4f1_target_bits.load(std::memory_order_relaxed);

        // Track M-CAN head-unit keepalive traffic (0x4F1 runs at 1 Hz while awake).
        // In inline MITM mode, frames on the module bus always come from the real HU;
        // in parallel-tap mode, ignore our own echoed override bits while blocking.
        if (msg->identifier == CLIMATE_WAKE_FRAME_ID &&
            (msg->data[1] & 0xC0U) != 0U &&
            (mitm_mcan || !(blocking && (msg->data[1] & 0x30U) == target_4f1))) {
            uint32_t now = now_ms_u32();
            s_last_4f1_ms.store(now ? now : 1U, std::memory_order_relaxed);
        }

        // Parallel-tap fallback: shadow conflicting head-unit frames immediately on M-CAN.
        // In inline MITM mode, remote_climate_fwd_hook() patches them in-place instead.
        if (!mitm_mcan && blocking) {
            if (msg->identifier == CLIMATE_WAKE_FRAME_ID) {
                override_mcan_bits(mcan_bus, msg, 1U, target_4f1, 0x30U, s_ov_4f1);
            } else if (msg->identifier == CLIMATE_HU_STATUS_FRAME_ID) {
                override_mcan_bits(mcan_bus, msg, 4U, 0x80U, 0x80U, s_ov_4eb);
            }
        }
    }

    // Track 0x2AD (or Ioniq 6 0x0A82AA03):
    //   D0[3:2] (0x0C) = CF_Vcu_Aircon_Ctr (0x04 = ON, 0x00 = OFF; other bits carry scheduled defrost / status e.g. 0x44)
    //   D1[1:0] (0x03) = 0x02 confirms OFF (distinguishes steady OFF from 00 01 wake transient; D1[5:4] = BattCondIndSta)
    if (msg->identifier == 0x2ADU || msg->identifier == 0x0A82AA03U) {
        uint8_t state = 0U;
        const uint8_t aircon_ctr = static_cast<uint8_t>(msg->data[0] & 0x0CU);
        if (aircon_ctr == 0x04U) {
            state = 1U;
        } else if (aircon_ctr == 0x00U && (msg->data[1] & 0x03U) == 0x02U) {
            state = 2U;
        }
        if (state != 0U) {
            s_car_climate.store(state, std::memory_order_relaxed);
            const uint32_t now_ms = now_ms_u32();
            const bool start_in_flight =
                is_sequence_active() &&
                (static_cast<ClimateCmd>(s_cmd.load(std::memory_order_acquire)) == ClimateCmd::START);
            bool oem_obs = false;
            bool seats_pending = false;
            bool wake_for_seats = false;
            portENTER_CRITICAL(&s_handoff_mux);
            if (state == 1U) {
                s_handoff_tracker.on_oem_remote_active(s_handoff_tracker.ev_ready);
                const bool was_unconfirmed = s_post_start_seats.pending && !s_post_start_seats.confirmed;
                s_post_start_seats.on_climate_confirmed(now_ms);
                wake_for_seats = was_unconfirmed && s_post_start_seats.confirmed;
            } else if (state == 2U && !start_in_flight) {
                // Ignore pre-activation 0x2AD OFF frames while a START burst is still spinning up HVAC
                s_handoff_tracker.on_session_ended(now_ms, false);
                s_post_start_seats.clear();
            }
            seats_pending = s_post_start_seats.pending;
            oem_obs = s_handoff_tracker.snap.valid &&
                      s_handoff_tracker.snap.active &&
                      s_handoff_tracker.snap.source == RemoteClimateSource::OEM_PASSIVE;
            portEXIT_CRITICAL(&s_handoff_mux);
            s_post_start_seats_pending.store(seats_pending, std::memory_order_release);
            s_handoff_oem_observing.store(oem_obs, std::memory_order_relaxed);
            if ((wake_for_seats || (state == 2U && s_pending_stop_active.load(std::memory_order_relaxed))) &&
                s_climate_task_handle) {
                xTaskNotifyGive(s_climate_task_handle);
            }
        }
    }

    // Track 0x038 EV System Ready (D1 & 0x04 == 0x04) for Remote Climate -> Drive Start handoff
    if (!msg->extd && !msg->rtr && msg->identifier == 0x038U && msg->data_length_code >= 1U) {
        const bool ready_now = (msg->data[0] & 0x04U) == 0x04U;
        const bool prev_ready = s_handoff_ev_ready.exchange(ready_now, std::memory_order_acq_rel);
        const uint32_t now_ms = now_ms_u32();
        bool notify_task = false;
        bool pending_now = false;
        bool oem_obs = false;
        portENTER_CRITICAL(&s_handoff_mux);
        notify_task = s_handoff_tracker.on_ev_ready_sample(ready_now, now_ms, s_handoff_cfg);
        pending_now = s_handoff_tracker.pending_apply;
        oem_obs = s_handoff_tracker.snap.valid &&
                  s_handoff_tracker.snap.active &&
                  s_handoff_tracker.snap.source == RemoteClimateSource::OEM_PASSIVE;
        portEXIT_CRITICAL(&s_handoff_mux);
        s_handoff_pending_flag.store(pending_now, std::memory_order_release);
        s_handoff_oem_observing.store(oem_obs, std::memory_order_relaxed);
        // Also wake REMOTE_CLIM if EV Ready rose during an active remote climate session so auto-stop clears
        if ((notify_task || (!prev_ready && ready_now && s_session_running.load(std::memory_order_acquire))) &&
            s_climate_task_handle) {
            xTaskNotifyGive(s_climate_task_handle);
        }
    }

    // Passive OEM remote climate telemetry capture (Kia Connect / Bluelink / fob starts)
    if (!msg->extd && !msg->rtr && s_handoff_oem_observing.load(std::memory_order_relaxed)) {
        if (msg->identifier == 0x39BU && msg->data_length_code >= 4U && (msg->data[0] & 0x10U) != 0U) {
            const float temp_c = 14.0f + static_cast<float>(msg->data[1]) * 0.5f;
            const bool fdef = (msg->data[3] & 0x03U) == 0x01U;
            portENTER_CRITICAL(&s_handoff_mux);
            s_handoff_tracker.observe_oem_temp_c(temp_c);
            s_handoff_tracker.observe_oem_option(HANDOFF_OPT_FRONT_DEFROST, fdef);
            portEXIT_CRITICAL(&s_handoff_mux);
        } else if (msg->identifier == 0x380U && msg->data_length_code >= 5U) {
            uint8_t raw = 0U;
            if (msg->data[4] >= 0x06U && msg->data[4] <= 0x1AU) {
                raw = msg->data[4];
            } else if (msg->data[3] >= 0x06U && msg->data[3] <= 0x1AU) {
                raw = msg->data[3];
            }
            if (raw != 0U) {
                const float temp_f = static_cast<float>(62 + (raw - 0x06));
                const float temp_c = (temp_f - 32.0f) * 5.0f / 9.0f;
                portENTER_CRITICAL(&s_handoff_mux);
                if (!s_handoff_tracker.snap.has_temp) {
                    s_handoff_tracker.observe_oem_temp_c(temp_c);
                }
                portEXIT_CRITICAL(&s_handoff_mux);
            }
        } else if (msg->identifier == 0x383U && msg->data_length_code >= 5U) {
            const bool fdef = (msg->data[4] & 0x18U) == 0x08U;
            portENTER_CRITICAL(&s_handoff_mux);
            s_handoff_tracker.observe_oem_option(HANDOFF_OPT_FRONT_DEFROST, fdef);
            portEXIT_CRITICAL(&s_handoff_mux);
        } else if (msg->identifier == 0x414U && msg->data_length_code >= 8U) {
            const bool rdef = (msg->data[7] & 0x03U) == 0x01U;
            portENTER_CRITICAL(&s_handoff_mux);
            s_handoff_tracker.observe_oem_option(HANDOFF_OPT_REAR_DEFROST, rdef);
            portEXIT_CRITICAL(&s_handoff_mux);
        } else if (msg->identifier == 0x418U && msg->data_length_code >= 2U) {
            const bool steer = (msg->data[1] & 0x0CU) == 0x04U;
            portENTER_CRITICAL(&s_handoff_mux);
            s_handoff_tracker.observe_oem_option(HANDOFF_OPT_STEERING_HEAT, steer);
            portEXIT_CRITICAL(&s_handoff_mux);
        } else if (msg->identifier == 0x496U && msg->data_length_code >= 1U) {
            const uint8_t lvl = handoff_decode_front_seat_rx(msg->data[0]);
            if (lvl != HANDOFF_SEAT_NONE) {
                portENTER_CRITICAL(&s_handoff_mux);
                s_handoff_tracker.observe_oem_seat(0U, lvl);
                portEXIT_CRITICAL(&s_handoff_mux);
            }
        } else if ((msg->identifier == 0x475U || msg->identifier == 0x49CU) && msg->data_length_code >= 1U) {
            const uint8_t lvl = handoff_decode_front_seat_rx(msg->data[0]);
            if (lvl != HANDOFF_SEAT_NONE) {
                portENTER_CRITICAL(&s_handoff_mux);
                s_handoff_tracker.observe_oem_seat(1U, lvl);
                portEXIT_CRITICAL(&s_handoff_mux);
            }
        } else if (msg->identifier == 0x438U && msg->data_length_code >= 1U) {
            const uint8_t lvl = handoff_decode_rear_seat_rx(msg->data[0]);
            if (lvl != HANDOFF_SEAT_NONE) {
                portENTER_CRITICAL(&s_handoff_mux);
                s_handoff_tracker.observe_oem_seat(2U, lvl);
                portEXIT_CRITICAL(&s_handoff_mux);
            }
        } else if (msg->identifier == 0x453U && msg->data_length_code >= 1U) {
            const uint8_t lvl = handoff_decode_rear_seat_rx(msg->data[0]);
            if (lvl != HANDOFF_SEAT_NONE) {
                portENTER_CRITICAL(&s_handoff_mux);
                s_handoff_tracker.observe_oem_seat(3U, lvl);
                portEXIT_CRITICAL(&s_handoff_mux);
            }
        }
    }
}

void remote_climate_observe_remote_ican(const twai_message_t* msg) {
    if (!msg || msg->extd || msg->rtr) {
        return;
    }
    if (!s_handoff_oem_observing.load(std::memory_order_relaxed)) {
        return;
    }
    if (msg->identifier == 0x39BU && msg->data_length_code >= 4U && (msg->data[0] & 0x10U) != 0U) {
        const float temp_c = 14.0f + static_cast<float>(msg->data[1]) * 0.5f;
        const bool fdef = (msg->data[3] & 0x03U) == 0x01U;
        portENTER_CRITICAL(&s_handoff_mux);
        s_handoff_tracker.observe_oem_temp_c(temp_c);
        s_handoff_tracker.observe_oem_option(HANDOFF_OPT_FRONT_DEFROST, fdef);
        portEXIT_CRITICAL(&s_handoff_mux);
    }
}

fwd_result_t remote_climate_fwd_hook(twai_message_t* msg, can_bus_t dst_bus) {
    if (!msg || msg->extd || msg->rtr || !is_sequence_active()) {
        return FWD_PASSTHROUGH;
    }

    can_bus_t mcan_veh_bus = CAN_BUS_0;
    if (!get_mcan_mitm_buses(&mcan_veh_bus, nullptr) || dst_bus != mcan_veh_bus) {
        return FWD_PASSTHROUGH;
    }

    if (msg->identifier == CLIMATE_WAKE_FRAME_ID) {
        const uint8_t target_4f1 = s_4f1_target_bits.load(std::memory_order_relaxed);
        return patch_mcan_bits_in_place(msg, 1U, target_4f1, 0x30U, s_ov_4f1);
    }
    if (msg->identifier == CLIMATE_HU_STATUS_FRAME_ID) {
        return patch_mcan_bits_in_place(msg, 4U, 0x80U, 0x80U, s_ov_4eb);
    }
    return FWD_PASSTHROUGH;
}

void remote_climate_on_relay_ready(const char* relay_id) {
    (void)relay_id;
    if (s_pending_stop_active.load(std::memory_order_acquire) && s_climate_task_handle) {
        xTaskNotifyGive(s_climate_task_handle);
    }
}

// Sleep until target_us while remaining immediately interruptible if a new command preempts us.
// Returns true if target_us was reached, false if preempted.
static bool wait_until_us_or_preempted(int64_t target_us) {
    while (true) {
        if (s_requested.load(std::memory_order_acquire)) {
            return false;
        }
        const int64_t rem_us = target_us - esp_timer_get_time();
        if (rem_us <= 0) {
            return true;
        }
        if (rem_us > 15000LL) {
            // Coarse sleep via task notify so preemption wakes immediately
            uint32_t wait_ms = static_cast<uint32_t>((rem_us - 5000LL) / 1000LL);
            if (wait_ms > 50U) wait_ms = 50U;
            if (wait_ms == 0U) wait_ms = 1U;
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(wait_ms));
        } else if (rem_us > 2000LL) {
            vTaskDelay(1);
        } else {
            // Final <=2 ms sub-tick settle
            esp_rom_delay_us(static_cast<uint32_t>(rem_us));
            return !s_requested.load(std::memory_order_acquire);
        }
    }
}

static void clear_handoff_snapshot_on_start_failure(void) {
    portENTER_CRITICAL(&s_handoff_mux);
    if (s_handoff_tracker.snap.source == RemoteClimateSource::CANDO) {
        s_handoff_tracker.on_session_ended(now_ms_u32(), true);
    }
    const bool pending_now = s_handoff_tracker.pending_apply;
    portEXIT_CRITICAL(&s_handoff_mux);
    s_handoff_pending_flag.store(pending_now, std::memory_order_release);
}

// Execute a complete START or STOP sequence (including up to CLIMATE_RETRIES automatic 0x2AD retry).
// Runs strictly on the REMOTE_CLIM task so callers (HTTP, MQTT, phone BLE GATT on ble_worker_task)
// never block on BLE warmup, PLAN_INSTALL upload, or PLAN_ACK.
static void run_climate_sequence(ClimateCmd cmd) {
    const BusEndpoint ep = resolve_ican_endpoint();
    const bool is_remote = (ep.kind == BusEndpointKind::REMOTE);
    const std::string relay_id = is_remote ? std::string(ep.relay_id) : std::string();

    if (!is_ican_endpoint_ready(ep)) {
        ESP_LOGW(TAG, "Cannot run remote climate %s: I-CAN endpoint unavailable",
                 cmd == ClimateCmd::START ? "START" : "STOP");
        s_replaying.store(false, std::memory_order_release);
        if (cmd == ClimateCmd::START) {
            s_session_running.store(false, std::memory_order_release);
            publish_climate_state(false, true);
        }
        return;
    }

    s_replaying.store(true, std::memory_order_release);
    s_retries = 0U;
    bool fast_held = false;
    uint16_t active_remote_plan_id = 0U;

    while (true) {
        s_tick.store(0U, std::memory_order_release);
        s_car_climate.store(0U, std::memory_order_relaxed);
        s_session_counter = 0U;
        tx_stats_reset();

        const bool awake = is_mcan_awake();
        const bool do_prewake = (cmd == ClimateCmd::START && !awake);
        const uint8_t sp_raw = s_setpoint_raw.load(std::memory_order_relaxed);
        const bool front_defrost = (s_options.load(std::memory_order_relaxed) & REMOTE_CLIMATE_OPT_FRONT_DEFROST) != 0U;
        const uint32_t total_ticks = remote_climate_total_ticks(cmd, do_prewake);

        s_car_awake.store(awake, std::memory_order_relaxed);
        s_do_prewake.store(do_prewake, std::memory_order_relaxed);
        s_4f1_target_bits.store(do_prewake ? 0x00U : 0x10U, std::memory_order_relaxed);

        // Keep S3 out of Standby and transceivers awake through the entire attempt + retry margin
        can_engine_wake_from_standby();
        power_mgr_request_active(is_remote ? 25000U : 20000U);

        ESP_LOGI(TAG, "Remote climate sequence %s (%s, attempt %u/%u): sp=0x%02X opts=0x%02X seats=0x%02X/0x%02X awake=%d prewake=%d",
                 cmd == ClimateCmd::START ? "START" : "STOP",
                 is_remote ? "remote-relay" : "local-ican",
                 static_cast<unsigned>(s_retries + 1U),
                 static_cast<unsigned>(CLIMATE_RETRIES + 1U),
                 sp_raw,
                 s_options.load(std::memory_order_relaxed),
                 s_front_seats.load(std::memory_order_relaxed),
                 s_rear_seats.load(std::memory_order_relaxed),
                 awake ? 1 : 0,
                 do_prewake ? 1 : 0);

        if (is_remote) {
            if (!s_plan_entries) {
                ESP_LOGE(TAG, "Remote climate plan buffer unavailable; aborting");
                s_replaying.store(false, std::memory_order_release);
                s_session_running.store(false, std::memory_order_release);
                publish_climate_state(false, true);
                break;
            }
            if (!relay_link_is_ready(relay_id)) {
                ESP_LOGW(TAG, "Remote I-CAN relay %s went offline before plan upload; aborting",
                         relay_id.c_str());
                s_replaying.store(false, std::memory_order_release);
                if (cmd == ClimateCmd::START) {
                    s_session_running.store(false, std::memory_order_release);
                }
                publish_climate_state(false, true);
                break;
            }

            // Standby BLE fast-interval warmup (skips wait immediately if already 15-30 ms, latency 0)
            const bool fast_ok = relay_link_promote_fast(relay_id, REMOTE_CLIMATE_FAST_WARMUP_MS);
            fast_held = true;

            if (s_requested.load(std::memory_order_acquire)) {
                ESP_LOGI(TAG, "Remote climate %s preempted during BLE warmup",
                         cmd == ClimateCmd::START ? "START" : "STOP");
                break;
            }

            RelayConnTiming conn_timing = {};
            conn_timing.known = relay_link_get_conn_timing(
                relay_id,
                &conn_timing.conn_itvl,
                &conn_timing.conn_latency,
                &conn_timing.plan_rtt_ewma_ms);
            const uint16_t lead_ms = remote_climate_compute_adaptive_lead_ms(fast_ok, conn_timing);
            const uint32_t ack_timeout_ms = remote_climate_plan_ack_timeout_ms(lead_ms);
            if (!fast_ok) {
                ESP_LOGW(TAG, "Relay %s BLE fast warmup timed out (itvl=%u lat=%u rtt=%ums); adaptive lead_ms=%u ms",
                         relay_id.c_str(),
                         (unsigned)conn_timing.conn_itvl,
                         (unsigned)conn_timing.conn_latency,
                         (unsigned)conn_timing.plan_rtt_ewma_ms,
                         (unsigned)lead_ms);
            }

            const uint8_t entry_count = build_remote_climate_ican_plan(
                cmd, awake, do_prewake, sp_raw, ep.port, s_plan_entries, RELAY_MAX_PLAN_ENTRIES, front_defrost);
            if (entry_count == 0U) {
                ESP_LOGE(TAG, "Failed to build remote I-CAN plan");
                s_replaying.store(false, std::memory_order_release);
                s_session_running.store(false, std::memory_order_release);
                publish_climate_state(false, true);
                break;
            }

            const uint16_t plan_id = alloc_plan_id();
            RelayPlanAckPayload ack = {};
            int64_t t_end_tx_us = 0;
            int64_t t_ack_rx_us = 0;
            const esp_err_t inst_err = relay_link_install_plan(
                relay_id, plan_id, lead_ms, s_plan_entries, entry_count,
                ack_timeout_ms, &ack, &t_end_tx_us, &t_ack_rx_us);

            if (inst_err != ESP_OK || ack.status != RelayPlanAckStatus::OK) {
                ESP_LOGW(TAG, "PLAN_INSTALL failed (relay=%s plan_id=%u err=%s ack_status=%u); emitting ZERO M-CAN frames",
                         relay_id.c_str(), (unsigned)plan_id,
                         esp_err_to_name(inst_err), static_cast<unsigned>(ack.status));
                if (inst_err == ESP_ERR_TIMEOUT) {
                    // Defensively abort in case relay installed the plan but ACK was lost
                    relay_link_send_plan_abort(relay_id, plan_id);
                }
                s_replaying.store(false, std::memory_order_release);
                if (cmd == ClimateCmd::START) {
                    s_session_running.store(false, std::memory_order_release);
                }
                publish_climate_state(false, true);
                break;
            }

            active_remote_plan_id = plan_id;

            // Deferred state publish on remote START: announce ON only once PLAN_ACK succeeds
            if (cmd == ClimateCmd::START && s_retries == 0U) {
                s_start_time_ms.store(now_ms_u32(), std::memory_order_relaxed);
                publish_climate_state(true, false);
            }

            // Anchor M-CAN tick 0 to final chunk transmit timestamp + clamped RTT/2 + lead_ms
            // (NO -120 ms subtraction; 120 ms is already encoded in entry[0].offset_ms)
            const int64_t anchor_us = (t_end_tx_us > 0) ? t_end_tx_us : esp_timer_get_time();
            const int64_t rtt_us = (t_end_tx_us > 0 && t_ack_rx_us > t_end_tx_us)
                                       ? (t_ack_rx_us - t_end_tx_us)
                                       : 0LL;
            const int64_t one_way_us = remote_climate_estimate_one_way_us(rtt_us, lead_ms);
            const int64_t t0_s3_us = remote_climate_compute_t0_us(anchor_us, lead_ms, rtt_us);
            ESP_LOGI(TAG, "Remote plan_id=%u armed: itvl=%u lat=%u lead=%ums rtt=%lldms comp=+%lldms",
                     (unsigned)plan_id,
                     (unsigned)conn_timing.conn_itvl,
                     (unsigned)conn_timing.conn_latency,
                     (unsigned)lead_ms,
                     static_cast<long long>((rtt_us + 500LL) / 1000LL),
                     static_cast<long long>((one_way_us + 500LL) / 1000LL));

            if (!wait_until_us_or_preempted(t0_s3_us)) {
                ESP_LOGI(TAG, "Remote climate %s preempted during t0 lead window",
                         cmd == ClimateCmd::START ? "START" : "STOP");
                // If preempting request cannot install a replacement plan, it will handle cleanup;
                // if it installs a replacement plan, the relay replaces active_remote_plan_id atomically.
                break;
            }
        }

        // Execute M-CAN (and local I-CAN when endpoint is LOCAL) with zero-drift vTaskDelayUntil()
        TickType_t last_wake = xTaskGetTickCount();
        bool aborted = false;
        bool preempted = false;

        for (uint32_t raw_tick = 0; raw_tick < total_ticks; ++raw_tick) {
            if (s_requested.load(std::memory_order_acquire)) {
                preempted = true;
                break;
            }

            // Mid-sequence I-CAN loss check applies ONLY to LOCAL endpoints.
            // On REMOTE endpoints, a BLE disconnect after PLAN_ACK lets the relay finish autonomously!
            if (!is_remote) {
                can_bus_t local_ican = static_cast<can_bus_t>(ep.port);
                if (ep.port >= CAN_BUS_COUNT || !can_bus_is_available(local_ican)) {
                    ESP_LOGW(TAG, "Local I-CAN no longer available; aborting remote climate sequence");
                    aborted = true;
                    break;
                }
            }

            uint32_t sched_t = 0;
            if (remote_climate_raw_tick_to_schedule(cmd, raw_tick, do_prewake, sched_t)) {
                s_tick.store(sched_t, std::memory_order_release);
            } else {
                s_tick.store(0U, std::memory_order_release);
            }

            // Emit M-CAN frames for this tick
            emit_mcan_frames_for_tick(cmd, raw_tick, do_prewake);

            // Emit local I-CAN 0x39B frames using the single shared deterministic emitter
            if (!is_remote) {
                can_bus_t local_ican = static_cast<can_bus_t>(ep.port);
                IcanFrameSink local_sink = { local_ican_sink_emit, &local_ican };
                emit_ican_frames_for_tick(cmd, raw_tick, awake, do_prewake, sp_raw,
                                          s_session_counter, local_sink, front_defrost);
            }

            vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(CLIMATE_TICK_MS));
        }

        if (preempted) {
            ESP_LOGI(TAG, "Remote climate %s preempted at tick %lu",
                     cmd == ClimateCmd::START ? "START" : "STOP",
                     (unsigned long)s_tick.load(std::memory_order_relaxed));
            break;
        }

        if (aborted) {
            s_replaying.store(false, std::memory_order_release);
            s_session_running.store(false, std::memory_order_release);
            if (cmd == ClimateCmd::START) {
                clear_handoff_snapshot_on_start_failure();
            }
            publish_climate_state(false, true);
            break;
        }

        // Check 0x2AD feedback: retry once if the car contradicted the command
        const uint8_t reported = s_car_climate.load(std::memory_order_relaxed);
        tx_stats_log(cmd == ClimateCmd::START ? "START" : "STOP");
        const uint8_t want = (cmd == ClimateCmd::START) ? 1U : (cmd == ClimateCmd::STOP ? 2U : 0U);
        if (want != 0U && reported != 0U && reported != want && s_retries < CLIMATE_RETRIES) {
            s_retries++;
            ESP_LOGW(TAG, "Remote climate %s not confirmed by 0x2AD (got %u, want %u); retrying (%u/%u)",
                     cmd == ClimateCmd::START ? "START" : "STOP",
                     static_cast<unsigned>(reported), static_cast<unsigned>(want),
                     static_cast<unsigned>(s_retries), static_cast<unsigned>(CLIMATE_RETRIES));
            continue;
        }

        const uint32_t finish_ms = now_ms_u32();
        s_replaying.store(false, std::memory_order_release);
        if (cmd == ClimateCmd::START) {
            if (reported == 2U) {
                s_session_running.store(false, std::memory_order_release);
                s_car_climate.store(0U, std::memory_order_relaxed);
                clear_handoff_snapshot_on_start_failure();
                ESP_LOGW(TAG, "Remote climate START sequence ended without confirmation (0x2AD=%u)",
                         static_cast<unsigned>(reported));
                publish_climate_state(false, true);
            } else {
                s_session_running.store(true, std::memory_order_release);
                s_start_time_ms.store(finish_ms, std::memory_order_relaxed);
                const uint8_t req_front = s_front_seats.load(std::memory_order_relaxed);
                const uint8_t req_rear  = s_rear_seats.load(std::memory_order_relaxed);
                if (req_front != 0U || req_rear != 0U) {
                    bool armed = false;
                    portENTER_CRITICAL(&s_handoff_mux);
                    armed = s_post_start_seats.arm(finish_ms, req_front, req_rear, reported == 1U);
                    portEXIT_CRITICAL(&s_handoff_mux);
                    s_post_start_seats_pending.store(armed, std::memory_order_release);
                    ESP_LOGI(TAG, "Armed post-confirmation seat comfort apply (0x2AD=%u, seats=0x%02X/0x%02X)",
                             static_cast<unsigned>(reported),
                             static_cast<unsigned>(req_front),
                             static_cast<unsigned>(req_rear));
                }
                ESP_LOGI(TAG, "Remote climate START sequence complete (0x2AD=%u)", static_cast<unsigned>(reported));
                publish_climate_state(true, true);
            }
        } else {
            s_session_running.store(false, std::memory_order_release);
            s_car_climate.store(0U, std::memory_order_relaxed);
            ESP_LOGI(TAG, "Remote climate STOP sequence complete (0x2AD=%u)", static_cast<unsigned>(reported));
            publish_climate_state(false, true);
        }
        break;
    }

    // If preempted while a remote plan is still running and the new request cannot run on that relay,
    // send PLAN_ABORT defensively (when the new request runs on the same relay, its PLAN_INSTALL
    // replaces the running plan atomically).
    if (is_remote && active_remote_plan_id != 0U && s_requested.load(std::memory_order_acquire)) {
        const BusEndpoint next_ep = resolve_ican_endpoint();
        if (next_ep.kind != BusEndpointKind::REMOTE || relay_id != next_ep.relay_id) {
            relay_link_send_plan_abort(relay_id, active_remote_plan_id);
        }
    }

    if (fast_held && !relay_id.empty()) {
        relay_link_release_fast(relay_id);
    }
    if (!s_requested.load(std::memory_order_acquire)) {
        s_replaying.store(false, std::memory_order_release);
    }
}

static void persist_handoff_preferences_to_fs(const RemoteClimateHandoffConfig& cfg) {
    const char* target_path = "/spiffs/preferences.json";
    const char* tmp_path    = "/spiffs/preferences.json.rc.tmp";

    cJSON* root = nullptr;
    FILE* f = fopen(target_path, "r");
    if (f) {
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (sz > 0 && sz <= 8192) {
#if CONFIG_SPIRAM
            char* buf = static_cast<char*>(heap_caps_malloc_prefer(
                static_cast<size_t>(sz) + 1, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
            char* buf = static_cast<char*>(malloc(static_cast<size_t>(sz) + 1));
#endif
            if (buf) {
                size_t n = fread(buf, 1, static_cast<size_t>(sz), f);
                buf[n] = '\0';
                cJSON* parsed = cJSON_Parse(buf);
                free(buf);
                if (parsed && cJSON_IsObject(parsed)) {
                    root = parsed;
                } else if (parsed) {
                    cJSON_Delete(parsed);
                }
            }
        }
        fclose(f);
    }
    if (!root) {
        root = cJSON_CreateObject();
    }
    if (!root) return;

    cJSON* ho = cJSON_CreateObject();
    if (!ho) {
        cJSON_Delete(root);
        return;
    }
    cJSON_AddBoolToObject(ho, "enabled", cfg.enabled);
    cJSON_AddBoolToObject(ho, "temperature", cfg.temperature);
    cJSON_AddBoolToObject(ho, "steering_heat", cfg.steering_heat);
    cJSON_AddBoolToObject(ho, "seats", cfg.seats);
    cJSON_AddBoolToObject(ho, "rear_defrost", cfg.rear_defrost);
    cJSON_AddBoolToObject(ho, "front_defrost", cfg.front_defrost);
    if (cJSON_GetObjectItemCaseSensitive(root, "remote_climate_handoff")) {
        cJSON_ReplaceItemInObjectCaseSensitive(root, "remote_climate_handoff", ho);
    } else {
        cJSON_AddItemToObject(root, "remote_climate_handoff", ho);
    }

    char* rendered = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!rendered) return;

    const size_t len = strlen(rendered);
    FILE* wf = fopen(tmp_path, "w");
    if (!wf) {
        free(rendered);
        return;
    }
    const bool ok = (fwrite(rendered, 1, len, wf) == len) && (fflush(wf) == 0) && (fclose(wf) == 0);
    free(rendered);
    if (!ok || rename(tmp_path, target_path) != 0) {
        remove(tmp_path);
        ESP_LOGW(TAG, "Failed persisting remote_climate_handoff to preferences.json");
    }
}

static void publish_handoff_state(const RemoteClimateHandoffConfig& cfg) {
    char buf[160];
    snprintf(buf, sizeof(buf),
             "{\"enabled\":%s,\"temperature\":%s,\"steering_heat\":%s,\"seats\":%s,\"rear_defrost\":%s,\"front_defrost\":%s}",
             cfg.enabled ? "true" : "false",
             cfg.temperature ? "true" : "false",
             cfg.steering_heat ? "true" : "false",
             cfg.seats ? "true" : "false",
             cfg.rear_defrost ? "true" : "false",
             cfg.front_defrost ? "true" : "false");
    mqtt_mgr_publish_entity_state("remote_climate_handoff", buf);
    broadcast_ws_state("remote_climate_handoff", buf);
}

static void apply_remote_climate_handoff(const RemoteClimateHandoffSnapshot& snap,
                                         const RemoteClimateHandoffConfig& cfg) {
    int dispatched = 0;

    // 1. Cabin Temperature (+ wake HVAC if currently Off + Sync zones)
    if (cfg.temperature && snap.has_temp) {
        bool hvac_off = false;
        can_bus_t mcan_bus = CAN_BUS_0;
        get_mcan_bus(&mcan_bus);
        uint8_t f383[8] = {0}, f384[8] = {0};
        uint8_t dlc = 0;
        if (get_cached_can_frame(0x383U, f383, &dlc, mcan_bus, true) && dlc >= 5U && (f383[4] & 0x07U) == 0x02U) {
            hvac_off = true;
        } else if (get_cached_can_frame(0x384U, f384, &dlc, mcan_bus, true) && dlc >= 4U && (f384[3] & 0x0FU) == 0x00U) {
            hvac_off = true;
        }
        if (hvac_off) {
            if (queue_entity_command("climate_power", "Climate On (Auto)")) {
                dispatched++;
                vTaskDelay(pdMS_TO_TICKS(200));
            }
        }

        const int temp_f = handoff_temp_c_to_cabin_f(snap.target_temp_c);
        char temp_label[16];
        snprintf(temp_label, sizeof(temp_label), "%d°F", temp_f);
        if (queue_entity_command("climate_driver_temp", temp_label)) {
            dispatched++;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
        if (queue_entity_command("climate_sync_toggle", "Sync Passenger to Driver")) {
            dispatched++;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
    }

    // 2. Front Windshield Defrost
    if (cfg.front_defrost && (snap.options & HANDOFF_OPT_FRONT_DEFROST) != 0U) {
        if (queue_entity_command("climate_front_defrost", "Front Defrost On")) {
            dispatched++;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
    }

    // 3. Rear Defrost & Heated Mirrors
    if (cfg.rear_defrost && (snap.options & HANDOFF_OPT_REAR_DEFROST) != 0U) {
        if (queue_entity_command("climate_rear_defrost", "Defroster & Mirrors On")) {
            dispatched++;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
    }

    // 4. Heated Steering Wheel
    if (cfg.steering_heat && (snap.options & HANDOFF_OPT_STEERING_HEAT) != 0U) {
        if (queue_entity_command("heated_steering_wheel_toggle", "Heated Steering Wheel On")) {
            dispatched++;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
    }

    // 5. Seat Comfort (front & rear)
    if (cfg.seats) {
        struct SeatDispatch {
            const char* entity_id;
            uint8_t     level;
            bool        is_rear;
        };
        const SeatDispatch items[4] = {
            { "drivers_seat_comfort",    static_cast<uint8_t>((snap.front_seats >> 4) & 0x0FU), false },
            { "passengers_seat_comfort", static_cast<uint8_t>(snap.front_seats & 0x0FU),        false },
            { "rear_left_seat_comfort",  static_cast<uint8_t>((snap.rear_seats >> 4) & 0x0FU),  true  },
            { "rear_right_seat_comfort", static_cast<uint8_t>(snap.rear_seats & 0x0FU),         true  },
        };
        for (const auto& it : items) {
            const char* label = handoff_seat_level_to_label(it.level, it.is_rear);
            if (label && queue_entity_command(it.entity_id, label)) {
                dispatched++;
                vTaskDelay(pdMS_TO_TICKS(150));
            }
        }
    }

    if (dispatched > 0) {
        ESP_LOGI(TAG, "Remote climate handoff applied on EV Ready (%d commands, source=%u, temp=%.1fC, opts=0x%02X, seats=0x%02X/0x%02X)",
                 dispatched, static_cast<unsigned>(snap.source), snap.target_temp_c,
                 static_cast<unsigned>(snap.options),
                 static_cast<unsigned>(snap.front_seats),
                 static_cast<unsigned>(snap.rear_seats));
        track_popup_show_info("Remote Climate Applied");
    }
}

static void apply_post_start_seat_comfort(uint8_t front_seats, uint8_t rear_seats) {
    can_bus_t mcan_bus = CAN_BUS_0;
    get_mcan_bus(&mcan_bus);

    struct SeatTarget {
        const char* entity_id;
        uint32_t    rx_can_id;
        uint32_t    fallback_rx_can_id;
        uint8_t     level;
        bool        is_rear;
    };
    const SeatTarget targets[4] = {
        { "drivers_seat_comfort",    0x496U, 0U,     static_cast<uint8_t>((front_seats >> 4) & 0x0FU), false },
        { "passengers_seat_comfort", 0x475U, 0x49CU, static_cast<uint8_t>(front_seats & 0x0FU),        false },
        { "rear_left_seat_comfort",  0x438U, 0U,     static_cast<uint8_t>((rear_seats >> 4) & 0x0FU),  true  },
        { "rear_right_seat_comfort", 0x453U, 0U,     static_cast<uint8_t>(rear_seats & 0x0FU),         true  },
    };

    int dispatched = 0;
    int skipped_latched = 0;
    for (const auto& t : targets) {
        const char* label = handoff_seat_level_to_label(t.level, t.is_rear);
        if (!label) {
            continue;
        }
        uint8_t rx_data[8] = {0};
        uint8_t rx_dlc = 0;
        bool has_rx = get_cached_can_frame(t.rx_can_id, rx_data, &rx_dlc, mcan_bus, true) && rx_dlc >= 1U;
        if (!has_rx && t.fallback_rx_can_id != 0U) {
            has_rx = get_cached_can_frame(t.fallback_rx_can_id, rx_data, &rx_dlc, mcan_bus, true) && rx_dlc >= 1U;
        }
        if (has_rx && handoff_seat_rx_matches_level(rx_data[0], t.level, t.is_rear)) {
            skipped_latched++;
            continue;
        }
        if (queue_entity_command(t.entity_id, label)) {
            dispatched++;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
    }

    ESP_LOGI(TAG, "Post-confirmation remote climate seats complete (%d dispatched, %d already latched, seats=0x%02X/0x%02X)",
             dispatched, skipped_latched,
             static_cast<unsigned>(front_seats), static_cast<unsigned>(rear_seats));
}

static void handle_idle_monitoring(void) {
    const uint32_t now_ms = now_ms_u32();

    // 0a. Persist any BLE/MQTT-updated handoff config safely on internal-DRAM REMOTE_CLIM task
    if (s_handoff_persist_dirty.exchange(false, std::memory_order_acq_rel)) {
        RemoteClimateHandoffConfig cfg_copy;
        portENTER_CRITICAL(&s_handoff_mux);
        cfg_copy = s_handoff_cfg;
        portEXIT_CRITICAL(&s_handoff_mux);
        persist_handoff_preferences_to_fs(cfg_copy);
        publish_handoff_state(cfg_copy);
    }

    // 0b. Check pending Remote Climate -> Drive Start (EV Ready) handoff settle timer
    if (s_handoff_pending_flag.load(std::memory_order_acquire)) {
        RemoteClimateHandoffSnapshot snap_to_apply;
        RemoteClimateHandoffConfig cfg_copy;
        bool ready = false;
        bool pending_left = false;
        portENTER_CRITICAL(&s_handoff_mux);
        cfg_copy = s_handoff_cfg;
        ready = s_handoff_tracker.poll_ready_to_apply(now_ms, cfg_copy, snap_to_apply);
        pending_left = s_handoff_tracker.pending_apply;
        portEXIT_CRITICAL(&s_handoff_mux);
        s_handoff_pending_flag.store(pending_left, std::memory_order_release);
        if (ready) {
            apply_remote_climate_handoff(snap_to_apply, cfg_copy);
            return;
        }
    }

    // 0c. Check pending post-0x2AD-confirmation seat comfort apply
    if (s_post_start_seats_pending.load(std::memory_order_acquire)) {
        const bool running = s_session_running.load(std::memory_order_acquire);
        const bool ev_ready = s_handoff_ev_ready.load(std::memory_order_acquire);
        uint8_t front_to_apply = 0U;
        uint8_t rear_to_apply = 0U;
        bool ready = false;
        bool pending_left = false;
        portENTER_CRITICAL(&s_handoff_mux);
        ready = s_post_start_seats.poll_ready(now_ms, running, ev_ready, front_to_apply, rear_to_apply);
        pending_left = s_post_start_seats.pending;
        portEXIT_CRITICAL(&s_handoff_mux);
        s_post_start_seats_pending.store(pending_left, std::memory_order_release);
        if (ready) {
            apply_post_start_seat_comfort(front_to_apply, rear_to_apply);
            return;
        }
    }

    // 1. Evaluate pending_stop TTL / reconnect auto-fire (when remote I-CAN relay was offline at STOP)
    if (s_pending_stop_active.load(std::memory_order_acquire)) {
        const BusEndpoint ep = resolve_ican_endpoint();
        const bool relay_ready = is_ican_endpoint_ready(ep);
        const bool car_off = (s_car_climate.load(std::memory_order_relaxed) == 2U);

        PendingStopTracker::PollAction act = PendingStopTracker::PollAction::NONE;
        if (s_climate_mutex) xSemaphoreTake(s_climate_mutex, portMAX_DELAY);
        act = s_pending_stop.poll(now_ms, relay_ready, car_off);
        if (!s_pending_stop.active) {
            s_pending_stop_active.store(false, std::memory_order_release);
            s_pending_stop_relay_id[0] = '\0';
        }
        if (s_climate_mutex) xSemaphoreGive(s_climate_mutex);

        if (act == PendingStopTracker::PollAction::FIRE) {
            ESP_LOGI(TAG, "Remote I-CAN relay back READY; firing pending_stop sequence");
            s_session_running.store(false, std::memory_order_release);
            s_cmd.store(static_cast<uint8_t>(ClimateCmd::STOP), std::memory_order_release);
            s_requested.store(true, std::memory_order_release);
            publish_climate_state(false, false);
            return;
        }
        if (act == PendingStopTracker::PollAction::EXPIRED) {
            ESP_LOGI(TAG, "Cleared pending_stop (%s)",
                     car_off ? "0x2AD reported OFF" : "session duration TTL expired");
            s_session_running.store(false, std::memory_order_release);
            if (car_off) {
                s_car_climate.store(0U, std::memory_order_relaxed);
            }
            publish_climate_state(false, true);
            return;
        }
    }

    // 2. If an autonomous session is running, check EV Ready takeover, external 0x2AD shutdown, or auto-stop timer
    if (s_session_running.load(std::memory_order_acquire)) {
        if (s_handoff_ev_ready.load(std::memory_order_acquire)) {
            s_session_running.store(false, std::memory_order_release);
            ESP_LOGI(TAG, "Remote climate session handed over to driver (EV Ready); disarming auto-stop timer");
            publish_climate_state(false, true);
            return;
        }
        if (s_car_climate.load(std::memory_order_relaxed) == 2U) {
            s_session_running.store(false, std::memory_order_release);
            s_car_climate.store(0U, std::memory_order_relaxed);
            ESP_LOGI(TAG, "Remote climate ended externally (0x2AD reported OFF)");
            publish_climate_state(false, true);
            return;
        }
        const uint32_t dur = s_duration_sec.load(std::memory_order_relaxed);
        if (dur > 0U && (now_ms - s_start_time_ms.load(std::memory_order_relaxed)) >= (dur * 1000ULL)) {
            ESP_LOGI(TAG, "Remote climate session duration (%lu s) expired; triggering stop", (unsigned long)dur);
            s_preserve_handoff_on_next_stop.store(true, std::memory_order_release);
            remote_climate_stop();
        }
    }
}

static void remote_climate_task(void* pvParameters) {
    (void)pvParameters;
    ESP_LOGI(TAG, "E-GMP Remote Climate background task started (dual-bus M-CAN + local/remote I-CAN)");

    while (true) {
        if (s_requested.exchange(false, std::memory_order_acq_rel)) {
            const ClimateCmd cmd = static_cast<ClimateCmd>(s_cmd.load(std::memory_order_acquire));
            if (cmd != ClimateCmd::NONE) {
                run_climate_sequence(cmd);
            }
            continue;
        }

        handle_idle_monitoring();
        if (s_requested.load(std::memory_order_acquire)) {
            continue;
        }

        if (s_handoff_pending_flag.load(std::memory_order_acquire) ||
            s_post_start_seats_pending.load(std::memory_order_acquire)) {
            // Post-EV-Ready or post-START confirmation settle window active: poll at 200 ms
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(200));
        } else if (s_session_running.load(std::memory_order_acquire) ||
            s_pending_stop_active.load(std::memory_order_acquire)) {
            // Active climate session or pending_stop TTL: poll at 1 Hz (instant notify on stop/ready)
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
        } else {
            // Idle: sleep indefinitely until remote_climate_start/stop or EV Ready notifies this task
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        }
    }
}

void remote_climate_load_preferences(void) {
    RemoteClimateHandoffConfig cfg; // Defaults: enabled=false, temp/steer/seats/rear=true, front=false
    FILE* f = fopen("/spiffs/preferences.json", "r");
    if (f) {
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (sz > 0 && sz <= 8192) {
#if CONFIG_SPIRAM
            char* buf = static_cast<char*>(heap_caps_malloc_prefer(
                static_cast<size_t>(sz) + 1, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
            char* buf = static_cast<char*>(malloc(static_cast<size_t>(sz) + 1));
#endif
            if (buf) {
                size_t n = fread(buf, 1, static_cast<size_t>(sz), f);
                buf[n] = '\0';
                cJSON* root = cJSON_Parse(buf);
                free(buf);
                if (root) {
                    cJSON* ho = cJSON_GetObjectItemCaseSensitive(root, "remote_climate_handoff");
                    if (cJSON_IsObject(ho)) {
                        auto read_bool = [&](const char* key, bool def_val) -> bool {
                            cJSON* it = cJSON_GetObjectItemCaseSensitive(ho, key);
                            return cJSON_IsBool(it) ? cJSON_IsTrue(it) : def_val;
                        };
                        cfg.enabled       = read_bool("enabled", cfg.enabled);
                        cfg.temperature   = read_bool("temperature", cfg.temperature);
                        cfg.steering_heat = read_bool("steering_heat", cfg.steering_heat);
                        cfg.seats         = read_bool("seats", cfg.seats);
                        cfg.rear_defrost  = read_bool("rear_defrost", cfg.rear_defrost);
                        cfg.front_defrost = read_bool("front_defrost", cfg.front_defrost);
                    }
                    cJSON_Delete(root);
                }
            }
        }
        fclose(f);
    }

    portENTER_CRITICAL(&s_handoff_mux);
    s_handoff_cfg = cfg;
    portEXIT_CRITICAL(&s_handoff_mux);

    ESP_LOGI(TAG, "Remote climate handoff prefs: enabled=%d temp=%d steer=%d seats=%d rear=%d front=%d",
             cfg.enabled ? 1 : 0, cfg.temperature ? 1 : 0, cfg.steering_heat ? 1 : 0,
             cfg.seats ? 1 : 0, cfg.rear_defrost ? 1 : 0, cfg.front_defrost ? 1 : 0);
}

void remote_climate_get_handoff_config(remote_climate_handoff_cfg_t* out) {
    if (!out) return;
    RemoteClimateHandoffConfig cfg;
    portENTER_CRITICAL(&s_handoff_mux);
    cfg = s_handoff_cfg;
    portEXIT_CRITICAL(&s_handoff_mux);
    out->enabled       = cfg.enabled;
    out->temperature   = cfg.temperature;
    out->steering_heat = cfg.steering_heat;
    out->seats         = cfg.seats;
    out->rear_defrost  = cfg.rear_defrost;
    out->front_defrost = cfg.front_defrost;
}

void remote_climate_set_handoff_config(const remote_climate_handoff_cfg_t* cfg, bool persist) {
    if (!cfg) return;
    RemoteClimateHandoffConfig next;
    next.enabled       = cfg->enabled;
    next.temperature   = cfg->temperature;
    next.steering_heat = cfg->steering_heat;
    next.seats         = cfg->seats;
    next.rear_defrost  = cfg->rear_defrost;
    next.front_defrost = cfg->front_defrost;

    portENTER_CRITICAL(&s_handoff_mux);
    s_handoff_cfg = next;
    portEXIT_CRITICAL(&s_handoff_mux);

    ESP_LOGI(TAG, "Updated remote climate handoff prefs: enabled=%d temp=%d steer=%d seats=%d rear=%d front=%d",
             next.enabled ? 1 : 0, next.temperature ? 1 : 0, next.steering_heat ? 1 : 0,
             next.seats ? 1 : 0, next.rear_defrost ? 1 : 0, next.front_defrost ? 1 : 0);

    if (persist) {
        s_handoff_persist_dirty.store(true, std::memory_order_release);
        if (s_climate_task_handle) {
            xTaskNotifyGive(s_climate_task_handle);
        }
    } else {
        publish_handoff_state(next);
    }
}

void remote_climate_init(void) {
    if (!s_climate_mutex) {
        s_climate_mutex = xSemaphoreCreateMutex();
    }
    remote_climate_load_preferences();
    if (!s_plan_entries) {
#if CONFIG_SPIRAM
        s_plan_entries = static_cast<RelayPlanEntry*>(
            heap_caps_malloc_prefer(RELAY_MAX_PLAN_ENTRIES * sizeof(RelayPlanEntry), 2,
                                    MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
        s_plan_entries = static_cast<RelayPlanEntry*>(
            malloc(RELAY_MAX_PLAN_ENTRIES * sizeof(RelayPlanEntry)));
#endif
        if (!s_plan_entries) {
            ESP_LOGE(TAG, "Failed to allocate remote climate plan buffer");
        }
    }
    BaseType_t created = xTaskCreate(remote_climate_task, "REMOTE_CLIM", 4096, nullptr, 6, &s_climate_task_handle);
    if (created != pdPASS) {
        ESP_LOGE(TAG, "Failed to create REMOTE_CLIM task (internal free: %lu B)",
                 (unsigned long)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
        return;
    }
    ESP_LOGI(TAG, "Remote climate subsystem initialized");
}

esp_err_t remote_climate_start_with_seats(float target_temp_c, uint16_t options,
                                          remote_climate_seats_t seats, uint32_t duration_sec) {
    const BusEndpoint ican_ep = resolve_ican_endpoint();
    if (!is_ican_endpoint_ready(ican_ep)) {
        if (ican_ep.kind == BusEndpointKind::REMOTE) {
            ESP_LOGW(TAG, "Cannot start remote climate: I-CAN relay %s is offline", ican_ep.relay_id);
        } else {
            ESP_LOGW(TAG, "Cannot start remote climate: I-CAN is not configured or unavailable");
        }
        return ESP_ERR_INVALID_STATE;
    }

    can_bus_t mcan_bus = CAN_BUS_0;
    if (!get_mcan_bus(&mcan_bus)) {
        ESP_LOGW(TAG, "Cannot start remote climate: M-CAN is not configured or unavailable");
        return ESP_ERR_INVALID_STATE;
    }

    // Auto-convert Fahrenheit input (e.g., 72.0 F) to Celsius
    if (target_temp_c > 40.0f) {
        target_temp_c = (target_temp_c - 32.0f) * 5.0f / 9.0f;
    }
    if (target_temp_c < 14.0f) target_temp_c = 14.0f;
    if (target_temp_c > 32.0f) target_temp_c = 32.0f;

    const uint8_t sp_raw = encode_setpoint_raw(target_temp_c);
    const uint16_t clean_opts = static_cast<uint16_t>(
        options & (REMOTE_CLIMATE_OPT_FRONT_DEFROST |
                   REMOTE_CLIMATE_OPT_REAR_DEFROST |
                   REMOTE_CLIMATE_OPT_STEERING_HEAT));
    const uint8_t front_seats = static_cast<uint8_t>(
        (sanitize_seat_level(seats.driver) << 4) | sanitize_seat_level(seats.passenger));
    const uint8_t rear_seats = static_cast<uint8_t>(
        (sanitize_seat_level(seats.rear_left) << 4) | sanitize_seat_level(seats.rear_right));
    const uint32_t eff_dur = duration_sec > 0 ? duration_sec : 900U;

    if (s_climate_mutex) {
        xSemaphoreTake(s_climate_mutex, portMAX_DELAY);
    }

    // Allow a start to take over the cooldown tail of a stop sequence (past CLIMATE_STOP_STROBE_END)
    if (is_sequence_active()) {
        const ClimateCmd cur = static_cast<ClimateCmd>(s_cmd.load(std::memory_order_acquire));
        const uint32_t t = s_tick.load(std::memory_order_acquire);
        const bool picking_up = !s_replaying.load(std::memory_order_acquire);
        if (cur == ClimateCmd::STOP && (picking_up || t > CLIMATE_STOP_STROBE_END)) {
            s_requested.store(false, std::memory_order_release);
        } else {
            if (s_climate_mutex) {
                xSemaphoreGive(s_climate_mutex);
            }
            ESP_LOGW(TAG, "Remote climate sequence already in progress");
            return ESP_ERR_INVALID_STATE;
        }
    }

    // Any new START clears any armed pending_stop immediately (§7.3)
    s_pending_stop.on_start_requested();
    s_pending_stop_active.store(false, std::memory_order_release);
    s_pending_stop_relay_id[0] = '\0';

    s_target_temp_c.store(target_temp_c, std::memory_order_relaxed);
    s_setpoint_raw.store(sp_raw, std::memory_order_relaxed);
    s_options.store(clean_opts, std::memory_order_relaxed);
    s_front_seats.store(front_seats, std::memory_order_relaxed);
    s_rear_seats.store(rear_seats, std::memory_order_relaxed);
    s_duration_sec.store(eff_dur, std::memory_order_relaxed);
    s_start_time_ms.store(now_ms_u32(), std::memory_order_relaxed);
    s_cmd.store(static_cast<uint8_t>(ClimateCmd::START), std::memory_order_release);
    s_requested.store(true, std::memory_order_release);

    portENTER_CRITICAL(&s_handoff_mux);
    s_handoff_tracker.on_cando_start(target_temp_c, clean_opts, front_seats, rear_seats);
    s_post_start_seats.clear();
    portEXIT_CRITICAL(&s_handoff_mux);
    s_handoff_pending_flag.store(false, std::memory_order_release);
    s_post_start_seats_pending.store(false, std::memory_order_release);
    s_handoff_oem_observing.store(false, std::memory_order_relaxed);

    if (s_climate_mutex) {
        xSemaphoreGive(s_climate_mutex);
    }

    // Non-blocking: wake transceivers, MCP2518FD, and Active power tier, then hand off to REMOTE_CLIM
    const bool is_remote = (ican_ep.kind == BusEndpointKind::REMOTE);
    can_engine_wake_from_standby();
    power_mgr_request_active(is_remote ? 25000U : 20000U);

    if (s_climate_task_handle) {
        xTaskNotifyGive(s_climate_task_handle);
    }

    if (is_remote) {
        ESP_LOGI(TAG, "Queued remote climate START (I-CAN=relay:%s port %u, M-CAN=CAN%d): %.1f C (raw 0x%02X), opts=0x%02X, seats=0x%02X/0x%02X, dur=%lu s",
                 ican_ep.relay_id, static_cast<unsigned>(ican_ep.port), static_cast<int>(mcan_bus),
                 target_temp_c, sp_raw, clean_opts, front_seats, rear_seats, (unsigned long)eff_dur);
        // Defer publish_climate_state(true) until PLAN_ACK succeeds on REMOTE_CLIM (§7.2)
    } else {
        ESP_LOGI(TAG, "Queued remote climate START (I-CAN=CAN%u, M-CAN=CAN%d): %.1f C (raw 0x%02X), opts=0x%02X, seats=0x%02X/0x%02X, dur=%lu s",
                 static_cast<unsigned>(ican_ep.port), static_cast<int>(mcan_bus),
                 target_temp_c, sp_raw, clean_opts, front_seats, rear_seats, (unsigned long)eff_dur);
        publish_climate_state(true, false);
    }
    return ESP_OK;
}

esp_err_t remote_climate_start_ex(float target_temp_c, uint16_t options, uint32_t duration_sec) {
    const remote_climate_seats_t no_seats = { 0U, 0U, 0U, 0U };
    return remote_climate_start_with_seats(target_temp_c, options, no_seats, duration_sec);
}

esp_err_t remote_climate_start(float target_temp_c, bool defrost, uint32_t duration_sec) {
    uint16_t opts = defrost ? REMOTE_CLIMATE_OPT_FRONT_DEFROST : 0U;
    return remote_climate_start_ex(target_temp_c, opts, duration_sec);
}

esp_err_t remote_climate_stop(void) {
    const bool user_initiated = !s_preserve_handoff_on_next_stop.exchange(false, std::memory_order_acq_rel);
    const uint32_t stop_now_ms = now_ms_u32();
    portENTER_CRITICAL(&s_handoff_mux);
    s_handoff_tracker.on_session_ended(stop_now_ms, user_initiated);
    s_post_start_seats.clear();
    const bool pending_now = s_handoff_tracker.pending_apply;
    portEXIT_CRITICAL(&s_handoff_mux);
    s_handoff_pending_flag.store(pending_now, std::memory_order_release);
    s_post_start_seats_pending.store(false, std::memory_order_release);
    s_handoff_oem_observing.store(false, std::memory_order_relaxed);

    const BusEndpoint ican_ep = resolve_ican_endpoint();
    if (!is_ican_endpoint_ready(ican_ep)) {
        if (ican_ep.kind == BusEndpointKind::REMOTE && ican_ep.relay_id[0] != '\0') {
            const bool active_now = remote_climate_is_active();
            if (active_now) {
                const uint32_t cur_ms = now_ms_u32();
                const uint32_t dur_sec = s_duration_sec.load(std::memory_order_relaxed);
                const uint32_t start_ms = s_start_time_ms.load(std::memory_order_relaxed);
                uint32_t ttl_ms = (dur_sec > 0U ? dur_sec : 900U) * 1000U;
                if (start_ms != 0U) {
                    const uint32_t elapsed_ms = cur_ms - start_ms;
                    ttl_ms = (elapsed_ms >= ttl_ms) ? 0U : (ttl_ms - elapsed_ms);
                }
                bool armed = false;
                if (s_climate_mutex) xSemaphoreTake(s_climate_mutex, portMAX_DELAY);
                armed = s_pending_stop.arm(cur_ms, ttl_ms);
                if (armed) {
                    s_pending_stop_active.store(true, std::memory_order_release);
                    memcpy(s_pending_stop_relay_id, ican_ep.relay_id, sizeof(s_pending_stop_relay_id));
                } else {
                    s_pending_stop_active.store(false, std::memory_order_release);
                    s_pending_stop_relay_id[0] = '\0';
                }
                if (s_climate_mutex) xSemaphoreGive(s_climate_mutex);

                if (armed && s_climate_task_handle) {
                    xTaskNotifyGive(s_climate_task_handle);
                }
                ESP_LOGW(TAG, "Cannot stop remote climate: I-CAN relay %s offline (pending_stop=%s, ttl=%lu ms)",
                         ican_ep.relay_id, armed ? "armed" : "expired", (unsigned long)ttl_ms);
            } else {
                ESP_LOGW(TAG, "Cannot stop remote climate: I-CAN relay %s offline", ican_ep.relay_id);
            }
            return ESP_ERR_INVALID_STATE;
        }

        ESP_LOGW(TAG, "Cannot stop remote climate: I-CAN is not configured or unavailable");
        bool was_running = s_session_running.exchange(false, std::memory_order_acq_rel);
        if (was_running) {
            publish_climate_state(false);
        }
        return ESP_ERR_INVALID_STATE;
    }

    if (s_climate_mutex) {
        xSemaphoreTake(s_climate_mutex, portMAX_DELAY);
    }

    s_pending_stop.clear();
    s_pending_stop_active.store(false, std::memory_order_release);
    s_pending_stop_relay_id[0] = '\0';

    s_session_running.store(false, std::memory_order_release);
    s_cmd.store(static_cast<uint8_t>(ClimateCmd::STOP), std::memory_order_release);
    s_requested.store(true, std::memory_order_release);

    if (s_climate_mutex) {
        xSemaphoreGive(s_climate_mutex);
    }

    const bool is_remote = (ican_ep.kind == BusEndpointKind::REMOTE);
    can_engine_wake_from_standby();
    power_mgr_request_active(is_remote ? 25000U : 15000U);

    if (s_climate_task_handle) {
        xTaskNotifyGive(s_climate_task_handle);
    }

    if (is_remote) {
        ESP_LOGI(TAG, "Queued remote climate STOP telegram on I-CAN (relay:%s port %u)",
                 ican_ep.relay_id, static_cast<unsigned>(ican_ep.port));
    } else {
        ESP_LOGI(TAG, "Queued remote climate STOP telegram on I-CAN (CAN%u)",
                 static_cast<unsigned>(ican_ep.port));
    }
    publish_climate_state(false, false);
    return ESP_OK;
}

bool remote_climate_is_active(void) {
    if (s_session_running.load(std::memory_order_acquire)) {
        return true;
    }
    return is_sequence_active() &&
           (static_cast<ClimateCmd>(s_cmd.load(std::memory_order_acquire)) == ClimateCmd::START);
}

void remote_climate_get_status(bool* active, float* target_temp, bool* defrost, uint32_t* remaining_sec) {
    bool act = remote_climate_is_active();
    if (active) *active = act;
    if (target_temp) *target_temp = s_target_temp_c.load(std::memory_order_relaxed);
    if (defrost) *defrost = (s_options.load(std::memory_order_relaxed) & REMOTE_CLIMATE_OPT_FRONT_DEFROST) != 0U;
    if (remaining_sec) {
        if (!act) {
            *remaining_sec = 0;
        } else {
            uint32_t now_ms = now_ms_u32();
            uint32_t elapsed_sec = (now_ms - s_start_time_ms.load(std::memory_order_relaxed)) / 1000ULL;
            uint32_t dur = s_duration_sec.load(std::memory_order_relaxed);
            *remaining_sec = (elapsed_sec >= dur) ? 0 : (dur - elapsed_sec);
        }
    }
}
