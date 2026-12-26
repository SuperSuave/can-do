#include "remote_climate.h"
#include "can.h"
#include "can_engine.h"
#include "parser.h"
#include "api.h"
#include "mqtt_mgr.h"
#include "power_mgr.h"
#include "driver/twai.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include <atomic>
#include <cmath>
#include <cstring>

static const char* TAG = "REMOTE_CLIMATE";

// ============================================================================
// Empirically Verified E-GMP Dual-Bus Remote Climate Protocol (M-CAN + I-CAN)
// ============================================================================
// - M-CAN (car bus):  0x4F1 (session/wake), 0x4A2 (request/apply), 0x0C7 (opcode/trailer),
//                     0x4DD (HU state), 0x4EB (HU active flag override)
// - I-CAN (TMU bus):  0x39B (session open, 5 Hz running heartbeat, and stop telegram)
// - Feedback (any):   0x2AD (or Ioniq 6 0x0A82AA03) bytes 0..1 (04 01 = climate on, 00 02 = climate off)
// - Setpoint code:    raw = 2 * T_c - 28  (14.0 C = 0x00, 17.0 C = 0x06, 22.0 C = 0x10, 25.0 C = 0x16)

static constexpr uint32_t CLIMATE_WAKE_FRAME_ID      = 0x4F1U;
static constexpr uint32_t CLIMATE_REQUEST_FRAME_ID   = 0x4A2U;
static constexpr uint32_t CLIMATE_OPCODE_FRAME_ID    = 0x0C7U;
static constexpr uint32_t CLIMATE_TMU_FRAME_ID       = 0x39BU;
static constexpr uint32_t CLIMATE_STATE_FRAME_ID     = 0x4DDU;
static constexpr uint32_t CLIMATE_HU_STATUS_FRAME_ID = 0x4EBU;

// 40 ms base tick schedule (matches verified climate.c)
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

static constexpr uint8_t  CLIMATE_RETRIES              = 1U;
static constexpr int16_t  CLIMATE_SETPOINT_MIN_TENTHS  = 140;  // 14.0 C -> 0x00
static constexpr int16_t  CLIMATE_SETPOINT_MAX_TENTHS  = 320;  // 32.0 C -> 0x24

enum class ClimateCmd : uint8_t {
    NONE  = 0,
    START = 1,
    STOP  = 2,
};

