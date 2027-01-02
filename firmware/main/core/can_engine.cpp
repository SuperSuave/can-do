#include "can_engine.h"
#include "automation_traces.h"
#include "ble_gatt_srv.h"
#include "psram_alloc.h"
#include "parser.h"
#include "api.h"
#include "gvret_server.h"
#include "relay_link.h"
#include <cstring>
#include <ctime>
#include <cmath>
#include <algorithm>
#include <bitset>
#include <cctype>
#include <mutex>
#include <new>
#include <unordered_set>
#include <sys/time.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "track_popup.h"
#include "beep.h"
#include "hud_nav.h"
#include "precondition.h"
#include "board_pins.h"
#include "can.h"
#include "mcp2518fd.h"
#include "mqtt_mgr.h"
#include "uds_engine.h"
#include "network_mgr.h"
#include "timezone_mgr.h"
#include "remote_climate.h"
#include "relay_proto.h"
#include "ambient_anim.h"
#include "vbat_sensor.h"
#include "power_mgr.h"
#include "persistent_settings.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "esp_task_wdt.h"
#include "esp_system.h"
#include "esp_heap_caps.h"
#include "cJSON.h"
#include <cstdio>

static bool mac_matches(const std::string& a, const std::string& b) {
    const char* pa = a.c_str();
    const char* pb = b.c_str();
    bool matched_any = false;
    while (true) {
        while (*pa && !isxdigit((unsigned char)*pa)) ++pa;
        while (*pb && !isxdigit((unsigned char)*pb)) ++pb;
        if (!*pa || !*pb) {
            return matched_any && (*pa == '\0') && (*pb == '\0');
        }
        if (tolower((unsigned char)*pa) != tolower((unsigned char)*pb)) {
            return false;
        }
        matched_any = true;
        ++pa;
        ++pb;
    }
}


#if defined(_WIN32) && !defined(__GNUC__)
#define strcasecmp _stricmp
#endif

static StaticSemaphore_t s_twai_mutex_buf;
static std::atomic<SemaphoreHandle_t> s_twai_mutex{nullptr};
static std::mutex s_twai_mutex_init_lock;
static std::atomic<uint32_t> s_last_can_rx_ms{0};
static std::atomic<uint64_t> s_last_can_activity_ms{0};
static std::atomic<TaskHandle_t> s_can_rx_task_handle{nullptr};
static std::atomic<TaskHandle_t> s_time_sched_task_handle{nullptr};
static constexpr uint64_t    CAN_STANDBY_IDLE_MS = 15000ULL;
static std::atomic<uint32_t> s_last_bus_rx_ms[CAN_BUS_COUNT]{};
static std::atomic<uint32_t> s_dual_tec_check_ms[CAN_BUS_COUNT]{};
static std::atomic<uint8_t>  s_dual_cached_tec[CAN_BUS_COUNT]{};
static std::atomic<bool>     s_dual_cached_bo[CAN_BUS_COUNT]{};
static std::atomic<uint32_t> s_dual_last_tx_fail[CAN_BUS_COUNT]{};
static std::atomic<uint32_t> s_dual_last_tec_log_ms[CAN_BUS_COUNT]{};
static std::atomic<uint32_t> s_twai_cached_rx_ovf{0};

static inline SemaphoreHandle_t get_or_create_twai_mutex(void) {
    SemaphoreHandle_t mtx = s_twai_mutex.load(std::memory_order_acquire);
    if (!mtx) {
        std::lock_guard<std::mutex> lock(s_twai_mutex_init_lock);
        mtx = s_twai_mutex.load(std::memory_order_relaxed);
        if (!mtx) {
            mtx = xSemaphoreCreateMutexStatic(&s_twai_mutex_buf);
            s_twai_mutex.store(mtx, std::memory_order_release);
        }
    }
    return mtx;
}

void can_engine_prepare_deep_sleep(void) {
    dual_can_prepare_sleep();

    if (!dual_can_is_available(CAN_BUS_0)) {
        SemaphoreHandle_t mtx = get_or_create_twai_mutex();
        bool locked = (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(200)) == pdTRUE);
        twai_clear_transmit_queue();
        twai_stop();
        twai_driver_uninstall();
        if (locked) {
            xSemaphoreGive(mtx);
        }
    }
}

void can_engine_wake_from_standby(void) {
    const uint64_t now64_ms = static_cast<uint64_t>(esp_timer_get_time() / 1000ULL);
    // Release-store activity timestamp BEFORE advancing dual_can wake epoch (seq_cst) so
    // can_rx_task on Core 1 either observes the incremented epoch or sees this fresh timestamp.
    s_last_can_activity_ms.store(now64_ms, std::memory_order_release);

    // Always invoke dual_can_wake_from_sleep() so its lock-free wake epoch cancels any in-flight
    // dual_can_enter_standby_sleep(), serializes under s_standby_op_mutex until hardware is awake,
    // and wakes can_rx_task when transitioning out of standby.
    dual_can_wake_from_sleep();
}

bool can_engine_is_in_standby(void) {
    return dual_can_is_standby_active();
}

void can_engine_wake_time_scheduler(void) {
    TaskHandle_t task = s_time_sched_task_handle.load(std::memory_order_acquire);
    if (task != nullptr) {
        xTaskNotifyGive(task);
    }
}

esp_err_t can_engine_get_status_info(twai_status_info_t* status_info) {
    if (!status_info) return ESP_ERR_INVALID_ARG;
    if (dual_can_is_available(CAN_BUS_0)) {
        memset(status_info, 0, sizeof(twai_status_info_t));
        mcp2518fd_t* dev = dual_can_get_device(CAN_BUS_0);
        uint8_t tec = 0, rec = 0;
        bool bo = false;
        esp_err_t ret = mcp2518fd_get_error_counts(dev, &tec, &rec, &bo);
        if (ret != ESP_OK) return ret;
        status_info->state = bo ? TWAI_STATE_BUS_OFF : TWAI_STATE_RUNNING;
        status_info->tx_error_counter = tec;
        status_info->rx_error_counter = rec;
        status_info->rx_overrun_count = dev ? dev->rx_overflow_count : 0;
        status_info->bus_error_count = dev ? dev->tx_fail_count : 0;
        return ESP_OK;
    }
    SemaphoreHandle_t mtx = get_or_create_twai_mutex();
    if (mtx) {
        if (xSemaphoreTake(mtx, pdMS_TO_TICKS(50)) != pdTRUE) {
            return ESP_ERR_TIMEOUT;
        }
    }
    esp_err_t err = twai_get_status_info(status_info);
    if (mtx) {
        xSemaphoreGive(mtx);
    }
    return err;
}

extern "C" bool can_engine_is_bus_awake(uint32_t max_silence_ms) {
    uint32_t last_rx = s_last_can_rx_ms.load(std::memory_order_relaxed);
    if (last_rx == 0) return false;
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    return (now_ms - last_rx) <= max_silence_ms;
}

extern "C" bool can_bus_is_available(can_bus_t bus) {
    if (dual_can_is_available(bus)) return true;
    if (bus == CAN_BUS_0) {
        twai_status_info_t info;
        return (can_engine_get_status_info(&info) == ESP_OK && info.state == TWAI_STATE_RUNNING);
    }
    return false;
}

static esp_err_t dual_can_tx_guard(can_bus_t bus) {
    if (bus >= CAN_BUS_COUNT) return ESP_ERR_INVALID_ARG;
    mcp2518fd_t* dev = dual_can_get_device(bus);
    if (!dev || !dev->initialized || dev->config.listen_only) {
        return ESP_ERR_INVALID_STATE;
    }

    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    uint8_t tec = s_dual_cached_tec[bus].load(std::memory_order_relaxed);
    bool bus_off = s_dual_cached_bo[bus].load(std::memory_order_relaxed);
    uint32_t last_chk = s_dual_tec_check_ms[bus].load(std::memory_order_relaxed);
    uint32_t cur_tx_fail = dev->tx_fail_count;
    uint32_t prev_tx_fail = s_dual_last_tx_fail[bus].load(std::memory_order_relaxed);

    if (bus_off || tec >= 128 || cur_tx_fail != prev_tx_fail ||
        last_chk == 0 || (now_ms - last_chk) >= 50) {
        uint8_t fresh_tec = tec;
        uint8_t fresh_rec = 0;
        bool fresh_bo = bus_off;
        esp_err_t err = mcp2518fd_get_error_counts(dev, &fresh_tec, &fresh_rec, &fresh_bo);
        if (err == ESP_OK) {
            tec = fresh_tec;
            bus_off = fresh_bo;
            s_dual_cached_tec[bus].store(tec, std::memory_order_relaxed);
            s_dual_cached_bo[bus].store(bus_off, std::memory_order_relaxed);
            s_dual_tec_check_ms[bus].store(now_ms, std::memory_order_relaxed);
            s_dual_last_tx_fail[bus].store(cur_tx_fail, std::memory_order_relaxed);
        } else if (err != ESP_ERR_TIMEOUT) {
            return ESP_ERR_INVALID_STATE;
        }
    }

    // Only suppress TX on genuine BUS_OFF; never lock out Error-Passive (TEC >= 128)
    // because ISO 11898-1 only decrements TEC on acknowledged TX (never RX).
    if (bus_off) {
        uint32_t last_log = s_dual_last_tec_log_ms[bus].load(std::memory_order_relaxed);
        if (last_log == 0 || (now_ms - last_log) >= 2000) {
            s_dual_last_tec_log_ms[bus].store(now_ms, std::memory_order_relaxed);
            ESP_LOGW("CAN_ENGINE", "Dual-CAN bus %d TX suppressed: BUS_OFF (TEC=%u)",
                     (int)bus, (unsigned)tec);
        }
        return ESP_ERR_INVALID_STATE;
    }

    return ESP_OK;
}

extern "C" esp_err_t can_send_fd(can_bus_t bus, const can_fd_frame_t *frame, TickType_t ticks_to_wait) {
    if (!frame) return ESP_ERR_INVALID_ARG;
    if (g_sniffer_mode.load() || power_mgr_is_restarting()) return ESP_ERR_INVALID_STATE;

    const bool was_standby = can_engine_is_in_standby();
    can_engine_wake_from_standby();
    if (was_standby || power_mgr_get_tier() == POWER_TIER_STANDBY) {
        power_mgr_request_active(15000U);
    }

    if (dual_can_is_available(bus)) {
        esp_err_t guard_err = dual_can_tx_guard(bus);
        if (guard_err != ESP_OK) return guard_err;
        if (s_dual_cached_tec[bus].load(std::memory_order_relaxed) >= 128) {
            ticks_to_wait = 0;
        }
        return dual_can_send(bus, frame, ticks_to_wait);
    }

    if (bus == CAN_BUS_0) {
        twai_message_t msg;
        can_fd_to_twai(frame, &msg);
        return can_send(CAN_BUS_0, &msg, ticks_to_wait);
    }
    return ESP_ERR_NOT_SUPPORTED;
}

extern "C" esp_err_t can_send(can_bus_t bus, twai_message_t *message, TickType_t ticks_to_wait) {
    if (!message) return ESP_ERR_INVALID_ARG;
    if (g_sniffer_mode.load() || power_mgr_is_restarting()) {
        return ESP_ERR_INVALID_STATE;
    }

    const bool was_standby = can_engine_is_in_standby();
    can_engine_wake_from_standby();
    if (was_standby || power_mgr_get_tier() == POWER_TIER_STANDBY) {
        power_mgr_request_active(15000U);
    }

    if (dual_can_is_available(bus)) {
        esp_err_t guard_err = dual_can_tx_guard(bus);
        if (guard_err != ESP_OK) return guard_err;
        if (s_dual_cached_tec[bus].load(std::memory_order_relaxed) >= 128) {
            ticks_to_wait = 0;
        }
        return dual_can_send_twai(bus, message, ticks_to_wait);
    }

    if (bus != CAN_BUS_0) {
        return ESP_ERR_NOT_FOUND;
    }
    if (g_twai_requested_mode.load(std::memory_order_relaxed) == TWAI_MODE_LISTEN_ONLY) {
        return ESP_ERR_INVALID_STATE;
    }

    const TickType_t max_wait = pdMS_TO_TICKS(50);
    if (ticks_to_wait > max_wait) {
        ticks_to_wait = max_wait;
    }

    SemaphoreHandle_t mtx = get_or_create_twai_mutex();
    if (mtx) {
        if (xSemaphoreTake(mtx, max_wait) != pdTRUE) {
            return ESP_ERR_TIMEOUT;
        }
    }

    esp_err_t ret = ESP_OK;
    twai_status_info_t info;
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    uint32_t last_rx = s_last_bus_rx_ms[CAN_BUS_0].load(std::memory_order_relaxed);
    bool bus_silent = (last_rx == 0) || ((now_ms - last_rx) > 1500);
    bool mitm_active = g_mitm_bridge_enabled.load(std::memory_order_relaxed);
    bool rc_active = remote_climate_is_active();

    if (twai_get_status_info(&info) != ESP_OK || info.state != TWAI_STATE_RUNNING) {
        ret = ESP_ERR_INVALID_STATE;
    } else {
        if (mitm_active || rc_active) {
            // Always allow hardware retransmission during MITM or remote climate bus wake.
            message->ss = 0;
            if (info.tx_error_counter >= 128) {
                ticks_to_wait = 0;
                if (bus_silent && info.msgs_to_tx >= 32) {
                    twai_clear_transmit_queue();
                }
            }
        } else {
            if (bus_silent) {
                message->ss = 1;
            }
            if (info.tx_error_counter >= 128) {
                ticks_to_wait = 0;
            }
        }
        ret = twai_transmit(message, ticks_to_wait);
    }

    if (mtx) {
        xSemaphoreGive(mtx);
    }
    return ret;
}

static const char* TAG = "CAN_ENGINE";

#include "esp_attr.h"

static RTC_NOINIT_ATTR RtcCrashInfo s_rtc_crash;
static RTC_NOINIT_ATTR RtcCanStateCache s_rtc_can_cache;
std::atomic<bool> g_state_restored_from_rtc{false};

static uint32_t calc_can_cache_crc32(const uint8_t* data, size_t length) {
    uint32_t crc = 0xFFFFFFFF;
    for (size_t i = 0; i < length; ++i) {
        crc ^= data[i];
        for (int j = 0; j < 8; ++j) {
            crc = (crc >> 1) ^ (0xEDB88320 & -(crc & 1));
        }
    }
    return ~crc;
}

const RtcCrashInfo* get_rtc_crash_info(void) {
    if (s_rtc_crash.magic == RTC_CRASH_MAGIC) {
        return &s_rtc_crash;
    }
    return nullptr;
}

static inline void copy_rtc_str(char* dst, const char* src, size_t max_len) {
    if (!dst || !src || max_len == 0) return;
    size_t i = 0;
    while (i + 1 < max_len && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static void rtc_crash_ensure_init(void) {
    if (s_rtc_crash.magic != RTC_CRASH_MAGIC) {
        memset((void*)&s_rtc_crash, 0, sizeof(s_rtc_crash));
        s_rtc_crash.magic = RTC_CRASH_MAGIC;
    }
}

static void rtc_crash_snapshot_stats(void) {
    rtc_crash_ensure_init();
    s_rtc_crash.uptime_sec = (uint32_t)(esp_timer_get_time() / 1000000ULL);
    s_rtc_crash.free_heap = esp_get_free_heap_size();
    s_rtc_crash.min_free_heap = esp_get_minimum_free_heap_size();
    s_rtc_crash.internal_free_heap = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    mcp2518fd_t* dev0 = dual_can_get_device(CAN_BUS_0);
    mcp2518fd_t* dev1 = dual_can_get_device(CAN_BUS_1);
    s_rtc_crash.can0_rx_overflow = (dev0 && dev0->initialized)
        ? dev0->rx_overflow_count
        : s_twai_cached_rx_ovf.load(std::memory_order_relaxed);
    s_rtc_crash.can1_rx_overflow = (dev1 && dev1->initialized) ? dev1->rx_overflow_count : 0;
}

void rtc_crash_record(uint32_t can_id, uint8_t dlc, const uint8_t* data, uint32_t step, const char* decoder) {
    rtc_crash_ensure_init();
    s_rtc_crash.can_id = can_id;
    s_rtc_crash.dlc = dlc;
    if (data && dlc > 0) {
        memcpy(s_rtc_crash.data, data, dlc > 8 ? 8 : dlc);
    }
    s_rtc_crash.step_marker = step;
    if (decoder) {
        copy_rtc_str(s_rtc_crash.last_decoder, decoder, sizeof(s_rtc_crash.last_decoder));
    }
    s_rtc_crash.uptime_sec = (uint32_t)(esp_timer_get_time() / 1000000ULL);
}

static inline void rtc_crash_step_label(uint32_t step, const char* decoder) {
    s_rtc_crash.step_marker = step;
    if (decoder) {
        copy_rtc_str(s_rtc_crash.last_decoder, decoder, sizeof(s_rtc_crash.last_decoder));
    }
}

void rtc_crash_record_event(const char* event_name) {
    rtc_crash_snapshot_stats();
    if (event_name) {
        copy_rtc_str(s_rtc_crash.last_event, event_name, sizeof(s_rtc_crash.last_event));
    }
}

struct TwdtCaptureCtx {
    char*  buf;
    size_t cap;
    size_t len;
    bool   saw_entry;
};

static void twdt_capture_msg_cb(void* opaque, const char* msg) {
    auto* ctx = static_cast<TwdtCaptureCtx*>(opaque);
    if (!ctx || !ctx->buf || ctx->cap == 0 || !msg) return;
    if (strcmp(msg, "\n - ") == 0) {
        if (ctx->saw_entry && ctx->len + 2 < ctx->cap) {
            ctx->buf[ctx->len++] = ',';
            ctx->buf[ctx->len++] = ' ';
        }
        ctx->saw_entry = true;
        ctx->buf[ctx->len] = '\0';
        return;
    }
    if (!ctx->saw_entry) return;
    while (*msg != '\0' && ctx->len + 1 < ctx->cap) {
        ctx->buf[ctx->len++] = *msg++;
    }
    ctx->buf[ctx->len] = '\0';
}

extern "C" void esp_task_wdt_isr_user_handler(void) {
    s_rtc_crash.magic = RTC_CRASH_MAGIC;
    s_rtc_crash.twdt_triggered = 1;
    s_rtc_crash.uptime_sec = (uint32_t)(esp_timer_get_time() / 1000000ULL);
    TaskHandle_t t0 = xTaskGetCurrentTaskHandleForCore(0);
    if (t0) {
        copy_rtc_str(s_rtc_crash.cpu0_task, pcTaskGetName(t0), sizeof(s_rtc_crash.cpu0_task));
    }
#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
    TaskHandle_t t1 = xTaskGetCurrentTaskHandleForCore(1);
    if (t1) {
        copy_rtc_str(s_rtc_crash.cpu1_task, pcTaskGetName(t1), sizeof(s_rtc_crash.cpu1_task));
    }
#endif
    s_rtc_crash.twdt_tasks[0] = '\0';
    s_rtc_crash.twdt_cpus_fail = 0;
    int cpus_fail = 0;
    TwdtCaptureCtx cap = { s_rtc_crash.twdt_tasks, sizeof(s_rtc_crash.twdt_tasks), 0, false };
    if (esp_task_wdt_print_triggered_tasks(twdt_capture_msg_cb, &cap, &cpus_fail) == ESP_OK) {
        s_rtc_crash.twdt_cpus_fail = static_cast<uint8_t>(cpus_fail & 0xFF);
    }
}

static void crash_diag_shutdown_handler(void) {
    rtc_can_state_save();
    rtc_crash_record_event("clean_shutdown");
}

static const char* diag_reset_reason_str(esp_reset_reason_t reason) {
    switch (reason) {
        case ESP_RST_POWERON: return "power_on";
        case ESP_RST_EXT: return "external";
        case ESP_RST_SW: return "software";
        case ESP_RST_PANIC: return "panic";
        case ESP_RST_INT_WDT: return "int_wdt";
        case ESP_RST_TASK_WDT: return "task_wdt";
        case ESP_RST_WDT: return "wdt";
        case ESP_RST_DEEPSLEEP: return "deep_sleep";
        case ESP_RST_BROWNOUT: return "brownout";
        case ESP_RST_SDIO: return "sdio";
        default: return "unknown";
    }
}

void init_crash_diagnostics(void) {
    esp_reset_reason_t reason = esp_reset_reason();
    const bool abnormal_reason = (reason != ESP_RST_POWERON && reason != ESP_RST_SW && reason != ESP_RST_DEEPSLEEP);
    const bool valid_rtc = (s_rtc_crash.magic == RTC_CRASH_MAGIC);

    if (valid_rtc && (abnormal_reason || s_rtc_crash.twdt_triggered == 1)) {
        s_rtc_crash.last_abnormal_reset_reason = (uint8_t)reason;
        cJSON* root = cJSON_CreateObject();
        if (root) {
            cJSON_AddStringToObject(root, "reset_reason", diag_reset_reason_str(reason));
            cJSON_AddNumberToObject(root, "reset_reason_code", (int)reason);
            cJSON_AddBoolToObject(root, "twdt_triggered", s_rtc_crash.twdt_triggered != 0);
            cJSON_AddNumberToObject(root, "uptime_sec", s_rtc_crash.uptime_sec);
            cJSON_AddNumberToObject(root, "free_heap", s_rtc_crash.free_heap);
            cJSON_AddNumberToObject(root, "min_free_heap", s_rtc_crash.min_free_heap);
            cJSON_AddNumberToObject(root, "internal_free_heap", s_rtc_crash.internal_free_heap);
            cJSON_AddNumberToObject(root, "can0_rx_overflow", s_rtc_crash.can0_rx_overflow);
            cJSON_AddNumberToObject(root, "can1_rx_overflow", s_rtc_crash.can1_rx_overflow);
            cJSON_AddStringToObject(root, "cpu0_task", s_rtc_crash.cpu0_task);
            cJSON_AddStringToObject(root, "cpu1_task", s_rtc_crash.cpu1_task);
            cJSON_AddStringToObject(root, "twdt_tasks", s_rtc_crash.twdt_tasks);
            cJSON_AddNumberToObject(root, "twdt_cpus_fail", s_rtc_crash.twdt_cpus_fail);
            cJSON_AddStringToObject(root, "last_event", s_rtc_crash.last_event);
            char id_str[16];
            snprintf(id_str, sizeof(id_str), "0x%03lX", (unsigned long)s_rtc_crash.can_id);
            cJSON_AddStringToObject(root, "can_id", id_str);
            cJSON_AddNumberToObject(root, "dlc", s_rtc_crash.dlc);
            char hex[17] = {0};
            int dlc = s_rtc_crash.dlc > 8 ? 8 : s_rtc_crash.dlc;
            for (int i = 0; i < dlc; i++) {
                snprintf(&hex[i * 2], 3, "%02X", s_rtc_crash.data[i]);
            }
            cJSON_AddStringToObject(root, "data", hex);
            cJSON_AddNumberToObject(root, "step_marker", s_rtc_crash.step_marker);
            cJSON_AddStringToObject(root, "last_decoder", s_rtc_crash.last_decoder);

            char* json_str = cJSON_PrintUnformatted(root);
            if (json_str) {
                FILE* f = fopen("/spiffs/crash_diag.json", "w");
                if (f) {
                    fwrite(json_str, 1, strlen(json_str), f);
                    fclose(f);
                    ESP_LOGW(TAG, "Persisted abnormal reset diagnostics (%s, uptime=%lus, event=%s, cpu0=%s, cpu1=%s, twdt=[%s])",
                             diag_reset_reason_str(reason), (unsigned long)s_rtc_crash.uptime_sec,
                             s_rtc_crash.last_event, s_rtc_crash.cpu0_task, s_rtc_crash.cpu1_task,
                             s_rtc_crash.twdt_tasks);
                }
                cJSON_free(json_str);
            }
            cJSON_Delete(root);
        }
        s_rtc_crash.twdt_triggered = 0;
        s_rtc_crash.twdt_cpus_fail = 0;
        s_rtc_crash.cpu0_task[0] = '\0';
        s_rtc_crash.cpu1_task[0] = '\0';
        s_rtc_crash.twdt_tasks[0] = '\0';
        rtc_crash_record_event("boot_diag_saved");
    } else {
        if (!valid_rtc || reason == ESP_RST_POWERON) {
            memset((void*)&s_rtc_crash, 0, sizeof(s_rtc_crash));
            s_rtc_crash.magic = RTC_CRASH_MAGIC;
        } else {
            s_rtc_crash.twdt_triggered = 0;
            s_rtc_crash.twdt_cpus_fail = 0;
            s_rtc_crash.cpu0_task[0] = '\0';
            s_rtc_crash.cpu1_task[0] = '\0';
            s_rtc_crash.twdt_tasks[0] = '\0';
        }
        rtc_crash_record_event(reason == ESP_RST_SW ? "boot_sw" : "boot_poweron");
    }

    esp_register_shutdown_handler(crash_diag_shutdown_handler);
}

struct EvalContext {
    const char* firing_trigger_id = "";
    uint32_t wait_for_start_ms = 0;
    uint32_t wait_for_start_ble_seq = 0;
    bool mutate_sustained = true;
    std::shared_ptr<TraceSession> trace_session = nullptr;
};

static std::mutex s_ble_mutex;

struct LastBleEvent {
    std::string address;
    std::string button;
    std::string combo;
    std::string action;
    uint32_t hold_seconds = 0;
    uint32_t timestamp_ms = 0;
    uint32_t seq = 0;
};
static constexpr size_t BLE_EVENT_RING_SIZE = 16;
static PsramVector<LastBleEvent> s_ble_event_ring;
static size_t s_ble_event_ring_head = 0;
static size_t s_ble_event_ring_count = 0;
static std::atomic<uint32_t> s_ble_event_seq{0};

static bool ble_button_matches(const std::string& target, const std::string& button, const std::string& combo) {
    if (target.empty() || target == "any") return true;
    // Combos match exclusively against the full chord string so single-key rules do not fire on chords.
    const std::string& effective = !combo.empty() ? combo : button;
    return strcasecmp(target.c_str(), effective.c_str()) == 0;
}

static bool ble_action_matches(const std::string& expected, const std::string& actual, uint32_t hold_seconds) {
    if (expected.empty() || expected == "any") return true;
    const bool expected_is_press = (strcasecmp(expected.c_str(), "press") == 0 ||
                                    strcasecmp(expected.c_str(), "single_press") == 0);
    const bool actual_is_press = (strcasecmp(actual.c_str(), "press") == 0 ||
                                  strcasecmp(actual.c_str(), "single_press") == 0);
    if (expected_is_press && actual_is_press) return true;
    if (strcasecmp(expected.c_str(), actual.c_str()) == 0) return true;
    if (expected_is_press && actual.rfind("combo_", 0) == 0) return true;
    if (strcasecmp(expected.c_str(), "tap") == 0 && strcasecmp(actual.c_str(), "release") == 0 && hold_seconds == 0) return true;
    if (strcasecmp(expected.c_str(), "hold") == 0 && actual.rfind("hold_", 0) == 0) return true;
    return false;
}

struct BleDeviceInfo {
    std::string address;
    std::string name;
    bool connected = false;
    int8_t rssi = -100;
    uint32_t last_seen_ms = 0;
};
static PsramUnorderedMap<std::string, BleDeviceInfo> s_ble_devices;
static std::atomic<uint32_t> s_ble_learn_until_ms{0};

struct BleBeaconState {
    std::string uuid;
    std::string mac;
    std::string name;
    int8_t rssi = -100;
    uint16_t major = 0;
    uint16_t minor = 0;
    bool present = false;
    uint32_t last_seen_ms = 0;
};
static PsramUnorderedMap<std::string, BleBeaconState> s_ble_beacons;

static PsramUnorderedMap<uint32_t, CachedCanFrame> can_state_cache;
static std::atomic<bool> s_multi_bus_active{false};

static inline bool is_multi_bus_active(void) {
    return s_multi_bus_active.load(std::memory_order_relaxed) ||
           dual_can_is_available(CAN_BUS_1);
}
QueueHandle_t tx_command_queue = nullptr;

std::atomic<bool> g_automations_enabled{true};
std::atomic<bool> g_catalog_reloading{false};
std::atomic<bool> g_sniffer_mode{false};
std::atomic<bool> g_hardware_listen_only{false};
std::atomic<bool> g_mitm_bridge_enabled{false};
std::atomic<bool> g_twai_reconfig_pending{false};
std::atomic<twai_mode_t> g_twai_requested_mode{TWAI_MODE_NORMAL};

static std::atomic<bool> s_twai_fd_guard_listen_only{false};
static std::atomic<bool> s_can_topology_explicit{false};
static std::atomic<bool> s_mcp_target_fd[CAN_BUS_COUNT]{{false}, {false}};
static std::atomic<bool> s_mcp_target_listen_only[CAN_BUS_COUNT]{{false}, {false}};

static inline bool are_automations_active(void) {
    return g_automations_enabled.load(std::memory_order_relaxed) &&
           !g_catalog_reloading.load(std::memory_order_acquire);
}

CanTopology can_engine_get_topology(void) {
    return parser_get_can_topology();
}

bool can_engine_can_enable_mitm(void) {
    return can_topology_allows_mitm(parser_get_can_topology());
}

bool can_engine_is_twai_fd_guarded(void) {
    return s_twai_fd_guard_listen_only.load(std::memory_order_acquire);
}

int64_t can_engine_get_bus_last_rx_age_ms(can_bus_t bus) {
    if (bus >= CAN_BUS_COUNT) return -1;
    uint32_t last_rx = s_last_bus_rx_ms[bus].load(std::memory_order_relaxed);
    if (last_rx == 0) return -1;
    uint32_t now_ms = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
    return static_cast<int64_t>(now_ms - last_rx);
}

extern "C" can_bus_t can_get_mcan_bus(void) {
    uint8_t p = resolve_logical_bus_port(LogicalBus::M_CAN, parser_get_can_topology());
    return (p == 1U) ? CAN_BUS_1 : CAN_BUS_0;
}

extern "C" can_bus_t can_get_mitm_vehicle_bus(void) {
    const CanTopology topo = parser_get_can_topology();
    if (can_topology_allows_mitm(topo)) {
        return (topo.mitm_vehicle_port == 1) ? CAN_BUS_1 : CAN_BUS_0;
    }
    return can_get_mcan_bus();
}

extern "C" can_bus_t can_get_mitm_module_bus(void) {
    return (can_get_mitm_vehicle_bus() == CAN_BUS_0) ? CAN_BUS_1 : CAN_BUS_0;
}

extern "C" bool can_is_mitm_bridge_active(void) {
    return g_mitm_bridge_enabled.load(std::memory_order_relaxed) &&
           can_engine_can_enable_mitm() &&
           !g_sniffer_mode.load(std::memory_order_relaxed) &&
           can_bus_is_available(CAN_BUS_0) &&
           can_bus_is_available(CAN_BUS_1);
}

extern "C" int can_get_dcan_bus(void) {
    const CanTopology topo = parser_get_can_topology();
    uint8_t p = resolve_logical_bus_port(LogicalBus::D_CAN, topo);
    if (p < CAN_BUS_COUNT) return static_cast<int>(p);
    if (!s_can_topology_explicit.load(std::memory_order_relaxed)) {
        return static_cast<int>(CAN_BUS_0);
    }
    return -1;
}

extern "C" int can_get_ican_bus(void) {
    const CanTopology topo = parser_get_can_topology();
    uint8_t p = resolve_logical_bus_port(LogicalBus::I_CAN, topo);
    if (p < CAN_BUS_COUNT) return static_cast<int>(p);
    return -1;
}

void set_automations_enabled(bool enabled) {
    g_automations_enabled.store(enabled);
    ESP_LOGI(TAG, "Automations execution: %s", enabled ? "ENABLED" : "DISABLED");
}

bool set_mitm_bridge_enabled(bool enabled) {
    if (enabled && !can_engine_can_enable_mitm()) {
        const CanTopology topo = parser_get_can_topology();
        g_mitm_bridge_enabled.store(false, std::memory_order_release);
        ESP_LOGW(TAG, "Refused enabling MITM bridge: requires CAN0 and CAN1 on the same connected bus (can0=%s, can1=%s)",
                 logical_bus_to_str(topo.can0), logical_bus_to_str(topo.can1));
        return false;
    }
    const bool prev = g_mitm_bridge_enabled.exchange(enabled, std::memory_order_acq_rel);
    ESP_LOGI(TAG, "Dual-CAN MITM bridge: %s", enabled ? "ENABLED (CAN0 <-> CAN1 filtering)" : "DISABLED (Bypass)");
    if (prev != enabled) {
        mqtt_mgr_publish_status_info();
        ble_gatt_srv_request_adv_refresh();
    }
    return true;
}

void can_engine_apply_phy_config(bool hardware_ready) {
    const CanTopology topo = parser_get_can_topology();
    const bool can0_fd = resolve_port_is_fd(topo.can0, topo.phy_can0);
    const bool can1_fd = resolve_port_is_fd(topo.can1, topo.phy_can1);
    const bool user_lo = g_sniffer_mode.load() && g_hardware_listen_only.load();

    s_mcp_target_fd[CAN_BUS_0].store(can0_fd, std::memory_order_release);
    s_mcp_target_fd[CAN_BUS_1].store(can1_fd, std::memory_order_release);
    s_mcp_target_listen_only[CAN_BUS_0].store(user_lo, std::memory_order_release);
    s_mcp_target_listen_only[CAN_BUS_1].store(user_lo, std::memory_order_release);

    bool twai_fd_guard = false;
    if (hardware_ready && !dual_can_is_available(CAN_BUS_0) && can0_fd) {
        twai_fd_guard = true;
        ESP_LOGW(TAG, "TWAI port CAN0 is assigned FD bus '%s' (or FD PHY override) — forcing TWAI_MODE_LISTEN_ONLY to protect bus!",
                 logical_bus_to_str(topo.can0));
    }
    s_twai_fd_guard_listen_only.store(twai_fd_guard, std::memory_order_release);

    twai_mode_t target_twai_mode = (user_lo || twai_fd_guard) ? TWAI_MODE_LISTEN_ONLY : TWAI_MODE_NORMAL;
    g_twai_requested_mode.store(target_twai_mode, std::memory_order_release);
    if (hardware_ready) {
        g_twai_reconfig_pending.store(true, std::memory_order_release);
    }
}

// Parses `can_topology.remote_buses`: { "i_can": { "relay_id": "aabbccddeeff", "port": 0 }, ... }
// Invalid entries are ignored (an absent/invalid map leaves every bus unbound).
static void parse_remote_buses_json(cJSON* rb, CanTopology& topo) {
    if (!cJSON_IsObject(rb)) return;
    cJSON* item = nullptr;
    cJSON_ArrayForEach(item, rb) {
        if (!item->string || !cJSON_IsObject(item)) continue;
        const LogicalBus bus = parse_logical_bus_str(item->string, LogicalBus::NONE);
        if (bus == LogicalBus::NONE) continue;
        cJSON* rid = cJSON_GetObjectItem(item, "relay_id");
        cJSON* port = cJSON_GetObjectItem(item, "port");
        if (!cJSON_IsString(rid) || strlen(rid->valuestring) != 12 || !cJSON_IsNumber(port)) continue;
        if (port->valueint < 0 || port->valueint >= 2) continue;
        RemoteBusBinding& b = topo.remote_buses[static_cast<uint8_t>(bus) - 1U];
        bool ok = true;
        for (int i = 0; i < 12; ++i) {
            char c = static_cast<char>(std::tolower(static_cast<unsigned char>(rid->valuestring[i])));
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) { ok = false; break; }
            b.relay_id[i] = c;
        }
        if (!ok) { memset(&b, 0, sizeof(b)); continue; }
        b.relay_id[12] = '\0';
        b.port = static_cast<uint8_t>(port->valueint);
    }
}

void can_engine_load_preferences(bool hardware_ready) {
    CanTopology topo;
    bool mitm_en = false;
    bool explicit_topo = false;

    FILE* f = fopen("/spiffs/preferences.json", "r");
    if (f) {
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (sz > 0 && sz <= 32768) {
            char* buf = static_cast<char*>(malloc(sz + 1));
            if (buf) {
                size_t nread = fread(buf, 1, sz, f);
                buf[nread] = '\0';
                cJSON* root = cJSON_Parse(buf);
                free(buf);
                if (root) {
                    cJSON* mitm_item = cJSON_GetObjectItem(root, "mitm_bridge_enabled");
                    if (cJSON_IsBool(mitm_item)) {
                        mitm_en = cJSON_IsTrue(mitm_item);
                    }
                    cJSON* topo_obj = cJSON_GetObjectItem(root, "can_topology");
                    if (cJSON_IsObject(topo_obj)) {
                        explicit_topo = true;
                        cJSON* c0 = cJSON_GetObjectItem(topo_obj, "can0");
                        cJSON* c1 = cJSON_GetObjectItem(topo_obj, "can1");
                        cJSON* mv = cJSON_GetObjectItem(topo_obj, "mitm_vehicle_port");
                        cJSON* phy = cJSON_GetObjectItem(topo_obj, "phy_override");
                        topo.can0 = cJSON_IsString(c0)
                            ? parse_logical_bus_str(c0->valuestring, LogicalBus::M_CAN, true)
                            : LogicalBus::M_CAN;
                        LogicalBus def_c1 = mitm_en ? LogicalBus::M_CAN : LogicalBus::NONE;
                        topo.can1 = cJSON_IsString(c1)
                            ? parse_logical_bus_str(c1->valuestring, def_c1, true)
                            : def_c1;
                        if (cJSON_IsNumber(mv)) {
                            topo.mitm_vehicle_port = (mv->valueint == 1) ? 1 : 0;
                        }
                        if (cJSON_IsObject(phy)) {
                            cJSON* p0 = cJSON_GetObjectItem(phy, "can0");
                            cJSON* p1 = cJSON_GetObjectItem(phy, "can1");
                            if (cJSON_IsString(p0)) topo.phy_can0 = parse_phy_override_str(p0->valuestring);
                            if (cJSON_IsString(p1)) topo.phy_can1 = parse_phy_override_str(p1->valuestring);
                        }
                        parse_remote_buses_json(cJSON_GetObjectItem(topo_obj, "remote_buses"), topo);
                    } else {
                        // Migration rule: default can0="m_can", can1=(mitm_bridge_enabled ? "m_can" : "none")
                        topo.can0 = LogicalBus::M_CAN;
                        topo.can1 = mitm_en ? LogicalBus::M_CAN : LogicalBus::NONE;
                    }
                    cJSON_Delete(root);
                }
            }
        }
        fclose(f);
    }

    s_can_topology_explicit.store(explicit_topo, std::memory_order_release);
    parser_set_can_topology(topo, true);
    set_mitm_bridge_enabled(mitm_en);
    can_engine_apply_phy_config(hardware_ready);
    relay_link_apply_topology(topo);
    if (hardware_ready) {
        mqtt_mgr_publish_status_info();
        ble_gatt_srv_request_adv_refresh();
    }
}

void set_sniffer_mode(bool enabled, bool hardware_listen_only) {
    g_sniffer_mode.store(enabled);
    g_hardware_listen_only.store(hardware_listen_only);
    can_engine_apply_phy_config(true);
    ESP_LOGI(TAG, "Sniffer mode: %s (HW listen-only=%d, TWAI FD guard=%d)",
             enabled ? "ACTIVE" : "OFF", hardware_listen_only ? 1 : 0,
             s_twai_fd_guard_listen_only.load() ? 1 : 0);
}

static std::mutex s_cache_mutex;

bool get_cached_can_frame(uint32_t can_id, uint8_t out_data[8], uint8_t* out_dlc, uint8_t bus, bool allow_bus_fallback) {
    if (bus >= CAN_BUS_COUNT) {
        return false;
    }
    std::lock_guard<std::mutex> lock(s_cache_mutex);
    auto it = can_state_cache.find(make_bus_can_key(bus, can_id));
    if (it == can_state_cache.end()) {
        if (!is_multi_bus_active() && bus != CAN_BUS_0) {
            it = can_state_cache.find(make_bus_can_key(CAN_BUS_0, can_id));
        } else if (allow_bus_fallback) {
            uint8_t alt_bus = (bus == CAN_BUS_0) ? CAN_BUS_1 : CAN_BUS_0;
            it = can_state_cache.find(make_bus_can_key(alt_bus, can_id));
        }
    }
    if (it == can_state_cache.end()) {
        return false;
    }
    if (out_data) {
        memcpy(out_data, it->second.data, 8);
    }
    if (out_dlc) {
        *out_dlc = it->second.dlc;
    }
    return true;
}

static bool has_cached_can_frame_on_bus(uint8_t bus, uint32_t can_id) {
    std::lock_guard<std::mutex> lock(s_cache_mutex);
    return can_state_cache.find(make_bus_can_key(bus, can_id)) != can_state_cache.end();
}

bool get_cached_can_frame_for_mqtt(uint32_t can_id, uint8_t out_data[8], uint8_t* out_dlc) {
    uint8_t preferred_bus = CAN_BUS_0;
    if (is_multi_bus_active()) {
        bool cat_has_bus0 = false;
        bool cat_has_bus1 = false;
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            cat_has_bus0 = (catalog_by_can_id.find(make_bus_can_key(CAN_BUS_0, can_id)) != catalog_by_can_id.end());
            cat_has_bus1 = (catalog_by_can_id.find(make_bus_can_key(CAN_BUS_1, can_id)) != catalog_by_can_id.end());
        }
        if (cat_has_bus1 && !cat_has_bus0) {
            preferred_bus = CAN_BUS_1;
        }
    }
    return get_cached_can_frame(can_id, out_data, out_dlc, preferred_bus, true);
}

static std::string normalize_switch_mqtt_payload(const std::string& label) {
    std::string l_lower = label;
    std::transform(l_lower.begin(), l_lower.end(), l_lower.begin(), ::tolower);
    if (l_lower.find("off") != std::string::npos ||
        l_lower.find("disable") != std::string::npos ||
        l_lower.find("inactive") != std::string::npos) {
        return "OFF";
    }
    return "ON";
}

std::string can_engine_get_entity_state(const std::string& entity_id) {
    if (entity_id.empty()) return "";
    std::string live = get_live_entity_state(entity_id);
    if (!live.empty() && live != "Unknown") {
        return live;
    }
    std::lock_guard<std::mutex> lock(g_catalog_mutex);
    for (const auto& entity : global_catalog) {
        if (entity.id == entity_id) {
            if (!entity.current_state.empty() && entity.current_state != "Unknown") {
                return entity.current_state;
            }
            break;
        }
    }
    return "";
}

static bool format_phone_location_attrs_json(char* out, size_t out_sz, double lat, double lon, float accuracy_m, uint64_t timestamp_ms) {
    if (!out || out_sz < 64 || !std::isfinite(lat) || !std::isfinite(lon)) return false;
    int pos = snprintf(out, out_sz, "{\"latitude\":%.6f,\"longitude\":%.6f", lat, lon);
    if (pos <= 0 || static_cast<size_t>(pos) >= out_sz) return false;
    if (std::isfinite(accuracy_m) && accuracy_m >= 0.0f) {
        int n = snprintf(out + pos, out_sz - static_cast<size_t>(pos), ",\"gps_accuracy\":%d",
                         static_cast<int>(std::lround(accuracy_m)));
        if (n <= 0 || static_cast<size_t>(pos + n) >= out_sz) return false;
        pos += n;
    }
    if (timestamp_ms > 0) {
        int n = snprintf(out + pos, out_sz - static_cast<size_t>(pos), ",\"timestamp_ms\":%llu",
                         static_cast<unsigned long long>(timestamp_ms));
        if (n <= 0 || static_cast<size_t>(pos + n) >= out_sz) return false;
        pos += n;
    }
    int end_n = snprintf(out + pos, out_sz - static_cast<size_t>(pos), "}");
    return end_n > 0 && static_cast<size_t>(pos + end_n) < out_sz;
}

void can_engine_publish_cached_entity_states_to_mqtt(void) {
    if (!mqtt_mgr_is_connected()) return;

    struct EntityStateSnap {
        std::string id;
        std::string ha_domain;
        std::string state;
    };
    PsramVector<EntityStateSnap> catalog_snap;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        catalog_snap.reserve(global_catalog.size());
        for (const auto& entity : global_catalog) {
            if (!entity.id.empty()) {
                catalog_snap.push_back({entity.id, entity.ha_domain, entity.current_state});
            }
        }
    }

    PsramUnorderedMap<std::string, std::string> live_cache = get_live_state_cache();
    PsramUnorderedSet<std::string> published_ids;

    auto should_skip_id = [](const std::string& id) -> bool {
        return id.empty() || id == "system_time" || id == "vbat" ||
               id == "cond_aux_12v_battery" || id == "remote_climate" ||
               id == "remote_climate_tmu" || id == "phone_location" ||
               id == "phone_latitude" || id == "phone_longitude" ||
               id == "phone_location_accuracy" || id == "phone_location_attrs";
    };

    int count = 0;
    for (const auto& ent : catalog_snap) {
        if (!mqtt_mgr_is_connected()) return;
        if (should_skip_id(ent.id)) continue;

        std::string val = ent.state;
        auto it = live_cache.find(ent.id);
        if (it != live_cache.end() && !it->second.empty()) {
            val = it->second;
        }
        if (val.empty() || val == "Unknown") continue;

        std::string payload = (ent.ha_domain == "switch") ? normalize_switch_mqtt_payload(val) : val;
        mqtt_mgr_publish_entity_state(ent.id, payload);
        published_ids.insert(ent.id);
        if (++count % 8 == 0) {
            vTaskDelay(pdMS_TO_TICKS(10));
        }
    }

    for (const auto& kv : live_cache) {
        if (!mqtt_mgr_is_connected()) return;
        if (should_skip_id(kv.first) || published_ids.find(kv.first) != published_ids.end()) continue;
        if (kv.second.empty() || kv.second == "Unknown") continue;
        mqtt_mgr_publish_entity_state(kv.first, kv.second);
        if (++count % 8 == 0) {
            vTaskDelay(pdMS_TO_TICKS(10));
        }
    }

    if (!mqtt_mgr_is_connected()) return;
    const bool rc_active = remote_climate_is_active();
    mqtt_mgr_publish_entity_state("remote_climate", rc_active ? "ON" : "OFF");
    mqtt_mgr_publish_entity_state("remote_climate_tmu", rc_active ? "Remote Climate On" : "Remote Climate Off");
    {
        remote_climate_handoff_cfg_t ho = {};
        remote_climate_get_handoff_config(&ho);
        char ho_buf[160];
        snprintf(ho_buf, sizeof(ho_buf),
                 "{\"enabled\":%s,\"temperature\":%s,\"steering_heat\":%s,\"seats\":%s,\"rear_defrost\":%s,\"front_defrost\":%s}",
                 ho.enabled ? "true" : "false",
                 ho.temperature ? "true" : "false",
                 ho.steering_heat ? "true" : "false",
                 ho.seats ? "true" : "false",
                 ho.rear_defrost ? "true" : "false",
                 ho.front_defrost ? "true" : "false");
        mqtt_mgr_publish_entity_state("remote_climate_handoff", ho_buf);
    }

    const float vbat = vbat_sensor_get_last();
    if (std::isfinite(vbat) && vbat >= 5.0f && vbat <= 20.0f) {
        mqtt_mgr_publish_vbat(vbat);
    }

    PhoneLocationSnapshot loc_snap = {};
    if (can_engine_get_phone_location_snapshot(&loc_snap) && loc_snap.valid) {
        char coord_buf[48];
        char lat_buf[24];
        char lon_buf[24];
        char attrs_buf[160];
        snprintf(coord_buf, sizeof(coord_buf), "%.5f,%.5f", loc_snap.lat, loc_snap.lon);
        snprintf(lat_buf, sizeof(lat_buf), "%.5f", loc_snap.lat);
        snprintf(lon_buf, sizeof(lon_buf), "%.5f", loc_snap.lon);
        mqtt_mgr_publish_entity_state("phone_location", coord_buf);
        mqtt_mgr_publish_entity_state("phone_latitude", lat_buf);
        mqtt_mgr_publish_entity_state("phone_longitude", lon_buf);
        if (std::isfinite(loc_snap.accuracy_m) && loc_snap.accuracy_m >= 0.0f) {
            char acc_buf[16];
            snprintf(acc_buf, sizeof(acc_buf), "%d", static_cast<int>(std::lround(loc_snap.accuracy_m)));
            mqtt_mgr_publish_entity_state("phone_location_accuracy", acc_buf);
        }
        if (format_phone_location_attrs_json(attrs_buf, sizeof(attrs_buf), loc_snap.lat, loc_snap.lon,
                                             loc_snap.accuracy_m, loc_snap.timestamp_ms)) {
            mqtt_mgr_publish_entity_state("phone_location_attrs", attrs_buf);
        }
    }
}

struct InjectedCanFrame {
    twai_message_t msg;
    can_bus_t bus;
    LogicalBus remote_bus;
};

#if CONFIG_SPIRAM
static constexpr UBaseType_t kCanInjectQueueLen = 512;
#else
static constexpr UBaseType_t kCanInjectQueueLen = 128;
#endif
static QueueHandle_t s_can_inject_queue = nullptr;
#if CONFIG_SPIRAM
static StaticQueue_t s_can_inject_queue_struct;
static uint8_t* s_can_inject_queue_storage = nullptr;
#endif

bool can_engine_inject_frame(const twai_message_t* msg, can_bus_t bus) {
    if (!s_can_inject_queue || !msg) return false;
    InjectedCanFrame item = {};
    item.msg = *msg;
    item.bus = (bus == CAN_BUS_1) ? CAN_BUS_1 : CAN_BUS_0;
    item.remote_bus = LogicalBus::NONE;
    bool ok = (xQueueSend(s_can_inject_queue, &item, 0) == pdTRUE);
    if (ok) {
        TaskHandle_t rx_task = s_can_rx_task_handle.load(std::memory_order_acquire);
        if (rx_task != nullptr) {
            xTaskNotifyGive(rx_task);
        }
    }
    return ok;
}

bool can_engine_inject_remote_frame(LogicalBus logical_bus,
                                    uint32_t can_id,
                                    const uint8_t* data,
                                    uint8_t len,
                                    bool extd) {
    if (!s_can_inject_queue || logical_bus == LogicalBus::NONE) return false;
    if (len > 0 && !data) return false;
    InjectedCanFrame item = {};
    item.msg.identifier = can_id;
    item.msg.extd = extd ? 1 : 0;
    item.msg.data_length_code = (len > 8U) ? 8U : len;
    if (item.msg.data_length_code > 0) {
        memcpy(item.msg.data, data, item.msg.data_length_code);
    }
    item.bus = CAN_BUS_0;
    item.remote_bus = logical_bus;
    bool ok = (xQueueSend(s_can_inject_queue, &item, 0) == pdTRUE);
    if (ok) {
        TaskHandle_t rx_task = s_can_rx_task_handle.load(std::memory_order_acquire);
        if (rx_task != nullptr) {
            xTaskNotifyGive(rx_task);
        }
    }
    return ok;
}

static bool entity_matches_logical_rx_bus(const CanEntity& entity, LogicalBus target_bus) {
    if (target_bus == LogicalBus::NONE) return false;
    if (entity.rx_bus_primary == target_bus) return true;
    if ((entity.rx_bus_fallbacks & logical_bus_bit(target_bus)) != 0) return true;
    return (entity.rx_bus_primary == LogicalBus::NONE && entity.vehicle_bus == target_bus);
}

static bool trigger_matches_logical_rx_bus(const AutomationTrigger& trig, LogicalBus target_bus) {
    if (target_bus == LogicalBus::NONE) return false;
    if (trig.logical_bus == target_bus) return true;
    return (trig.logical_bus_fallbacks & logical_bus_bit(target_bus)) != 0;
}

size_t can_engine_collect_remote_rx_filters(LogicalBus target_bus,
                                            RelayRxFilterEntry* out,
                                            size_t max_entries) {
    if (target_bus == LogicalBus::NONE || !out || max_entries == 0) return 0;
    size_t count = 0;

    auto add_or_merge = [&](uint32_t can_id, const uint8_t mask[8], uint16_t min_iv_ms, uint8_t flags) {
        if (can_id == 0) return;
        for (size_t i = 0; i < count; ++i) {
            if (out[i].can_id == can_id && out[i].flags == flags) {
                for (int b = 0; b < 8; ++b) {
                    out[i].change_mask[b] |= mask[b];
                }
                if (min_iv_ms < out[i].min_interval_ms) {
                    out[i].min_interval_ms = min_iv_ms;
                }
                return;
            }
        }
        if (count >= max_entries) return;
        RelayRxFilterEntry& dst = out[count++];
        dst = {};
        dst.can_id = can_id;
        memcpy(dst.change_mask, mask, 8);
        dst.min_interval_ms = min_iv_ms;
        dst.flags = flags;
    };

    // Pass 1: Catalog entities targeting this logical RX bus (hold g_catalog_mutex only)
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        for (const auto& entity : global_catalog) {
            if (entity.state_can_id == 0) continue;
            if (!entity_matches_logical_rx_bus(entity, target_bus)) continue;

            uint8_t mask[8] = {0};
            bool any_mask = false;
            for (const auto& opt : entity.options) {
                if (opt.match_mask == 0) continue;
                for (int b = 0; b < 8; ++b) {
                    if ((opt.match_mask & (1U << b)) != 0) {
                        uint8_t bm = opt.byte_masks[b] ? opt.byte_masks[b] : 0xFFU;
                        mask[b] |= bm;
                        any_mask = true;
                    }
                }
            }
            if (!any_mask) {
                memset(mask, 0xFF, sizeof(mask));
            }
            const uint8_t flags = (entity.state_can_id > 0x7FFU) ? RELAY_FRAME_FLAG_EXTD : 0U;
            add_or_merge(entity.state_can_id, mask, 200U, flags);
        }
    }

    // Pass 2: Enabled automation triggers targeting this logical RX bus (hold g_automations_mutex only)
    {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        for (const auto& rule : global_automations) {
            if (!rule.enabled) continue;
            for (const auto& trig : rule.triggers) {
                if (trig.can_id == 0) continue;
                if (trig.type != "can_rx" && trig.type != "byte_transition") continue;
                if (!trigger_matches_logical_rx_bus(trig, target_bus)) continue;

                uint8_t mask[8] = {0};
                if (trig.type == "byte_transition") {
                    if (trig.byte_index >= 0 && trig.byte_index < 8) {
                        mask[trig.byte_index] = trig.byte_mask ? trig.byte_mask : 0xFFU;
                    } else {
                        memset(mask, 0xFF, sizeof(mask));
                    }
                } else if (trig.match_mask != 0) {
                    for (int b = 0; b < 8; ++b) {
                        if ((trig.match_mask & (1U << b)) != 0) {
                            mask[b] = trig.byte_masks[b] ? trig.byte_masks[b] : 0xFFU;
                        }
                    }
                } else {
                    memset(mask, 0xFF, sizeof(mask));
                }
                const uint8_t flags = (trig.can_id > 0x7FFU) ? RELAY_FRAME_FLAG_EXTD : 0U;
                add_or_merge(trig.can_id, mask, 50U, flags);
            }
        }
    }

    return count;
}

void init_can_engine(void) {
    (void)get_or_create_twai_mutex();
    {
        std::lock_guard<std::mutex> lock(s_ble_mutex);
        if (s_ble_event_ring.size() < BLE_EVENT_RING_SIZE) {
            s_ble_event_ring.assign(BLE_EVENT_RING_SIZE, LastBleEvent{});
        }
    }
    if (!tx_command_queue) {
        tx_command_queue = xQueueCreate(32, sizeof(CanBurstCmd*));
    }
    if (!s_can_inject_queue) {
#if CONFIG_SPIRAM
        s_can_inject_queue_storage = static_cast<uint8_t*>(
            heap_caps_malloc_prefer(kCanInjectQueueLen * sizeof(InjectedCanFrame), 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
        if (s_can_inject_queue_storage) {
            s_can_inject_queue = xQueueCreateStatic(kCanInjectQueueLen, sizeof(InjectedCanFrame), s_can_inject_queue_storage, &s_can_inject_queue_struct);
        }
#endif
        if (!s_can_inject_queue) {
            s_can_inject_queue = xQueueCreate(128, sizeof(InjectedCanFrame));
        }
    }
    hud_nav_init(HUD_PLATFORM_EGMP_CANFD);
    automation_traces_init();
}

static bool exchange_cached_can_frame(uint8_t bus, uint32_t can_id, const uint8_t* new_data, uint8_t new_dlc,
                                      uint8_t prev_out[8], uint8_t* prev_dlc_out = nullptr) {
    uint8_t clamped_dlc = new_dlc > 8 ? 8 : new_dlc;
    const uint32_t key = make_bus_can_key(bus, can_id);
    std::lock_guard<std::mutex> lock(s_cache_mutex);
    auto it = can_state_cache.find(key);
    if (it != can_state_cache.end()) {
        if (prev_out) {
            memcpy(prev_out, it->second.data, 8);
        }
        if (prev_dlc_out) {
            *prev_dlc_out = it->second.dlc;
        }
        it->second.dlc = clamped_dlc;
        memset(it->second.data, 0, 8);
        if (new_data && clamped_dlc > 0) {
            memcpy(it->second.data, new_data, clamped_dlc);
        }
        return true;
    }
    CachedCanFrame entry = {};
    entry.dlc = clamped_dlc;
    if (new_data && clamped_dlc > 0) {
        memcpy(entry.data, new_data, clamped_dlc);
    }
    can_state_cache.emplace(key, entry);
    return false;
}

static std::bitset<2048> s_seen_std_ids;
static PsramUnorderedSet<uint32_t> s_active_can_ids;
static std::mutex s_active_ids_mutex;
static std::atomic<bool> s_active_ids_changed{false};

void can_engine_record_active_id(uint32_t can_id) {
    std::lock_guard<std::mutex> lock(s_active_ids_mutex);
    if (can_id < 2048) {
        if (!s_seen_std_ids.test(can_id)) {
            s_seen_std_ids.set(can_id);
            s_active_can_ids.insert(can_id);
            s_active_ids_changed.store(true, std::memory_order_release);
        }
    } else {
        if (s_active_can_ids.find(can_id) == s_active_can_ids.end()) {
            s_active_can_ids.insert(can_id);
            s_active_ids_changed.store(true, std::memory_order_release);
        }
    }
}

std::vector<uint32_t> can_engine_get_active_ids(void) {
    std::lock_guard<std::mutex> lock(s_active_ids_mutex);
    std::vector<uint32_t> res(s_active_can_ids.begin(), s_active_can_ids.end());
    std::sort(res.begin(), res.end());
    return res;
}

bool can_engine_has_active_ids_changed(void) {
    return s_active_ids_changed.load(std::memory_order_acquire);
}

void can_engine_clear_active_ids_changed(void) {
    s_active_ids_changed.store(false, std::memory_order_release);
}

// Lightweight per-bus rolling ~5s recent CAN ID probe (static BSS, zero heap churn)
static constexpr uint32_t kBusProbeHalfWindowMs = CAN_BUS_PROBE_WINDOW_MS / 2;

struct BusProbeState {
    uint32_t std_bits[2][64];
    uint32_t frame_count[2];
    uint32_t epoch_ms;
    uint8_t  cur_bucket;
    uint32_t ext_ids[CAN_BUS_PROBE_MAX_EXT_IDS];
    uint32_t ext_seen_ms[CAN_BUS_PROBE_MAX_EXT_IDS];
};

static BusProbeState* s_bus_probe = nullptr;
static std::mutex s_bus_probe_mutex;

static BusProbeState* ensure_bus_probe_locked(void) {
    if (!s_bus_probe) {
        const size_t bytes = CAN_BUS_COUNT * sizeof(BusProbeState);
#if CONFIG_SPIRAM
        s_bus_probe = static_cast<BusProbeState*>(
            heap_caps_malloc_prefer(bytes, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
        s_bus_probe = static_cast<BusProbeState*>(malloc(bytes));
#endif
        if (s_bus_probe) {
            memset(s_bus_probe, 0, bytes);
        }
    }
    return s_bus_probe;
}

static void advance_bus_probe_locked(BusProbeState& st, uint32_t now_ms) {
    if (st.epoch_ms == 0) {
        st.epoch_ms = now_ms;
        return;
    }
    uint32_t elapsed = now_ms - st.epoch_ms;
    if (elapsed >= CAN_BUS_PROBE_WINDOW_MS) {
        memset(st.std_bits, 0, sizeof(st.std_bits));
        st.frame_count[0] = 0;
        st.frame_count[1] = 0;
        st.cur_bucket = 0;
        st.epoch_ms = now_ms;
    } else if (elapsed >= kBusProbeHalfWindowMs) {
        st.cur_bucket ^= 1U;
        memset(st.std_bits[st.cur_bucket], 0, sizeof(st.std_bits[0]));
        st.frame_count[st.cur_bucket] = 0;
        st.epoch_ms = now_ms;
    }
}

void can_engine_record_bus_probe_id(can_bus_t bus, uint32_t can_id, uint32_t now_ms) {
    if (bus >= CAN_BUS_COUNT) return;
    if (now_ms == 0) now_ms = 1U;
    std::lock_guard<std::mutex> lock(s_bus_probe_mutex);
    BusProbeState* probe = ensure_bus_probe_locked();
    if (!probe) return;
    BusProbeState& st = probe[bus];
    advance_bus_probe_locked(st, now_ms);
    st.frame_count[st.cur_bucket]++;

    if (can_id < 2048U) {
        st.std_bits[st.cur_bucket][can_id >> 5] |= (1UL << (can_id & 31U));
    } else {
        size_t replace_idx = 0;
        uint32_t oldest_age = 0;
        bool found_slot = false;
        for (size_t i = 0; i < CAN_BUS_PROBE_MAX_EXT_IDS; ++i) {
            if (st.ext_seen_ms[i] != 0 && st.ext_ids[i] == can_id) {
                st.ext_seen_ms[i] = now_ms;
                return;
            }
            if (!found_slot && st.ext_seen_ms[i] == 0) {
                replace_idx = i;
                found_slot = true;
            } else if (!found_slot) {
                uint32_t age = now_ms - st.ext_seen_ms[i];
                if (age >= oldest_age) {
                    oldest_age = age;
                    replace_idx = i;
                }
            }
        }
        st.ext_ids[replace_idx] = can_id;
        st.ext_seen_ms[replace_idx] = now_ms;
    }
}

void can_engine_get_bus_probe(can_bus_t bus, BusProbeSnapshot* out_snap) {
    if (!out_snap) return;
    memset(out_snap, 0, sizeof(*out_snap));
    if (bus >= CAN_BUS_COUNT) return;

    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    if (now_ms == 0) now_ms = 1U;
    {
        std::lock_guard<std::mutex> lock(s_bus_probe_mutex);
        BusProbeState* probe = ensure_bus_probe_locked();
        if (!probe) return;
        BusProbeState& st = probe[bus];
        advance_bus_probe_locked(st, now_ms);
        for (size_t i = 0; i < 64; ++i) {
            out_snap->std_bits[i] = st.std_bits[0][i] | st.std_bits[1][i];
        }
        out_snap->recent_frames = st.frame_count[0] + st.frame_count[1];

        uint8_t ext_cnt = 0;
        for (size_t i = 0; i < CAN_BUS_PROBE_MAX_EXT_IDS; ++i) {
            if (st.ext_seen_ms[i] != 0 && (now_ms - st.ext_seen_ms[i]) <= CAN_BUS_PROBE_WINDOW_MS) {
                out_snap->ext_ids[ext_cnt++] = st.ext_ids[i];
            }
        }
        out_snap->ext_count = ext_cnt;
    }

    if (out_snap->ext_count > 1) {
        std::sort(out_snap->ext_ids, out_snap->ext_ids + out_snap->ext_count);
    }
}

static std::atomic<uint8_t> s_time_sync_source{static_cast<uint8_t>(TimeSyncSource::NONE)};

void can_engine_set_time_sync_source(TimeSyncSource source) {
    s_time_sync_source.store(static_cast<uint8_t>(source), std::memory_order_relaxed);
}

TimeSyncSource can_engine_get_time_sync_source(void) {
    return static_cast<TimeSyncSource>(s_time_sync_source.load(std::memory_order_relaxed));
}

const char* can_engine_time_sync_source_str(TimeSyncSource source) {
    switch (source) {
        case TimeSyncSource::CAN_GPS: return "can_gps";
        case TimeSyncSource::NTP:     return "ntp";
        case TimeSyncSource::HTTP:    return "http";
        case TimeSyncSource::RTC:     return "rtc";
        case TimeSyncSource::NONE:
        default:                      return "none";
    }
}

static uint8_t days_in_calendar_month(uint16_t year, uint8_t month) {
    static constexpr uint8_t kDays[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (month < 1 || month > 12) return 0;
    uint8_t d = kDays[month - 1];
    if (month == 2 && ((year % 4 == 0 && year % 100 != 0) || (year % 400 == 0))) {
        d = 29;
    }
    return d;
}

bool decode_vehicle_clock_4f0(const uint8_t* data, uint8_t dlc, VehicleClockFrame* out) {
    if (!data || !out || dlc < 7) return false;
    *out = {};
    out->time_setting = static_cast<uint8_t>(data[0] & 0x03U);
    out->hu_status    = static_cast<uint8_t>((data[0] >> 2U) & 0x0FU);
    out->time_format  = static_cast<uint8_t>((data[0] >> 6U) & 0x03U);
    out->am_pm        = (dlc >= 8) ? static_cast<uint8_t>(data[7] & 0x03U) : 0U;

    const uint8_t hour     = data[1];
    const uint8_t minute   = data[2];
    const uint8_t second   = data[3];
    const uint8_t month    = static_cast<uint8_t>((data[4] >> 2U) & 0x0FU);
    const uint8_t century  = static_cast<uint8_t>((data[4] >> 6U) & 0x03U);
    const uint8_t year_mod = data[5];
    const uint8_t day      = data[6];

    out->hour   = hour;
    out->minute = minute;
    out->second = second;
    out->month  = month;
    out->day    = day;

    if (century <= 2U && year_mod <= 99U) {
        out->year = static_cast<uint16_t>(1900U + static_cast<uint16_t>(century) * 100U + year_mod);
    }

    out->time_valid = (hour <= 23U && minute <= 59U && second <= 59U);
    if (out->year >= 1900U && out->year <= 2199U && month >= 1U && month <= 12U) {
        const uint8_t max_day = days_in_calendar_month(out->year, month);
        out->date_valid = (day >= 1U && day <= max_day);
    }
    out->gps_available = (out->hu_status == 2U);
    return true;
}

void rtc_clock_anchor_update(uint64_t epoch_sec) {
    if (epoch_sec < 1704067200) return; // Must be >= Jan 1, 2024
    std::lock_guard<std::mutex> lock(s_cache_mutex);
    s_rtc_can_cache.wall_time_epoch_at_sync = epoch_sec;
    s_rtc_can_cache.esp_timer_us_at_sync = esp_timer_get_time();
    s_rtc_can_cache.time_valid = 1;
}

void rtc_can_state_save(void) {
    std::lock_guard<std::mutex> lock(s_cache_mutex);
    uint32_t count = 0;
    for (const auto& pair : can_state_cache) {
        if (count >= RTC_MAX_SAVED_FRAMES) break;
        s_rtc_can_cache.frames[count].can_id = can_id_from_key(pair.first);
        s_rtc_can_cache.frames[count].bus = bus_from_can_key(pair.first);
        s_rtc_can_cache.frames[count].dlc = pair.second.dlc > 8 ? 8 : pair.second.dlc;
        memcpy(s_rtc_can_cache.frames[count].data, pair.second.data, 8);
        count++;
    }
    s_rtc_can_cache.count = count;
    s_rtc_can_cache.timestamp_sec = (uint32_t)(esp_timer_get_time() / 1000000ULL);

    time_t now = time(nullptr);
    if (now >= 1704067200) {
        s_rtc_can_cache.wall_time_epoch_at_sync = (uint64_t)now;
        s_rtc_can_cache.esp_timer_us_at_sync = esp_timer_get_time();
        s_rtc_can_cache.time_valid = 1;
    }

    size_t payload_len = sizeof(RtcCanFrameEntry) * count;
    s_rtc_can_cache.crc32 = calc_can_cache_crc32((const uint8_t*)s_rtc_can_cache.frames, payload_len);
    s_rtc_can_cache.magic = RTC_CAN_STATE_MAGIC;
    ESP_LOGD(TAG, "Saved %lu CAN frames and clock to RTC Fast Memory (CRC: 0x%08lX)",
             (unsigned long)count, (unsigned long)s_rtc_can_cache.crc32);
}

void can_engine_hydrate_from_mqtt(const std::string& entity_id, const std::string& state) {
    if (entity_id.empty() || state.empty()) return;
    bool updated = false;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        for (auto& entity : global_catalog) {
            if (entity.id == entity_id) {
                if (entity.current_state.empty() || entity.current_state == "Unknown") {
                    entity.current_state = state;
                    updated = true;
                }
                break;
            }
        }
    }
    if (updated) {
        broadcast_ws_state(entity_id, state);
        ESP_LOGI(TAG, "Hydrated entity state from MQTT: %s = %s", entity_id.c_str(), state.c_str());
    }
}

static void rtc_phone_location_clear(void);
static void rtc_phone_location_restore(void);

bool rtc_can_state_restore(void) {
    esp_reset_reason_t reason = esp_reset_reason();
    if (reason == ESP_RST_POWERON) {
        ESP_LOGI(TAG, "Cold power-on detected: RTC state cache uninitialized");
        s_rtc_can_cache.magic = 0;
        rtc_phone_location_clear();
        g_state_restored_from_rtc.store(false);
        return false;
    }

    rtc_phone_location_restore();

    if (s_rtc_can_cache.magic != RTC_CAN_STATE_MAGIC) {
        ESP_LOGI(TAG, "RTC state cache uninitialized or invalid magic (0x%08lX)", (unsigned long)s_rtc_can_cache.magic);
        g_state_restored_from_rtc.store(false);
        return false;
    }

    uint32_t count = s_rtc_can_cache.count;
    if (count > RTC_MAX_SAVED_FRAMES) {
        ESP_LOGE(TAG, "RTC state cache corrupted count: %lu", (unsigned long)count);
        s_rtc_can_cache.magic = 0;
        g_state_restored_from_rtc.store(false);
        return false;
    }

    size_t payload_len = sizeof(RtcCanFrameEntry) * count;
    uint32_t computed_crc = calc_can_cache_crc32((const uint8_t*)s_rtc_can_cache.frames, payload_len);
    if (computed_crc != s_rtc_can_cache.crc32) {
        ESP_LOGE(TAG, "RTC state cache CRC mismatch: expected 0x%08lX, got 0x%08lX",
                 (unsigned long)s_rtc_can_cache.crc32, (unsigned long)computed_crc);
        s_rtc_can_cache.magic = 0;
        g_state_restored_from_rtc.store(false);
        return false;
    }

    // 1. Restore system clock if anchor is valid
    if (s_rtc_can_cache.time_valid && s_rtc_can_cache.wall_time_epoch_at_sync >= 1704067200) {
        time_t restore_time = (time_t)s_rtc_can_cache.wall_time_epoch_at_sync;
        struct timeval tv = { .tv_sec = restore_time, .tv_usec = 0 };
        settimeofday(&tv, nullptr);
        if (can_engine_get_time_sync_source() == TimeSyncSource::NONE) {
            can_engine_set_time_sync_source(TimeSyncSource::RTC);
        }
        char strftime_buf[64];
        timezone_mgr_format_local(restore_time, strftime_buf, sizeof(strftime_buf));
        ESP_LOGI(TAG, "Restored device clock from RTC memory: %s (%s)", strftime_buf, timezone_mgr_get_id());
        broadcast_ws_state("system_time", strftime_buf);
    }

    // 2. Restore CAN state cache
    {
        std::lock_guard<std::mutex> lock(s_cache_mutex);
        can_state_cache.clear();
        for (uint32_t i = 0; i < count; ++i) {
            const auto& entry = s_rtc_can_cache.frames[i];
            if (entry.bus >= CAN_BUS_COUNT) continue;
            if (entry.bus == CAN_BUS_1) {
                s_multi_bus_active.store(true, std::memory_order_relaxed);
            }
            CachedCanFrame cached = {};
            uint8_t dlc = entry.dlc > 8 ? 8 : entry.dlc;
            cached.dlc = dlc;
            if (dlc > 0) {
                memcpy(cached.data, entry.data, dlc);
            }
            can_state_cache.emplace(make_bus_can_key(entry.bus, entry.can_id), cached);
        }
    }

    g_state_restored_from_rtc.store(true);
    ESP_LOGI(TAG, "Successfully restored %lu CAN frames from RTC memory across %s reset",
             (unsigned long)count, diag_reset_reason_str(reason));

    // 3. Decode restored frames into catalog entities and live UI state
    // Do not sync system clock from stale RTC-cached 0x4F0 frames.
    for (uint32_t i = 0; i < count; ++i) {
        const auto& entry = s_rtc_can_cache.frames[i];
        if (entry.bus >= CAN_BUS_COUNT) continue;
        decode_can_frame_entities(entry.can_id, entry.data, entry.dlc, entry.bus, false);
    }

    return true;
}

static bool evaluate_condition_ctx(const AutomationCondition& cond, const EvalContext& ctx);

struct PhoneLocationState {
    std::mutex mtx;
    bool valid = false;
    double lat = 0.0;
    double lon = 0.0;
    float accuracy_m = -1.0f;
    uint64_t last_timestamp_ms = 0;
    uint32_t received_at_ms = 0;
};
static PhoneLocationState s_phone_location;
static constexpr uint32_t PHONE_LOCATION_STALE_MS = 5 * 60 * 1000;
static constexpr uint32_t RTC_PHONE_LOC_MAGIC = 0x4C4F4331U; // "LOC1"

struct RtcPhoneLocationPayload {
    double   lat;
    double   lon;
    float    accuracy_m;
    uint64_t last_timestamp_ms;
};

struct RtcPhoneLocationCache {
    uint32_t magic;
    uint32_t crc32;
    RtcPhoneLocationPayload payload;
};
static RTC_NOINIT_ATTR RtcPhoneLocationCache s_rtc_phone_location;

static void rtc_phone_location_clear(void) {
    s_rtc_phone_location.magic = 0;
    s_rtc_phone_location.crc32 = 0;
}

static void rtc_phone_location_save_locked(const PhoneLocationState& st) {
    if (!st.valid) return;
    memset(&s_rtc_phone_location.payload, 0, sizeof(s_rtc_phone_location.payload));
    s_rtc_phone_location.payload.lat = st.lat;
    s_rtc_phone_location.payload.lon = st.lon;
    s_rtc_phone_location.payload.accuracy_m = st.accuracy_m;
    s_rtc_phone_location.payload.last_timestamp_ms = st.last_timestamp_ms;
    s_rtc_phone_location.crc32 = calc_can_cache_crc32(
        reinterpret_cast<const uint8_t*>(&s_rtc_phone_location.payload),
        sizeof(s_rtc_phone_location.payload));
    s_rtc_phone_location.magic = RTC_PHONE_LOC_MAGIC;
}

static void rtc_phone_location_restore(void) {
    if (s_rtc_phone_location.magic != RTC_PHONE_LOC_MAGIC) return;
    const uint32_t computed = calc_can_cache_crc32(
        reinterpret_cast<const uint8_t*>(&s_rtc_phone_location.payload),
        sizeof(s_rtc_phone_location.payload));
    if (computed != s_rtc_phone_location.crc32) {
        rtc_phone_location_clear();
        return;
    }
    const auto& p = s_rtc_phone_location.payload;
    if (!std::isfinite(p.lat) || !std::isfinite(p.lon) ||
        p.lat < -90.0 || p.lat > 90.0 || p.lon < -180.0 || p.lon > 180.0) {
        rtc_phone_location_clear();
        return;
    }
    {
        std::lock_guard<std::mutex> lock(s_phone_location.mtx);
        s_phone_location.valid = true;
        s_phone_location.lat = p.lat;
        s_phone_location.lon = p.lon;
        s_phone_location.accuracy_m = (std::isfinite(p.accuracy_m) && p.accuracy_m >= 0.0f) ? p.accuracy_m : -1.0f;
        s_phone_location.last_timestamp_ms = p.last_timestamp_ms;
        s_phone_location.received_at_ms = 0; // Restored across sleep; uptime delta unknown
    }
    ESP_LOGI(TAG, "Restored last known phone location from RTC memory (%.5f, %.5f)", p.lat, p.lon);
}

static double phone_location_haversine_m(double lat1, double lon1, double lat2, double lon2) {
    const double to_rad = 3.14159265358979323846 / 180.0;
    const double p1 = lat1 * to_rad;
    const double p2 = lat2 * to_rad;
    const double dp = (lat2 - lat1) * to_rad;
    const double dl = (lon2 - lon1) * to_rad;
    double a = std::sin(dp / 2.0) * std::sin(dp / 2.0) +
               std::cos(p1) * std::cos(p2) * std::sin(dl / 2.0) * std::sin(dl / 2.0);
    if (a < 0.0) a = 0.0;
    if (a > 1.0) a = 1.0;
    return 2.0 * 6371000.0 * std::atan2(std::sqrt(a), std::sqrt(1.0 - a));
}

bool can_engine_get_phone_location_snapshot(PhoneLocationSnapshot* out) {
    if (!out) return false;
    *out = PhoneLocationSnapshot{};
    std::lock_guard<std::mutex> lock(s_phone_location.mtx);
    if (!s_phone_location.valid) return false;

    out->valid = true;
    out->lat = s_phone_location.lat;
    out->lon = s_phone_location.lon;
    out->accuracy_m = s_phone_location.accuracy_m;
    out->timestamp_ms = s_phone_location.last_timestamp_ms;

    if (s_phone_location.received_at_ms != 0) {
        uint32_t now_ms = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
        if (now_ms == 0) now_ms = 1U;
        out->age_ms = now_ms - s_phone_location.received_at_ms;
        out->age_known = true;
        out->fresh = (out->age_ms <= PHONE_LOCATION_STALE_MS);
    } else if (s_phone_location.last_timestamp_ms > 0) {
        time_t now_sec = time(nullptr);
        if (now_sec >= 1704067200) {
            const uint64_t now_epoch_ms = static_cast<uint64_t>(now_sec) * 1000ULL;
            if (now_epoch_ms >= s_phone_location.last_timestamp_ms) {
                const uint64_t delta_ms = now_epoch_ms - s_phone_location.last_timestamp_ms;
                out->age_ms = delta_ms > UINT32_MAX ? UINT32_MAX : static_cast<uint32_t>(delta_ms);
                out->age_known = true;
                out->fresh = (delta_ms <= PHONE_LOCATION_STALE_MS);
            }
        }
    }
    return true;
}

bool can_engine_get_phone_location(double* lat, double* lon, float* accuracy_m) {
    std::lock_guard<std::mutex> lock(s_phone_location.mtx);
    if (!s_phone_location.valid) return false;
    if (lat) *lat = s_phone_location.lat;
    if (lon) *lon = s_phone_location.lon;
    if (accuracy_m) *accuracy_m = s_phone_location.accuracy_m;
    return true;
}

double can_engine_distance_to_phone_location_m(double lat, double lon) {
    double plat = 0.0, plon = 0.0;
    if (!can_engine_get_phone_location(&plat, &plon, nullptr)) return -1.0;
    return phone_location_haversine_m(plat, plon, lat, lon);
}

static bool evaluate_condition_raw(const AutomationCondition& cond, const EvalContext& ctx) {
    switch (cond.logic) {
        case ConditionLogic::AND_GROUP: {
            for (const auto& sub : cond.sub_conditions) {
                if (!evaluate_condition_ctx(sub, ctx)) return false;
            }
            return true;
        }
        case ConditionLogic::OR_GROUP: {
            if (cond.sub_conditions.empty()) return false;
            for (const auto& sub : cond.sub_conditions) {
                if (evaluate_condition_ctx(sub, ctx)) return true;
            }
            return false;
        }
        case ConditionLogic::NOT_GROUP: {
            if (cond.sub_conditions.empty()) return true;
            for (const auto& sub : cond.sub_conditions) {
                if (evaluate_condition_ctx(sub, ctx)) return false;
            }
            return true;
        }
        case ConditionLogic::LEAF:
        default: {
            if (cond.type == "triggered_by") {
                if (cond.trigger_id.empty()) return true;
                return ctx.firing_trigger_id && cond.trigger_id == ctx.firing_trigger_id;
            }

            if (cond.type == "time_condition") {
                time_t now;
                time(&now);
                struct tm timeinfo;
                localtime_r(&now, &timeinfo);

                // Check day of week (bit 0=Sun .. bit 6=Sat)
                if ((cond.weekdays_mask & (1 << timeinfo.tm_wday)) == 0) {
                    return false;
                }

                uint16_t cur_min = static_cast<uint16_t>(timeinfo.tm_hour * 60 + timeinfo.tm_min);

                // Normal daytime window (e.g. 08:00 to 18:00)
                if (cond.start_time_min <= cond.end_time_min) {
                    return cur_min >= cond.start_time_min && cur_min <= cond.end_time_min;
                } else {
                    // Overnight window spanning midnight (e.g. 22:00 to 06:00)
                    return cur_min >= cond.start_time_min || cur_min <= cond.end_time_min;
                }
            }

            if (cond.type == "device_state" || cond.type == "wifi_condition" || cond.type == "wifi") {
                NetworkStatusInfo net_status = network_mgr_get_status();
                if (cond.device_property == "wifi_ssid" || cond.device_property == "ssid") {
                    if (cond.op == ConditionOperator::NOT_EQUAL) {
                        return strcasecmp(net_status.sta_ssid.c_str(), cond.target_string.c_str()) != 0;
                    }
                    if (strcasecmp(net_status.sta_ssid.c_str(), cond.target_string.c_str()) != 0) return false;
                    if (cond.target_rssi != 0) {
                        switch (cond.op) {
                            case ConditionOperator::GREATER_THAN:          return net_status.sta_rssi > cond.target_rssi;
                            case ConditionOperator::GREATER_THAN_OR_EQUAL: return net_status.sta_rssi >= cond.target_rssi;
                            case ConditionOperator::LESS_THAN:             return net_status.sta_rssi < cond.target_rssi;
                            case ConditionOperator::LESS_THAN_OR_EQUAL:    return net_status.sta_rssi <= cond.target_rssi;
                            case ConditionOperator::EQUAL:                 return net_status.sta_rssi == cond.target_rssi;
                            case ConditionOperator::NOT_EQUAL:             return net_status.sta_rssi != cond.target_rssi;
                            default: return false;
                        }
                    }
                    return true;
                } else if (cond.device_property == "wifi_connected" || cond.device_property == "connected") {
                    if (net_status.sta_connected != cond.target_bool) return false;
                    if (cond.target_bool && cond.target_rssi != 0) {
                        switch (cond.op) {
                            case ConditionOperator::GREATER_THAN:          return net_status.sta_rssi > cond.target_rssi;
                            case ConditionOperator::GREATER_THAN_OR_EQUAL: return net_status.sta_rssi >= cond.target_rssi;
                            case ConditionOperator::LESS_THAN:             return net_status.sta_rssi < cond.target_rssi;
                            case ConditionOperator::LESS_THAN_OR_EQUAL:    return net_status.sta_rssi <= cond.target_rssi;
                            case ConditionOperator::EQUAL:                 return net_status.sta_rssi == cond.target_rssi;
                            case ConditionOperator::NOT_EQUAL:             return net_status.sta_rssi != cond.target_rssi;
                            default: return false;
                        }
                    }
                    return true;
                } else if (cond.device_property == "wifi_rssi" || cond.device_property == "wifi_station_rssi" || cond.device_property == "sta_rssi") {
                    if (!net_status.sta_connected) return false;
                    if (!cond.target_string.empty() && strcasecmp(net_status.sta_ssid.c_str(), cond.target_string.c_str()) != 0) {
                        return false;
                    }
                    switch (cond.op) {
                        case ConditionOperator::GREATER_THAN:          return net_status.sta_rssi > cond.target_rssi;
                        case ConditionOperator::GREATER_THAN_OR_EQUAL: return net_status.sta_rssi >= cond.target_rssi;
                        case ConditionOperator::LESS_THAN:             return net_status.sta_rssi < cond.target_rssi;
                        case ConditionOperator::LESS_THAN_OR_EQUAL:    return net_status.sta_rssi <= cond.target_rssi;
                        case ConditionOperator::EQUAL:                 return net_status.sta_rssi == cond.target_rssi;
                        case ConditionOperator::NOT_EQUAL:             return net_status.sta_rssi != cond.target_rssi;
                        default: return false;
                    }
                } else if (cond.device_property == "wifi_mode" || cond.device_property == "ap_mode") {
                    if (cond.target_string == "ap") return net_status.ap_active && !net_status.sta_connected;
                    if (cond.target_string == "sta") return net_status.sta_connected && !net_status.ap_active;
                    if (cond.target_string == "both" || cond.target_string == "ap_sta") return net_status.ap_active && net_status.sta_connected;
                    return net_status.ap_active == cond.target_bool;
                } else if (cond.device_property == "ap_client_connected") {
                    auto stations = network_mgr_get_ap_stations();
                    if (cond.target_string.empty()) {
                        return cond.target_bool ? !stations.empty() : stations.empty();
                    }
                    bool found = false;
                    for (const auto& sta : stations) {
                        if (mac_matches(sta.mac, cond.target_string)) {
                            found = true;
                            break;
                        }
                    }
                    return found == cond.target_bool;
                } else if (cond.device_property == "ap_client_rssi") {
                    auto stations = network_mgr_get_ap_stations();
                    for (const auto& sta : stations) {
                        if (cond.target_string.empty() || mac_matches(sta.mac, cond.target_string)) {
                            switch (cond.op) {
                                case ConditionOperator::GREATER_THAN:          return sta.rssi > cond.target_rssi;
                                case ConditionOperator::GREATER_THAN_OR_EQUAL: return sta.rssi >= cond.target_rssi;
                                case ConditionOperator::LESS_THAN:             return sta.rssi < cond.target_rssi;
                                case ConditionOperator::LESS_THAN_OR_EQUAL:    return sta.rssi <= cond.target_rssi;
                                case ConditionOperator::EQUAL:                 return sta.rssi == cond.target_rssi;
                                case ConditionOperator::NOT_EQUAL:             return sta.rssi != cond.target_rssi;
                                default: return false;
                            }
                        }
                    }
                    return false;
                }
                return false;
            }

            if (cond.type == "ble_button" || cond.type == "ble" || cond.type == "bluetooth") {
                std::lock_guard<std::mutex> lock(s_ble_mutex);
                uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
                const std::string& target_btn = !cond.ble_button.empty() ? cond.ble_button : cond.target_string;
                const std::string& target_dev = !cond.ble_device.empty() ? cond.ble_device : cond.target_string;

                if (s_ble_event_ring.size() < BLE_EVENT_RING_SIZE) {
                    return false;
                }
                for (size_t i = 0; i < s_ble_event_ring_count; ++i) {
                    size_t idx = (s_ble_event_ring_head + BLE_EVENT_RING_SIZE - 1 - i) % BLE_EVENT_RING_SIZE;
                    const LastBleEvent& ev = s_ble_event_ring[idx];
                    if (ev.seq == 0) continue;

                    if (ctx.wait_for_start_ms > 0) {
                        if ((int32_t)(ev.seq - ctx.wait_for_start_ble_seq) <= 0) {
                            break;
                        }
                    } else {
                        if ((uint32_t)(now_ms - ev.timestamp_ms) > 2500U) {
                            break;
                        }
                    }

                    if (!ble_button_matches(target_btn, ev.button, ev.combo)) {
                        continue;
                    }
                    if (!ble_action_matches(cond.ble_action, ev.action, ev.hold_seconds)) {
                        continue;
                    }
                    if (!target_dev.empty() && !mac_matches(target_dev, ev.address)) {
                        continue;
                    }
                    return true;
                }
                return false;
            }

            if (cond.type == "paak" || cond.type == "ble_paak") {
                const std::string& target_phone = !cond.ble_device.empty() ? cond.ble_device : cond.target_string;
                bool check_away = (cond.device_property == "away" || cond.device_property == "paak_away" ||
                                   (!cond.target_bool && (cond.device_property == "near" ||
                                                          cond.device_property == "present" ||
                                                          cond.device_property == "paak_near")));
                int8_t live_rssi = -100;
                const bool is_near = ble_gatt_srv_is_paak_near(target_phone, &live_rssi);
                if (check_away) {
                    return !is_near;
                }
                if (!is_near) return false;
                if (cond.device_property == "rssi" || cond.device_property == "proximity" || cond.target_rssi != 0) {
                    switch (cond.op) {
                        case ConditionOperator::GREATER_THAN:          return live_rssi > cond.target_rssi;
                        case ConditionOperator::GREATER_THAN_OR_EQUAL: return live_rssi >= cond.target_rssi;
                        case ConditionOperator::LESS_THAN:             return live_rssi < cond.target_rssi;
                        case ConditionOperator::LESS_THAN_OR_EQUAL:    return live_rssi <= cond.target_rssi;
                        case ConditionOperator::EQUAL:                 return live_rssi == cond.target_rssi;
                        case ConditionOperator::NOT_EQUAL:             return live_rssi != cond.target_rssi;
                        default: return false;
                    }
                }
                return true;
            }

            if (cond.type == "ble_beacon" || cond.type == "beacon" || (cond.type == "ble_presence" && (!cond.beacon_uuid.empty() || cond.device_property == "beacon_present" || cond.device_property == "present" || cond.device_property == "away"))) {
                std::lock_guard<std::mutex> lock(s_ble_mutex);
                uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
                const std::string& target_uuid = !cond.beacon_uuid.empty() ? cond.beacon_uuid : (!cond.ble_device.empty() ? cond.ble_device : cond.target_string);
                bool check_away = (cond.device_property == "away" || (!cond.target_bool && (cond.device_property == "present" || cond.device_property == "beacon_present")));

                if (target_uuid.empty()) {
                    bool any_present = false;
                    for (const auto& kv : s_ble_beacons) {
                        if (cond.beacon_major > 0 && kv.second.major != cond.beacon_major) continue;
                        if (cond.beacon_minor > 0 && kv.second.minor != cond.beacon_minor) continue;
                        if (kv.second.present && (now_ms - kv.second.last_seen_ms <= 60000)) {
                            any_present = true;
                            break;
                        }
                    }
                    if (check_away) return !any_present;
                    return any_present == cond.target_bool;
                }

                for (const auto& kv : s_ble_beacons) {
                    bool match = false;
                    if (!kv.second.uuid.empty() && strcasestr(kv.second.uuid.c_str(), target_uuid.c_str()) != nullptr) match = true;
                    if (!kv.second.mac.empty() && mac_matches(target_uuid, kv.second.mac)) match = true;
                    if (!kv.second.name.empty() && strcasecmp(target_uuid.c_str(), kv.second.name.c_str()) == 0) match = true;
                    if (cond.beacon_major > 0 && kv.second.major != cond.beacon_major) match = false;
                    if (cond.beacon_minor > 0 && kv.second.minor != cond.beacon_minor) match = false;

                    if (match) {
                        bool is_present = kv.second.present && (now_ms - kv.second.last_seen_ms <= 60000);
                        if (check_away) {
                            return !is_present;
                        }
                        if (!is_present) return false;

                        // Target is present; if RSSI evaluation requested, check threshold
                        if (cond.device_property == "rssi" || cond.device_property == "proximity" || cond.target_rssi != 0) {
                            switch (cond.op) {
                                case ConditionOperator::GREATER_THAN:          return kv.second.rssi > cond.target_rssi;
                                case ConditionOperator::GREATER_THAN_OR_EQUAL: return kv.second.rssi >= cond.target_rssi;
                                case ConditionOperator::LESS_THAN:             return kv.second.rssi < cond.target_rssi;
                                case ConditionOperator::LESS_THAN_OR_EQUAL:    return kv.second.rssi <= cond.target_rssi;
                                case ConditionOperator::EQUAL:                 return kv.second.rssi == cond.target_rssi;
                                case ConditionOperator::NOT_EQUAL:             return kv.second.rssi != cond.target_rssi;
                                default: return false;
                            }
                        }
                        return true;
                    }
                }
                return check_away;
            }

            if (cond.type == "ble_device" || cond.type == "ble_presence") {
                std::lock_guard<std::mutex> lock(s_ble_mutex);
                uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
                const std::string& target_dev = !cond.ble_device.empty() ? cond.ble_device : cond.target_string;
                bool check_away = (cond.device_property == "away" || cond.device_property == "disconnected" || (!cond.target_bool && (cond.device_property == "present" || cond.device_property == "connected")));

                if (target_dev.empty()) {
                    bool any_connected = false;
                    for (const auto& kv : s_ble_devices) {
                        if (kv.second.connected && (now_ms - kv.second.last_seen_ms <= 60000)) {
                            any_connected = true;
                            break;
                        }
                    }
                    if (check_away) return !any_connected;
                    return any_connected == cond.target_bool;
                }

                for (const auto& kv : s_ble_devices) {
                    if (mac_matches(target_dev, kv.second.address) || strcasecmp(target_dev.c_str(), kv.second.name.c_str()) == 0) {
                        bool is_conn = kv.second.connected && (now_ms - kv.second.last_seen_ms <= 60000);
                        if (check_away) {
                            return !is_conn;
                        }
                        if (!is_conn) return false;

                        if (cond.device_property == "rssi" || cond.device_property == "proximity" || cond.target_rssi != 0) {
                            switch (cond.op) {
                                case ConditionOperator::GREATER_THAN:          return kv.second.rssi > cond.target_rssi;
                                case ConditionOperator::GREATER_THAN_OR_EQUAL: return kv.second.rssi >= cond.target_rssi;
                                case ConditionOperator::LESS_THAN:             return kv.second.rssi < cond.target_rssi;
                                case ConditionOperator::LESS_THAN_OR_EQUAL:    return kv.second.rssi <= cond.target_rssi;
                                case ConditionOperator::EQUAL:                 return kv.second.rssi == cond.target_rssi;
                                case ConditionOperator::NOT_EQUAL:             return kv.second.rssi != cond.target_rssi;
                                default: return false;
                            }
                        }
                        return true;
                    }
                }
                return check_away;
            }

            if (cond.type == "location" || cond.type == "phone_location") {
                double plat = 0.0, plon = 0.0;
                if (!can_engine_get_phone_location(&plat, &plon, nullptr)) return false;
                const double dist_m = phone_location_haversine_m(plat, plon, cond.location_lat, cond.location_lon);
                const bool inside = dist_m <= static_cast<double>(cond.location_radius_m);
                return cond.target_bool ? inside : !inside;
            }

            if (cond.type == "voltage" || cond.type == "vbat") {
                float vbat = vbat_sensor_get_last();
                switch (cond.op) {
                    case ConditionOperator::GREATER_THAN:          return vbat > cond.target_float;
                    case ConditionOperator::GREATER_THAN_OR_EQUAL: return vbat >= cond.target_float;
                    case ConditionOperator::LESS_THAN:             return vbat < cond.target_float;
                    case ConditionOperator::LESS_THAN_OR_EQUAL:    return vbat <= cond.target_float;
                    case ConditionOperator::EQUAL:                 return std::abs(vbat - cond.target_float) < 0.1f;
                    case ConditionOperator::NOT_EQUAL:             return std::abs(vbat - cond.target_float) >= 0.1f;
                    default: return false;
                }
            }

            uint8_t cached_frame[8] = {0};
            uint8_t cached_dlc = 0;
            if (!get_cached_can_frame(cond.can_id, cached_frame, &cached_dlc, cond.bus, !cond.has_bus)) return false;

            if (cond.byte_index >= 8 || cond.byte_index >= cached_dlc) return false;
            uint8_t actual = cached_frame[cond.byte_index];
            uint8_t mask = cond.byte_mask;

            uint8_t masked_actual = actual & mask;
            uint8_t masked_target = cond.target_value & mask;

            switch (cond.op) {
                case ConditionOperator::EQUAL:                 return masked_actual == masked_target;
                case ConditionOperator::NOT_EQUAL:             return masked_actual != masked_target;
                case ConditionOperator::LESS_THAN:             return masked_actual < masked_target;
                case ConditionOperator::LESS_THAN_OR_EQUAL:    return masked_actual <= masked_target;
                case ConditionOperator::GREATER_THAN:          return masked_actual > masked_target;
                case ConditionOperator::GREATER_THAN_OR_EQUAL: return masked_actual >= masked_target;
                default: return false;
            }
        }
    }
}

static bool evaluate_condition_ctx(const AutomationCondition& cond, const EvalContext& ctx) {
    bool raw = evaluate_condition_raw(cond, ctx);
    if (cond.for_ms == 0 || !cond.sustained) {
        return raw;
    }

    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    std::lock_guard<std::mutex> lk(cond.sustained->mtx);
    if (!ctx.mutate_sustained) {
        if (!raw) {
            return false;
        }
        return cond.sustained->active && (now_ms - cond.sustained->since_ms) >= cond.for_ms;
    }
    if (raw) {
        if (!cond.sustained->active) {
            cond.sustained->active = true;
            cond.sustained->since_ms = now_ms;
            return false;
        }
        return (now_ms - cond.sustained->since_ms) >= cond.for_ms;
    }
    cond.sustained->active = false;
    cond.sustained->since_ms = 0;
    return false;
}

bool evaluate_condition(const AutomationCondition& cond, bool mutate_sustained) {
    EvalContext ctx;
    ctx.mutate_sustained = mutate_sustained;
    return evaluate_condition_ctx(cond, ctx);
}

bool evaluate_condition_readonly(const AutomationCondition& cond) {
    return evaluate_condition(cond, false);
}

static bool condition_uses_can_id(const AutomationCondition& cond, uint32_t can_id) {
    if (cond.type == "can_state" && cond.can_id == can_id) return true;
    for (const auto& sub : cond.sub_conditions) {
        if (condition_uses_can_id(sub, can_id)) return true;
    }
    return false;
}

static void collect_sustained_condition_can_ids(const AutomationCondition& cond,
                                                PsramUnorderedSet<uint32_t>& out_ids,
                                                bool parent_sustained = false) {
    bool is_sustained = parent_sustained || (cond.for_ms > 0);
    if (is_sustained && cond.type == "can_state" && cond.can_id != 0) {
        out_ids.insert(cond.can_id);
    }
    for (const auto& sub : cond.sub_conditions) {
        collect_sustained_condition_can_ids(sub, out_ids, is_sustained);
    }
}

static void collect_sustained_step_can_ids(const PsramVector<ActionStep>& steps, PsramUnorderedSet<uint32_t>& out_ids) {
    for (const auto& step : steps) {
        if (step.type == ActionType::IF_THEN) {
            for (const auto& c : step.if_conditions) collect_sustained_condition_can_ids(c, out_ids);
            collect_sustained_step_can_ids(step.then_steps, out_ids);
            collect_sustained_step_can_ids(step.else_steps, out_ids);
        } else if (step.type == ActionType::CHOOSE) {
            for (const auto& br : step.choices) {
                for (const auto& c : br.conditions) collect_sustained_condition_can_ids(c, out_ids);
                collect_sustained_step_can_ids(br.sequence, out_ids);
            }
            collect_sustained_step_can_ids(step.default_steps, out_ids);
        } else if (step.type == ActionType::REPEAT_UNTIL || step.type == ActionType::WAIT_FOR) {
            collect_sustained_condition_can_ids(step.condition, out_ids);
            collect_sustained_step_can_ids(step.sequence, out_ids);
        }
    }
}

static void tick_sustained_condition_tree(const AutomationCondition& cond, uint32_t filter_can_id = 0) {
    if (cond.for_ms > 0 && (filter_can_id == 0 || condition_uses_can_id(cond, filter_can_id))) {
        (void)evaluate_condition(cond);
    }
    for (const auto& sub : cond.sub_conditions) {
        tick_sustained_condition_tree(sub, filter_can_id);
    }
}

static void tick_sustained_conditions_in_steps(const PsramVector<ActionStep>& steps, uint32_t filter_can_id = 0) {
    for (const auto& step : steps) {
        if (step.type == ActionType::IF_THEN) {
            for (const auto& c : step.if_conditions) tick_sustained_condition_tree(c, filter_can_id);
            tick_sustained_conditions_in_steps(step.then_steps, filter_can_id);
            tick_sustained_conditions_in_steps(step.else_steps, filter_can_id);
        } else if (step.type == ActionType::CHOOSE) {
            for (const auto& br : step.choices) {
                for (const auto& c : br.conditions) tick_sustained_condition_tree(c, filter_can_id);
                tick_sustained_conditions_in_steps(br.sequence, filter_can_id);
            }
            tick_sustained_conditions_in_steps(step.default_steps, filter_can_id);
        } else if (step.type == ActionType::REPEAT_UNTIL || step.type == ActionType::WAIT_FOR) {
            tick_sustained_condition_tree(step.condition, filter_can_id);
            tick_sustained_conditions_in_steps(step.sequence, filter_can_id);
        }
    }
}

bool is_match(const uint8_t* incoming_data, const EntityOption& option, uint8_t dlc) {
    if (!incoming_data || option.match_mask == 0) return false;
    for (int i = 0; i < 8; i++) {
        if ((option.match_mask & (1 << i)) != 0) {
            if (i >= dlc) return false;
            bool inverted = (option.invert_mask & (1 << i)) != 0;
            uint8_t mask = option.byte_masks[i];
            uint8_t actual = incoming_data[i] & mask;
            uint8_t target = option.match_payload[i] & mask;
            if (inverted) {
                if (actual == target) return false;
            } else {
                if (actual != target) return false;
            }
        }
    }
    return true;
}

static inline bool evaluate_masked_byte(uint8_t actual_value, uint8_t target_value, uint8_t mask,
                                        ConditionOperator op = ConditionOperator::EQUAL) {
    uint8_t actual_masked = actual_value & mask;
    uint8_t target_masked = target_value & mask;
    switch (op) {
        case ConditionOperator::NOT_EQUAL:             return actual_masked != target_masked;
        case ConditionOperator::LESS_THAN:             return actual_masked < target_masked;
        case ConditionOperator::LESS_THAN_OR_EQUAL:    return actual_masked <= target_masked;
        case ConditionOperator::GREATER_THAN:          return actual_masked > target_masked;
        case ConditionOperator::GREATER_THAN_OR_EQUAL: return actual_masked >= target_masked;
        case ConditionOperator::EQUAL:
        default:                                       return actual_masked == target_masked;
    }
}

static bool is_can_target_match(const uint8_t* incoming_data, uint8_t dlc, const AutomationTrigger& trig) {
    if (!incoming_data) return false;
    if (trig.type == "byte_transition") {
        if (trig.byte_index < 0 || trig.byte_index >= 8 || trig.byte_index >= dlc) return false;
        bool is_to = evaluate_masked_byte(incoming_data[trig.byte_index], trig.to_value, trig.byte_mask, trig.op);
        // Menu Up fallback alias: CAN ID 0x448, byte index 6 (D7)
        if (!is_to && trig.op == ConditionOperator::EQUAL && trig.can_id == 0x448 && trig.byte_index == 6 && (trig.to_value == 0x40 || trig.to_value == 0x02)) {
            uint8_t actual_nibble = incoming_data[6] & 0x0F;
            if (actual_nibble == 0x02 || actual_nibble == 0x04 || (incoming_data[6] & 0xF0) == 0x40) {
                is_to = true;
            }
        }
        return is_to;
    }

    if (trig.match_mask == 0) return true; // match whole ID if no byte mask
    for (int i = 0; i < 8; i++) {
        if ((trig.match_mask & (1 << i)) != 0) {
            if (i >= dlc) return false;
            uint8_t mask = trig.byte_masks[i];
            bool match = ((incoming_data[i] & mask) == (trig.match_payload[i] & mask));
            // Menu Up fallback alias: CAN ID 0x448, byte index 6 (D7)
            if (!match && trig.can_id == 0x448 && i == 6 && (trig.match_payload[6] == 0x40 || trig.match_payload[6] == 0x02)) {
                uint8_t actual_nibble = incoming_data[6] & 0x0F;
                if (actual_nibble == 0x02 || actual_nibble == 0x04 || (incoming_data[6] & 0xF0) == 0x40) {
                    match = true;
                }
            }
            if (!match) return false;
        }
    }
    return true;
}

static bool is_trigger_match(const uint8_t* incoming_data, uint8_t dlc,
                             const uint8_t* previous_data, uint8_t prev_dlc,
                             const AutomationTrigger& trig) {
    if (!incoming_data) return false;
    if (trig.type == "byte_transition") {
        if (trig.byte_index < 0 || trig.byte_index >= 8 || trig.byte_index >= dlc) return false;
        if (!previous_data || trig.byte_index >= prev_dlc) return false;
        bool is_to = is_can_target_match(incoming_data, dlc, trig);
        if (trig.has_from_value) {
            bool was_from = evaluate_masked_byte(previous_data[trig.byte_index], trig.from_value, trig.byte_mask);
            return was_from && is_to && ((previous_data[trig.byte_index] & trig.byte_mask) != (incoming_data[trig.byte_index] & trig.byte_mask));
        } else {
            bool was_to = evaluate_masked_byte(previous_data[trig.byte_index], trig.to_value, trig.byte_mask, trig.op);
            if (!was_to && trig.op == ConditionOperator::EQUAL && trig.can_id == 0x448 && trig.byte_index == 6 && (trig.to_value == 0x40 || trig.to_value == 0x02)) {
                uint8_t prev_nibble = previous_data[6] & 0x0F;
                was_to = (prev_nibble == 0x02 || prev_nibble == 0x04 || (previous_data[6] & 0xF0) == 0x40);
            }
            return !was_to && is_to;
        }
    }

    if (trig.click_count > 1 && previous_data && is_can_target_match(previous_data, prev_dlc, trig)) {
        return false; // Require rising edge for multi-click counting on can_rx triggers
    }

    return is_can_target_match(incoming_data, dlc, trig);
}

static inline uint32_t trace_now_uptime_ms() {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static inline int64_t trace_now_epoch_ms() {
    time_t now = time(nullptr);
    return (now > 1700000000) ? (static_cast<int64_t>(now) * 1000LL) : 0LL;
}

static inline uint16_t trace_current_vbat_mv() {
    if (!vbat_sensor_is_fresh()) return 0;
    float v = vbat_sensor_get_last();
    if (v <= 0.5f || v > 30.0f) return 0;
    return static_cast<uint16_t>(v * 1000.0f + 0.5f);
}

static inline uint32_t trace_offset_ms(const std::shared_ptr<TraceSession>& session, uint32_t now_ms) {
    if (!session || !session->rec) return 0;
    return (now_ms >= session->rec->started_uptime_ms) ? (now_ms - session->rec->started_uptime_ms) : 0;
}

static const char* trace_op_str(ConditionOperator op) {
    switch (op) {
        case ConditionOperator::NOT_EQUAL:             return "!=";
        case ConditionOperator::LESS_THAN:             return "<";
        case ConditionOperator::LESS_THAN_OR_EQUAL:    return "<=";
        case ConditionOperator::GREATER_THAN:          return ">";
        case ConditionOperator::GREATER_THAN_OR_EQUAL: return ">=";
        case ConditionOperator::EQUAL:
        default:                                       return "==";
    }
}

static void format_trigger_for_trace(const AutomationTrigger& trig, const char* source_label,
                                     char* label_out, size_t label_sz,
                                     char* detail_out, size_t detail_sz) {
    if (trig.type == "can_rx" || trig.type == "byte_transition") {
        if (trig.byte_index >= 0) {
            std::snprintf(label_out, label_sz, "CAN 0x%03lX D%d=0x%02X (Bus %u)",
                          static_cast<unsigned long>(trig.can_id),
                          trig.byte_index + 1,
                          static_cast<unsigned>(trig.to_value),
                          static_cast<unsigned>(trig.bus));
            std::snprintf(detail_out, detail_sz, "CAN 0x%03lX Bus %u · D%d & 0x%02X %s 0x%02X%s",
                          static_cast<unsigned long>(trig.can_id),
                          static_cast<unsigned>(trig.bus),
                          trig.byte_index + 1,
                          static_cast<unsigned>(trig.byte_mask),
                          trace_op_str(trig.op),
                          static_cast<unsigned>(trig.to_value),
                          trig.click_count > 1 ? " (multi-press)" : "");
        } else {
            std::snprintf(label_out, label_sz, "CAN 0x%03lX (Bus %u)",
                          static_cast<unsigned long>(trig.can_id),
                          static_cast<unsigned>(trig.bus));
            std::snprintf(detail_out, detail_sz, "CAN 0x%03lX frame match on Bus %u (mask 0x%02X)",
                          static_cast<unsigned long>(trig.can_id),
                          static_cast<unsigned>(trig.bus),
                          static_cast<unsigned>(trig.match_mask));
        }
    } else if (trig.type == "time_schedule") {
        std::snprintf(label_out, label_sz, "Schedule %02u:%02u",
                      static_cast<unsigned>(trig.schedule_time_min / 60),
                      static_cast<unsigned>(trig.schedule_time_min % 60));
        std::snprintf(detail_out, detail_sz, "Scheduled time %02u:%02u (weekdays mask 0x%02X)",
                      static_cast<unsigned>(trig.schedule_time_min / 60),
                      static_cast<unsigned>(trig.schedule_time_min % 60),
                      static_cast<unsigned>(trig.weekdays_mask));
    } else if (trig.type == "ble_button" || trig.type == "ble_key" || trig.type == "ble") {
        std::snprintf(label_out, label_sz, "BLE %s (%s)",
                      trig.ble_button.empty() ? "button" : trig.ble_button.c_str(),
                      trig.ble_action.empty() ? "press" : trig.ble_action.c_str());
        std::snprintf(detail_out, detail_sz, "BLE device=%s · button=%s · action=%s",
                      trig.ble_device.empty() ? "any" : trig.ble_device.c_str(),
                      trig.ble_button.empty() ? "any" : trig.ble_button.c_str(),
                      trig.ble_action.empty() ? "press" : trig.ble_action.c_str());
    } else if (trig.type == "ble_beacon" || trig.type == "ble_device" || trig.type == "ble_presence") {
        std::snprintf(label_out, label_sz, "BLE %s (%s)",
                      trig.ble_event.empty() ? "proximity" : trig.ble_event.c_str(),
                      !trig.beacon_uuid.empty() ? trig.beacon_uuid.c_str()
                                                : (!trig.ble_device.empty() ? trig.ble_device.c_str() : "any"));
        std::snprintf(detail_out, detail_sz, "Event=%s · target RSSI %d dBm",
                      trig.ble_event.empty() ? "proximity" : trig.ble_event.c_str(),
                      static_cast<int>(trig.target_rssi));
    } else if (trig.type == "location") {
        std::snprintf(label_out, label_sz, "Location %s (%.0fm)",
                      trig.location_event.empty() ? "enter" : trig.location_event.c_str(),
                      static_cast<double>(trig.location_radius_m));
        std::snprintf(detail_out, detail_sz, "Phone geofence %s (radius %.0f m)",
                      trig.location_event.empty() ? "enter" : trig.location_event.c_str(),
                      static_cast<double>(trig.location_radius_m));
    } else if (trig.type == "wifi" || trig.type == "device_event" || !trig.wifi_event.empty()) {
        std::snprintf(label_out, label_sz, "Wi-Fi %s",
                      trig.wifi_event.empty() ? "event" : trig.wifi_event.c_str());
        std::snprintf(detail_out, detail_sz, "Wi-Fi event=%s · SSID=%s",
                      trig.wifi_event.empty() ? "event" : trig.wifi_event.c_str(),
                      trig.ssid.empty() ? "any" : trig.ssid.c_str());
    } else {
        std::snprintf(label_out, label_sz, "%s",
                      (source_label && source_label[0]) ? source_label : trig.type.c_str());
        std::snprintf(detail_out, detail_sz, "Trigger type=%s · id=%s",
                      trig.type.c_str(),
                      trig.id.empty() ? "default" : trig.id.c_str());
    }
}

static void format_condition_for_trace(const AutomationCondition& cond, size_t idx,
                                       char* title_out, size_t title_sz,
                                       char* detail_out, size_t detail_sz) {
    if (cond.logic == ConditionLogic::AND_GROUP) {
        std::snprintf(title_out, title_sz, "AND group #%u (%u rules)",
                      static_cast<unsigned>(idx + 1), static_cast<unsigned>(cond.sub_conditions.size()));
        std::snprintf(detail_out, detail_sz, "All %u nested conditions must pass",
                      static_cast<unsigned>(cond.sub_conditions.size()));
    } else if (cond.logic == ConditionLogic::OR_GROUP) {
        std::snprintf(title_out, title_sz, "OR group #%u (%u rules)",
                      static_cast<unsigned>(idx + 1), static_cast<unsigned>(cond.sub_conditions.size()));
        std::snprintf(detail_out, detail_sz, "At least one of %u nested conditions must pass",
                      static_cast<unsigned>(cond.sub_conditions.size()));
    } else if (cond.logic == ConditionLogic::NOT_GROUP) {
        std::snprintf(title_out, title_sz, "NOT group #%u", static_cast<unsigned>(idx + 1));
        std::snprintf(detail_out, detail_sz, "Negated condition group (%u nested)",
                      static_cast<unsigned>(cond.sub_conditions.size()));
    } else if (cond.type == "triggered_by") {
        std::snprintf(title_out, title_sz, "Triggered by %s",
                      cond.trigger_id.empty() ? "any" : cond.trigger_id.c_str());
        std::snprintf(detail_out, detail_sz, "Requires firing trigger ID == '%s'", cond.trigger_id.c_str());
    } else if (cond.type == "time_condition" || cond.type == "time") {
        std::snprintf(title_out, title_sz, "Time %02u:%02u-%02u:%02u",
                      static_cast<unsigned>(cond.start_time_min / 60),
                      static_cast<unsigned>(cond.start_time_min % 60),
                      static_cast<unsigned>(cond.end_time_min / 60),
                      static_cast<unsigned>(cond.end_time_min % 60));
        std::snprintf(detail_out, detail_sz, "Time window %02u:%02u-%02u:%02u (weekdays 0x%02X)",
                      static_cast<unsigned>(cond.start_time_min / 60),
                      static_cast<unsigned>(cond.start_time_min % 60),
                      static_cast<unsigned>(cond.end_time_min / 60),
                      static_cast<unsigned>(cond.end_time_min % 60),
                      static_cast<unsigned>(cond.weekdays_mask));
    } else if (cond.type == "voltage") {
        const float cur_v = vbat_sensor_get_last();
        std::snprintf(title_out, title_sz, "12V battery %s %.2fV",
                      trace_op_str(cond.op), static_cast<double>(cond.target_float));
        std::snprintf(detail_out, detail_sz, "Actual %.2fV %s target %.2fV",
                      static_cast<double>(cur_v), trace_op_str(cond.op), static_cast<double>(cond.target_float));
    } else if (cond.type == "location") {
        std::snprintf(title_out, title_sz, "Phone %s %.0fm geofence",
                      cond.target_bool ? "inside" : "outside",
                      static_cast<double>(cond.location_radius_m));
        std::snprintf(detail_out, detail_sz, "Expected %s radius %.0f m",
                      cond.target_bool ? "inside" : "outside",
                      static_cast<double>(cond.location_radius_m));
    } else if (cond.type == "device_state" || cond.type == "wifi" || cond.type == "wifi_condition") {
        std::snprintf(title_out, title_sz, "Wi-Fi (%s)",
                      cond.device_property.empty() ? "wifi_connected" : cond.device_property.c_str());
        std::snprintf(detail_out, detail_sz, "Property=%s · expected=%s",
                      cond.device_property.empty() ? "wifi_connected" : cond.device_property.c_str(),
                      !cond.target_string.empty() ? cond.target_string.c_str()
                                                  : (cond.target_bool ? "true" : "false"));
    } else if (cond.type == "ble_presence" || cond.type == "ble_beacon" || cond.type == "ble_device") {
        std::snprintf(title_out, title_sz, "BLE %s",
                      !cond.beacon_uuid.empty() ? cond.beacon_uuid.c_str()
                                                : (!cond.ble_device.empty() ? cond.ble_device.c_str() : "presence"));
        std::snprintf(detail_out, detail_sz, "Property=%s · target=%s · RSSI=%d",
                      cond.device_property.empty() ? "present" : cond.device_property.c_str(),
                      cond.target_bool ? "true" : "false",
                      static_cast<int>(cond.target_rssi));
    } else {
        uint8_t frame[8] = {0};
        uint8_t dlc = 0;
        const bool seen = (cond.can_id != 0) &&
                          get_cached_can_frame(cond.can_id, frame, &dlc, cond.bus, true) &&
                          (cond.byte_index < dlc);
        std::snprintf(title_out, title_sz, "CAN 0x%03lX D%u %s 0x%02X",
                      static_cast<unsigned long>(cond.can_id),
                      static_cast<unsigned>(cond.byte_index + 1),
                      trace_op_str(cond.op),
                      static_cast<unsigned>(cond.target_value));
        if (seen) {
            const uint8_t cur_raw = frame[cond.byte_index];
            const uint8_t cur_masked = cur_raw & cond.byte_mask;
            std::snprintf(detail_out, detail_sz,
                          "CAN 0x%03lX D%u & 0x%02X %s 0x%02X (actual D%u=0x%02X -> 0x%02X)",
                          static_cast<unsigned long>(cond.can_id),
                          static_cast<unsigned>(cond.byte_index + 1),
                          static_cast<unsigned>(cond.byte_mask),
                          trace_op_str(cond.op),
                          static_cast<unsigned>(cond.target_value),
                          static_cast<unsigned>(cond.byte_index + 1),
                          static_cast<unsigned>(cur_raw),
                          static_cast<unsigned>(cur_masked));
        } else {
            std::snprintf(detail_out, detail_sz,
                          "CAN 0x%03lX D%u & 0x%02X %s 0x%02X (no frame cached yet)",
                          static_cast<unsigned long>(cond.can_id),
                          static_cast<unsigned>(cond.byte_index + 1),
                          static_cast<unsigned>(cond.byte_mask),
                          trace_op_str(cond.op),
                          static_cast<unsigned>(cond.target_value));
        }
    }
}

static CanBurstCmd* prepare_action_burst(uint32_t can_id, uint32_t delay_ms,
                                         const PsramVector<ActionStep>& steps,
                                         const std::string& trigger_id,
                                         std::shared_ptr<std::atomic<bool>> rule_is_running,
                                         std::shared_ptr<TraceSession> trace_session = nullptr);
static bool submit_action_burst(CanBurstCmd* cmd, TickType_t wait_ticks);

struct FiredRuleEvent {
    std::string rule_id;
    std::string rule_name;
    std::string trig_id;
    const char* source_label = "";
    CanBurstCmd* pending_cmd = nullptr;

    FiredRuleEvent() = default;
    FiredRuleEvent(std::string rid, std::string rname, std::string tid, const char* src, CanBurstCmd* cmd = nullptr)
        : rule_id(std::move(rid)), rule_name(std::move(rname)), trig_id(std::move(tid)), source_label(src), pending_cmd(cmd) {}
    FiredRuleEvent(const FiredRuleEvent&) = delete;
    FiredRuleEvent& operator=(const FiredRuleEvent&) = delete;
    FiredRuleEvent(FiredRuleEvent&& other) noexcept
        : rule_id(std::move(other.rule_id)),
          rule_name(std::move(other.rule_name)),
          trig_id(std::move(other.trig_id)),
          source_label(other.source_label),
          pending_cmd(other.pending_cmd) {
        other.pending_cmd = nullptr;
    }
    FiredRuleEvent& operator=(FiredRuleEvent&& other) noexcept {
        if (this != &other) {
            release_pending();
            rule_id = std::move(other.rule_id);
            rule_name = std::move(other.rule_name);
            trig_id = std::move(other.trig_id);
            source_label = other.source_label;
            pending_cmd = other.pending_cmd;
            other.pending_cmd = nullptr;
        }
        return *this;
    }
    ~FiredRuleEvent() {
        release_pending();
    }
    void release_pending() {
        if (pending_cmd) {
            if (pending_cmd->trace_session) {
                automation_traces_commit(pending_cmd->trace_session, TraceOutcome::FAILED,
                                         trace_now_uptime_ms(), "Action burst canceled before dispatch");
            }
            if (pending_cmd->rule_is_running) {
                pending_cmd->rule_is_running->store(false, std::memory_order_release);
            }
            delete pending_cmd;
            pending_cmd = nullptr;
        }
    }
};

static void dispatch_fired_rule_events(std::vector<FiredRuleEvent>& events, TickType_t queue_wait = 0) {
    for (auto& ev : events) {
        if (ev.pending_cmd) {
            CanBurstCmd* cmd = ev.pending_cmd;
            ev.pending_cmd = nullptr;
            if (!submit_action_burst(cmd, queue_wait)) {
                ESP_LOGW(TAG, "%s dropped rule '%s': TX command queue full", ev.source_label, ev.rule_name.c_str());
                continue;
            }
        }
        ESP_LOGI(TAG, "%s fired rule: %s (trigger: %s)", ev.source_label, ev.rule_name.c_str(), ev.trig_id.c_str());
        broadcast_ws_automation_event(ev.rule_id, ev.rule_name, ev.trig_id);
    }
}

static bool evaluate_trigger_state_now(const AutomationTrigger& trig, uint32_t now_ms);

static bool check_trigger_combine_mode(AutomationRule& rule, const AutomationTrigger& trig, uint32_t now_ms) {
    if (rule.triggers.size() <= 1 || rule.trigger_mode.empty() || rule.trigger_mode == "any") {
        return true;
    }

    if (!rule.trigger_state) {
        rule.trigger_state = std::make_shared<TriggerCombineState>();
    }
    auto& st = *rule.trigger_state;
    const size_t n = rule.triggers.size();
    if (st.last_hit_ms.size() != n) {
        st.last_hit_ms.assign(n, 0);
        st.seq_step = 0;
        st.seq_last_hit_ms = 0;
    }

    int trig_idx = -1;
    for (size_t i = 0; i < n; ++i) {
        if (&rule.triggers[i] == &trig || (!trig.id.empty() && rule.triggers[i].id == trig.id)) {
            trig_idx = static_cast<int>(i);
            break;
        }
    }
    if (trig_idx < 0) return false;

    const uint32_t window_ms = (rule.trigger_window_ms >= 500) ? rule.trigger_window_ms : 8000;

    if (rule.trigger_mode == "sequence") {
        if (st.seq_step > 0 && (now_ms - st.seq_last_hit_ms > window_ms)) {
            st.seq_step = 0;
        }
        if (static_cast<size_t>(trig_idx) == st.seq_step) {
            st.seq_step++;
            st.seq_last_hit_ms = now_ms;
            if (st.seq_step >= n) {
                st.seq_step = 0;
                st.seq_last_hit_ms = 0;
                return true;
            }
            return false;
        }
        if (st.seq_step > 0 && static_cast<size_t>(trig_idx) == st.seq_step - 1) {
            // Same previous trigger re-firing (e.g., periodic CAN frame); refresh timestamp
            st.seq_last_hit_ms = now_ms;
            return false;
        }
        if (trig_idx == 0) {
            st.seq_step = 1;
            st.seq_last_hit_ms = now_ms;
        } else {
            st.seq_step = 0;
            st.seq_last_hit_ms = 0;
        }
        return false;
    }

    if (rule.trigger_mode == "all") {
        st.last_hit_ms[trig_idx] = now_ms;
        bool all_satisfied = true;
        for (size_t i = 0; i < n; ++i) {
            if (i == static_cast<size_t>(trig_idx)) continue;
            bool recent = (st.last_hit_ms[i] != 0) && ((now_ms - st.last_hit_ms[i]) <= window_ms);
            if (!recent && !evaluate_trigger_state_now(rule.triggers[i], now_ms)) {
                all_satisfied = false;
                break;
            }
        }
        if (all_satisfied) {
            std::fill(st.last_hit_ms.begin(), st.last_hit_ms.end(), 0);
            return true;
        }
        return false;
    }

    return true;
}

static bool try_fire_rule_trigger(AutomationRule& rule, const AutomationTrigger& trig, uint32_t now_ms,
                                  const char* source_label, std::vector<FiredRuleEvent>* fired_out = nullptr) {
    if (rule.is_running && rule.is_running->load(std::memory_order_acquire)) {
        return false;
    }
    if (rule.last_exec_time_ms != 0 && (now_ms - rule.last_exec_time_ms < rule.cooldown_ms)) {
        return false;
    }

    if (!check_trigger_combine_mode(rule, trig, now_ms)) {
        return false;
    }

    EvalContext eval_ctx;
    eval_ctx.firing_trigger_id = trig.id.c_str();
    bool passed = true;
    int failed_cond_idx = -1;
    for (size_t c_idx = 0; c_idx < rule.conditions.size(); ++c_idx) {
        if (!evaluate_condition_ctx(rule.conditions[c_idx], eval_ctx)) {
            passed = false;
            failed_cond_idx = static_cast<int>(c_idx);
            break;
        }
    }

    if (!passed) {
        if (automation_traces_should_record_blocked(rule.id.c_str(), now_ms, 1000)) {
            char trig_label[80];
            char trig_detail[120];
            format_trigger_for_trace(trig, source_label, trig_label, sizeof(trig_label), trig_detail, sizeof(trig_detail));
            auto blocked_session = automation_traces_begin(
                rule.id.c_str(),
                rule.name.c_str(),
                trig.id.c_str(),
                trig_label,
                TraceSource::DEVICE_TRACE,
                now_ms,
                trace_now_epoch_ms(),
                trace_current_vbat_mv());
            if (blocked_session) {
                char trig_title[96];
                std::snprintf(trig_title, sizeof(trig_title), "Triggered by %s", trig_label);
                automation_traces_add_step(blocked_session, TracePhase::TRIGGER, TraceStatus::EXECUTED,
                                           0, TraceBranchKind::NONE, 0, 0,
                                           "trigger", trig_title, source_label, trig_detail);
                for (size_t c_idx = 0; c_idx < rule.conditions.size(); ++c_idx) {
                    char cid[28];
                    char ctitle[72];
                    char cdetail[120];
                    std::snprintf(cid, sizeof(cid), "condition/%u", static_cast<unsigned>(c_idx));
                    format_condition_for_trace(rule.conditions[c_idx], c_idx, ctitle, sizeof(ctitle), cdetail, sizeof(cdetail));
                    const TraceStatus st = (static_cast<int>(c_idx) < failed_cond_idx)
                                               ? TraceStatus::PASSED
                                               : (static_cast<int>(c_idx) == failed_cond_idx ? TraceStatus::FAILED : TraceStatus::SKIPPED);
                    const char* sub = (st == TraceStatus::PASSED)
                                          ? "Condition passed"
                                          : (st == TraceStatus::FAILED ? "Condition failed (stopped)" : "Not evaluated");
                    automation_traces_add_step(blocked_session, TracePhase::CONDITION, st,
                                               0, TraceBranchKind::NONE, 0, 0,
                                               cid, ctitle, sub, cdetail);
                }
                char summary_buf[96];
                std::snprintf(summary_buf, sizeof(summary_buf), "Stopped at guard condition #%d", failed_cond_idx + 1);
                automation_traces_commit(blocked_session, TraceOutcome::STOPPED_CONDITION, now_ms, summary_buf);
            }
        }
        return false;
    }

    char trig_label[80];
    char trig_detail[120];
    format_trigger_for_trace(trig, source_label, trig_label, sizeof(trig_label), trig_detail, sizeof(trig_detail));
    auto trace_session = automation_traces_begin(
        rule.id.c_str(),
        rule.name.c_str(),
        trig.id.c_str(),
        trig_label,
        TraceSource::DEVICE_TRACE,
        now_ms,
        trace_now_epoch_ms(),
        trace_current_vbat_mv());
    if (trace_session) {
        char trig_title[96];
        std::snprintf(trig_title, sizeof(trig_title), "Triggered by %s", trig_label);
        automation_traces_add_step(trace_session, TracePhase::TRIGGER, TraceStatus::EXECUTED,
                                   0, TraceBranchKind::NONE, 0, 0,
                                   "trigger", trig_title, source_label, trig_detail);
        for (size_t c_idx = 0; c_idx < rule.conditions.size(); ++c_idx) {
            char cid[28];
            char ctitle[72];
            char cdetail[120];
            std::snprintf(cid, sizeof(cid), "condition/%u", static_cast<unsigned>(c_idx));
            format_condition_for_trace(rule.conditions[c_idx], c_idx, ctitle, sizeof(ctitle), cdetail, sizeof(cdetail));
            automation_traces_add_step(trace_session, TracePhase::CONDITION, TraceStatus::PASSED,
                                       0, TraceBranchKind::NONE, 0, 0,
                                       cid, ctitle, "Condition passed", cdetail);
        }
    }

    CanBurstCmd* cmd = prepare_action_burst(0, 20, rule.actions, trig.id, rule.is_running, trace_session);
    if (!cmd) {
        if (trace_session) {
            automation_traces_commit(trace_session, TraceOutcome::FAILED, trace_now_uptime_ms(),
                                     "Could not queue action burst");
        }
        return false;
    }
    if (fired_out) {
        rule.last_exec_time_ms = now_ms;
        fired_out->emplace_back(rule.id, rule.name, trig.id, source_label, cmd);
        return true;
    }
    if (!submit_action_burst(cmd, 0)) {
        return false;
    }
    rule.last_exec_time_ms = now_ms;
    return true;
}

static constexpr uint32_t MULTI_CLICK_WINDOW_MS = 450;
static constexpr uint32_t MULTI_CLICK_DEBOUNCE_MS = 45;

static bool triggers_share_button_target(const AutomationTrigger& a, const AutomationTrigger& b) {
    const bool a_is_can = (a.type == "can_rx" || a.type == "byte_transition");
    const bool b_is_can = (b.type == "can_rx" || b.type == "byte_transition");
    if (a_is_can && b_is_can) {
        if (a.can_id != b.can_id || a.bus != b.bus) return false;
        if (a.byte_index >= 0 && b.byte_index >= 0) {
            return a.byte_index == b.byte_index &&
                   a.byte_mask == b.byte_mask &&
                   (a.to_value & a.byte_mask) == (b.to_value & b.byte_mask);
        }
        return a.match_mask == b.match_mask &&
               memcmp(a.match_payload, b.match_payload, 8) == 0;
    }

    const bool a_is_ble = (a.type == "ble_button" || a.type == "ble_key" || a.type == "ble");
    const bool b_is_ble = (b.type == "ble_button" || b.type == "ble_key" || b.type == "ble");
    if (a_is_ble && b_is_ble) {
        if (strcasecmp(a.ble_button.c_str(), b.ble_button.c_str()) != 0 &&
            a.ble_button != "any" && b.ble_button != "any") {
            return false;
        }
        if (!a.ble_device.empty() && !b.ble_device.empty() &&
            strcasecmp(a.ble_device.c_str(), b.ble_device.c_str()) != 0) {
            return false;
        }
        return true;
    }

    return false;
}

// Caller must hold g_automations_mutex
static bool has_higher_click_count_sibling(const AutomationTrigger& trig) {
    const uint8_t my_clicks = trig.click_count >= 1 ? trig.click_count : 1;
    for (const auto& rule : global_automations) {
        if (!rule.enabled) continue;
        for (const auto& other : rule.triggers) {
            const uint8_t other_clicks = other.click_count >= 1 ? other.click_count : 1;
            if (other_clicks > my_clicks && triggers_share_button_target(trig, other)) {
                return true;
            }
        }
    }
    return false;
}

// Caller must hold g_automations_mutex
static bool handle_trigger_press_edge(AutomationRule& rule, const AutomationTrigger& trig, uint32_t now_ms,
                                      const char* source_label, std::vector<FiredRuleEvent>* fired_out) {
    const uint8_t target_clicks = trig.click_count >= 1 ? trig.click_count : 1;
    const bool has_higher = has_higher_click_count_sibling(trig);

    if (target_clicks == 1 && !has_higher) {
        return try_fire_rule_trigger(rule, trig, now_ms, source_label, fired_out);
    }

    if (!trig.multi_click) {
        return (target_clicks == 1) ? try_fire_rule_trigger(rule, trig, now_ms, source_label, fired_out) : false;
    }

    bool fire_immediately = false;
    {
        std::lock_guard<std::mutex> lk(trig.multi_click->mtx);
        if (trig.multi_click->last_press_ms != 0 &&
            (now_ms - trig.multi_click->last_press_ms < MULTI_CLICK_DEBOUNCE_MS)) {
            return false;
        }
        if (trig.multi_click->pending &&
            (now_ms - trig.multi_click->last_press_ms <= MULTI_CLICK_WINDOW_MS)) {
            trig.multi_click->count++;
        } else {
            trig.multi_click->count = 1;
        }
        trig.multi_click->last_press_ms = now_ms;
        trig.multi_click->pending = true;
        can_engine_wake_time_scheduler();

        if (!has_higher && trig.multi_click->count == target_clicks) {
            trig.multi_click->pending = false;
            trig.multi_click->count = 0;
            fire_immediately = true;
        }
    }

    if (fire_immediately) {
        return try_fire_rule_trigger(rule, trig, now_ms, source_label, fired_out);
    }
    return false;
}

static bool evaluate_trigger_state_now(const AutomationTrigger& trig, uint32_t now_ms) {
    if (trig.type == "can_rx" || trig.type == "byte_transition") {
        uint8_t frame[8] = {0};
        uint8_t frame_dlc = 0;
        if (!get_cached_can_frame(trig.can_id, frame, &frame_dlc, trig.bus, false)) return false;
        return is_can_target_match(frame, frame_dlc, trig);
    }

    if (trig.type == "paak" || trig.type == "ble_paak") {
        bool check_away = (strcasecmp(trig.ble_event.c_str(), "away") == 0 ||
                           strcasecmp(trig.ble_event.c_str(), "exit") == 0 ||
                           strcasecmp(trig.ble_event.c_str(), "disconnected") == 0);
        int8_t live_rssi = -100;
        const bool is_near = ble_gatt_srv_is_paak_near(trig.ble_device, &live_rssi);
        if (check_away) return !is_near;
        if (!is_near) return false;
        return (trig.target_rssi == 0) || (live_rssi >= trig.target_rssi);
    }

    if (trig.type == "ble_beacon" || trig.type == "beacon" ||
        (trig.type == "ble_presence" && (!trig.beacon_uuid.empty() || trig.ble_event == "enter" || trig.ble_event == "exit" || trig.ble_event == "present" || trig.ble_event == "away" || trig.ble_event == "proximity"))) {
        std::lock_guard<std::mutex> lock(s_ble_mutex);
        const std::string& target_filter = !trig.beacon_uuid.empty() ? trig.beacon_uuid : (!trig.ble_device.empty() ? trig.ble_device : trig.client_mac);
        bool check_away = (strcasecmp(trig.ble_event.c_str(), "exit") == 0 || strcasecmp(trig.ble_event.c_str(), "away") == 0);

        if (target_filter.empty()) {
            bool any_present = false;
            for (const auto& kv : s_ble_beacons) {
                if (trig.beacon_major > 0 && kv.second.major != trig.beacon_major) continue;
                if (trig.beacon_minor > 0 && kv.second.minor != trig.beacon_minor) continue;
                if (kv.second.present && (now_ms - kv.second.last_seen_ms <= 60000)) {
                    if (check_away || trig.target_rssi == 0 || kv.second.rssi >= trig.target_rssi) {
                        any_present = true;
                        break;
                    }
                }
            }
            return check_away ? !any_present : any_present;
        }

        for (const auto& kv : s_ble_beacons) {
            bool match = false;
            if (!kv.second.uuid.empty() && strcasestr(kv.second.uuid.c_str(), target_filter.c_str()) != nullptr) match = true;
            if (!kv.second.mac.empty() && mac_matches(target_filter, kv.second.mac)) match = true;
            if (!kv.second.name.empty() && strcasecmp(target_filter.c_str(), kv.second.name.c_str()) == 0) match = true;
            if (trig.beacon_major > 0 && kv.second.major != trig.beacon_major) match = false;
            if (trig.beacon_minor > 0 && kv.second.minor != trig.beacon_minor) match = false;
            if (match) {
                bool is_present = kv.second.present && (now_ms - kv.second.last_seen_ms <= 60000);
                if (check_away) return !is_present;
                if (!is_present) return false;
                return (trig.target_rssi == 0) || (kv.second.rssi >= trig.target_rssi);
            }
        }
        return check_away;
    }

    if (trig.type == "ble_device_event" || trig.type == "ble_device" || trig.type == "ble_presence") {
        std::lock_guard<std::mutex> lock(s_ble_mutex);
        bool check_away = (strcasecmp(trig.ble_event.c_str(), "disconnected") == 0 || strcasecmp(trig.ble_event.c_str(), "away") == 0);
        if (trig.ble_device.empty()) {
            bool any_conn = false;
            for (const auto& kv : s_ble_devices) {
                if (kv.second.connected && (now_ms - kv.second.last_seen_ms <= 60000)) {
                    if (check_away || trig.target_rssi == 0 || kv.second.rssi >= trig.target_rssi) {
                        any_conn = true;
                        break;
                    }
                }
            }
            return check_away ? !any_conn : any_conn;
        }
        for (const auto& kv : s_ble_devices) {
            if (mac_matches(trig.ble_device, kv.second.address) || strcasecmp(trig.ble_device.c_str(), kv.second.name.c_str()) == 0) {
                bool is_conn = kv.second.connected && (now_ms - kv.second.last_seen_ms <= 60000);
                if (check_away) return !is_conn;
                if (!is_conn) return false;
                return (trig.target_rssi == 0) || (kv.second.rssi >= trig.target_rssi);
            }
        }
        return check_away;
    }

    if (trig.type == "wifi" || trig.type == "wifi_event" || trig.type == "device_event") {
        NetworkStatusInfo net = network_mgr_get_status();
        if (trig.wifi_event == "wifi_connected" || trig.wifi_event == "connected" || trig.wifi_event == "sta_connected") {
            if (!net.sta_connected) return false;
            if (!trig.ssid.empty() && strcasecmp(trig.ssid.c_str(), net.sta_ssid.c_str()) != 0) return false;
            return (trig.target_rssi == 0) || (net.sta_rssi >= trig.target_rssi);
        }
        if (trig.wifi_event == "wifi_disconnected" || trig.wifi_event == "disconnected" || trig.wifi_event == "sta_disconnected") {
            return !net.sta_connected;
        }
        if (trig.wifi_event == "ap_client_connected") {
            auto stations = network_mgr_get_ap_stations();
            if (trig.client_mac.empty()) {
                if (stations.empty()) return false;
                if (trig.target_rssi == 0) return true;
                for (const auto& sta : stations) {
                    if (sta.rssi >= trig.target_rssi) return true;
                }
                return false;
            }
            for (const auto& sta : stations) {
                if (mac_matches(trig.client_mac, sta.mac)) {
                    return (trig.target_rssi == 0) || (sta.rssi >= trig.target_rssi);
                }
            }
            return false;
        }
        if (trig.wifi_event == "ap_client_disconnected") {
            auto stations = network_mgr_get_ap_stations();
            if (trig.client_mac.empty()) return stations.empty();
            for (const auto& sta : stations) {
                if (mac_matches(trig.client_mac, sta.mac)) return false;
            }
            return true;
        }
    }

    if (trig.type == "location" || trig.type == "phone_location") {
        double plat = 0.0, plon = 0.0;
        if (!can_engine_get_phone_location(&plat, &plon, nullptr)) return false;
        const double dist_m = phone_location_haversine_m(plat, plon, trig.location_lat, trig.location_lon);
        const bool inside = dist_m <= static_cast<double>(trig.location_radius_m);
        const bool check_away = (strcasecmp(trig.location_event.c_str(), "exit") == 0 ||
                                 strcasecmp(trig.location_event.c_str(), "leave") == 0 ||
                                 strcasecmp(trig.location_event.c_str(), "outside") == 0);
        return check_away ? !inside : inside;
    }

    return false;
}

static void update_sustained_trigger_state(const AutomationTrigger& trig, bool now_true, uint32_t now_ms) {
    if (!trig.sustained) return;
    std::lock_guard<std::mutex> lk(trig.sustained->mtx);
    if (!now_true) {
        trig.sustained->active = false;
        trig.sustained->since_ms = 0;
        trig.sustained->fired = false;
    } else if (!trig.sustained->active) {
        trig.sustained->active = true;
        trig.sustained->since_ms = now_ms;
        trig.sustained->fired = false;
    }
}

static bool is_ambient_entity_id(const std::string& id) {
    return strcasecmp(id.c_str(), "ambient_light_colors") == 0 ||
           strcasecmp(id.c_str(), "ambient_mood_lighting") == 0 ||
           strcasecmp(id.c_str(), "ambient_mood_lamp_color") == 0 ||
           strcasecmp(id.c_str(), "mood_lighting") == 0 ||
           strcasecmp(id.c_str(), "ambient_light") == 0;
}

static constexpr int MAX_BURST_RECURSION_DEPTH = 8;

static void execute_can_burst_ctx(uint32_t can_id, const PsramVector<ActionStep>& steps,
                                  uint32_t delay_ms, const EvalContext& ctx, int depth);

static __attribute__((noinline)) void execute_entity_command_step(const ActionStep& step,
                                                                  const EvalContext& ctx, int depth) {
    const uint32_t step_start_ms = ctx.trace_session ? trace_now_uptime_ms() : 0;
    const uint8_t indent = static_cast<uint8_t>(depth > 3 ? 3 : depth);

    if (is_ambient_entity_id(step.entity_id)) {
        if (ambient_anim_start_by_name(step.command)) {
            std::string new_state = ambient_anim_get_effect_name();
            mitm_arm_entity("ambient_light_colors");
            {
                std::lock_guard<std::mutex> lock(g_catalog_mutex);
                for (auto& cat_ent : global_catalog) {
                    if (strcasecmp(cat_ent.id.c_str(), step.entity_id.c_str()) == 0 ||
                        cat_ent.id == "ambient_light_colors") {
                        cat_ent.current_state = new_state;
                    }
                }
            }
            mqtt_mgr_publish_entity_state("ambient_light_colors", new_state);
            broadcast_ws_state("ambient_light_colors", new_state);
            if (ctx.trace_session) {
                char title[72];
                std::snprintf(title, sizeof(title), "%s -> %s", step.entity_id.c_str(), new_state.c_str());
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, title, "Ambient animation", "Started ambient lighting effect");
            }
            return;
        }
        if (strcasecmp(step.command.c_str(), "stop") == 0) {
            ambient_anim_stop();
            if (ctx.trace_session) {
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, "Stop ambient lighting animation", "Ambient animation");
            }
            return;
        }
    }

    bool executed_inline = false;
    uint32_t tx_can_id = 0;
    uint32_t tx_delay_ms = 0;
    PsramVector<ActionStep> tx_steps;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        for (const auto& entity : global_catalog) {
            if (strcasecmp(entity.id.c_str(), step.entity_id.c_str()) == 0) {
                for (const auto& option : entity.options) {
                    if (strcasecmp(option.label.c_str(), step.command.c_str()) == 0 || (entity.options.size() == 1 && step.command.empty())) {
                        tx_can_id = entity.action_can_id;
                        tx_delay_ms = entity.delay_ms;
                        tx_steps = catalog_steps_to_action_steps(option.steps);
                        executed_inline = true;
                        break;
                    }
                }
                break;
            }
        }
    }
    if (executed_inline) {
        if (is_ambient_entity_id(step.entity_id)) {
            ambient_anim_stop();
        }
        mitm_arm_entity(step.entity_id);
        if (ctx.trace_session) {
            char title[72];
            char detail[120];
            std::snprintf(title, sizeof(title), "%s -> %s",
                          step.entity_id.c_str(),
                          step.command.empty() ? "Trigger" : step.command.c_str());
            std::snprintf(detail, sizeof(detail), "Entity command on 0x%03lX (%u CAN step%s)",
                          static_cast<unsigned long>(tx_can_id),
                          static_cast<unsigned>(tx_steps.size()),
                          tx_steps.size() == 1 ? "" : "s");
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                       nullptr, title, "Entity command", detail);
        }
        execute_can_burst_ctx(tx_can_id, tx_steps, tx_delay_ms, ctx, depth + 1);
    } else if (queue_entity_command(step.entity_id, step.command)) {
        if (ctx.trace_session) {
            char title[72];
            std::snprintf(title, sizeof(title), "%s -> %s",
                          step.entity_id.c_str(),
                          step.command.empty() ? "Trigger" : step.command.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms),
                                       trace_now_uptime_ms() - step_start_ms,
                                       nullptr, title, "Queued entity command");
        }
    } else {
        ESP_LOGW(TAG, "Entity '%s' command '%s' not found for inline execution",
                 step.entity_id.c_str(), step.command.c_str());
        if (ctx.trace_session) {
            char title[72];
            char detail[120];
            std::snprintf(title, sizeof(title), "%s -> %s",
                          step.entity_id.c_str(),
                          step.command.empty() ? "Trigger" : step.command.c_str());
            std::snprintf(detail, sizeof(detail), "Entity '%s' command '%s' not found in catalog",
                          step.entity_id.c_str(), step.command.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::FAILED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms),
                                       trace_now_uptime_ms() - step_start_ms,
                                       nullptr, title, "Command not found", detail);
        }
    }
}

static __attribute__((noinline)) void execute_cycle_entity_step(const ActionStep& step,
                                                                const EvalContext& ctx, int depth) {
    const uint32_t step_start_ms = ctx.trace_session ? trace_now_uptime_ms() : 0;
    const uint8_t indent = static_cast<uint8_t>(depth > 3 ? 3 : depth);

    CanEntity entity;
    if (!find_entity_in_catalog(step.entity_id, entity)) {
        ESP_LOGW(TAG, "CYCLE_ENTITY: Entity '%s' not found in catalog", step.entity_id.c_str());
        if (ctx.trace_session) {
            char title[72];
            std::snprintf(title, sizeof(title), "Cycle %s", step.entity_id.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::FAILED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                       nullptr, title, "Entity not found in catalog");
        }
        return;
    }

    PsramVector<std::string> states = step.cycle_states;
    if (states.empty()) {
        for (const auto& opt : entity.options) {
            if (!opt.label.empty()) states.push_back(opt.label);
        }
    }
    if (states.empty()) {
        ESP_LOGW(TAG, "CYCLE_ENTITY: Entity '%s' has no states to cycle", step.entity_id.c_str());
        if (ctx.trace_session) {
            char title[72];
            std::snprintf(title, sizeof(title), "Cycle %s", entity.ha_name.empty() ? step.entity_id.c_str() : entity.ha_name.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::FAILED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                       nullptr, title, "No states configured");
        }
        return;
    }

    auto find_option_by_label = [&](const std::string& lbl) -> const EntityOption* {
        for (const auto& opt : entity.options) {
            if (strcasecmp(opt.label.c_str(), lbl.c_str()) == 0) {
                return &opt;
            }
        }
        return nullptr;
    };

    int cur_idx = -1;
    if (entity.state_can_id != 0 && !(is_ambient_entity_id(entity.id) && ambient_anim_is_active())) {
        uint8_t frame[8] = {0};
        uint8_t frame_dlc = 0;
        if (get_cached_can_frame(entity.state_can_id, frame, &frame_dlc, entity.bus, false)) {
            for (int idx = 0; idx < (int)states.size(); ++idx) {
                const EntityOption* opt = find_option_by_label(states[idx]);
                if (opt && opt->match_mask != 0 && is_match(frame, *opt, frame_dlc)) {
                    cur_idx = idx;
                    break;
                }
            }
        }
    }
    if (cur_idx < 0 && !entity.current_state.empty()) {
        for (int idx = 0; idx < (int)states.size(); ++idx) {
            if (strcasecmp(states[idx].c_str(), entity.current_state.c_str()) == 0) {
                cur_idx = idx;
                break;
            }
        }
    }

    const char* prev_label = (cur_idx >= 0 && cur_idx < (int)states.size())
                                 ? states[cur_idx].c_str()
                                 : (entity.current_state.empty() ? "unknown" : entity.current_state.c_str());

    std::string target_label;
    const int n = (int)states.size();
    if (cur_idx < 0) {
        if (step.cycle_fallback_state == "__none__") {
            ESP_LOGI(TAG, "CYCLE_ENTITY: '%s' current state unknown/outside sequence and fallback is none", step.entity_id.c_str());
            if (ctx.trace_session) {
                char title[72];
                std::snprintf(title, sizeof(title), "Cycle %s (skipped)", entity.ha_name.empty() ? step.entity_id.c_str() : entity.ha_name.c_str());
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::SKIPPED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                           nullptr, title, "State outside sequence (fallback: none)");
            }
            return;
        }
        if (step.cycle_fallback_state.empty() || step.cycle_fallback_state == "__first__") {
            target_label = states[0];
        } else {
            target_label = step.cycle_fallback_state;
        }
        if (step.ping_pong_dir) {
            step.ping_pong_dir->store(1);
        }
    } else if (n == 1) {
        target_label = states[0];
    } else if (step.cycle_direction == "ping_pong") {
        int dir = step.ping_pong_dir ? step.ping_pong_dir->load() : 1;
        if (cur_idx == 0) dir = 1;
        else if (cur_idx >= n - 1) dir = -1;
        int next_idx = cur_idx + dir;
        if (next_idx < 0) next_idx = 0;
        if (next_idx >= n) next_idx = n - 1;
        if (step.ping_pong_dir) {
            if (dir > 0 && next_idx >= n - 1) step.ping_pong_dir->store(-1);
            else if (dir < 0 && next_idx <= 0) step.ping_pong_dir->store(1);
            else step.ping_pong_dir->store(dir);
        }
        target_label = states[next_idx];
    } else {
        const bool is_rev = (step.cycle_direction == "reverse");
        int next_idx = is_rev ? (cur_idx - 1) : (cur_idx + 1);
        if (next_idx >= n) next_idx = step.cycle_wrap ? 0 : (n - 1);
        if (next_idx < 0) next_idx = step.cycle_wrap ? (n - 1) : 0;
        target_label = states[next_idx];
    }

    const EntityOption* target_opt = find_option_by_label(target_label);
    std::string resolved_label = target_label;
    if (target_opt) {
        if (is_ambient_entity_id(entity.id)) {
            ambient_anim_stop();
        }
        uint32_t tx_can_id = entity.action_can_id ? entity.action_can_id : entity.state_can_id;
        mitm_arm_entity(entity.id);
        resolved_label = target_opt->label;
        if (ctx.trace_session) {
            char title[72];
            char detail[120];
            std::snprintf(title, sizeof(title), "Cycle %s -> %s",
                          entity.ha_name.empty() ? step.entity_id.c_str() : entity.ha_name.c_str(),
                          resolved_label.c_str());
            std::snprintf(detail, sizeof(detail), "Transition: %s -> %s (%s)",
                          prev_label, resolved_label.c_str(), step.cycle_direction.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                       nullptr, title, step.cycle_direction.c_str(), detail);
        }
        execute_can_burst_ctx(tx_can_id, catalog_steps_to_action_steps(target_opt->steps), entity.delay_ms, ctx, depth + 1);
    } else if (is_ambient_entity_id(entity.id) && ambient_anim_start_by_name(target_label)) {
        resolved_label = ambient_anim_get_effect_name();
        mitm_arm_entity(entity.id);
        if (ctx.trace_session) {
            char title[72];
            std::snprintf(title, sizeof(title), "Cycle %s -> %s",
                          entity.ha_name.empty() ? step.entity_id.c_str() : entity.ha_name.c_str(),
                          resolved_label.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms),
                                       trace_now_uptime_ms() - step_start_ms,
                                       nullptr, title, "Ambient animation");
        }
    } else {
        ESP_LOGW(TAG, "CYCLE_ENTITY: Target state '%s' not found in entity '%s'", target_label.c_str(), step.entity_id.c_str());
        if (ctx.trace_session) {
            char title[72];
            char detail[120];
            std::snprintf(title, sizeof(title), "Cycle %s", entity.ha_name.empty() ? step.entity_id.c_str() : entity.ha_name.c_str());
            std::snprintf(detail, sizeof(detail), "Target state '%s' not found in entity options", target_label.c_str());
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::FAILED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                       nullptr, title, "Target state missing", detail);
        }
        return;
    }

    // Sync live entity state cache and broadcast outside g_catalog_mutex
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        for (auto& cat_ent : global_catalog) {
            if (cat_ent.id == entity.id) {
                cat_ent.current_state = resolved_label;
                break;
            }
        }
    }
    std::string mqtt_payload = resolved_label;
    if (entity.ha_domain == "switch") {
        std::string l_lower = resolved_label;
        std::transform(l_lower.begin(), l_lower.end(), l_lower.begin(), ::tolower);
        if (l_lower.find("off") != std::string::npos || l_lower.find("disable") != std::string::npos || l_lower.find("inactive") != std::string::npos) {
            mqtt_payload = "OFF";
        } else {
            mqtt_payload = "ON";
        }
    }
    mqtt_mgr_publish_entity_state(entity.id, mqtt_payload);
    broadcast_ws_state(entity.id, resolved_label);

    if (step.cycle_show_popup) {
        std::string ent_name = !entity.ha_name.empty() ? entity.ha_name : step.entity_id;
        std::string popup_txt;
        if (!step.cycle_popup_prefix.empty()) {
            const std::string& tmpl = step.cycle_popup_prefix;
            if (tmpl.find("{state}") != std::string::npos || tmpl.find("{entity}") != std::string::npos) {
                popup_txt = tmpl;
                size_t pos = 0;
                while ((pos = popup_txt.find("{state}", pos)) != std::string::npos) {
                    popup_txt.replace(pos, 7, resolved_label);
                    pos += resolved_label.length();
                }
                pos = 0;
                while ((pos = popup_txt.find("{entity}", pos)) != std::string::npos) {
                    popup_txt.replace(pos, 8, ent_name);
                    pos += ent_name.length();
                }
            } else {
                popup_txt = tmpl + resolved_label;
            }
        } else {
            popup_txt = ent_name + ": " + resolved_label;
        }

        if (step.popup_level == "none" || step.popup_level == "raw" || step.popup_level == "plain") {
            track_popup_show(popup_txt.c_str());
        } else if (step.popup_level == "warning") {
            track_popup_show_warning(popup_txt.c_str());
        } else if (step.popup_level == "error") {
            track_popup_show_error(popup_txt.c_str());
        } else {
            track_popup_show_info(popup_txt.c_str());
        }
    }
}

// Dispatches a TRANSMIT_FRAME step whose logical bus is not wired to a local port onto a bound
// remote relay port (TX_SINGLE over BLE). Returns false when no remote endpoint exists, true when
// the step was handled (even if the relay rejected/dropped it; failures are logged).
static bool try_remote_can_tx(const ActionStep& step, const twai_message_t& msg, uint32_t frame_delay_ms) {
    if (step.logical_bus == LogicalBus::NONE) return false;
    const CanTopology topo = parser_get_can_topology();
    BusEndpoint ep = resolve_logical_bus_endpoint(step.logical_bus, topo);
    if (ep.kind != BusEndpointKind::REMOTE && step.logical_bus_fallbacks != 0U) {
        for (uint8_t v = 1; v <= 8U; ++v) {
            if (!(step.logical_bus_fallbacks & logical_bus_bit(static_cast<LogicalBus>(v)))) continue;
            BusEndpoint alt = resolve_logical_bus_endpoint(static_cast<LogicalBus>(v), topo);
            if (alt.kind == BusEndpointKind::REMOTE) { ep = alt; break; }
        }
    }
    if (ep.kind != BusEndpointKind::REMOTE) return false;

    const uint8_t flags = msg.extd ? RELAY_FRAME_FLAG_EXTD : 0U;
    const uint8_t dlc = msg.data_length_code <= 8 ? msg.data_length_code : 8;
    for (int r = 0; r < step.repeat; r++) {
        esp_err_t err = relay_link_send_tx_single(std::string(ep.relay_id), ep.port, flags,
                                                  msg.identifier, msg.data, dlc);
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "Remote TX 0x%03lX via relay %s port %u failed: %s",
                     (unsigned long)msg.identifier, ep.relay_id, (unsigned)ep.port, esp_err_to_name(err));
            if (err == ESP_ERR_INVALID_STATE || err == ESP_ERR_NOT_FOUND) break; // relay offline
        }
        if (frame_delay_ms > 0) vTaskDelay(pdMS_TO_TICKS(frame_delay_ms));
    }
    return true;
}

static void execute_can_burst_ctx(uint32_t can_id, const PsramVector<ActionStep>& steps,
                                  uint32_t delay_ms, const EvalContext& ctx, int depth) {
    if (depth > MAX_BURST_RECURSION_DEPTH) {
        ESP_LOGW(TAG, "execute_can_burst: max recursion depth (%d) exceeded, aborting nested steps",
                 MAX_BURST_RECURSION_DEPTH);
        if (ctx.trace_session) {
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::FAILED,
                                       static_cast<uint8_t>(depth > 3 ? 3 : depth), TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, trace_now_uptime_ms()), 0,
                                       nullptr, "Aborted nested actions", "Max recursion depth exceeded");
        }
        return;
    }

    const uint8_t indent = static_cast<uint8_t>(depth > 3 ? 3 : depth);
    twai_message_t tx_msg = {};
    tx_msg.extd = 0;
    tx_msg.data_length_code = 8;

    for (const auto& step : steps) {
        const uint32_t step_start_ms = ctx.trace_session ? trace_now_uptime_ms() : 0;

        if (step.type == ActionType::DELAY) {
            vTaskDelay(pdMS_TO_TICKS(step.delay_ms));
            if (ctx.trace_session) {
                char title[72];
                std::snprintf(title, sizeof(title), "Wait %lu ms", static_cast<unsigned long>(step.delay_ms));
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, title, "Delay");
            }
            continue;
        }

        if (step.type == ActionType::ENTITY_COMMAND) {
            execute_entity_command_step(step, ctx, depth);
            continue;
        }

        if (step.type == ActionType::TRACK_POPUP) {
            track_popup_style_t style = track_popup_parse_style(step.popup_style.c_str());
            uint32_t arm_ms = step.hold_ms + (style != TRACK_POPUP_STYLE_MEDIA ? 1000U : 0U);
            mitm_arm_entity("cluster_track_popup_message", arm_ms);
            const std::string& txt = !step.popup_text.empty() ? step.popup_text : step.popup_message;
            if (!txt.empty()) {
                int32_t hold_ms = static_cast<int32_t>(step.hold_ms);
                const char* sub = step.popup_subtitle.empty() ? nullptr : step.popup_subtitle.c_str();
                if (step.popup_level == "none" || step.popup_level == "raw" || step.popup_level == "plain") {
                    track_popup_show_styled(style, txt.c_str(), sub, hold_ms);
                } else if (step.popup_level == "warning") {
                    track_popup_show_warning_styled(style, txt.c_str(), sub, hold_ms);
                } else if (step.popup_level == "error" || step.popup_level == "critical") {
                    track_popup_show_error_styled(style, txt.c_str(), sub, hold_ms);
                } else {
                    track_popup_show_info_styled(style, txt.c_str(), sub, hold_ms);
                }
            }
            if (ctx.trace_session) {
                char title[72];
                std::snprintf(title, sizeof(title), "Head unit popup: \"%s\"", txt.empty() ? "(empty)" : txt.c_str());
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION,
                                           txt.empty() ? TraceStatus::SKIPPED : TraceStatus::EXECUTED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, title, step.popup_level.c_str(),
                                           step.popup_subtitle.empty() ? txt.c_str() : step.popup_subtitle.c_str());
            }
            continue;
        }


        if (step.type == ActionType::PRECONDITION) {
            precondition_execute_action(step.precon_mode.c_str(), step.precon_action.c_str());
            if (ctx.trace_session) {
                char title[72];
                std::snprintf(title, sizeof(title), "Battery preconditioning: %s",
                              step.precon_action.empty() ? "start" : step.precon_action.c_str());
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, title, step.precon_mode.c_str());
            }
            continue;
        }

        if (step.type == ActionType::CLIMATE_TARGET) {
            float temp_c = step.target_temp_c > 0 ? step.target_temp_c : 22.0f;
            uint32_t dur_sec = step.duration_minutes > 0 ? step.duration_minutes * 60 : 900;
            esp_err_t clim_err = remote_climate_start(temp_c, step.defrost, dur_sec);
            if (clim_err != ESP_OK) {
                ESP_LOGW(TAG, "CLIMATE_TARGET action skipped: I-CAN bus is not configured/available");
            }
            if (ctx.trace_session) {
                char title[72];
                char detail[120];
                std::snprintf(title, sizeof(title), "Set climate to %.1f C", static_cast<double>(temp_c));
                std::snprintf(detail, sizeof(detail),
                              clim_err == ESP_OK ? "Defrost %s · %lu min" : "Failed (%s): I-CAN bus not available",
                              clim_err == ESP_OK ? (step.defrost ? "On" : "Off") : esp_err_to_name(clim_err),
                              static_cast<unsigned long>(dur_sec / 60));
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION,
                                           clim_err == ESP_OK ? TraceStatus::EXECUTED : TraceStatus::FAILED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, title,
                                           clim_err == ESP_OK ? (step.defrost ? "With defrost" : "Remote climate") : "I-CAN unavailable",
                                           detail);
            }
            continue;
        }

        if (step.type == ActionType::HUD_NAV) {
            if (step.nav_action == "clear") {
                hud_nav_clear();
            } else {
                mitm_arm_entity("hud_turn_by_turn_maneuver");
                hud_nav_instruction_t instr = {};
                instr.warn_distance_meters = 0xFFFF;
                instr.popup_distance_meters = 0xFFFF;
                instr.camera_alert_type = 0xFF;
                instr.warning_zone = 0x0F;
                instr.curve_warning = 0x0F;
                instr.icon = (hud_maneuver_icon_t)step.nav_icon;
                instr.direction_deg = step.nav_direction_deg;
                instr.distance_meters = step.nav_distance_meters;
                instr.bar_graph = step.nav_bars;
                instr.speed_limit_kph = step.nav_speed_limit;
                instr.speed_camera_alert = step.nav_camera_alert;
                if (!step.nav_street.empty()) {
                    instr.street_name = step.nav_street.c_str();
                }
                instr.has_lane_guidance = step.nav_has_lane_guidance;
                instr.num_lanes = step.nav_num_lanes;
                memcpy(instr.lane_directions, step.nav_lane_directions, 8);
                memcpy(instr.lane_recommended, step.nav_lane_recommended, 8);
                hud_nav_update(&instr);
            }
            if (ctx.trace_session) {
                const bool is_clear = (step.nav_action == "clear");
                char detail[120];
                if (is_clear) {
                    std::snprintf(detail, sizeof(detail), "Cleared active HUD navigation guidance");
                } else {
                    std::snprintf(detail, sizeof(detail), "Icon 0x%02X · %u m%s%s",
                                  static_cast<unsigned>(step.nav_icon),
                                  static_cast<unsigned>(step.nav_distance_meters),
                                  step.nav_street.empty() ? "" : " · ",
                                  step.nav_street.c_str());
                }
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::EXECUTED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr,
                                           is_clear ? "Clear HUD turn-by-turn" : "Update HUD turn-by-turn",
                                           is_clear ? "Clear display" : (step.nav_street.empty() ? "HUD nav" : step.nav_street.c_str()),
                                           detail);
            }
            continue;
        }

        if (step.type == ActionType::IF_THEN) {
            bool passed = !step.if_conditions_invalid;
            if (passed) {
                for (const auto& c : step.if_conditions) {
                    if (!evaluate_condition_ctx(c, ctx)) {
                        passed = false;
                        break;
                    }
                }
            }
            if (ctx.trace_session) {
                char detail[120];
                if (step.if_conditions_invalid) {
                    std::snprintf(detail, sizeof(detail), "IF condition invalid/unresolved; defaulted to ELSE");
                } else if (!step.if_conditions.empty()) {
                    char ctitle[72];
                    format_condition_for_trace(step.if_conditions[0], 0, ctitle, sizeof(ctitle), detail, sizeof(detail));
                } else {
                    std::snprintf(detail, sizeof(detail), "No conditions (always true)");
                }
                automation_traces_add_step(ctx.trace_session, TracePhase::BRANCH,
                                           passed ? TraceStatus::PASSED : TraceStatus::INFO,
                                           indent,
                                           passed ? TraceBranchKind::THEN : TraceBranchKind::ELSE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                           nullptr,
                                           passed ? "If / Then -> Took THEN branch" : "If / Then -> Took ELSE branch",
                                           passed ? "Condition matched" : "Condition false",
                                           detail);
            }
            if (passed) {
                execute_can_burst_ctx(can_id, step.then_steps, delay_ms, ctx, depth + 1);
            } else {
                execute_can_burst_ctx(can_id, step.else_steps, delay_ms, ctx, depth + 1);
            }
            continue;
        }

        if (step.type == ActionType::CHOOSE) {
            bool matched = false;
            const size_t total_choices = step.choices.size();
            const size_t state_count = (step.cycle_ping_pong && total_choices >= 2) ? (total_choices / 2) : total_choices;

            for (size_t idx = 0; idx < state_count; ++idx) {
                const auto& choice = step.choices[idx];
                bool branch_passed = !choice.conditions_invalid;
                if (branch_passed) {
                    for (const auto& c : choice.conditions) {
                        if (!evaluate_condition_ctx(c, ctx)) {
                            branch_passed = false;
                            break;
                        }
                    }
                }
                if (branch_passed) {
                    if (ctx.trace_session) {
                        char title[72];
                        char sub[56];
                        std::snprintf(title, sizeof(title), "Choose -> Matched Option #%u", static_cast<unsigned>(idx + 1));
                        std::snprintf(sub, sizeof(sub), "Option %u of %u",
                                      static_cast<unsigned>(idx + 1), static_cast<unsigned>(state_count));
                        automation_traces_add_step(ctx.trace_session, TracePhase::BRANCH, TraceStatus::PASSED,
                                                   indent, TraceBranchKind::CHOICE,
                                                   trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                                   nullptr, title, sub);
                    }
                    if (step.cycle_ping_pong && step.ping_pong_dir && state_count >= 2 && (idx + state_count) < total_choices) {
                        int dir = step.ping_pong_dir->load();
                        if (idx == 0) {
                            dir = 1;
                        } else if (idx == state_count - 1) {
                            dir = -1;
                        }
                        const size_t exec_idx = (dir < 0) ? (idx + state_count) : idx;
                        // Pre-flip if this step lands on an endpoint so the next press bounces immediately
                        if (dir > 0 && (idx + 1) >= state_count - 1) {
                            step.ping_pong_dir->store(-1);
                        } else if (dir < 0 && idx <= 1) {
                            step.ping_pong_dir->store(1);
                        } else {
                            step.ping_pong_dir->store(dir);
                        }
                        execute_can_burst_ctx(can_id, step.choices[exec_idx].sequence, delay_ms, ctx, depth + 1);
                    } else {
                        execute_can_burst_ctx(can_id, choice.sequence, delay_ms, ctx, depth + 1);
                    }
                    matched = true;
                    break;
                }
            }
            if (!matched) {
                const bool has_default = !step.default_steps.empty();
                if (ctx.trace_session) {
                    char sub[56];
                    std::snprintf(sub, sizeof(sub), "Checked %u option%s",
                                  static_cast<unsigned>(state_count), state_count == 1 ? "" : "s");
                    automation_traces_add_step(ctx.trace_session, TracePhase::BRANCH,
                                               has_default ? TraceStatus::INFO : TraceStatus::SKIPPED,
                                               indent, TraceBranchKind::DEFAULT,
                                               trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                               nullptr,
                                               has_default ? "Choose -> Took default branch" : "Choose -> No option matched",
                                               sub);
                }
                if (has_default) {
                    if (step.cycle_ping_pong && step.ping_pong_dir) {
                        step.ping_pong_dir->store(1);
                    }
                    execute_can_burst_ctx(can_id, step.default_steps, delay_ms, ctx, depth + 1);
                }
            }
            continue;
        }

        if (step.type == ActionType::CYCLE_ENTITY) {
            execute_cycle_entity_step(step, ctx, depth);
            continue;
        }

        if (step.type == ActionType::REPEAT_UNTIL || step.type == ActionType::WAIT_FOR) {
            uint32_t start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
            EvalContext wait_ctx = ctx;
            wait_ctx.wait_for_start_ms = start_ms;
            wait_ctx.wait_for_start_ble_seq = s_ble_event_seq.load(std::memory_order_acquire);
            const uint32_t start_auto_gen = g_automations_gen.load(std::memory_order_acquire);
            const uint32_t effective_timeout_ms = step.timeout_ms > 0 ? step.timeout_ms : 60000;
            const uint32_t interval = step.interval_ms > 0 ? step.interval_ms : 50;
            constexpr uint32_t POLL_SLICE_MS = 25;

            auto should_abort_loop = [&]() -> bool {
                return power_mgr_is_restarting() ||
                       !are_automations_active() ||
                       g_automations_gen.load(std::memory_order_acquire) != start_auto_gen;
            };

            bool condition_met = false;
            bool aborted = false;
            uint32_t iterations = 0;
            int repeat_branch_step_idx = -1;
            if (ctx.trace_session && step.type == ActionType::REPEAT_UNTIL) {
                repeat_branch_step_idx = automation_traces_add_step(
                    ctx.trace_session,
                    TracePhase::BRANCH,
                    TraceStatus::INFO,
                    indent,
                    TraceBranchKind::REPEAT,
                    trace_offset_ms(ctx.trace_session, step_start_ms),
                    0,
                    nullptr,
                    "Repeat until condition",
                    "Running...");
            }
            while (!condition_met) {
                if (should_abort_loop()) {
                    aborted = true;
                    ESP_LOGI(TAG, "Aborting %s loop (automations disabled/reloaded or restarting)",
                             step.type == ActionType::WAIT_FOR ? "WAIT_FOR" : "REPEAT_UNTIL");
                    break;
                }
                uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
                if ((now_ms - start_ms) >= effective_timeout_ms) {
                    ESP_LOGW(TAG, "Timeout waiting for condition in %s (%lu ms elapsed)",
                             step.type == ActionType::WAIT_FOR ? "WAIT_FOR" : "REPEAT_UNTIL",
                             (unsigned long)(now_ms - start_ms));
                    break;
                }

                if (step.type == ActionType::WAIT_FOR) {
                    if (evaluate_condition_ctx(step.condition, wait_ctx)) {
                        condition_met = true;
                        break;
                    }
                    uint32_t remaining_timeout = effective_timeout_ms - (now_ms - start_ms);
                    uint32_t sleep_ms = std::min(std::min(interval, POLL_SLICE_MS), remaining_timeout);
                    if (sleep_ms == 0) sleep_ms = 1;
                    vTaskDelay(pdMS_TO_TICKS(sleep_ms));
                    continue;
                }

                iterations++;
                if (!step.sequence.empty()) {
                    // Trace only the first loop pass so repeated polling does not fill the 24-step buffer
                    EvalContext pass_ctx = ctx;
                    if (iterations > 1) {
                        pass_ctx.trace_session = nullptr;
                    }
                    execute_can_burst_ctx(can_id, step.sequence, delay_ms, pass_ctx, depth + 1);
                }

                if (should_abort_loop()) {
                    aborted = true;
                    ESP_LOGI(TAG, "Aborting REPEAT_UNTIL loop (automations disabled/reloaded or restarting)");
                    break;
                }
                if (evaluate_condition_ctx(step.condition, wait_ctx)) {
                    condition_met = true;
                    break;
                }

                uint32_t wait_start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
                while (true) {
                    if (should_abort_loop()) {
                        aborted = true;
                        ESP_LOGI(TAG, "Aborting REPEAT_UNTIL wait (automations disabled/reloaded or restarting)");
                        break;
                    }
                    uint32_t poll_now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
                    if ((poll_now_ms - start_ms) >= effective_timeout_ms) {
                        break;
                    }
                    if (evaluate_condition_ctx(step.condition, wait_ctx)) {
                        condition_met = true;
                        break;
                    }
                    uint32_t waited_ms = poll_now_ms - wait_start_ms;
                    if (waited_ms >= interval) {
                        break;
                    }
                    uint32_t remaining_interval = interval - waited_ms;
                    uint32_t remaining_timeout = effective_timeout_ms - (poll_now_ms - start_ms);
                    uint32_t slice_ms = std::min(POLL_SLICE_MS, std::min(remaining_interval, remaining_timeout));
                    if (slice_ms == 0) slice_ms = 1;
                    vTaskDelay(pdMS_TO_TICKS(slice_ms));
                }
                if (aborted || condition_met) {
                    break;
                }
            }
            if (ctx.trace_session) {
                const uint32_t elapsed = trace_now_uptime_ms() - start_ms;
                const bool is_wait = (step.type == ActionType::WAIT_FOR);
                char detail[120];
                if (is_wait) {
                    std::snprintf(detail, sizeof(detail), "%s after %lu ms (timeout %lu ms)",
                                  condition_met ? "Condition met" : (aborted ? "Aborted" : "Timed out"),
                                  static_cast<unsigned long>(elapsed),
                                  static_cast<unsigned long>(effective_timeout_ms));
                } else {
                    std::snprintf(detail, sizeof(detail), "%s after %lu pass%s (%lu ms)",
                                  condition_met ? "Stop condition met" : (aborted ? "Aborted" : "Timed out"),
                                  static_cast<unsigned long>(iterations),
                                  iterations == 1 ? "" : "es",
                                  static_cast<unsigned long>(elapsed));
                }
                const TraceStatus st = condition_met
                                           ? TraceStatus::PASSED
                                           : (aborted ? TraceStatus::SKIPPED : TraceStatus::FAILED);
                const char* status_sub = condition_met ? "Condition met" : (aborted ? "Aborted" : "Timed out");
                if (!is_wait && repeat_branch_step_idx >= 0) {
                    automation_traces_update_step(
                        ctx.trace_session,
                        repeat_branch_step_idx,
                        st,
                        elapsed,
                        status_sub,
                        detail);
                } else {
                    automation_traces_add_step(ctx.trace_session,
                                               is_wait ? TracePhase::ACTION : TracePhase::BRANCH,
                                               st,
                                               indent,
                                               is_wait ? TraceBranchKind::NONE : TraceBranchKind::REPEAT,
                                               trace_offset_ms(ctx.trace_session, step_start_ms),
                                               elapsed,
                                               nullptr,
                                               is_wait ? "Wait for condition" : "Repeat until condition",
                                               status_sub,
                                               detail);
                }
            }
            if (aborted) {
                break;
            }
            if (step.type == ActionType::WAIT_FOR && !condition_met) {
                ESP_LOGW(TAG, "WAIT_FOR condition not met before timeout; aborting remainder of action sequence");
                break;
            }
            continue;
        }

        tx_msg.identifier = step.can_id ? step.can_id : can_id;
        tx_msg.data_length_code = (step.dlc <= 8) ? step.dlc : 8;
        if (tx_msg.identifier == 0 && step.mask == 0) {
            ESP_LOGW(TAG, "Refusing to transmit empty CAN frame (ID 0x000, mask 0x00)");
            if (ctx.trace_session) {
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION, TraceStatus::FAILED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms), 0,
                                           nullptr, "Empty CAN TX skipped", "ID 0x000 / empty payload");
            }
            continue;
        }
        memset(tx_msg.data, 0, 8);

        for (int i = 0; i < 8; i++) {
            if (step.mask & (1 << i)) {
                tx_msg.data[i] = step.payload[i];
            }
        }

        if (tx_msg.identifier == AMBIENT_CAN_ID_DASH && ambient_anim_is_active()) {
            const bool is_brightness_ctrl = (tx_msg.data[0] == 0x00 && tx_msg.data[1] == 0x02 && tx_msg.data[2] == 0x08);
            const bool is_brightness_off = is_brightness_ctrl && (tx_msg.data[3] == 0xA0 && tx_msg.data[4] == 0x00);
            if (!is_brightness_ctrl || is_brightness_off) {
                ambient_anim_stop();
            }
        }

        uint32_t frame_delay_ms = (step.delay_ms > 0) ? step.delay_ms : delay_ms;
        if (step.bus >= CAN_BUS_COUNT) {
            const bool remote_ok = try_remote_can_tx(step, tx_msg, frame_delay_ms);
            if (!remote_ok) {
                ESP_LOGW(TAG, "Suppressing CAN TX for ID 0x%03lX: required vehicle bus is not wired to CAN0/CAN1 or a remote relay",
                         (unsigned long)tx_msg.identifier);
            }
            if (ctx.trace_session) {
                char title[72];
                char detail[120];
                std::snprintf(title, sizeof(title), "CAN TX 0x%03lX (%s)",
                              static_cast<unsigned long>(tx_msg.identifier),
                              remote_ok ? "remote relay" : "bus unwired");
                std::snprintf(detail, sizeof(detail),
                              remote_ok ? "Dispatched via BLE relay (%s) · %02X %02X %02X %02X %02X %02X %02X %02X"
                                        : "Bus %s is not wired to CAN0/CAN1 or a paired relay",
                              logical_bus_to_str(step.logical_bus),
                              tx_msg.data[0], tx_msg.data[1], tx_msg.data[2], tx_msg.data[3],
                              tx_msg.data[4], tx_msg.data[5], tx_msg.data[6], tx_msg.data[7]);
                automation_traces_add_step(ctx.trace_session, TracePhase::ACTION,
                                           remote_ok ? TraceStatus::EXECUTED : TraceStatus::FAILED,
                                           indent, TraceBranchKind::NONE,
                                           trace_offset_ms(ctx.trace_session, step_start_ms),
                                           trace_now_uptime_ms() - step_start_ms,
                                           nullptr, title,
                                           remote_ok ? "Remote relay" : "Bus not wired", detail);
            }
            continue;
        }
        can_bus_t target_bus = (step.bus == 1) ? CAN_BUS_1 : CAN_BUS_0;
        mitm_arm_can_id(tx_msg.identifier);
        int tx_ok_count = 0;
        int tx_fail_count = 0;
        esp_err_t last_tx_err = ESP_OK;
        for (int r = 0; r < step.repeat; r++) {
            twai_message_t msg_to_send = tx_msg;
            fwd_result_t fwd_res = precondition_fwd_hook(&msg_to_send, target_bus);
            if (fwd_res == FWD_BLOCK) {
                continue;
            }

            fwd_res = hud_nav_fwd(&msg_to_send, target_bus);
            if (fwd_res == FWD_BLOCK) {
                continue;
            }
            esp_err_t tx_err = can_send(target_bus, &msg_to_send, pdMS_TO_TICKS(10));
            if (tx_err == ESP_OK) {
                tx_ok_count++;
                board_led_can_activity();
                if (frame_delay_ms > 0) {
                    vTaskDelay(pdMS_TO_TICKS(frame_delay_ms));
                }
            } else if (tx_err == ESP_ERR_INVALID_STATE) {
                tx_fail_count++;
                last_tx_err = tx_err;
                ESP_LOGW(TAG, "CAN TX suppressed/unavailable for ID 0x%03lX (bus %d); aborting remaining %d repeats",
                         (unsigned long)msg_to_send.identifier, (int)target_bus, step.repeat - r - 1);
                break;
            } else {
                tx_fail_count++;
                last_tx_err = tx_err;
                ESP_LOGW(TAG, "CAN TX failed or queue full for ID 0x%03lX (%s)",
                         (unsigned long)msg_to_send.identifier, esp_err_to_name(tx_err));
                vTaskDelay(pdMS_TO_TICKS(frame_delay_ms > 0 ? frame_delay_ms : 2));
            }
        }
        if (ctx.trace_session) {
            char title[72];
            char sub[56];
            char detail[120];
            std::snprintf(title, sizeof(title), "CAN TX 0x%03lX (Bus %d)",
                          static_cast<unsigned long>(tx_msg.identifier), static_cast<int>(target_bus));
            if (tx_fail_count == 0) {
                std::snprintf(sub, sizeof(sub), "Bus %d · %dx sent",
                              static_cast<int>(target_bus), tx_ok_count > 0 ? tx_ok_count : static_cast<int>(step.repeat));
                std::snprintf(detail, sizeof(detail), "0x%03lX [%02X %02X %02X %02X %02X %02X %02X %02X]",
                              static_cast<unsigned long>(tx_msg.identifier),
                              tx_msg.data[0], tx_msg.data[1], tx_msg.data[2], tx_msg.data[3],
                              tx_msg.data[4], tx_msg.data[5], tx_msg.data[6], tx_msg.data[7]);
            } else {
                std::snprintf(sub, sizeof(sub),
                              last_tx_err == ESP_ERR_INVALID_STATE ? "TX blocked/listen-only" : "CAN TX failed");
                std::snprintf(detail, sizeof(detail), "0x%03lX on Bus %d failed (%s; %d/%d sent)",
                              static_cast<unsigned long>(tx_msg.identifier),
                              static_cast<int>(target_bus),
                              esp_err_to_name(last_tx_err),
                              tx_ok_count, static_cast<int>(step.repeat));
            }
            automation_traces_add_step(ctx.trace_session, TracePhase::ACTION,
                                       tx_fail_count > 0 ? TraceStatus::FAILED : TraceStatus::EXECUTED,
                                       indent, TraceBranchKind::NONE,
                                       trace_offset_ms(ctx.trace_session, step_start_ms),
                                       trace_now_uptime_ms() - step_start_ms,
                                       nullptr, title, sub, detail);
        }
    }
}

void execute_can_burst(uint32_t can_id, const PsramVector<ActionStep>& steps, uint32_t delay_ms) {
    execute_can_burst_ctx(can_id, steps, delay_ms, EvalContext{}, 0);
}

static bool has_word_ci(const std::string& haystack_lower, const char* needle_lower) {
    if (!needle_lower || !*needle_lower) return false;
    const size_t nlen = strlen(needle_lower);
    size_t pos = 0;
    while ((pos = haystack_lower.find(needle_lower, pos)) != std::string::npos) {
        bool left_ok = (pos == 0) || !std::isalnum((unsigned char)haystack_lower[pos - 1]);
        bool right_ok = (pos + nlen >= haystack_lower.length()) ||
                        !std::isalnum((unsigned char)haystack_lower[pos + nlen]);
        if (left_ok && right_ok) {
            return true;
        }
        pos += 1;
    }
    return false;
}

static bool is_off_label_ci(const std::string& lower) {
    return has_word_ci(lower, "off") ||
           has_word_ci(lower, "inactive") ||
           has_word_ci(lower, "disable") ||
           has_word_ci(lower, "disabled") ||
           has_word_ci(lower, "shut") ||
           has_word_ci(lower, "stop") ||
           has_word_ci(lower, "cancel");
}

static bool is_on_label_ci(const std::string& lower) {
    if (is_off_label_ci(lower)) return false;
    return has_word_ci(lower, "on") ||
           has_word_ci(lower, "active") ||
           has_word_ci(lower, "enable") ||
           has_word_ci(lower, "enabled") ||
           has_word_ci(lower, "start");
}

bool queue_entity_command(const std::string& entity_id, const std::string& command_label) {
    // Check if entity_id matches an active automation rule (release g_automations_mutex before MQTT/WS calls)
    {
        std::string matched_rule_id, matched_rule_name, matched_state;
        bool matched_rule = false;
        bool enabled_changed = false;
        bool trigger_manual = false;
        CanBurstCmd* pending_manual_cmd = nullptr;
        {
            std::lock_guard<std::mutex> lock(g_automations_mutex);
            for (auto& rule : global_automations) {
                if (rule.id == entity_id) {
                    matched_rule = true;
                    matched_rule_id = rule.id;
                    matched_rule_name = rule.name;
                    std::string cmd_lower = command_label;
                    std::transform(cmd_lower.begin(), cmd_lower.end(), cmd_lower.begin(), ::tolower);
                    if (cmd_lower == "off" || cmd_lower == "0" || cmd_lower == "false" || cmd_lower == "disable") {
                        enabled_changed = rule.enabled;
                        rule.enabled = false;
                        matched_state = "OFF";
                    } else if (cmd_lower == "on" || cmd_lower == "1" || cmd_lower == "true" || cmd_lower == "enable") {
                        enabled_changed = !rule.enabled;
                        rule.enabled = true;
                        matched_state = "ON";
                    } else {
                        trigger_manual = true;
                        uint32_t now_ms = trace_now_uptime_ms();
                        rule.last_exec_time_ms = now_ms;
                        if (rule.is_running && rule.is_running->load()) {
                            ESP_LOGW(TAG, "Rule '%s' is already executing; skipping manual trigger", rule.name.c_str());
                        } else {
                            auto manual_session = automation_traces_begin(
                                rule.id.c_str(),
                                rule.name.c_str(),
                                "manual_ha",
                                "Manual run (Home Assistant / MQTT)",
                                TraceSource::MANUAL,
                                now_ms,
                                trace_now_epoch_ms(),
                                trace_current_vbat_mv());
                            if (manual_session) {
                                automation_traces_add_step(manual_session, TracePhase::TRIGGER, TraceStatus::EXECUTED,
                                                           0, TraceBranchKind::NONE, 0, 0,
                                                           "trigger", "Manually triggered via Home Assistant / MQTT",
                                                           command_label.c_str(), "Guard conditions bypassed for manual run");
                                for (size_t c_idx = 0; c_idx < rule.conditions.size(); ++c_idx) {
                                    char cid[28];
                                    char ctitle[72];
                                    char cdetail[120];
                                    std::snprintf(cid, sizeof(cid), "condition/%u", static_cast<unsigned>(c_idx));
                                    format_condition_for_trace(rule.conditions[c_idx], c_idx, ctitle, sizeof(ctitle), cdetail, sizeof(cdetail));
                                    automation_traces_add_step(manual_session, TracePhase::CONDITION, TraceStatus::BYPASSED,
                                                               0, TraceBranchKind::NONE, 0, 0,
                                                               cid, ctitle, "Bypassed (manual run)", cdetail);
                                }
                            }
                            pending_manual_cmd = prepare_action_burst(0, 20, rule.actions, "manual_ha", rule.is_running, manual_session);
                            if (!pending_manual_cmd && manual_session) {
                                automation_traces_commit(manual_session, TraceOutcome::FAILED, trace_now_uptime_ms(),
                                                         "Could not queue manual action burst");
                            }
                        }
                    }
                    break;
                }
            }
        }
        if (matched_rule) {
            if (trigger_manual) {
                bool manual_ok = pending_manual_cmd ? submit_action_burst(pending_manual_cmd, pdMS_TO_TICKS(10)) : false;
                ESP_LOGI(TAG, "Triggering automation rule '%s' manually via command '%s'", matched_rule_id.c_str(), command_label.c_str());
                broadcast_ws_automation_event(matched_rule_id, matched_rule_name, "manual_ha");
                return manual_ok;
            }
            parser_rebuild_trigger_mitm_rules();
            mqtt_mgr_publish_entity_state(matched_rule_id, matched_state);
            broadcast_ws_state(matched_rule_id, matched_state);
            if (enabled_changed) {
                mqtt_mgr_on_automation_enabled_changed();
            }
            ESP_LOGI(TAG, "Automation rule '%s' %s via entity command", matched_rule_id.c_str(), matched_state == "ON" ? "enabled" : "disabled");
            return true;
        }
    }

    if (entity_id == "phone_location" || entity_id == "phone_location_set") {
        if (command_label.empty() || command_label[0] != '{') return false;
        cJSON* root = cJSON_Parse(command_label.c_str());
        if (!root) return false;
        cJSON* la = cJSON_GetObjectItem(root, "lat");
        if (!la) la = cJSON_GetObjectItem(root, "latitude");
        cJSON* lo = cJSON_GetObjectItem(root, "lon");
        if (!lo) lo = cJSON_GetObjectItem(root, "lng");
        if (!lo) lo = cJSON_GetObjectItem(root, "longitude");
        cJSON* ac = cJSON_GetObjectItem(root, "accuracy");
        if (!ac) ac = cJSON_GetObjectItem(root, "accuracy_m");
        cJSON* ts = cJSON_GetObjectItem(root, "timestamp");
        if (!ts) ts = cJSON_GetObjectItem(root, "timestamp_ms");
        bool ok = false;
        double lat = 0.0, lon = 0.0;
        float acc = -1.0f;
        uint64_t ts_ms = 0;
        if (cJSON_IsNumber(la) && cJSON_IsNumber(lo) &&
            std::isfinite(la->valuedouble) && std::isfinite(lo->valuedouble)) {
            lat = la->valuedouble;
            lon = lo->valuedouble;
            if (cJSON_IsNumber(ac) && std::isfinite(ac->valuedouble) && ac->valuedouble >= 0.0) {
                acc = static_cast<float>(ac->valuedouble);
            }
            if (cJSON_IsNumber(ts) && std::isfinite(ts->valuedouble) && ts->valuedouble > 0.0) {
                const double tv = ts->valuedouble;
                ts_ms = (tv < 1e12) ? static_cast<uint64_t>(tv * 1000.0) : static_cast<uint64_t>(tv);
            }
            ok = can_engine_update_phone_location(lat, lon, acc, ts_ms);
        }
        cJSON_Delete(root);
        return ok;
    }

    if (entity_id == "battery_preconditioning" || entity_id == "precondition") {
        std::string mode = "persistent";
        std::string act = "start";
        if (!command_label.empty() && command_label[0] == '{') {
            cJSON* root = cJSON_Parse(command_label.c_str());
            if (root) {
                cJSON* m = cJSON_GetObjectItem(root, "mode");
                if (m && cJSON_IsString(m)) mode = m->valuestring;
                cJSON* a = cJSON_GetObjectItem(root, "action");
                if (a && cJSON_IsString(a)) act = a->valuestring;
                cJSON_Delete(root);
            }
        } else if (!command_label.empty()) {
            std::string c_lower = command_label;
            std::transform(c_lower.begin(), c_lower.end(), c_lower.begin(), ::tolower);
            if (c_lower.find("stop") != std::string::npos || c_lower.find("cancel") != std::string::npos || c_lower.find("off") != std::string::npos) {
                act = "stop";
                mode = "cancel";
            } else if (c_lower.find("toggle") != std::string::npos) {
                act = "toggle";
                mode = "";
            } else if (c_lower.find("continuous") != std::string::npos) {
                mode = "continuous";
            } else if (c_lower.find("once") != std::string::npos || c_lower.find("single") != std::string::npos) {
                mode = "once";
            } else {
                mode = "persistent";
            }
        }
        precondition_execute_action(mode.c_str(), act.c_str());
        return true;
    }

    if (entity_id == "remote_climate_handoff") {
        remote_climate_handoff_cfg_t cfg = {};
        remote_climate_get_handoff_config(&cfg);
        if (!command_label.empty() && command_label[0] == '{') {
            cJSON* root = cJSON_Parse(command_label.c_str());
            if (!root || !cJSON_IsObject(root)) {
                if (root) cJSON_Delete(root);
                return false;
            }
            auto read_bool = [&](const char* key, bool cur) -> bool {
                cJSON* it = cJSON_GetObjectItemCaseSensitive(root, key);
                return cJSON_IsBool(it) ? cJSON_IsTrue(it) : cur;
            };
            cfg.enabled       = read_bool("enabled", cfg.enabled);
            cfg.temperature   = read_bool("temperature", cfg.temperature);
            cfg.steering_heat = read_bool("steering_heat", cfg.steering_heat);
            cfg.seats         = read_bool("seats", cfg.seats);
            cfg.rear_defrost  = read_bool("rear_defrost", cfg.rear_defrost);
            cfg.front_defrost = read_bool("front_defrost", cfg.front_defrost);
            cJSON_Delete(root);
        } else {
            std::string c_lower = command_label;
            std::transform(c_lower.begin(), c_lower.end(), c_lower.begin(), ::tolower);
            if (c_lower == "on" || c_lower == "1" || c_lower == "true" || c_lower == "enable") {
                cfg.enabled = true;
            } else if (c_lower == "off" || c_lower == "0" || c_lower == "false" || c_lower == "disable") {
                cfg.enabled = false;
            } else {
                return false;
            }
        }
        remote_climate_set_handoff_config(&cfg, true);
        return true;
    }

    if (entity_id == "remote_climate" || entity_id == "remote_climate_tmu" || entity_id == "remote_climate_start_smart") {
        float temp_c = 22.0f;
        bool defrost = false;
        uint16_t opts = 0;
        remote_climate_seats_t seats = { 0U, 0U, 0U, 0U };
        uint32_t duration_sec = 900;
        bool is_start = true;

        auto parse_seat_json = [](cJSON* item) -> uint8_t {
            if (!item) return REMOTE_CLIMATE_SEAT_NONE;
            if (cJSON_IsNumber(item)) {
                int v = item->valueint;
                if (v >= REMOTE_CLIMATE_SEAT_OFF && v <= REMOTE_CLIMATE_SEAT_HEAT_HIGH) {
                    return static_cast<uint8_t>(v);
                }
                return REMOTE_CLIMATE_SEAT_NONE;
            }
            if (cJSON_IsString(item) && item->valuestring) {
                std::string s = item->valuestring;
                std::transform(s.begin(), s.end(), s.begin(), ::tolower);
                if (s == "off") return REMOTE_CLIMATE_SEAT_OFF;
                if (s == "cool_low" || s == "low cool" || s == "vent_low" || s == "cool1") return REMOTE_CLIMATE_SEAT_COOL_LOW;
                if (s == "cool_med" || s == "cool_medium" || s == "medium cool" || s == "vent_med" || s == "cool2") return REMOTE_CLIMATE_SEAT_COOL_MED;
                if (s == "cool_high" || s == "high cool" || s == "vent_high" || s == "cool3") return REMOTE_CLIMATE_SEAT_COOL_HIGH;
                if (s == "heat_low" || s == "low heat" || s == "heat1") return REMOTE_CLIMATE_SEAT_HEAT_LOW;
                if (s == "heat_med" || s == "heat_medium" || s == "medium heat" || s == "heat2") return REMOTE_CLIMATE_SEAT_HEAT_MED;
                if (s == "heat_high" || s == "high heat" || s == "heat3") return REMOTE_CLIMATE_SEAT_HEAT_HIGH;
            }
            return REMOTE_CLIMATE_SEAT_NONE;
        };

        if (!command_label.empty() && command_label[0] == '{') {
            cJSON* root = cJSON_Parse(command_label.c_str());
            if (root) {
                cJSON* act = cJSON_GetObjectItem(root, "action");
                if (act && cJSON_IsString(act)) {
                    std::string a = act->valuestring;
                    std::transform(a.begin(), a.end(), a.begin(), ::tolower);
                    if (a == "stop" || a == "off") is_start = false;
                }
                cJSON* t = cJSON_GetObjectItem(root, "temp");
                if (!t) t = cJSON_GetObjectItem(root, "temperature");
                if (t && cJSON_IsNumber(t)) temp_c = (float)t->valuedouble;

                cJSON* d = cJSON_GetObjectItem(root, "defrost");
                if (d && cJSON_IsBool(d)) defrost = cJSON_IsTrue(d);

                cJSON* rd = cJSON_GetObjectItem(root, "rear_defrost");
                if (rd && cJSON_IsBool(rd) && cJSON_IsTrue(rd)) {
                    opts |= REMOTE_CLIMATE_OPT_REAR_DEFROST;
                }

                cJSON* sh = cJSON_GetObjectItem(root, "steering_heat");
                if (sh && cJSON_IsBool(sh) && cJSON_IsTrue(sh)) {
                    opts |= REMOTE_CLIMATE_OPT_STEERING_HEAT;
                }

                cJSON* ds = cJSON_GetObjectItem(root, "driver_seat");
                if (!ds) ds = cJSON_GetObjectItem(root, "drv_seat");
                seats.driver = parse_seat_json(ds);

                cJSON* ps = cJSON_GetObjectItem(root, "passenger_seat");
                if (!ps) ps = cJSON_GetObjectItem(root, "ast_seat");
                seats.passenger = parse_seat_json(ps);

                cJSON* rls = cJSON_GetObjectItem(root, "rear_left_seat");
                if (!rls) rls = cJSON_GetObjectItem(root, "rl_seat");
                seats.rear_left = parse_seat_json(rls);

                cJSON* rrs = cJSON_GetObjectItem(root, "rear_right_seat");
                if (!rrs) rrs = cJSON_GetObjectItem(root, "rr_seat");
                seats.rear_right = parse_seat_json(rrs);

                cJSON* dur = cJSON_GetObjectItem(root, "duration");
                if (dur && cJSON_IsNumber(dur)) duration_sec = (uint32_t)dur->valueint;

                cJSON_Delete(root);
            }
        } else {
            std::string c_lower = command_label;
            std::transform(c_lower.begin(), c_lower.end(), c_lower.begin(), ::tolower);
            if (c_lower == "off" || c_lower == "0" || c_lower == "stop" || c_lower == "inactive" || c_lower == "disable" || c_lower.find("off") != std::string::npos) {
                is_start = false;
            } else if (c_lower == "toggle") {
                is_start = !remote_climate_is_active();
            }
        }

        if (defrost) {
            opts |= REMOTE_CLIMATE_OPT_FRONT_DEFROST;
        }
        esp_err_t rc = is_start ? remote_climate_start_with_seats(temp_c, opts, seats, duration_sec)
                                : remote_climate_stop();
        return (rc == ESP_OK);
    }

    const bool is_ambient_color_cmd = is_ambient_entity_id(entity_id);
    if (is_ambient_color_cmd) {
        std::string cmd_lower = command_label;
        std::transform(cmd_lower.begin(), cmd_lower.end(), cmd_lower.begin(), ::tolower);

        // 1. Check if an animated effect is requested
        if (ambient_anim_start_by_name(cmd_lower)) {
            std::string new_state = ambient_anim_get_effect_name();
            {
                std::lock_guard<std::mutex> lock(g_catalog_mutex);
                for (auto& cat_ent : global_catalog) {
                    if (cat_ent.id == entity_id || cat_ent.id == "ambient_light_colors") {
                        cat_ent.current_state = new_state;
                    }
                }
            }
            mqtt_mgr_publish_entity_state(entity_id, new_state);
            broadcast_ws_state(entity_id, new_state);
            if (entity_id != "ambient_light_colors") {
                mqtt_mgr_publish_entity_state("ambient_light_colors", new_state);
                broadcast_ws_state("ambient_light_colors", new_state);
            }
            return true;
        }

        const bool is_off_req = (cmd_lower == "off" || cmd_lower == "mood light off" ||
                                 cmd_lower == "0" || cmd_lower == "false" || cmd_lower == "disable");
        const bool is_json_req = (!command_label.empty() && command_label[0] == '{');

        // 2. Explicit Off or raw RGB / palette-index JSON payloads (static catalog labels fall through below)
        if (is_off_req || is_json_req) {
            std::string new_state = command_label;
            uint8_t payload_4ad[4] = {0};
            bool has_4ad = false;

            auto resolve_catalog_color_label = [&](uint8_t b0, uint8_t b1, uint8_t b2, uint8_t b3) -> std::string {
                std::lock_guard<std::mutex> lock(g_catalog_mutex);
                for (const auto& cat_ent : global_catalog) {
                    if (cat_ent.id == "ambient_light_colors") {
                        for (const auto& opt : cat_ent.options) {
                            if (!opt.steps.empty()) {
                                const uint8_t* p = opt.steps[0].payload;
                                if (p[0] == b0 && p[1] == b1 && p[2] == b2 && (p[3] & 0xBF) == (b3 & 0xBF)) {
                                    return opt.label;
                                }
                            }
                        }
                        break;
                    }
                }
                return "";
            };

            if (is_off_req) {
                new_state = "Mood Light Off";
                has_4ad = true;
            } else {
                cJSON* root = cJSON_Parse(command_label.c_str());
                if (root) {
                    cJSON* idx_it = cJSON_GetObjectItem(root, "color_index");
                    if (!idx_it) idx_it = cJSON_GetObjectItem(root, "index");
                    if (idx_it && cJSON_IsNumber(idx_it) && idx_it->valueint >= 1 && idx_it->valueint <= 64) {
                        ambient_anim_get_palette_color((uint8_t)idx_it->valueint, payload_4ad);
                        std::string resolved = resolve_catalog_color_label(payload_4ad[0], payload_4ad[1], payload_4ad[2], payload_4ad[3]);
                        if (!resolved.empty()) new_state = resolved;
                        has_4ad = true;
                    } else {
                        cJSON* r_it = cJSON_GetObjectItem(root, "r");
                        if (!r_it) r_it = cJSON_GetObjectItem(root, "red");
                        cJSON* g_it = cJSON_GetObjectItem(root, "green");
                        if (!g_it) g_it = cJSON_GetObjectItem(root, "g");
                        cJSON* b_it = cJSON_GetObjectItem(root, "blue");
                        if (!b_it) b_it = cJSON_GetObjectItem(root, "b");

                        if (cJSON_IsNumber(r_it) && cJSON_IsNumber(g_it) && cJSON_IsNumber(b_it)) {
                            uint8_t r = (uint8_t)std::max(0, std::min(255, r_it->valueint));
                            uint8_t g = (uint8_t)std::max(0, std::min(255, g_it->valueint));
                            uint8_t b = (uint8_t)std::max(0, std::min(255, b_it->valueint));
                            uint8_t pal_idx = ambient_anim_find_closest_palette_index(r, g, b);
                            ambient_anim_get_palette_color(pal_idx, payload_4ad);
                            std::string resolved = resolve_catalog_color_label(payload_4ad[0], payload_4ad[1], payload_4ad[2], payload_4ad[3]);
                            if (!resolved.empty()) new_state = resolved;
                            has_4ad = true;
                        }
                    }
                    cJSON_Delete(root);
                }
            }

            if (!has_4ad) {
                return false;
            }

            ambient_anim_stop();
            const uint8_t mcan_bus = resolve_logical_bus_port(LogicalBus::M_CAN, parser_get_can_topology());
            PsramVector<ActionStep> amb_steps;
            ActionStep s1 = {};
            s1.type = ActionType::TRANSMIT_FRAME;
            s1.can_id = AMBIENT_CAN_ID_DASH;
            s1.bus = mcan_bus;
            s1.mask = 0xFF;
            s1.repeat = 3;
            s1.delay_ms = 40;
            if (!is_off_req) {
                s1.payload[0] = payload_4ad[0];
                s1.payload[1] = payload_4ad[1];
                s1.payload[2] = payload_4ad[2];
                s1.payload[3] = payload_4ad[3];
            }
            amb_steps.push_back(s1);

            ActionStep s2 = {};
            s2.type = ActionType::TRANSMIT_FRAME;
            s2.can_id = AMBIENT_CAN_ID_DASH;
            s2.bus = mcan_bus;
            s2.mask = 0xFF;
            s2.repeat = 3;
            s2.delay_ms = 40;
            s2.payload[0] = 0x00;
            s2.payload[1] = 0x02;
            s2.payload[2] = 0x08;
            s2.payload[3] = 0x20;
            amb_steps.push_back(s2);

            bool ok = queue_action_steps(AMBIENT_CAN_ID_DASH, 40, amb_steps, "ambient_light");
            if (ok) {
                {
                    std::lock_guard<std::mutex> lock(g_catalog_mutex);
                    for (auto& cat_ent : global_catalog) {
                        if (cat_ent.id == entity_id || cat_ent.id == "ambient_light_colors") {
                            cat_ent.current_state = new_state;
                        }
                    }
                }
                mqtt_mgr_publish_entity_state(entity_id, new_state);
                broadcast_ws_state(entity_id, new_state);
                if (entity_id != "ambient_light_colors") {
                    mqtt_mgr_publish_entity_state("ambient_light_colors", new_state);
                    broadcast_ws_state("ambient_light_colors", new_state);
                }
            }
            return ok;
        }
    }

    const std::string lookup_entity_id = is_ambient_color_cmd ? "ambient_light_colors" : entity_id;
    CanEntity entity;
    if (!find_entity_in_catalog(lookup_entity_id, entity)) {
        ESP_LOGW(TAG, "Entity '%s' not found in catalog or automations", entity_id.c_str());
        return false;
    }

    std::string cmd_lower = command_label;
    std::transform(cmd_lower.begin(), cmd_lower.end(), cmd_lower.begin(), ::tolower);

    bool is_on_cmd = (cmd_lower == "on" || cmd_lower == "1" || cmd_lower == "true" || cmd_lower == "enable");
    bool is_off_cmd = (cmd_lower == "off" || cmd_lower == "0" || cmd_lower == "false" || cmd_lower == "disable");
    bool is_lock_cmd = (cmd_lower == "lock" || cmd_lower == "locked" || cmd_lower == "secure");
    bool is_unlock_cmd = (cmd_lower == "unlock" || cmd_lower == "unlocked");
    bool is_open_cmd = (cmd_lower == "open" || cmd_lower == "opened" || cmd_lower == "roll down" || cmd_lower == "down");
    bool is_close_cmd = (cmd_lower == "close" || cmd_lower == "closed" || cmd_lower == "roll up" || cmd_lower == "up");
    bool is_vent_cmd = (cmd_lower == "vent" || cmd_lower == "tilt" || cmd_lower == "crack");
    bool is_toggle = (cmd_lower == "toggle");

    const EntityOption* matched_opt = nullptr;

    if (is_toggle) {
        std::string cur_lower = entity.current_state;
        std::transform(cur_lower.begin(), cur_lower.end(), cur_lower.begin(), ::tolower);
        if (entity.ha_domain == "lock" || entity.id.find("lock") != std::string::npos) {
            bool currently_locked = (cur_lower.find("lock") != std::string::npos && cur_lower.find("unlock") == std::string::npos);
            if (currently_locked) is_unlock_cmd = true;
            else is_lock_cmd = true;
        } else if (entity.ha_domain == "cover" || entity.id.find("window") != std::string::npos || entity.id.find("tailgate") != std::string::npos) {
            bool currently_closed = (cur_lower.find("close") != std::string::npos);
            if (currently_closed) is_open_cmd = true;
            else is_close_cmd = true;
        } else {
            bool currently_on = is_on_label_ci(cur_lower);
            if (currently_on) is_off_cmd = true;
            else is_on_cmd = true;
        }
    }

    if (is_lock_cmd) {
        for (const auto& opt : entity.options) {
            std::string opt_l = opt.label;
            std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
            if (opt_l.find("unlock") == std::string::npos && opt_l.find("lock") != std::string::npos) {
                matched_opt = &opt;
                break;
            }
        }
    } else if (is_unlock_cmd) {
        for (const auto& opt : entity.options) {
            std::string opt_l = opt.label;
            std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
            if (opt_l.find("unlock") != std::string::npos) {
                matched_opt = &opt;
                break;
            }
        }
    } else if (is_open_cmd) {
        for (const auto& opt : entity.options) {
            std::string opt_l = opt.label;
            std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
            if (opt_l.find("close") == std::string::npos && (opt_l.find("open") != std::string::npos || opt_l.find("down") != std::string::npos)) {
                matched_opt = &opt;
                break;
            }
        }
    } else if (is_close_cmd) {
        for (const auto& opt : entity.options) {
            std::string opt_l = opt.label;
            std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
            if (opt_l.find("close") != std::string::npos || opt_l.find("up") != std::string::npos) {
                matched_opt = &opt;
                break;
            }
        }
    } else if (is_vent_cmd) {
        for (const auto& opt : entity.options) {
            std::string opt_l = opt.label;
            std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
            if (opt_l.find("vent") != std::string::npos || opt_l.find("tilt") != std::string::npos) {
                matched_opt = &opt;
                break;
            }
        }
    } else if (is_on_cmd || is_off_cmd) {
        auto match_opt = [&](auto pred) -> const EntityOption* {
            for (const auto& opt : entity.options) {
                std::string opt_l = opt.label;
                std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
                if (pred(opt_l)) return &opt;
            }
            return nullptr;
        };
        if (is_on_cmd) {
            matched_opt = match_opt([](const std::string& l) { return is_on_label_ci(l); });
            if (!matched_opt) {
                matched_opt = match_opt([](const std::string& l) { return !is_off_label_ci(l); });
            }
            if (!matched_opt && !entity.options.empty()) {
                matched_opt = &entity.options[0];
            }
        } else {
            matched_opt = match_opt([](const std::string& l) { return is_off_label_ci(l); });
            if (!matched_opt) {
                matched_opt = match_opt([](const std::string& l) { return !is_on_label_ci(l); });
            }
            if (!matched_opt && entity.options.size() > 1) {
                matched_opt = &entity.options[1];
            }
        }
    } else {
        // Pass 1: Exact case-insensitive label match (or implicit single-option / HA 'press' activation)
        for (const auto& opt : entity.options) {
            std::string opt_l = opt.label;
            std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
            if (opt_l == cmd_lower || ((command_label.empty() || cmd_lower == "press") && entity.options.size() == 1)) {
                matched_opt = &opt;
                break;
            }
        }
        // Pass 2: Option label contains requested command, or command starts with option label (longest opt_l wins to avoid 'level 1' shadowing 'level 10')
        if (!matched_opt && !cmd_lower.empty()) {
            size_t best_len = 0;
            for (const auto& opt : entity.options) {
                std::string opt_l = opt.label;
                std::transform(opt_l.begin(), opt_l.end(), opt_l.begin(), ::tolower);
                if (opt_l.empty()) continue;
                bool opt_contains_cmd = (opt_l.find(cmd_lower) != std::string::npos);
                bool cmd_contains_opt = (cmd_lower.find(opt_l) != std::string::npos);
                if (opt_contains_cmd || cmd_contains_opt) {
                    if (!matched_opt || opt_l.length() > best_len) {
                        matched_opt = &opt;
                        best_len = opt_l.length();
                    }
                }
            }
        }
    }

    if (!matched_opt && (command_label.empty() || cmd_lower == "press") && !entity.options.empty()) {
        matched_opt = &entity.options[0];
    }

    if (!matched_opt && entity.options.empty() &&
        entity.action_can_id != 0 &&
        entity.action_byte >= 0 && entity.action_byte < 8 &&
        entity.range_max > entity.range_min &&
        entity.range_raw_max > entity.range_raw_min) {
        // Parse numeric value for param_range catalog entities (e.g. climate_driver_temp "72°F" / "22°C")
        const char* p = command_label.c_str();
        while (*p && !((*p >= '0' && *p <= '9') || *p == '-' || *p == '.')) ++p;
        if (*p) {
            char* endptr = nullptr;
            float phys = strtof(p, &endptr);
            if (endptr != p && std::isfinite(phys)) {
                const bool has_c_unit = (cmd_lower.find("°c") != std::string::npos ||
                                         cmd_lower.find(" c") != std::string::npos ||
                                         (!cmd_lower.empty() && cmd_lower.back() == 'c'));
                if (has_c_unit && entity.range_min >= 50) {
                    phys = (phys * 9.0f / 5.0f) + 32.0f;
                }
                if (phys < static_cast<float>(entity.range_min)) phys = static_cast<float>(entity.range_min);
                if (phys > static_cast<float>(entity.range_max)) phys = static_cast<float>(entity.range_max);
                const float ratio = (phys - static_cast<float>(entity.range_min)) /
                                    static_cast<float>(entity.range_max - entity.range_min);
                const int raw_i = static_cast<int>(lroundf(
                    static_cast<float>(entity.range_raw_min) +
                    ratio * static_cast<float>(entity.range_raw_max - entity.range_raw_min)));
                const uint8_t raw_byte = static_cast<uint8_t>(
                    std::max<int>(entity.range_raw_min, std::min<int>(entity.range_raw_max, raw_i)));

                PsramVector<ActionStep> range_steps;
                ActionStep s1 = {};
                s1.type = ActionType::TRANSMIT_FRAME;
                s1.can_id = entity.action_can_id;
                s1.bus = entity.action_bus;
                s1.mask = static_cast<uint8_t>(1U << entity.action_byte);
                s1.payload[entity.action_byte] = raw_byte;
                s1.repeat = 3;
                s1.delay_ms = entity.delay_ms ? entity.delay_ms : 20;
                range_steps.push_back(s1);

                // 0x4A0 HU_DATC_E_01 requires an explicit 0xFF release burst on the active byte
                if (entity.action_can_id == 0x4A0U) {
                    ActionStep s2 = s1;
                    s2.payload[entity.action_byte] = 0xFFU;
                    range_steps.push_back(s2);
                }

                bool ok = queue_action_steps(entity.action_can_id, s1.delay_ms, range_steps, entity.id);
                if (ok) {
                    ESP_LOGI(TAG, "Dispatched param_range '%s' = '%s' (0x%03lX D%d=0x%02X)",
                             entity.id.c_str(), command_label.c_str(),
                             (unsigned long)entity.action_can_id, entity.action_byte + 1, raw_byte);
                }
                return ok;
            }
        }
    }

    if (!matched_opt) {
        ESP_LOGW(TAG, "Option '%s' not found for entity '%s'", command_label.c_str(), entity_id.c_str());
        return false;
    }

    if (is_ambient_color_cmd) {
        ambient_anim_stop();
    }

    // Bit-preserving MITM hooks for decoded M-CAN Cluster Display frames (0x63F Blue Light & 0x643 Weather)
    if (entity.id == "cluster_blue_light_filter" || entity.id == "cluster_blue_light_level") {
        if (cmd_lower.find("auto") != std::string::npos) {
            hud_nav_set_blue_light(false, -1, -1);
        } else if (entity.id == "cluster_blue_light_filter") {
            const int8_t st = (cmd_lower == "on" || cmd_lower == "1" || cmd_lower == "true" ||
                               (matched_opt && (matched_opt->match_payload[3] & 0x0C) == 0x04)) ? 1 : 0;
            hud_nav_set_blue_light(true, st, -1);
        } else {
            int lvl = -1;
            for (const char* p = cmd_lower.c_str(); *p; ++p) {
                if (*p >= '0' && *p <= '9') {
                    lvl = atoi(p);
                    break;
                }
            }
            if (lvl < 0 && matched_opt) {
                lvl = (matched_opt->match_payload[1] >> 4) & 0x0F;
            }
            if (lvl < 0) lvl = 0;
            if (lvl > 15) lvl = 15;
            hud_nav_set_blue_light(true, -1, static_cast<int8_t>(lvl));
        }
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            for (auto& cat_ent : global_catalog) {
                if (cat_ent.id == entity.id) {
                    cat_ent.current_state = matched_opt->label;
                    break;
                }
            }
        }
        return true;
    }

    if (entity.id == "cluster_weather_theme") {
        if (cmd_lower.find("auto") != std::string::npos) {
            hud_nav_set_weather_theme(false, 0, 0, 0, -1, -1);
        } else {
            const uint8_t wt = static_cast<uint8_t>((matched_opt->match_payload[1] & 0x3C) >> 2);
            const uint16_t precip = (wt == 3U || wt == 4U || wt == 6U) ? 50U : 0U;
            hud_nav_set_weather_theme(true, wt, wt, precip, -1, -1);
        }
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            for (auto& cat_ent : global_catalog) {
                if (cat_ent.id == entity.id) {
                    cat_ent.current_state = matched_opt->label;
                    break;
                }
            }
        }
        return true;
    }

    uint32_t cid = entity.action_can_id ? entity.action_can_id : entity.state_can_id;
    mitm_arm_entity(entity.id);
    bool ok = queue_action_steps(cid, entity.delay_ms, catalog_steps_to_action_steps(matched_opt->steps), entity.id);
    if (ok) {
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            for (auto& cat_ent : global_catalog) {
                if (cat_ent.id == entity.id) {
                    cat_ent.current_state = matched_opt->label;
                    break;
                }
            }
        }
        std::string payload = matched_opt->label;
        if (entity.ha_domain == "switch") {
            std::string l_lower = matched_opt->label;
            std::transform(l_lower.begin(), l_lower.end(), l_lower.begin(), ::tolower);
            if (is_off_label_ci(l_lower)) {
                payload = "OFF";
            } else {
                payload = "ON";
            }
        }
        mqtt_mgr_publish_entity_state(entity.id, payload);
        broadcast_ws_state(entity.id, matched_opt->label);
    }
    return ok;
}

static constexpr uint32_t ASYNC_DURATION_THRESHOLD_MS = 500;

static uint32_t estimate_steps_duration_ms(const PsramVector<ActionStep>& steps,
                                           uint32_t default_delay_ms,
                                           bool* force_async,
                                           int depth = 0) {
    if (depth > MAX_BURST_RECURSION_DEPTH) {
        if (force_async) *force_async = true;
        return ASYNC_DURATION_THRESHOLD_MS;
    }
    uint64_t total_ms = 0;
    for (const auto& step : steps) {
        if (step.type == ActionType::REPEAT_UNTIL || step.type == ActionType::WAIT_FOR) {
            if (force_async) *force_async = true;
            return ASYNC_DURATION_THRESHOLD_MS;
        }
        if (step.type == ActionType::DELAY) {
            total_ms += step.delay_ms;
        } else if (step.type == ActionType::TRANSMIT_FRAME) {
            uint32_t frame_delay_ms = (step.delay_ms > 0) ? step.delay_ms : default_delay_ms;
            total_ms += static_cast<uint64_t>(step.repeat) * static_cast<uint64_t>(frame_delay_ms);
        } else if (step.type == ActionType::IF_THEN) {
            bool branch_async = false;
            uint32_t then_ms = estimate_steps_duration_ms(step.then_steps, default_delay_ms, &branch_async, depth + 1);
            if (branch_async) {
                if (force_async) *force_async = true;
                return ASYNC_DURATION_THRESHOLD_MS;
            }
            uint32_t else_ms = estimate_steps_duration_ms(step.else_steps, default_delay_ms, &branch_async, depth + 1);
            if (branch_async) {
                if (force_async) *force_async = true;
                return ASYNC_DURATION_THRESHOLD_MS;
            }
            total_ms += (then_ms > else_ms) ? then_ms : else_ms;
        } else if (step.type == ActionType::CHOOSE) {
            uint32_t max_branch_ms = 0;
            bool branch_async = false;
            for (const auto& choice : step.choices) {
                uint32_t br_ms = estimate_steps_duration_ms(choice.sequence, default_delay_ms, &branch_async, depth + 1);
                if (branch_async) {
                    if (force_async) *force_async = true;
                    return ASYNC_DURATION_THRESHOLD_MS;
                }
                if (br_ms > max_branch_ms) max_branch_ms = br_ms;
            }
            uint32_t def_ms = estimate_steps_duration_ms(step.default_steps, default_delay_ms, &branch_async, depth + 1);
            if (branch_async) {
                if (force_async) *force_async = true;
                return ASYNC_DURATION_THRESHOLD_MS;
            }
            if (def_ms > max_branch_ms) max_branch_ms = def_ms;
            total_ms += max_branch_ms;
        }
        if (total_ms >= ASYNC_DURATION_THRESHOLD_MS) {
            return ASYNC_DURATION_THRESHOLD_MS;
        }
    }
    return static_cast<uint32_t>(total_ms);
}

static bool steps_contain_async(const PsramVector<ActionStep>& steps, uint32_t default_delay_ms = 20) {
    bool force_async = false;
    uint32_t est_ms = estimate_steps_duration_ms(steps, default_delay_ms, &force_async, 0);
    return force_async || (est_ms >= ASYNC_DURATION_THRESHOLD_MS);
}

static std::atomic<int> s_active_async_tasks{0};
static const int MAX_CONCURRENT_ASYNC_TASKS = 2;

static void execute_can_burst_async_task(void* arg) {
    CanBurstCmd* cmd = (CanBurstCmd*)arg;
    if (cmd) {
        struct AsyncCleanup {
            CanBurstCmd* c;
            AsyncCleanup(CanBurstCmd* cmd_ptr) : c(cmd_ptr) {}
            ~AsyncCleanup() {
                if (c) {
                    if (c->trace_session) {
                        automation_traces_commit(c->trace_session, TraceOutcome::COMPLETED, trace_now_uptime_ms());
                    }
                    if (c->rule_is_running) {
                        c->rule_is_running->store(false, std::memory_order_release);
                    }
                    delete c;
                }
                s_active_async_tasks.fetch_sub(1);
            }
        } cleanup(cmd);

        EvalContext ctx;
        ctx.firing_trigger_id = cmd->trigger_id.c_str();
        ctx.trace_session = cmd->trace_session;
        if (!cmd->inline_steps.empty()) {
            execute_can_burst_ctx(cmd->can_id, cmd->inline_steps, cmd->delay_ms, ctx, 0);
        }
    }
    vTaskDelete(NULL);
}

static CanBurstCmd* prepare_action_burst(uint32_t can_id, uint32_t delay_ms,
                                         const PsramVector<ActionStep>& steps,
                                         const std::string& trigger_id,
                                         std::shared_ptr<std::atomic<bool>> rule_is_running,
                                         std::shared_ptr<TraceSession> trace_session) {
    if (!tx_command_queue) {
        if (rule_is_running) rule_is_running->store(false, std::memory_order_release);
        return nullptr;
    }
    CanBurstCmd* cmd = new (std::nothrow) CanBurstCmd();
    if (!cmd) {
        return nullptr;
    }
    if (rule_is_running && rule_is_running->exchange(true, std::memory_order_acq_rel)) {
        delete cmd;
        return nullptr;
    }
    cmd->can_id = can_id;
    cmd->delay_ms = delay_ms;
    cmd->trigger_id = trigger_id;
    cmd->inline_steps = steps;
    cmd->async = steps_contain_async(steps, delay_ms);
    cmd->rule_is_running = rule_is_running;
    cmd->trace_session = std::move(trace_session);
    return cmd;
}

static bool submit_action_burst(CanBurstCmd* cmd, TickType_t wait_ticks) {
    if (!cmd) return false;
    if (!tx_command_queue || xQueueSend(tx_command_queue, &cmd, wait_ticks) != pdTRUE) {
        if (cmd->trace_session) {
            automation_traces_commit(cmd->trace_session, TraceOutcome::FAILED, trace_now_uptime_ms(),
                                     "TX command queue full");
        }
        if (cmd->rule_is_running) cmd->rule_is_running->store(false, std::memory_order_release);
        delete cmd;
        return false;
    }
    return true;
}

bool queue_action_steps(uint32_t can_id, uint32_t delay_ms, const PsramVector<ActionStep>& steps, const std::string& trigger_id, std::shared_ptr<std::atomic<bool>> rule_is_running, std::shared_ptr<TraceSession> trace_session) {
    CanBurstCmd* cmd = prepare_action_burst(can_id, delay_ms, steps, trigger_id, rule_is_running, trace_session);
    if (!cmd) {
        if (trace_session) {
            automation_traces_commit(trace_session, TraceOutcome::FAILED, trace_now_uptime_ms(),
                                     "Could not prepare action burst");
        }
        return false;
    }
    return submit_action_burst(cmd, pdMS_TO_TICKS(10));
}

static void emit_live_entity_state_split(const char* entity_id, const char* mqtt_state, const char* ws_state) {
    if (!entity_id || !mqtt_state || !ws_state) return;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        for (auto& entity : global_catalog) {
            if (entity.id == entity_id) {
                entity.current_state = ws_state;
                break;
            }
        }
    }
    mqtt_mgr_publish_entity_state(entity_id, mqtt_state);
    broadcast_ws_state(entity_id, ws_state);
}

static void emit_live_entity_state(const char* entity_id, const char* state) {
    emit_live_entity_state_split(entity_id, state, state);
}

struct PendingLiveEntityState {
    std::string state;
    uint32_t last_emit_ms = 0;
    uint32_t min_interval_ms = 100;
    bool has_emitted = false;
    bool dirty = false;
};
static PsramUnorderedMap<std::string, PendingLiveEntityState> s_pending_live_entities;

static void emit_live_entity_state_throttled(const char* entity_id, const char* state, uint32_t now_ms, uint32_t min_interval_ms = 100) {
    if (!entity_id || !state) return;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        for (auto& entity : global_catalog) {
            if (entity.id == entity_id) {
                entity.current_state = state;
                break;
            }
        }
    }
    auto& entry = s_pending_live_entities[entity_id];
    entry.min_interval_ms = min_interval_ms;
    if (!entry.has_emitted || (now_ms - entry.last_emit_ms >= min_interval_ms)) {
        entry.state = state;
        entry.last_emit_ms = now_ms;
        entry.has_emitted = true;
        entry.dirty = false;
        mqtt_mgr_publish_entity_state(entity_id, state);
        broadcast_ws_state(entity_id, state);
    } else {
        entry.state = state;
        entry.dirty = true;
    }
}

static void flush_pending_live_entity_states(uint32_t now_ms) {
    for (auto& kv : s_pending_live_entities) {
        auto& entry = kv.second;
        if (entry.dirty && (now_ms - entry.last_emit_ms >= entry.min_interval_ms)) {
            entry.last_emit_ms = now_ms;
            entry.has_emitted = true;
            entry.dirty = false;
            mqtt_mgr_publish_entity_state(kv.first, entry.state);
            broadcast_ws_state(kv.first, entry.state);
        }
    }
}

// Process E-GMP Head-Unit Clock & Calendar frame (0x4F0 HU_CLOCK_PE_02, ~1 Hz on M-CAN):
// 1) Emits grouped vehicle_time ("11:33 AM" / "15:36") and vehicle_date ("2026-12-18") entities only when valid
//    and changed, ignoring 0xFF / standby invalid sentinels so parked/shutdown frames never clobber valid state.
// 2) Continuously aligns ESP32 system clock whenever HU_Status == 2 (GPS Available) and time setting is valid,
//    keeping offline time_condition & time_schedule automations aligned to Head-Unit local time without Wi-Fi/NTP.
static void process_vehicle_clock_4f0(const uint8_t* data, uint8_t dlc, uint32_t now_ms, bool allow_clock_sync) {
    VehicleClockFrame clk = {};
    if (!decode_vehicle_clock_4f0(data, dlc, &clk)) return;

    static char s_last_time_str[16] = "";
    static char s_last_date_str[16] = "";

    if (clk.hour <= 23U && clk.minute <= 59U) {
        char time_buf[16];
        if (clk.time_format == 1U) {
            const unsigned h12 = (clk.hour % 12U == 0U) ? 12U : static_cast<unsigned>(clk.hour % 12U);
            const char* am_pm = (clk.am_pm == 1U) ? "AM" : ((clk.am_pm == 2U) ? "PM" : (clk.hour >= 12U ? "PM" : "AM"));
            snprintf(time_buf, sizeof(time_buf), "%u:%02u %s", h12, static_cast<unsigned>(clk.minute), am_pm);
        } else {
            snprintf(time_buf, sizeof(time_buf), "%02u:%02u", static_cast<unsigned>(clk.hour), static_cast<unsigned>(clk.minute));
        }
        if (strcmp(time_buf, s_last_time_str) != 0) {
            strncpy(s_last_time_str, time_buf, sizeof(s_last_time_str) - 1);
            s_last_time_str[sizeof(s_last_time_str) - 1] = '\0';
            emit_live_entity_state_throttled("vehicle_time", time_buf, now_ms, 250);
        }
    }
    if (clk.date_valid && clk.year >= 1900U && clk.year <= 2199U) {
        char date_buf[16];
        snprintf(date_buf, sizeof(date_buf), "%04u-%02u-%02u",
                 static_cast<unsigned>(clk.year),
                 static_cast<unsigned>(clk.month),
                 static_cast<unsigned>(clk.day));
        if (strcmp(date_buf, s_last_date_str) != 0) {
            strncpy(s_last_date_str, date_buf, sizeof(s_last_date_str) - 1);
            s_last_date_str[sizeof(s_last_date_str) - 1] = '\0';
            emit_live_entity_state_throttled("vehicle_date", date_buf, now_ms, 250);
        }
    }

    if (!allow_clock_sync) return;

    // Require GPS Available (HU_Status == 2), valid time setting (1=Manual or 2=GPS Auto-Time),
    // and valid calendar date/time >= 2024 before updating the ESP32 system clock.
    if (!clk.gps_available ||
        (clk.time_setting != 2U && clk.time_setting != 1U) ||
        !clk.date_valid || !clk.time_valid ||
        clk.year < 2024U || clk.year > 2099U) {
        return;
    }

    struct tm local_tm = {};
    local_tm.tm_year  = static_cast<int>(clk.year) - 1900;
    local_tm.tm_mon   = static_cast<int>(clk.month) - 1;
    local_tm.tm_mday  = static_cast<int>(clk.day);
    local_tm.tm_hour  = static_cast<int>(clk.hour);
    local_tm.tm_min   = static_cast<int>(clk.minute);
    local_tm.tm_sec   = static_cast<int>(clk.second);
    local_tm.tm_isdst = -1; // Resolve active DST from configured POSIX TZ

    time_t target_epoch = mktime(&local_tm);
    if (target_epoch < 1704067200) return; // Sanity guard (>= 2024-01-01)

    time_t now = time(nullptr);
    const bool clock_unsynced = (now < 1704067200);
    const int64_t diff_signed = static_cast<int64_t>(target_epoch) - static_cast<int64_t>(now);
    const int64_t drift_sec = clock_unsynced ? 999999LL : (diff_signed < 0 ? -diff_signed : diff_signed);

    static uint32_t s_last_can_clock_step_ms = 0;
    static uint32_t s_last_can_clock_anchor_ms = 0;

    // Apply immediately when unsynced; when already synced, step only on >= 2s drift
    // (1s resolution jitter guard) and rate-limit steps to at most once every 5s.
    if (clock_unsynced ||
        (drift_sec >= 2LL && (s_last_can_clock_step_ms == 0 || (now_ms - s_last_can_clock_step_ms) >= 5000U))) {
        struct timeval tv = {};
        tv.tv_sec = target_epoch;
        tv.tv_usec = 0;
        settimeofday(&tv, nullptr);
        rtc_clock_anchor_update(static_cast<uint64_t>(target_epoch));
        can_engine_set_time_sync_source(TimeSyncSource::CAN_GPS);
        s_last_can_clock_step_ms = now_ms;
        s_last_can_clock_anchor_ms = now_ms;

        char strftime_buf[64];
        timezone_mgr_format_local(target_epoch, strftime_buf, sizeof(strftime_buf));
        ESP_LOGI(TAG, "Device clock synchronized via Vehicle GPS CAN (0x4F0): %s (%s, drift=%llds, mode=%u)",
                 strftime_buf, timezone_mgr_get_id(), (long long)drift_sec, (unsigned)clk.time_setting);
        broadcast_ws_state("system_time", strftime_buf);
    } else if (s_last_can_clock_anchor_ms == 0 || (now_ms - s_last_can_clock_anchor_ms) >= 60000U) {
        s_last_can_clock_anchor_ms = now_ms;
        rtc_clock_anchor_update(static_cast<uint64_t>(target_epoch));
        const TimeSyncSource cur_src = can_engine_get_time_sync_source();
        if (cur_src == TimeSyncSource::NONE || cur_src == TimeSyncSource::RTC) {
            can_engine_set_time_sync_source(TimeSyncSource::CAN_GPS);
        }
    }
}

static void decode_remote_can_frame_entities(uint32_t identifier,
                                             const uint8_t* data,
                                             uint8_t data_length_code,
                                             LogicalBus remote_bus) {
    if (!data || data_length_code == 0 || remote_bus == LogicalBus::NONE) return;
    const uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    struct PendingEntityUpdate {
        std::string id;
        std::string mqtt_payload;
        std::string ws_label;
    };
    std::vector<PendingEntityUpdate> pending_updates;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        auto cat_it = catalog_by_can_id.find(make_bus_can_key(CAN_PORT_UNASSIGNED, identifier));
        if (cat_it != catalog_by_can_id.end()) {
            for (auto* entity_ptr : cat_it->second) {
                if (!entity_ptr) continue;
                auto& entity = *entity_ptr;
                if (!entity_matches_logical_rx_bus(entity, remote_bus)) continue;
                if (is_ambient_entity_id(entity.id) && ambient_anim_is_active()) continue;

                for (const auto& opt : entity.options) {
                    if (is_match(data, opt, data_length_code)) {
                        if (entity.current_state != opt.label) {
                            entity.current_state = opt.label;
                            std::string payload = opt.label;
                            if (entity.ha_domain == "switch") {
                                std::string l_lower = opt.label;
                                std::transform(l_lower.begin(), l_lower.end(), l_lower.begin(), ::tolower);
                                if (l_lower.find("off") != std::string::npos ||
                                    l_lower.find("disable") != std::string::npos ||
                                    l_lower.find("inactive") != std::string::npos) {
                                    payload = "OFF";
                                } else {
                                    payload = "ON";
                                }
                            }
                            pending_updates.push_back({entity.id, std::move(payload), opt.label});
                        }
                        break;
                    }
                }
            }
        }
    }
    for (const auto& u : pending_updates) {
        ESP_LOGD(TAG, "Remote RX state change (%s): %s -> %s",
                 logical_bus_to_str(remote_bus), u.id.c_str(), u.ws_label.c_str());
        mqtt_mgr_publish_entity_state(u.id, u.mqtt_payload);
        broadcast_ws_state(u.id, u.ws_label);
    }

    if (remote_bus == LogicalBus::M_CAN && identifier == 0x4F0 && data_length_code >= 7) {
        process_vehicle_clock_4f0(data, data_length_code, now_ms, true);
    }
}

static inline bool is_svm_standby_sentinel_frame(uint32_t identifier, const uint8_t* data, uint8_t dlc) {
    if (!data || dlc < 8) return false;
    // SVM_02_600ms (0x477) standby/init sentinel broadcast every ~1.6s while ignition is off:
    // E0 FF F0 0F 0F FF FF FF (all fields invalid; 18ms later returns to real 41 ... state).
    if (identifier == 0x477) {
        return data[0] == 0xE0 && data[1] == 0xFF && data[2] == 0xF0 && data[3] == 0x0F &&
               data[4] == 0x0F && data[5] == 0xFF && data[6] == 0xFF && data[7] == 0xFF;
    }
    // SVM_01 (0x476) paired 8ms sleep/init reset pulse (01 00 00 00 00 00 00 03) right before 0x477 sentinel.
    if (identifier == 0x476) {
        return data[0] == 0x01 && data[1] == 0x00 && data[2] == 0x00 && data[3] == 0x00 &&
               data[4] == 0x00 && data[5] == 0x00 && data[6] == 0x00;
    }
    return false;
}

void decode_can_frame_entities(uint32_t identifier, const uint8_t* data, uint8_t data_length_code, uint8_t frame_bus, bool allow_clock_sync) {
    if (!data || data_length_code == 0) return;
    if (is_svm_standby_sentinel_frame(identifier, data, data_length_code)) return;
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    // 3. Match against catalog entities for state updates (O(1) indexed lookup)
    // Never call MQTT enqueue or WebSocket broadcast while holding g_catalog_mutex (avoids AB-BA lock inversion).
    struct PendingEntityUpdate {
        std::string id;
        std::string mqtt_payload;
        std::string ws_label;
    };
    std::vector<PendingEntityUpdate> pending_updates;
    {
        std::lock_guard<std::mutex> lock(g_catalog_mutex);
        auto match_bucket = [&](uint32_t bucket_key) {
            auto cat_it = catalog_by_can_id.find(bucket_key);
            if (cat_it == catalog_by_can_id.end()) return;
            for (auto* entity_ptr : cat_it->second) {
                if (!entity_ptr) continue;
                auto& entity = *entity_ptr;
                if (is_ambient_entity_id(entity.id) && ambient_anim_is_active()) {
                    continue;
                }
                if (entity.id == "navigation_precond_status") {
                    continue;
                }

                for (const auto& opt : entity.options) {
                    if (is_match(data, opt, data_length_code)) {
                        if (entity.current_state != opt.label) {
                            entity.current_state = opt.label;
                            std::string payload = opt.label;
                            if (entity.ha_domain == "switch") {
                                std::string l_lower = opt.label;
                                std::transform(l_lower.begin(), l_lower.end(), l_lower.begin(), ::tolower);
                                if (l_lower.find("off") != std::string::npos || l_lower.find("disable") != std::string::npos || l_lower.find("inactive") != std::string::npos) {
                                    payload = "OFF";
                                } else {
                                    payload = "ON";
                                }
                            }
                            pending_updates.push_back({entity.id, std::move(payload), opt.label});
                        }
                        break;
                    }
                }
            }
        };
        match_bucket(make_bus_can_key(frame_bus, identifier));
        if (can_is_mitm_bridge_active() &&
            frame_bus == static_cast<uint8_t>(can_get_mitm_module_bus())) {
            // Inline MITM mode: Head Unit TX frames (0x4F0, 0x4EB, 0x4D8, etc.) arrive on the
            // module bus while M-CAN catalog entries are indexed under the vehicle bus port.
            match_bucket(make_bus_can_key(static_cast<uint8_t>(can_get_mitm_vehicle_bus()), identifier));
        } else if (!is_multi_bus_active() && frame_bus == CAN_BUS_0 &&
            parser_get_can_topology().can1 == LogicalBus::NONE) {
            match_bucket(make_bus_can_key(CAN_BUS_1, identifier));
        }
    }
    for (const auto& u : pending_updates) {
        ESP_LOGD(TAG, "State change: %s -> %s", u.id.c_str(), u.ws_label.c_str());
        mqtt_mgr_publish_entity_state(u.id, u.mqtt_payload);
        broadcast_ws_state(u.id, u.ws_label);
    }

    // 4. Real-time Live Cockpit Telemetry Decoders (continuous numeric formulas & non-catalog bitfields)
    const uint8_t mcan_port = resolve_logical_bus_port(LogicalBus::M_CAN, parser_get_can_topology());
    const bool is_mcan_hu_port = can_is_mitm_bridge_active() &&
                                 (frame_bus == static_cast<uint8_t>(can_get_mitm_module_bus()));

    // Vehicle Head-Unit Clock & Calendar (0x4F0 HU_CLOCK_PE_02, ~1 Hz from Head Unit on M-CAN)
    if (identifier == 0x4F0 && data_length_code >= 7 &&
        ((mcan_port < CAN_BUS_COUNT && frame_bus == mcan_port) || is_mcan_hu_port)) {
        process_vehicle_clock_4f0(data, data_length_code, now_ms, allow_clock_sync);
    }

    // Navigation Charger Preconditioning Route Status (0x4ED, 200 ms cyclic from Head Unit):
    // D6[7:0] + D7[2:0] = 11-bit routeDis (0x7FF = no route)
    // D7[7:3] + D8[4:0] = 10-bit remainMin (0x3FF = no route)
    // Idle / no-route payload: 00 00 00 00 00 FF FF 1F
    if (identifier == 0x4ED && data_length_code >= 8 &&
        ((mcan_port < CAN_BUS_COUNT && frame_bus == mcan_port) || is_mcan_hu_port)) {
        uint16_t route_dis = static_cast<uint16_t>(data[5]) |
                             (static_cast<uint16_t>(data[6] & 0x07U) << 8U);
        uint16_t remain_min = static_cast<uint16_t>((data[6] >> 3U) & 0x1FU) |
                              (static_cast<uint16_t>(data[7] & 0x1FU) << 5U);
        bool route_active = (route_dis != 0x7FFU || remain_min != 0x3FFU);
        static int s_last_4ed_route_active = -1;
        int state_val = route_active ? 1 : 0;
        if (state_val != s_last_4ed_route_active) {
            s_last_4ed_route_active = state_val;
            emit_live_entity_state_throttled(
                "navigation_precond_status",
                route_active ? "Charger Route Active" : "No Charger Route",
                now_ms, 100);
        }
    }

    if (mcan_port >= CAN_BUS_COUNT || frame_bus != mcan_port) return;

    // Road Speed (0x1AC Byte 0 = kph, or 0x0A2 Wheel Speed 16-bit LE * 0.03125, or 0x1A0 ESC Speed)
    if (identifier == 0x1AC && data_length_code >= 1) {
        uint8_t kph = data[0];
        static uint8_t s_last_kph = 255;
        if (kph != s_last_kph) {
            s_last_kph = kph;
            char spd_buf[16];
            snprintf(spd_buf, sizeof(spd_buf), "%u km/h", kph);
            emit_live_entity_state_throttled("cluster_vehicle_speed", spd_buf, now_ms, 100);
        }
    } else if (identifier == 0x0A2 && data_length_code >= 2) {
        uint16_t rawW1 = data[0] | (data[1] << 8);
        uint8_t kph = (uint8_t)(rawW1 * 0.03125f);
        static uint8_t s_last_wheel_kph = 255;
        if (kph != s_last_wheel_kph) {
            s_last_wheel_kph = kph;
            char spd_buf[16];
            snprintf(spd_buf, sizeof(spd_buf), "%u km/h", kph);
            emit_live_entity_state_throttled("cluster_vehicle_speed", spd_buf, now_ms, 100);
        }
    } else if (identifier == 0x1A0 && data_length_code >= 2) {
        uint16_t raw_esc = data[0] | (data[1] << 8);
        uint8_t kph = (uint8_t)(raw_esc * 0.03125f);
        static uint8_t s_last_esc_kph = 255;
        if (kph != s_last_esc_kph) {
            s_last_esc_kph = kph;
            char spd_buf[16];
            snprintf(spd_buf, sizeof(spd_buf), "%u km/h", kph);
            emit_live_entity_state_throttled("cluster_vehicle_speed", spd_buf, now_ms, 100);
        }
    }

    // Outdoor Temperature (Primary: 0x31C D1 = raw*0.5 - 41 C; Fallbacks: 0x227 CLU_OutTempF, 0x226 D4 CLU_OutTempC)
    if (identifier == 0x31C || identifier == 0x227 || identifier == 0x226) {
        static int s_last_temp_tenths = 9999;
        static uint32_t s_last_31c_temp_ms = 0;
        float temp_c = 0.0f;
        bool valid = false;

        if (identifier == 0x31C && data_length_code >= 1) {
            uint8_t raw = data[0];
            if (raw >= 2 && raw <= 202) {
                temp_c = (raw * 0.5f) - 41.0f;
                s_last_31c_temp_ms = now_ms;
                valid = true;
            }
        } else if (s_last_31c_temp_ms == 0 || (now_ms - s_last_31c_temp_ms > 5000)) {
            if (identifier == 0x227 && data_length_code >= 8) {
                uint8_t raw_f = ((data[7] & 0x07) << 5) | ((data[6] >> 3) & 0x1F);
                if (raw_f > 0 && raw_f <= 180) {
                    temp_c = ((float)((int)raw_f - 40) - 32.0f) * (5.0f / 9.0f);
                    valid = true;
                }
            } else if (identifier == 0x226 && data_length_code >= 4) {
                uint8_t raw_c = data[3];
                if (raw_c > 0 && raw_c <= 100) {
                    temp_c = (float)((int)raw_c - 40);
                    valid = true;
                }
            }
        }

        if (valid) {
            int tenths = (int)std::lroundf(temp_c * 10.0f);
            if (tenths != s_last_temp_tenths) {
                s_last_temp_tenths = tenths;
                char temp_str[16];
                snprintf(temp_str, sizeof(temp_str), "%.1f °C", tenths / 10.0f);
                emit_live_entity_state_throttled("outdoor_temperature", temp_str, now_ms, 100);
            }
        }
    }

    // Track live E-GMP charging status (0x326) & charge power source (0x30B) + passive BMS telemetry
    static bool s_chg_326_seen = false;
    static bool s_chg_326_active = false;
    static uint32_t s_chg_326_ms = 0;
    static bool s_chg_30b_seen = false;
    static uint8_t s_chg_30b_type = 0; // 0 = none, 1 = AC, 2 = DC
    static uint32_t s_chg_30b_ms = 0;
    static uint32_t s_last_237_hv_v_ms = 0;
    static float s_last_237_hv_v = 0.0f;
    static int s_last_obc_kw_tenths = 0;
    static uint32_t s_last_1cf_aux_v_ms = 0;

    if (identifier == 0x326 && data_length_code >= 5) {
        s_chg_326_seen = true;
        s_chg_326_active = ((data[4] & 0x03) == 0x01);
        s_chg_326_ms = now_ms;
    }
    if (identifier == 0x30B && data_length_code >= 7) {
        s_chg_30b_seen = true;
        uint8_t d7 = data[6];
        if ((d7 & 0x0C) == 0x04) {
            s_chg_30b_type = 2; // DC Fast Charging
        } else if ((d7 & 0x30) == 0x10) {
            s_chg_30b_type = 1; // AC Charging (Level 2 / Level 1)
        } else {
            s_chg_30b_type = 0;
        }
        s_chg_30b_ms = now_ms;
    }

    // HV Traction Battery SOC (0x2FC Byte 7 [D8] = raw * 0.5 %, preserving 0.5% precision)
    // and Passive E-GMP 12V Aux Voltage fallback (0x2FC Byte 6 [D7] = raw * 0.1 V)
    if (identifier == 0x2FC && data_length_code >= 8) {
        uint8_t raw = data[7];
        static int s_last_soc_raw = -1;
        if (raw <= 200 && (int)raw != s_last_soc_raw) {
            s_last_soc_raw = (int)raw;
            char soc_str[16];
            if ((raw & 1) == 0) {
                snprintf(soc_str, sizeof(soc_str), "%d%%", (int)(raw / 2));
            } else {
                snprintf(soc_str, sizeof(soc_str), "%.1f%%", raw * 0.5f);
            }
            emit_live_entity_state_throttled("cond_hv_battery_soc", soc_str, now_ms, 100);
            if (!uds_engine_is_bms_fresh(15000)) {
                char bms_soc_buf[16];
                if ((raw & 1) == 0) {
                    snprintf(bms_soc_buf, sizeof(bms_soc_buf), "%d", (int)(raw / 2));
                } else {
                    snprintf(bms_soc_buf, sizeof(bms_soc_buf), "%.1f", raw * 0.5f);
                }
                emit_live_entity_state_throttled("bms_display_soc", bms_soc_buf, now_ms, 500);
            }
        }
        // Passive 12V Aux voltage fallback from 0x2FC D7 when 0x1CF is absent
        if (s_last_1cf_aux_v_ms == 0 || (now_ms - s_last_1cf_aux_v_ms) > 5000) {
            float v = (float)(data[6] * 0.1f);
            if (v >= 8.0f && v <= 16.5f) {
                static int s_last_2fc_aux_tenths = -1;
                static uint32_t s_last_2fc_vbat_ms = 0;
                int v_tenths = (int)std::lroundf(v * 10.0f);
                bool v_changed = (v_tenths != s_last_2fc_aux_tenths);
                if (v_changed || (now_ms - s_last_2fc_vbat_ms) >= 1000) {
                    vbat_sensor_set_from_can(v);
                    s_last_2fc_vbat_ms = now_ms;
                }
                if (v_changed) {
                    s_last_2fc_aux_tenths = v_tenths;
                    char vbuf[16];
                    snprintf(vbuf, sizeof(vbuf), "%.1f V", v_tenths / 10.0f);
                    emit_live_entity_state_throttled("cond_aux_12v_battery", vbuf, now_ms, 500);
                }
            }
        }
        // Passive E-GMP HV Battery Current (0x2FC D1-D2 signed int16 LE * 0.1 A, CR_Bms_BatI_A)
        // and computed HV Power (0x237 V * 0x2FC A / 1000) when UDS 0x7EC is stale and D1-D2 is non-zero
        if (!uds_engine_is_bms_fresh(15000)) {
            int16_t raw_i = static_cast<int16_t>(
                static_cast<uint16_t>(data[0]) | (static_cast<uint16_t>(data[1]) << 8)
            );
            if (raw_i != 0 && raw_i >= -12000 && raw_i <= 12000) {
                static int s_last_2fc_i_tenths = 0x7FFF;
                if ((int)raw_i != s_last_2fc_i_tenths) {
                    s_last_2fc_i_tenths = (int)raw_i;
                    float amps = raw_i * 0.1f;
                    char ibuf[16];
                    snprintf(ibuf, sizeof(ibuf), "%.1f", amps);
                    emit_live_entity_state_throttled("bms_hv_current", ibuf, now_ms, 500);
                    if (s_last_237_hv_v_ms != 0 && (now_ms - s_last_237_hv_v_ms) <= 5000 && s_last_237_hv_v >= 100.0f) {
                        float kw = (s_last_237_hv_v * amps) / 1000.0f;
                        char kwbuf[16];
                        snprintf(kwbuf, sizeof(kwbuf), "%.2f", kw);
                        emit_live_entity_state_throttled("bms_hv_power_kw", kwbuf, now_ms, 500);
                    }
                }
            }
        }
    }

    // 12V Aux Battery IBS SoC (0x410 Byte 2 [D3] = 0..100 %, ICU_10_200ms)
    if (identifier == 0x410 && data_length_code >= 3) {
        uint8_t soc12 = data[2];
        if (soc12 <= 100) {
            static int s_last_12v_soc = -1;
            if ((int)soc12 != s_last_12v_soc) {
                s_last_12v_soc = (int)soc12;
                char sbuf[8];
                snprintf(sbuf, sizeof(sbuf), "%u", (unsigned)soc12);
                emit_live_entity_state_throttled("aux_12v_battery_soc", sbuf, now_ms, 1000);
            }
        }
    }

    // Live Instrument Cluster Brightness Step (0x1AB Byte 5 [D6] bits [7:3] = 1..21, CLU_01_20ms_1)
    if (identifier == 0x1AB && data_length_code >= 6) {
        uint8_t lvl = static_cast<uint8_t>((data[5] >> 3) & 0x1FU);
        if (lvl >= 1 && lvl <= 21) {
            static int s_last_clu_bri = -1;
            if ((int)lvl != s_last_clu_bri) {
                s_last_clu_bri = (int)lvl;
                char bbuf[8];
                snprintf(bbuf, sizeof(bbuf), "%u", (unsigned)lvl);
                emit_live_entity_state_throttled("cluster_brightness_level", bbuf, now_ms, 250);
            }
        }
    }

    // 12V Aux Battery Voltage (0x1CF Byte 5 = factor 0.1V)
    if (identifier == 0x1CF && data_length_code >= 6) {
        uint8_t vByte = data[5];
        float v = (float)(vByte * 0.1f);
        if (v >= 8.0f && v <= 16.5f) {
            s_last_1cf_aux_v_ms = now_ms;
            static float s_last_aux_v = 0.0f;
            static uint32_t s_last_vbat_refresh_ms = 0;
            bool v_changed = (fabs(v - s_last_aux_v) >= 0.1f);
            if (v_changed || (now_ms - s_last_vbat_refresh_ms) >= 1000) {
                vbat_sensor_set_from_can(v);
                s_last_vbat_refresh_ms = now_ms;
            }
            if (v_changed) {
                s_last_aux_v = v;
                char vbuf[16];
                snprintf(vbuf, sizeof(vbuf), "%.1f V", v);
                emit_live_entity_state("cond_aux_12v_battery", vbuf);
            }
        }
    }

    // Passive E-GMP HV Battery Module Temperatures (0x152: D1 = Min signed °C, D2 = Max signed °C)
    if (identifier == 0x152 && data_length_code >= 2) {
        int8_t t_min = static_cast<int8_t>(data[0]);
        int8_t t_max = static_cast<int8_t>(data[1]);
        if (t_min >= -40 && t_min <= 100 && t_max >= -40 && t_max <= 100 && t_max >= t_min) {
            static int s_last_152_min = 999;
            static int s_last_152_max = 999;
            if ((int)t_min != s_last_152_min || (int)t_max != s_last_152_max) {
                s_last_152_min = (int)t_min;
                s_last_152_max = (int)t_max;
                if (!uds_engine_is_bms_fresh(15000)) {
                    char tmin_buf[16];
                    snprintf(tmin_buf, sizeof(tmin_buf), "%d", (int)t_min);
                    emit_live_entity_state_throttled("bms_temp_min_c", tmin_buf, now_ms, 500);
                    char tmax_buf[16];
                    snprintf(tmax_buf, sizeof(tmax_buf), "%d", (int)t_max);
                    emit_live_entity_state_throttled("bms_temp_max_c", tmax_buf, now_ms, 500);
                }
            }
        }
    }

    // Passive E-GMP BMS HV Pack Voltage (0x237 Bytes D6-D7 LE * 0.1 V)
    if (identifier == 0x237 && data_length_code >= 7) {
        uint16_t raw_v = (uint16_t)data[5] | ((uint16_t)data[6] << 8);
        if (raw_v >= 1000 && raw_v <= 9500) {
            s_last_237_hv_v_ms = now_ms;
            s_last_237_hv_v = raw_v * 0.1f;
            if (!uds_engine_is_bms_fresh(15000)) {
                static int s_last_hv_v_tenths = -1;
                if ((int)raw_v != s_last_hv_v_tenths) {
                    s_last_hv_v_tenths = (int)raw_v;
                    char vbuf[16];
                    snprintf(vbuf, sizeof(vbuf), "%.1f", raw_v * 0.1f);
                    emit_live_entity_state_throttled("bms_hv_voltage", vbuf, now_ms, 500);
                }
            }
        }
    }

    // Passive E-GMP BMS Cell Min/Max Voltage (0x2FB Byte D7 = Min, D8 = Max, factor 0.02 V)
    if (identifier == 0x2FB && data_length_code >= 8) {
        uint8_t min_raw = data[6];
        uint8_t max_raw = data[7];
        if (min_raw >= 125 && max_raw >= min_raw && max_raw <= 225) {
            static int s_last_cell_min = -1;
            static int s_last_cell_max = -1;
            if ((int)min_raw != s_last_cell_min || (int)max_raw != s_last_cell_max) {
                s_last_cell_min = (int)min_raw;
                s_last_cell_max = (int)max_raw;
                char cbuf[16];
                snprintf(cbuf, sizeof(cbuf), "%.2f", max_raw * 0.02f);
                emit_live_entity_state_throttled("bms_cell_extremes_voltage", cbuf, now_ms, 500);
                if (!uds_engine_is_bms_fresh(15000)) {
                    int delta_mv = (int)(max_raw - min_raw) * 20;
                    char dbuf[16];
                    snprintf(dbuf, sizeof(dbuf), "%d", delta_mv);
                    emit_live_entity_state_throttled("bms_cell_delta_mv", dbuf, now_ms, 500);
                }
            }
        }
    }

    // Passive E-GMP EV Driving Range / Distance to Empty (0x2B7 Bytes D1-D2 LE km)
    if (identifier == 0x2B7 && data_length_code >= 2) {
        uint16_t dte_km = (uint16_t)data[0] | ((uint16_t)data[1] << 8);
        if (dte_km >= 1 && dte_km <= 999) {
            static int s_last_dte_km = -1;
            if ((int)dte_km != s_last_dte_km) {
                s_last_dte_km = (int)dte_km;
                char dte_buf[16];
                snprintf(dte_buf, sizeof(dte_buf), "%u", (unsigned)dte_km);
                emit_live_entity_state_throttled("ev_distance_to_empty", dte_buf, now_ms, 500);
            }
        }
    }

    // Passive E-GMP EV Trip & Accumulated Average Efficiency (0x2FF) + Cluster Unit (0x226 D8:0x03 CLU_AVGFCU)
    if ((identifier == 0x226 && data_length_code >= 8) || (identifier == 0x2FF && data_length_code >= 7)) {
        static int8_t s_clu_avgfcu = -1; // 0=km/kWh, 1=kWh/100km, 2/3=mi/kWh
        static bool s_has_2ff = false;
        static uint16_t s_trip_raw = 0;
        static uint8_t s_trip_digit = 0;
        static uint16_t s_acc_raw = 0;
        static uint8_t s_acc_digit = 0;
        static int s_last_trip_key = -1;
        static int s_last_acc_key = -1;

        bool unit_changed = false;
        if (identifier == 0x226) {
            int8_t u = (int8_t)(data[7] & 0x03);
            if (u != s_clu_avgfcu) {
                s_clu_avgfcu = u;
                unit_changed = true;
            }
        } else {
            s_trip_digit = (data[3] >> 2) & 0x03;
            s_trip_raw = (uint16_t)((data[3] >> 4) & 0x0F) | (uint16_t)((data[4] & 0x3F) << 4);
            s_acc_digit = data[5] & 0x03;
            s_acc_raw = (uint16_t)((data[5] >> 2) & 0x3F) | (uint16_t)((data[6] & 0x0F) << 6);
            s_has_2ff = true;
        }

        if (s_has_2ff && s_clu_avgfcu >= 0 && (identifier == 0x2FF || unit_changed)) {
            const char* unit_str = (s_clu_avgfcu == 0) ? "km/kWh"
                                 : (s_clu_avgfcu == 1) ? "kWh/100km"
                                                       : "mi/kWh";
            auto emit_eff = [&](const char* entity_id, uint16_t raw, uint8_t digit, int& last_key) {
                if (raw == 0 || raw == 0x3FF) return; // 0 = empty, 1023 = invalid sentinel
                uint16_t clamped = (raw > 999) ? 999 : raw;
                bool is_int_scale = (digit == 1);
                int key = ((int)s_clu_avgfcu << 12) | ((is_int_scale ? 1 : 0) << 10) | (int)clamped;
                if (key != last_key) {
                    last_key = key;
                    char ebuf[24];
                    if (is_int_scale) {
                        snprintf(ebuf, sizeof(ebuf), "%u %s", (unsigned)clamped, unit_str);
                    } else {
                        snprintf(ebuf, sizeof(ebuf), "%.1f %s", clamped * 0.1f, unit_str);
                    }
                    emit_live_entity_state_throttled(entity_id, ebuf, now_ms, 500);
                }
            };
            emit_eff("ev_trip_efficiency", s_trip_raw, s_trip_digit, s_last_trip_key);
            emit_eff("ev_accumulated_efficiency", s_acc_raw, s_acc_digit, s_last_acc_key);
        }
    }

    // Live EV Charging Power:
    // Primary: OBC HV Output Voltage (0x258 D2-D3 LE * 0.1 V) * OBC HV Output Current (0x259 D1-D2 LE * 0.01 A) / 1000
    // Fallback: VCMS 0x30E Byte 6 [D7] (unsigned integer kW, 0-255 kW) when non-zero (e.g., DCFC where OBC is bypassed)
    if (identifier == 0x258 || identifier == 0x259 || identifier == 0x30E) {
        static int s_obc_v_raw = -1;
        static uint32_t s_obc_v_ms = 0;
        static int s_obc_a_raw = -1;
        static uint32_t s_obc_a_ms = 0;
        static int s_vcms_kw = 0;
        static uint32_t s_vcms_kw_ms = 0;
        static int s_last_kw_tenths = -1;
        static int s_last_obc_a_emit = -1;
        bool updated = false;

        if (identifier == 0x258 && data_length_code >= 3) {
            uint16_t raw_v = (uint16_t)data[1] | ((uint16_t)data[2] << 8);
            if (raw_v <= 10000) {
                s_obc_v_raw = (int)raw_v;
                s_obc_v_ms = now_ms;
                updated = true;
                // Fallback HV pack voltage from OBC when 0x237 and UDS 0x7EC are absent
                if (raw_v >= 1000 && !uds_engine_is_bms_fresh(15000) &&
                    (s_last_237_hv_v_ms == 0 || (now_ms - s_last_237_hv_v_ms) > 5000)) {
                    static int s_last_obc_hv_v = -1;
                    if ((int)raw_v != s_last_obc_hv_v) {
                        s_last_obc_hv_v = (int)raw_v;
                        char vbuf[16];
                        snprintf(vbuf, sizeof(vbuf), "%.1f", raw_v * 0.1f);
                        emit_live_entity_state_throttled("bms_hv_voltage", vbuf, now_ms, 500);
                    }
                }
            }
        } else if (identifier == 0x259 && data_length_code >= 2) {
            uint16_t raw_a = (uint16_t)data[0] | ((uint16_t)data[1] << 8);
            if (raw_a <= 50000) {
                s_obc_a_raw = (int)raw_a;
                s_obc_a_ms = now_ms;
                updated = true;
            }
        } else if (identifier == 0x30E && data_length_code >= 7) {
            s_vcms_kw = (int)data[6];
            s_vcms_kw_ms = now_ms;
            updated = true;
        }

        if (updated) {
            bool obc_fresh = (s_obc_v_raw >= 0 && s_obc_a_raw >= 0 &&
                              (now_ms - s_obc_v_ms) <= 5000 && (now_ms - s_obc_a_ms) <= 5000);
            int obc_tenths = 0;
            if (obc_fresh) {
                float obc_kw = (float)s_obc_v_raw * (float)s_obc_a_raw * 1e-6f;
                if (obc_kw >= 0.0f && obc_kw <= 400.0f) {
                    obc_tenths = (int)std::lroundf(obc_kw * 10.0f);
                }
            }
            s_last_obc_kw_tenths = obc_tenths;
            bool vcms_fresh = (s_vcms_kw_ms != 0 && (now_ms - s_vcms_kw_ms) <= 5000);
            int vcms_tenths = vcms_fresh ? (s_vcms_kw * 10) : 0;

            if (obc_fresh || vcms_fresh) {
                int kw_tenths = (obc_tenths > 0) ? obc_tenths : vcms_tenths;
                if (kw_tenths != s_last_kw_tenths) {
                    s_last_kw_tenths = kw_tenths;
                    char kw_buf[16];
                    if (kw_tenths % 10 == 0) {
                        snprintf(kw_buf, sizeof(kw_buf), "%d", kw_tenths / 10);
                    } else {
                        snprintf(kw_buf, sizeof(kw_buf), "%.1f", kw_tenths / 10.0f);
                    }
                    emit_live_entity_state_throttled("ev_charging_power", kw_buf, now_ms, 500);
                    if (!uds_engine_is_bms_fresh(15000)) {
                        char bms_kw_buf[16];
                        if (kw_tenths == 0) {
                            snprintf(bms_kw_buf, sizeof(bms_kw_buf), "0");
                        } else if (kw_tenths % 10 == 0) {
                            snprintf(bms_kw_buf, sizeof(bms_kw_buf), "-%d", kw_tenths / 10);
                        } else {
                            snprintf(bms_kw_buf, sizeof(bms_kw_buf), "-%.1f", kw_tenths / 10.0f);
                        }
                        emit_live_entity_state_throttled("bms_hv_power_kw", bms_kw_buf, now_ms, 500);
                    }
                }
                if (obc_fresh && !uds_engine_is_bms_fresh(15000)) {
                    int obc_a_tenths = (s_obc_v_raw >= 1000 && s_obc_a_raw > 0)
                        ? (int)std::lroundf(s_obc_a_raw * 0.1f)
                        : 0;
                    if (obc_a_tenths != s_last_obc_a_emit) {
                        s_last_obc_a_emit = obc_a_tenths;
                        char abuf[16];
                        if (obc_a_tenths == 0) {
                            snprintf(abuf, sizeof(abuf), "0");
                        } else {
                            snprintf(abuf, sizeof(abuf), "-%.1f", obc_a_tenths / 10.0f);
                        }
                        emit_live_entity_state_throttled("bms_hv_current", abuf, now_ms, 500);
                    }
                }
            }
        }
    }

    // Remaining Charge Times (0x327 AC, 0x25C DC, 0x328 120V):
    // E-GMP BMS continuously broadcasts hypothetical estimates on all three IDs simultaneously.
    // Gate each sensor to 0 when 0x326/0x30B confirm a different charging mode or idle state.
    const bool chg_state_known = (s_chg_326_seen && (now_ms - s_chg_326_ms) <= 10000) ||
                                 (s_chg_30b_seen && (now_ms - s_chg_30b_ms) <= 10000);
    const bool chg_type_known = s_chg_30b_seen && (now_ms - s_chg_30b_ms) <= 10000;
    const bool chg_active = (s_chg_326_seen && (now_ms - s_chg_326_ms) <= 10000 && s_chg_326_active) ||
                            (chg_type_known && s_chg_30b_type != 0);

    // AC Level 2 Remaining Charge Time (0x327: Bytes 0-1 LE minutes, 0xFFFF = inactive)
    if (identifier == 0x327 && data_length_code >= 2) {
        uint16_t rem = data[0] | (data[1] << 8);
        static int s_last_ac_rem = -1;
        int val = (rem == 0xFFFF) ? 0 : (int)rem;
        if (chg_state_known && (!chg_active || (chg_type_known && s_chg_30b_type != 1))) {
            val = 0;
        }
        if (val != s_last_ac_rem) {
            s_last_ac_rem = val;
            char rem_buf[16];
            snprintf(rem_buf, sizeof(rem_buf), "%d", val);
            emit_live_entity_state_throttled("remaining_charge_time_ac", rem_buf, now_ms, 100);
        }
    }

    // DC Fast Charge Remaining Time (0x25C: Bytes 2-3 LE minutes, 0xFFFF = inactive)
    if (identifier == 0x25C && data_length_code >= 4) {
        uint16_t rem = data[2] | (data[3] << 8);
        static int s_last_dc_rem = -1;
        int val = (rem == 0xFFFF) ? 0 : (int)rem;
        if (chg_state_known && (!chg_active || (chg_type_known && s_chg_30b_type != 2))) {
            val = 0;
        }
        if (val != s_last_dc_rem) {
            s_last_dc_rem = val;
            char rem_buf[16];
            snprintf(rem_buf, sizeof(rem_buf), "%d", val);
            emit_live_entity_state_throttled("remaining_charge_time_dc", rem_buf, now_ms, 100);
        }
    }

    // Level 1 120V Trickle Charge Remaining Time (0x328: Bytes 0-1 LE minutes, 0xFFFF = inactive)
    if (identifier == 0x328 && data_length_code >= 2) {
        uint16_t rem = data[0] | (data[1] << 8);
        static int s_last_120v_rem = -1;
        int val = (rem == 0xFFFF) ? 0 : (int)rem;
        // Gate off when not AC charging or when OBC power > 2.0 kW (Level 2 240V AC)
        if (chg_state_known && (!chg_active || (chg_type_known && s_chg_30b_type != 1) || s_last_obc_kw_tenths > 20)) {
            val = 0;
        }
        if (val != s_last_120v_rem) {
            s_last_120v_rem = val;
            char rem_buf[16];
            snprintf(rem_buf, sizeof(rem_buf), "%d", val);
            emit_live_entity_state_throttled("remaining_charge_time_120v", rem_buf, now_ms, 100);
        }
    }

    // V2L Discharge Remaining Time (0x324: Bytes 6-7 LE minutes, 0xFFFF = inactive)
    if (identifier == 0x324 && data_length_code >= 8) {
        uint16_t rem = data[6] | (data[7] << 8);
        static int s_last_v2l_rem = -1;
        int val = (rem == 0xFFFF) ? 0 : (int)rem;
        if (val != s_last_v2l_rem) {
            s_last_v2l_rem = val;
            char rem_buf[16];
            snprintf(rem_buf, sizeof(rem_buf), "%d", val);
            emit_live_entity_state_throttled("v2l_discharge_remaining_time", rem_buf, now_ms, 100);
        }
    }

    // Vehicle Odometer (0x227 Bytes 1-3 LE in 0.1 km units)
    if (identifier == 0x227 && data_length_code >= 4) {
        uint32_t raw_odo = data[1] | (data[2] << 8) | (data[3] << 16);
        if (raw_odo > 0) {
            uint32_t km = (uint32_t)(raw_odo * 0.1f);
            static uint32_t s_last_km = 0;
            if (km != s_last_km) {
                s_last_km = km;
                char odo_buf[16];
                snprintf(odo_buf, sizeof(odo_buf), "%lu", (unsigned long)km);
                emit_live_entity_state_throttled("vehicle_odometer", odo_buf, now_ms, 100);
            }
        }
    }

    // Cabin Target Temperatures (0x380: D1-D3 CRC16 + counter, D4/D5=Driver °C/°F, D6/D7=Passenger °C/°F; D2/D3 legacy fallback)
    if (identifier == 0x380 && data_length_code >= 4) {
        const bool is_legacy_layout =
            (data[0] == 0x00 && data[3] == 0x00 &&
             (data_length_code < 5 || data[4] == 0x00) &&
             (data_length_code < 6 || data[5] == 0x00) &&
             (data_length_code < 7 || data[6] == 0x00));
        int rawD = -1, rawP = -1;
        if (is_legacy_layout) {
            if (data[1] >= 0x06 && data[1] <= 0x1A) rawD = data[1];
            if (data[2] >= 0x06 && data[2] <= 0x1A) rawP = data[2];
        } else {
            // Live E-GMP: D5 (data[4]) = Driver °F (raw = °F - 56), D4 (data[3]) = Driver °C
            for (int idx : {4, 3}) {
                if (data_length_code > idx && data[idx] >= 0x06 && data[idx] <= 0x1A) {
                    rawD = data[idx];
                    break;
                }
            }
            // Live E-GMP: D7 (data[6]) = Passenger °F (raw = °F - 56), D6 (data[5]) = Passenger °C
            for (int idx : {6, 5}) {
                if (data_length_code > idx && data[idx] >= 0x06 && data[idx] <= 0x1A) {
                    rawP = data[idx];
                    break;
                }
            }
        }
        if (rawD >= 0) {
            int dF = 62 + (rawD - 0x06);
            int pF = (rawP >= 0) ? (62 + (rawP - 0x06)) : dF;
            static int s_last_dF = -1, s_last_pF = -1;
            if (dF != s_last_dF || pF != s_last_pF) {
                bool driver_changed = (dF != s_last_dF);
                bool passenger_changed = (pF != s_last_pF);
                s_last_dF = dF;
                s_last_pF = pF;
                char temp_buf[16];
                if (driver_changed) {
                    snprintf(temp_buf, sizeof(temp_buf), "%d°F", dF);
                    emit_live_entity_state_throttled("climate_driver_temp", temp_buf, now_ms, 100);
                }
                if (passenger_changed) {
                    snprintf(temp_buf, sizeof(temp_buf), "%d°F", pF);
                    emit_live_entity_state_throttled("climate_passenger_temp", temp_buf, now_ms, 100);
                }
            }
        }
    }

    // HVAC Air Recirculation (live-verified 0x384 Byte 7 [D8] mask 0x30: 0x10=Recirc, 0x20=Fresh)
    if (identifier == 0x384 && data_length_code >= 8) {
        const uint8_t recirc_bits = static_cast<uint8_t>(data[7] & 0x30U);
        if (recirc_bits == 0x10U || recirc_bits == 0x20U) {
            int recirc_int = (recirc_bits == 0x10U) ? 1 : 0;
            static int s_last_recirc = -1;
            if (recirc_int != s_last_recirc) {
                s_last_recirc = recirc_int;
                emit_live_entity_state("climate_recirc_on", recirc_int ? "ON" : "OFF");
            }
        }
    }

    // E-GMP TPMS Live 4-Wheel Tire Pressures (0x3A1 D5-D8: 1 PSI/bit, 0xFF = parked/unavailable)
    if (identifier == 0x3A1 && data_length_code >= 8) {
        static constexpr const char* kTpmsIds[4] = {
            "tpms_pressure_fl", "tpms_pressure_fr", "tpms_pressure_rl", "tpms_pressure_rr"
        };
        static uint8_t s_last_tpms_psi[4] = {0, 0, 0, 0};
        for (int i = 0; i < 4; ++i) {
            const uint8_t psi = data[4 + i];
            if (psi > 0 && psi < 0xFF && psi != s_last_tpms_psi[i]) {
                s_last_tpms_psi[i] = psi;
                char psi_buf[8];
                snprintf(psi_buf, sizeof(psi_buf), "%u", static_cast<unsigned>(psi));
                emit_live_entity_state_throttled(kTpmsIds[i], psi_buf, now_ms, 500);
            }
        }
    }
}

struct MqttCanTrack {
    uint8_t last_pub_data[8] = {0};
    uint8_t last_pub_dlc = 0;
    uint8_t pending_data[8] = {0};
    uint8_t pending_dlc = 0;
    uint32_t last_pub_ms = 0;
    bool has_published = false;
    bool dirty = false;
};
static PsramUnorderedMap<uint32_t, MqttCanTrack> s_mqtt_can_track;

void can_rx_task(void* arg) {
    twai_message_t rx_msg = {};
    s_can_rx_task_handle.store(xTaskGetCurrentTaskHandle(), std::memory_order_release);
    s_last_can_activity_ms.store(static_cast<uint64_t>(esp_timer_get_time() / 1000ULL), std::memory_order_relaxed);
    ESP_LOGI(TAG, "CAN RX task running");

    esp_task_wdt_config_t twdt_cfg = {
        .timeout_ms = 5000,
        .idle_core_mask = (1 << 0),
        .trigger_panic = true
    };
    if (esp_task_wdt_reconfigure(&twdt_cfg) != ESP_OK) {
        esp_task_wdt_init(&twdt_cfg);
    }
    esp_task_wdt_add(NULL);

    int consecutive_rx_frames = 0;
    static uint32_t s_bus_off_or_recovering_start_ms = 0;
    static uint32_t s_last_can_frame_ms = 0;
    static bool s_can_led_idle_cleared = true;

    const bool bus0_is_mcp = dual_can_is_available(CAN_BUS_0);
    const bool any_mcp_can = bus0_is_mcp || dual_can_is_available(CAN_BUS_1);
    const bool use_onchip_twai = !bus0_is_mcp;
    dual_can_register_rx_task(xTaskGetCurrentTaskHandle(), !use_onchip_twai);
    bool mcp_reconfig_done = false;
    bool twai_reconfig_done = false;
    bool prefer_bus1 = false;
    uint32_t last_dual_can_health_ms = 0;
    uint32_t last_twai_status_poll_ms = 0;
    uint32_t last_diag_snapshot_ms = 0;
    uint64_t last_standby_sleep_attempt_ms = 0;
    uint32_t last_rtc_saved_frame_ms = 0;
    int64_t burst_start_us = esp_timer_get_time();

    // Index automation CAN IDs and rebuild cleanly whenever automations hot-reload
    uint32_t auto_gen = 0;
    PsramUnorderedSet<uint32_t> watched_auto_ids;
    auto refresh_watched_auto_ids = [&]() {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        watched_auto_ids.clear();
        for (const auto& rule : global_automations) {
            for (const auto& trig : rule.triggers) {
                if (trig.type == "can_rx" || trig.type == "byte_transition") {
                    watched_auto_ids.insert(trig.can_id);
                }
            }
            for (const auto& cond : rule.conditions) {
                collect_sustained_condition_can_ids(cond, watched_auto_ids);
            }
            collect_sustained_step_can_ids(rule.actions, watched_auto_ids);
        }
        auto_gen = g_automations_gen.load(std::memory_order_acquire);
    };
    refresh_watched_auto_ids();

    while (true) {
        esp_task_wdt_reset();
        if (power_mgr_is_restarting()) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        uint64_t now64_ms = static_cast<uint64_t>(esp_timer_get_time() / 1000ULL);
        uint32_t now_ms = static_cast<uint32_t>(now64_ms);
        bool did_slow_step = false;
        if ((now_ms - last_diag_snapshot_ms) >= 1000) {
            last_diag_snapshot_ms = now_ms;
            rtc_crash_step_label(1000, "diag_snap");
            did_slow_step = true;
            rtc_crash_snapshot_stats();
        }

        // Immediate wake if MCP2518FD WAKIF asserted nINT while in CAN Standby Sleep
        if (dual_can_check_wake_interrupt()) {
            rtc_crash_step_label(1002, "standby_wake_irq");
            rtc_crash_record_event("can_standby_wake_irq");
            did_slow_step = true;
            can_engine_wake_from_standby();
            power_mgr_request_active(15000U);
        }

        const bool reconfig_req = g_twai_reconfig_pending.load();
        if (!reconfig_req) {
            mcp_reconfig_done = false;
            twai_reconfig_done = false;
        }

        // Snapshot wake epoch BEFORE reading s_last_can_activity_ms so any concurrent Core 0
        // can_engine_wake_from_standby() either invalidates this epoch (aborting standby entry)
        // or makes its fresh timestamp visible here (preventing standby entry).
        const uint32_t wake_epoch_before_check = dual_can_get_wake_epoch();
        const uint64_t last_act_ms = s_last_can_activity_ms.load(std::memory_order_acquire);
        bool can_idle_standby =
            (power_mgr_get_tier() == POWER_TIER_STANDBY) &&
            !uds_engine_is_vehicle_awake() &&
            !remote_climate_is_active() &&
            !g_sniffer_mode.load(std::memory_order_relaxed) &&
            (gvret_get_client_count() == 0) &&
            !reconfig_req &&
            (now64_ms >= last_act_ms) &&
            ((now64_ms - last_act_ms) >= CAN_STANDBY_IDLE_MS);

        if (can_idle_standby) {
            if (!can_engine_is_in_standby() &&
                (last_standby_sleep_attempt_ms == 0 || (now64_ms - last_standby_sleep_attempt_ms) >= 5000ULL)) {
                last_standby_sleep_attempt_ms = now64_ms;
                rtc_crash_step_label(1010, "standby_sleep");
                rtc_crash_record_event("can_standby_enter");
                did_slow_step = true;
                dual_can_enter_standby_sleep_if_epoch(wake_epoch_before_check);
            }
        } else if (can_engine_is_in_standby()) {
            rtc_crash_step_label(1011, "standby_wake");
            rtc_crash_record_event("can_standby_wake");
            did_slow_step = true;
            can_engine_wake_from_standby();
        }

        if (any_mcp_can) {
            if (reconfig_req && !mcp_reconfig_done) {
                static uint32_t s_last_dual_reconfig_ms = 0;
                if (s_last_dual_reconfig_ms == 0 || (now_ms - s_last_dual_reconfig_ms) >= 100) {
                    s_last_dual_reconfig_ms = now_ms;
                    bool all_ok = true;
                    rtc_crash_step_label(1020, "mcp_reconfig");
                    did_slow_step = true;
                    for (int b = 0; b < CAN_BUS_COUNT; b++) {
                        can_bus_t bus = static_cast<can_bus_t>(b);
                        if (!dual_can_is_available(bus)) continue;
                        bool want_fd = s_mcp_target_fd[b].load(std::memory_order_acquire);
                        bool want_lo = s_mcp_target_listen_only[b].load(std::memory_order_acquire);
                        if (dual_can_configure_bus_phy(bus, want_fd, want_lo) != ESP_OK) {
                            all_ok = false;
                        }
                    }
                    if (all_ok) {
                        mcp_reconfig_done = true;
                        s_last_dual_reconfig_ms = 0;
                    }
                }
            }
            const uint32_t health_poll_ms = can_idle_standby ? 2000U : 250U;
            if ((now_ms - last_dual_can_health_ms) >= health_poll_ms) {
                last_dual_can_health_ms = now_ms;
                rtc_crash_step_label(1021, "mcp_health");
                did_slow_step = true;
                static uint32_t s_stall_last_abort_ms[CAN_BUS_COUNT] = {0};
                static uint8_t s_stall_backoff[CAN_BUS_COUNT] = {0};
                static uint32_t s_stall_last_rx_ms[CAN_BUS_COUNT] = {0};
                for (int b = 0; b < CAN_BUS_COUNT; b++) {
                    can_bus_t bus = static_cast<can_bus_t>(b);
                    if (!dual_can_is_available(bus) || dual_can_is_sleeping(bus)) continue;
                    uint8_t tec = 0, rec = 0;
                    bool bus_off = false;
                    mcp2518fd_t* dev = dual_can_get_device(bus);
                    if (dev && mcp2518fd_get_error_counts(dev, &tec, &rec, &bus_off) == ESP_OK) {
                        s_dual_cached_tec[b].store(tec, std::memory_order_relaxed);
                        s_dual_cached_bo[b].store(bus_off, std::memory_order_relaxed);
                        s_dual_tec_check_ms[b].store(now_ms, std::memory_order_relaxed);
                        if (bus_off) {
                            ESP_LOGW(TAG, "Dual-CAN bus %d in BUS_OFF (TEC=%u, REC=%u), recovering...", b, tec, rec);
                            rtc_crash_step_label(1022, "mcp_recover");
                            if (mcp2518fd_recover(dev) == ESP_OK) {
                                s_dual_cached_tec[b].store(0, std::memory_order_relaxed);
                                s_dual_cached_bo[b].store(false, std::memory_order_relaxed);
                            }
                            s_stall_backoff[b] = 0;
                            s_stall_last_abort_ms[b] = now_ms;
                        } else if (tec >= 128) {
                            uint32_t cur_rx_ms = s_last_bus_rx_ms[b].load(std::memory_order_relaxed);
                            if (cur_rx_ms != s_stall_last_rx_ms[b]) {
                                s_stall_last_rx_ms[b] = cur_rx_ms;
                                s_stall_backoff[b] = 0;
                                s_stall_last_abort_ms[b] = now_ms;
                            } else {
                                uint32_t wait_ms = 1000U << s_stall_backoff[b];
                                if (s_stall_last_abort_ms[b] == 0) {
                                    s_stall_last_abort_ms[b] = now_ms;
                                } else if ((now_ms - s_stall_last_abort_ms[b]) >= wait_ms) {
                                    ESP_LOGW(TAG, "Dual-CAN bus %d Error-Passive TX stall (TEC=%u, no RX for %lums) — aborting TX FIFO",
                                             b, (unsigned)tec, (unsigned long)wait_ms);
                                    rtc_crash_step_label(1023, "mcp_abort_tx");
                                    mcp2518fd_abort_tx_fifo(dev);
                                    s_stall_last_abort_ms[b] = now_ms;
                                    if (s_stall_backoff[b] < 5) s_stall_backoff[b]++;
                                }
                            }
                        } else {
                            s_stall_backoff[b] = 0;
                            s_stall_last_abort_ms[b] = 0;
                            s_stall_last_rx_ms[b] = s_last_bus_rx_ms[b].load(std::memory_order_relaxed);
                        }
                    }
                }
            }
        }

        if (use_onchip_twai) {
            if (reconfig_req && !twai_reconfig_done) {
                rtc_crash_step_label(1030, "twai_reconfig");
                did_slow_step = true;
                twai_mode_t new_mode = g_twai_requested_mode.load();
                ESP_LOGI(TAG, "Reconfiguring TWAI peripheral to mode %d...", (int)new_mode);

                SemaphoreHandle_t mtx = get_or_create_twai_mutex();
                if (!mtx || xSemaphoreTake(mtx, pdMS_TO_TICKS(500)) == pdTRUE) {
                    // Flush TX queue first to prevent uninstaller hanging on pending semaphores
                    twai_clear_transmit_queue();
                    twai_stop();
                    twai_driver_uninstall();

                    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, new_mode);
                    g_config.rx_queue_len = 128;
                    g_config.tx_queue_len = 64;
                    g_config.alerts_enabled = TWAI_ALERT_BUS_OFF | TWAI_ALERT_BUS_RECOVERED | TWAI_ALERT_RX_QUEUE_FULL;
                    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
                    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

                    esp_err_t ret = twai_driver_install(&g_config, &t_config, &f_config);
                    if (ret == ESP_OK) {
                        twai_start();
                        ESP_LOGI(TAG, "TWAI reconfigured to %s",
                                 new_mode == TWAI_MODE_LISTEN_ONLY ? "LISTEN_ONLY" : "NORMAL");
                    } else {
                        ESP_LOGE(TAG, "Failed reinstalling TWAI driver (%s)", esp_err_to_name(ret));
                    }

                    if (mtx) xSemaphoreGive(mtx);
                    twai_reconfig_done = true;
                } else {
                    ESP_LOGW(TAG, "Timed out waiting for TWAI mutex during mode reconfig; will retry");
                }
            }

            // Drain alerts so alert buffer never fills up
            uint32_t alerts = 0;
            if (twai_read_alerts(&alerts, 0) == ESP_OK && alerts != 0) {
                if (alerts & TWAI_ALERT_BUS_OFF) {
                    ESP_LOGW(TAG, "TWAI alert: BUS_OFF");
                }
                if (alerts & TWAI_ALERT_RX_QUEUE_FULL) {
                    static uint32_t s_last_rx_full_log_ms = 0;
                    static uint32_t s_rx_full_suppressed = 0;
                    if (s_last_rx_full_log_ms == 0 || (now_ms - s_last_rx_full_log_ms) >= 3000) {
                        ESP_LOGW(TAG, "TWAI alert: RX queue full, dropping frame (suppressed=%lu)",
                                 (unsigned long)s_rx_full_suppressed);
                        s_last_rx_full_log_ms = now_ms;
                        s_rx_full_suppressed = 0;
                    } else {
                        s_rx_full_suppressed++;
                    }
                }
            }

            // Auto-recover supervisor for TWAI peripheral (throttled to 50 ms active / 500 ms standby unless alerts fired)
            const uint32_t twai_poll_ms = can_idle_standby ? 500U : 50U;
            if (alerts != 0 || last_twai_status_poll_ms == 0 || (now_ms - last_twai_status_poll_ms) >= twai_poll_ms) {
            last_twai_status_poll_ms = now_ms;
            rtc_crash_step_label(1032, "twai_status_poll");
            did_slow_step = true;
            twai_status_info_t twai_status;
            if (twai_get_status_info(&twai_status) == ESP_OK) {
            s_twai_cached_rx_ovf.store(twai_status.rx_overrun_count + twai_status.rx_missed_count, std::memory_order_relaxed);
            if (twai_status.state == TWAI_STATE_BUS_OFF) {
                ESP_LOGW(TAG, "TWAI controller in BUS_OFF! Initiating hardware recovery...");
                rtc_crash_step_label(1033, "twai_bus_off");
                SemaphoreHandle_t mtx = get_or_create_twai_mutex();
                if (!mtx || xSemaphoreTake(mtx, pdMS_TO_TICKS(500)) == pdTRUE) {
                    twai_clear_transmit_queue();
                    if (twai_initiate_recovery() != ESP_OK) {
                        twai_driver_uninstall();
                        twai_mode_t cur_mode = g_twai_requested_mode.load();
                        twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, cur_mode);
                        g_config.rx_queue_len = 128;
                        g_config.tx_queue_len = 64;
                        g_config.alerts_enabled = TWAI_ALERT_BUS_OFF | TWAI_ALERT_BUS_RECOVERED | TWAI_ALERT_RX_QUEUE_FULL;
                        twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
                        twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();
                        if (twai_driver_install(&g_config, &t_config, &f_config) == ESP_OK) {
                            twai_start();
                        }
                    }

                    if (mtx) xSemaphoreGive(mtx);
                    s_bus_off_or_recovering_start_ms = now_ms;
                } else {
                    ESP_LOGW(TAG, "Timed out waiting for TWAI mutex during BUS_OFF recovery");
                }
            } else if (twai_status.state == TWAI_STATE_STOPPED) {
                ESP_LOGI(TAG, "TWAI controller STOPPED. Starting controller...");
                rtc_crash_step_label(1034, "twai_stopped");
                SemaphoreHandle_t mtx = get_or_create_twai_mutex();
                if (!mtx || xSemaphoreTake(mtx, pdMS_TO_TICKS(500)) == pdTRUE) {
                    twai_clear_transmit_queue();
                    twai_start();
                    if (mtx) xSemaphoreGive(mtx);
                    s_bus_off_or_recovering_start_ms = 0;
                } else {
                    ESP_LOGW(TAG, "Timed out waiting for TWAI mutex during STOPPED recovery");
                }
            } else if (twai_status.state == TWAI_STATE_RECOVERING) {
                if (s_bus_off_or_recovering_start_ms == 0) {
                    s_bus_off_or_recovering_start_ms = now_ms;
                }
                // If hardware is stuck in RECOVERING for > 3000ms (e.g. bench test, dominant fault),
                // reinstall hardware driver cleanly without MCU reset.
                if (now_ms - s_bus_off_or_recovering_start_ms > 3000) {
                    ESP_LOGW(TAG, "TWAI stuck in RECOVERING state (>3000ms). Reinstalling driver without MCU reset...");
                    rtc_crash_step_label(1035, "twai_recovering");
                    SemaphoreHandle_t mtx = get_or_create_twai_mutex();
                    if (!mtx || xSemaphoreTake(mtx, pdMS_TO_TICKS(500)) == pdTRUE) {
                        twai_clear_transmit_queue();
                        twai_stop();
                        twai_driver_uninstall();

                        twai_mode_t cur_mode = g_twai_requested_mode.load();
                        twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, cur_mode);
                        g_config.rx_queue_len = 128;
                        g_config.tx_queue_len = 64;
                        g_config.alerts_enabled = TWAI_ALERT_BUS_OFF | TWAI_ALERT_BUS_RECOVERED | TWAI_ALERT_RX_QUEUE_FULL;
                        twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
                        twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

                        esp_err_t err = twai_driver_install(&g_config, &t_config, &f_config);
                        if (err == ESP_OK) {
                            twai_start();
                            ESP_LOGI(TAG, "TWAI driver re-installed and running after recovery timeout");
                        } else {
                            ESP_LOGE(TAG, "TWAI driver reinstall failed (%s)", esp_err_to_name(err));
                        }

                        if (mtx) xSemaphoreGive(mtx);
                        s_bus_off_or_recovering_start_ms = 0;
                    } else {
                        ESP_LOGW(TAG, "Timed out waiting for TWAI mutex during RECOVERING reinstall");
                    }
                }
            } else if (twai_status.state == TWAI_STATE_RUNNING) {
                s_bus_off_or_recovering_start_ms = 0;
                if (twai_status.tx_error_counter >= 128 && twai_status.msgs_to_tx > 0 && !remote_climate_is_active()) {
                    uint32_t last_rx0 = s_last_bus_rx_ms[CAN_BUS_0].load(std::memory_order_relaxed);
                    if (last_rx0 == 0 || (now_ms - last_rx0) > 2000) {
                        SemaphoreHandle_t mtx = get_or_create_twai_mutex();
                        if (!mtx || xSemaphoreTake(mtx, pdMS_TO_TICKS(20)) == pdTRUE) {
                            twai_clear_transmit_queue();
                            if (mtx) xSemaphoreGive(mtx);
                        }
                    }
                }
            }
        } else {
            // Driver not running or in uninstalled/invalid state
            static uint32_t s_last_reinstall_attempt_ms = 0;
            if (now_ms - s_last_reinstall_attempt_ms > 1000) {
                s_last_reinstall_attempt_ms = now_ms;
                ESP_LOGW(TAG, "TWAI driver not running or not installed! Attempting reinstall...");
                rtc_crash_step_label(1036, "twai_reinstall");
                SemaphoreHandle_t mtx = get_or_create_twai_mutex();
                if (!mtx || xSemaphoreTake(mtx, pdMS_TO_TICKS(500)) == pdTRUE) {
                    twai_clear_transmit_queue();
                    twai_stop();
                    twai_driver_uninstall();

                    twai_mode_t cur_mode = g_twai_requested_mode.load();
                    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, cur_mode);
                    g_config.rx_queue_len = 128;
                    g_config.tx_queue_len = 64;
                    g_config.alerts_enabled = TWAI_ALERT_BUS_OFF | TWAI_ALERT_BUS_RECOVERED | TWAI_ALERT_RX_QUEUE_FULL;
                    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
                    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

                    esp_err_t err = twai_driver_install(&g_config, &t_config, &f_config);
                    if (err == ESP_OK) {
                        twai_start();
                        ESP_LOGI(TAG, "TWAI driver re-installed and running after invalid state recovery");
                    } else {
                        ESP_LOGE(TAG, "TWAI driver reinstall failed (%s)", esp_err_to_name(err));
                    }

                    if (mtx) xSemaphoreGive(mtx);
                } else {
                    ESP_LOGW(TAG, "Timed out waiting for TWAI mutex during invalid-state reinstall");
                }
            }
        }
            } // end throttled TWAI status poll
        } // end use_onchip_twai

        if (reconfig_req && (!any_mcp_can || mcp_reconfig_done) && (!use_onchip_twai || twai_reconfig_done)) {
            g_twai_reconfig_pending.store(false);
            mcp_reconfig_done = false;
            twai_reconfig_done = false;
        }

        auto normalize_twai_rx = [](twai_message_t& m) {
            if (m.data_length_code > 8) m.data_length_code = 8;
            if (m.data_length_code < 8) {
                memset(&m.data[m.data_length_code], 0, 8 - m.data_length_code);
            }
        };

        bool has_frame = false;
        bool from_physical_bus = false;
        can_bus_t frame_bus = CAN_BUS_0;
        can_fd_frame_t rx_fd_msg = {};
        const bool was_standby_before_poll = can_engine_is_in_standby();

        // Poll physical buses fairly (round-robin start bus across MCP2518FD and on-chip TWAI)
        const bool trace_poll_rtc = can_idle_standby || was_standby_before_poll || (consecutive_rx_frames == 0);
        can_bus_t order[2] = { prefer_bus1 ? CAN_BUS_1 : CAN_BUS_0, prefer_bus1 ? CAN_BUS_0 : CAN_BUS_1 };
        prefer_bus1 = !prefer_bus1;
        for (int i = 0; i < 2 && !has_frame; i++) {
            can_bus_t b = order[i];
            if (dual_can_is_available(b)) {
                if (trace_poll_rtc) {
                    rtc_crash_step_label(1040, b == CAN_BUS_1 ? "poll_rx_b1" : "poll_rx_b0");
                    did_slow_step = true;
                }
                if (dual_can_poll_receive(b, &rx_fd_msg) == ESP_OK) {
                    has_frame = true;
                    from_physical_bus = true;
                    frame_bus = b;
                    can_fd_to_twai(&rx_fd_msg, &rx_msg);
                }
            } else if (b == CAN_BUS_0 && use_onchip_twai) {
                if (trace_poll_rtc) {
                    rtc_crash_step_label(1040, "poll_twai");
                    did_slow_step = true;
                }
                if (twai_receive(&rx_msg, 0) == ESP_OK) {
                    normalize_twai_rx(rx_msg);
                    has_frame = true;
                    from_physical_bus = true;
                    frame_bus = CAN_BUS_0;
                    can_twai_to_fd(&rx_msg, CAN_BUS_0, &rx_fd_msg);
                }
            }
        }

        // Reconcile if dual_can_poll_receive woke hardware on a WUP edge without returning a complete frame yet
        if (!has_frame && was_standby_before_poll && !can_engine_is_in_standby()) {
            can_idle_standby = false;
            rtc_crash_step_label(1050, "frame_wake");
            rtc_crash_record_event("can_standby_wake_wup");
            did_slow_step = true;
            can_engine_wake_from_standby();
            power_mgr_request_active(15000U);
        }

        InjectedCanFrame injected = {};
        LogicalBus frame_remote_bus = LogicalBus::NONE;
        if (!has_frame && s_can_inject_queue && xQueueReceive(s_can_inject_queue, &injected, 0) == pdTRUE) {
            rx_msg = injected.msg;
            normalize_twai_rx(rx_msg);
            has_frame = true;
            from_physical_bus = false;
            frame_remote_bus = injected.remote_bus;
            frame_bus = (injected.bus == CAN_BUS_1) ? CAN_BUS_1 : CAN_BUS_0;
            can_twai_to_fd(&rx_msg, frame_bus, &rx_fd_msg);
        }

        if (!has_frame) {
            if (use_onchip_twai) {
                if (trace_poll_rtc) {
                    rtc_crash_step_label(1041, "twai_wait");
                    did_slow_step = true;
                }
                const uint32_t standby_wait_ms = g_mitm_bridge_enabled.load(std::memory_order_relaxed) ? 10U : 20U;
                TickType_t wait_ticks = can_idle_standby
                    ? pdMS_TO_TICKS(standby_wait_ms)
                    : (any_mcp_can ? pdMS_TO_TICKS(1) : pdMS_TO_TICKS(2));
                if (twai_receive(&rx_msg, wait_ticks) == ESP_OK) {
                    normalize_twai_rx(rx_msg);
                    has_frame = true;
                    from_physical_bus = true;
                    frame_bus = CAN_BUS_0;
                    can_twai_to_fd(&rx_msg, CAN_BUS_0, &rx_fd_msg);
                }
            } else {
                if (trace_poll_rtc) {
                    rtc_crash_step_label(1042, "notify_wait");
                    did_slow_step = true;
                }
                TickType_t wait_ticks = can_idle_standby ? pdMS_TO_TICKS(50) : pdMS_TO_TICKS(1);
                ulTaskNotifyTake(pdTRUE, wait_ticks);
            }
        }

        if (has_frame) {
            // Remote BLE relay RX_BATCH frame path: isolated from local physical CAN_BUS_0/1
            if (frame_remote_bus != LogicalBus::NONE) {
                can_engine_record_active_id(rx_msg.identifier);
                if (!rx_msg.rtr) {
                    uint8_t prev_data[8] = {0};
                    uint8_t prev_dlc = 0;
                    const bool has_prev = exchange_cached_can_frame(
                        CAN_PORT_UNASSIGNED, rx_msg.identifier, rx_msg.data, rx_msg.data_length_code,
                        prev_data, &prev_dlc);

                    if (mqtt_mgr_is_monitored_id(rx_msg.identifier)) {
                        const uint8_t dlc = rx_msg.data_length_code > 8 ? 8 : rx_msg.data_length_code;
                        auto& track = s_mqtt_can_track[rx_msg.identifier];
                        const bool changed_from_pub = !track.has_published ||
                            track.last_pub_dlc != dlc ||
                            memcmp(track.last_pub_data, rx_msg.data, dlc) != 0;
                        if (changed_from_pub) {
                            if (!track.has_published || (now_ms - track.last_pub_ms >= 250)) {
                                if (mqtt_mgr_publish_can_state(rx_msg.identifier, rx_msg.data, dlc)) {
                                    memcpy(track.last_pub_data, rx_msg.data, dlc);
                                    track.last_pub_dlc = dlc;
                                    track.last_pub_ms = now_ms;
                                    track.has_published = true;
                                    track.dirty = false;
                                } else {
                                    memcpy(track.pending_data, rx_msg.data, dlc);
                                    track.pending_dlc = dlc;
                                    track.dirty = true;
                                }
                            } else {
                                memcpy(track.pending_data, rx_msg.data, dlc);
                                track.pending_dlc = dlc;
                                track.dirty = true;
                            }
                        } else {
                            track.dirty = false;
                        }
                    }

                    if (are_automations_active()) {
                        if (g_automations_gen.load(std::memory_order_acquire) != auto_gen) {
                            refresh_watched_auto_ids();
                        }
                        if (watched_auto_ids.find(rx_msg.identifier) != watched_auto_ids.end()) {
                            std::vector<FiredRuleEvent> fired_events;
                            {
                                std::lock_guard<std::mutex> lock(g_automations_mutex);
                                for (auto& rule : global_automations) {
                                    if (!rule.enabled) continue;
                                    for (const auto& cond : rule.conditions) {
                                        tick_sustained_condition_tree(cond, rx_msg.identifier);
                                    }
                                    tick_sustained_conditions_in_steps(rule.actions, rx_msg.identifier);

                                    const bool rule_running = (rule.is_running && rule.is_running->load());
                                    for (const auto& trig : rule.triggers) {
                                        if ((trig.type == "can_rx" || trig.type == "byte_transition") &&
                                            trig.can_id == rx_msg.identifier &&
                                            trig.bus == CAN_PORT_UNASSIGNED &&
                                            trigger_matches_logical_rx_bus(trig, frame_remote_bus)) {
                                            if (trig.for_ms > 0 && trig.click_count <= 1) {
                                                update_sustained_trigger_state(
                                                    trig, is_can_target_match(rx_msg.data, rx_msg.data_length_code, trig), now_ms);
                                                continue;
                                            }
                                            if (rule_running) continue;
                                            if (is_trigger_match(rx_msg.data, rx_msg.data_length_code,
                                                                 has_prev ? prev_data : nullptr, prev_dlc, trig)) {
                                                handle_trigger_press_edge(rule, trig, now_ms, "Remote CAN automation", &fired_events);
                                            }
                                        }
                                    }
                                }
                            }
                            dispatch_fired_rule_events(fired_events);
                        }
                    }

                    if (frame_remote_bus == LogicalBus::I_CAN && !rx_msg.extd && !rx_msg.rtr &&
                        rx_msg.identifier == 0x39BU) {
                        remote_climate_observe_remote_ican(&rx_msg);
                    }
                    decode_remote_can_frame_entities(rx_msg.identifier, rx_msg.data, rx_msg.data_length_code, frame_remote_bus);
                }
                continue;
            }

            // Wake transceivers & MCP2518FD immediately on first received frame before MITM/automations run
            // (fast-path inline check keeps the 4000+ fps driving loop free of extra timer calls).
            s_last_can_activity_ms.store(now64_ms, std::memory_order_release);
            if (was_standby_before_poll || can_engine_is_in_standby()) {
                can_idle_standby = false;
                rtc_crash_step_label(1050, "frame_wake");
                rtc_crash_record_event("can_standby_wake_rx");
                did_slow_step = true;
                can_engine_wake_from_standby();
                power_mgr_request_active(15000U);
            }
            // RTC slow memory is very slow to write; sample crash breadcrumbs every 64th frame instead of every frame.
            static uint32_t s_rtc_sample_seq = 0;
            const bool rtc_sample = ((s_rtc_sample_seq++ & 0x3F) == 0);
            if (frame_bus == CAN_BUS_1) {
                s_multi_bus_active.store(true, std::memory_order_relaxed);
            }
            consecutive_rx_frames++;
            if (consecutive_rx_frames >= 256 || (esp_timer_get_time() - burst_start_us) >= 50000) {
                vTaskDelay(1);
                consecutive_rx_frames = 0;
                burst_start_us = esp_timer_get_time();
            }
            s_last_can_frame_ms = now_ms;
            if (from_physical_bus) {
                s_last_can_rx_ms.store(now_ms, std::memory_order_relaxed);
                if (frame_bus < CAN_BUS_COUNT) {
                    s_last_bus_rx_ms[frame_bus].store(now_ms, std::memory_order_relaxed);
                    can_engine_record_bus_probe_id(frame_bus, rx_msg.identifier, now_ms);
                }
            }
            s_can_led_idle_cleared = false;
            board_led_can_activity();
            can_engine_record_active_id(rx_msg.identifier);

            if (rtc_sample) rtc_crash_record(rx_msg.identifier, rx_msg.data_length_code, rx_msg.data, 1, "rx_decode");
            precondition_can_rx_hook(&rx_msg, frame_bus);
            if (rx_msg.identifier == 0x0A82AA03U && rx_msg.data_length_code >= 2 &&
                frame_bus == can_get_mitm_vehicle_bus()) {
                uint8_t precon_masked = rx_msg.data[1] & 0x1FU;
                const char* state_lbl = nullptr;
                if (precon_masked == 0x01U) {
                    state_lbl = "Preconditioning Off / Idle";
                } else if (precon_masked == 0x05U) {
                    state_lbl = "Preconditioning Starting / Handshake";
                } else if (precon_masked == 0x15U) {
                    state_lbl = "Preconditioning Active / Heating Running";
                }
                static const char* s_last_i6_precon_state = nullptr;
                if (state_lbl && state_lbl != s_last_i6_precon_state) {
                    s_last_i6_precon_state = state_lbl;
                    emit_live_entity_state_throttled("battery_preconditioning_state", state_lbl, now_ms, 100);
                }
            }

            if (rtc_sample) s_rtc_crash.step_marker = 3;
            hud_nav_rx(&rx_msg, frame_bus);
            remote_climate_rx_hook(&rx_msg, frame_bus);

            // Dual-CAN MITM bridge: forward physical bus frames across CAN_BUS_0 <-> CAN_BUS_1
            // (supports both Dual-MCP2518FD and Hybrid TWAI <-> MCP2518FD)
            if (from_physical_bus &&
                g_mitm_bridge_enabled.load(std::memory_order_relaxed) &&
                can_engine_can_enable_mitm() &&
                !g_sniffer_mode.load(std::memory_order_relaxed) &&
                (!use_onchip_twai || g_twai_requested_mode.load(std::memory_order_relaxed) != TWAI_MODE_LISTEN_ONLY) &&
                can_bus_is_available(CAN_BUS_0) &&
                can_bus_is_available(CAN_BUS_1)) {
                can_bus_t dst_bus = (frame_bus == CAN_BUS_0) ? CAN_BUS_1 : CAN_BUS_0;
                twai_message_t fwd_msg = rx_msg;
                fwd_result_t pre_res = precondition_fwd_hook(&fwd_msg, dst_bus);
                fwd_result_t hud_res = (pre_res != FWD_BLOCK) ? hud_nav_fwd(&fwd_msg, dst_bus) : FWD_BLOCK;
                fwd_result_t rc_res = (pre_res != FWD_BLOCK && hud_res != FWD_BLOCK)
                                          ? remote_climate_fwd_hook(&fwd_msg, dst_bus)
                                          : FWD_BLOCK;
                bool blocked_by_hsm = (pre_res == FWD_BLOCK || hud_res == FWD_BLOCK || rc_res == FWD_BLOCK);
                bool blocked_by_catalog = !blocked_by_hsm &&
                    g_has_mitm_rules.load(std::memory_order_acquire) &&
                    mitm_should_block_bridged_frame(rx_msg.identifier, static_cast<uint8_t>(frame_bus),
                                                    static_cast<uint8_t>(dst_bus), fwd_msg.data,
                                                    fwd_msg.data_length_code);
                if (!blocked_by_hsm && !blocked_by_catalog) {
                    can_fd_frame_t fwd_fd = rx_fd_msg;
                    fwd_fd.bus = static_cast<uint8_t>(dst_bus);
                    if (pre_res == FWD_MODIFIED || hud_res == FWD_MODIFIED || rc_res == FWD_MODIFIED) {
                        uint8_t copy_len = fwd_msg.data_length_code > 8 ? 8 : fwd_msg.data_length_code;
                        if (copy_len > 0) {
                            memcpy(fwd_fd.data, fwd_msg.data, copy_len);
                        }
                    }
                    if (rtc_sample || was_standby_before_poll) {
                        rtc_crash_step_label(1051, "mitm_fwd");
                    }
                    esp_err_t fwd_tx_err = can_send_fd(dst_bus, &fwd_fd, pdMS_TO_TICKS(1));
                    if (fwd_tx_err != ESP_OK) {
                        static uint32_t s_mitm_tx_drop_count = 0;
                        static uint32_t s_mitm_tx_drop_log_ms = 0;
                        s_mitm_tx_drop_count++;
                        if (s_mitm_tx_drop_log_ms == 0 || (now_ms - s_mitm_tx_drop_log_ms) >= 2000) {
                            s_mitm_tx_drop_log_ms = now_ms;
                            ESP_LOGW(TAG, "MITM bridge TX drop on CAN%d (ID 0x%03lX, err=%s, total_drops=%lu)",
                                     (int)dst_bus, (unsigned long)fwd_fd.identifier,
                                     esp_err_to_name(fwd_tx_err), (unsigned long)s_mitm_tx_drop_count);
                        }
                    }
                }
            }

            if (rtc_sample) s_rtc_crash.step_marker = 4;
            uds_engine_on_can_rx(&rx_msg, frame_bus, from_physical_bus);

            // Stream raw frame to connected SavvyCAN/GVRET client with bus metadata
            if (rtc_sample) s_rtc_crash.step_marker = 6;
            gvret_enqueue_fd_frame(&rx_fd_msg);

            if (rx_msg.rtr) {
                if (rtc_sample) rtc_crash_step_label(999, "rtr_done");
                continue;
            }

            // 1. Exchange previous & current state cache in a single lock/lookup
            if (rtc_sample) s_rtc_crash.step_marker = 7;
            uint8_t prev_data[8] = {0};
            uint8_t prev_dlc = 0;
            bool has_prev = exchange_cached_can_frame(static_cast<uint8_t>(frame_bus), rx_msg.identifier, rx_msg.data, rx_msg.data_length_code, prev_data, &prev_dlc);

            // Helper: Mask out rolling counter and checksum bytes during MQTT change detection
            auto get_can_comparison_mask = [](uint32_t can_id, uint8_t mask_out[8]) {
                memset(mask_out, 0xFF, 8);
                switch (can_id) {
                    // Hyundai/Kia/Genesis E-GMP & Gen5W frames with alive counter and/or CRC in Byte 7:
                    case 0x0A2: // Wheel speeds
                    case 0x130: // Steering angle
                    case 0x152: // BMS Battery telemetry
                    case 0x1AC: // Cluster speed and info
                    case 0x2AD: // Throttle & brake pedal
                    case 0x30E: // VCMS Live EV Charging Power (Byte 7 is rolling counter)
                    case 0x31B: // Climate blower fan & airflow
                    case 0x476: // Center console & camera switch panel
                    case 0x448: // Steering wheel media & cruise controls
                    case 0x4CE: // Head unit media & cluster popup
                        mask_out[7] = 0x00;
                        break;
                    case 0x226: // Shifter / Gear status + CLU_AVGFCU efficiency unit in D8:0x03
                        mask_out[7] = 0x03;
                        break;
                    // E-GMP AUTOSAR frames carrying CRC16 + alive counter in Bytes 0-2 (D1-D3):
                    case 0x151: // BMS_10_100ms_1 (AC/DC limits, V2L min limit)
                    case 0x2AB: // VCU_04_100ms_1 (Departure 1 & 2 schedules in D4-D8)
                    case 0x2FB: // BMS_02_100ms_1 (cell min/max voltages in D7-D8)
                    case 0x2FF: // EV Trip & Accumulated Average Efficiency (D4-D7)
                    case 0x30B: // VCMS_02_100ms_1 (charge type / plug state)
                    case 0x321: // VCMS_03_100ms_1 (scheduled departure / SoC)
                    case 0x326: // BMS_06_100ms_1 (charging active flag in D5)
                    case 0x380: // DATC cabin target temperatures (D4/D5 Driver, D6/D7 Passenger)
                    case 0x3A1: // TPMS_01_200ms_1 (wheel warnings D4, 4-wheel PSI D5-D8)
                        mask_out[0] = 0x00;
                        mask_out[1] = 0x00;
                        mask_out[2] = 0x00;
                        break;
                    // E-GMP Head-Unit clock frames carry a 1 Hz seconds counter in Byte 3 (D4):
                    // masking D4 prevents 1 Hz MQTT raw-frame spam while still publishing on minute/date/status changes.
                    case 0x4EB: // EV_HU_GW_P_05_C (Day of Week D1, Hour D2, Min D3, Sec D4, Valid D5)
                    case 0x4F0: // HU_CLOCK_PE_02 (Status/Sync D1, Hour D2, Min D3, Sec D4, Month/Yr/Day D5-D7, AM/PM D8)
                        mask_out[3] = 0x00;
                        break;
                    default:
                        break;
                }
            };

            auto has_masked_can_data_changed = [&](uint32_t can_id, const uint8_t* prev, const uint8_t* curr, size_t len) -> bool {
                if (!prev) return true;
                uint8_t mask[8];
                get_can_comparison_mask(can_id, mask);
                for (size_t i = 0; i < len && i < 8; i++) {
                    if ((prev[i] & mask[i]) != (curr[i] & mask[i])) {
                        return true;
                    }
                }
                return false;
            };

            // Publish state change to MQTT if this CAN ID is monitored and actual payload data changed
            if (mqtt_mgr_is_monitored_id(rx_msg.identifier) &&
                !is_svm_standby_sentinel_frame(rx_msg.identifier, rx_msg.data, rx_msg.data_length_code)) {
                bool allow_mqtt_pub = true;
                if (!can_is_mitm_bridge_active() && is_multi_bus_active()) {
                    bool cat_has_bus0 = false;
                    bool cat_has_bus1 = false;
                    {
                        std::lock_guard<std::mutex> lock(g_catalog_mutex);
                        cat_has_bus0 = (catalog_by_can_id.find(make_bus_can_key(CAN_BUS_0, rx_msg.identifier)) != catalog_by_can_id.end());
                        cat_has_bus1 = (catalog_by_can_id.find(make_bus_can_key(CAN_BUS_1, rx_msg.identifier)) != catalog_by_can_id.end());
                    }
                    if (frame_bus == CAN_BUS_0 && cat_has_bus1 && !cat_has_bus0) {
                        allow_mqtt_pub = false;
                    } else if (frame_bus != CAN_BUS_0) {
                        if (cat_has_bus0 && !cat_has_bus1) {
                            allow_mqtt_pub = false;
                        } else if (!cat_has_bus1 && has_cached_can_frame_on_bus(CAN_BUS_0, rx_msg.identifier)) {
                            allow_mqtt_pub = false;
                        }
                    }
                }
                if (allow_mqtt_pub) {
                    auto& track = s_mqtt_can_track[rx_msg.identifier];
                    const uint8_t dlc = rx_msg.data_length_code > 8 ? 8 : rx_msg.data_length_code;
                    const bool changed_from_pub = !track.has_published ||
                        track.last_pub_dlc != dlc ||
                        has_masked_can_data_changed(rx_msg.identifier, track.last_pub_data, rx_msg.data, dlc);
                    if (changed_from_pub) {
                        // E-GMP AUTOSAR frames carry CRC/alive counters in D1-D3 (not just D8), so unmasked
                        // IDs change every frame. Rate-limit everything except discrete button/stalk events.
                        const uint32_t id = rx_msg.identifier;
                        const bool is_instant_event = (
                            id == 0x1CF || id == 0x3C1 || id == 0x448 || id == 0x474 ||
                            id == 0x47F || id == 0x651 || id == 0x652
                        );
                        if (is_instant_event || !track.has_published || (now_ms - track.last_pub_ms >= 250)) {
                            if (mqtt_mgr_publish_can_state(rx_msg.identifier, rx_msg.data, dlc)) {
                                memcpy(track.last_pub_data, rx_msg.data, dlc);
                                track.last_pub_dlc = dlc;
                                track.last_pub_ms = now_ms;
                                track.has_published = true;
                                track.dirty = false;
                            } else {
                                memcpy(track.pending_data, rx_msg.data, dlc);
                                track.pending_dlc = dlc;
                                track.dirty = true;
                            }
                        } else {
                            memcpy(track.pending_data, rx_msg.data, dlc);
                            track.pending_dlc = dlc;
                            track.dirty = true;
                        }
                    } else {
                        track.dirty = false;
                    }
                }
            }

            // 2. Evaluate automations if globally enabled and CAN ID is referenced by a trigger
            if (are_automations_active()) {
                if (g_automations_gen.load(std::memory_order_acquire) != auto_gen) {
                    refresh_watched_auto_ids();
                }
                if (watched_auto_ids.find(rx_msg.identifier) != watched_auto_ids.end()) {
                    std::vector<FiredRuleEvent> fired_events;
                    {
                        std::lock_guard<std::mutex> lock(g_automations_mutex);
                        for (auto& rule : global_automations) {
                            if (!rule.enabled) continue;

                            for (const auto& cond : rule.conditions) {
                                tick_sustained_condition_tree(cond, rx_msg.identifier);
                            }
                            tick_sustained_conditions_in_steps(rule.actions, rx_msg.identifier);

                            const bool rule_running = (rule.is_running && rule.is_running->load());

                            for (const auto& trig : rule.triggers) {
                                if ((trig.type == "can_rx" || trig.type == "byte_transition") && trig.can_id == rx_msg.identifier) {
                                    if (trig.bus >= CAN_BUS_COUNT || trig.bus != static_cast<uint8_t>(frame_bus)) {
                                        continue;
                                    }
                                    if (trig.for_ms > 0 && trig.click_count <= 1) {
                                        update_sustained_trigger_state(trig, is_can_target_match(rx_msg.data, rx_msg.data_length_code, trig), now_ms);
                                        continue;
                                    }
                                    if (rule_running) continue;
                                    if (is_trigger_match(rx_msg.data, rx_msg.data_length_code, has_prev ? prev_data : nullptr, prev_dlc, trig)) {
                                        handle_trigger_press_edge(rule, trig, now_ms, "CAN automation", &fired_events);
                                    }
                                }
                            }
                        }
                    }
                    dispatch_fired_rule_events(fired_events);
                }
            }

            decode_can_frame_entities(rx_msg.identifier, rx_msg.data, rx_msg.data_length_code, static_cast<uint8_t>(frame_bus));
            if (rtc_sample) rtc_crash_step_label(900, "frame_done");
        } else {
            consecutive_rx_frames = 0;
            burst_start_us = esp_timer_get_time();
            // Cleanly extinguish yellow CAN activity LED once when bus becomes idle (>200ms)
            if (!s_can_led_idle_cleared && s_last_can_frame_ms > 0 && (now_ms - s_last_can_frame_ms > 200)) {
                s_can_led_idle_cleared = true;
                board_led_can_set(false);
            }
        }
        static uint32_t s_last_rtc_periodic_sync_ms = 0;
        const bool rtc_frames_dirty = (s_last_can_frame_ms != last_rtc_saved_frame_ms);
        const uint32_t rtc_sync_interval_ms = rtc_frames_dirty ? 5000U : 60000U;
        if (now_ms - s_last_rtc_periodic_sync_ms >= rtc_sync_interval_ms) {
            s_last_rtc_periodic_sync_ms = now_ms;
            last_rtc_saved_frame_ms = s_last_can_frame_ms;
            rtc_crash_step_label(1060, "rtc_save");
            did_slow_step = true;
            rtc_can_state_save();
        }
        static uint32_t s_last_precon_tick_ms = 0;
        const uint32_t precon_interval_ms = can_idle_standby ? 250U : 40U;
        if (now_ms - s_last_precon_tick_ms >= precon_interval_ms) {
            s_last_precon_tick_ms = now_ms;
            rtc_crash_step_label(1070, "precon_tick");
            did_slow_step = true;
            precondition_tick();
            const char* precon_opt = precondition_get_active_option_label();
            static const char* s_last_precon_opt = nullptr;
            if (precon_opt && precon_opt != s_last_precon_opt) {
                s_last_precon_opt = precon_opt;
                emit_live_entity_state_throttled("battery_preconditioning", precon_opt, now_ms, 0);
            }
        }

        static uint32_t s_last_mqtt_flush_ms = 0;
        const uint32_t mqtt_flush_interval_ms = can_idle_standby ? 250U : 50U;
        if (now_ms - s_last_mqtt_flush_ms >= mqtt_flush_interval_ms) {
            s_last_mqtt_flush_ms = now_ms;
            rtc_crash_step_label(1080, "mqtt_flush");
            did_slow_step = true;
            if (mqtt_mgr_is_connected()) {
                for (auto& kv : s_mqtt_can_track) {
                    auto& track = kv.second;
                    if (track.dirty && (!track.has_published || (now_ms - track.last_pub_ms >= 250))) {
                        if (mqtt_mgr_publish_can_state(kv.first, track.pending_data, track.pending_dlc)) {
                            memcpy(track.last_pub_data, track.pending_data, track.pending_dlc);
                            track.last_pub_dlc = track.pending_dlc;
                            track.last_pub_ms = now_ms;
                            track.has_published = true;
                            track.dirty = false;
                        }
                    }
                }
            }
            flush_pending_live_entity_states(now_ms);
        }

        static uint32_t s_last_hud_tick_ms = 0;
        uint32_t now_hud_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
        const uint32_t hud_interval_ms = can_idle_standby ? 250U : 100U;
        if (now_hud_ms - s_last_hud_tick_ms >= hud_interval_ms) {
            s_last_hud_tick_ms = now_hud_ms;
            rtc_crash_step_label(1090, "hud_tick");
            did_slow_step = true;
            hud_nav_tick_100ms();
        }
        if (did_slow_step) {
            rtc_crash_step_label(1099, "loop_done");
        }
    }
}

void can_tx_task(void* arg) {
    CanBurstCmd* cmd = nullptr;
    ESP_LOGI(TAG, "CAN TX task running");

    while (true) {
        if (power_mgr_is_restarting()) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        if (!tx_command_queue) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        if (xQueueReceive(tx_command_queue, &cmd, pdMS_TO_TICKS(1000)) == pdTRUE && cmd) {
            if (cmd->async) {
                if (s_active_async_tasks.load() >= MAX_CONCURRENT_ASYNC_TASKS) {
                    ESP_LOGW(TAG, "Dropping async action burst: max concurrent tasks (%d) reached", MAX_CONCURRENT_ASYNC_TASKS);
                    if (cmd->trace_session) {
                        automation_traces_commit(cmd->trace_session, TraceOutcome::FAILED, trace_now_uptime_ms(),
                                                 "Dropped: max concurrent async tasks reached");
                    }
                    if (cmd->rule_is_running) {
                        cmd->rule_is_running->store(false, std::memory_order_release);
                    }
                    delete cmd;
                    continue;
                }
                s_active_async_tasks.fetch_add(1);
                BaseType_t res = xTaskCreate(execute_can_burst_async_task, "can_tx_async", 6144, cmd, 3, NULL);
                if (res != pdPASS) {
                    ESP_LOGE(TAG, "Failed to create can_tx_async task (out of memory?)");
                    s_active_async_tasks.fetch_sub(1);
                    if (cmd->trace_session) {
                        automation_traces_commit(cmd->trace_session, TraceOutcome::FAILED, trace_now_uptime_ms(),
                                                 "Failed to spawn async task (low internal heap)");
                    }
                    if (cmd->rule_is_running) {
                        cmd->rule_is_running->store(false, std::memory_order_release);
                    }
                    delete cmd;
                }
            } else {
                EvalContext ctx;
                ctx.firing_trigger_id = cmd->trigger_id.c_str();
                ctx.trace_session = cmd->trace_session;
                if (!cmd->inline_steps.empty()) {
                    execute_can_burst_ctx(cmd->can_id, cmd->inline_steps, cmd->delay_ms, ctx, 0);
                }
                if (cmd->trace_session) {
                    automation_traces_commit(cmd->trace_session, TraceOutcome::COMPLETED, trace_now_uptime_ms());
                }
                if (cmd->rule_is_running) {
                    cmd->rule_is_running->store(false, std::memory_order_release);
                }
                delete cmd;
            }
        }
    }
}

void time_scheduler_task(void* arg) {
    s_time_sched_task_handle.store(xTaskGetCurrentTaskHandle(), std::memory_order_release);
    ESP_LOGI(TAG, "Time scheduler task running");
    int last_checked_min = -1;
    uint32_t next_wait_ms = 50U;

    while (true) {
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(next_wait_ms));
        persistent_settings_flush(false);

        uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
        bool has_pending_multi = false;
        bool has_active_sustained = false;

        // 1. Evaluate multi-press click windows and sustained-duration conditions/triggers (works 100% offline before NTP sync)
        if (are_automations_active()) {
            std::vector<FiredRuleEvent> fired_events;
            {
                std::lock_guard<std::mutex> lock(g_automations_mutex);
                for (auto& rule : global_automations) {
                    if (!rule.enabled) continue;

                    for (const auto& cond : rule.conditions) {
                        tick_sustained_condition_tree(cond);
                    }
                    tick_sustained_conditions_in_steps(rule.actions);

                    if (rule.is_running && rule.is_running->load()) continue;

                    for (const auto& trig : rule.triggers) {
                        if (trig.multi_click) {
                            bool ready_multi = false;
                            {
                                std::lock_guard<std::mutex> lk(trig.multi_click->mtx);
                                if (trig.multi_click->pending) {
                                    if (now_ms - trig.multi_click->last_press_ms >= MULTI_CLICK_WINDOW_MS) {
                                        const uint8_t target_clicks = trig.click_count >= 1 ? trig.click_count : 1;
                                        ready_multi = (trig.multi_click->count == target_clicks);
                                        trig.multi_click->pending = false;
                                        trig.multi_click->count = 0;
                                    } else {
                                        has_pending_multi = true;
                                    }
                                }
                            }
                            if (ready_multi) {
                                try_fire_rule_trigger(rule, trig, now_ms, "Multi-press trigger", &fired_events);
                            }
                        }

                        if (trig.for_ms == 0 || !trig.sustained || trig.click_count > 1) continue;
                        if (trig.type == "ble_button" || trig.type == "time_schedule") continue;

                        bool now_true = evaluate_trigger_state_now(trig, now_ms);
                        bool ready = false;
                        {
                            std::lock_guard<std::mutex> lk(trig.sustained->mtx);
                            if (!now_true) {
                                trig.sustained->active = false;
                                trig.sustained->since_ms = 0;
                                trig.sustained->fired = false;
                            } else {
                                if (!trig.sustained->active) {
                                    trig.sustained->active = true;
                                    trig.sustained->since_ms = now_ms;
                                    trig.sustained->fired = false;
                                }
                                if (!trig.sustained->fired) {
                                    has_active_sustained = true;
                                    ready = (now_ms - trig.sustained->since_ms >= trig.for_ms);
                                }
                            }
                        }
                        if (ready && try_fire_rule_trigger(rule, trig, now_ms, "Sustained trigger", &fired_events)) {
                            std::lock_guard<std::mutex> lk(trig.sustained->mtx);
                            if (trig.sustained->active) {
                                trig.sustained->fired = true;
                            }
                        }
                    }
                }
            }
            dispatch_fired_rule_events(fired_events);
        }

        // Compute adaptive sleep interval (50 ms Active / multi-click, 250 ms active sustained/dirty NVS, 1000 ms idle Standby)
        if (power_mgr_get_tier() == POWER_TIER_ACTIVE || has_pending_multi) {
            next_wait_ms = 50U;
        } else if (has_active_sustained || persistent_settings_is_dirty()) {
            next_wait_ms = 250U;
        } else {
            next_wait_ms = 1000U;
        }

        // 2. Time-of-day schedules (requires synchronized clock)
        time_t now;
        time(&now);
        struct tm timeinfo;
        localtime_r(&now, &timeinfo);

        if (timeinfo.tm_year < (2024 - 1900)) {
            continue;
        }

        int cur_min = timeinfo.tm_hour * 60 + timeinfo.tm_min;
        if (cur_min == last_checked_min) {
            continue;
        }
        last_checked_min = cur_min;

        int cur_wday = timeinfo.tm_wday; // 0=Sun .. 6=Sat

        if (!are_automations_active()) {
            continue;
        }

        std::vector<FiredRuleEvent> sched_fired;
        {
            std::lock_guard<std::mutex> lock(g_automations_mutex);
            for (auto& rule : global_automations) {
                if (!rule.enabled) continue;
                if (rule.is_running && rule.is_running->load()) continue;

                for (const auto& trig : rule.triggers) {
                    if (trig.type == "time_schedule") {
                        if (trig.schedule_time_min == cur_min && (trig.weekdays_mask & (1 << cur_wday))) {
                            try_fire_rule_trigger(rule, trig, now_ms, "Time schedule", &sched_fired);
                        }
                    }
                }
            }
        }
        dispatch_fired_rule_events(sched_fired);
    }
}

void can_engine_on_device_event(const std::string& event_type, const std::string& detail_str, int8_t rssi) {
    if (!are_automations_active()) return;
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);

    std::vector<FiredRuleEvent> fired_events;
    {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        for (auto& rule : global_automations) {
            if (!rule.enabled) continue;
            if (rule.is_running && rule.is_running->load()) continue;

            for (const auto& trig : rule.triggers) {
                if (trig.type == "wifi" || trig.type == "wifi_event" || trig.type == "device_event") {
                    if (trig.for_ms > 0) continue; // Handled by sustained scheduler

                    bool event_match = false;
                    if (trig.wifi_event == event_type) {
                        event_match = true;
                    } else if (event_type == "wifi_connected" && (trig.wifi_event == "connected" || trig.wifi_event == "sta_connected")) {
                        event_match = true;
                    } else if (event_type == "wifi_disconnected" && (trig.wifi_event == "disconnected" || trig.wifi_event == "sta_disconnected")) {
                        event_match = true;
                    }

                    if (!event_match) continue;

                    // Match SSID if specified
                    if (!trig.ssid.empty() && (event_type == "wifi_connected" || event_type == "wifi_disconnected")) {
                        if (strcasecmp(trig.ssid.c_str(), detail_str.c_str()) != 0) {
                            continue;
                        }
                    }

                    // Match client MAC if specified
                    if (!trig.client_mac.empty() && (event_type == "ap_client_connected" || event_type == "ap_client_disconnected")) {
                        if (!mac_matches(trig.client_mac, detail_str)) {
                            continue;
                        }
                    }

                    // Match target RSSI if specified
                    if (trig.target_rssi != 0 && (event_type == "ap_client_connected" || event_type == "wifi_connected")) {
                        if (rssi < trig.target_rssi) {
                            continue;
                        }
                    }

                    try_fire_rule_trigger(rule, trig, now_ms, "Device/Wi-Fi event", &fired_events);
                }
            }
        }
    }
    dispatch_fired_rule_events(fired_events);
}

void can_engine_set_ble_learn_mode(bool active, uint32_t duration_ms) {
    if (!active) {
        s_ble_learn_until_ms.store(0);
        ESP_LOGI(TAG, "BLE button learn mode disabled");
        return;
    }
    uint32_t dur = (duration_ms > 0 && duration_ms <= 60000) ? duration_ms : 30000;
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    uint32_t until = now_ms + dur;
    if (until == 0) until = 1; // avoid 0 sentinel
    s_ble_learn_until_ms.store(until);
    ESP_LOGI(TAG, "BLE button learn mode enabled for %lu ms", (unsigned long)dur);
}

void can_engine_on_ble_event(const std::string& address, const std::string& button, const std::string& action, const std::string& combo, uint32_t hold_seconds) {
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    {
        std::lock_guard<std::mutex> lock(s_ble_mutex);
        if (s_ble_event_ring.size() < BLE_EVENT_RING_SIZE) {
            s_ble_event_ring.assign(BLE_EVENT_RING_SIZE, LastBleEvent{});
        }
        uint32_t next_seq = s_ble_event_seq.load(std::memory_order_relaxed) + 1;
        if (next_seq == 0) next_seq = 1; // avoid 0 sentinel on 32-bit wrap
        LastBleEvent& slot = s_ble_event_ring[s_ble_event_ring_head];
        slot.address = address;
        slot.button = button;
        slot.combo = combo;
        slot.action = action;
        slot.hold_seconds = hold_seconds;
        slot.timestamp_ms = now_ms;
        slot.seq = next_seq;
        s_ble_event_ring_head = (s_ble_event_ring_head + 1) % BLE_EVENT_RING_SIZE;
        if (s_ble_event_ring_count < BLE_EVENT_RING_SIZE) {
            s_ble_event_ring_count++;
        }
        s_ble_event_seq.store(next_seq, std::memory_order_release);
    }

    mqtt_mgr_publish_ble_button(address, button, action, combo, hold_seconds);

    if (!are_automations_active()) return;

    uint32_t learn_until = s_ble_learn_until_ms.load();
    if (learn_until != 0) {
        if ((int32_t)(learn_until - now_ms) > 0) {
            return;
        }
        s_ble_learn_until_ms.store(0);
    }

    const bool is_hold_tick = (action == "hold" || action.rfind("hold_", 0) == 0);
    bool should_beep = false;
    std::vector<FiredRuleEvent> fired_events;

    {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        for (auto& rule : global_automations) {
            if (!rule.enabled) continue;

            if (is_hold_tick && rule.hold_beep && !should_beep) {
                for (const auto& trig : rule.triggers) {
                    if ((trig.type == "ble_button" || trig.type == "ble_key" || trig.type == "ble") &&
                        strcasecmp(trig.ble_action.c_str(), "tap") != 0 &&
                        strcasecmp(trig.ble_action.c_str(), "release") != 0 &&
                        ble_button_matches(trig.ble_button, button, combo) &&
                        (trig.ble_device.empty() || mac_matches(trig.ble_device, address))) {
                        should_beep = true;
                        break;
                    }
                }
            }

            if (rule.is_running && rule.is_running->load()) continue;

            for (const auto& trig : rule.triggers) {
                if (trig.type == "ble_button" || trig.type == "ble_key" || trig.type == "ble") {
                    if (!ble_button_matches(trig.ble_button, button, combo)) {
                        continue;
                    }

                    const std::string& effective_ble_action =
                        (trig.click_count > 1 && (trig.ble_action.empty() || trig.ble_action == "any"))
                            ? std::string("press")
                            : trig.ble_action;

                    if (!ble_action_matches(effective_ble_action, action, hold_seconds)) {
                        continue;
                    }

                    // Match device address / MAC if specified
                    if (!trig.ble_device.empty()) {
                        if (!mac_matches(trig.ble_device, address)) {
                            continue;
                        }
                    }

                    handle_trigger_press_edge(rule, trig, now_ms, "BLE button event", &fired_events);
                }
            }
        }
    }

    dispatch_fired_rule_events(fired_events);
    if (should_beep) {
        beep_play(1);
    }
}

void can_engine_on_ble_device_event(const std::string& address, const std::string& event, int8_t rssi, const std::string& name, bool is_paak) {
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    {
        std::lock_guard<std::mutex> lock(s_ble_mutex);
        auto& info = s_ble_devices[address];
        info.address = address;
        if (!name.empty()) info.name = name;
        if (event == "connected" || event == "present" || event == "proximity") info.connected = true;
        else if (event == "disconnected" || event == "away") info.connected = false;
        if (rssi != 0) info.rssi = rssi;
        info.last_seen_ms = now_ms;
    }

    mqtt_mgr_publish_ble_device(address, event, rssi, name);

    if (!are_automations_active()) return;

    std::vector<FiredRuleEvent> fired_events;
    {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        for (auto& rule : global_automations) {
            if (!rule.enabled) continue;
            if (rule.is_running && rule.is_running->load()) continue;

            for (const auto& trig : rule.triggers) {
                const bool is_paak_trig = (trig.type == "paak" || trig.type == "ble_paak");
                const bool is_ble_dev_trig = (trig.type == "ble_device_event" || trig.type == "ble_device" || trig.type == "ble_presence");
                if ((is_paak_trig && is_paak) || is_ble_dev_trig) {
                    if (trig.for_ms > 0) continue; // Handled by sustained scheduler
                    // Match event: "connected", "disconnected", "proximity", "present", "away", "any"
                    if (!trig.ble_event.empty() && trig.ble_event != "any") {
                        bool event_matched = false;
                        if (strcasecmp(trig.ble_event.c_str(), event.c_str()) == 0) {
                            event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "present") == 0 ||
                                   strcasecmp(trig.ble_event.c_str(), "enter") == 0 ||
                                   strcasecmp(trig.ble_event.c_str(), "near") == 0) {
                            if (event == "connected" || event == "present" || event == "enter" || (!is_paak_trig && event == "proximity")) event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "away") == 0 ||
                                   strcasecmp(trig.ble_event.c_str(), "exit") == 0) {
                            if (event == "disconnected" || event == "away" || event == "exit") event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "connected") == 0) {
                            if (event == "present") event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "disconnected") == 0) {
                            if (event == "away") event_matched = true;
                        }
                        if (!event_matched) {
                            continue;
                        }
                    }

                    // Match device MAC / phone_id / name if specified
                    if (!trig.ble_device.empty()) {
                        if (!mac_matches(trig.ble_device, address) &&
                            strcasecmp(trig.ble_device.c_str(), address.c_str()) != 0 &&
                            strcasecmp(trig.ble_device.c_str(), name.c_str()) != 0) {
                            continue;
                        }
                    }

                    // Match target RSSI if specified (only for present/connected/proximity, NOT for away/disconnected)
                    bool is_away = (event == "disconnected" || event == "away" ||
                                   strcasecmp(trig.ble_event.c_str(), "disconnected") == 0 ||
                                   strcasecmp(trig.ble_event.c_str(), "away") == 0 ||
                                   strcasecmp(trig.ble_event.c_str(), "exit") == 0);
                    if (!is_away && trig.target_rssi != 0) {
                        if (rssi < trig.target_rssi) {
                            continue;
                        }
                    }

                    try_fire_rule_trigger(rule, trig, now_ms, is_paak_trig ? "PaaK proximity event" : "BLE device event", &fired_events);
                }
            }
        }
    }
    dispatch_fired_rule_events(fired_events);
}

void can_engine_on_ble_beacon_event(const std::string& uuid, const std::string& event, int8_t rssi, uint16_t major, uint16_t minor, const std::string& mac, const std::string& name) {
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    std::string key = !uuid.empty() ? uuid : mac;
    if (key.empty()) return;

    {
        std::lock_guard<std::mutex> lock(s_ble_mutex);
        auto& info = s_ble_beacons[key];
        info.uuid = uuid;
        if (!mac.empty()) info.mac = mac;
        if (!name.empty()) info.name = name;
        if (major != 0) info.major = major;
        if (minor != 0) info.minor = minor;
        if (rssi != 0) info.rssi = rssi;
        info.last_seen_ms = now_ms;
        if (event == "enter" || event == "present") info.present = true;
        else if (event == "exit" || event == "away") info.present = false;
        else if (event == "proximity") info.present = true;

        if (!mac.empty() && mac != key) {
            s_ble_beacons[mac] = info;
        }
    }

    mqtt_mgr_publish_ble_beacon(uuid, event, rssi, major, minor, mac, name);

    if (!are_automations_active()) return;

    std::vector<FiredRuleEvent> fired_events;
    {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        for (auto& rule : global_automations) {
            if (!rule.enabled) continue;
            if (rule.is_running && rule.is_running->load()) continue;

            for (const auto& trig : rule.triggers) {
                if (trig.type == "ble_beacon" || trig.type == "beacon" || trig.type == "ble_presence") {
                    if (trig.for_ms > 0) continue; // Handled by sustained scheduler
                    // Match event: "enter", "exit", "proximity", "present", "away", "any"
                    if (!trig.ble_event.empty() && trig.ble_event != "any") {
                        bool event_matched = false;
                        if (strcasecmp(trig.ble_event.c_str(), event.c_str()) == 0) {
                            event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "present") == 0) {
                            if (event == "enter" || event == "proximity" || event == "present") event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "away") == 0) {
                            if (event == "exit" || event == "away") event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "enter") == 0) {
                            if (event == "present") event_matched = true;
                        } else if (strcasecmp(trig.ble_event.c_str(), "exit") == 0) {
                            if (event == "away") event_matched = true;
                        }
                        if (!event_matched) {
                            continue;
                        }
                    }

                    // Match UUID / MAC / Name if specified
                    const std::string& target_filter = !trig.beacon_uuid.empty() ? trig.beacon_uuid : (!trig.ble_device.empty() ? trig.ble_device : trig.client_mac);
                    if (!target_filter.empty()) {
                        bool match = false;
                        if (!uuid.empty() && strcasestr(uuid.c_str(), target_filter.c_str()) != nullptr) match = true;
                        if (!mac.empty() && mac_matches(target_filter, mac)) match = true;
                        if (!name.empty() && strcasecmp(target_filter.c_str(), name.c_str()) == 0) match = true;
                        if (!match) continue;
                    }
                    if (trig.beacon_major > 0 && major != trig.beacon_major) {
                        continue;
                    }
                    if (trig.beacon_minor > 0 && minor != trig.beacon_minor) {
                        continue;
                    }

                    // Match target RSSI if specified (only for enter/present/proximity, NOT for exit/away!)
                    bool is_away = (event == "exit" || event == "away" ||
                                   strcasecmp(trig.ble_event.c_str(), "exit") == 0 ||
                                   strcasecmp(trig.ble_event.c_str(), "away") == 0);
                    if (!is_away && trig.target_rssi != 0) {
                        if (rssi < trig.target_rssi) {
                            continue;
                        }
                    }

                    try_fire_rule_trigger(rule, trig, now_ms, "BLE beacon event", &fired_events);
                }
            }
        }
    }
    dispatch_fired_rule_events(fired_events);
}

bool can_engine_update_phone_location(double lat, double lon, float accuracy_m, uint64_t timestamp_ms) {
    if (!std::isfinite(lat) || !std::isfinite(lon) ||
        lat < -90.0 || lat > 90.0 || lon < -180.0 || lon > 180.0) {
        return false;
    }
    if (!std::isfinite(accuracy_m) || accuracy_m < 0.0f || accuracy_m > 100000.0f) {
        accuracy_m = -1.0f;
    }
    uint32_t received_now_ms = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
    if (received_now_ms == 0) received_now_ms = 1U;
    if (timestamp_ms == 0) {
        time_t now_sec = time(nullptr);
        if (now_sec >= 1704067200) {
            timestamp_ms = static_cast<uint64_t>(now_sec) * 1000ULL;
        }
    }
    bool reset_baselines = false;
    {
        std::lock_guard<std::mutex> lock(s_phone_location.mtx);
        if (timestamp_ms > 0 && s_phone_location.last_timestamp_ms > 0) {
            if (timestamp_ms < s_phone_location.last_timestamp_ms) {
                return false;
            }
            if (timestamp_ms == s_phone_location.last_timestamp_ms) {
                return true;
            }
        }
        reset_baselines = !s_phone_location.valid || s_phone_location.received_at_ms == 0 ||
                          (received_now_ms - s_phone_location.received_at_ms) > PHONE_LOCATION_STALE_MS;
        s_phone_location.valid = true;
        s_phone_location.lat = lat;
        s_phone_location.lon = lon;
        s_phone_location.accuracy_m = accuracy_m;
        s_phone_location.received_at_ms = received_now_ms;
        if (timestamp_ms > 0) s_phone_location.last_timestamp_ms = timestamp_ms;
        rtc_phone_location_save_locked(s_phone_location);
    }

    char coord_buf[48];
    char lat_buf[24];
    char lon_buf[24];
    char attrs_buf[160];
    snprintf(coord_buf, sizeof(coord_buf), "%.5f,%.5f", lat, lon);
    snprintf(lat_buf, sizeof(lat_buf), "%.5f", lat);
    snprintf(lon_buf, sizeof(lon_buf), "%.5f", lon);
    emit_live_entity_state("phone_location", coord_buf);
    emit_live_entity_state("phone_latitude", lat_buf);
    emit_live_entity_state("phone_longitude", lon_buf);
    if (accuracy_m >= 0.0f) {
        char acc_buf[16];
        snprintf(acc_buf, sizeof(acc_buf), "%d", static_cast<int>(std::lround(accuracy_m)));
        emit_live_entity_state("phone_location_accuracy", acc_buf);
    }
    if (format_phone_location_attrs_json(attrs_buf, sizeof(attrs_buf), lat, lon, accuracy_m, timestamp_ms)) {
        mqtt_mgr_publish_entity_state("phone_location_attrs", attrs_buf);
    }

    const bool automations_active = are_automations_active();
    const uint32_t now_ms = received_now_ms;
    std::vector<FiredRuleEvent> fired_events;
    {
        std::lock_guard<std::mutex> lock(g_automations_mutex);
        for (auto& rule : global_automations) {
            const bool can_fire_rule =
                automations_active && rule.enabled && !(rule.is_running && rule.is_running->load());
            for (const auto& trig : rule.triggers) {
                if (trig.type != "location" && trig.type != "phone_location") continue;
                if (!trig.location_state) continue;
                const bool inside = phone_location_haversine_m(lat, lon, trig.location_lat, trig.location_lon) <=
                                    static_cast<double>(trig.location_radius_m);
                bool has_prev = false;
                bool prev_inside = false;
                {
                    std::lock_guard<std::mutex> lk(trig.location_state->mtx);
                    if (reset_baselines) {
                        trig.location_state->has_prev = false;
                    }
                    has_prev = trig.location_state->has_prev;
                    prev_inside = trig.location_state->last_inside;
                    if (!has_prev) {
                        trig.location_state->has_prev = true;
                        trig.location_state->last_inside = inside;
                    } else if (inside != prev_inside) {
                        trig.location_state->last_inside = inside;
                    }
                }
                // Always track the baseline, even while paused or while the rule is disabled/running.
                if (!can_fire_rule) continue;
                if (!has_prev) continue; // First fix (or fresh tracking session) sets the baseline without firing.
                if (inside == prev_inside) continue;
                const bool is_exit = (strcasecmp(trig.location_event.c_str(), "exit") == 0 ||
                                      strcasecmp(trig.location_event.c_str(), "leave") == 0 ||
                                      strcasecmp(trig.location_event.c_str(), "outside") == 0);
                const bool matched = is_exit ? !inside : inside;
                if (!matched) continue;
                try_fire_rule_trigger(rule, trig, now_ms, "Phone location", &fired_events);
            }
        }
    }
    dispatch_fired_rule_events(fired_events);
    return true;
}



