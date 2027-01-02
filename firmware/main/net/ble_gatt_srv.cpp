#include "ble_gatt_srv.h"
#include "sdkconfig.h"
#include "esp_log.h"

#if CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL

static const char* TAG = "BLE_GATT";

#include <NimBLEDevice.h>
#include "host/ble_gap.h"
#include "host/ble_hs.h"
#include "host/ble_store.h"
#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "mbedtls/platform_util.h"
#include "nvs.h"

#include "api.h"
#include "ble_mgr.h"
#include "can_engine.h"
#include "cred_store.h"
#include "hud_nav.h"
#include "network_mgr.h"
#include "parser.h"
#include "power_mgr.h"
#include "psram_alloc.h"
#include "relay_link.h"
#include "relay_proto.h"
#include "track_popup.h"
#include "uds_engine.h"
#include "vbat_sensor.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <strings.h>

extern std::string g_device_id;

namespace {

// ============================================================================
// Protocol Constants & UUIDs
// ============================================================================
static constexpr const char* GATT_SERVICE_UUID     = "CA11D000-0001-4E47-4D50-43414E444F00";
static constexpr const char* GATT_CHAR_INFO_UUID   = "CA11D000-0002-4E47-4D50-43414E444F00";
static constexpr const char* GATT_CHAR_AUTH_UUID   = "CA11D000-0003-4E47-4D50-43414E444F00";
static constexpr const char* GATT_CHAR_CMD_UUID    = "CA11D000-0004-4E47-4D50-43414E444F00";
static constexpr const char* GATT_CHAR_STATE_UUID  = "CA11D000-0005-4E47-4D50-43414E444F00";
static constexpr const char* GATT_CHAR_PROV_UUID   = "CA11D000-0006-4E47-4D50-43414E444F00";
static constexpr const char* GATT_CHAR_CATALOG_UUID = "CA11D000-0007-4E47-4D50-43414E444F00";

static constexpr uint8_t GATT_PROTO_VER            = 1;
static constexpr uint8_t GATT_CHAR_ID_AUTH         = 1;
static constexpr uint8_t GATT_CHAR_ID_CMD          = 2;
static constexpr uint8_t GATT_CHAR_ID_PROV         = 3;
static constexpr uint8_t GATT_CHAR_ID_CATALOG      = 4;
static constexpr uint8_t GATT_CHAR_ID_RELAY_AUTH   = 10;
static constexpr uint8_t GATT_CHAR_ID_RELAY_STATUS = 11;
static constexpr uint8_t GATT_CHAR_ID_RELAY_OTA    = 12;

static constexpr uint8_t CHUNK_FLAG_START          = 0x01;
static constexpr uint8_t CHUNK_FLAG_END            = 0x02;

static constexpr size_t MAX_PERIPHERAL_CONNS       = 3; // Reserve 1 of 4 slots for HID button
static constexpr size_t RESERVED_RELAY_CONNS       = 1; // Reserve 1 peripheral slot when relay paired/pairing
static constexpr size_t MAX_ENROLLED_PHONES        = 6;
static constexpr size_t MAX_PENDING_STATE_UPDATES  = 32;
static constexpr size_t GATT_RX_MAX_PAYLOAD        = 512;
static constexpr UBaseType_t GATT_RX_QUEUE_LEN     = 16;

static constexpr uint32_t RELAY_RSSI_POLL_ACTIVE_MS  = 2000U;
static constexpr uint32_t RELAY_RSSI_POLL_STANDBY_MS = 5000U;

static constexpr uint32_t WIFI_SCAN_TIMEOUT_MS     = 12000U;
static constexpr uint32_t WIFI_WATCH_TIMEOUT_MS    = 35000U;
static constexpr uint32_t WIFI_WATCH_POLL_MS       = 250U;
static constexpr size_t   WIFI_SCAN_MAX_APS        = 24;
static constexpr size_t   WIFI_SCAN_PAGE_SIZE      = 8;
static constexpr size_t   CATALOG_DEFAULT_PAGE_SIZE = 8;
static constexpr size_t   CATALOG_MAX_PAGE_SIZE    = 16;

static constexpr uint32_t AUTH_TIMEOUT_MS          = 5000U;
static constexpr uint8_t  AUTH_MAX_FAILURES        = 3;
static constexpr uint32_t STATE_NOTIFY_MIN_MS      = 65U;   // <= ~15 notifications/sec
static constexpr uint32_t INFO_REFRESH_MS          = 2000U;
static constexpr uint32_t INFO_REFRESH_STANDBY_MS  = 5000U;
static constexpr uint32_t GATT_INTERACTIVE_IDLE_MS = 60000U; // Release Active pin after 60s of no GATT commands while parked
static constexpr uint32_t PAAK_POLL_FAST_MS        = 500U;
static constexpr uint32_t PAAK_POLL_STANDBY_MS     = 1000U;
static constexpr uint32_t PAAK_PROX_EMIT_MS        = 2500U;
static constexpr uint32_t PAAK_DISCONNECT_GRACE_MS = 8000U;
static constexpr uint32_t PAAK_MANUAL_LOCK_COOLDOWN_MS = 15000U;
static constexpr int      PAAK_DEFAULT_ENTER_RSSI  = -64;
static constexpr int      PAAK_DEFAULT_EXIT_RSSI   = -82;
static constexpr int      PAAK_DEFAULT_EXIT_S      = 10;
static constexpr uint8_t  PAAK_ENTER_SAMPLES       = 3;
static constexpr int      PAAK_APPROACH_MARGIN_DB  = 6;     // Promote to FAST + 500ms poll as phone approaches enter_rssi
static constexpr uint32_t CONN_PARAM_DOWNGRADE_HOLD_MS = 5000U; // Debounce FAST -> STANDBY_FAR near approach margin
static constexpr uint32_t CONN_PARAM_RETRY_MS      = 300U;  // Retry backoff when NimBLE returns BLE_HS_EALREADY/BLE_HS_EBUSY

// Advertising intervals in 0.625 ms units (NimBLEAdvertising uses 0.625 ms units)
static constexpr uint16_t ADV_ITVL_ACTIVE_UNITS    = 244; // 152.5 ms
static constexpr uint16_t ADV_ITVL_STANDBY_UNITS   = 510; // 318.75 ms (Apple guideline)

static constexpr const char* BLE_NVS_NS            = "ble_cfg";
static constexpr const char* NVS_KEY_GATT_PHONES   = "gatt_phones";

// ============================================================================
// Data Structures
// ============================================================================
enum class SessionRole : uint8_t {
    UNKNOWN = 0,
    PHONE   = 1,
    RELAY   = 2,
};

enum class PaakState : uint8_t {
    AWAY = 0,
    CONNECTED_FAR = 1,
    NEAR = 2,
};

enum class ConnParamProfile : uint8_t {
    NONE = 0,
    FAST = 1,
    STANDBY_FAR = 2,
    RELAY_FAST = 3,
    RELAY_IDLE = 4,
};

struct EnrolledPhone {
    std::string phone_id;
    std::string name;
    std::string peer_id_addr;
    uint8_t peer_id_addr_type = 0;
    bool paak_enabled = true;
    bool auto_lock = true;
    bool auto_unlock = false;
    int enter_rssi = PAAK_DEFAULT_ENTER_RSSI;
    int exit_rssi = PAAK_DEFAULT_EXIT_RSSI;
    int exit_timeout_s = PAAK_DEFAULT_EXIT_S;
    uint8_t driver_profile = 0; // 0=none, 1=Guest, 2=Driver 1, 3=Driver 2
};

struct GattSession {
    bool in_use = false;
    SessionRole role = SessionRole::UNKNOWN;
    uint16_t conn_handle = BLE_HS_CONN_HANDLE_NONE;
    char peer_addr[20] = {0};
    char peer_id_addr[20] = {0};
    uint8_t peer_id_addr_type = 0;
    uint8_t nonce[16] = {0};
    uint32_t connected_ms = 0;
    uint16_t mtu = 23;
    bool authenticated = false;
    uint8_t failed_auth_count = 0;
    bool auth_subscribed = false;
    bool state_subscribed = false;
    bool prov_subscribed = false;
    bool catalog_subscribed = false;
    bool relay_auth_subscribed = false;
    bool relay_ctrl_subscribed = false;
    bool relay_ctrl_indicate = false;
    uint32_t relay_ctrl_sub_seq = 0;
    bool relay_ota_subscribed = false;
    bool relay_ota_notify = false;
    bool relay_ota_indicate = false;
    bool relay_fast_requested = false;
    bool disconnect_requested = false;
    uint32_t last_interactive_ms = 0;
    uint8_t tx_seq = 0;
    char phone_id[16] = {0};
    char phone_name[36] = {0};
    char relay_id[16] = {0};

    // PaaK runtime state (PHONE sessions only)
    PaakState paak_state = PaakState::CONNECTED_FAR;
    bool has_rssi = false;
    int8_t last_rssi = -100;
    float smoothed_rssi = -100.0f;
    uint8_t enter_consec_count = 0;
    uint32_t exit_below_since_ms = 0;
    uint32_t last_rssi_poll_ms = 0;
    uint32_t last_prox_emit_ms = 0;
    uint32_t last_conn_param_ms = 0;
    uint32_t conn_param_retry_after_ms = 0;
    uint32_t conn_param_update_seq = 0;
    uint8_t conn_param_retry_count = 0;
    bool conn_param_retry_pending = false;
    ConnParamProfile conn_profile = ConnParamProfile::NONE;
    uint16_t conn_itvl = 0;       // Actual negotiated interval (1.25 ms units)
    uint16_t conn_latency = 0;    // Actual negotiated slave latency
    bool conn_params_known = false;
};

struct PendingPaakExit {
    std::string phone_id;
    std::string phone_name;
    uint32_t deadline_ms = 0;
};

struct GattRxItem {
    uint16_t conn_handle;
    uint8_t char_id;
    uint8_t sec_ok;
    uint16_t len;
    uint8_t data[GATT_RX_MAX_PAYLOAD];
};

// ============================================================================
// Module State
// ============================================================================
static std::mutex s_gatt_mutex;

// StaticQueue_t MUST live in internal DRAM (.bss); only backing storage goes in PSRAM.
static StaticQueue_t s_gatt_rx_queue_struct;
static uint8_t* s_gatt_rx_queue_storage = nullptr;
static QueueHandle_t s_gatt_rx_queue = nullptr;

static NimBLEServer* s_server = nullptr;
static NimBLECharacteristic* s_char_info = nullptr;
static NimBLECharacteristic* s_char_auth = nullptr;
static NimBLECharacteristic* s_char_cmd = nullptr;
static NimBLECharacteristic* s_char_state = nullptr;
static NimBLECharacteristic* s_char_prov = nullptr;
static NimBLECharacteristic* s_char_catalog = nullptr;
static NimBLECharacteristic* s_char_relay_info = nullptr;
static NimBLECharacteristic* s_char_relay_auth = nullptr;
static NimBLECharacteristic* s_char_relay_ctrl = nullptr;
static NimBLECharacteristic* s_char_relay_status = nullptr;
static NimBLECharacteristic* s_char_relay_ota = nullptr;

// Worker-only async provisioning trackers (accessed strictly from ble_worker_task)
struct WifiScanWait {
    bool active = false;
    uint16_t conn_handle = BLE_HS_CONN_HANDLE_NONE;
    int req_id = 0;
    uint32_t started_ms = 0;
};

struct WifiWatchState {
    bool active = false;
    uint16_t conn_handle = BLE_HS_CONN_HANDLE_NONE;
    int req_id = 0;
    char target_ssid[36] = {0};
    char last_state[16] = {0};
    uint32_t started_ms = 0;
    uint32_t last_poll_ms = 0;
};

static WifiScanWait s_wifi_scan_wait;
static WifiWatchState s_wifi_watch;

static PsramVector<GattSession> s_sessions;
static PsramVector<EnrolledPhone> s_enrolled_phones;
static PsramVector<PendingPaakExit> s_pending_paak_exits;
static PsramUnorderedMap<std::string, std::string> s_pending_state_updates;

static PsramString s_cached_device_info_json;
static uint8_t s_last_adv_flags = 0xFF;
static uint8_t s_last_adv_target_suffix[2] = {0, 0};

static std::atomic<bool> s_initialized{false};
static std::atomic<bool> s_shutting_down{false};
static std::atomic<bool> s_standby{false};
static std::atomic<bool> s_adv_restart_needed{false};
static std::atomic<bool> s_adv_refresh_needed{false};
static std::atomic<int>  s_gatt_state_subscribers{0};
static std::atomic<int>  s_gatt_interactive_clients{0};
static std::atomic<uint32_t> s_last_paak_auto_lock_ms{0};
static std::atomic<uint32_t> s_last_manual_lock_ms{0};

// Driver Profile auto-switch (Bus 0 0x434 IAU_16_200ms pre-Confirm window)
static constexpr uint32_t PROFILE_STARTUP_WINDOW_MS   = 25000U;
static constexpr uint32_t PROFILE_FRESH_4D8_MS        = 15000U;
static constexpr int8_t   PROFILE_SWITCH_HYSTERESIS_DB = 4;
static std::atomic<bool>     s_any_phone_has_profile{false};
static std::atomic<uint32_t> s_profile_eval_due_ms{0};
static std::atomic<uint8_t>  s_profile_applied_id{0};
static std::atomic<int8_t>   s_profile_applied_rssi{-100};
static std::atomic<bool>     s_profile_window_open{true};
static std::atomic<uint32_t> s_profile_power_on_ms{0};
static std::atomic<uint32_t> s_last_4d8_profile_ms{0};

static bool s_pairing_mode = false;
static uint32_t s_pairing_deadline_ms = 0; // 0 = indefinite (first-boot unprovisioned)
static uint32_t s_last_info_refresh_ms = 0;
static uint32_t s_last_state_flush_ms = 0;
static uint32_t s_last_adv_retry_ms = 0;

// ============================================================================
// Utility Helpers
// ============================================================================
static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static inline void copy_cstr(char* dst, size_t dst_sz, const std::string& src) {
    if (dst_sz == 0) return;
    snprintf(dst, dst_sz, "%s", src.c_str());
}

static void bytes_to_hex(const uint8_t* in, size_t len, std::string& out) {
    static const char kHex[] = "0123456789abcdef";
    out.resize(len * 2);
    for (size_t i = 0; i < len; ++i) {
        out[i * 2]     = kHex[(in[i] >> 4) & 0x0F];
        out[i * 2 + 1] = kHex[in[i] & 0x0F];
    }
}

static bool hex_to_bytes(const char* hex, uint8_t* out, size_t out_len) {
    if (!hex || strlen(hex) != out_len * 2) return false;
    auto nib = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (size_t i = 0; i < out_len; ++i) {
        int hi = nib(hex[i * 2]);
        int lo = nib(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

static GattSession* find_session_locked(uint16_t conn_handle) {
    for (auto& s : s_sessions) {
        if (s.in_use && s.conn_handle == conn_handle) {
            return &s;
        }
    }
    return nullptr;
}

static size_t count_active_sessions_locked(void) {
    size_t n = 0;
    for (const auto& s : s_sessions) {
        if (s.in_use) ++n;
    }
    return n;
}

static size_t count_phone_sessions_locked(uint16_t exclude_handle = BLE_HS_CONN_HANDLE_NONE) {
    size_t n = 0;
    for (const auto& s : s_sessions) {
        if (s.in_use && s.role == SessionRole::PHONE && s.conn_handle != exclude_handle) {
            ++n;
        }
    }
    return n;
}

static size_t count_non_relay_sessions_locked(uint16_t exclude_handle = BLE_HS_CONN_HANDLE_NONE) {
    size_t n = 0;
    for (const auto& s : s_sessions) {
        if (s.in_use && s.role != SessionRole::RELAY && s.conn_handle != exclude_handle) {
            ++n;
        }
    }
    return n;
}

static bool is_known_enrolled_phone_addr_locked(const std::string& id_addr) {
    if (id_addr.empty()) return false;
    for (const auto& p : s_enrolled_phones) {
        if (!p.peer_id_addr.empty() && strcasecmp(p.peer_id_addr.c_str(), id_addr.c_str()) == 0) {
            return true;
        }
    }
    return false;
}

static inline uint32_t now_ms_nonzero(void) {
    uint32_t t = now_ms();
    return (t == 0) ? 1U : t;
}

static inline bool is_session_interactive_locked(const GattSession& s, uint32_t ts) {
    if (s.role != SessionRole::PHONE) {
        return false;
    }
    const bool any_ui_sub = s.state_subscribed || s.prov_subscribed || s.catalog_subscribed;
    return s.in_use && s.authenticated && any_ui_sub &&
           s.last_interactive_ms != 0 &&
           (ts - s.last_interactive_ms) < GATT_INTERACTIVE_IDLE_MS;
}

static inline bool is_paak_session_approaching_locked(const GattSession& s, const EnrolledPhone* ep) {
    if (!ep || !ep->paak_enabled || s.paak_state != PaakState::CONNECTED_FAR) {
        return false;
    }
    const int approach_rssi = ep->enter_rssi - PAAK_APPROACH_MARGIN_DB;
    const int8_t smooth_i8 = static_cast<int8_t>(std::lround(s.smoothed_rssi));
    return s.enter_consec_count > 0 ||
           (s.has_rssi && (s.last_rssi >= approach_rssi || smooth_i8 >= approach_rssi));
}

static inline bool should_use_standby_far_locked(const GattSession& s,
                                                 const EnrolledPhone* ep,
                                                 bool standby,
                                                 uint32_t ts) {
    return standby &&
           s.paak_state == PaakState::CONNECTED_FAR &&
           !is_session_interactive_locked(s, ts) &&
           !is_paak_session_approaching_locked(s, ep);
}

// Request Apple-compliant BLE connection parameters directly via ble_gap_update_params()
// so transient BLE_HS_EALREADY / BLE_HS_EBUSY errors never strand a link in STANDBY_FAR.
// MUST be called with NO mutex held.
static void apply_session_conn_params(uint16_t conn_handle, ConnParamProfile desired) {
    if (!s_server || conn_handle == BLE_HS_CONN_HANDLE_NONE) return;

    uint32_t seq_before = 0;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s || !s->authenticated) return;
        seq_before = s->conn_param_update_seq;
    }

    ble_gap_upd_params params = {};
    if (desired == ConnParamProfile::STANDBY_FAR) {
        // 150-200 ms, latency 3, supervision timeout 5000 ms (Apple compliant: 200*4*3 = 2400 < 5000)
        params.itvl_min = 120;
        params.itvl_max = 160;
        params.latency = 3;
        params.supervision_timeout = 500;
    } else if (desired == ConnParamProfile::RELAY_IDLE) {
        // Relay Idle / Standby: 100-150 ms, slave latency 1, supervision timeout 4000 ms
        params.itvl_min = 80;
        params.itvl_max = 120;
        params.latency = 1;
        params.supervision_timeout = 400;
    } else if (desired == ConnParamProfile::RELAY_FAST) {
        // Relay Active / Plan Upload: 15-30 ms, slave latency 0, supervision timeout 4000 ms
        params.itvl_min = 12;
        params.itvl_max = 24;
        params.latency = 0;
        params.supervision_timeout = 400;
    } else {
        // Phone FAST: 15-30 ms, latency 0, supervision timeout 5000 ms
        params.itvl_min = 12;
        params.itvl_max = 24;
        params.latency = 0;
        params.supervision_timeout = 500;
    }
    params.min_ce_len = BLE_GAP_INITIAL_CONN_MIN_CE_LEN;
    params.max_ce_len = BLE_GAP_INITIAL_CONN_MAX_CE_LEN;

    const int rc = ble_gap_update_params(conn_handle, &params);
    const uint32_t ts = now_ms_nonzero();

    bool wake_now = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s || !s->authenticated) return;

        if (rc == 0 || rc == BLE_HS_EDONE) {
            s->conn_profile = desired;
            s->last_conn_param_ms = ts;
            s->conn_param_retry_pending = false;
            s->conn_param_retry_after_ms = 0;
            s->conn_param_retry_count = 0;
        } else if (rc == BLE_HS_EALREADY || rc == BLE_HS_EBUSY) {
            // Keep s->conn_profile unchanged so service_sessions_and_paak() retries as soon as
            // onConnParamsUpdate() completes the in-flight L2CAP update or backoff elapses.
            if (s->conn_param_retry_count < 255) {
                ++s->conn_param_retry_count;
            }
            s->conn_param_retry_pending = true;
            if (s->conn_param_update_seq != seq_before) {
                // Conflicting L2CAP update already completed while returning; retry immediately
                s->conn_param_retry_after_ms = 0;
                wake_now = true;
            } else {
                const uint32_t backoff_ms = (s->conn_param_retry_count <= 4) ? CONN_PARAM_RETRY_MS : 1000U;
                uint32_t next_try = ts + backoff_ms;
                if (next_try == 0) next_try = 1U;
                s->conn_param_retry_after_ms = next_try;
            }
        } else {
            ESP_LOGD(TAG, "ble_gap_update_params(handle=%u, profile=%u) rc=%d",
                     conn_handle, static_cast<unsigned>(desired), rc);
            s->conn_param_retry_pending = false;
            s->conn_param_retry_after_ms = 0;
            s->conn_param_retry_count = 0;
        }
    }
    if (wake_now) {
        ble_mgr_wake_worker();
    }
}

static void promote_session_conn_params_fast(uint16_t conn_handle) {
    if (!s_server || conn_handle == BLE_HS_CONN_HANDLE_NONE) return;
    bool need_fast = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (s && s->authenticated && s->conn_profile == ConnParamProfile::STANDBY_FAR) {
            need_fast = true;
        }
    }
    if (need_fast) {
        apply_session_conn_params(conn_handle, ConnParamProfile::FAST);
    }
}

static void recompute_subscriber_counts_locked(void) {
    const uint32_t ts = now_ms();
    int subs = 0;
    int interactive = 0;
    for (const auto& s : s_sessions) {
        if (s.in_use && s.authenticated && s.role == SessionRole::PHONE) {
            if (s.state_subscribed) {
                ++subs;
            }
            if (is_session_interactive_locked(s, ts)) {
                ++interactive;
            }
        }
    }
    s_gatt_state_subscribers.store(subs, std::memory_order_relaxed);
    s_gatt_interactive_clients.store(interactive, std::memory_order_relaxed);
}

static const char* paak_state_str(PaakState st) {
    switch (st) {
        case PaakState::NEAR: return "near";
        case PaakState::CONNECTED_FAR: return "far";
        default: return "away";
    }
}

static const char* driver_profile_to_str(uint8_t profile) {
    switch (profile) {
        case 1: return "guest";
        case 2: return "driver_1";
        case 3: return "driver_2";
        default: return "none";
    }
}

static const char* driver_profile_to_entity_option(uint8_t profile) {
    switch (profile) {
        case 1: return "Guest";
        case 2: return "Driver 1";
        case 3: return "Driver 2";
        default: return nullptr;
    }
}