// Fixed M-CAN payloads
static const uint8_t WAKE_DATA[8]           = { 0x00U, 0xD0U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t IDLE_DATA[8]           = { 0x00U, 0xC0U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t SESSION_OPEN_DATA[8]   = { 0x00U, 0x00U, 0xF3U, 0x43U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t SESSION_COMMIT_DATA[8] = { 0x00U, 0x00U, 0xF3U, 0xC3U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t OPCODE_DATA[8]         = { 0x00U, 0x00U, 0x00U, 0x01U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t TRAILER_DATA[8]        = { 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U, 0x00U };
static const uint8_t STATE_DATA[8]          = { 0x00U, 0x00U, 0x00U, 0x00U, 0x08U, 0x00U, 0x00U, 0x00U };
static const uint8_t STATE_PENDING_DATA[8]  = { 0x00U, 0x00U, 0xFEU, 0x00U, 0x08U, 0x00U, 0x00U, 0x00U };

static std::atomic<bool>     s_requested{false};
static std::atomic<bool>     s_replaying{false};
static std::atomic<bool>     s_session_running{false}; // True after a start until stop/timeout/0x2AD off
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
static constexpr uint32_t CLIMATE_AWAKE_WINDOW_MS = 2000U;

static uint8_t  s_session_counter = 0;
static uint8_t  s_retries = 0;
static SemaphoreHandle_t s_climate_mutex{nullptr};
static TaskHandle_t s_climate_task_handle{nullptr};

static bool is_sequence_active(void) {
    return s_requested.load(std::memory_order_acquire) ||
           s_replaying.load(std::memory_order_acquire);
}

static bool get_ican_bus(can_bus_t* out_bus) {
    int port = can_get_ican_bus();
    if (port < 0 || port >= CAN_BUS_COUNT) {
        return false;
    }
    can_bus_t bus = static_cast<can_bus_t>(port);
    if (!can_bus_is_available(bus)) {
        return false;
    }
    if (out_bus) *out_bus = bus;
    return true;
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

// TX diagnostics for the current sequence (task-owned), plus atomic reactive override counts
// written from the CAN RX task when shadowing conflicting head-unit frames on M-CAN.
static uint32_t s_tx_ok[CAN_BUS_COUNT]         = {};
static uint32_t s_tx_fail[CAN_BUS_COUNT]       = {};
static esp_err_t s_tx_first_err[CAN_BUS_COUNT] = {};
static uint32_t s_tx_first_id[CAN_BUS_COUNT]   = {};

static std::atomic<uint32_t> s_ov_4f1{0};
static std::atomic<uint32_t> s_ov_4dd{0};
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
    s_ov_4dd.store(0U, std::memory_order_relaxed);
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
    ESP_LOGI(TAG, "HU overrides (%s): 4F1=%lu 4DD=%lu 4EB=%lu fail=%lu",
             phase,
             (unsigned long)s_ov_4f1.load(std::memory_order_relaxed),
             (unsigned long)s_ov_4dd.load(std::memory_order_relaxed),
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

static void send_ican_frame(uint32_t id, const uint8_t data[8]) {
    can_bus_t ican = CAN_BUS_0;
    if (get_ican_bus(&ican)) {
        send_frame_on(ican, id, data);
    }
}

// Non-blocking parallel-tap shadow TX: copy the head unit's frame, overwrite only the
// session byte when it differs (preventing duplicate/loopback storms), and queue right behind it.
static void override_mcan_byte(can_bus_t mcan, const twai_message_t* msg,
                               uint8_t byte_idx, uint8_t value,
                               std::atomic<uint32_t>& counter) {
    if (msg->data_length_code <= byte_idx || msg->data_length_code > 8U) {
        return;
    }
    if (msg->data[byte_idx] == value) {
        return;
    }
    twai_message_t tx_msg = {};
    tx_msg.identifier = msg->identifier;
    tx_msg.data_length_code = msg->data_length_code;
    tx_msg.extd = msg->extd;
    tx_msg.rtr = 0;
    tx_msg.ss = 0;
    memcpy(tx_msg.data, msg->data, msg->data_length_code);
    tx_msg.data[byte_idx] = value;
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
    return static_cast<uint8_t>((tenths - CLIMATE_SETPOINT_MIN_TENTHS) / 5);
}

static uint8_t sanitize_seat_level(uint8_t level) {
    if (level >= REMOTE_CLIMATE_SEAT_OFF && level <= REMOTE_CLIMATE_SEAT_HEAT_HIGH) {
        return level;
    }
    return REMOTE_CLIMATE_SEAT_NONE;
}

// Build 0x4A2 climate start payload from options (plain start, front defrost, rear/side defrost,
// steering heat, and optional front/rear seat heating/ventilation nibbles in D5/D6).
static void build_climate_payload(uint8_t out[8], bool apply, uint16_t options,
                                  uint8_t front_seats, uint8_t rear_seats) {
    uint8_t mask   = 0x0FU;
    uint8_t commit = 0x03U;
    uint8_t extra  = 0x00U;
    const bool has_seats = (front_seats != 0U) || (rear_seats != 0U);
    if ((options & (REMOTE_CLIMATE_OPT_REAR_DEFROST | REMOTE_CLIMATE_OPT_STEERING_HEAT)) != 0U) {
        mask |= 0x40U | 0x10U;
    }
    if ((options & REMOTE_CLIMATE_OPT_REAR_DEFROST) != 0U) {
        mask |= 0x20U;
    }
    if ((options & REMOTE_CLIMATE_OPT_STEERING_HEAT) != 0U) {
        mask |= 0x80U;
    }
    if (options != 0U || has_seats) {
        commit = 0xC3U;
        extra  = 0xF0U;
    }
    out[0] = 0x00U;
    out[1] = 0x00U;
    out[2] = apply ? 0xFFU : mask;
    out[3] = commit;
    out[4] = apply ? 0xFFU : front_seats;
    out[5] = apply ? 0xFFU : rear_seats;
    out[6] = extra;
    out[7] = 0x00U;
}

// I-CAN 0x39B framing (<b0> <sp> 00 <ctr> 00 <class> <phase> 00):
// START matches upstream adaptive shape (arm bit 5):
// - Asleep (HU silent): 00 <sp> ... 00 00 opener, 00 00 ... 03 10 (ticks < 32), then 50 <sp> ... 00 00.
// - Awake (HU active):  50 <sp> ... 01 10 (ticks < 26), 50 <sp> ... 03 10 (26..31), then 50 <sp> ... 00 00.
static void send_tmu_raw(uint8_t b0, uint8_t sp, uint8_t tmu_class, uint8_t phase) {
    uint8_t data[8] = { b0, sp, 0x00U, s_session_counter, 0x00U, tmu_class, phase, 0x00U };
    s_session_counter = static_cast<uint8_t>((s_session_counter + 4U) & 0x3FU);
    send_ican_frame(CLIMATE_TMU_FRAME_ID, data);
}

static void send_tmu_session_open(bool idle_shape, uint8_t tmu_class, uint8_t phase) {
    const uint8_t state = idle_shape ? 0x00U : 0x50U;
    const uint8_t sp = idle_shape ? 0x00U : s_setpoint_raw.load(std::memory_order_relaxed);
    send_tmu_raw(state, sp, tmu_class, phase);
}

static void send_tmu_heartbeat(uint8_t b0) {
    send_tmu_raw(b0, s_setpoint_raw.load(std::memory_order_relaxed), 0x00U, 0x00U);
}

static void send_tmu_frame(uint8_t b0, uint8_t tmu_class, uint8_t phase) {
    send_tmu_raw(b0, s_setpoint_raw.load(std::memory_order_relaxed), tmu_class, phase);
}

static bool is_mcan_awake(void) {
    const uint32_t last = s_last_4f1_ms.load(std::memory_order_relaxed);
    if (last == 0U) {
        return false;
    }
    const uint32_t cur_ms = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
    const int32_t age_ms = static_cast<int32_t>(cur_ms - last);
    return age_ms <= static_cast<int32_t>(CLIMATE_AWAKE_WINDOW_MS);
}

static void send_session_frames(ClimateCmd cmd, uint32_t tick) {
    const uint32_t phase = tick % CLIMATE_SESSION_PERIOD_TICKS;

    if (phase == 3U) {
        if (cmd == ClimateCmd::START) {
            const bool idle_shape = !s_car_awake.load(std::memory_order_relaxed);
            const bool running = tick >= (CLIMATE_WAKE_LEAD_TICKS + CLIMATE_BURST_TICKS);
            if (tick < CLIMATE_WAKE_LEAD_TICKS) {
                send_tmu_session_open(idle_shape, idle_shape ? 0x03U : 0x01U, 0x10U);
            } else if (tick < CLIMATE_TRAILER_TICK) {
                send_tmu_session_open(idle_shape, 0x03U, 0x10U);
            } else {
                send_tmu_heartbeat(running ? 0x50U : 0x00U);
            }
        } else if (cmd == ClimateCmd::STOP) {
            if (tick < CLIMATE_STOP_STROBE_START) {
                send_tmu_frame(0x50U, 0x03U, 0x10U);
            } else if (tick <= CLIMATE_STOP_STROBE_END) {
                send_tmu_frame(0x40U, 0x03U, 0x14U);
            } else {
                send_tmu_frame(0x40U, 0x03U, 0x10U);
            }
        }
    } else if (phase == 4U) {
        if (cmd == ClimateCmd::START && tick < CLIMATE_TRAILER_TICK) {
            send_mcan_frame(CLIMATE_STATE_FRAME_ID, STATE_PENDING_DATA);
        } else {
            send_mcan_frame(CLIMATE_STATE_FRAME_ID, STATE_DATA);
        }
    }

    if ((tick % CLIMATE_KEEPALIVE_TICKS) == 11U) {
        send_mcan_frame(CLIMATE_WAKE_FRAME_ID, WAKE_DATA);
    }
}

static void publish_climate_state(bool active, bool include_tmu_ws = true) {
    mqtt_mgr_publish_entity_state("remote_climate", active ? "ON" : "OFF");
    mqtt_mgr_publish_entity_state("remote_climate_tmu", active ? "Remote Climate On" : "Remote Climate Off");
    broadcast_ws_state("remote_climate", active ? "ON" : "OFF");
    if (include_tmu_ws) {
        broadcast_ws_state("remote_climate_tmu", active ? "Remote Climate On" : "Remote Climate Off");
    }
}

void remote_climate_rx_hook(const twai_message_t* msg, can_bus_t rx_bus) {
    if (!msg || msg->data_length_code < 2U) {
        return;
    }

    can_bus_t mcan_bus = CAN_BUS_0;
    const bool on_mcan = get_mcan_bus(&mcan_bus) && (rx_bus == mcan_bus);

    if (on_mcan && !msg->extd && !msg->rtr) {
        const bool blocking = is_sequence_active();

        // Track M-CAN head-unit keepalive traffic (0x4F1 runs at 1 Hz while awake)
        if (msg->identifier == CLIMATE_WAKE_FRAME_ID &&
            (msg->data[1] & 0xC0U) != 0U &&
            !(blocking && msg->data[1] == 0xD0U)) {
            uint32_t now = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
            s_last_4f1_ms.store(now ? now : 1U, std::memory_order_relaxed);
        }

        // Shadow conflicting head-unit frames immediately on M-CAN while active
        if (blocking) {
            if (msg->identifier == CLIMATE_WAKE_FRAME_ID) {
                override_mcan_byte(mcan_bus, msg, 1U, 0xD0U, s_ov_4f1);
            } else if (msg->identifier == CLIMATE_STATE_FRAME_ID) {
                override_mcan_byte(mcan_bus, msg, 2U, 0xFEU, s_ov_4dd);
            } else if (msg->identifier == CLIMATE_HU_STATUS_FRAME_ID) {
                override_mcan_byte(mcan_bus, msg, 4U, 0x80U, s_ov_4eb);
            }
        }
    }

    // Track 0x2AD (or Ioniq 6 0x0A82AA03) byte 0..1: 04 01 = climate ON, 00 02 = climate OFF
    if (msg->identifier == 0x2ADU || msg->identifier == 0x0A82AA03U) {
        uint8_t state = 0U;
        if (msg->data[0] == 0x04U && msg->data[1] == 0x01U) {
            state = 1U;
        } else if (msg->data[0] == 0x00U && msg->data[1] == 0x02U) {
            state = 2U;
        }
        if (state != 0U) {
            s_car_climate.store(state, std::memory_order_relaxed);
        }
    }
}

static void remote_climate_step_tick(void) {
    const uint32_t now_ms = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);

    // Pick up newly requested command
    if (!s_replaying.load(std::memory_order_acquire)) {
        if (!s_requested.exchange(false, std::memory_order_acq_rel)) {
            // If an autonomous session is running, check external shutdown via 0x2AD or auto-stop timer
            if (s_session_running.load(std::memory_order_acquire)) {
                if (s_car_climate.load(std::memory_order_relaxed) == 2U) {
                    s_session_running.store(false, std::memory_order_release);
                    s_car_climate.store(0U, std::memory_order_relaxed);
                    ESP_LOGI(TAG, "Remote climate ended externally (0x2AD reported OFF)");
                    publish_climate_state(false, true);
                    return;
                }
                uint32_t dur = s_duration_sec.load(std::memory_order_relaxed);
                if (dur > 0 && (now_ms - s_start_time_ms.load(std::memory_order_relaxed)) >= (dur * 1000ULL)) {
                    ESP_LOGI(TAG, "Remote climate session duration (%lu s) expired; triggering stop", (unsigned long)dur);
                    remote_climate_stop();
                }
            }
            return;
        }

        s_replaying.store(true, std::memory_order_release);
        s_tick.store(0U, std::memory_order_release);
        s_car_climate.store(0U, std::memory_order_relaxed);
        s_retries = 0U;
        s_session_counter = 0U;
        tx_stats_reset();

        const ClimateCmd cmd = static_cast<ClimateCmd>(s_cmd.load(std::memory_order_acquire));
        const bool awake = is_mcan_awake();
        s_car_awake.store(awake, std::memory_order_relaxed);
        // Sleeping car: no 0x4F1 within 2 s -> run the 3 s 00 C0 + F3 43/F3 C3 preamble.
        // Awake car: the head unit sends no F3 envelope, so neither do we.
        s_do_prewake.store(cmd == ClimateCmd::START && !awake, std::memory_order_relaxed);
        ESP_LOGI(TAG, "Remote climate sequence started: %s (setpoint_raw=0x%02X, opts=0x%02X, seats=0x%02X/0x%02X, awake=%d, prewake=%d)",
                 cmd == ClimateCmd::START ? "START" : "STOP",
                 s_setpoint_raw.load(std::memory_order_relaxed),
                 s_options.load(std::memory_order_relaxed),
                 s_front_seats.load(std::memory_order_relaxed),
                 s_rear_seats.load(std::memory_order_relaxed),
                 awake ? 1 : 0,
                 s_do_prewake.load(std::memory_order_relaxed) ? 1 : 0);
    }

    // Abort cleanly if I-CAN was disconnected mid-sequence
    if (!get_ican_bus(nullptr)) {
        ESP_LOGW(TAG, "I-CAN no longer available; aborting remote climate sequence");
        s_replaying.store(false, std::memory_order_release);
        s_session_running.store(false, std::memory_order_release);
        publish_climate_state(false, true);
        return;
    }

    const ClimateCmd cmd = static_cast<ClimateCmd>(s_cmd.load(std::memory_order_acquire));
    uint32_t t = s_tick.fetch_add(1U, std::memory_order_acq_rel);

    // Sleeping-car pre-wake preamble (when no M-CAN 0x4F1 seen within 2 s):
    // 3.0 s of 0x4F1 00 C0, then F3 43 / F3 C3 envelope
    if (cmd == ClimateCmd::START && s_do_prewake.load(std::memory_order_relaxed)) {
        if (t < CLIMATE_PREWAKE_TICKS) {
            if (t < CLIMATE_BURST_TICKS || (t % CLIMATE_KEEPALIVE_TICKS) == 0U) {
                send_mcan_frame(CLIMATE_WAKE_FRAME_ID, IDLE_DATA);
            }
            return;
        }
        const uint32_t since = t - CLIMATE_PREWAKE_TICKS;
        if (since < CLIMATE_BURST_TICKS) {
            if (since == 0U) {
                // I-CAN 0x39B opens idle with the setpoint alongside the session envelope
                send_tmu_heartbeat(0x00U);
            }
            send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, SESSION_OPEN_DATA);
            return;
        }
        if (since < 2U * CLIMATE_BURST_TICKS) {
            send_mcan_frame(CLIMATE_WAKE_FRAME_ID, WAKE_DATA);
            send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, SESSION_COMMIT_DATA);
            return;
        }
        // Past the wake edge: align to standard schedule with t = 0 at 0x4F1 00 D0 burst
        t = since - CLIMATE_BURST_TICKS;
    }

    const uint32_t req0 = CLIMATE_WAKE_LEAD_TICKS;          // 26
    const uint32_t app0 = req0 + CLIMATE_BURST_TICKS;       // 29
    const uint32_t tra0 = app0 + CLIMATE_BURST_TICKS;       // 32
    const uint32_t seq0 = tra0 + CLIMATE_BURST_TICKS;       // 35

    if (t < CLIMATE_BURST_TICKS) {
        send_mcan_frame(CLIMATE_WAKE_FRAME_ID, WAKE_DATA);
    } else if (t < req0) {
        send_session_frames(cmd, t);
    } else if (t < app0) {
        if (cmd == ClimateCmd::START) {
            uint8_t payload[8];
            build_climate_payload(payload, false,
                                  s_options.load(std::memory_order_relaxed),
                                  s_front_seats.load(std::memory_order_relaxed),
                                  s_rear_seats.load(std::memory_order_relaxed));
            send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, payload);
        }
        send_session_frames(cmd, t);
    } else if (t < tra0) {
        if (cmd == ClimateCmd::START) {
            uint8_t payload[8];
            build_climate_payload(payload, true,
                                  s_options.load(std::memory_order_relaxed),
                                  s_front_seats.load(std::memory_order_relaxed),
                                  s_rear_seats.load(std::memory_order_relaxed));
            send_mcan_frame(CLIMATE_REQUEST_FRAME_ID, payload);
            send_mcan_frame(CLIMATE_OPCODE_FRAME_ID, OPCODE_DATA);
        }
        send_session_frames(cmd, t);
    } else if (t < seq0) {
        if (cmd == ClimateCmd::START) {
            send_mcan_frame(CLIMATE_OPCODE_FRAME_ID, TRAILER_DATA);
        }
        send_session_frames(cmd, t);
    } else if (t < CLIMATE_SEQUENCE_TICKS) {
        send_session_frames(cmd, t);
    } else if (t < CLIMATE_CLEAR_TICKS) {
        // Close the M-CAN session window (0x4F1 00 C0)
        send_mcan_frame(CLIMATE_WAKE_FRAME_ID, IDLE_DATA);
    } else {
        // Check 0x2AD feedback: retry once if the car contradicted the command
        const uint8_t reported = s_car_climate.load(std::memory_order_relaxed);
        tx_stats_log(cmd == ClimateCmd::START ? "START" : "STOP");
        const uint8_t want = (cmd == ClimateCmd::START) ? 1U : (cmd == ClimateCmd::STOP ? 2U : 0U);
        if (want != 0U && reported != 0U && reported != want && s_retries < CLIMATE_RETRIES) {
            const bool awake = is_mcan_awake();
            s_retries++;
            ESP_LOGW(TAG, "Remote climate %s not confirmed by 0x2AD (got %u, want %u); retrying (%u/%u, awake=%d)",
                     cmd == ClimateCmd::START ? "START" : "STOP",
                     static_cast<unsigned>(reported), static_cast<unsigned>(want),
                     static_cast<unsigned>(s_retries), static_cast<unsigned>(CLIMATE_RETRIES),
                     awake ? 1 : 0);
            s_tick.store(0U, std::memory_order_release);
            s_car_climate.store(0U, std::memory_order_relaxed);
            s_car_awake.store(awake, std::memory_order_relaxed);
            s_do_prewake.store(cmd == ClimateCmd::START && !awake, std::memory_order_relaxed);
            return;
        }

        s_replaying.store(false, std::memory_order_release);
        if (cmd == ClimateCmd::START) {
            if (reported == 2U) {
                s_session_running.store(false, std::memory_order_release);
                s_car_climate.store(0U, std::memory_order_relaxed);
                ESP_LOGW(TAG, "Remote climate START sequence ended without confirmation (0x2AD=%u)",
                         static_cast<unsigned>(reported));
                publish_climate_state(false, true);
            } else {
                s_session_running.store(true, std::memory_order_release);
                s_start_time_ms.store(now_ms, std::memory_order_relaxed);
                ESP_LOGI(TAG, "Remote climate START sequence complete (0x2AD=%u)", static_cast<unsigned>(reported));
                publish_climate_state(true, true);
            }
        } else {
            s_session_running.store(false, std::memory_order_release);
            s_car_climate.store(0U, std::memory_order_relaxed);
            ESP_LOGI(TAG, "Remote climate STOP sequence complete (0x2AD=%u)", static_cast<unsigned>(reported));
            publish_climate_state(false, true);
        }
    }
}

static void remote_climate_task(void* pvParameters) {
    (void)pvParameters;
    ESP_LOGI(TAG, "E-GMP Remote Climate background task started (dual-bus M-CAN + I-CAN)");

    while (true) {
        remote_climate_step_tick();
        if (is_sequence_active()) {
            // Relative 40 ms delay after each tick guarantees >= 40 ms spacing (never bunched to 0 ms)
            vTaskDelay(pdMS_TO_TICKS(CLIMATE_TICK_MS));
        } else if (s_session_running.load(std::memory_order_acquire)) {
            // Active climate session: poll 0x2AD shutdown / auto-stop timer at 1 Hz (instant notify on stop)
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
        } else {
            // Idle: sleep indefinitely until remote_climate_start/stop notifies this task
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        }
    }
}

void remote_climate_init(void) {
    if (!s_climate_mutex) {
        s_climate_mutex = xSemaphoreCreateMutex();
    }
    BaseType_t created = xTaskCreate(remote_climate_task, "REMOTE_CLIM", 3072, nullptr, 6, &s_climate_task_handle);
    if (created != pdPASS) {
        ESP_LOGE(TAG, "Failed to create REMOTE_CLIM task (internal free: %lu B)",
                 (unsigned long)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
        return;
    }
    ESP_LOGI(TAG, "Remote climate subsystem initialized");
}

esp_err_t remote_climate_start_with_seats(float target_temp_c, uint16_t options,
                                          remote_climate_seats_t seats, uint32_t duration_sec) {
    can_bus_t ican_bus = CAN_BUS_0;
    if (!get_ican_bus(&ican_bus)) {
        ESP_LOGW(TAG, "Cannot start remote climate: I-CAN is not configured or unavailable");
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
            s_replaying.store(false, std::memory_order_release);
            s_requested.store(false, std::memory_order_release);
        } else {
            if (s_climate_mutex) {
                xSemaphoreGive(s_climate_mutex);
            }
            ESP_LOGW(TAG, "Remote climate sequence already in progress");
            return ESP_ERR_INVALID_STATE;
        }
    }

    s_target_temp_c.store(target_temp_c, std::memory_order_relaxed);
    s_setpoint_raw.store(sp_raw, std::memory_order_relaxed);
    s_options.store(clean_opts, std::memory_order_relaxed);
    s_front_seats.store(front_seats, std::memory_order_relaxed);
    s_rear_seats.store(rear_seats, std::memory_order_relaxed);
    s_duration_sec.store(eff_dur, std::memory_order_relaxed);
    s_start_time_ms.store(static_cast<uint32_t>(esp_timer_get_time() / 1000ULL), std::memory_order_relaxed);
    s_cmd.store(static_cast<uint8_t>(ClimateCmd::START), std::memory_order_release);
    s_requested.store(true, std::memory_order_release);

    if (s_climate_mutex) {
        xSemaphoreGive(s_climate_mutex);
    }

    // Wake transceivers, MCP2518FD, and Active power tier BEFORE tick 0 transmits
    can_engine_wake_from_standby();
    power_mgr_request_active(20000U);

    if (s_climate_task_handle) {
        xTaskNotifyGive(s_climate_task_handle);
    }

    ESP_LOGI(TAG, "Queued remote climate START (I-CAN=CAN%d, M-CAN=CAN%d): %.1f C (raw 0x%02X), opts=0x%02X, seats=0x%02X/0x%02X, dur=%lu s",
             static_cast<int>(ican_bus), static_cast<int>(mcan_bus),
             target_temp_c, sp_raw, clean_opts, front_seats, rear_seats, (unsigned long)eff_dur);

    publish_climate_state(true, false);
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
    can_bus_t ican_bus = CAN_BUS_0;
    if (!get_ican_bus(&ican_bus)) {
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

    s_session_running.store(false, std::memory_order_release);
    s_replaying.store(false, std::memory_order_release);
    s_cmd.store(static_cast<uint8_t>(ClimateCmd::STOP), std::memory_order_release);
    s_requested.store(true, std::memory_order_release);

    if (s_climate_mutex) {
        xSemaphoreGive(s_climate_mutex);
    }

    can_engine_wake_from_standby();
    power_mgr_request_active(15000U);

    if (s_climate_task_handle) {
        xTaskNotifyGive(s_climate_task_handle);
    }

    ESP_LOGI(TAG, "Queued remote climate STOP telegram on I-CAN (CAN%d)", static_cast<int>(ican_bus));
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
            uint32_t now_ms = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
            uint32_t elapsed_sec = (now_ms - s_start_time_ms.load(std::memory_order_relaxed)) / 1000ULL;
            uint32_t dur = s_duration_sec.load(std::memory_order_relaxed);
            *remaining_sec = (elapsed_sec >= dur) ? 0 : (dur - elapsed_sec);
        }
    }
}