static bool parse_driver_profile_json(cJSON* item, uint8_t& out) {
    if (!item) return false;
    if (cJSON_IsNumber(item)) {
        int v = item->valueint;
        out = (v >= 0 && v <= 3) ? static_cast<uint8_t>(v) : 0;
        return true;
    }
    if (cJSON_IsString(item) && item->valuestring) {
        const char* s = item->valuestring;
        if (strcasecmp(s, "guest") == 0) { out = 1; return true; }
        if (strcasecmp(s, "driver_1") == 0 || strcasecmp(s, "driver 1") == 0 || strcmp(s, "1") == 0) { out = 2; return true; }
        if (strcasecmp(s, "driver_2") == 0 || strcasecmp(s, "driver 2") == 0 || strcmp(s, "2") == 0) { out = 3; return true; }
        if (strcasecmp(s, "none") == 0 || strcasecmp(s, "off") == 0 || s[0] == '\0' || strcmp(s, "0") == 0) { out = 0; return true; }
    }
    return false;
}

static void recompute_any_phone_profile_locked(void) {
    bool any = false;
    for (const auto& p : s_enrolled_phones) {
        if (p.driver_profile >= 1 && p.driver_profile <= 3) {
            any = true;
            break;
        }
    }
    s_any_phone_has_profile.store(any, std::memory_order_relaxed);
}

static void schedule_driver_profile_eval(uint32_t delay_ms) {
    if (!s_any_phone_has_profile.load(std::memory_order_relaxed)) return;
    if (!s_profile_window_open.load(std::memory_order_relaxed)) return;
    uint32_t due = now_ms() + delay_ms;
    if (due == 0) due = 1U;
    s_profile_eval_due_ms.store(due, std::memory_order_relaxed);
    ble_mgr_wake_worker();
}

static EnrolledPhone* find_enrolled_locked(const std::string& phone_id) {
    for (auto& p : s_enrolled_phones) {
        if (p.phone_id == phone_id) return &p;
    }
    return nullptr;
}

static void load_enrolled_phones(void) {
    nvs_handle_t h;
    if (nvs_open(BLE_NVS_NS, NVS_READONLY, &h) != ESP_OK) return;
    size_t req = 0;
    if (nvs_get_str(h, NVS_KEY_GATT_PHONES, nullptr, &req) != ESP_OK || req == 0 || req > 4096) {
        nvs_close(h);
        return;
    }
    std::string json(req, '\0');
    if (nvs_get_str(h, NVS_KEY_GATT_PHONES, &json[0], &req) != ESP_OK) {
        nvs_close(h);
        return;
    }
    nvs_close(h);

    cJSON* arr = cJSON_Parse(json.c_str());
    if (!arr || !cJSON_IsArray(arr)) {
        if (arr) cJSON_Delete(arr);
        return;
    }

    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    s_enrolled_phones.clear();
    cJSON* item = nullptr;
    cJSON_ArrayForEach(item, arr) {
        if (s_enrolled_phones.size() >= MAX_ENROLLED_PHONES) break;
        cJSON* pid = cJSON_GetObjectItem(item, "phone_id");
        if (!cJSON_IsString(pid) || strlen(pid->valuestring) != 12) continue;
        EnrolledPhone ep;
        ep.phone_id = pid->valuestring;
        cJSON* nm = cJSON_GetObjectItem(item, "name");
        ep.name = (cJSON_IsString(nm) && nm->valuestring[0] != '\0') ? nm->valuestring : "Phone";
        cJSON* pa = cJSON_GetObjectItem(item, "peer_id_addr");
        if (cJSON_IsString(pa) && pa->valuestring[0] != '\0') {
            ep.peer_id_addr = pa->valuestring;
        }
        cJSON* pat = cJSON_GetObjectItem(item, "peer_id_addr_type");
        if (cJSON_IsNumber(pat)) {
            ep.peer_id_addr_type = static_cast<uint8_t>(pat->valueint);
        }
        cJSON* pe = cJSON_GetObjectItem(item, "paak_enabled");
        ep.paak_enabled = cJSON_IsBool(pe) ? cJSON_IsTrue(pe) : true;
        cJSON* al = cJSON_GetObjectItem(item, "auto_lock");
        ep.auto_lock = cJSON_IsBool(al) ? cJSON_IsTrue(al) : true;
        cJSON* au = cJSON_GetObjectItem(item, "auto_unlock");
        ep.auto_unlock = cJSON_IsBool(au) ? cJSON_IsTrue(au) : false;
        cJSON* er = cJSON_GetObjectItem(item, "enter_rssi");
        ep.enter_rssi = cJSON_IsNumber(er) ? std::clamp(er->valueint, -95, -35) : PAAK_DEFAULT_ENTER_RSSI;
        cJSON* xr = cJSON_GetObjectItem(item, "exit_rssi");
        ep.exit_rssi = cJSON_IsNumber(xr) ? std::clamp(xr->valueint, -100, -45) : PAAK_DEFAULT_EXIT_RSSI;
        cJSON* xt = cJSON_GetObjectItem(item, "exit_timeout_s");
        ep.exit_timeout_s = cJSON_IsNumber(xt) ? std::clamp(xt->valueint, 3, 120) : PAAK_DEFAULT_EXIT_S;
        uint8_t dp_val = 0;
        if (parse_driver_profile_json(cJSON_GetObjectItem(item, "driver_profile"), dp_val)) {
            ep.driver_profile = dp_val;
        }
        s_enrolled_phones.push_back(std::move(ep));
    }
    recompute_any_phone_profile_locked();
    cJSON_Delete(arr);
    ESP_LOGI(TAG, "Loaded %zu enrolled GATT phone(s) from NVS", s_enrolled_phones.size());
}

static void persist_enrolled_phones(void) {
    cJSON* arr = cJSON_CreateArray();
    if (!arr) return;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        for (const auto& p : s_enrolled_phones) {
            cJSON* obj = cJSON_CreateObject();
            if (!obj) continue;
            cJSON_AddStringToObject(obj, "phone_id", p.phone_id.c_str());
            cJSON_AddStringToObject(obj, "name", p.name.c_str());
            if (!p.peer_id_addr.empty()) {
                cJSON_AddStringToObject(obj, "peer_id_addr", p.peer_id_addr.c_str());
                cJSON_AddNumberToObject(obj, "peer_id_addr_type", p.peer_id_addr_type);
            }
            cJSON_AddBoolToObject(obj, "paak_enabled", p.paak_enabled);
            cJSON_AddBoolToObject(obj, "auto_lock", p.auto_lock);
            cJSON_AddBoolToObject(obj, "auto_unlock", p.auto_unlock);
            cJSON_AddNumberToObject(obj, "enter_rssi", p.enter_rssi);
            cJSON_AddNumberToObject(obj, "exit_rssi", p.exit_rssi);
            cJSON_AddNumberToObject(obj, "exit_timeout_s", p.exit_timeout_s);
            cJSON_AddStringToObject(obj, "driver_profile", driver_profile_to_str(p.driver_profile));
            cJSON_AddItemToArray(arr, obj);
        }
    }
    char* printed = cJSON_PrintUnformatted(arr);
    cJSON_Delete(arr);
    if (!printed) return;

    nvs_handle_t h;
    if (nvs_open(BLE_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, NVS_KEY_GATT_PHONES, printed);
        nvs_commit(h);
        nvs_close(h);
    }
    free(printed);
}

// ============================================================================
// Targeted Notification & Chunked Framing (Called ONLY from ble_worker_task)
// ============================================================================
static bool send_auth_notify(uint16_t conn_handle, const std::string& payload) {
    if (!s_char_auth || conn_handle == BLE_HS_CONN_HANDLE_NONE) return false;
    bool subscribed = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s) return false;
        subscribed = s->auth_subscribed;
    }
    if (!subscribed) return false;
    return s_char_auth->notify(reinterpret_cast<const uint8_t*>(payload.data()), payload.size(), conn_handle);
}

enum class NotifyChannel : uint8_t {
    STATE = 0,
    PROVISION = 1,
    CATALOG = 2,
};

static bool is_channel_subscribed_locked(const GattSession& s, NotifyChannel ch) {
    switch (ch) {
        case NotifyChannel::STATE:     return s.state_subscribed;
        case NotifyChannel::PROVISION: return s.prov_subscribed;
        case NotifyChannel::CATALOG:   return s.catalog_subscribed;
        default:                       return false;
    }
}

static NimBLECharacteristic* channel_char(NotifyChannel ch) {
    switch (ch) {
        case NotifyChannel::STATE:     return s_char_state;
        case NotifyChannel::PROVISION: return s_char_prov;
        case NotifyChannel::CATALOG:   return s_char_catalog;
        default:                       return nullptr;
    }
}

static bool send_framed_notify(NotifyChannel ch, uint16_t conn_handle, const std::string& json) {
    NimBLECharacteristic* pChar = channel_char(ch);
    if (!pChar || conn_handle == BLE_HS_CONN_HANDLE_NONE || json.empty()) return false;

    uint16_t mtu = 23;
    uint8_t seq = 0;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s || !s->authenticated || !is_channel_subscribed_locked(*s, ch)) {
            return false;
        }
        mtu = s->mtu;
        seq = s->tx_seq++;
    }

    const uint16_t live_mtu = ble_att_mtu(conn_handle);
    if (live_mtu > mtu) {
        mtu = live_mtu;
    }

    // 3 bytes ATT notify header + 2 bytes chunk header
    const size_t max_chunk = (mtu > 23) ? static_cast<size_t>(mtu - 5) : 18U;
    uint8_t pkt[248];
    const size_t cap = std::min<size_t>(max_chunk, sizeof(pkt) - 2);

    size_t offset = 0;
    size_t chunk_idx = 0;
    const size_t total = json.size();
    while (offset < total) {
        const size_t take = std::min<size_t>(cap, total - offset);
        uint8_t flags = 0;
        if (offset == 0) flags |= CHUNK_FLAG_START;
        if (offset + take >= total) flags |= CHUNK_FLAG_END;

        pkt[0] = seq;
        pkt[1] = flags;
        memcpy(pkt + 2, json.data() + offset, take);

        bool sent = false;
        for (int attempt = 0; attempt < 6; ++attempt) {
            if (pChar->notify(pkt, take + 2, conn_handle)) {
                sent = true;
                break;
            }
            if (s_shutting_down.load(std::memory_order_relaxed)) {
                return false;
            }
            vTaskDelay(pdMS_TO_TICKS(20));
            // Confirm peer is still connected & subscribed before retrying
            bool still_ok = false;
            {
                std::lock_guard<std::mutex> lock(s_gatt_mutex);
                GattSession* s = find_session_locked(conn_handle);
                still_ok = (s && s->authenticated && is_channel_subscribed_locked(*s, ch));
            }
            if (!still_ok) return false;
        }
        if (!sent) {
            ESP_LOGW(TAG, "Framed notify dropped (ch=%u handle=%u seq=%u offset=%zu/%zu mtu=%u)",
                     (unsigned)ch, conn_handle, (unsigned)seq, offset, total, (unsigned)mtu);
            return false;
        }
        offset += take;
        ++chunk_idx;
        // Pace multi-chunk bursts so NimBLE msys/ACL TX buffers can drain over the air
        if (offset < total && (chunk_idx % 2U) == 0U) {
            vTaskDelay(pdMS_TO_TICKS(8));
        }
    }
    return true;
}

static bool send_framed_event(uint16_t conn_handle, const std::string& json) {
    return send_framed_notify(NotifyChannel::STATE, conn_handle, json);
}

static bool send_framed_provision(uint16_t conn_handle, const std::string& json) {
    return send_framed_notify(NotifyChannel::PROVISION, conn_handle, json);
}

static bool send_framed_catalog(uint16_t conn_handle, const std::string& json) {
    return send_framed_notify(NotifyChannel::CATALOG, conn_handle, json);
}

// ============================================================================
// Advertising & Cached Device Info (Called ONLY from ble_worker_task / init)
// ============================================================================
static uint8_t compute_adv_flags_and_refresh_info(void) {
    NetworkStatusInfo net = network_mgr_get_status();
    const bool wifi_up = net.sta_connected;
    const bool awake = uds_engine_is_vehicle_awake();
    const float vbat = vbat_sensor_get_last();
    const esp_app_desc_t* desc = esp_app_get_description();
    const char* fw_ver = (desc && desc->version[0]) ? desc->version : "unknown";
    const std::string cat_ver = parser_get_catalog_version();
    const CanTopology topo = parser_get_can_topology();

    bool has_phones = false;
    bool pairing_open = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        has_phones = !s_enrolled_phones.empty();
        pairing_open = s_pairing_mode;
    }
    const bool unprov = (!has_phones && !wifi_up && network_mgr_get_known_networks().empty());

    const bool relay_pairing = relay_link_is_pairing_open();

    uint8_t flags = 0;
    if (unprov)        flags |= 0x01;
    if (pairing_open)  flags |= 0x02;
    if (wifi_up)       flags |= 0x04;
    if (awake)         flags |= 0x08;
    if (relay_pairing) flags |= PRIMARY_ADV_FLAG_RELAY_PAIRING;

    cJSON* root = cJSON_CreateObject();
    if (root) {
        cJSON_AddNumberToObject(root, "v", GATT_PROTO_VER);
        cJSON_AddStringToObject(root, "fw", fw_ver);
        cJSON_AddStringToObject(root, "cat_ver", cat_ver.c_str());
        cJSON_AddStringToObject(root, "id", g_device_id.c_str());
        cJSON_AddBoolToObject(root, "paired", has_phones);
        cJSON_AddBoolToObject(root, "pairing", pairing_open);
        cJSON_AddBoolToObject(root, "unprov", unprov);
        cJSON_AddBoolToObject(root, "wifi", wifi_up);
        cJSON_AddStringToObject(root, "ip", net.sta_ip.c_str());
        cJSON_AddStringToObject(root, "mdns", net.mdns_host.c_str());
        bool min_12v_gate_enabled = true;
        float min_12v_gate_voltage = 12.2f;
        uds_engine_get_12v_gate_config(&min_12v_gate_enabled, &min_12v_gate_voltage);
        const float low_vbat_cutoff = power_mgr_get_low_vbat_cutoff();
        cJSON_AddNumberToObject(root, "vbat", std::round(vbat * 100.0f) / 100.0f);
        cJSON_AddBoolToObject(root, "min_12v_gate_enabled", min_12v_gate_enabled);
        cJSON_AddNumberToObject(root, "min_12v_gate_voltage", std::round(min_12v_gate_voltage * 100.0f) / 100.0f);
        cJSON_AddNumberToObject(root, "low_vbat_cutoff_volts", std::round(low_vbat_cutoff * 100.0f) / 100.0f);
        cJSON_AddStringToObject(root, "can0", logical_bus_to_str(topo.can0));
        cJSON_AddStringToObject(root, "can1", logical_bus_to_str(topo.can1));
        cJSON_AddBoolToObject(root, "mitm_bridge_enabled", g_mitm_bridge_enabled.load(std::memory_order_relaxed));
        cJSON* rb_obj = nullptr;
        for (uint8_t v = 1; v <= 8U; ++v) {
            const RemoteBusBinding& b = topo.remote_buses[v - 1U];
            if (!b.bound()) continue;
            if (!rb_obj) {
                rb_obj = cJSON_AddObjectToObject(root, "remote_buses");
                if (!rb_obj) break;
            }
            cJSON* entry = cJSON_AddObjectToObject(rb_obj, logical_bus_to_str(static_cast<LogicalBus>(v)));
            if (!entry) continue;
            cJSON_AddStringToObject(entry, "relay_id", b.relay_id);
            cJSON_AddNumberToObject(entry, "port", b.port);
        }
        char* str = cJSON_PrintUnformatted(root);
        if (str && strlen(str) > BLE_ATT_ATTR_MAX_LEN && rb_obj) {
            free(str);
            cJSON_DeleteItemFromObject(root, "remote_buses");
            str = cJSON_PrintUnformatted(root);
        }
        cJSON_Delete(root);
        if (str) {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            s_cached_device_info_json.assign(str);
            free(str);
        }
    }
    return flags;
}

static void configure_and_start_advertising(bool force_reconfig) {
    if (s_shutting_down.load(std::memory_order_relaxed) || !s_server) return;

    NimBLEAdvertising* pAdv = NimBLEDevice::getAdvertising();
    if (!pAdv) return;

    size_t active_conns = 0;
    bool pairing_open = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        active_conns = count_active_sessions_locked();
        pairing_open = s_pairing_mode;
    }

    uint8_t flags = compute_adv_flags_and_refresh_info();

    if (active_conns >= MAX_PERIPHERAL_CONNS) {
        if (pAdv->isAdvertising()) {
            pAdv->stop();
        }
        return;
    }

    uint8_t target_suffix[2] = {0, 0};
    const bool relay_pairing = relay_link_is_pairing_open(target_suffix);
    const bool flags_changed = (flags != s_last_adv_flags) ||
                               (target_suffix[0] != s_last_adv_target_suffix[0]) ||
                               (target_suffix[1] != s_last_adv_target_suffix[1]);

    if (force_reconfig || flags_changed) {
        if (pAdv->isAdvertising()) {
            pAdv->stop();
        }

        // Primary ADV packet (<= 31 B): Flags (3 B) + 128-bit Service UUID (18 B) = 21 B
        NimBLEAdvertisementData advData;
        advData.setFlags(BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP);
        advData.addServiceUUID(NimBLEUUID(GATT_SERVICE_UUID));

        // Scan Response packet (<= 31 B): Full device name + compact manufacturer data.
        // Extends to 6 bytes with target_mac_suffix when targeted relay pairing is active;
        // existing mobile app parses bytes 0..3 only and ignores trailing bytes.
        NimBLEAdvertisementData scanData;
        scanData.setName(g_device_id);
        uint8_t mfg[6] = {0xFF, 0xFF, GATT_PROTO_VER, flags, target_suffix[0], target_suffix[1]};
        scanData.setManufacturerData(mfg, relay_pairing ? 6U : 4U);

        pAdv->enableScanResponse(true);
        pAdv->setAdvertisementData(advData);
        pAdv->setScanResponseData(scanData);

        const uint16_t itvl = (s_standby.load(std::memory_order_relaxed) && !pairing_open && !relay_pairing)
            ? ADV_ITVL_STANDBY_UNITS
            : ADV_ITVL_ACTIVE_UNITS;
        pAdv->setMinInterval(itvl);
        pAdv->setMaxInterval(itvl);
        s_last_adv_flags = flags;
        s_last_adv_target_suffix[0] = target_suffix[0];
        s_last_adv_target_suffix[1] = target_suffix[1];
    }

    if (!pAdv->isAdvertising()) {
        if (!pAdv->start(0)) {
            // May fail transiently with BLE_HS_EBUSY while central is connecting/scanning; retry next tick
            s_adv_restart_needed.store(true, std::memory_order_relaxed);
            s_last_adv_retry_ms = now_ms();
        }
    }
}

// ============================================================================
// NimBLE Server & Characteristic Callbacks (Executed on nimble_host task!)
// MUST NEVER call CAN engine, MQTT, WS, NVS, or network_mgr directly.
// ============================================================================
class GattServerCallbacks : public NimBLEServerCallbacks {
    void onConnect(NimBLEServer* pServer, NimBLEConnInfo& connInfo) override {
        (void)pServer;
        uint16_t handle = connInfo.getConnHandle();
        uint16_t mtu = connInfo.getMTU();
        std::string addr = connInfo.getAddress().toString();
        NimBLEAddress id_addr_obj = connInfo.getIdAddress();
        std::string id_addr = id_addr_obj.toString();
        uint8_t id_addr_type = id_addr_obj.getType();
        uint32_t ts = now_ms();

        // Query relay state BEFORE acquiring s_gatt_mutex (lock-ordering safety)
        const bool has_paired_relays = relay_link_has_paired_relays();
        const bool relay_pairing = relay_link_is_pairing_open();
        const bool reserve_relay_slot = has_paired_relays || relay_pairing;
        const bool is_known_relay = relay_link_is_known_peer_addr(id_addr.c_str());

        // Query initial connection parameters BEFORE acquiring s_gatt_mutex
        ble_gap_conn_desc init_desc = {};
        const bool have_init_desc = (ble_gap_conn_find(handle, &init_desc) == 0);

        bool placed = false;
        bool rejected_for_relay_slot = false;
        size_t active = 0;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            const size_t non_relay_conns = count_non_relay_sessions_locked();
            const size_t max_non_relay_conns = reserve_relay_slot
                ? (MAX_PERIPHERAL_CONNS - RESERVED_RELAY_CONNS)
                : MAX_PERIPHERAL_CONNS;
            // Enforce RESERVED_RELAY_CONNS against all non-relay peers (including RPA / new phones):
            //  - When targeted relay pairing is closed, only known paired relays may use the reserved slot.
            //  - When targeted relay pairing is open, allow an unknown peer (potential new relay) into
            //    the reserved slot, while still immediately blocking known enrolled phones.
            const bool block_reserved_slot =
                !is_known_relay && reserve_relay_slot && (non_relay_conns >= max_non_relay_conns) &&
                (!relay_pairing || is_known_enrolled_phone_addr_locked(id_addr));
            if (block_reserved_slot) {
                rejected_for_relay_slot = true;
            } else {
                for (auto& s : s_sessions) {
                    if (!s.in_use) {
                        s = {};
                        s.in_use = true;
                        s.role = is_known_relay ? SessionRole::RELAY : SessionRole::UNKNOWN;
                        s.conn_handle = handle;
                        copy_cstr(s.peer_addr, sizeof(s.peer_addr), addr);
                        copy_cstr(s.peer_id_addr, sizeof(s.peer_id_addr), id_addr);
                        s.peer_id_addr_type = id_addr_type;
                        esp_fill_random(s.nonce, sizeof(s.nonce));
                        s.connected_ms = ts;
                        s.mtu = (mtu >= 23) ? mtu : 23;
                        if (have_init_desc) {
                            s.conn_itvl = init_desc.conn_itvl;
                            s.conn_latency = init_desc.conn_latency;
                            s.conn_params_known = true;
                        }
                        placed = true;
                        break;
                    }
                }
            }
            active = count_active_sessions_locked();
        }

        if (!placed) {
            ESP_LOGW(TAG, "Rejecting peripheral conn handle=%u (%s): %s",
                     handle, addr.c_str(),
                     rejected_for_relay_slot ? "relay slot reserved" : "max slots reached");
            bool queued = false;
            if (s_gatt_rx_queue) {
                GattRxItem item = {};
                item.conn_handle = handle;
                item.char_id = 0xFF; // sentinel: force disconnect
                queued = (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE);
            }
            if (!queued && pServer) {
                pServer->disconnect(handle);
            }
        } else {
            ESP_LOGI(TAG, "Peripheral client connected: handle=%u addr=%s mtu=%u role=%s (active=%zu/%zu)",
                     handle, addr.c_str(), mtu, is_known_relay ? "relay" : "unknown",
                     active, MAX_PERIPHERAL_CONNS);
        }

        if (active < MAX_PERIPHERAL_CONNS) {
            s_adv_restart_needed.store(true, std::memory_order_relaxed);
        }
        ble_mgr_wake_worker();
    }

    void onDisconnect(NimBLEServer* pServer, NimBLEConnInfo& connInfo, int reason) override {
        (void)pServer;
        uint16_t handle = connInfo.getConnHandle();
        uint32_t ts = now_ms();
        std::string phone_id;
        std::string phone_name;
        bool was_near = false;
        bool was_relay = false;

        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(handle);
            if (s) {
                was_relay = (s->role == SessionRole::RELAY);
                if (!was_relay && s->authenticated && s->paak_state == PaakState::NEAR && s->phone_id[0] != '\0') {
                    was_near = true;
                    phone_id = s->phone_id;
                    phone_name = s->phone_name;
                }
                *s = {};
            }
            if (was_near) {
                bool updated = false;
                for (auto& pe : s_pending_paak_exits) {
                    if (pe.phone_id == phone_id) {
                        pe.deadline_ms = ts + PAAK_DISCONNECT_GRACE_MS;
                        updated = true;
                        break;
                    }
                }
                if (!updated && s_pending_paak_exits.size() < MAX_ENROLLED_PHONES) {
                    s_pending_paak_exits.push_back({phone_id, phone_name, ts + PAAK_DISCONNECT_GRACE_MS});
                }
            }
            recompute_subscriber_counts_locked();
        }

        // Notify relay_link directly (s_gatt_mutex is already released) so a full RX queue
        // can never drop a relay disconnect and leave stale READY state behind.
        if (was_relay) {
            relay_link_on_disconnect(handle);
        }

        ESP_LOGI(TAG, "Peripheral client disconnected: handle=%u reason=0x%02x%s",
                 handle, reason,
                 was_relay ? " (relay)" : (was_near ? " (PaaK grace timer armed)" : ""));
        s_adv_restart_needed.store(true, std::memory_order_relaxed);
        ble_mgr_wake_worker();
    }

    void onMTUChange(uint16_t MTU, NimBLEConnInfo& connInfo) override {
        uint16_t handle = connInfo.getConnHandle();
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(handle);
        if (s) {
            s->mtu = (MTU >= 23) ? MTU : 23;
        }
    }

    void onConnParamsUpdate(NimBLEConnInfo& connInfo) override {
        uint16_t handle = connInfo.getConnHandle();
        ble_gap_conn_desc desc = {};
        const bool have_desc = (ble_gap_conn_find(handle, &desc) == 0);
        bool wake_worker = false;
        bool notify_relay = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(handle);
            if (s) {
                ++s->conn_param_update_seq;
                if (have_desc) {
                    s->conn_itvl = desc.conn_itvl;
                    s->conn_latency = desc.conn_latency;
                    s->conn_params_known = true;
                    if (s->role == SessionRole::RELAY) {
                        notify_relay = true;
                    }
                }
                if (s->conn_param_retry_pending) {
                    s->conn_param_retry_after_ms = 0;
                    wake_worker = true;
                }
            }
        }
        if (notify_relay) {
            relay_link_on_conn_params_updated(handle, desc.conn_itvl, desc.conn_latency);
        }
        if (wake_worker) {
            ble_mgr_wake_worker();
        }
    }

    void onAuthenticationComplete(NimBLEConnInfo& connInfo) override {
        NimBLEAddress id_addr_obj = connInfo.getIdAddress();
        std::string id_addr = id_addr_obj.toString();
        uint8_t id_addr_type = id_addr_obj.getType();
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(connInfo.getConnHandle());
            if (s && !id_addr_obj.isNull()) {
                copy_cstr(s->peer_id_addr, sizeof(s->peer_id_addr), id_addr);
                s->peer_id_addr_type = id_addr_type;
            }
        }
        ESP_LOGI(TAG, "BLE link auth complete: handle=%u id=%s enc=%d bonded=%d key_sz=%u",
                 connInfo.getConnHandle(),
                 id_addr.c_str(),
                 connInfo.isEncrypted() ? 1 : 0,
                 connInfo.isBonded() ? 1 : 0,
                 (unsigned)connInfo.getSecKeySize());
    }

    void onIdentity(NimBLEConnInfo& connInfo) override {
        NimBLEAddress id_addr_obj = connInfo.getIdAddress();
        if (id_addr_obj.isNull()) return;
        std::string id_addr = id_addr_obj.toString();
        uint8_t id_addr_type = id_addr_obj.getType();
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(connInfo.getConnHandle());
        if (s) {
            copy_cstr(s->peer_id_addr, sizeof(s->peer_id_addr), id_addr);
            s->peer_id_addr_type = id_addr_type;
        }
    }
} s_server_callbacks;

class InfoCharCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        (void)connInfo;
        PsramString snap;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            snap = s_cached_device_info_json;
        }
        if (snap.empty() || snap.size() > BLE_ATT_ATTR_MAX_LEN) {
            char fallback[96];
            snprintf(fallback, sizeof(fallback), "{\"v\":%u,\"id\":\"%.48s\"}",
                     static_cast<unsigned>(GATT_PROTO_VER), g_device_id.c_str());
            pChar->setValue(fallback);
        } else {
            pChar->setValue(reinterpret_cast<const uint8_t*>(snap.data()), snap.size());
        }
    }
} s_info_callbacks;

class AuthCharCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!connInfo.isEncrypted() || connInfo.getSecKeySize() < 16) {
            pChar->setValue("{\"err\":\"enc_required\"}");
            return;
        }
        uint8_t nonce[16] = {0};
        bool pairing_open = false;
        bool found = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(connInfo.getConnHandle());
            if (s && s->role != SessionRole::RELAY) {
                memcpy(nonce, s->nonce, sizeof(nonce));
                found = true;
            }
            pairing_open = s_pairing_mode;
        }
        if (!found) {
            pChar->setValue("{\"err\":\"no_session\"}");
            return;
        }
        std::string nonce_hex;
        bytes_to_hex(nonce, sizeof(nonce), nonce_hex);
        char buf[96];
        snprintf(buf, sizeof(buf), "{\"nonce\":\"%s\",\"pairing\":%s}",
                 nonce_hex.c_str(), pairing_open ? "true" : "false");
        pChar->setValue(buf);
    }

    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() >= GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_AUTH;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);
        item.data[item.len] = '\0';

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }

    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(connInfo.getConnHandle());
        if (s && s->role != SessionRole::RELAY) {
            s->auth_subscribed = (subValue & 0x0001) != 0;
        }
    }
} s_auth_callbacks;

class CmdCharCallbacks : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() >= GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_CMD;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);
        item.data[item.len] = '\0';

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }
} s_cmd_callbacks;

class StateCharCallbacks : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        bool wake_pm = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(connInfo.getConnHandle());
            if (s && s->role != SessionRole::RELAY) {
                s->state_subscribed = (subValue & 0x0001) != 0;
                if (s->state_subscribed) {
                    s->last_interactive_ms = now_ms_nonzero();
                    wake_pm = s->authenticated && s->role == SessionRole::PHONE;
                }
            }
            recompute_subscriber_counts_locked();
        }
        if (wake_pm) {
            power_mgr_notify_state_changed();
        }
        ble_mgr_wake_worker();
    }
} s_state_callbacks;

class ProvCharCallbacks : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() >= GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_PROV;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);
        item.data[item.len] = '\0';

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }

    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        bool wake_pm = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(connInfo.getConnHandle());
            if (s && s->role != SessionRole::RELAY) {
                s->prov_subscribed = (subValue & 0x0001) != 0;
                if (s->prov_subscribed) {
                    s->last_interactive_ms = now_ms_nonzero();
                    wake_pm = s->authenticated && s->role == SessionRole::PHONE;
                }
            }
            recompute_subscriber_counts_locked();
        }
        if (wake_pm) {
            power_mgr_notify_state_changed();
        }
        ble_mgr_wake_worker();
    }
} s_prov_callbacks;

class CatalogCharCallbacks : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() >= GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_CATALOG;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);
        item.data[item.len] = '\0';

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }

    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        bool wake_pm = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(connInfo.getConnHandle());
            if (s && s->role != SessionRole::RELAY) {
                s->catalog_subscribed = (subValue & 0x0001) != 0;
                if (s->catalog_subscribed) {
                    s->last_interactive_ms = now_ms_nonzero();
                    wake_pm = s->authenticated && s->role == SessionRole::PHONE;
                }
            }
            recompute_subscriber_counts_locked();
        }
        if (wake_pm) {
            power_mgr_notify_state_changed();
        }
        ble_mgr_wake_worker();
    }
} s_catalog_callbacks;

class RelayInfoCharCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        (void)connInfo;
        uint8_t buf[RELAY_INFO_CHAR_LEN] = {0};
        relay_link_fill_info_char(buf);
        pChar->setValue(buf, sizeof(buf));
    }
} s_relay_info_callbacks;

class RelayAuthCharCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!connInfo.isEncrypted() || connInfo.getSecKeySize() < 16) {
            uint8_t err[RELAY_AUTH_ERR_LEN] = {
                static_cast<uint8_t>(RelayAuthOp::ERR),
                static_cast<uint8_t>(RelayAuthErr::ENC_REQUIRED)
            };
            pChar->setValue(err, sizeof(err));
            return;
        }
        uint8_t nonce[16] = {0};
        bool found = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(connInfo.getConnHandle());
            if (s && s->role != SessionRole::PHONE) {
                s->role = SessionRole::RELAY;
                memcpy(nonce, s->nonce, sizeof(nonce));
                found = true;
            }
        }
        if (!found) {
            uint8_t err[RELAY_AUTH_ERR_LEN] = {
                static_cast<uint8_t>(RelayAuthOp::ERR),
                static_cast<uint8_t>(RelayAuthErr::NO_SESSION)
            };
            pChar->setValue(err, sizeof(err));
            return;
        }
        uint8_t buf[RELAY_AUTH_READ_LEN] = {0};
        buf[0] = RELAY_PROTO_VER;
        buf[1] = relay_link_is_pairing_open() ? 1 : 0;
        memcpy(buf + 2, nonce, sizeof(nonce));
        pChar->setValue(buf, sizeof(buf));
    }

    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() > GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_RELAY_AUTH;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }

    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        const bool sub = (subValue & 0x0001) != 0;
        const bool sec_ok = connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16;
        if (sub && !sec_ok) {
            ESP_LOGW(TAG, "Ignoring unencrypted relay auth subscribe (handle=%u)", connInfo.getConnHandle());
            return;
        }
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(connInfo.getConnHandle());
        if (s && s->role != SessionRole::PHONE) {
            if (sub) {
                s->role = SessionRole::RELAY;
            }
            s->relay_auth_subscribed = sub;
        }
    }
} s_relay_auth_callbacks;

class RelayCtrlCharCallbacks : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        const bool sub_notify = (subValue & 0x0001) != 0;
        const bool sub_indicate = (subValue & 0x0002) != 0;
        const bool sub_any = sub_notify || sub_indicate;
        const bool sec_ok = connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16;
        if (sub_any && !sec_ok) {
            ESP_LOGW(TAG, "Ignoring unencrypted relay ctrl subscribe (handle=%u)", connInfo.getConnHandle());
            return;
        }
        const uint16_t handle = connInfo.getConnHandle();
        bool valid_relay = false;
        uint32_t sub_seq = 0;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(handle);
            if (s && s->role != SessionRole::PHONE) {
                if (sub_any) {
                    s->role = SessionRole::RELAY;
                }
                s->relay_ctrl_subscribed = sub_any;
                s->relay_ctrl_indicate = sub_indicate;
                sub_seq = ++s->relay_ctrl_sub_seq;
                valid_relay = true;
            }
        }
        // Notify relay_link directly (s_gatt_mutex is already released) so a full RX queue
        // can never drop a ctrl subscribe and strand the relay in AUTHENTICATED.
        if (valid_relay) {
            relay_link_on_ctrl_subscribed(handle, sub_any, sub_seq);
            ble_mgr_wake_worker();
        }
    }
} s_relay_ctrl_callbacks;

class RelayStatusCharCallbacks : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() > GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_RELAY_STATUS;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }
} s_relay_status_callbacks;

class RelayOtaCharCallbacks : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo, uint16_t subValue) override {
        (void)pChar;
        const bool sub_notify = (subValue & 0x01) != 0;
        const bool sub_indicate = (subValue & 0x02) != 0;
        const bool sub_any = sub_notify || sub_indicate;
        const bool sec_ok = connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16;
        if (sub_any && !sec_ok) {
            ESP_LOGW(TAG, "Ignoring unencrypted relay OTA subscribe (handle=%u)", connInfo.getConnHandle());
            return;
        }
        const uint16_t handle = connInfo.getConnHandle();
        bool valid_relay = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(handle);
            if (s && s->role != SessionRole::PHONE) {
                if (sub_any) {
                    s->role = SessionRole::RELAY;
                }
                s->relay_ota_subscribed = sub_any;
                s->relay_ota_notify = sub_notify;
                s->relay_ota_indicate = sub_indicate;
                valid_relay = true;
            }
        }
        if (valid_relay) {
            relay_link_on_ota_subscribed(handle, sub_any);
            ble_mgr_wake_worker();
        }
    }

    void onWrite(NimBLECharacteristic* pChar, NimBLEConnInfo& connInfo) override {
        if (!s_gatt_rx_queue) return;
        NimBLEAttValue val = pChar->getValue();
        if (val.size() == 0 || val.size() > GATT_RX_MAX_PAYLOAD) return;

        GattRxItem item = {};
        item.conn_handle = connInfo.getConnHandle();
        item.char_id = GATT_CHAR_ID_RELAY_OTA;
        item.sec_ok = (connInfo.isEncrypted() && connInfo.getSecKeySize() >= 16) ? 1 : 0;
        item.len = static_cast<uint16_t>(val.size());
        memcpy(item.data, val.data(), item.len);

        if (xQueueSend(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            ble_mgr_wake_worker();
        }
    }
} s_relay_ota_callbacks;

// ============================================================================
// Worker-Thread Handlers (ble_worker_task — NO mutex held across external calls)
// ============================================================================
static void handle_relay_auth_write(const GattRxItem& item) {
    uint8_t nonce[16] = {0};
    char id_addr[20] = {0};
    uint8_t id_addr_type = 0;
    bool valid_session = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(item.conn_handle);
        if (s && s->role != SessionRole::PHONE) {
            s->role = SessionRole::RELAY;
            memcpy(nonce, s->nonce, sizeof(nonce));
            copy_cstr(id_addr, sizeof(id_addr), s->peer_id_addr[0] ? s->peer_id_addr : s->peer_addr);
            id_addr_type = s->peer_id_addr_type;
            valid_session = true;
        }
    }
    if (!valid_session) {
        return;
    }

    relay_link_on_auth_write(item.conn_handle, item.data, item.len, item.sec_ok != 0,
                             nonce, id_addr, id_addr_type);

    bool kick = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(item.conn_handle);
        if (s && !s->authenticated) {
            if (++s->failed_auth_count >= AUTH_MAX_FAILURES) {
                kick = true;
            }
        }
    }
    if (kick && s_server) {
        ESP_LOGW(TAG, "Disconnecting relay handle=%u after %u failed auth attempts",
                 item.conn_handle, (unsigned)AUTH_MAX_FAILURES);
        s_server->disconnect(item.conn_handle);
    }
}

static void handle_relay_status_write(const GattRxItem& item) {
    bool authed_relay = false;
    bool kick = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(item.conn_handle);
        if (s && s->authenticated && s->role == SessionRole::RELAY && item.sec_ok) {
            authed_relay = true;
        } else if (s) {
            if (++s->failed_auth_count >= AUTH_MAX_FAILURES) {
                kick = true;
            }
        }
    }
    if (!authed_relay) {
        if (kick && s_server) {
            ESP_LOGW(TAG, "Disconnecting unauthenticated handle=%u after unauthorized relay status write",
                     item.conn_handle);
            s_server->disconnect(item.conn_handle);
        }
        return;
    }
    relay_link_on_status_write(item.conn_handle, item.data, item.len, item.sec_ok != 0);
}

static void handle_relay_ota_write(const GattRxItem& item) {
    bool authed_relay = false;
    bool kick = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(item.conn_handle);
        if (s && s->authenticated && s->role == SessionRole::RELAY && item.sec_ok) {
            authed_relay = true;
        } else if (s) {
            if (++s->failed_auth_count >= AUTH_MAX_FAILURES) {
                kick = true;
            }
        }
    }
    if (!authed_relay) {
        if (kick && s_server) {
            ESP_LOGW(TAG, "Disconnecting unauthenticated handle=%u after unauthorized relay OTA write",
                     item.conn_handle);
            s_server->disconnect(item.conn_handle);
        }
        return;
    }
    relay_link_on_ota_write(item.conn_handle, item.data, item.len, item.sec_ok != 0);
}

static void handle_auth_write(const GattRxItem& item) {
    if (!item.sec_ok) {
        send_auth_notify(item.conn_handle, "{\"t\":\"auth_err\",\"reason\":\"enc_required\"}");
        bool kick = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(item.conn_handle);
            if (s && ++s->failed_auth_count >= AUTH_MAX_FAILURES) kick = true;
        }
        if (kick && s_server) s_server->disconnect(item.conn_handle);
        return;
    }

    cJSON* root = cJSON_Parse(reinterpret_cast<const char*>(item.data));
    if (!root) {
        send_auth_notify(item.conn_handle, "{\"t\":\"auth_err\",\"reason\":\"bad_json\"}");
        return;
    }
    cJSON* op_item = cJSON_GetObjectItem(root, "op");
    std::string op = cJSON_IsString(op_item) ? op_item->valuestring : "";

    if (op == "pair") {
        cJSON* name_item = cJSON_GetObjectItem(root, "name");
        std::string req_name = (cJSON_IsString(name_item) && name_item->valuestring[0] != '\0')
            ? std::string(name_item->valuestring).substr(0, 32)
            : "Phone";
        cJSON_Delete(root);

        const bool reserve_relay_slot = relay_link_has_paired_relays() || relay_link_is_pairing_open();
        const size_t max_phone_conns = reserve_relay_slot
            ? (MAX_PERIPHERAL_CONNS - RESERVED_RELAY_CONNS)
            : MAX_PERIPHERAL_CONNS;

        bool allowed = false;
        bool kick_slot = false;
        const char* deny_reason = "pairing_closed";
        std::string new_phone_id;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(item.conn_handle);
            if (!s) {
                deny_reason = "no_session";
            } else if (s->role == SessionRole::RELAY) {
                deny_reason = "role_mismatch";
            } else if (count_phone_sessions_locked(item.conn_handle) >= max_phone_conns) {
                deny_reason = "relay_slot_reserved";
                kick_slot = true;
            } else if (!s_pairing_mode) {
                deny_reason = "pairing_closed";
            } else if (s_enrolled_phones.size() >= MAX_ENROLLED_PHONES) {
                deny_reason = "max_phones";
            } else {
                // Generate unique 12-char lowercase hex phone_id
                for (int attempt = 0; attempt < 8; ++attempt) {
                    uint8_t id_bytes[6];
                    esp_fill_random(id_bytes, sizeof(id_bytes));
                    std::string cand;
                    bytes_to_hex(id_bytes, sizeof(id_bytes), cand);
                    if (!find_enrolled_locked(cand)) {
                        new_phone_id = cand;
                        allowed = true;
                        break;
                    }
                }
            }
        }

        if (!allowed) {
            char err_buf[64];
            snprintf(err_buf, sizeof(err_buf), "{\"t\":\"pair_err\",\"reason\":\"%s\"}", deny_reason);
            send_auth_notify(item.conn_handle, err_buf);
            if (kick_slot && s_server) {
                s_server->disconnect(item.conn_handle);
            }
            return;
        }

        uint8_t secret[32];
        esp_fill_random(secret, sizeof(secret));
        if (!cred_store_set_ble_phone_key(new_phone_id, secret)) {
            mbedtls_platform_zeroize(secret, sizeof(secret));
            send_auth_notify(item.conn_handle, "{\"t\":\"pair_err\",\"reason\":\"storage_failed\"}");
            return;
        }

        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            EnrolledPhone ep;
            ep.phone_id = new_phone_id;
            ep.name = req_name;

            GattSession* s = find_session_locked(item.conn_handle);
            if (s) {
                s->role = SessionRole::PHONE;
                s->authenticated = true;
                s->failed_auth_count = 0;
                if (s->state_subscribed || s->prov_subscribed || s->catalog_subscribed) {
                    s->last_interactive_ms = now_ms_nonzero();
                }
                copy_cstr(s->phone_id, sizeof(s->phone_id), new_phone_id);
                copy_cstr(s->phone_name, sizeof(s->phone_name), req_name);
                if (s->peer_id_addr[0] != '\0') {
                    ep.peer_id_addr = s->peer_id_addr;
                    ep.peer_id_addr_type = s->peer_id_addr_type;
                }
            }
            s_enrolled_phones.push_back(ep);
            // Close Pairing Mode immediately once a phone enrolls
            s_pairing_mode = false;
            s_pairing_deadline_ms = 0;
            recompute_subscriber_counts_locked();
        }
        power_mgr_request_active(15000U);
        persist_enrolled_phones();
        s_adv_refresh_needed.store(true, std::memory_order_relaxed);

        std::string key_hex;
        bytes_to_hex(secret, sizeof(secret), key_hex);
        mbedtls_platform_zeroize(secret, sizeof(secret));

        std::string resp = "{\"t\":\"pair_ok\",\"phone_id\":\"" + new_phone_id + "\",\"key\":\"" + key_hex + "\"}";
        mbedtls_platform_zeroize(&key_hex[0], key_hex.size());
        send_auth_notify(item.conn_handle, resp);
        mbedtls_platform_zeroize(&resp[0], resp.size());

        ESP_LOGI(TAG, "Enrolled BLE phone '%s' (id=%s); Pairing Mode closed",
                 req_name.c_str(), new_phone_id.c_str());
        return;
    }

    if (op == "auth") {
        cJSON* pid_item = cJSON_GetObjectItem(root, "phone_id");
        cJSON* mac_item = cJSON_GetObjectItem(root, "mac");
        std::string pid = cJSON_IsString(pid_item) ? pid_item->valuestring : "";
        std::string mac_hex = cJSON_IsString(mac_item) ? mac_item->valuestring : "";
        cJSON_Delete(root);

        const bool reserve_relay_slot = relay_link_has_paired_relays() || relay_link_is_pairing_open();
        const size_t max_phone_conns = reserve_relay_slot
            ? (MAX_PERIPHERAL_CONNS - RESERVED_RELAY_CONNS)
            : MAX_PERIPHERAL_CONNS;

        uint8_t provided_mac[32] = {0};
        uint8_t nonce[16] = {0};
        std::string phone_name;
        bool enrolled_ok = false;
        bool slot_reserved = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(item.conn_handle);
            EnrolledPhone* ep = find_enrolled_locked(pid);
            if (s && s->role != SessionRole::RELAY && ep) {
                if (count_phone_sessions_locked(item.conn_handle) >= max_phone_conns) {
                    slot_reserved = true;
                } else {
                    memcpy(nonce, s->nonce, sizeof(nonce));
                    phone_name = ep->name;
                    enrolled_ok = true;
                }
            }
        }

        if (slot_reserved) {
            send_auth_notify(item.conn_handle, "{\"t\":\"auth_err\",\"reason\":\"relay_slot_reserved\"}");
            if (s_server) s_server->disconnect(item.conn_handle);
            return;
        }

        bool valid = false;
        if (enrolled_ok && hex_to_bytes(mac_hex.c_str(), provided_mac, sizeof(provided_mac))) {
            uint8_t key[32] = {0};
            uint8_t expected_mac[32] = {0};
            if (cred_store_get_ble_phone_key(pid, key) &&
                cred_store_hmac_sha256(key, sizeof(key), nonce, sizeof(nonce), expected_mac)) {
                valid = cred_store_ct_equal(expected_mac, provided_mac, sizeof(expected_mac));
            }
            mbedtls_platform_zeroize(key, sizeof(key));
            mbedtls_platform_zeroize(expected_mac, sizeof(expected_mac));
        }

        if (valid) {
            bool cancelled_exit = false;
            bool wake_pm = false;
            bool peer_addr_updated = false;
            {
                std::lock_guard<std::mutex> lock(s_gatt_mutex);
                GattSession* s = find_session_locked(item.conn_handle);
                if (s) {
                    s->role = SessionRole::PHONE;
                    s->authenticated = true;
                    s->failed_auth_count = 0;
                    if (s->state_subscribed || s->prov_subscribed || s->catalog_subscribed) {
                        s->last_interactive_ms = now_ms_nonzero();
                        wake_pm = true;
                    }
                    copy_cstr(s->phone_id, sizeof(s->phone_id), pid);
                    copy_cstr(s->phone_name, sizeof(s->phone_name), phone_name);
                    EnrolledPhone* ep = find_enrolled_locked(pid);
                    if (ep && s->peer_id_addr[0] != '\0' &&
                        (ep->peer_id_addr != s->peer_id_addr || ep->peer_id_addr_type != s->peer_id_addr_type)) {
                        ep->peer_id_addr = s->peer_id_addr;
                        ep->peer_id_addr_type = s->peer_id_addr_type;
                        peer_addr_updated = true;
                    }
                    for (auto it = s_pending_paak_exits.begin(); it != s_pending_paak_exits.end(); ++it) {
                        if (it->phone_id == pid) {
                            s->paak_state = PaakState::NEAR;
                            s_pending_paak_exits.erase(it);
                            cancelled_exit = true;
                            break;
                        }
                    }
                }
                recompute_subscriber_counts_locked();
            }
            if (peer_addr_updated) {
                persist_enrolled_phones();
            }
            if (wake_pm) {
                power_mgr_notify_state_changed();
            }
            cJSON* ok_obj = cJSON_CreateObject();
            if (ok_obj) {
                cJSON_AddStringToObject(ok_obj, "t", "auth_ok");
                cJSON_AddStringToObject(ok_obj, "phone_id", pid.c_str());
                cJSON_AddStringToObject(ok_obj, "name", phone_name.c_str());
                char* out = cJSON_PrintUnformatted(ok_obj);
                cJSON_Delete(ok_obj);
                if (out) {
                    send_auth_notify(item.conn_handle, out);
                    free(out);
                }
            }
            ESP_LOGI(TAG, "Authenticated BLE phone '%s' (id=%s, handle=%u%s)",
                     phone_name.c_str(), pid.c_str(), item.conn_handle,
                     cancelled_exit ? ", PaaK grace resumed" : "");
        } else {
            bool kick = false;
            {
                std::lock_guard<std::mutex> lock(s_gatt_mutex);
                GattSession* s = find_session_locked(item.conn_handle);
                if (s && ++s->failed_auth_count >= AUTH_MAX_FAILURES) {
                    kick = true;
                }
            }
            send_auth_notify(item.conn_handle, "{\"t\":\"auth_err\",\"reason\":\"invalid_mac\"}");
            if (kick && s_server) {
                ESP_LOGW(TAG, "Disconnecting handle=%u after %u failed auth attempts",
                         item.conn_handle, (unsigned)AUTH_MAX_FAILURES);
                s_server->disconnect(item.conn_handle);
            }
        }
        return;
    }

    if (op == "unpair") {
        cJSON* pid_item = cJSON_GetObjectItem(root, "phone_id");
        std::string target_pid = cJSON_IsString(pid_item) ? pid_item->valuestring : "";
        cJSON_Delete(root);

        bool authed = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(item.conn_handle);
            authed = (s && s->authenticated);
        }
        if (!authed) {
            send_auth_notify(item.conn_handle, "{\"t\":\"auth_err\",\"reason\":\"not_authenticated\"}");
            return;
        }
        bool ok = ble_gatt_srv_delete_phone(target_pid);
        char buf[96];
        snprintf(buf, sizeof(buf), "{\"t\":\"%s\",\"phone_id\":\"%s\"}",
                 ok ? "unpair_ok" : "unpair_err", target_pid.c_str());
        send_auth_notify(item.conn_handle, buf);
        return;
    }

    cJSON_Delete(root);
    send_auth_notify(item.conn_handle, "{\"t\":\"auth_err\",\"reason\":\"unknown_op\"}");
}

static void handle_cmd_write(const GattRxItem& item) {
    bool authed = false;
    bool kick = false;
    int8_t last_rssi = -100;
    PaakState pst = PaakState::AWAY;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(item.conn_handle);
        if (s && s->authenticated && s->role == SessionRole::PHONE && item.sec_ok) {
            authed = true;
            last_rssi = s->last_rssi;
            pst = s->paak_state;
        } else if (s) {
            if (++s->failed_auth_count >= AUTH_MAX_FAILURES) {
                kick = true;
            }
        }
    }
    if (!authed) {
        if (kick && s_server) {
            ESP_LOGW(TAG, "Disconnecting unauthenticated handle=%u after unauthorized COMMAND writes",
                     item.conn_handle);
            s_server->disconnect(item.conn_handle);
        }
        return;
    }

    cJSON* root = cJSON_Parse(reinterpret_cast<const char*>(item.data));
    if (!root) return;

    cJSON* op_item = cJSON_GetObjectItem(root, "op");
    cJSON* id_item = cJSON_GetObjectItem(root, "id");
    std::string op = cJSON_IsString(op_item) ? op_item->valuestring : "";
    int req_id = cJSON_IsNumber(id_item) ? id_item->valueint : 0;

    // Background parked-location updates should not wake Active tier / Wi-Fi for 60s;
    // interactive user operations (cmd, state_sync, ping, nav, notify) refresh the activity window immediately.
    if (op != "location") {
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(item.conn_handle);
            if (s && s->authenticated) {
                s->last_interactive_ms = now_ms_nonzero();
                recompute_subscriber_counts_locked();
            }
        }
        promote_session_conn_params_fast(item.conn_handle);
        power_mgr_request_active(15000U);
    }

    if (op == "cmd") {
        cJSON* entity_item = cJSON_GetObjectItem(root, "entity");
        cJSON* cmd_item = cJSON_GetObjectItem(root, "command");
        cJSON* mode_item = cJSON_GetObjectItem(root, "mode");
        cJSON* action_item = cJSON_GetObjectItem(root, "action");

        bool queued = false;
        if (cJSON_IsString(entity_item) && entity_item->valuestring[0] != '\0') {
            std::string entity_str = entity_item->valuestring;
            std::string cmd_str = cJSON_IsString(cmd_item) ? cmd_item->valuestring : "";
            const bool has_mode = cJSON_IsString(mode_item) && mode_item->valuestring[0] != '\0';
            const bool has_action = cJSON_IsString(action_item) && action_item->valuestring[0] != '\0';
            const bool is_precon = (entity_str == "battery_preconditioning" || entity_str == "precondition");
            if ((has_mode || has_action) && (is_precon || cmd_str.empty()) &&
                (cmd_str.empty() || cmd_str[0] != '{')) {
                cJSON* fwd = cJSON_CreateObject();
                if (fwd) {
                    if (has_mode) cJSON_AddStringToObject(fwd, "mode", mode_item->valuestring);
                    if (has_action) cJSON_AddStringToObject(fwd, "action", action_item->valuestring);
                    char* fwd_str = cJSON_PrintUnformatted(fwd);
                    cJSON_Delete(fwd);
                    if (fwd_str) {
                        cmd_str = fwd_str;
                        free(fwd_str);
                    }
                }
            }
            queued = queue_entity_command(entity_str, cmd_str);
        }
        cJSON_Delete(root);

        char ack[64];
        snprintf(ack, sizeof(ack), "{\"t\":\"ack\",\"id\":%d,\"ok\":%s}", req_id, queued ? "true" : "false");
        send_framed_event(item.conn_handle, ack);
        return;
    }

    if (op == "location") {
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
        if (cJSON_IsNumber(la) && cJSON_IsNumber(lo) &&
            std::isfinite(la->valuedouble) && std::isfinite(lo->valuedouble)) {
            float acc = -1.0f;
            if (cJSON_IsNumber(ac) && std::isfinite(ac->valuedouble) && ac->valuedouble >= 0.0) {
                acc = static_cast<float>(ac->valuedouble);
            }
            uint64_t ts_ms = 0;
            if (cJSON_IsNumber(ts) && std::isfinite(ts->valuedouble) && ts->valuedouble > 0.0) {
                const double tv = ts->valuedouble;
                ts_ms = (tv < 1e12) ? static_cast<uint64_t>(tv * 1000.0) : static_cast<uint64_t>(tv);
            }
            ok = can_engine_update_phone_location(la->valuedouble, lo->valuedouble, acc, ts_ms);
        }
        cJSON_Delete(root);
        char ack[64];
        snprintf(ack, sizeof(ack), "{\"t\":\"ack\",\"id\":%d,\"ok\":%s}", req_id, ok ? "true" : "false");
        send_framed_event(item.conn_handle, ack);
        return;
    }

    if (op == "ping") {
        cJSON_Delete(root);
        char pong[96];
        snprintf(pong, sizeof(pong), "{\"t\":\"pong\",\"id\":%d,\"rssi\":%d,\"paak\":\"%s\"}",
                 req_id, (int)last_rssi, paak_state_str(pst));
        send_framed_event(item.conn_handle, pong);
        return;
    }

    if (op == "state_sync") {
        PsramVector<std::string> filter;
        cJSON* ents = cJSON_GetObjectItem(root, "entities");
        if (cJSON_IsArray(ents)) {
            cJSON* e = nullptr;
            cJSON_ArrayForEach(e, ents) {
                if (cJSON_IsString(e) && e->valuestring[0] != '\0') {
                    filter.emplace_back(e->valuestring);
                }
            }
        }
        cJSON_Delete(root);

        auto cache = get_live_state_cache();
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            for (const auto& entity : global_catalog) {
                if (!entity.current_state.empty() && entity.current_state != "Unknown") {
                    if (cache.find(entity.id) == cache.end()) {
                        cache[entity.id] = entity.current_state;
                    }
                }
            }
        }
        if (cache.find("cond_aux_12v_battery") == cache.end()) {
            char vbat_buf[16];
            vbat_sensor_get_last_str_copy(vbat_buf, sizeof(vbat_buf));
            if (vbat_buf[0] != '\0' && strcmp(vbat_buf, "Unknown") != 0) {
                cache["cond_aux_12v_battery"] = vbat_buf;
            }
        }

        cJSON* resp = cJSON_CreateObject();
        if (resp) {
            cJSON_AddStringToObject(resp, "t", "sync");
            cJSON_AddNumberToObject(resp, "id", req_id);
            cJSON* states = cJSON_CreateObject();
            if (states) {
                size_t approx_bytes = 32;
                constexpr size_t kMaxSyncBytes = 2400;
                if (!filter.empty()) {
                    for (const auto& k : filter) {
                        auto it = cache.find(k);
                        if (it != cache.end() && !it->second.empty() && it->second != "Unknown") {
                            size_t add = k.size() + it->second.size() + 8;
                            if (approx_bytes + add > kMaxSyncBytes) break;
                            cJSON_AddStringToObject(states, k.c_str(), it->second.c_str());
                            approx_bytes += add;
                        }
                    }
                } else {
                    for (const auto& kv : cache) {
                        if (kv.second.empty() || kv.second == "Unknown") continue;
                        size_t add = kv.first.size() + kv.second.size() + 8;
                        if (approx_bytes + add > kMaxSyncBytes) break;
                        cJSON_AddStringToObject(states, kv.first.c_str(), kv.second.c_str());
                        approx_bytes += add;
                    }
                }
                cJSON_AddItemToObject(resp, "states", states);
            }
            char* out = cJSON_PrintUnformatted(resp);
            cJSON_Delete(resp);
            if (out) {
                send_framed_event(item.conn_handle, out);
                free(out);
            }
        }
        return;
    }

    if (op == "nav") {
        cJSON* act = cJSON_GetObjectItem(root, "action");
        if (act && cJSON_IsString(act) && strcmp(act->valuestring, "clear") == 0) {
            cJSON_Delete(root);
            hud_nav_clear();
            char ack[64];
            snprintf(ack, sizeof(ack), "{\"t\":\"ack\",\"id\":%d,\"ok\":true}", req_id);
            send_framed_event(item.conn_handle, ack);
            return;
        }

        hud_nav_instruction_t instr = {};
        instr.distance_meters = 0xFFFF;
        auto clamp_u16 = [](cJSON* field, uint16_t max_val, uint16_t fallback) -> uint16_t {
            if (!field || !cJSON_IsNumber(field) || !std::isfinite(field->valuedouble)) return fallback;
            double v = field->valuedouble;
            if (v < 0.0) return 0;
            if (v > static_cast<double>(max_val)) return max_val;
            return static_cast<uint16_t>(v);
        };

        cJSON* icon_item = cJSON_GetObjectItem(root, "icon");
        instr.icon = (icon_item && cJSON_IsNumber(icon_item) && std::isfinite(icon_item->valuedouble))
            ? static_cast<hud_maneuver_icon_t>(clamp_u16(icon_item, 255, HUD_MANEUVER_STRAIGHT))
            : HUD_MANEUVER_STRAIGHT;

        cJSON* dir_item = cJSON_GetObjectItem(root, "direction");
        if (!dir_item) dir_item = cJSON_GetObjectItem(root, "direction_deg");
        if (!dir_item) dir_item = cJSON_GetObjectItem(root, "heading");
        instr.direction_deg = clamp_u16(dir_item, 65535, 0);

        cJSON* dist_item = cJSON_GetObjectItem(root, "distance");
        if (!dist_item) dist_item = cJSON_GetObjectItem(root, "distance_meters");
        instr.distance_meters = clamp_u16(dist_item, 65535, 0xFFFF);

        cJSON* unit_item = cJSON_GetObjectItem(root, "unit");
        if (unit_item && cJSON_IsString(unit_item)) {
            if (strcmp(unit_item->valuestring, "imperial") == 0 ||
                strcmp(unit_item->valuestring, "mi") == 0 ||
                strcmp(unit_item->valuestring, "ft") == 0) {
                instr.use_imperial_units = true;
            }
        }

        cJSON* bars_item = cJSON_GetObjectItem(root, "bars");
        instr.bar_graph = static_cast<uint8_t>(clamp_u16(bars_item, 255, 0));

        cJSON* spd_item = cJSON_GetObjectItem(root, "speed_limit");
        instr.speed_limit_kph = static_cast<uint8_t>(clamp_u16(spd_item, 255, 0));

        cJSON* cam_item = cJSON_GetObjectItem(root, "camera_alert");
        if (cam_item && cJSON_IsBool(cam_item)) instr.speed_camera_alert = cJSON_IsTrue(cam_item);

        cJSON* street_item = cJSON_GetObjectItem(root, "street");
        if (street_item && cJSON_IsString(street_item)) instr.street_name = street_item->valuestring;

        cJSON* lanes_item = cJSON_GetObjectItem(root, "lanes");
        if (!lanes_item) lanes_item = cJSON_GetObjectItem(root, "num_lanes");
        if (lanes_item && cJSON_IsNumber(lanes_item) && std::isfinite(lanes_item->valuedouble)) {
            int lv = static_cast<int>(lanes_item->valuedouble);
            instr.num_lanes = static_cast<uint8_t>(lv < 0 ? 0 : (lv > 8 ? 8 : lv));
        }

        cJSON* lane_dirs = cJSON_GetObjectItem(root, "lane_directions");
        if (lane_dirs && cJSON_IsArray(lane_dirs)) {
            int n = cJSON_GetArraySize(lane_dirs);
            if (instr.num_lanes == 0 && n > 0) instr.num_lanes = static_cast<uint8_t>(std::min(n, 8));
            for (int i = 0; i < n && i < 8; ++i) {
                instr.lane_directions[i] = static_cast<uint8_t>(clamp_u16(cJSON_GetArrayItem(lane_dirs, i), 255, 0));
            }
        }

        cJSON* lane_recs = cJSON_GetObjectItem(root, "lane_recommended");
        if (lane_recs && cJSON_IsArray(lane_recs)) {
            int n = cJSON_GetArraySize(lane_recs);
            if (instr.num_lanes == 0 && n > 0) instr.num_lanes = static_cast<uint8_t>(std::min(n, 8));
            for (int i = 0; i < n && i < 8; ++i) {
                cJSON* elem = cJSON_GetArrayItem(lane_recs, i);
                if (elem && cJSON_IsBool(elem)) {
                    instr.lane_recommended[i] = cJSON_IsTrue(elem) ? 1 : 0;
                } else {
                    instr.lane_recommended[i] = static_cast<uint8_t>(clamp_u16(elem, 255, 0));
                }
            }
        }
        instr.has_lane_guidance = (instr.num_lanes > 0);

        cJSON* plat = cJSON_GetObjectItem(root, "platform");
        if (plat && cJSON_IsString(plat)) {
            if (strcmp(plat->valuestring, "gen2") == 0 || strcmp(plat->valuestring, "ccan") == 0) {
                hud_nav_set_platform(HUD_PLATFORM_GEN2_CCAN);
            } else if (strcmp(plat->valuestring, "egmp") == 0 || strcmp(plat->valuestring, "canfd") == 0) {
                hud_nav_set_platform(HUD_PLATFORM_EGMP_CANFD);
            }
        }

        cJSON* ar_horizon = cJSON_GetObjectItem(root, "ar_horizon");
        if (ar_horizon && cJSON_IsString(ar_horizon)) {
            if (strcmp(ar_horizon->valuestring, "block") == 0) {
                hud_nav_set_ar_horizon_mode(HUD_AR_HORIZON_BLOCK);
            } else if (strcmp(ar_horizon->valuestring, "passthrough") == 0) {
                hud_nav_set_ar_horizon_mode(HUD_AR_HORIZON_PASSTHROUGH);
            } else if (strcmp(ar_horizon->valuestring, "auto") == 0) {
                hud_nav_set_ar_horizon_mode(HUD_AR_HORIZON_AUTO);
            }
        }

        // Call hud_nav_update while root is still alive (instr.street_name points into root)
        bool ok = hud_nav_update(&instr);
        cJSON_Delete(root);
        char ack[64];
        snprintf(ack, sizeof(ack), "{\"t\":\"ack\",\"id\":%d,\"ok\":%s}", req_id, ok ? "true" : "false");
        send_framed_event(item.conn_handle, ack);
        return;
    }

    if (op == "notify") {
        cJSON* msg_item = cJSON_GetObjectItem(root, "message");
        if (!msg_item) msg_item = cJSON_GetObjectItem(root, "text");
        std::string msg = (msg_item && cJSON_IsString(msg_item)) ? msg_item->valuestring : "";

        cJSON* sub_item = cJSON_GetObjectItem(root, "subtitle");
        std::string subtitle = (sub_item && cJSON_IsString(sub_item)) ? sub_item->valuestring : "";

        cJSON* sty_item = cJSON_GetObjectItem(root, "style");
        if (!sty_item) sty_item = cJSON_GetObjectItem(root, "popup_style");
        std::string style_str = (sty_item && cJSON_IsString(sty_item)) ? sty_item->valuestring : "";
        track_popup_style_t style = track_popup_parse_style(style_str.c_str());

        cJSON* lvl_item = cJSON_GetObjectItem(root, "level");
        std::string lvl = (lvl_item && cJSON_IsString(lvl_item)) ? lvl_item->valuestring : "info";

        int32_t hold_ms = 0;
        cJSON* hold_item = cJSON_GetObjectItem(root, "hold_ms");
        if (hold_item && cJSON_IsNumber(hold_item) && std::isfinite(hold_item->valuedouble) && hold_item->valuedouble > 0.0) {
            double v = hold_item->valuedouble;
            if (v < static_cast<double>(TRACK_POPUP_MIN_HOLD_MS)) {
                hold_ms = static_cast<int32_t>(TRACK_POPUP_MIN_HOLD_MS);
            } else if (v > static_cast<double>(TRACK_POPUP_MAX_HOLD_MS)) {
                hold_ms = static_cast<int32_t>(TRACK_POPUP_MAX_HOLD_MS);
            } else {
                hold_ms = static_cast<int32_t>(std::llround(v));
            }
        }
        cJSON_Delete(root);

        bool ok = false;
        if (!msg.empty()) {
            if (lvl == "warning" || lvl == "warn") {
                ok = track_popup_show_warning_styled(style, msg.c_str(), subtitle.empty() ? nullptr : subtitle.c_str(), hold_ms);
            } else if (lvl == "error" || lvl == "err") {
                ok = track_popup_show_error_styled(style, msg.c_str(), subtitle.empty() ? nullptr : subtitle.c_str(), hold_ms);
            } else if (lvl == "none" || lvl == "raw" || lvl == "plain") {
                ok = track_popup_show_styled(style, msg.c_str(), subtitle.empty() ? nullptr : subtitle.c_str(), hold_ms);
            } else {
                ok = track_popup_show_info_styled(style, msg.c_str(), subtitle.empty() ? nullptr : subtitle.c_str(), hold_ms);
            }
        }
        char ack[64];
        snprintf(ack, sizeof(ack), "{\"t\":\"ack\",\"id\":%d,\"ok\":%s}", req_id, ok ? "true" : "false");
        send_framed_event(item.conn_handle, ack);
        return;
    }

    cJSON_Delete(root);
    char err_ack[64];
    snprintf(err_ack, sizeof(err_ack), "{\"t\":\"ack\",\"id\":%d,\"ok\":false}", req_id);
    send_framed_event(item.conn_handle, err_ack);
}

static bool require_authenticated_session(const GattRxItem& item, std::string* out_phone_id = nullptr) {
    bool authed = false;
    bool kick = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(item.conn_handle);
        if (s && s->authenticated && s->role == SessionRole::PHONE && item.sec_ok) {
            authed = true;
            s->last_interactive_ms = now_ms_nonzero();
            recompute_subscriber_counts_locked();
            if (out_phone_id) {
                *out_phone_id = s->phone_id;
            }
        } else if (s) {
            if (++s->failed_auth_count >= AUTH_MAX_FAILURES) {
                kick = true;
            }
        }
    }
    if (authed) {
        promote_session_conn_params_fast(item.conn_handle);
    } else if (kick && s_server) {
        ESP_LOGW(TAG, "Disconnecting unauthenticated handle=%u after unauthorized GATT write (char_id=%u)",
                 item.conn_handle, (unsigned)item.char_id);
        s_server->disconnect(item.conn_handle);
    }
    return authed;
}

static bool is_session_channel_ready(uint16_t conn_handle, NotifyChannel ch) {
    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    GattSession* s = find_session_locked(conn_handle);
    return (s && s->authenticated && is_channel_subscribed_locked(*s, ch));
}

static const char* map_wifi_state(const NetworkStatusInfo& net) {
    if (net.switching || net.switch_state == "switching") return "connecting";
    if (net.sta_connected) return "connected";
    if (net.switch_state == "failed") return "failed";
    return "disconnected";
}

static void send_wifi_status_notify(uint16_t conn_handle,
                                    int req_id,
                                    bool include_known,
                                    const char* state_override = nullptr,
                                    const char* ssid_override = nullptr,
                                    const char* error_override = nullptr) {
    NetworkStatusInfo net = network_mgr_get_status();
    const char* state_str = state_override ? state_override : map_wifi_state(net);
    const std::string ssid_val = ssid_override
        ? std::string(ssid_override)
        : ((strcmp(state_str, "connecting") == 0 || strcmp(state_str, "failed") == 0) && !net.target_ssid.empty()
               ? net.target_ssid
               : net.sta_ssid);
    const std::string err_val = error_override ? std::string(error_override) : net.switch_error;

    cJSON* obj = cJSON_CreateObject();
    if (!obj) return;
    cJSON_AddStringToObject(obj, "t", "wifi_status");
    cJSON_AddNumberToObject(obj, "id", req_id);
    cJSON_AddStringToObject(obj, "state", state_str);
    cJSON_AddStringToObject(obj, "ssid", ssid_val.c_str());
    cJSON_AddStringToObject(obj, "ip", net.sta_connected ? net.sta_ip.c_str() : "");
    cJSON_AddNumberToObject(obj, "rssi", net.sta_connected ? net.sta_rssi : 0);
    cJSON_AddStringToObject(obj, "mdns", net.mdns_host.c_str());
    cJSON_AddBoolToObject(obj, "ap_active", net.ap_active);
    cJSON_AddStringToObject(obj, "ap_ssid", net.ap_ssid.c_str());
    if (!err_val.empty() && strcmp(state_str, "failed") == 0) {
        cJSON_AddStringToObject(obj, "error", err_val.c_str());
    }

    if (include_known) {
        std::vector<KnownNetwork> known = network_mgr_get_known_networks();
        cJSON* arr = cJSON_CreateArray();
        if (arr) {
            for (const auto& kn : known) {
                cJSON* itm = cJSON_CreateObject();
                if (!itm) continue;
                cJSON_AddStringToObject(itm, "ssid", kn.ssid.c_str());
                cJSON_AddNumberToObject(itm, "priority", kn.priority);
                cJSON_AddItemToArray(arr, itm);
            }
            cJSON_AddItemToObject(obj, "known", arr);
        }
    }

    char* printed = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    if (printed) {
        send_framed_provision(conn_handle, printed);
        free(printed);
    }
}

static void handle_provision_write(const GattRxItem& item) {
    std::string session_phone_id;
    if (!require_authenticated_session(item, &session_phone_id)) {
        return;
    }
    // Wake Active tier immediately so Wi-Fi scan/connect, PaaK edits, and standby-paused SoftAP recovery are instant
    power_mgr_request_active(15000U);

    cJSON* root = cJSON_Parse(reinterpret_cast<const char*>(item.data));
    if (!root) {
        send_framed_provision(item.conn_handle, "{\"t\":\"prov_err\",\"id\":0,\"reason\":\"bad_json\"}");
        return;
    }

    cJSON* op_item = cJSON_GetObjectItem(root, "op");
    cJSON* id_item = cJSON_GetObjectItem(root, "id");
    std::string op = cJSON_IsString(op_item) ? op_item->valuestring : "";
    int req_id = cJSON_IsNumber(id_item) ? id_item->valueint : 0;

    if (op == "wifi_scan") {
        cJSON_Delete(root);
        bool started = network_mgr_start_scan();
        if (started || network_mgr_is_scanning()) {
            s_wifi_scan_wait.active = true;
            s_wifi_scan_wait.conn_handle = item.conn_handle;
            s_wifi_scan_wait.req_id = req_id;
            s_wifi_scan_wait.started_ms = now_ms();
            char buf[80];
            snprintf(buf, sizeof(buf), "{\"t\":\"wifi_scan\",\"id\":%d,\"state\":\"scanning\"}", req_id);
            send_framed_provision(item.conn_handle, buf);
        } else {
            char buf[96];
            snprintf(buf, sizeof(buf), "{\"t\":\"wifi_scan\",\"id\":%d,\"state\":\"error\",\"reason\":\"busy\"}", req_id);
            send_framed_provision(item.conn_handle, buf);
        }
        return;
    }

    if (op == "wifi_add") {
        cJSON* ssid_item = cJSON_GetObjectItem(root, "ssid");
        cJSON* pass_item = cJSON_GetObjectItem(root, "password");
        cJSON* prio_item = cJSON_GetObjectItem(root, "priority");
        cJSON* keep_item = cJSON_GetObjectItem(root, "keep_password");
        cJSON* conn_item = cJSON_GetObjectItem(root, "connect");

        std::string ssid = cJSON_IsString(ssid_item) ? ssid_item->valuestring : "";
        std::string password = cJSON_IsString(pass_item) ? pass_item->valuestring : "";
        int priority = cJSON_IsNumber(prio_item) ? std::clamp(prio_item->valueint, 1, 100) : 50;
        bool keep_password = cJSON_IsBool(keep_item) ? cJSON_IsTrue(keep_item) : false;
        bool connect_now = cJSON_IsBool(conn_item) ? cJSON_IsTrue(conn_item) : true;
        cJSON_Delete(root);

        if (ssid.empty() || ssid.size() > 32 || password.size() > 64) {
            if (!password.empty()) mbedtls_platform_zeroize(&password[0], password.size());
            char buf[96];
            snprintf(buf, sizeof(buf), "{\"t\":\"wifi_add_err\",\"id\":%d,\"reason\":\"invalid_params\"}", req_id);
            send_framed_provision(item.conn_handle, buf);
            return;
        }

        bool ok = network_mgr_add_known_network(ssid, password, priority, keep_password, connect_now);
        if (!password.empty()) mbedtls_platform_zeroize(&password[0], password.size());

        if (!ok) {
            char buf[96];
            snprintf(buf, sizeof(buf), "{\"t\":\"wifi_add_err\",\"id\":%d,\"reason\":\"save_failed\"}", req_id);
            send_framed_provision(item.conn_handle, buf);
            return;
        }

        s_adv_refresh_needed.store(true, std::memory_order_relaxed);
        if (connect_now) {
            const uint32_t ts = now_ms();
            s_wifi_watch.active = true;
            s_wifi_watch.conn_handle = item.conn_handle;
            s_wifi_watch.req_id = req_id;
            copy_cstr(s_wifi_watch.target_ssid, sizeof(s_wifi_watch.target_ssid), ssid);
            copy_cstr(s_wifi_watch.last_state, sizeof(s_wifi_watch.last_state), "connecting");
            s_wifi_watch.started_ms = ts;
            s_wifi_watch.last_poll_ms = ts;
            send_wifi_status_notify(item.conn_handle, req_id, false, "connecting", ssid.c_str());
        } else {
            send_wifi_status_notify(item.conn_handle, req_id, true);
        }
        return;
    }

    if (op == "wifi_remove") {
        cJSON* ssid_item = cJSON_GetObjectItem(root, "ssid");
        std::string ssid = cJSON_IsString(ssid_item) ? ssid_item->valuestring : "";
        cJSON_Delete(root);

        bool ok = !ssid.empty() && network_mgr_remove_known_network(ssid);
        if (ok) {
            s_adv_refresh_needed.store(true, std::memory_order_relaxed);
        }
        cJSON* resp = cJSON_CreateObject();
        if (resp) {
            cJSON_AddStringToObject(resp, "t", "wifi_remove");
            cJSON_AddNumberToObject(resp, "id", req_id);
            cJSON_AddBoolToObject(resp, "ok", ok);
            cJSON_AddStringToObject(resp, "ssid", ssid.c_str());
            char* printed = cJSON_PrintUnformatted(resp);
            cJSON_Delete(resp);
            if (printed) {
                send_framed_provision(item.conn_handle, printed);
                free(printed);
            }
        }
        return;
    }

    if (op == "wifi_status") {
        cJSON_Delete(root);
        send_wifi_status_notify(item.conn_handle, req_id, true);
        return;
    }

    if (op == "get_paak") {
        cJSON* pid_item = cJSON_GetObjectItem(root, "phone_id");
        std::string target_pid = (cJSON_IsString(pid_item) && pid_item->valuestring[0] != '\0')
            ? std::string(pid_item->valuestring)
            : session_phone_id;
        cJSON_Delete(root);

        EnrolledPhone snap;
        bool found = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            EnrolledPhone* ep = find_enrolled_locked(target_pid);
            if (ep) {
                snap = *ep;
                found = true;
            }
        }
        if (!found) {
            char buf[96];
            snprintf(buf, sizeof(buf), "{\"t\":\"paak_err\",\"id\":%d,\"reason\":\"phone_not_found\"}", req_id);
            send_framed_provision(item.conn_handle, buf);
            return;
        }
        cJSON* resp = cJSON_CreateObject();
        if (resp) {
            cJSON_AddStringToObject(resp, "t", "paak_ok");
            cJSON_AddNumberToObject(resp, "id", req_id);
            cJSON_AddStringToObject(resp, "phone_id", snap.phone_id.c_str());
            cJSON_AddStringToObject(resp, "name", snap.name.c_str());
            cJSON_AddBoolToObject(resp, "paak_enabled", snap.paak_enabled);
            cJSON_AddBoolToObject(resp, "auto_lock", snap.auto_lock);
            cJSON_AddBoolToObject(resp, "auto_unlock", snap.auto_unlock);
            cJSON_AddNumberToObject(resp, "enter_rssi", snap.enter_rssi);
            cJSON_AddNumberToObject(resp, "exit_rssi", snap.exit_rssi);
            cJSON_AddNumberToObject(resp, "exit_timeout_s", snap.exit_timeout_s);
            cJSON_AddStringToObject(resp, "driver_profile", driver_profile_to_str(snap.driver_profile));
            char* printed = cJSON_PrintUnformatted(resp);
            cJSON_Delete(resp);
            if (printed) {
                send_framed_provision(item.conn_handle, printed);
                free(printed);
            }
        }
        return;
    }

    if (op == "set_paak") {
        cJSON* pid_item = cJSON_GetObjectItem(root, "phone_id");
        std::string target_pid = (cJSON_IsString(pid_item) && pid_item->valuestring[0] != '\0')
            ? std::string(pid_item->valuestring)
            : session_phone_id;

        std::string name_val;
        const std::string* name_ptr = nullptr;
        cJSON* nm = cJSON_GetObjectItem(root, "name");
        if (cJSON_IsString(nm) && nm->valuestring[0] != '\0') {
            name_val = nm->valuestring;
            name_ptr = &name_val;
        }

        bool paak_val = true;
        const bool* paak_ptr = nullptr;
        cJSON* pe = cJSON_GetObjectItem(root, "paak_enabled");
        if (cJSON_IsBool(pe)) {
            paak_val = cJSON_IsTrue(pe);
            paak_ptr = &paak_val;
        }

        bool auto_lock_val = true;
        const bool* auto_lock_ptr = nullptr;
        cJSON* al = cJSON_GetObjectItem(root, "auto_lock");
        if (cJSON_IsBool(al)) {
            auto_lock_val = cJSON_IsTrue(al);
            auto_lock_ptr = &auto_lock_val;
        }

        bool auto_unlock_val = false;
        const bool* auto_unlock_ptr = nullptr;
        cJSON* au = cJSON_GetObjectItem(root, "auto_unlock");
        if (cJSON_IsBool(au)) {
            auto_unlock_val = cJSON_IsTrue(au);
            auto_unlock_ptr = &auto_unlock_val;
        }

        int enter_val = PAAK_DEFAULT_ENTER_RSSI;
        int exit_val = PAAK_DEFAULT_EXIT_RSSI;
        int timeout_val = PAAK_DEFAULT_EXIT_S;
        const int* enter_ptr = nullptr;
        const int* exit_ptr = nullptr;
        const int* timeout_ptr = nullptr;
        cJSON* er = cJSON_GetObjectItem(root, "enter_rssi");
        if (cJSON_IsNumber(er)) { enter_val = er->valueint; enter_ptr = &enter_val; }
        cJSON* xr = cJSON_GetObjectItem(root, "exit_rssi");
        if (cJSON_IsNumber(xr)) { exit_val = xr->valueint; exit_ptr = &exit_val; }
        cJSON* xt = cJSON_GetObjectItem(root, "exit_timeout_s");
        if (cJSON_IsNumber(xt)) { timeout_val = xt->valueint; timeout_ptr = &timeout_val; }

        uint8_t profile_val = 0;
        const uint8_t* profile_ptr = nullptr;
        if (parse_driver_profile_json(cJSON_GetObjectItem(root, "driver_profile"), profile_val)) {
            profile_ptr = &profile_val;
        }
        cJSON_Delete(root);

        bool ok = ble_gatt_srv_update_phone(target_pid, name_ptr, paak_ptr, enter_ptr, exit_ptr, timeout_ptr,
                                            auto_lock_ptr, auto_unlock_ptr, profile_ptr);
        if (!ok) {
            char buf[96];
            snprintf(buf, sizeof(buf), "{\"t\":\"paak_err\",\"id\":%d,\"reason\":\"phone_not_found\"}", req_id);
            send_framed_provision(item.conn_handle, buf);
            return;
        }

        EnrolledPhone snap;
        bool found = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            EnrolledPhone* ep = find_enrolled_locked(target_pid);
            if (ep) {
                snap = *ep;
                found = true;
            }
        }
        if (found) {
            cJSON* resp = cJSON_CreateObject();
            if (resp) {
                cJSON_AddStringToObject(resp, "t", "paak_ok");
                cJSON_AddNumberToObject(resp, "id", req_id);
                cJSON_AddStringToObject(resp, "phone_id", snap.phone_id.c_str());
                cJSON_AddStringToObject(resp, "name", snap.name.c_str());
                cJSON_AddBoolToObject(resp, "paak_enabled", snap.paak_enabled);
                cJSON_AddBoolToObject(resp, "auto_lock", snap.auto_lock);
                cJSON_AddBoolToObject(resp, "auto_unlock", snap.auto_unlock);
                cJSON_AddNumberToObject(resp, "enter_rssi", snap.enter_rssi);
                cJSON_AddNumberToObject(resp, "exit_rssi", snap.exit_rssi);
                cJSON_AddNumberToObject(resp, "exit_timeout_s", snap.exit_timeout_s);
                cJSON_AddStringToObject(resp, "driver_profile", driver_profile_to_str(snap.driver_profile));
                char* printed = cJSON_PrintUnformatted(resp);
                cJSON_Delete(resp);
                if (printed) {
                    send_framed_provision(item.conn_handle, printed);
                    free(printed);
                }
            }
        }
        return;
    }

    cJSON_Delete(root);
    char buf[96];
    snprintf(buf, sizeof(buf), "{\"t\":\"prov_err\",\"id\":%d,\"reason\":\"unknown_op\"}", req_id);
    send_framed_provision(item.conn_handle, buf);
}

static void service_provisioning(uint32_t ts) {
    // 1. Async Wi-Fi scan completion -> chunked paginated NOTIFY
    if (s_wifi_scan_wait.active) {
        if (!is_session_channel_ready(s_wifi_scan_wait.conn_handle, NotifyChannel::PROVISION)) {
            s_wifi_scan_wait.active = false;
        } else if (!network_mgr_is_scanning() || (ts - s_wifi_scan_wait.started_ms) >= WIFI_SCAN_TIMEOUT_MS) {
            const uint16_t conn_handle = s_wifi_scan_wait.conn_handle;
            const int req_id = s_wifi_scan_wait.req_id;
            s_wifi_scan_wait.active = false;

            std::vector<WifiScanResult> aps = network_mgr_get_scan_results();
            std::sort(aps.begin(), aps.end(), [](const WifiScanResult& a, const WifiScanResult& b) {
                return a.rssi > b.rssi;
            });
            if (aps.size() > WIFI_SCAN_MAX_APS) {
                aps.resize(WIFI_SCAN_MAX_APS);
            }

            const size_t total_pages = std::max<size_t>(1, (aps.size() + WIFI_SCAN_PAGE_SIZE - 1) / WIFI_SCAN_PAGE_SIZE);
            for (size_t p = 0; p < total_pages; ++p) {
                const size_t start = p * WIFI_SCAN_PAGE_SIZE;
                const size_t end = std::min<size_t>(aps.size(), start + WIFI_SCAN_PAGE_SIZE);
                cJSON* resp = cJSON_CreateObject();
                if (!resp) break;
                cJSON_AddStringToObject(resp, "t", "wifi_scan_result");
                cJSON_AddNumberToObject(resp, "id", req_id);
                cJSON_AddNumberToObject(resp, "page", static_cast<double>(p));
                cJSON_AddNumberToObject(resp, "pages", static_cast<double>(total_pages));
                cJSON_AddBoolToObject(resp, "done", (p + 1) == total_pages);
                cJSON* arr = cJSON_CreateArray();
                if (arr) {
                    for (size_t i = start; i < end; ++i) {
                        cJSON* ap = cJSON_CreateObject();
                        if (!ap) continue;
                        cJSON_AddStringToObject(ap, "ssid", aps[i].ssid.c_str());
                        cJSON_AddNumberToObject(ap, "rssi", aps[i].rssi);
                        cJSON_AddNumberToObject(ap, "auth", aps[i].authmode);
                        cJSON_AddBoolToObject(ap, "known", aps[i].in_known_list);
                        cJSON_AddItemToArray(arr, ap);
                    }
                    cJSON_AddItemToObject(resp, "networks", arr);
                }
                char* printed = cJSON_PrintUnformatted(resp);
                cJSON_Delete(resp);
                if (!printed) break;
                bool sent = send_framed_provision(conn_handle, printed);
                free(printed);
                if (!sent) break;
            }
        }
    }

    // 2. Async Wi-Fi connect/transition watcher
    if (s_wifi_watch.active && (ts - s_wifi_watch.last_poll_ms) >= WIFI_WATCH_POLL_MS) {
        s_wifi_watch.last_poll_ms = ts;
        if (!is_session_channel_ready(s_wifi_watch.conn_handle, NotifyChannel::PROVISION)) {
            s_wifi_watch.active = false;
            return;
        }
        if ((ts - s_wifi_watch.started_ms) >= WIFI_WATCH_TIMEOUT_MS) {
            send_wifi_status_notify(s_wifi_watch.conn_handle, s_wifi_watch.req_id, false,
                                    "failed", s_wifi_watch.target_ssid, "Connection timed out");
            s_wifi_watch.active = false;
            return;
        }
        NetworkStatusInfo net = network_mgr_get_status();
        const char* cur = map_wifi_state(net);
        if (strcmp(cur, s_wifi_watch.last_state) != 0) {
            copy_cstr(s_wifi_watch.last_state, sizeof(s_wifi_watch.last_state), cur);
            send_wifi_status_notify(s_wifi_watch.conn_handle, s_wifi_watch.req_id, false);
            s_adv_refresh_needed.store(true, std::memory_order_relaxed);
            if (strcmp(cur, "connected") == 0 || strcmp(cur, "failed") == 0) {
                s_wifi_watch.active = false;
            }
        }
    }
}

static bool entity_is_controllable(const CanEntity& e) {
    for (const auto& opt : e.options) {
        if (!opt.steps.empty()) return true;
    }
    return e.ha_domain == "switch" || e.ha_domain == "select" ||
           e.ha_domain == "button" || e.ha_domain == "lock" ||
           e.ha_domain == "cover"  || e.ha_domain == "light" ||
           e.ha_domain == "climate" || e.ha_domain == "number";
}

static bool entity_in_scope(const CanEntity& e, const std::string& scope) {
    if (scope == "all") return true;
    const bool ctrl = entity_is_controllable(e);
    if (scope == "controllable") return ctrl;
    return ctrl || e.ha_domain == "sensor" || e.ha_domain == "binary_sensor";
}

struct CatalogSummarySnap {
    PsramString id;
    PsramString name;
    PsramString domain;
    uint8_t category_idx = 0;
    bool controllable = false;
    PsramVector<PsramString> options;
    PsramVector<PsramString> rx_buses;
    PsramVector<PsramString> tx_buses;
    PsramString requires_feature;
};

// Copies an entity's explicitly configured logical bus list (primary + fallbacks)
// into a catalog summary snapshot. Leaves the list empty when no bus was configured.
static void append_summary_buses(PsramVector<PsramString>& out, LogicalBus primary, uint8_t fallback_mask) {
    if (primary == LogicalBus::NONE) return;
    out.reserve(4);
    out.emplace_back(logical_bus_to_str(primary));
    for (uint8_t bus_val = 1; bus_val <= 8; ++bus_val) {
        const LogicalBus lb = static_cast<LogicalBus>(bus_val);
        if (lb == primary) continue;
        if ((fallback_mask & logical_bus_bit(lb)) != 0) {
            out.emplace_back(logical_bus_to_str(lb));
        }
    }
}

static void handle_catalog_write(const GattRxItem& item) {
    if (!require_authenticated_session(item)) {
        return;
    }
    // Keep CPU at 240 MHz and BLE link on FAST during paginated catalog synchronization
    power_mgr_request_active(15000U);

    cJSON* root = cJSON_Parse(reinterpret_cast<const char*>(item.data));
    if (!root) {
        send_framed_catalog(item.conn_handle, "{\"t\":\"catalog_err\",\"id\":0,\"reason\":\"bad_json\"}");
        return;
    }

    cJSON* op_item = cJSON_GetObjectItem(root, "op");
    cJSON* id_item = cJSON_GetObjectItem(root, "id");
    std::string op = cJSON_IsString(op_item) ? op_item->valuestring : "";
    int req_id = cJSON_IsNumber(id_item) ? id_item->valueint : 0;

    if (op.empty() && cJSON_GetObjectItem(root, "page") != nullptr) {
        op = "page";
    }

    const std::string cat_ver = parser_get_catalog_version();

    if (op == "meta" || op == "version") {
        cJSON_Delete(root);
        size_t total_all = 0;
        size_t total_dashboard = 0;
        size_t total_ctrl = 0;
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            total_all = global_catalog.size();
            for (const auto& e : global_catalog) {
                const bool ctrl = entity_is_controllable(e);
                if (ctrl) ++total_ctrl;
                if (ctrl || e.ha_domain == "sensor" || e.ha_domain == "binary_sensor") {
                    ++total_dashboard;
                }
            }
        }
        cJSON* resp = cJSON_CreateObject();
        if (resp) {
            cJSON_AddStringToObject(resp, "t", "catalog_meta");
            cJSON_AddNumberToObject(resp, "id", req_id);
            cJSON_AddStringToObject(resp, "can_do_version", cat_ver.c_str());
            cJSON_AddNumberToObject(resp, "total", static_cast<double>(total_dashboard));
            cJSON_AddNumberToObject(resp, "controllable", static_cast<double>(total_ctrl));
            cJSON_AddNumberToObject(resp, "all", static_cast<double>(total_all));
            char* printed = cJSON_PrintUnformatted(resp);
            cJSON_Delete(resp);
            if (printed) {
                send_framed_catalog(item.conn_handle, printed);
                free(printed);
            }
        }
        return;
    }

    if (op == "page" || op == "get") {
        cJSON* page_item = cJSON_GetObjectItem(root, "page");
        cJSON* psize_item = cJSON_GetObjectItem(root, "page_size");
        cJSON* scope_item = cJSON_GetObjectItem(root, "scope");
        cJSON* if_ver_item = cJSON_GetObjectItem(root, "if_version");

        const int page_req = cJSON_IsNumber(page_item) ? std::max(0, page_item->valueint) : 0;
        const size_t page_size = cJSON_IsNumber(psize_item)
            ? static_cast<size_t>(std::clamp(psize_item->valueint, 1, static_cast<int>(CATALOG_MAX_PAGE_SIZE)))
            : CATALOG_DEFAULT_PAGE_SIZE;
        std::string scope = cJSON_IsString(scope_item) ? scope_item->valuestring : "dashboard";
        if (scope != "dashboard" && scope != "controllable" && scope != "all") {
            scope = "dashboard";
        }
        std::string if_version = cJSON_IsString(if_ver_item) ? if_ver_item->valuestring : "";
        cJSON_Delete(root);

        const bool cache_hit = (!if_version.empty() && if_version == cat_ver);
        const size_t slice_start = static_cast<size_t>(page_req) * page_size;
        const size_t slice_end = slice_start + page_size;

        size_t total_matching = 0;
        PsramVector<CatalogSummarySnap> page_items;
        if (!cache_hit) {
            page_items.reserve(page_size);
        }

        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            for (const auto& e : global_catalog) {
                if (!entity_in_scope(e, scope)) continue;
                const size_t idx = total_matching++;
                if (!cache_hit && idx >= slice_start && idx < slice_end) {
                    CatalogSummarySnap snap;
                    snap.id.assign(e.id.c_str());
                    snap.name.assign((!e.ha_name.empty() ? e.ha_name : e.id).c_str());
                    snap.domain.assign(e.ha_domain.c_str());
                    snap.category_idx = e.category_idx;
                    snap.controllable = entity_is_controllable(e);
                    append_summary_buses(snap.rx_buses, e.rx_bus_primary, e.rx_bus_fallbacks);
                    append_summary_buses(snap.tx_buses, e.tx_bus_primary, e.tx_bus_fallbacks);
                    // Entities that only declare network.vehicle_bus (for example the d_can BMS
                    // sensors) inherit that bus when no explicit rx/tx bus list is configured.
                    if (e.rx_bus_primary == LogicalBus::NONE && e.vehicle_bus != LogicalBus::M_CAN &&
                        e.vehicle_bus != LogicalBus::NONE) {
                        if (snap.rx_buses.empty() && e.state_can_id != 0) {
                            snap.rx_buses.emplace_back(logical_bus_to_str(e.vehicle_bus));
                        }
                        if (snap.tx_buses.empty() && e.action_can_id != 0) {
                            snap.tx_buses.emplace_back(logical_bus_to_str(e.vehicle_bus));
                        }
                    }
                    if (!e.requires_feature.empty()) {
                        snap.requires_feature.assign(e.requires_feature.c_str());
                    }
                    if (snap.controllable && !e.options.empty()) {
                        snap.options.reserve(e.options.size());
                        for (const auto& opt : e.options) {
                            if (!opt.label.empty()) {
                                snap.options.emplace_back(opt.label.c_str());
                            }
                        }
                    }
                    page_items.push_back(std::move(snap));
                }
            }
        }

        if (cache_hit) {
            cJSON* resp = cJSON_CreateObject();
            if (resp) {
                cJSON_AddStringToObject(resp, "t", "catalog_not_modified");
                cJSON_AddNumberToObject(resp, "id", req_id);
                cJSON_AddStringToObject(resp, "can_do_version", cat_ver.c_str());
                cJSON_AddStringToObject(resp, "scope", scope.c_str());
                cJSON_AddNumberToObject(resp, "total", static_cast<double>(total_matching));
                char* printed = cJSON_PrintUnformatted(resp);
                cJSON_Delete(resp);
                if (printed) {
                    send_framed_catalog(item.conn_handle, printed);
                    free(printed);
                }
            }
            return;
        }

        const size_t total_pages = std::max<size_t>(1, (total_matching + page_size - 1) / page_size);
        const bool is_done = (static_cast<size_t>(page_req + 1) >= total_pages);

        cJSON* resp = cJSON_CreateObject();
        if (resp) {
            cJSON_AddStringToObject(resp, "t", "catalog_page");
            cJSON_AddNumberToObject(resp, "id", req_id);
            cJSON_AddStringToObject(resp, "can_do_version", cat_ver.c_str());
            cJSON_AddStringToObject(resp, "scope", scope.c_str());
            cJSON_AddNumberToObject(resp, "page", page_req);
            cJSON_AddNumberToObject(resp, "page_size", static_cast<double>(page_size));
            cJSON_AddNumberToObject(resp, "total", static_cast<double>(total_matching));
            cJSON_AddNumberToObject(resp, "total_pages", static_cast<double>(total_pages));
            cJSON_AddBoolToObject(resp, "done", is_done);

            cJSON* ents = cJSON_CreateArray();
            if (ents) {
                for (const auto& snap : page_items) {
                    cJSON* eo = cJSON_CreateObject();
                    if (!eo) continue;
                    std::string cat_name = parser_get_category_name(snap.category_idx);
                    cJSON_AddStringToObject(eo, "id", snap.id.c_str());
                    cJSON_AddStringToObject(eo, "name", snap.name.c_str());
                    cJSON_AddStringToObject(eo, "category", cat_name.c_str());
                    cJSON_AddStringToObject(eo, "domain", snap.domain.c_str());
                    cJSON_AddBoolToObject(eo, "controllable", snap.controllable);
                    if (!snap.options.empty()) {
                        cJSON* opts = cJSON_CreateArray();
                        if (opts) {
                            for (const auto& lbl : snap.options) {
                                cJSON_AddItemToArray(opts, cJSON_CreateString(lbl.c_str()));
                            }
                            cJSON_AddItemToObject(eo, "options", opts);
                        }
                    }
                    if (!snap.rx_buses.empty()) {
                        cJSON* rx = cJSON_CreateArray();
                        if (rx) {
                            for (const auto& bus : snap.rx_buses) {
                                cJSON_AddItemToArray(rx, cJSON_CreateString(bus.c_str()));
                            }
                            cJSON_AddItemToObject(eo, "rx_buses", rx);
                        }
                    }
                    if (!snap.tx_buses.empty()) {
                        cJSON* tx = cJSON_CreateArray();
                        if (tx) {
                            for (const auto& bus : snap.tx_buses) {
                                cJSON_AddItemToArray(tx, cJSON_CreateString(bus.c_str()));
                            }
                            cJSON_AddItemToObject(eo, "tx_buses", tx);
                        }
                    }
                    if (!snap.requires_feature.empty()) {
                        cJSON_AddStringToObject(eo, "requires_feature", snap.requires_feature.c_str());
                    }
                    cJSON_AddItemToArray(ents, eo);
                }
                cJSON_AddItemToObject(resp, "entities", ents);
            }

            char* printed = cJSON_PrintUnformatted(resp);
            cJSON_Delete(resp);
            if (printed) {
                send_framed_catalog(item.conn_handle, printed);
                free(printed);
            }
        }
        return;
    }

    cJSON_Delete(root);
    char buf[96];
    snprintf(buf, sizeof(buf), "{\"t\":\"catalog_err\",\"id\":%d,\"reason\":\"unknown_op\"}", req_id);
    send_framed_catalog(item.conn_handle, buf);
}

struct PaakEventDispatch {
    std::string phone_id;
    std::string event;
    int8_t rssi;
    std::string phone_name;
    bool auto_lock;
    bool auto_unlock;
};

static bool is_state_in_motion(const std::string& speed_state) {
    if (speed_state.empty()) return false;
    if (speed_state.find("In Motion") != std::string::npos ||
        speed_state.find("City Speed") != std::string::npos ||
        speed_state.find("Highway Speed") != std::string::npos) {
        return true;
    }
    char* end_ptr = nullptr;
    float spd = std::strtof(speed_state.c_str(), &end_ptr);
    if (end_ptr != speed_state.c_str() && spd > 0.5f) {
        return true;
    }
    return false;
}

// Built-in PaaK auto-lock / auto-unlock controller.
// MUST be called with NO mutex held (executes catalog door_locks commands via can_engine).
static void handle_paak_auto_lock_unlock(const PaakEventDispatch& ev) {
    if (ev.event == "present" && ev.auto_unlock) {
        const uint32_t ts = now_ms();
        const uint32_t last_manual = s_last_manual_lock_ms.load(std::memory_order_relaxed);
        if (last_manual != 0 && (ts - last_manual) < PAAK_MANUAL_LOCK_COOLDOWN_MS) {
            ESP_LOGI(TAG, "[PaaK] Auto-unlock skipped for '%s' (manual-lock cooldown active)", ev.phone_name.c_str());
            return;
        }

        const std::string power_state = can_engine_get_entity_state("power_state");
        if (power_state == "Ignition ON / Ready") {
            ESP_LOGI(TAG, "[PaaK] Auto-unlock skipped for '%s' (power_state=%s)", ev.phone_name.c_str(), power_state.c_str());
            return;
        }

        const std::string speed_state = can_engine_get_entity_state("cluster_vehicle_speed");
        if (is_state_in_motion(speed_state)) {
            ESP_LOGI(TAG, "[PaaK] Auto-unlock skipped for '%s' (vehicle in motion: %s)", ev.phone_name.c_str(), speed_state.c_str());
            return;
        }

        const std::string door_locks = can_engine_get_entity_state("door_locks");
        if (door_locks == "Unlocked / Unlock" || strcasecmp(door_locks.c_str(), "unlocked") == 0) {
            ESP_LOGD(TAG, "[PaaK] Auto-unlock skipped for '%s' (doors already unlocked)", ev.phone_name.c_str());
            return;
        }

        ESP_LOGI(TAG, "[PaaK] Auto-unlocking doors on approach for '%s' (rssi=%d)", ev.phone_name.c_str(), (int)ev.rssi);
        queue_entity_command("door_locks", "Unlocked / Unlock");
        return;
    }

    if (ev.event == "away" && ev.auto_lock) {
        if (ble_gatt_srv_any_paak_near()) {
            ESP_LOGI(TAG, "[PaaK] Walk-away auto-lock skipped for '%s' (another PaaK phone is still NEAR)", ev.phone_name.c_str());
            return;
        }

        const std::string power_state = can_engine_get_entity_state("power_state");
        if (power_state != "Ignition OFF / Asleep") {
            ESP_LOGI(TAG, "[PaaK] Walk-away auto-lock skipped for '%s' (power_state='%s')", ev.phone_name.c_str(), power_state.c_str());
            return;
        }

        const std::string doors_status = can_engine_get_entity_state("doors_status");
        if (doors_status != "All Doors Closed") {
            ESP_LOGI(TAG, "[PaaK] Walk-away auto-lock skipped for '%s' (doors_status='%s')", ev.phone_name.c_str(), doors_status.c_str());
            return;
        }

        const std::string trunk_state = can_engine_get_entity_state("trunk");
        if (!trunk_state.empty() && trunk_state != "Closed / Shut") {
            ESP_LOGI(TAG, "[PaaK] Walk-away auto-lock skipped for '%s' (trunk='%s')", ev.phone_name.c_str(), trunk_state.c_str());
            return;
        }

        const std::string door_locks = can_engine_get_entity_state("door_locks");
        if (door_locks != "Unlocked / Unlock" && strcasecmp(door_locks.c_str(), "unlocked") != 0) {
            ESP_LOGD(TAG, "[PaaK] Walk-away auto-lock skipped for '%s' (door_locks='%s')", ev.phone_name.c_str(), door_locks.c_str());
            return;
        }

        s_last_paak_auto_lock_ms.store(now_ms(), std::memory_order_relaxed);
        ESP_LOGI(TAG, "[PaaK] Walk-away auto-locking doors (last phone '%s' away)", ev.phone_name.c_str());
        queue_entity_command("door_locks", "Locked / Lock");
    }
}

static void service_sessions_and_paak(uint32_t ts) {
    PsramVector<uint16_t> to_disconnect;
    struct ConnParamReq {
        uint16_t handle;
        ConnParamProfile profile;
    };
    PsramVector<ConnParamReq> param_updates;
    PsramVector<PaakEventDispatch> paak_events;

    const bool standby = s_standby.load(std::memory_order_relaxed);

    // 1. Check pairing-mode timeout & unauthenticated session timeouts
    bool pairing_expired = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        if (s_pairing_mode && s_pairing_deadline_ms != 0 &&
            static_cast<int32_t>(ts - s_pairing_deadline_ms) >= 0) {
            s_pairing_mode = false;
            s_pairing_deadline_ms = 0;
            pairing_expired = true;
        }

        for (auto& s : s_sessions) {
            if (!s.in_use) continue;
            if (!s.authenticated && !s.disconnect_requested &&
                (ts - s.connected_ms) >= AUTH_TIMEOUT_MS) {
                s.disconnect_requested = true;
                to_disconnect.push_back(s.conn_handle);
            }
        }

        // Check expired PaaK disconnect grace timers
        for (auto it = s_pending_paak_exits.begin(); it != s_pending_paak_exits.end(); ) {
            if (static_cast<int32_t>(ts - it->deadline_ms) >= 0) {
                EnrolledPhone* ep = find_enrolled_locked(it->phone_id);
                const bool al = (ep && ep->paak_enabled) ? ep->auto_lock : false;
                paak_events.push_back({it->phone_id, "away", -100, it->phone_name, al, false});
                it = s_pending_paak_exits.erase(it);
            } else {
                ++it;
            }
        }
    }

    if (pairing_expired) {
        ESP_LOGI(TAG, "BLE GATT Pairing Mode timed out; closed");
        s_adv_refresh_needed.store(true, std::memory_order_relaxed);
    }

    for (uint16_t h : to_disconnect) {
        ESP_LOGW(TAG, "Disconnecting unauthenticated handle=%u after %ums auth timeout",
                 h, (unsigned)AUTH_TIMEOUT_MS);
        if (s_server) s_server->disconnect(h);
    }

    // 2. Poll RSSI and evaluate PaaK hysteresis for authenticated sessions
    struct PollTarget {
        uint16_t handle;
        std::string phone_id;
        std::string phone_name;
        bool paak_enabled;
        bool auto_lock;
        bool auto_unlock;
        uint8_t driver_profile;
        int enter_rssi;
        int exit_rssi;
        int exit_timeout_s;
        bool state_subscribed;
        PaakState paak_state;
        ConnParamProfile conn_profile;
    };
    PsramVector<PollTarget> poll_targets;
    PsramVector<uint16_t> relay_rssi_handles;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        recompute_subscriber_counts_locked();
        for (auto& s : s_sessions) {
            if (!s.in_use || !s.authenticated) continue;
            if (s.role == SessionRole::RELAY) {
                const uint32_t relay_poll_ms = standby ? RELAY_RSSI_POLL_STANDBY_MS : RELAY_RSSI_POLL_ACTIVE_MS;
                if (s.last_rssi_poll_ms == 0 || (ts - s.last_rssi_poll_ms) >= relay_poll_ms) {
                    s.last_rssi_poll_ms = (ts == 0) ? 1U : ts;
                    relay_rssi_handles.push_back(s.conn_handle);
                }
                continue;
            }
            if (s.role != SessionRole::PHONE) continue;

            EnrolledPhone* ep = find_enrolled_locked(std::string(s.phone_id));
            const bool paak_en = ep ? ep->paak_enabled : false;
            const uint8_t dp = ep ? ep->driver_profile : 0;
            const bool track_rssi = paak_en || (dp >= 1 && dp <= 3);
            const uint32_t poll_ms = should_use_standby_far_locked(s, ep, standby, ts)
                ? PAAK_POLL_STANDBY_MS
                : PAAK_POLL_FAST_MS;

            if (track_rssi && ep && (s.last_rssi_poll_ms == 0 || (ts - s.last_rssi_poll_ms) >= poll_ms)) {
                s.last_rssi_poll_ms = (ts == 0) ? 1U : ts;
                poll_targets.push_back({
                    s.conn_handle, std::string(s.phone_id), std::string(s.phone_name), paak_en,
                    ep->auto_lock, ep->auto_unlock, dp,
                    ep->enter_rssi, ep->exit_rssi, ep->exit_timeout_s,
                    s.state_subscribed, s.paak_state, s.conn_profile
                });
            }
        }
    }

    // Lightweight RSSI poll for RELAY sessions (never feeds PaaK or Driver Profile)
    for (uint16_t rh : relay_rssi_handles) {
        int8_t raw_rssi = -100;
        if (ble_gap_conn_rssi(rh, &raw_rssi) == 0) {
            {
                std::lock_guard<std::mutex> lock(s_gatt_mutex);
                GattSession* s = find_session_locked(rh);
                if (s && s->role == SessionRole::RELAY) {
                    s->last_rssi = raw_rssi;
                    s->has_rssi = true;
                }
            }
            relay_link_on_rssi(rh, raw_rssi);
        }
    }

    bool trigger_profile_eval = false;
    for (const auto& pt : poll_targets) {
        int8_t raw_rssi = -100;
        if (ble_gap_conn_rssi(pt.handle, &raw_rssi) != 0) {
            continue;
        }

        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(pt.handle);
        if (!s || !s->authenticated || pt.phone_id != s->phone_id) continue;

        const bool had_rssi = s->has_rssi;
        s->last_rssi = raw_rssi;
        s->smoothed_rssi = s->has_rssi ? (0.35f * static_cast<float>(raw_rssi) + 0.65f * s->smoothed_rssi)
                                       : static_cast<float>(raw_rssi);
        s->has_rssi = true;
        const int8_t smooth_i8 = static_cast<int8_t>(std::lround(s->smoothed_rssi));

        if (!had_rssi && pt.driver_profile >= 1 && pt.driver_profile <= 3 &&
            s_profile_window_open.load(std::memory_order_relaxed) &&
            s_profile_applied_id.load(std::memory_order_relaxed) == 0) {
            trigger_profile_eval = true;
        }

        if (!pt.paak_enabled) {
            continue;
        }

        if (s->paak_state == PaakState::CONNECTED_FAR) {
            if (smooth_i8 >= pt.enter_rssi) {
                if (++s->enter_consec_count >= PAAK_ENTER_SAMPLES) {
                    s->paak_state = PaakState::NEAR;
                    s->enter_consec_count = 0;
                    s->exit_below_since_ms = 0;
                    s->last_prox_emit_ms = ts;
                    ESP_LOGI(TAG, "[PaaK] '%s' (%s) NEAR (rssi=%d >= %d)",
                             s->phone_name, s->phone_id, (int)smooth_i8, pt.enter_rssi);
                    paak_events.push_back({s->phone_id, "present", smooth_i8, s->phone_name, pt.auto_lock, pt.auto_unlock});
                    if (pt.driver_profile >= 1 && pt.driver_profile <= 3) {
                        trigger_profile_eval = true;
                    }
                }
            } else {
                s->enter_consec_count = 0;
            }
        } else if (s->paak_state == PaakState::NEAR) {
            if (smooth_i8 <= pt.exit_rssi) {
                if (s->exit_below_since_ms == 0) {
                    s->exit_below_since_ms = ts;
                } else if ((ts - s->exit_below_since_ms) >= static_cast<uint32_t>(pt.exit_timeout_s) * 1000U) {
                    s->paak_state = PaakState::CONNECTED_FAR;
                    s->exit_below_since_ms = 0;
                    s->enter_consec_count = 0;
                    ESP_LOGI(TAG, "[PaaK] '%s' (%s) AWAY (rssi=%d <= %d for %ds)",
                             s->phone_name, s->phone_id, (int)smooth_i8, pt.exit_rssi, pt.exit_timeout_s);
                    paak_events.push_back({s->phone_id, "away", smooth_i8, s->phone_name, pt.auto_lock, pt.auto_unlock});
                }
            } else {
                s->exit_below_since_ms = 0;
                if ((ts - s->last_prox_emit_ms) >= PAAK_PROX_EMIT_MS) {
                    s->last_prox_emit_ms = ts;
                    paak_events.push_back({s->phone_id, "proximity", smooth_i8, s->phone_name, false, false});
                }
            }
        }
    }

    // 3. Apply adaptive connection parameter policy:
    //    - PHONE sessions: Apple-compliant FAST vs STANDBY_FAR using fresh post-poll RSSI / PaaK state
    //    - RELAY sessions: separate RELAY_FAST (15-30ms) vs RELAY_IDLE (100-150ms, latency 1) policy
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        for (auto& s : s_sessions) {
            if (!s.in_use || !s.authenticated) continue;
            ConnParamProfile desired = ConnParamProfile::NONE;
            bool is_downgrade = false;
            if (s.role == SessionRole::RELAY) {
                desired = (standby && !s.relay_fast_requested)
                    ? ConnParamProfile::RELAY_IDLE
                    : ConnParamProfile::RELAY_FAST;
                is_downgrade = (desired == ConnParamProfile::RELAY_IDLE &&
                                s.conn_profile == ConnParamProfile::RELAY_FAST);
            } else if (s.role == SessionRole::PHONE) {
                EnrolledPhone* ep = find_enrolled_locked(std::string(s.phone_id));
                desired = should_use_standby_far_locked(s, ep, standby, ts)
                    ? ConnParamProfile::STANDBY_FAR
                    : ConnParamProfile::FAST;
                is_downgrade = (desired == ConnParamProfile::STANDBY_FAR &&
                                s.conn_profile == ConnParamProfile::FAST);
            } else {
                continue;
            }
            if (s.conn_profile == desired) {
                s.conn_param_retry_pending = false;
                s.conn_param_retry_after_ms = 0;
                s.conn_param_retry_count = 0;
                continue;
            }
            if (is_downgrade &&
                s.last_conn_param_ms != 0 &&
                (ts - s.last_conn_param_ms) < CONN_PARAM_DOWNGRADE_HOLD_MS) {
                continue;
            }
            if (s.conn_param_retry_pending &&
                s.conn_param_retry_after_ms != 0 &&
                static_cast<int32_t>(ts - s.conn_param_retry_after_ms) < 0) {
                continue;
            }
            param_updates.push_back({s.conn_handle, desired});
        }
    }

    for (const auto& upd : param_updates) {
        apply_session_conn_params(upd.handle, upd.profile);
    }

    // Dispatch PaaK events with NO mutex held
    for (const auto& ev : paak_events) {
        if (ev.event == "present") {
            // Proactively wake Active tier (and CAN hardware when auto-unlock is enabled) for instant unlock & Driver Profile switch
            power_mgr_request_active(15000U);
            if (ev.auto_unlock) {
                can_engine_wake_from_standby();
            }
        }
        handle_paak_auto_lock_unlock(ev);
        can_engine_on_ble_device_event(ev.phone_id, ev.event, ev.rssi, ev.phone_name, true);
    }

    if (trigger_profile_eval && s_profile_window_open.load(std::memory_order_relaxed)) {
        const std::string door_locks = can_engine_get_entity_state("door_locks");
        const std::string doors_status = can_engine_get_entity_state("doors_status");
        const bool unlocked = (door_locks == "Unlocked / Unlock" || strcasecmp(door_locks.c_str(), "unlocked") == 0);
        const bool any_door_open = (!doors_status.empty() && doors_status != "All Doors Closed");
        if (unlocked || any_door_open) {
            schedule_driver_profile_eval(300U);
        }
    }
}

// Closest-phone automatic Driver Profile selector (Bus 0 0x434 IAU_16_200ms).
// MUST be called from ble_worker_task with NO mutex held.
static void service_driver_profile_auto_switch(uint32_t ts) {
    if (!s_any_phone_has_profile.load(std::memory_order_relaxed)) return;

    const uint32_t pwr_ms = s_profile_power_on_ms.load(std::memory_order_relaxed);
    if (pwr_ms != 0 && (ts - pwr_ms) >= PROFILE_STARTUP_WINDOW_MS) {
        s_profile_window_open.store(false, std::memory_order_relaxed);
        s_profile_eval_due_ms.store(0, std::memory_order_relaxed);
        return;
    }

    if (!s_profile_window_open.load(std::memory_order_relaxed)) return;

    const uint32_t due = s_profile_eval_due_ms.load(std::memory_order_relaxed);
    if (due == 0 || static_cast<int32_t>(ts - due) < 0) return;
    s_profile_eval_due_ms.store(0, std::memory_order_relaxed);

    // Never switch profiles while driving or in Drive/Reverse
    if (is_state_in_motion(can_engine_get_entity_state("cluster_vehicle_speed"))) {
        s_profile_window_open.store(false, std::memory_order_relaxed);
        return;
    }
    uint8_t gear_frame[8] = {};
    if (get_cached_can_frame(0x036, gear_frame, nullptr, CAN_BUS_0, true)) {
        const uint8_t gear = gear_frame[4] & 0x0F;
        if (gear == 0x05 || gear == 0x07) {
            s_profile_window_open.store(false, std::memory_order_relaxed);
            return;
        }
    }

    // Pick the physically closest authenticated phone (highest smoothed RSSI) with an assigned profile
    uint8_t best_profile = 0;
    int8_t best_rssi = -127;
    std::string best_phone_id;
    std::string best_phone_name;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        for (const auto& s : s_sessions) {
            if (!s.in_use || !s.authenticated || s.role != SessionRole::PHONE || !s.has_rssi) continue;
            EnrolledPhone* ep = find_enrolled_locked(std::string(s.phone_id));
            if (!ep || ep->driver_profile < 1 || ep->driver_profile > 3) continue;

            const int8_t smooth_i8 = static_cast<int8_t>(std::lround(s.smoothed_rssi));
            const int min_rssi = std::min(ep->exit_rssi, -85);
            if (smooth_i8 < min_rssi) continue;

            if (best_profile == 0 || smooth_i8 > best_rssi) {
                best_profile = ep->driver_profile;
                best_rssi = smooth_i8;
                best_phone_id = s.phone_id;
                best_phone_name = s.phone_name;
            }
        }
    }

    if (best_profile == 0) return;

    const uint8_t prev_id = s_profile_applied_id.load(std::memory_order_relaxed);
    const int8_t prev_rssi = s_profile_applied_rssi.load(std::memory_order_relaxed);
    if (prev_id != 0) {
        if (best_profile == prev_id) {
            if (best_rssi > prev_rssi) {
                s_profile_applied_rssi.store(best_rssi, std::memory_order_relaxed);
            }
            return;
        }
        if (best_rssi < static_cast<int8_t>(prev_rssi + PROFILE_SWITCH_HYSTERESIS_DB)) {
            ESP_LOGD(TAG, "[Profile] Keeping profile %u (rssi=%d); '%s' (%u, rssi=%d) within %ddB hysteresis",
                     (unsigned)prev_id, (int)prev_rssi, best_phone_name.c_str(),
                     (unsigned)best_profile, (int)best_rssi, (int)PROFILE_SWITCH_HYSTERESIS_DB);
            return;
        }
    }

    const char* target_opt = driver_profile_to_entity_option(best_profile);
    if (!target_opt) return;

    const uint32_t last_4d8 = s_last_4d8_profile_ms.load(std::memory_order_relaxed);
    if (last_4d8 != 0 && (ts - last_4d8) < PROFILE_FRESH_4D8_MS &&
        can_engine_get_entity_state("driver_profile") == target_opt) {
        s_profile_applied_id.store(best_profile, std::memory_order_relaxed);
        s_profile_applied_rssi.store(best_rssi, std::memory_order_relaxed);
        ESP_LOGI(TAG, "[Profile] Closest phone '%s' (rssi=%d dBm) already matches active '%s'",
                 best_phone_name.c_str(), (int)best_rssi, target_opt);
        return;
    }

    s_profile_applied_id.store(best_profile, std::memory_order_relaxed);
    s_profile_applied_rssi.store(best_rssi, std::memory_order_relaxed);
    ESP_LOGI(TAG, "[Profile] Auto-switching to '%s' for closest phone '%s' (%s, rssi=%d dBm)",
             target_opt, best_phone_name.c_str(), best_phone_id.c_str(), (int)best_rssi);
    queue_entity_command("driver_profile", target_opt);
}

static void flush_pending_state_updates(uint32_t ts) {
    if (s_gatt_state_subscribers.load(std::memory_order_relaxed) == 0) return;
    if ((ts - s_last_state_flush_ms) < STATE_NOTIFY_MIN_MS) return;

    std::string entity_id;
    std::string state_val;
    PsramVector<uint16_t> targets;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        if (s_pending_state_updates.empty()) return;
        auto it = s_pending_state_updates.begin();
        entity_id = it->first;
        state_val = it->second;
        s_pending_state_updates.erase(it);

        for (const auto& s : s_sessions) {
            if (s.in_use && s.authenticated && s.role == SessionRole::PHONE && s.state_subscribed) {
                targets.push_back(s.conn_handle);
            }
        }
    }
    if (targets.empty()) return;

    cJSON* obj = cJSON_CreateObject();
    if (!obj) return;
    cJSON_AddStringToObject(obj, "t", "st");
    cJSON_AddStringToObject(obj, "e", entity_id.c_str());
    cJSON_AddStringToObject(obj, "v", state_val.c_str());
    char* printed = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    if (!printed) return;

    std::string payload(printed);
    free(printed);
    for (uint16_t h : targets) {
        send_framed_event(h, payload);
    }
    s_last_state_flush_ms = ts;
}

} // namespace

// ============================================================================
// Public API
// ============================================================================
void ble_gatt_srv_init(void) {
    if (s_initialized.exchange(true)) return;
    s_shutting_down.store(false, std::memory_order_relaxed);

    // Allocate RX queue storage in PSRAM; StaticQueue_t stays in internal DRAM (.bss)
#if CONFIG_SPIRAM
    s_gatt_rx_queue_storage = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(GATT_RX_QUEUE_LEN * sizeof(GattRxItem), 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
    s_gatt_rx_queue_storage = static_cast<uint8_t*>(malloc(GATT_RX_QUEUE_LEN * sizeof(GattRxItem)));
#endif
    if (s_gatt_rx_queue_storage) {
        s_gatt_rx_queue = xQueueCreateStatic(GATT_RX_QUEUE_LEN, sizeof(GattRxItem),
                                             s_gatt_rx_queue_storage, &s_gatt_rx_queue_struct);
    } else {
        ESP_LOGE(TAG, "Failed to allocate GATT RX queue storage");
        s_initialized.store(false);
        return;
    }

    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        s_sessions.assign(MAX_PERIPHERAL_CONNS, GattSession{});
        s_cached_device_info_json = "{\"v\":1}";
    }

    NimBLEDevice::setMTU(247);
    load_enrolled_phones();
    relay_link_init();

    // Auto-open Pairing Mode on unprovisioned first boot (0 enrolled phones AND 0 saved Wi-Fi networks)
    const bool no_saved_wifi = network_mgr_get_known_networks().empty();
    bool unprovisioned = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        unprovisioned = s_enrolled_phones.empty() && no_saved_wifi;
        if (unprovisioned) {
            s_pairing_mode = true;
            s_pairing_deadline_ms = 0; // Stays open until first phone enrolls or explicitly closed
        }
    }

    s_server = NimBLEDevice::createServer();
    if (!s_server) {
        ESP_LOGE(TAG, "NimBLEDevice::createServer() failed");
        s_initialized.store(false);
        return;
    }
    s_server->setCallbacks(&s_server_callbacks, false);
    s_server->advertiseOnDisconnect(false);

    NimBLEService* pSvc = s_server->createService(GATT_SERVICE_UUID);
    if (!pSvc) {
        ESP_LOGE(TAG, "Failed to create CAN Do GATT service");
        s_initialized.store(false);
        return;
    }

    s_char_info = pSvc->createCharacteristic(
        GATT_CHAR_INFO_UUID,
        NIMBLE_PROPERTY::READ,
        BLE_ATT_ATTR_MAX_LEN);
    s_char_info->setCallbacks(&s_info_callbacks);

    s_char_auth = pSvc->createCharacteristic(
        GATT_CHAR_AUTH_UUID,
        NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC |
        NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC |
        NIMBLE_PROPERTY::NOTIFY,
        256);
    s_char_auth->setCallbacks(&s_auth_callbacks);

    s_char_cmd = pSvc->createCharacteristic(
        GATT_CHAR_CMD_UUID,
        NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC,
        GATT_RX_MAX_PAYLOAD);
    s_char_cmd->setCallbacks(&s_cmd_callbacks);

    s_char_state = pSvc->createCharacteristic(
        GATT_CHAR_STATE_UUID,
        NIMBLE_PROPERTY::NOTIFY,
        256);
    s_char_state->setCallbacks(&s_state_callbacks);

    s_char_prov = pSvc->createCharacteristic(
        GATT_CHAR_PROV_UUID,
        NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC | NIMBLE_PROPERTY::NOTIFY,
        GATT_RX_MAX_PAYLOAD);
    s_char_prov->setCallbacks(&s_prov_callbacks);

    s_char_catalog = pSvc->createCharacteristic(
        GATT_CHAR_CATALOG_UUID,
        NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC | NIMBLE_PROPERTY::NOTIFY,
        GATT_RX_MAX_PAYLOAD);
    s_char_catalog->setCallbacks(&s_catalog_callbacks);

    pSvc->start();

    // Register Relay GATT Service (CA11D000-0100-4E47-4D50-43414E444F00) on the same NimBLEServer
    NimBLEService* pRelaySvc = s_server->createService(RELAY_SERVICE_UUID);
    if (pRelaySvc) {
        s_char_relay_info = pRelaySvc->createCharacteristic(
            RELAY_CHAR_INFO_UUID,
            NIMBLE_PROPERTY::READ,
            32);
        s_char_relay_info->setCallbacks(&s_relay_info_callbacks);

        s_char_relay_auth = pRelaySvc->createCharacteristic(
            RELAY_CHAR_AUTH_UUID,
            NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC |
            NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC |
            NIMBLE_PROPERTY::NOTIFY,
            64);
        s_char_relay_auth->setCallbacks(&s_relay_auth_callbacks);

        s_char_relay_ctrl = pRelaySvc->createCharacteristic(
            RELAY_CHAR_CTRL_UUID,
            NIMBLE_PROPERTY::INDICATE | NIMBLE_PROPERTY::NOTIFY,
            256);
        s_char_relay_ctrl->setCallbacks(&s_relay_ctrl_callbacks);

        s_char_relay_status = pRelaySvc->createCharacteristic(
            RELAY_CHAR_STATUS_UUID,
            NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::WRITE_ENC,
            256);
        s_char_relay_status->setCallbacks(&s_relay_status_callbacks);

        s_char_relay_ota = pRelaySvc->createCharacteristic(
            RELAY_CHAR_OTA_UUID,
            NIMBLE_PROPERTY::NOTIFY | NIMBLE_PROPERTY::INDICATE |
            NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC,
            256);
        s_char_relay_ota->setCallbacks(&s_relay_ota_callbacks);

        pRelaySvc->start();
        ESP_LOGI(TAG, "Relay GATT Service registered (UUID=%s)", RELAY_SERVICE_UUID);
    } else {
        ESP_LOGE(TAG, "Failed to create Relay GATT service");
    }

    s_server->start();

    configure_and_start_advertising(true);
    s_last_info_refresh_ms = now_ms();

    ESP_LOGI(TAG, "BLE GATT Server initialized (UUID=%s, enrolled=%zu, first_boot_pairing=%s)",
             GATT_SERVICE_UUID, s_enrolled_phones.size(), unprovisioned ? "OPEN" : "closed");
}

void ble_gatt_srv_tick(void) {
    if (!s_initialized.load(std::memory_order_relaxed) ||
        s_shutting_down.load(std::memory_order_relaxed)) {
        return;
    }

    // 1. Drain RX writes offloaded from nimble_host callbacks
    if (s_gatt_rx_queue) {
        GattRxItem item;
        int budget = 8;
        while (budget-- > 0 && xQueueReceive(s_gatt_rx_queue, &item, 0) == pdTRUE) {
            if (item.char_id == 0xFF) {
                if (s_server) s_server->disconnect(item.conn_handle);
            } else if (item.char_id == GATT_CHAR_ID_AUTH) {
                handle_auth_write(item);
            } else if (item.char_id == GATT_CHAR_ID_CMD) {
                handle_cmd_write(item);
            } else if (item.char_id == GATT_CHAR_ID_PROV) {
                handle_provision_write(item);
            } else if (item.char_id == GATT_CHAR_ID_CATALOG) {
                handle_catalog_write(item);
            } else if (item.char_id == GATT_CHAR_ID_RELAY_AUTH) {
                handle_relay_auth_write(item);
            } else if (item.char_id == GATT_CHAR_ID_RELAY_STATUS) {
                handle_relay_status_write(item);
            } else if (item.char_id == GATT_CHAR_ID_RELAY_OTA) {
                handle_relay_ota_write(item);
            }
        }
    }

    // 1b. Service Relay Link Manager (pairing timeout, outbound ctrl queue, WS updates)
    relay_link_tick();

    const uint32_t ts = now_ms();

    // 2. Service auth timeouts, PaaK RSSI hysteresis & adaptive conn params
    service_sessions_and_paak(ts);

    // 2a. Service closest-phone automatic Driver Profile switching (pre-Confirm window)
    service_driver_profile_auto_switch(ts);

    // 2b. Service async Wi-Fi scan completion & Wi-Fi connection status notifications
    service_provisioning(ts);

    // 3. Flush rate-limited state notifications
    flush_pending_state_updates(ts);

    // 4. Refresh cached DEVICE_INFO snapshot & advertising flags periodically
    const uint32_t info_refresh_ms = s_standby.load(std::memory_order_relaxed)
        ? INFO_REFRESH_STANDBY_MS
        : INFO_REFRESH_MS;
    if ((ts - s_last_info_refresh_ms) >= info_refresh_ms) {
        s_last_info_refresh_ms = ts;
        uint8_t flags = compute_adv_flags_and_refresh_info();
        if (flags != s_last_adv_flags) {
            s_adv_refresh_needed.store(true, std::memory_order_relaxed);
        }
    }

    // 5. Manage advertising restarts / reconfigurations safely off ble_worker_task
    const bool need_refresh = s_adv_refresh_needed.exchange(false, std::memory_order_relaxed);
    const bool need_restart = s_adv_restart_needed.load(std::memory_order_relaxed);
    if (need_refresh) {
        s_adv_restart_needed.store(false, std::memory_order_relaxed);
        configure_and_start_advertising(true);
    } else if (need_restart && (ts - s_last_adv_retry_ms) >= 500U) {
        s_adv_restart_needed.store(false, std::memory_order_relaxed);
        configure_and_start_advertising(false);
    }
}

void ble_gatt_srv_set_standby(bool standby) {
    if (s_standby.exchange(standby, std::memory_order_relaxed) != standby) {
        if (standby) {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            for (auto& s : s_sessions) {
                if (s.in_use && s.role == SessionRole::RELAY) {
                    s.relay_fast_requested = false;
                }
            }
        }
        relay_link_set_standby(standby);
        s_adv_refresh_needed.store(true, std::memory_order_relaxed);
        ble_mgr_wake_worker();
    }
}

void ble_gatt_srv_shutdown(void) {
    if (!s_initialized.load(std::memory_order_relaxed)) return;
    s_shutting_down.store(true, std::memory_order_relaxed);
    relay_link_shutdown();
    NimBLEAdvertising* pAdv = NimBLEDevice::getAdvertising();
    if (pAdv && pAdv->isAdvertising()) {
        pAdv->stop();
    }
}

void ble_gatt_srv_on_state_change(const std::string& entity_id, const std::string& state) {
    // Track manual door locks (lock-free) so auto-unlock honors a short anti-bounce cooldown
    // and drive pre-Confirm closest-phone Driver Profile auto-switching.
    if (entity_id == "door_locks") {
        if (state == "Locked / Lock" || strcasecmp(state.c_str(), "locked") == 0) {
            const uint32_t ts = now_ms();
            const uint32_t last_auto = s_last_paak_auto_lock_ms.load(std::memory_order_relaxed);
            if (last_auto == 0 || (ts - last_auto) > 4000U) {
                s_last_manual_lock_ms.store(ts, std::memory_order_relaxed);
            }
            s_profile_applied_id.store(0, std::memory_order_relaxed);
            s_profile_applied_rssi.store(-100, std::memory_order_relaxed);
            s_profile_window_open.store(true, std::memory_order_relaxed);
            s_profile_eval_due_ms.store(0, std::memory_order_relaxed);
        } else if (state == "Unlocked / Unlock" || strcasecmp(state.c_str(), "unlocked") == 0) {
            schedule_driver_profile_eval(1500U);
        }
    } else if (entity_id == "driver_profile") {
        uint32_t ts = now_ms();
        s_last_4d8_profile_ms.store(ts == 0 ? 1U : ts, std::memory_order_relaxed);
    } else if (entity_id == "power_state") {
        if (state == "Ignition OFF / Asleep") {
            s_profile_applied_id.store(0, std::memory_order_relaxed);
            s_profile_applied_rssi.store(-100, std::memory_order_relaxed);
            s_profile_window_open.store(true, std::memory_order_relaxed);
            s_profile_power_on_ms.store(0, std::memory_order_relaxed);
            s_profile_eval_due_ms.store(0, std::memory_order_relaxed);
        } else if (s_profile_power_on_ms.load(std::memory_order_relaxed) == 0) {
            uint32_t ts = now_ms();
            s_profile_power_on_ms.store(ts == 0 ? 1U : ts, std::memory_order_relaxed);
            schedule_driver_profile_eval(1000U);
        }
    } else if (entity_id == "doors_status") {
        if (state.find("Driver Door Open") != std::string::npos) {
            schedule_driver_profile_eval(500U);
        }
    }

    // Fast path: zero lock/allocation cost when no authenticated BLE phone is subscribed
    if (s_gatt_state_subscribers.load(std::memory_order_relaxed) == 0) return;
    if (entity_id.empty()) return;

    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        auto it = s_pending_state_updates.find(entity_id);
        if (it != s_pending_state_updates.end()) {
            it->second = state;
        } else {
            if (s_pending_state_updates.size() >= MAX_PENDING_STATE_UPDATES) {
                s_pending_state_updates.erase(s_pending_state_updates.begin());
            }
            s_pending_state_updates.emplace(entity_id, state);
        }
    }
    ble_mgr_wake_worker();
}

void ble_gatt_srv_set_pairing_mode(uint32_t duration_s) {
    if (!s_initialized.load(std::memory_order_relaxed)) return;
    if (duration_s > 300U) duration_s = 300U;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        if (duration_s == 0) {
            s_pairing_mode = false;
            s_pairing_deadline_ms = 0;
        } else {
            s_pairing_mode = true;
            s_pairing_deadline_ms = now_ms() + duration_s * 1000U;
        }
    }
    ESP_LOGI(TAG, "BLE GATT Pairing Mode %s (%us)",
             duration_s > 0 ? "OPENED" : "CLOSED", (unsigned)duration_s);
    s_adv_refresh_needed.store(true, std::memory_order_relaxed);
    ble_mgr_wake_worker();
}

bool ble_gatt_srv_update_phone(const std::string& phone_id,
                               const std::string* name,
                               const bool* paak_enabled,
                               const int* enter_rssi,
                               const int* exit_rssi,
                               const int* exit_timeout_s,
                               const bool* auto_lock,
                               const bool* auto_unlock,
                               const uint8_t* driver_profile) {
    bool found = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        EnrolledPhone* ep = find_enrolled_locked(phone_id);
        if (ep) {
            if (name && !name->empty()) ep->name = name->substr(0, 32);
            if (paak_enabled) ep->paak_enabled = *paak_enabled;
            if (auto_lock) ep->auto_lock = *auto_lock;
            if (auto_unlock) ep->auto_unlock = *auto_unlock;
            if (enter_rssi) ep->enter_rssi = std::clamp(*enter_rssi, -95, -35);
            if (exit_rssi) ep->exit_rssi = std::clamp(*exit_rssi, -100, -45);
            if (exit_timeout_s) ep->exit_timeout_s = std::clamp(*exit_timeout_s, 3, 120);
            if (driver_profile) ep->driver_profile = (*driver_profile <= 3) ? *driver_profile : 0;
            for (auto& s : s_sessions) {
                if (s.in_use && phone_id == s.phone_id) {
                    copy_cstr(s.phone_name, sizeof(s.phone_name), ep->name);
                }
            }
            recompute_any_phone_profile_locked();
            found = true;
        }
    }
    if (found) {
        persist_enrolled_phones();
    }
    return found;
}

bool ble_gatt_srv_is_paak_near(const std::string& phone_filter, int8_t* out_rssi) {
    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    bool matched_near = false;
    int8_t best_rssi = -127;

    auto filter_matches = [&](const char* pid, const char* pname) -> bool {
        if (phone_filter.empty()) return true;
        if (pid && strcasecmp(phone_filter.c_str(), pid) == 0) return true;
        if (pname && pname[0] != '\0' && strcasecmp(phone_filter.c_str(), pname) == 0) return true;
        return false;
    };

    for (const auto& s : s_sessions) {
        if (!s.in_use || !s.authenticated || s.role != SessionRole::PHONE) continue;
        if (s.paak_state != PaakState::NEAR) continue;
        if (!filter_matches(s.phone_id, s.phone_name)) continue;
        matched_near = true;
        const int8_t r = s.has_rssi ? static_cast<int8_t>(std::lround(s.smoothed_rssi)) : s.last_rssi;
        if (r > best_rssi) best_rssi = r;
    }

    if (!matched_near) {
        for (const auto& pe : s_pending_paak_exits) {
            if (filter_matches(pe.phone_id.c_str(), pe.phone_name.c_str())) {
                matched_near = true;
                break;
            }
        }
    }

    if (out_rssi) {
        *out_rssi = (best_rssi > -127) ? best_rssi : -100;
    }
    return matched_near;
}

bool ble_gatt_srv_any_paak_near(void) {
    return ble_gatt_srv_is_paak_near("", nullptr);
}

bool ble_gatt_srv_delete_phone(const std::string& phone_id) {
    bool removed = false;
    uint16_t active_handle = BLE_HS_CONN_HANDLE_NONE;
    bool was_near = false;
    std::string old_name;
    std::string old_peer_id_addr;
    uint8_t old_peer_id_addr_type = 0;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        for (auto it = s_enrolled_phones.begin(); it != s_enrolled_phones.end(); ++it) {
            if (it->phone_id == phone_id) {
                old_name = it->name;
                old_peer_id_addr = it->peer_id_addr;
                old_peer_id_addr_type = it->peer_id_addr_type;
                s_enrolled_phones.erase(it);
                removed = true;
                break;
            }
        }
        for (auto& s : s_sessions) {
            if (s.in_use && s.role == SessionRole::PHONE && phone_id == s.phone_id) {
                active_handle = s.conn_handle;
                was_near = (s.paak_state == PaakState::NEAR);
                if (old_peer_id_addr.empty() && s.peer_id_addr[0] != '\0') {
                    old_peer_id_addr = s.peer_id_addr;
                    old_peer_id_addr_type = s.peer_id_addr_type;
                }
                s.authenticated = false;
                s.paak_state = PaakState::AWAY;
                s.disconnect_requested = true;
            }
        }
        for (auto it = s_pending_paak_exits.begin(); it != s_pending_paak_exits.end(); ) {
            if (it->phone_id == phone_id) {
                was_near = true;
                it = s_pending_paak_exits.erase(it);
            } else {
                ++it;
            }
        }
        recompute_subscriber_counts_locked();
        recompute_any_phone_profile_locked();
    }

    if (!removed) return false;

    cred_store_delete_ble_phone_key(phone_id);
    persist_enrolled_phones();
    s_adv_refresh_needed.store(true, std::memory_order_relaxed);

    if (active_handle != BLE_HS_CONN_HANDLE_NONE && s_server) {
        s_server->disconnect(active_handle);
    }
    if (!old_peer_id_addr.empty()) {
        ble_gatt_srv_delete_peer_bond(old_peer_id_addr.c_str(), old_peer_id_addr_type);
    }
    if (was_near) {
        can_engine_on_ble_device_event(phone_id, "away", -100, old_name, true);
    }
    ESP_LOGI(TAG, "Revoked BLE GATT phone '%s' (id=%s)", old_name.c_str(), phone_id.c_str());
    return true;
}

cJSON* ble_gatt_srv_build_status_json(void) {
    cJSON* obj = cJSON_CreateObject();
    if (!obj) return nullptr;

    const uint32_t ts = now_ms();
    NimBLEAdvertising* pAdv = NimBLEDevice::isInitialized() ? NimBLEDevice::getAdvertising() : nullptr;
    const bool adv_active = (pAdv && pAdv->isAdvertising());

    cJSON_AddBoolToObject(obj, "enabled", s_initialized.load(std::memory_order_relaxed));
    cJSON_AddStringToObject(obj, "service_uuid", GATT_SERVICE_UUID);
    cJSON_AddBoolToObject(obj, "advertising", adv_active);

    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    cJSON_AddBoolToObject(obj, "pairing_mode", s_pairing_mode);
    uint32_t rem_s = 0;
    if (s_pairing_mode && s_pairing_deadline_ms != 0 &&
        static_cast<int32_t>(s_pairing_deadline_ms - ts) > 0) {
        rem_s = (s_pairing_deadline_ms - ts + 999U) / 1000U;
    }
    cJSON_AddNumberToObject(obj, "pairing_remaining_s", rem_s);

    cJSON* conns = cJSON_CreateArray();
    if (conns) {
        for (const auto& s : s_sessions) {
            if (!s.in_use || s.role == SessionRole::RELAY) continue;
            cJSON* itm = cJSON_CreateObject();
            if (!itm) continue;
            cJSON_AddNumberToObject(itm, "handle", s.conn_handle);
            cJSON_AddStringToObject(itm, "address", s.peer_addr);
            cJSON_AddBoolToObject(itm, "authenticated", s.authenticated);
            cJSON_AddStringToObject(itm, "phone_id", s.phone_id);
            cJSON_AddStringToObject(itm, "name", s.phone_name);
            cJSON_AddNumberToObject(itm, "mtu", s.mtu);
            cJSON_AddNumberToObject(itm, "rssi", s.last_rssi);
            cJSON_AddStringToObject(itm, "paak_state", paak_state_str(s.paak_state));
            cJSON_AddBoolToObject(itm, "state_subscribed", s.state_subscribed);
            EnrolledPhone* ep = find_enrolled_locked(std::string(s.phone_id));
            cJSON_AddStringToObject(itm, "driver_profile", driver_profile_to_str(ep ? ep->driver_profile : 0));
            cJSON_AddItemToArray(conns, itm);
        }
        cJSON_AddItemToObject(obj, "connected_phones", conns);
    }

    cJSON* enrolled = cJSON_CreateArray();
    if (enrolled) {
        for (const auto& p : s_enrolled_phones) {
            cJSON* itm = cJSON_CreateObject();
            if (!itm) continue;
            cJSON_AddStringToObject(itm, "phone_id", p.phone_id.c_str());
            cJSON_AddStringToObject(itm, "name", p.name.c_str());
            cJSON_AddBoolToObject(itm, "paak_enabled", p.paak_enabled);
            cJSON_AddBoolToObject(itm, "auto_lock", p.auto_lock);
            cJSON_AddBoolToObject(itm, "auto_unlock", p.auto_unlock);
            cJSON_AddNumberToObject(itm, "enter_rssi", p.enter_rssi);
            cJSON_AddNumberToObject(itm, "exit_rssi", p.exit_rssi);
            cJSON_AddNumberToObject(itm, "exit_timeout_s", p.exit_timeout_s);
            cJSON_AddStringToObject(itm, "driver_profile", driver_profile_to_str(p.driver_profile));
            cJSON_AddItemToArray(enrolled, itm);
        }
        cJSON_AddItemToObject(obj, "enrolled_phones", enrolled);
    }

    return obj;
}

bool ble_gatt_srv_has_pending_work(void) {
    if (!s_initialized.load(std::memory_order_relaxed)) return false;
    if (s_gatt_rx_queue && uxQueueMessagesWaiting(s_gatt_rx_queue) > 0) return true;
    if (relay_link_has_pending_work()) return true;
    if (s_adv_refresh_needed.load(std::memory_order_relaxed)) return true;
    if (s_gatt_state_subscribers.load(std::memory_order_relaxed) > 0) {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        if (!s_pending_state_updates.empty()) return true;
    }
    return false;
}

bool ble_gatt_srv_has_interactive_client(void) {
    return s_gatt_interactive_clients.load(std::memory_order_relaxed) > 0;
}

uint32_t ble_gatt_srv_next_wakeup_ms(void) {
    if (!s_initialized.load(std::memory_order_relaxed)) {
        return 1000U;
    }
    if (ble_gatt_srv_has_pending_work()) {
        return 10U;
    }
    if (s_wifi_scan_wait.active || s_wifi_watch.active) {
        return 150U;
    }
    if (s_adv_refresh_needed.load(std::memory_order_relaxed)) {
        return 20U;
    }
    if (s_adv_restart_needed.load(std::memory_order_relaxed)) {
        return 250U;
    }

    const bool standby = s_standby.load(std::memory_order_relaxed);
    const uint32_t ts = now_ms();
    uint32_t wait_ms = standby ? INFO_REFRESH_STANDBY_MS : 1000U;
    wait_ms = std::min<uint32_t>(wait_ms, relay_link_next_wakeup_ms());

    const uint32_t profile_due = s_profile_eval_due_ms.load(std::memory_order_relaxed);
    if (profile_due != 0 && s_profile_window_open.load(std::memory_order_relaxed)) {
        int32_t rem = static_cast<int32_t>(profile_due - ts);
        wait_ms = (rem <= 20) ? 20U : std::min<uint32_t>(wait_ms, static_cast<uint32_t>(rem));
    }

    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    if (!s_pending_paak_exits.empty()) {
        wait_ms = std::min<uint32_t>(wait_ms, 250U);
    }
    if (s_pairing_mode && s_pairing_deadline_ms != 0) {
        wait_ms = std::min<uint32_t>(wait_ms, 500U);
    }
    for (const auto& s : s_sessions) {
        if (!s.in_use) continue;
        if (!s.authenticated) {
            wait_ms = std::min<uint32_t>(wait_ms, 150U);
            continue;
        }
        if (s.conn_param_retry_pending) {
            if (s.conn_param_retry_after_ms == 0) {
                wait_ms = std::min<uint32_t>(wait_ms, 20U);
            } else {
                int32_t rem = static_cast<int32_t>(s.conn_param_retry_after_ms - ts);
                wait_ms = (rem <= 20) ? 20U : std::min<uint32_t>(wait_ms, static_cast<uint32_t>(rem));
            }
        }
        if (s.role != SessionRole::PHONE) continue;
        EnrolledPhone* ep = find_enrolled_locked(std::string(s.phone_id));
        const bool paak_en = ep ? ep->paak_enabled : false;
        const uint8_t dp = ep ? ep->driver_profile : 0;
        if (paak_en || (dp >= 1 && dp <= 3)) {
            const uint32_t poll_ms = should_use_standby_far_locked(s, ep, standby, ts)
                ? PAAK_POLL_STANDBY_MS
                : PAAK_POLL_FAST_MS;
            if (s.last_rssi_poll_ms == 0) {
                wait_ms = std::min<uint32_t>(wait_ms, 20U);
            } else {
                const uint32_t elapsed = ts - s.last_rssi_poll_ms;
                const uint32_t rem = (elapsed >= poll_ms) ? 20U : std::max<uint32_t>(20U, poll_ms - elapsed);
                wait_ms = std::min<uint32_t>(wait_ms, rem);
            }
        }
    }
    return wait_ms;
}

bool ble_gatt_srv_send_relay_auth(uint16_t conn_handle, const uint8_t* data, size_t len) {
    if (!s_char_relay_auth || !data || len == 0 || conn_handle == BLE_HS_CONN_HANDLE_NONE) {
        return false;
    }
    bool subscribed = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s || s->role != SessionRole::RELAY) return false;
        subscribed = s->relay_auth_subscribed;
    }
    if (!subscribed) return false;
    return s_char_relay_auth->notify(data, len, conn_handle);
}

bool ble_gatt_srv_send_relay_ctrl(uint16_t conn_handle,
                                  const uint8_t* data,
                                  size_t len,
                                  int64_t* out_end_tx_us) {
    if (!s_char_relay_ctrl || !data || len == 0 || conn_handle == BLE_HS_CONN_HANDLE_NONE) {
        return false;
    }

    uint16_t mtu = 23;
    uint8_t seq = 0;
    bool use_indicate = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s || !s->authenticated || s->role != SessionRole::RELAY || !s->relay_ctrl_subscribed) {
            return false;
        }
        mtu = s->mtu;
        seq = s->tx_seq++;
        use_indicate = s->relay_ctrl_indicate;
    }

    const uint16_t live_mtu = ble_att_mtu(conn_handle);
    if (live_mtu > mtu) {
        mtu = live_mtu;
    }

    const size_t max_chunk = (mtu > 23) ? static_cast<size_t>(mtu - 5) : 18U;
    uint8_t pkt[248];
    const size_t cap = std::min<size_t>(max_chunk, sizeof(pkt) - 2);

    size_t offset = 0;
    size_t chunk_idx = 0;
    while (offset < len) {
        const size_t take = std::min<size_t>(cap, len - offset);
        uint8_t flags = 0;
        if (offset == 0) flags |= CHUNK_FLAG_START;
        if (offset + take >= len) flags |= CHUNK_FLAG_END;

        pkt[0] = seq;
        pkt[1] = flags;
        memcpy(pkt + 2, data + offset, take);

        bool sent = false;
        const int max_attempts = use_indicate ? 30 : 6; // Indications need >=1 conn interval for HVC ack
        for (int attempt = 0; attempt < max_attempts; ++attempt) {
            const bool ok = use_indicate
                ? s_char_relay_ctrl->indicate(pkt, take + 2, conn_handle)
                : s_char_relay_ctrl->notify(pkt, take + 2, conn_handle);
            if (ok) {
                if ((flags & CHUNK_FLAG_END) && out_end_tx_us) {
                    *out_end_tx_us = esp_timer_get_time();
                }
                sent = true;
                break;
            }
            if (s_shutting_down.load(std::memory_order_relaxed)) {
                return false;
            }
            vTaskDelay(pdMS_TO_TICKS(15));
            bool still_ok = false;
            {
                std::lock_guard<std::mutex> lock(s_gatt_mutex);
                GattSession* s = find_session_locked(conn_handle);
                still_ok = (s && s->authenticated && s->role == SessionRole::RELAY && s->relay_ctrl_subscribed);
            }
            if (!still_ok) return false;
        }
        if (!sent) {
            ESP_LOGW(TAG, "Relay ctrl chunk dropped (handle=%u seq=%u offset=%zu/%zu mtu=%u)",
                     conn_handle, (unsigned)seq, offset, len, (unsigned)mtu);
            return false;
        }
        offset += take;
        ++chunk_idx;
        if (offset < len && (chunk_idx % 2U) == 0U) {
            vTaskDelay(pdMS_TO_TICKS(8));
        }
    }
    return true;
}

bool ble_gatt_srv_send_relay_ota(uint16_t conn_handle,
                                 const uint8_t* data,
                                 size_t len,
                                 bool force_indicate) {
    if (!s_char_relay_ota || !data || len == 0 || len > 248U || conn_handle == BLE_HS_CONN_HANDLE_NONE) {
        return false;
    }

    bool use_indicate = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (!s || !s->authenticated || s->role != SessionRole::RELAY || !s->relay_ota_subscribed) {
            return false;
        }
        use_indicate = (force_indicate && s->relay_ota_indicate) ||
                       (!s->relay_ota_notify && s->relay_ota_indicate);
    }

    const int max_attempts = use_indicate ? 30 : 25;
    for (int attempt = 0; attempt < max_attempts; ++attempt) {
        const bool ok = use_indicate
            ? s_char_relay_ota->indicate(data, len, conn_handle)
            : s_char_relay_ota->notify(data, len, conn_handle);
        if (ok) {
            return true;
        }
        if (s_shutting_down.load(std::memory_order_relaxed)) {
            return false;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
        bool still_ok = false;
        {
            std::lock_guard<std::mutex> lock(s_gatt_mutex);
            GattSession* s = find_session_locked(conn_handle);
            still_ok = (s && s->authenticated && s->role == SessionRole::RELAY && s->relay_ota_subscribed);
        }
        if (!still_ok) return false;
    }
    return false;
}

bool ble_gatt_srv_is_relay_ota_subscribed(uint16_t conn_handle) {
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE) return false;
    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    GattSession* s = find_session_locked(conn_handle);
    return s && s->authenticated && s->role == SessionRole::RELAY && s->relay_ota_subscribed;
}

uint16_t ble_gatt_srv_get_relay_mtu(uint16_t conn_handle) {
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE) return 23;
    uint16_t mtu = 23;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (s) mtu = s->mtu;
    }
    const uint16_t live_mtu = ble_att_mtu(conn_handle);
    return (live_mtu > mtu) ? live_mtu : mtu;
}

bool ble_gatt_srv_set_relay_authenticated(uint16_t conn_handle,
                                          const char* relay_id,
                                          const uint8_t expected_nonce[16],
                                          bool* out_ctrl_subscribed,
                                          uint32_t* out_ctrl_sub_seq) {
    bool ok = false;
    bool ctrl_sub = false;
    uint32_t sub_seq = 0;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (s && s->role != SessionRole::PHONE &&
            (!expected_nonce || memcmp(s->nonce, expected_nonce, 16) == 0)) {
            s->role = SessionRole::RELAY;
            s->authenticated = true;
            s->failed_auth_count = 0;
            if (relay_id) {
                copy_cstr(s->relay_id, sizeof(s->relay_id), relay_id);
            }
            ctrl_sub = s->relay_ctrl_subscribed;
            sub_seq = s->relay_ctrl_sub_seq;
            ok = true;
        }
        recompute_subscriber_counts_locked();
    }
    if (out_ctrl_subscribed) *out_ctrl_subscribed = ctrl_sub;
    if (out_ctrl_sub_seq) *out_ctrl_sub_seq = sub_seq;
    return ok;
}

bool ble_gatt_srv_get_relay_session_state(uint16_t conn_handle,
                                          const uint8_t expected_nonce[16],
                                          bool* out_ctrl_subscribed,
                                          uint32_t* out_ctrl_sub_seq) {
    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    GattSession* s = find_session_locked(conn_handle);
    if (!s || s->role != SessionRole::RELAY || !s->authenticated ||
        (expected_nonce && memcmp(s->nonce, expected_nonce, 16) != 0)) {
        return false;
    }
    if (out_ctrl_subscribed) *out_ctrl_subscribed = s->relay_ctrl_subscribed;
    if (out_ctrl_sub_seq) *out_ctrl_sub_seq = s->relay_ctrl_sub_seq;
    return true;
}

void ble_gatt_srv_disconnect_handle(uint16_t conn_handle) {
    if (s_server && conn_handle != BLE_HS_CONN_HANDLE_NONE) {
        s_server->disconnect(conn_handle);
    }
}

void ble_gatt_srv_delete_peer_bond(const char* id_addr_str, uint8_t addr_type) {
    if (!id_addr_str || id_addr_str[0] == '\0' || !NimBLEDevice::isInitialized()) return;
    NimBLEAddress addr(std::string(id_addr_str), addr_type);
    if (addr.isNull()) return;

    // Delete matching bonded peer(s) using the exact stored ble_addr_t (handles PUBLIC/RANDOM/PUBLIC_ID/RANDOM_ID
    // mismatches, because ble_store_util_delete_peer() returns 0 even when no entry matched addr.type).
    int deleted = 0;
#if MYNEWT_VAL(BLE_STORE_MAX_BONDS)
    ble_addr_t bonded[MYNEWT_VAL(BLE_STORE_MAX_BONDS)];
    int num_peers = 0;
    if (ble_store_util_bonded_peers(bonded, &num_peers, MYNEWT_VAL(BLE_STORE_MAX_BONDS)) == 0) {
        const ble_addr_t* want = addr.getBase();
        for (int i = 0; i < num_peers; ++i) {
            if (memcmp(bonded[i].val, want->val, 6) == 0) {
                int rc = ble_store_util_delete_peer(&bonded[i]);
                if (rc == 0) ++deleted;
            }
        }
    }
#endif
    int direct_rc = ble_store_util_delete_peer(addr.getBase());
    ESP_LOGI(TAG, "Deleted NimBLE bond for peer %s (type=%u, matched=%d, rc=%d)",
             id_addr_str, (unsigned)addr_type, deleted, direct_rc);
}

void ble_gatt_srv_request_adv_refresh(void) {
    s_adv_refresh_needed.store(true, std::memory_order_relaxed);
    ble_mgr_wake_worker();
}

void ble_gatt_srv_promote_relay_fast(uint16_t conn_handle) {
    if (!s_server || conn_handle == BLE_HS_CONN_HANDLE_NONE) return;
    bool need_fast = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (s && s->authenticated && s->role == SessionRole::RELAY) {
            s->relay_fast_requested = true;
            const bool already_fast = s->conn_params_known &&
                                      s->conn_itvl > 0 &&
                                      s->conn_itvl <= 24 &&
                                      s->conn_latency == 0;
            if (s->conn_profile != ConnParamProfile::RELAY_FAST || !already_fast) {
                need_fast = true;
            }
        }
    }
    if (need_fast) {
        apply_session_conn_params(conn_handle, ConnParamProfile::RELAY_FAST);
    }
}

void ble_gatt_srv_release_relay_fast(uint16_t conn_handle) {
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE) return;
    bool wake = false;
    {
        std::lock_guard<std::mutex> lock(s_gatt_mutex);
        GattSession* s = find_session_locked(conn_handle);
        if (s && s->role == SessionRole::RELAY && s->relay_fast_requested) {
            s->relay_fast_requested = false;
            wake = s_standby.load(std::memory_order_relaxed);
        }
    }
    if (wake) {
        ble_mgr_wake_worker();
    }
}

bool ble_gatt_srv_is_relay_conn_fast(uint16_t conn_handle) {
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE) return false;
    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    GattSession* s = find_session_locked(conn_handle);
    if (!s || !s->authenticated || s->role != SessionRole::RELAY) {
        return false;
    }
    return s->conn_params_known &&
           s->conn_itvl > 0 &&
           s->conn_itvl <= 24 &&
           s->conn_latency == 0;
}

bool ble_gatt_srv_get_relay_conn_params(uint16_t conn_handle,
                                        uint16_t* out_conn_itvl,
                                        uint16_t* out_conn_latency) {
    if (out_conn_itvl) *out_conn_itvl = 0;
    if (out_conn_latency) *out_conn_latency = 0;
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE) return false;
    std::lock_guard<std::mutex> lock(s_gatt_mutex);
    GattSession* s = find_session_locked(conn_handle);
    if (!s || !s->authenticated || s->role != SessionRole::RELAY ||
        !s->conn_params_known || s->conn_itvl == 0) {
        return false;
    }
    if (out_conn_itvl) *out_conn_itvl = s->conn_itvl;
    if (out_conn_latency) *out_conn_latency = s->conn_latency;
    return true;
}

#else // !(CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL)

void ble_gatt_srv_init(void) {}
void ble_gatt_srv_tick(void) {}
void ble_gatt_srv_set_standby(bool standby) { (void)standby; }
void ble_gatt_srv_shutdown(void) {}
void ble_gatt_srv_on_state_change(const std::string& entity_id, const std::string& state) {
    (void)entity_id; (void)state;
}
void ble_gatt_srv_set_pairing_mode(uint32_t duration_s) { (void)duration_s; }
bool ble_gatt_srv_update_phone(const std::string& phone_id,
                               const std::string* name,
                               const bool* paak_enabled,
                               const int* enter_rssi,
                               const int* exit_rssi,
                               const int* exit_timeout_s,
                               const bool* auto_lock,
                               const bool* auto_unlock,
                               const uint8_t* driver_profile) {
    (void)phone_id; (void)name; (void)paak_enabled; (void)enter_rssi; (void)exit_rssi; (void)exit_timeout_s;
    (void)auto_lock; (void)auto_unlock; (void)driver_profile;
    return false;
}
bool ble_gatt_srv_delete_phone(const std::string& phone_id) { (void)phone_id; return false; }
bool ble_gatt_srv_is_paak_near(const std::string& phone_filter, int8_t* out_rssi) {
    (void)phone_filter;
    if (out_rssi) *out_rssi = -100;
    return false;
}
bool ble_gatt_srv_any_paak_near(void) { return false; }

cJSON* ble_gatt_srv_build_status_json(void) {
    cJSON* obj = cJSON_CreateObject();
    if (obj) {
        cJSON_AddBoolToObject(obj, "enabled", false);
        cJSON_AddBoolToObject(obj, "advertising", false);
        cJSON_AddBoolToObject(obj, "pairing_mode", false);
        cJSON_AddNumberToObject(obj, "pairing_remaining_s", 0);
        cJSON_AddItemToObject(obj, "connected_phones", cJSON_CreateArray());
        cJSON_AddItemToObject(obj, "enrolled_phones", cJSON_CreateArray());
    }
    return obj;
}

bool ble_gatt_srv_has_pending_work(void) { return false; }
bool ble_gatt_srv_has_interactive_client(void) { return false; }
uint32_t ble_gatt_srv_next_wakeup_ms(void) { return 1000U; }

bool ble_gatt_srv_send_relay_auth(uint16_t, const uint8_t*, size_t) { return false; }
bool ble_gatt_srv_send_relay_ctrl(uint16_t, const uint8_t*, size_t, int64_t*) { return false; }
bool ble_gatt_srv_send_relay_ota(uint16_t, const uint8_t*, size_t, bool) { return false; }
bool ble_gatt_srv_is_relay_ota_subscribed(uint16_t) { return false; }
uint16_t ble_gatt_srv_get_relay_mtu(uint16_t) { return 23; }
bool ble_gatt_srv_set_relay_authenticated(uint16_t, const char*, const uint8_t[16], bool*, uint32_t*) { return false; }
bool ble_gatt_srv_get_relay_session_state(uint16_t, const uint8_t[16], bool*, uint32_t*) { return false; }
void ble_gatt_srv_disconnect_handle(uint16_t) {}
void ble_gatt_srv_delete_peer_bond(const char*, uint8_t) {}
void ble_gatt_srv_request_adv_refresh(void) {}
void ble_gatt_srv_promote_relay_fast(uint16_t) {}
void ble_gatt_srv_release_relay_fast(uint16_t) {}
bool ble_gatt_srv_is_relay_conn_fast(uint16_t) { return false; }
bool ble_gatt_srv_get_relay_conn_params(uint16_t, uint16_t* out_itvl, uint16_t* out_lat) {
    if (out_itvl) *out_itvl = 0;
    if (out_lat) *out_lat = 0;
    return false;
}

#endif // CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL
