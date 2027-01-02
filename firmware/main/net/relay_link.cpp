#include "relay_link.h"
#include "sdkconfig.h"
#include "esp_log.h"

#if CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL

#include "api.h"
#include "auto_updater.h"
#include "ble_gatt_srv.h"
#include "ble_mgr.h"
#include "can_engine.h"
#include "cred_store.h"
#include "parser.h"
#include "power_mgr.h"
#include "psram_alloc.h"
#include "relay_ota_mgr.h"
#include "remote_climate.h"
#include "remote_climate_plan.h"
#include "types.h"

#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "host/ble_hs.h"
#include "mbedtls/platform_util.h"
#include "nvs.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <strings.h>

extern std::string g_device_id;

static const char* TAG = "RELAY_LINK";

namespace {

static constexpr const char* BLE_NVS_NS            = "ble_cfg";
static constexpr const char* NVS_KEY_GATT_RELAYS   = "gatt_relays";
static constexpr size_t MAX_PAIRED_RELAYS          = 4;
static constexpr size_t MAX_DISCOVERED_RELAYS      = 6;
static constexpr size_t MAX_DISMISSED_RELAYS       = 16;
static constexpr uint32_t DISCOVERED_STALE_MS      = 30000U;
static constexpr uint32_t DEFAULT_PAIR_DURATION_S  = 60U;
static constexpr uint32_t MAX_PAIR_DURATION_S      = 180U;
static constexpr UBaseType_t RELAY_TX_QUEUE_LEN       = 16;
static constexpr size_t RELAY_TX_MAX_PAYLOAD          = 96; // Fits BUS_CONFIG, TX_SINGLE (up to 64B FD), IDENTIFY, STANDBY_HINT
static constexpr uint8_t  BUS_CONFIG_MAX_RETRIES      = 5;
static constexpr uint32_t BUS_CONFIG_RETRY_BACKOFF_MS = 500U;

enum class RelayConnState : uint8_t {
    OFFLINE       = 0,
    AUTHENTICATED = 1, // Auth succeeded; awaiting ctrl subscribe + HELLO
    READY         = 2, // Authenticated + ctrl subscribed + HELLO received
};

struct RelayPortRuntime {
    uint8_t        assigned_bus     = 0;
    RelayPhyMode   phy_mode         = RelayPhyMode::OFF;
    bool           listen_only      = false;
    bool           config_set       = false; // Configured via relay_link_send_bus_config()
    bool           config_dirty     = false; // Pending BUS_CONFIG send/replay on READY
    bool           rx_filters_dirty = false; // Pending RX_FILTER_SET sync on READY
    uint32_t       config_gen       = 0;     // Monotonic per-port config version
    uint8_t        config_retry_cnt = 0;     // Bounded retries if BLE ctrl send transiently fails
    uint32_t       config_retry_ms  = 0;     // Next retry timestamp (ms)
    RelayPortState state            = RelayPortState::OFF;
    uint8_t        tec              = 0;
    uint8_t        rec              = 0;
    uint32_t       tx_ok_total      = 0;
    uint32_t       tx_fail_total    = 0;
};

struct PairedRelay {
    std::string    relay_id;              // 12-char lowercase hex from relay base eFuse MAC
    std::string    name;                  // User label or default "can-do-relay-XXXX"
    RelayHwType    hw_type = RelayHwType::UNKNOWN;
    uint8_t        ports = 1;
    uint8_t        fd_mask = 0;
    uint8_t        max_plan_entries = RELAY_MAX_PLAN_ENTRIES;
    std::string    peer_addr;             // Identity BLE address for bond cleanup
    uint8_t        peer_addr_type = 0;
    uint8_t        fw_major = 0;
    uint8_t        fw_minor = 0;
    uint8_t        fw_patch = 0;
    std::string    fw_version;            // Real PROJECT_VER string from extended HELLO (e.g. "2026.12.27-r003")
    bool           ota_capable = false;   // Persisted once 0105 subscription is observed

    // Live runtime state (not persisted)
    RelayConnState state = RelayConnState::OFFLINE;
    uint16_t       conn_handle = BLE_HS_CONN_HANDLE_NONE;
    bool           ctrl_subscribed = false;
    uint32_t       ctrl_sub_seq = 0;
    bool           ota_subscribed = false;
    bool           hello_received = false;
    int8_t         rssi = -100;
    uint32_t       uptime_s = 0;
    uint16_t       vbat_mv = 0;
    uint16_t       active_plan_id = 0;
    uint16_t       last_plan_id = 0;
    uint8_t        last_plan_err = 0;
    uint32_t       last_status_ms = 0;
    bool           conn_params_known = false;
    uint16_t       conn_itvl = 0;          // Negotiated BLE interval (1.25 ms units)
    uint16_t       conn_latency = 0;       // Negotiated BLE peripheral latency
    uint16_t       plan_rtt_ewma_ms = 0;   // Smoothed PLAN_INSTALL -> PLAN_ACK RTT (ms)
    RelayPortRuntime port_rt[RELAY_MAX_PORTS];
};

struct DiscoveredRelay {
    std::string relay_id;            // Provisional 12-char lowercase hex (OUI + mac_suffix) or 00000000XXXX
    std::string name;                // "can-do-relay-XXXX"
    std::string peer_addr;
    uint8_t     addr_type = 0;
    RelayHwType hw_type = RelayHwType::UNKNOWN;
    uint8_t     ports = 1;
    uint8_t     fd_mask = 0;
    uint8_t     mac_suffix[2] = {0, 0};
    int8_t      rssi = -100;
    bool        button_pressed = false;
    uint32_t    last_seen_ms = 0;
    bool        ws_notified = false;
};

struct RelayTxQueueItem {
    char        relay_id[13];
    RelayOpcode opcode;
    uint16_t    payload_len;
    uint8_t     payload[RELAY_TX_MAX_PAYLOAD];
};

struct PendingPlanTx {
    bool                tx_pending = false;
    bool                waiting_ack = false;
    bool                tx_done = false;
    bool                tx_ok = false;
    bool                ack_received = false;
    bool                disconnected = false;
    char                relay_id[13] = {0};
    uint16_t            plan_id = 0;
    uint8_t             ports_mask = 0;
    size_t              env_len = 0;
    int64_t             end_tx_us = 0;
    int64_t             ack_rx_us = 0;
    RelayPlanAckPayload ack = {};
};

struct FastWarmupWait {
    bool     waiting = false;
    uint16_t conn_handle = BLE_HS_CONN_HANDLE_NONE;
    bool     confirmed = false;
    bool     aborted = false;
};

struct PendingUdsQuery {
    bool           waiting = false;
    bool           completed = false;
    bool           aborted = false;
    char           relay_id[13] = {0};
    uint16_t       query_id = 0;
    RelayUdsStatus status = RelayUdsStatus::TIMEOUT;
    uint16_t       resp_len = 0;
};

static std::mutex s_relay_mutex;

// StaticQueue_t MUST live in internal DRAM (.bss); only backing storage goes in PSRAM.
static StaticQueue_t s_relay_tx_queue_struct;
static uint8_t* s_relay_tx_queue_storage = nullptr;
static QueueHandle_t s_relay_tx_queue = nullptr;

// PSRAM-backed single-slot buffers for PLAN_INSTALL, RX_FILTER_SET & UDS_RESP (0 bytes internal DRAM)
static uint8_t* s_plan_payload_buf = nullptr;
static uint8_t* s_plan_env_buf = nullptr;
static uint8_t* s_plan_send_buf = nullptr;
static uint8_t* s_rx_filter_payload_buf = nullptr;
static uint8_t* s_rx_filter_env_buf = nullptr;
static uint8_t* s_uds_resp_buf = nullptr;
static SemaphoreHandle_t s_plan_ack_sem = nullptr;
static SemaphoreHandle_t s_conn_fast_sem = nullptr;
static SemaphoreHandle_t s_uds_resp_sem = nullptr;

static PsramVector<PairedRelay> s_paired_relays;
static PsramVector<DiscoveredRelay> s_discovered_relays;
static PsramVector<std::string> s_dismissed_ids;

static std::atomic<bool>     s_initialized{false};
static std::atomic<bool>     s_shutting_down{false};
static std::atomic<bool>     s_standby{false};
static std::atomic<bool>     s_standby_hint_dirty{false};
static std::atomic<bool>     s_bus_config_replay_dirty{false};
static std::atomic<bool>     s_bus_config_retry_pending{false};
static std::atomic<bool>     s_rx_filters_dirty{false};
static std::atomic<bool>     s_plan_tx_pending{false};
static std::atomic<bool>     s_has_paired_relays{false};
static std::atomic<bool>     s_pairing_open{false};
static std::atomic<uint16_t> s_pairing_target_suffix_u16{0}; // (mac[4] << 8) | mac[5]
static std::atomic<bool>     s_ws_discovery_dirty{false};
static std::atomic<bool>     s_ws_status_dirty{false};
static std::atomic<uint16_t> s_next_msg_id{1};
static std::atomic<uint16_t> s_next_uds_qid{1};

// Protected by s_relay_mutex
static std::string     s_pairing_target_id;
static uint32_t        s_pairing_deadline_ms = 0;
static uint32_t        s_last_prune_ms = 0;
static PendingPlanTx   s_pending_plan;
static FastWarmupWait  s_fast_wait;
static PendingUdsQuery s_pending_uds;

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static const char* relay_state_str(RelayConnState st) {
    switch (st) {
        case RelayConnState::READY:         return "ready";
        case RelayConnState::AUTHENTICATED: return "connecting";
        case RelayConnState::OFFLINE:
        default:                            return "offline";
    }
}

static void mac6_to_relay_id(const uint8_t mac[6], std::string& out) {
    char buf[13];
    snprintf(buf, sizeof(buf), "%02x%02x%02x%02x%02x%02x",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    out.assign(buf, 12);
}

static std::string make_default_relay_name(const uint8_t mac_suffix[2]) {
    char buf[24];
    snprintf(buf, sizeof(buf), "can-do-relay-%02X%02X", mac_suffix[0], mac_suffix[1]);
    return std::string(buf);
}

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool parse_hex_byte(const char* p, uint8_t& out) {
    int hi = hex_nibble(p[0]);
    int lo = hex_nibble(p[1]);
    if (hi < 0 || lo < 0) return false;
    out = static_cast<uint8_t>((hi << 4) | lo);
    return true;
}

static std::string to_lower_hex(const std::string& in) {
    std::string out;
    out.reserve(in.size());
    for (char c : in) {
        out.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(c))));
    }
    return out;
}

static bool parse_mac_str_full6(const char* addr, uint8_t out_mac[6]) {
    if (!addr || strlen(addr) < 17) return false;
    // Expected format "AA:BB:CC:DD:EE:FF"
    return parse_hex_byte(addr + 0, out_mac[0]) &&
           addr[2] == ':' &&
           parse_hex_byte(addr + 3, out_mac[1]) &&
           addr[5] == ':' &&
           parse_hex_byte(addr + 6, out_mac[2]) &&
           addr[8] == ':' &&
           parse_hex_byte(addr + 9, out_mac[3]) &&
           addr[11] == ':' &&
           parse_hex_byte(addr + 12, out_mac[4]) &&
           addr[14] == ':' &&
           parse_hex_byte(addr + 15, out_mac[5]);
}

// Reconstruct exact base eFuse MAC from public ESP32 BT MAC (ESP_MAC_BT = base_mac + 2)
// and the beacon's base_mac[4..5] suffix, handling 16-bit wrap-around across 0xFFFE/0xFFFF -> 0x0000/0x0001.
static void derive_provisional_base_mac(const char* peer_addr,
                                        uint8_t addr_type,
                                        const uint8_t base_suffix[2],
                                        uint8_t out_mac[6]) {
    memset(out_mac, 0, 6);
    out_mac[4] = base_suffix[0];
    out_mac[5] = base_suffix[1];
    if (addr_type != BLE_ADDR_PUBLIC) return;

    uint8_t bt_mac[6] = {0};
    if (!parse_mac_str_full6(peer_addr, bt_mac)) return;
    memcpy(out_mac, bt_mac, 4);

    const uint32_t bt_s = (static_cast<uint32_t>(bt_mac[4]) << 8) | bt_mac[5];
    const uint32_t base_s = (static_cast<uint32_t>(base_suffix[0]) << 8) | base_suffix[1];
    if (bt_s < base_s && (base_s + 2U) == (0x10000U + bt_s)) {
        // Carry propagated from byte 4 into byte 3 (and potentially higher bytes)
        uint32_t prefix = (static_cast<uint32_t>(out_mac[0]) << 24) |
                          (static_cast<uint32_t>(out_mac[1]) << 16) |
                          (static_cast<uint32_t>(out_mac[2]) << 8) |
                          static_cast<uint32_t>(out_mac[3]);
        --prefix;
        out_mac[0] = static_cast<uint8_t>((prefix >> 24) & 0xFFU);
        out_mac[1] = static_cast<uint8_t>((prefix >> 16) & 0xFFU);
        out_mac[2] = static_cast<uint8_t>((prefix >> 8) & 0xFFU);
        out_mac[3] = static_cast<uint8_t>(prefix & 0xFFU);
    }
}

static bool is_valid_relay_id(const std::string& id) {
    if (id.size() != 12) return false;
    for (char c : id) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

static PairedRelay* find_paired_by_id_locked(const std::string& relay_id) {
    for (auto& r : s_paired_relays) {
        if (r.relay_id == relay_id) return &r;
    }
    return nullptr;
}

static PairedRelay* find_paired_by_handle_locked(uint16_t conn_handle) {
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE) return nullptr;
    for (auto& r : s_paired_relays) {
        if (r.conn_handle == conn_handle) return &r;
    }
    return nullptr;
}

static bool is_dismissed_locked(const std::string& relay_id) {
    for (const auto& d : s_dismissed_ids) {
        if (d == relay_id) return true;
    }
    return false;
}

static void update_paired_flag_locked(void) {
    s_has_paired_relays.store(!s_paired_relays.empty(), std::memory_order_release);
}

static bool mark_bus_config_replay_locked(PairedRelay& pr) {
    bool any = false;
    for (uint8_t i = 0; i < pr.ports && i < RELAY_MAX_PORTS; ++i) {
        if (!pr.port_rt[i].config_set) continue;
        if (pr.port_rt[i].phy_mode == RelayPhyMode::FD_500K_2M &&
            (pr.fd_mask & static_cast<uint8_t>(1U << i)) == 0) {
            continue;
        }
        pr.port_rt[i].config_dirty = true;
        pr.port_rt[i].rx_filters_dirty = true;
        pr.port_rt[i].config_retry_cnt = 0;
        pr.port_rt[i].config_retry_ms = 0;
        any = true;
    }
    return any;
}

static void load_paired_relays(void) {
    nvs_handle_t h;
    if (nvs_open(BLE_NVS_NS, NVS_READONLY, &h) != ESP_OK) return;
    size_t req = 0;
    if (nvs_get_str(h, NVS_KEY_GATT_RELAYS, nullptr, &req) != ESP_OK || req == 0 || req > 4096) {
        nvs_close(h);
        return;
    }
    std::string json(req, '\0');
    if (nvs_get_str(h, NVS_KEY_GATT_RELAYS, &json[0], &req) != ESP_OK) {
        nvs_close(h);
        return;
    }
    nvs_close(h);

    cJSON* arr = cJSON_Parse(json.c_str());
    if (!arr || !cJSON_IsArray(arr)) {
        if (arr) cJSON_Delete(arr);
        return;
    }

    std::lock_guard<std::mutex> lock(s_relay_mutex);
    s_paired_relays.clear();
    cJSON* item = nullptr;
    cJSON_ArrayForEach(item, arr) {
        if (s_paired_relays.size() >= MAX_PAIRED_RELAYS) break;
        cJSON* rid = cJSON_GetObjectItem(item, "relay_id");
        if (!cJSON_IsString(rid)) continue;
        std::string id = to_lower_hex(rid->valuestring);
        if (!is_valid_relay_id(id)) continue;

        PairedRelay pr;
        pr.relay_id = id;
        cJSON* nm = cJSON_GetObjectItem(item, "name");
        pr.name = (cJSON_IsString(nm) && nm->valuestring[0] != '\0') ? nm->valuestring : ("can-do-relay-" + id.substr(8, 4));
        cJSON* hw = cJSON_GetObjectItem(item, "hw_type");
        pr.hw_type = cJSON_IsNumber(hw) ? static_cast<RelayHwType>(hw->valueint) : RelayHwType::UNKNOWN;
        cJSON* pt = cJSON_GetObjectItem(item, "ports");
        pr.ports = (cJSON_IsNumber(pt) && pt->valueint >= 1 && pt->valueint <= RELAY_MAX_PORTS)
            ? static_cast<uint8_t>(pt->valueint) : 1;
        cJSON* fd = cJSON_GetObjectItem(item, "fd_mask");
        pr.fd_mask = cJSON_IsNumber(fd) ? static_cast<uint8_t>(fd->valueint & 0x0F) : 0;
        cJSON* pa = cJSON_GetObjectItem(item, "peer_addr");
        if (cJSON_IsString(pa) && pa->valuestring[0] != '\0') {
            pr.peer_addr = pa->valuestring;
        }
        cJSON* pat = cJSON_GetObjectItem(item, "peer_addr_type");
        pr.peer_addr_type = cJSON_IsNumber(pat) ? static_cast<uint8_t>(pat->valueint) : 0;
        cJSON* fwv = cJSON_GetObjectItem(item, "fw_version");
        if (cJSON_IsString(fwv) && fwv->valuestring[0] != '\0') {
            pr.fw_version = fwv->valuestring;
        }
        cJSON* otac = cJSON_GetObjectItem(item, "ota_capable");
        pr.ota_capable = cJSON_IsBool(otac) && cJSON_IsTrue(otac);
        s_paired_relays.push_back(std::move(pr));
    }
    update_paired_flag_locked();
    cJSON_Delete(arr);
    ESP_LOGI(TAG, "Loaded %zu paired BLE relay(s) from NVS", s_paired_relays.size());
}

static void persist_paired_relays(void) {
    cJSON* arr = cJSON_CreateArray();
    if (!arr) return;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        for (const auto& r : s_paired_relays) {
            cJSON* obj = cJSON_CreateObject();
            if (!obj) continue;
            cJSON_AddStringToObject(obj, "relay_id", r.relay_id.c_str());
            cJSON_AddStringToObject(obj, "name", r.name.c_str());
            cJSON_AddNumberToObject(obj, "hw_type", static_cast<int>(r.hw_type));
            cJSON_AddNumberToObject(obj, "ports", r.ports);
            cJSON_AddNumberToObject(obj, "fd_mask", r.fd_mask);
            cJSON_AddStringToObject(obj, "peer_addr", r.peer_addr.c_str());
            cJSON_AddNumberToObject(obj, "peer_addr_type", r.peer_addr_type);
            if (!r.fw_version.empty()) {
                cJSON_AddStringToObject(obj, "fw_version", r.fw_version.c_str());
            }
            if (r.ota_capable) {
                cJSON_AddBoolToObject(obj, "ota_capable", true);
            }
            cJSON_AddItemToArray(arr, obj);
        }
    }
    char* printed = cJSON_PrintUnformatted(arr);
    cJSON_Delete(arr);
    if (!printed) return;

    nvs_handle_t h;
    if (nvs_open(BLE_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, NVS_KEY_GATT_RELAYS, printed);
        nvs_commit(h);
        nvs_close(h);
    }
    free(printed);
}

static void send_auth_err(uint16_t conn_handle, RelayAuthErr err) {
    uint8_t rsp[RELAY_AUTH_ERR_LEN] = {
        static_cast<uint8_t>(RelayAuthOp::ERR),
        static_cast<uint8_t>(err)
    };
    ble_gatt_srv_send_relay_auth(conn_handle, rsp, sizeof(rsp));
}

static esp_err_t enqueue_ctrl_cmd(const std::string& relay_id,
                                  RelayOpcode opcode,
                                  const uint8_t* payload,
                                  size_t payload_len) {
    if (!s_initialized.load(std::memory_order_acquire) || !s_relay_tx_queue) {
        return ESP_ERR_INVALID_STATE;
    }
    if (relay_id.size() != 12 || payload_len > RELAY_TX_MAX_PAYLOAD) {
        return ESP_ERR_INVALID_ARG;
    }
    if (payload_len > 0 && !payload) {
        return ESP_ERR_INVALID_ARG;
    }

    // Fast readiness check before queuing
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(relay_id);
        if (!pr || pr->state != RelayConnState::READY || pr->conn_handle == BLE_HS_CONN_HANDLE_NONE) {
            return ESP_ERR_INVALID_STATE;
        }
    }

    RelayTxQueueItem item = {};
    memcpy(item.relay_id, relay_id.c_str(), 12);
    item.relay_id[12] = '\0';
    item.opcode = opcode;
    item.payload_len = static_cast<uint16_t>(payload_len);
    if (payload_len > 0) {
        memcpy(item.payload, payload, payload_len);
    }

    if (xQueueSend(s_relay_tx_queue, &item, 0) != pdTRUE) {
        ESP_LOGW(TAG, "Relay TX queue full (op=0x%02X, relay=%s)", (unsigned)opcode, relay_id.c_str());
        return ESP_ERR_NO_MEM;
    }
    ble_mgr_wake_worker();
    return ESP_OK;
}

static void emit_ws_relay_status(void) {
    cJSON* status = relay_link_build_status_json();
    if (!status) return;
    cJSON_AddStringToObject(status, "type", "relay_status");
    char* printed = cJSON_PrintUnformatted(status);
    cJSON_Delete(status);
    if (printed) {
        broadcast_ws_raw(printed);
        free(printed);
    }
}

static void emit_ws_relay_discovered(const DiscoveredRelay& d) {
    cJSON* obj = cJSON_CreateObject();
    if (!obj) return;
    cJSON_AddStringToObject(obj, "type", "relay_discovered");
    cJSON_AddStringToObject(obj, "relay_id", d.relay_id.c_str());
    cJSON_AddStringToObject(obj, "name", d.name.c_str());
    cJSON_AddStringToObject(obj, "hw_type", relay_hw_type_to_str(d.hw_type));
    cJSON_AddNumberToObject(obj, "ports", d.ports);
    cJSON_AddNumberToObject(obj, "fd_mask", d.fd_mask);
    cJSON_AddNumberToObject(obj, "rssi", d.rssi);
    cJSON_AddBoolToObject(obj, "button_pressed", d.button_pressed);
    char* printed = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    if (printed) {
        broadcast_ws_raw(printed);
        free(printed);
    }
}

} // namespace

// ============================================================================
// Public API
// ============================================================================
void relay_link_init(void) {
    if (s_initialized.exchange(true)) return;
    s_shutting_down.store(false, std::memory_order_relaxed);

#if CONFIG_SPIRAM
    s_relay_tx_queue_storage = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_TX_QUEUE_LEN * sizeof(RelayTxQueueItem), 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    s_plan_payload_buf = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_MAX_CTRL_MSG_LEN, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    s_plan_env_buf = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_MAX_CTRL_MSG_LEN, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    s_plan_send_buf = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_MAX_CTRL_MSG_LEN, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    s_rx_filter_payload_buf = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_MAX_CTRL_MSG_LEN, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    s_rx_filter_env_buf = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_MAX_CTRL_MSG_LEN, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    s_uds_resp_buf = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(RELAY_UDS_MAX_RESP_LEN, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
    s_relay_tx_queue_storage = static_cast<uint8_t*>(
        malloc(RELAY_TX_QUEUE_LEN * sizeof(RelayTxQueueItem)));
    s_plan_payload_buf = static_cast<uint8_t*>(malloc(RELAY_MAX_CTRL_MSG_LEN));
    s_plan_env_buf = static_cast<uint8_t*>(malloc(RELAY_MAX_CTRL_MSG_LEN));
    s_plan_send_buf = static_cast<uint8_t*>(malloc(RELAY_MAX_CTRL_MSG_LEN));
    s_rx_filter_payload_buf = static_cast<uint8_t*>(malloc(RELAY_MAX_CTRL_MSG_LEN));
    s_rx_filter_env_buf = static_cast<uint8_t*>(malloc(RELAY_MAX_CTRL_MSG_LEN));
    s_uds_resp_buf = static_cast<uint8_t*>(malloc(RELAY_UDS_MAX_RESP_LEN));
#endif
    if (s_relay_tx_queue_storage) {
        s_relay_tx_queue = xQueueCreateStatic(RELAY_TX_QUEUE_LEN, sizeof(RelayTxQueueItem),
                                              s_relay_tx_queue_storage, &s_relay_tx_queue_struct);
    } else {
        ESP_LOGE(TAG, "Failed to allocate relay TX queue storage");
    }
    if (!s_plan_ack_sem) {
        s_plan_ack_sem = xSemaphoreCreateBinary();
    }
    if (!s_conn_fast_sem) {
        s_conn_fast_sem = xSemaphoreCreateBinary();
    }
    if (!s_uds_resp_sem) {
        s_uds_resp_sem = xSemaphoreCreateBinary();
    }
    relay_ota_mgr_init();

    load_paired_relays();
    ESP_LOGI(TAG, "Relay Link manager initialized (paired=%zu)", s_paired_relays.size());
}

void relay_link_shutdown(void) {
    s_shutting_down.store(true, std::memory_order_relaxed);
    s_pairing_open.store(false, std::memory_order_release);
    s_plan_tx_pending.store(false, std::memory_order_release);
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_pending_plan.tx_pending = false;
        s_pending_plan.disconnected = true;
        s_fast_wait.aborted = true;
        s_pending_uds.aborted = true;
    }
    if (s_plan_ack_sem) xSemaphoreGive(s_plan_ack_sem);
    if (s_conn_fast_sem) xSemaphoreGive(s_conn_fast_sem);
    if (s_uds_resp_sem) xSemaphoreGive(s_uds_resp_sem);
    relay_ota_mgr_shutdown();
}

static uint16_t current_low_vbat_cutoff_mv(void) {
    const float volts = power_mgr_get_low_vbat_cutoff();
    if (!std::isfinite(volts) || volts <= 0.0f) {
        return 0U;
    }
    long mv = std::lround(volts * 1000.0f);
    if (mv < 9000L) mv = 9000L;
    if (mv > 12800L) mv = 12800L;
    return static_cast<uint16_t>(mv);
}

void relay_link_set_standby(bool standby) {
    if (s_standby.exchange(standby, std::memory_order_acq_rel) != standby) {
        s_standby_hint_dirty.store(true, std::memory_order_release);
        ble_mgr_wake_worker();
    }
}

void relay_link_notify_power_config_changed(void) {
    if (!s_initialized.load(std::memory_order_relaxed)) {
        return;
    }
    s_standby_hint_dirty.store(true, std::memory_order_release);
    ble_mgr_wake_worker();
}

bool relay_link_has_pending_work(void) {
    if (!s_initialized.load(std::memory_order_relaxed)) return false;
    if (s_relay_tx_queue && uxQueueMessagesWaiting(s_relay_tx_queue) > 0) return true;
    if (s_plan_tx_pending.load(std::memory_order_relaxed)) return true;
    if (s_standby_hint_dirty.load(std::memory_order_relaxed)) return true;
    if (s_bus_config_replay_dirty.load(std::memory_order_relaxed)) return true;
    if (s_rx_filters_dirty.load(std::memory_order_relaxed)) return true;
    if (s_ws_discovery_dirty.load(std::memory_order_relaxed)) return true;
    if (s_ws_status_dirty.load(std::memory_order_relaxed)) return true;
    return false;
}

uint32_t relay_link_next_wakeup_ms(void) {
    if (!s_initialized.load(std::memory_order_relaxed)) return 5000U;
    if (relay_link_has_pending_work()) return 10U;
    if (s_bus_config_retry_pending.load(std::memory_order_relaxed)) return 250U;
    if (s_pairing_open.load(std::memory_order_relaxed)) return 500U;
    return s_standby.load(std::memory_order_relaxed) ? 5000U : 1000U;
}

void relay_link_on_beacon(const char* peer_addr,
                          uint8_t addr_type,
                          int8_t rssi,
                          const RelayBeaconData& beacon) {
    if (!s_initialized.load(std::memory_order_relaxed)) return;
    if (rssi < RELAY_DISCOVERY_MIN_RSSI) return;
    if ((beacon.flags & RELAY_ADV_FLAG_UNPAIRED) == 0) return;

    // Derive deterministic provisional 12-char relay_id from public OUI + beacon mac_suffix
    uint8_t provisional_mac[6] = {0};
    derive_provisional_base_mac(peer_addr, addr_type, beacon.mac_suffix, provisional_mac);
    std::string rid;
    mac6_to_relay_id(provisional_mac, rid);
    const std::string rname = make_default_relay_name(beacon.mac_suffix);
    const uint32_t ts = now_ms();
    const bool btn = (beacon.flags & RELAY_ADV_FLAG_BTN_PRESSED) != 0;

    bool trigger_ws = false;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        if (is_dismissed_locked(rid)) {
            return;
        }
        // Ignore beacons whose mac_suffix already belongs to a paired relay
        for (const auto& pr : s_paired_relays) {
            if (pr.relay_id == rid) return;
        }

        DiscoveredRelay* existing = nullptr;
        for (auto& d : s_discovered_relays) {
            if (d.mac_suffix[0] == beacon.mac_suffix[0] &&
                d.mac_suffix[1] == beacon.mac_suffix[1]) {
                existing = &d;
                break;
            }
        }

        if (existing) {
            const bool btn_changed = (btn && !existing->button_pressed);
            existing->rssi = rssi;
            existing->hw_type = beacon.hw_type;
            existing->ports = beacon.ports;
            existing->fd_mask = beacon.fd_mask;
            existing->button_pressed = btn;
            existing->last_seen_ms = ts;
            if (peer_addr && peer_addr[0] != '\0') {
                existing->peer_addr = peer_addr;
                existing->addr_type = addr_type;
            }
            if (!existing->ws_notified || btn_changed) {
                existing->ws_notified = false;
                trigger_ws = true;
            }
        } else {
            DiscoveredRelay nd;
            nd.relay_id = rid;
            nd.name = rname;
            nd.peer_addr = peer_addr ? peer_addr : "";
            nd.addr_type = addr_type;
            nd.hw_type = beacon.hw_type;
            nd.ports = beacon.ports;
            nd.fd_mask = beacon.fd_mask;
            nd.mac_suffix[0] = beacon.mac_suffix[0];
            nd.mac_suffix[1] = beacon.mac_suffix[1];
            nd.rssi = rssi;
            nd.button_pressed = btn;
            nd.last_seen_ms = ts;
            nd.ws_notified = false;

            if (s_discovered_relays.size() < MAX_DISCOVERED_RELAYS) {
                s_discovered_relays.push_back(std::move(nd));
            } else {
                auto weakest = std::min_element(
                    s_discovered_relays.begin(), s_discovered_relays.end(),
                    [](const DiscoveredRelay& a, const DiscoveredRelay& b) {
                        return a.rssi < b.rssi;
                    });
                if (weakest != s_discovered_relays.end() && rssi > weakest->rssi) {
                    *weakest = std::move(nd);
                } else {
                    return;
                }
            }
            trigger_ws = true;
        }
    }

    if (trigger_ws) {
        s_ws_discovery_dirty.store(true, std::memory_order_release);
        ble_mgr_wake_worker();
    }
}

bool relay_link_start_pairing(const std::string& target_id_or_suffix, uint32_t duration_s) {
    if (!s_initialized.load(std::memory_order_relaxed)) return false;
    std::string norm = to_lower_hex(target_id_or_suffix);
    if (norm.empty()) return false;

    if (duration_s == 0) duration_s = DEFAULT_PAIR_DURATION_S;
    if (duration_s > MAX_PAIR_DURATION_S) duration_s = MAX_PAIR_DURATION_S;

    uint8_t suffix[2] = {0, 0};
    bool suffix_ok = false;

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        if (s_paired_relays.size() >= MAX_PAIRED_RELAYS) {
            ESP_LOGW(TAG, "Cannot open relay pairing: max paired relays (%zu) reached", MAX_PAIRED_RELAYS);
            return false;
        }

        // First match against discovered beacons (accepts 12-char relay_id or 4-char suffix)
        for (const auto& d : s_discovered_relays) {
            if (d.relay_id == norm ||
                (norm.size() == 4 && d.relay_id.size() == 12 && d.relay_id.substr(8, 4) == norm)) {
                suffix[0] = d.mac_suffix[0];
                suffix[1] = d.mac_suffix[1];
                norm = d.relay_id;
                suffix_ok = true;
                break;
            }
        }

        // Fallback: parse explicit 12-hex relay_id or 4-hex mac_suffix directly
        if (!suffix_ok) {
            if (norm.size() == 12 && is_valid_relay_id(norm)) {
                suffix_ok = parse_hex_byte(norm.c_str() + 8, suffix[0]) &&
                            parse_hex_byte(norm.c_str() + 10, suffix[1]);
            } else if (norm.size() == 4) {
                suffix_ok = parse_hex_byte(norm.c_str() + 0, suffix[0]) &&
                            parse_hex_byte(norm.c_str() + 2, suffix[1]);
            }
        }
        if (!suffix_ok) return false;

        s_pairing_target_id = norm;
        s_pairing_deadline_ms = now_ms() + duration_s * 1000U;
        if (s_pairing_deadline_ms == 0) s_pairing_deadline_ms = 1U;
    }

    const uint16_t packed_suffix = (static_cast<uint16_t>(suffix[0]) << 8) | suffix[1];
    s_pairing_target_suffix_u16.store(packed_suffix, std::memory_order_release);
    s_pairing_open.store(true, std::memory_order_release);

    ESP_LOGI(TAG, "Relay targeted pairing OPENED for target=%s (suffix=%02X%02X, %us)",
             norm.c_str(), suffix[0], suffix[1], (unsigned)duration_s);
    ble_gatt_srv_request_adv_refresh();
    s_ws_status_dirty.store(true, std::memory_order_release);
    ble_mgr_wake_worker();
    return true;
}

void relay_link_cancel_pairing(void) {
    bool was_open = s_pairing_open.exchange(false, std::memory_order_acq_rel);
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_pairing_target_id.clear();
        s_pairing_deadline_ms = 0;
    }
    s_pairing_target_suffix_u16.store(0, std::memory_order_release);
    if (was_open) {
        ESP_LOGI(TAG, "Relay targeted pairing CLOSED");
        ble_gatt_srv_request_adv_refresh();
        s_ws_status_dirty.store(true, std::memory_order_release);
        ble_mgr_wake_worker();
    }
}

bool relay_link_is_pairing_open(uint8_t out_target_mac_suffix[2], std::string* out_target_id) {
    const bool open = s_pairing_open.load(std::memory_order_acquire);
    if (!open) {
        if (out_target_mac_suffix) {
            out_target_mac_suffix[0] = 0;
            out_target_mac_suffix[1] = 0;
        }
        if (out_target_id) out_target_id->clear();
        return false;
    }
    const uint16_t packed = s_pairing_target_suffix_u16.load(std::memory_order_acquire);
    if (out_target_mac_suffix) {
        out_target_mac_suffix[0] = static_cast<uint8_t>((packed >> 8) & 0xFFU);
        out_target_mac_suffix[1] = static_cast<uint8_t>(packed & 0xFFU);
    }
    if (out_target_id) {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        *out_target_id = s_pairing_target_id;
    }
    return true;
}

bool relay_link_has_paired_relays(void) {
    return s_has_paired_relays.load(std::memory_order_acquire);
}

bool relay_link_is_known_peer_addr(const char* id_addr_str) {
    if (!id_addr_str || id_addr_str[0] == '\0') return false;
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    for (const auto& r : s_paired_relays) {
        if (!r.peer_addr.empty() && strcasecmp(r.peer_addr.c_str(), id_addr_str) == 0) {
            return true;
        }
    }
    return false;
}

bool relay_link_unpair(const std::string& relay_id) {
    const std::string norm = to_lower_hex(relay_id);
    bool removed = false;
    uint16_t active_handle = BLE_HS_CONN_HANDLE_NONE;
    std::string peer_addr;
    uint8_t peer_addr_type = 0;
    std::string old_name;

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        for (auto it = s_paired_relays.begin(); it != s_paired_relays.end(); ++it) {
            if (it->relay_id == norm) {
                active_handle = it->conn_handle;
                peer_addr = it->peer_addr;
                peer_addr_type = it->peer_addr_type;
                old_name = it->name;
                s_paired_relays.erase(it);
                removed = true;
                break;
            }
        }
        update_paired_flag_locked();
    }
    if (removed && relay_ota_mgr_is_in_progress(norm.c_str())) {
        relay_ota_mgr_abort();
        relay_ota_mgr_on_disconnect(norm);
    }

    if (!removed) return false;

    cred_store_delete_ble_relay_key(norm);
    persist_paired_relays();

    if (active_handle != BLE_HS_CONN_HANDLE_NONE) {
        ble_gatt_srv_disconnect_handle(active_handle);
    }
    if (!peer_addr.empty()) {
        ble_gatt_srv_delete_peer_bond(peer_addr.c_str(), peer_addr_type);
    }

    ble_gatt_srv_request_adv_refresh();
    s_ws_status_dirty.store(true, std::memory_order_release);
    ble_mgr_wake_worker();
    ESP_LOGI(TAG, "Unpaired BLE relay '%s' (id=%s, bond deleted=%s)",
             old_name.c_str(), norm.c_str(), peer_addr.empty() ? "no-addr" : peer_addr.c_str());
    return true;
}

bool relay_link_rename(const std::string& relay_id, const std::string& name) {
    const std::string norm = to_lower_hex(relay_id);
    if (name.empty()) return false;
    bool found = false;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (pr) {
            pr->name = name.substr(0, 32);
            found = true;
        }
    }
    if (found) {
        persist_paired_relays();
        s_ws_status_dirty.store(true, std::memory_order_release);
        ble_mgr_wake_worker();
    }
    return found;
}

void relay_link_dismiss_discovered(const std::string& relay_id) {
    const std::string norm = to_lower_hex(relay_id);
    if (norm.empty()) return;
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    if (!is_dismissed_locked(norm)) {
        if (s_dismissed_ids.size() >= MAX_DISMISSED_RELAYS) {
            s_dismissed_ids.erase(s_dismissed_ids.begin());
        }
        s_dismissed_ids.push_back(norm);
    }
    for (auto it = s_discovered_relays.begin(); it != s_discovered_relays.end(); ) {
        if (it->relay_id == norm) {
            it = s_discovered_relays.erase(it);
        } else {
            ++it;
        }
    }
}

bool relay_link_is_ready(const std::string& relay_id) {
    const std::string norm = to_lower_hex(relay_id);
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    PairedRelay* pr = find_paired_by_id_locked(norm);
    return (pr && pr->state == RelayConnState::READY && pr->conn_handle != BLE_HS_CONN_HANDLE_NONE);
}

void relay_link_clear_dismissed(void) {
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    s_dismissed_ids.clear();
}

void relay_link_get_counts(size_t* out_paired, size_t* out_ready) {
    size_t paired = 0, ready = 0;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        paired = s_paired_relays.size();
        for (const auto& r : s_paired_relays) {
            if (r.state == RelayConnState::READY && r.conn_handle != BLE_HS_CONN_HANDLE_NONE) ++ready;
        }
    }
    if (out_paired) *out_paired = paired;
    if (out_ready) *out_ready = ready;
}

void relay_link_apply_topology(const CanTopology& topo) {
    if (!s_initialized.load(std::memory_order_acquire)) return;

    struct Op {
        std::string relay_id;
        uint8_t port;
        uint8_t bus;
        RelayPhyMode phy;
    };
    std::vector<Op> ops;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        for (const auto& pr : s_paired_relays) {
            for (uint8_t port = 0; port < pr.ports && port < RELAY_MAX_PORTS; ++port) {
                uint8_t want_bus = 0;
                for (uint8_t v = 1; v <= 8U; ++v) {
                    const RemoteBusBinding& b = topo.remote_buses[v - 1U];
                    if (!b.bound() || b.port != port || pr.relay_id != b.relay_id) continue;
                    // A locally wired bus always wins, so its remote binding stays idle.
                    if (resolve_logical_bus_port(static_cast<LogicalBus>(v), topo) < 2U) continue;
                    want_bus = v;
                    break;
                }
                RelayPhyMode phy = RelayPhyMode::OFF;
                if (want_bus != 0) {
                    const bool fd = logical_bus_is_fd(static_cast<LogicalBus>(want_bus));
                    if (fd && (pr.fd_mask & static_cast<uint8_t>(1U << port)) == 0) {
                        ESP_LOGW(TAG, "Relay %s port %u cannot carry FD bus %s; binding ignored",
                                 pr.relay_id.c_str(), (unsigned)port,
                                 logical_bus_to_str(static_cast<LogicalBus>(want_bus)));
                        want_bus = 0;
                    } else {
                        phy = fd ? RelayPhyMode::FD_500K_2M : RelayPhyMode::CLASSIC_500K;
                    }
                }
                const RelayPortRuntime& rt = pr.port_rt[port];
                if (want_bus == 0) {
                    if (rt.config_set && rt.phy_mode != RelayPhyMode::OFF) {
                        ops.push_back({pr.relay_id, port, 0, RelayPhyMode::OFF});
                    }
                } else if (!rt.config_set || rt.assigned_bus != want_bus || rt.phy_mode != phy) {
                    ops.push_back({pr.relay_id, port, want_bus, phy});
                }
            }
        }
    }
    for (const auto& op : ops) {
        esp_err_t err = relay_link_send_bus_config(op.relay_id, op.port, op.bus, op.phy, false);
        // INVALID_STATE just means the relay is offline; the config is stored and replayed on READY.
        if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
            ESP_LOGW(TAG, "BUS_CONFIG %s port %u bus=%u failed: %s", op.relay_id.c_str(),
                     (unsigned)op.port, (unsigned)op.bus, esp_err_to_name(err));
        }
    }
}

bool relay_link_is_connected(const std::string& relay_id) {
    const std::string norm = to_lower_hex(relay_id);
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    PairedRelay* pr = find_paired_by_id_locked(norm);
    return (pr && pr->state != RelayConnState::OFFLINE && pr->conn_handle != BLE_HS_CONN_HANDLE_NONE);
}

bool relay_link_get_port_caps(const std::string& relay_id, uint8_t* out_ports, uint8_t* out_fd_mask) {
    const std::string norm = to_lower_hex(relay_id);
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    PairedRelay* pr = find_paired_by_id_locked(norm);
    if (!pr) return false;
    if (out_ports) *out_ports = pr->ports;
    if (out_fd_mask) *out_fd_mask = pr->fd_mask;
    return true;
}

// ============================================================================
// GATT Server Callbacks (called with NO s_gatt_mutex held)
// ============================================================================
void relay_link_fill_info_char(uint8_t out_buf[RELAY_INFO_CHAR_LEN]) {
    RelayInfoCharData info = {};
    info.proto_ver = RELAY_PROTO_VER;
    info.pairing_open = s_pairing_open.load(std::memory_order_acquire);
    if (info.pairing_open) {
        const uint16_t packed = s_pairing_target_suffix_u16.load(std::memory_order_acquire);
        info.target_mac_suffix[0] = static_cast<uint8_t>((packed >> 8) & 0xFFU);
        info.target_mac_suffix[1] = static_cast<uint8_t>(packed & 0xFFU);
    }
    snprintf(info.primary_id, sizeof(info.primary_id), "%s", g_device_id.c_str());
    relay_encode_info_char(info, out_buf);
}

void relay_link_on_auth_write(uint16_t conn_handle,
                              const uint8_t* data,
                              size_t len,
                              bool sec_ok,
                              const uint8_t nonce[16],
                              const char* id_addr_str,
                              uint8_t id_addr_type) {
    if (!sec_ok) {
        send_auth_err(conn_handle, RelayAuthErr::ENC_REQUIRED);
        return;
    }
    if (!data || len < 1) {
        send_auth_err(conn_handle, RelayAuthErr::BAD_PAYLOAD);
        return;
    }

    const RelayAuthOp op = static_cast<RelayAuthOp>(data[0]);

    if (op == RelayAuthOp::PAIR_REQ) {
        if (len < RELAY_AUTH_PAIR_REQ_LEN) {
            send_auth_err(conn_handle, RelayAuthErr::BAD_PAYLOAD);
            return;
        }
        const uint8_t* relay_mac = data + 1;
        const RelayHwType hw_type = static_cast<RelayHwType>(data[7]);
        const uint8_t ports = relay_unpack_ports(data[8]);
        const uint8_t fd_mask = relay_unpack_fd_mask(data[8]);
        const uint8_t fw_maj = data[9];
        const uint8_t fw_min = data[10];
        const uint8_t fw_pat = data[11];

        if (ports == 0 || ports > RELAY_MAX_PORTS) {
            send_auth_err(conn_handle, RelayAuthErr::BAD_PAYLOAD);
            return;
        }

        std::string rid;
        mac6_to_relay_id(relay_mac, rid);
        const uint8_t mac_suffix[2] = {relay_mac[4], relay_mac[5]};

        RelayAuthErr deny = RelayAuthErr::NONE;
        bool already_paired = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            const bool open = s_pairing_open.load(std::memory_order_acquire);
            const uint16_t packed = s_pairing_target_suffix_u16.load(std::memory_order_acquire);
            const uint8_t want_s0 = static_cast<uint8_t>((packed >> 8) & 0xFFU);
            const uint8_t want_s1 = static_cast<uint8_t>(packed & 0xFFU);
            const bool full_id_pinned = (s_pairing_target_id.size() == 12 &&
                                         s_pairing_target_id.compare(0, 8, "00000000") != 0);
            already_paired = (find_paired_by_id_locked(rid) != nullptr);
            if (!open) {
                deny = RelayAuthErr::PAIRING_CLOSED;
            } else if (mac_suffix[0] != want_s0 || mac_suffix[1] != want_s1 ||
                       (full_id_pinned && rid != s_pairing_target_id)) {
                deny = RelayAuthErr::TARGET_MISMATCH;
            } else if (!already_paired && s_paired_relays.size() >= MAX_PAIRED_RELAYS) {
                deny = RelayAuthErr::MAX_RELAYS;
            }
        }

        if (deny != RelayAuthErr::NONE) {
            ESP_LOGW(TAG, "Relay PAIR_REQ rejected for %s (err=%u)", rid.c_str(), (unsigned)deny);
            send_auth_err(conn_handle, deny);
            return;
        }

        uint8_t relay_key[32];
        esp_fill_random(relay_key, sizeof(relay_key));
        if (!cred_store_set_ble_relay_key(rid, relay_key)) {
            mbedtls_platform_zeroize(relay_key, sizeof(relay_key));
            send_auth_err(conn_handle, RelayAuthErr::STORAGE_FAILED);
            return;
        }

        // Authenticate GATT session BEFORE binding PairedRelay::conn_handle so a disconnect
        // or recycled handle during NVS write cannot strand PairedRelay in AUTHENTICATED.
        bool ctrl_sub = false;
        uint32_t sub_seq = 0;
        if (!ble_gatt_srv_set_relay_authenticated(conn_handle, rid.c_str(), nonce, &ctrl_sub, &sub_seq)) {
            if (!already_paired) {
                cred_store_delete_ble_relay_key(rid);
            }
            mbedtls_platform_zeroize(relay_key, sizeof(relay_key));
            ESP_LOGW(TAG, "Relay PAIR_REQ aborted: session handle=%u disconnected/changed before completion",
                     conn_handle);
            return;
        }

        const std::string def_name = make_default_relay_name(mac_suffix);
        uint16_t stale_handle = BLE_HS_CONN_HANDLE_NONE;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_id_locked(rid);
            if (!pr) {
                PairedRelay nr;
                nr.relay_id = rid;
                nr.name = def_name;
                s_paired_relays.push_back(std::move(nr));
                pr = &s_paired_relays.back();
            } else if (pr->conn_handle != BLE_HS_CONN_HANDLE_NONE && pr->conn_handle != conn_handle) {
                stale_handle = pr->conn_handle;
            }
            pr->hw_type = hw_type;
            pr->ports = ports;
            pr->fd_mask = fd_mask;
            pr->fw_major = fw_maj;
            pr->fw_minor = fw_min;
            pr->fw_patch = fw_pat;
            if (id_addr_str && id_addr_str[0] != '\0') {
                pr->peer_addr = id_addr_str;
                pr->peer_addr_type = id_addr_type;
            }
            pr->conn_handle = conn_handle;
            pr->state = RelayConnState::AUTHENTICATED;
            pr->ctrl_subscribed = ctrl_sub;
            pr->ctrl_sub_seq = sub_seq;
            pr->hello_received = false;

            // Remove from discovered list and close targeted pairing immediately
            for (auto it = s_discovered_relays.begin(); it != s_discovered_relays.end(); ) {
                if (it->mac_suffix[0] == mac_suffix[0] && it->mac_suffix[1] == mac_suffix[1]) {
                    it = s_discovered_relays.erase(it);
                } else {
                    ++it;
                }
            }
            s_pairing_target_id.clear();
            s_pairing_deadline_ms = 0;
            update_paired_flag_locked();
        }
        s_pairing_open.store(false, std::memory_order_release);
        s_pairing_target_suffix_u16.store(0, std::memory_order_release);

        if (stale_handle != BLE_HS_CONN_HANDLE_NONE) {
            ble_gatt_srv_disconnect_handle(stale_handle);
        }
        persist_paired_relays();
        ble_gatt_srv_request_adv_refresh();

        // Reconcile any disconnect or ctrl subscribe change that raced between set_relay_authenticated()
        // and binding pr->conn_handle above.
        bool ctrl_sub_now = false;
        uint32_t sub_seq_now = 0;
        if (!ble_gatt_srv_get_relay_session_state(conn_handle, nonce, &ctrl_sub_now, &sub_seq_now)) {
            mbedtls_platform_zeroize(relay_key, sizeof(relay_key));
            relay_link_on_disconnect(conn_handle);
            ESP_LOGW(TAG, "Relay %s disconnected mid-PAIR_REQ before PAIR_OK (handle=%u)",
                     rid.c_str(), conn_handle);
            return;
        }
        if (sub_seq_now > sub_seq) {
            relay_link_on_ctrl_subscribed(conn_handle, ctrl_sub_now, sub_seq_now);
        }

        uint8_t rsp[RELAY_AUTH_PAIR_OK_LEN] = {0};
        rsp[0] = static_cast<uint8_t>(RelayAuthOp::PAIR_OK);
        memcpy(rsp + 1, relay_key, 32);
        mbedtls_platform_zeroize(relay_key, sizeof(relay_key));
        const size_t pid_len = std::min<size_t>(g_device_id.size(), 16);
        rsp[33] = static_cast<uint8_t>(pid_len);
        if (pid_len > 0) {
            memcpy(rsp + 34, g_device_id.data(), pid_len);
        }
        ble_gatt_srv_send_relay_auth(conn_handle, rsp, sizeof(rsp));
        mbedtls_platform_zeroize(rsp, sizeof(rsp));

        s_ws_status_dirty.store(true, std::memory_order_release);
        ESP_LOGI(TAG, "Paired BLE relay '%s' (id=%s, hw=%s, ports=%u, fd=0x%X, fw=%u.%u.%u); pairing window closed",
                 def_name.c_str(), rid.c_str(), relay_hw_type_to_str(hw_type),
                 (unsigned)ports, (unsigned)fd_mask,
                 (unsigned)fw_maj, (unsigned)fw_min, (unsigned)fw_pat);
        return;
    }

    if (op == RelayAuthOp::AUTH_REQ) {
        if (len < RELAY_AUTH_AUTH_REQ_LEN || !nonce) {
            send_auth_err(conn_handle, RelayAuthErr::BAD_PAYLOAD);
            return;
        }
        const uint8_t* relay_mac = data + 1;
        const uint8_t* provided_mac = data + 7;
        std::string rid;
        mac6_to_relay_id(relay_mac, rid);

        bool known = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            known = (find_paired_by_id_locked(rid) != nullptr);
        }
        if (!known) {
            send_auth_err(conn_handle, RelayAuthErr::UNKNOWN_RELAY);
            return;
        }

        uint8_t key[32] = {0};
        uint8_t expected_mac[32] = {0};
        bool valid = false;
        if (cred_store_get_ble_relay_key(rid, key) &&
            cred_store_hmac_sha256(key, sizeof(key), nonce, 16, expected_mac)) {
            valid = cred_store_ct_equal(expected_mac, provided_mac, 32);
        }
        mbedtls_platform_zeroize(key, sizeof(key));
        mbedtls_platform_zeroize(expected_mac, sizeof(expected_mac));

        if (!valid) {
            ESP_LOGW(TAG, "Relay AUTH_REQ invalid HMAC for %s (handle=%u)", rid.c_str(), conn_handle);
            send_auth_err(conn_handle, RelayAuthErr::INVALID_MAC);
            return;
        }

        // Authenticate GATT session BEFORE binding PairedRelay::conn_handle so a disconnect
        // or handle reuse during HMAC verification cannot strand PairedRelay in AUTHENTICATED.
        bool ctrl_sub = false;
        uint32_t sub_seq = 0;
        if (!ble_gatt_srv_set_relay_authenticated(conn_handle, rid.c_str(), nonce, &ctrl_sub, &sub_seq)) {
            ESP_LOGW(TAG, "Relay AUTH_REQ aborted: session handle=%u disconnected/changed before completion",
                     conn_handle);
            return;
        }

        bool peer_addr_updated = false;
        bool found_pr = false;
        uint16_t stale_handle = BLE_HS_CONN_HANDLE_NONE;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_id_locked(rid);
            if (pr) {
                found_pr = true;
                if (pr->conn_handle != BLE_HS_CONN_HANDLE_NONE && pr->conn_handle != conn_handle) {
                    stale_handle = pr->conn_handle;
                }
                pr->conn_handle = conn_handle;
                pr->state = RelayConnState::AUTHENTICATED;
                pr->ctrl_subscribed = ctrl_sub;
                pr->ctrl_sub_seq = sub_seq;
                pr->hello_received = false;
                if (id_addr_str && id_addr_str[0] != '\0' &&
                    (pr->peer_addr != id_addr_str || pr->peer_addr_type != id_addr_type)) {
                    pr->peer_addr = id_addr_str;
                    pr->peer_addr_type = id_addr_type;
                    peer_addr_updated = true;
                }
            }
        }
        if (!found_pr) {
            ble_gatt_srv_disconnect_handle(conn_handle);
            return;
        }
        if (stale_handle != BLE_HS_CONN_HANDLE_NONE) {
            ble_gatt_srv_disconnect_handle(stale_handle);
        }
        if (peer_addr_updated) {
            persist_paired_relays();
        }

        // Reconcile any disconnect or ctrl subscribe change that raced between set_relay_authenticated()
        // and binding pr->conn_handle above.
        bool ctrl_sub_now = false;
        uint32_t sub_seq_now = 0;
        if (!ble_gatt_srv_get_relay_session_state(conn_handle, nonce, &ctrl_sub_now, &sub_seq_now)) {
            relay_link_on_disconnect(conn_handle);
            ESP_LOGW(TAG, "Relay %s disconnected mid-AUTH_REQ before AUTH_OK (handle=%u)",
                     rid.c_str(), conn_handle);
            return;
        }
        if (sub_seq_now > sub_seq) {
            relay_link_on_ctrl_subscribed(conn_handle, ctrl_sub_now, sub_seq_now);
        }

        uint8_t rsp[RELAY_AUTH_AUTH_OK_LEN] = {0};
        rsp[0] = static_cast<uint8_t>(RelayAuthOp::AUTH_OK);
        const size_t pid_len = std::min<size_t>(g_device_id.size(), 16);
        rsp[1] = static_cast<uint8_t>(pid_len);
        if (pid_len > 0) {
            memcpy(rsp + 2, g_device_id.data(), pid_len);
        }
        ble_gatt_srv_send_relay_auth(conn_handle, rsp, sizeof(rsp));
        s_ws_status_dirty.store(true, std::memory_order_release);
        ESP_LOGI(TAG, "Authenticated BLE relay id=%s (handle=%u)", rid.c_str(), conn_handle);
        return;
    }

    send_auth_err(conn_handle, RelayAuthErr::BAD_PAYLOAD);
}

void relay_link_on_ctrl_subscribed(uint16_t conn_handle, bool subscribed, uint32_t sub_seq) {
    bool became_ready = false;
    bool left_ready = false;
    bool need_bus_replay = false;
    bool signal_plan = false;
    bool signal_fast = false;
    bool signal_uds = false;
    std::string rid;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
        if (!pr) return;
        if (sub_seq != 0 && sub_seq < pr->ctrl_sub_seq) {
            return; // Ignore stale out-of-order subscribe snapshot
        }
        if (sub_seq != 0) {
            pr->ctrl_sub_seq = sub_seq;
        }
        pr->ctrl_subscribed = subscribed;
        if (subscribed && pr->hello_received && pr->state != RelayConnState::READY) {
            pr->state = RelayConnState::READY;
            became_ready = true;
            rid = pr->relay_id;
            need_bus_replay = mark_bus_config_replay_locked(*pr);
        } else if (!subscribed && pr->state == RelayConnState::READY) {
            pr->state = RelayConnState::AUTHENTICATED;
            left_ready = true;
            rid = pr->relay_id;
            if (s_pending_plan.waiting_ack && rid == s_pending_plan.relay_id) {
                s_pending_plan.tx_pending = false;
                s_pending_plan.disconnected = true;
                signal_plan = true;
            }
            if (s_fast_wait.waiting && s_fast_wait.conn_handle == conn_handle) {
                s_fast_wait.aborted = true;
                signal_fast = true;
            }
            if (s_pending_uds.waiting && rid == s_pending_uds.relay_id) {
                s_pending_uds.aborted = true;
                signal_uds = true;
            }
        }
    }
    if (signal_plan && s_plan_ack_sem) {
        xSemaphoreGive(s_plan_ack_sem);
    }
    if (signal_fast && s_conn_fast_sem) {
        xSemaphoreGive(s_conn_fast_sem);
    }
    if (signal_uds && s_uds_resp_sem) {
        xSemaphoreGive(s_uds_resp_sem);
    }
    if (became_ready) {
        ESP_LOGI(TAG, "BLE relay %s is now READY (handle=%u)", rid.c_str(), conn_handle);
        relay_link_apply_topology(parser_get_can_topology());
        if (need_bus_replay) {
            s_bus_config_replay_dirty.store(true, std::memory_order_release);
        }
        s_rx_filters_dirty.store(true, std::memory_order_release);
        s_standby_hint_dirty.store(true, std::memory_order_release);
        s_ws_status_dirty.store(true, std::memory_order_release);
        remote_climate_on_relay_ready(rid.c_str());
    } else if (left_ready) {
        ESP_LOGW(TAG, "BLE relay %s unsubscribed ctrl; leaving READY (handle=%u)", rid.c_str(), conn_handle);
        s_ws_status_dirty.store(true, std::memory_order_release);
    }
}

void relay_link_on_status_write(uint16_t conn_handle,
                                const uint8_t* data,
                                size_t len,
                                bool sec_ok) {
    if (!sec_ok || !data || len < RELAY_ENVELOPE_OVERHEAD) return;

    RelayEnvelopeView env;
    if (!relay_decode_envelope(data, len, env)) {
        ESP_LOGW(TAG, "Dropped invalid/CRC-failed relay status envelope (handle=%u, len=%zu)",
                 conn_handle, len);
        return;
    }

    if (env.opcode == RelayOpcode::HELLO) {
        RelayHelloPayload hello;
        if (!relay_decode_hello(env.payload, env.payload_len, hello)) {
            ESP_LOGW(TAG, "Malformed HELLO payload from handle=%u", conn_handle);
            return;
        }

        const bool ota_sub_live = ble_gatt_srv_is_relay_ota_subscribed(conn_handle);
        bool meta_changed = false;
        bool became_ready = false;
        bool need_bus_replay = false;
        std::string rid;
        std::string fw_str;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
            if (!pr) return;

            if (hello.fw_version[0] != '\0') {
                fw_str = hello.fw_version;
            } else {
                char fw_buf[24];
                snprintf(fw_buf, sizeof(fw_buf), "%u.%u.%u",
                         (unsigned)hello.fw_major, (unsigned)hello.fw_minor, (unsigned)hello.fw_patch);
                fw_str = fw_buf;
            }

            if (pr->hw_type != hello.hw_type || pr->ports != hello.ports || pr->fd_mask != hello.fd_mask ||
                pr->fw_version != fw_str || (ota_sub_live && !pr->ota_capable)) {
                meta_changed = true;
            }
            pr->hw_type = hello.hw_type;
            pr->ports = hello.ports;
            pr->fd_mask = hello.fd_mask;
            pr->max_plan_entries = hello.max_plan_entries;
            pr->fw_major = hello.fw_major;
            pr->fw_minor = hello.fw_minor;
            pr->fw_patch = hello.fw_patch;
            pr->fw_version = fw_str;
            if (ota_sub_live) {
                pr->ota_subscribed = true;
                pr->ota_capable = true;
            }
            pr->hello_received = true;
            pr->last_status_ms = now_ms();
            if (pr->ctrl_subscribed && pr->state != RelayConnState::READY) {
                pr->state = RelayConnState::READY;
                became_ready = true;
                need_bus_replay = mark_bus_config_replay_locked(*pr);
            }
            rid = pr->relay_id;
        }
        relay_ota_mgr_on_hello(rid, fw_str);
        if (meta_changed) {
            persist_paired_relays();
        }
        if (became_ready) {
            // Make sure every remote_buses binding for this relay is (re)configured, including
            // bindings that were saved before the relay was paired.
            relay_link_apply_topology(parser_get_can_topology());
            if (need_bus_replay) {
                s_bus_config_replay_dirty.store(true, std::memory_order_release);
            }
            s_rx_filters_dirty.store(true, std::memory_order_release);
            s_standby_hint_dirty.store(true, std::memory_order_release);
            remote_climate_on_relay_ready(rid.c_str());
        }
        s_ws_status_dirty.store(true, std::memory_order_release);
        ESP_LOGI(TAG, "Relay %s HELLO: hw=%s ports=%u fd_mask=0x%X max_plan=%u fw=%s ota=%d%s",
                 rid.c_str(), relay_hw_type_to_str(hello.hw_type),
                 (unsigned)hello.ports, (unsigned)hello.fd_mask, (unsigned)hello.max_plan_entries,
                 fw_str.c_str(), ota_sub_live ? 1 : 0,
                 became_ready ? " -> READY" : "");
        return;
    }

    if (env.opcode == RelayOpcode::STATUS_HEARTBEAT) {
        RelayHeartbeatPayload hb;
        if (!relay_decode_heartbeat(env.payload, env.payload_len, hb)) {
            return;
        }
        bool state_changed = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
            if (!pr) return;
            pr->uptime_s = hb.uptime_s;
            pr->vbat_mv = hb.vbat_mv;
            pr->active_plan_id = hb.active_plan_id;
            pr->last_plan_id = hb.last_plan_id;
            pr->last_plan_err = hb.last_plan_err;
            pr->last_status_ms = now_ms();
            const uint8_t pc = std::min<uint8_t>(hb.port_count, RELAY_MAX_PORTS);
            for (uint8_t i = 0; i < pc; ++i) {
                if (pr->port_rt[i].state != hb.ports[i].state) {
                    state_changed = true;
                }
                pr->port_rt[i].state = hb.ports[i].state;
                pr->port_rt[i].tec = hb.ports[i].tec;
                pr->port_rt[i].rec = hb.ports[i].rec;
                pr->port_rt[i].tx_ok_total += hb.ports[i].tx_ok_delta;
                pr->port_rt[i].tx_fail_total += hb.ports[i].tx_fail_delta;
            }
        }
        if (state_changed) {
            s_ws_status_dirty.store(true, std::memory_order_release);
        }
        return;
    }

    if (env.opcode == RelayOpcode::PLAN_ACK) {
        RelayPlanAckPayload ack;
        if (relay_decode_plan_ack(env.payload, env.payload_len, ack)) {
            const int64_t ack_rx_us = esp_timer_get_time();
            int64_t rtt_us = 0;
            bool signal_waiter = false;
            {
                std::lock_guard<std::mutex> lock(s_relay_mutex);
                PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
                if (pr) {
                    pr->last_status_ms = now_ms();
                    if (ack.status == RelayPlanAckStatus::OK) {
                        pr->active_plan_id = ack.plan_id;
                    } else {
                        pr->last_plan_id = ack.plan_id;
                        pr->last_plan_err = static_cast<uint8_t>(ack.status);
                    }
                    if (s_pending_plan.waiting_ack &&
                        s_pending_plan.plan_id == ack.plan_id &&
                        pr->relay_id == s_pending_plan.relay_id) {
                        s_pending_plan.ack = ack;
                        s_pending_plan.ack_rx_us = ack_rx_us;
                        s_pending_plan.ack_received = true;
                        if (s_pending_plan.end_tx_us > 0 && ack_rx_us > s_pending_plan.end_tx_us) {
                            rtt_us = ack_rx_us - s_pending_plan.end_tx_us;
                            if (ack.status == RelayPlanAckStatus::OK) {
                                const uint32_t rtt_ms_u32 = static_cast<uint32_t>((rtt_us + 500LL) / 1000LL);
                                const uint16_t rtt_ms = (rtt_ms_u32 > RELAY_MAX_LEAD_MS)
                                                            ? RELAY_MAX_LEAD_MS
                                                            : static_cast<uint16_t>(rtt_ms_u32);
                                pr->plan_rtt_ewma_ms = remote_climate_update_rtt_ewma_ms(
                                    pr->plan_rtt_ewma_ms, rtt_ms);
                            }
                        }
                        signal_waiter = true;
                    }
                }
            }
            if (signal_waiter && s_plan_ack_sem) {
                xSemaphoreGive(s_plan_ack_sem);
            }
            ESP_LOGI(TAG, "Relay PLAN_ACK (handle=%u plan_id=%u status=%u lead=%ums rtt=%lldms)",
                     conn_handle, (unsigned)ack.plan_id, (unsigned)ack.status,
                     (unsigned)ack.anchored_lead_ms,
                     static_cast<long long>((rtt_us + 500LL) / 1000LL));
        }
        return;
    }

    if (env.opcode == RelayOpcode::PLAN_DONE) {
        RelayPlanDonePayload done;
        if (relay_decode_plan_done(env.payload, env.payload_len, done)) {
            {
                std::lock_guard<std::mutex> lock(s_relay_mutex);
                PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
                if (pr) {
                    pr->last_status_ms = now_ms();
                    pr->last_plan_id = done.plan_id;
                    pr->last_plan_err = static_cast<uint8_t>(done.end_reason);
                    if (pr->active_plan_id == done.plan_id) {
                        pr->active_plan_id = 0;
                    }
                }
            }
            ESP_LOGI(TAG, "Relay PLAN_DONE (handle=%u plan_id=%u sent=%u fail=%u reason=%u)",
                     conn_handle, (unsigned)done.plan_id, (unsigned)done.sent_count,
                     (unsigned)done.fail_count, (unsigned)done.end_reason);
        }
        return;
    }

    if (env.opcode == RelayOpcode::RX_BATCH) {
        uint8_t port = 0;
        uint8_t count = 0;
        RelayRxBatchFrame frames[RELAY_MAX_RX_BATCH_FRAMES];
        if (!relay_decode_rx_batch(env.payload, env.payload_len,
                                   port, frames, RELAY_MAX_RX_BATCH_FRAMES, count)) {
            return;
        }
        LogicalBus lbus = LogicalBus::NONE;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
            if (!pr) return;
            pr->last_status_ms = now_ms();
            if (port < pr->ports && port < RELAY_MAX_PORTS &&
                pr->port_rt[port].phy_mode != RelayPhyMode::OFF) {
                lbus = static_cast<LogicalBus>(pr->port_rt[port].assigned_bus);
            }
        }
        if (lbus != LogicalBus::NONE) {
            for (uint8_t i = 0; i < count; ++i) {
                const RelayRxBatchFrame& f = frames[i];
                can_engine_inject_remote_frame(
                    lbus, f.can_id, f.data, f.len,
                    (f.frame_flags & RELAY_FRAME_FLAG_EXTD) != 0);
            }
        }
        return;
    }

    if (env.opcode == RelayOpcode::UDS_RESP) {
        RelayUdsRespHeader hdr = {};
        const uint8_t* resp_data = nullptr;
        if (!relay_decode_uds_resp(env.payload, env.payload_len, hdr, resp_data)) {
            return;
        }
        bool signal_uds = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
            if (pr) {
                pr->last_status_ms = now_ms();
                if (s_pending_uds.waiting &&
                    s_pending_uds.query_id == hdr.query_id &&
                    pr->relay_id == s_pending_uds.relay_id) {
                    s_pending_uds.status = hdr.status;
                    uint16_t copy_len = (hdr.resp_len > RELAY_UDS_MAX_RESP_LEN)
                        ? RELAY_UDS_MAX_RESP_LEN
                        : hdr.resp_len;
                    if (copy_len > 0 && resp_data && s_uds_resp_buf) {
                        memcpy(s_uds_resp_buf, resp_data, copy_len);
                    } else {
                        copy_len = 0;
                    }
                    s_pending_uds.resp_len = copy_len;
                    s_pending_uds.completed = true;
                    signal_uds = true;
                }
            }
        }
        if (signal_uds && s_uds_resp_sem) {
            xSemaphoreGive(s_uds_resp_sem);
        }
        return;
    }

    ESP_LOGD(TAG, "Unhandled relay status opcode 0x%02X from handle=%u",
             (unsigned)env.opcode, conn_handle);
}

void relay_link_on_ota_subscribed(uint16_t conn_handle, bool subscribed) {
    bool persist = false;
    std::string rid;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
        if (!pr) return;
        rid = pr->relay_id;
        pr->ota_subscribed = subscribed;
        if (subscribed && !pr->ota_capable) {
            pr->ota_capable = true;
            persist = true;
        }
    }
    if (!subscribed && !rid.empty()) {
        relay_ota_mgr_on_disconnect(rid);
    }
    if (persist) {
        persist_paired_relays();
    }
    s_ws_status_dirty.store(true, std::memory_order_release);
}

void relay_link_on_ota_write(uint16_t conn_handle,
                             const uint8_t* data,
                             size_t len,
                             bool sec_ok) {
    if (!sec_ok || !data || len < RELAY_OTA_ACK_LEN) return;
    RelayOtaAckPayload ack = {};
    if (!relay_decode_ota_ack(data, len, ack)) {
        return;
    }
    std::string rid;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
        if (pr) {
            pr->last_status_ms = now_ms();
            rid = pr->relay_id;
        }
    }
    if (!rid.empty()) {
        relay_ota_mgr_on_ack(rid, ack);
    }
}

void relay_link_on_disconnect(uint16_t conn_handle) {
    std::string rid;
    bool signal_plan = false;
    bool signal_fast = false;
    bool signal_uds = false;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
        if (s_fast_wait.waiting && s_fast_wait.conn_handle == conn_handle) {
            s_fast_wait.aborted = true;
            signal_fast = true;
        }
        if (!pr) {
            if (!signal_fast) return;
        } else {
            rid = pr->relay_id;
            pr->conn_handle = BLE_HS_CONN_HANDLE_NONE;
            pr->state = RelayConnState::OFFLINE;
            pr->ctrl_subscribed = false;
            pr->ctrl_sub_seq = 0;
            pr->ota_subscribed = false;
            pr->hello_received = false;
            pr->rssi = -100;
            pr->conn_params_known = false;
            pr->conn_itvl = 0;
            pr->conn_latency = 0;
            pr->plan_rtt_ewma_ms = 0;
            for (uint8_t i = 0; i < RELAY_MAX_PORTS; ++i) {
                pr->port_rt[i].config_dirty = false;
                pr->port_rt[i].rx_filters_dirty = false;
                pr->port_rt[i].config_retry_cnt = 0;
                pr->port_rt[i].config_retry_ms = 0;
            }
            if (s_pending_plan.waiting_ack && rid == s_pending_plan.relay_id) {
                s_pending_plan.tx_pending = false;
                s_pending_plan.disconnected = true;
                signal_plan = true;
            }
            if (s_pending_uds.waiting && rid == s_pending_uds.relay_id) {
                s_pending_uds.aborted = true;
                signal_uds = true;
            }
        }
    }
    if (signal_plan && s_plan_ack_sem) {
        xSemaphoreGive(s_plan_ack_sem);
    }
    if (signal_fast && s_conn_fast_sem) {
        xSemaphoreGive(s_conn_fast_sem);
    }
    if (signal_uds && s_uds_resp_sem) {
        xSemaphoreGive(s_uds_resp_sem);
    }
    if (!rid.empty()) {
        relay_ota_mgr_on_disconnect(rid);
        s_ws_status_dirty.store(true, std::memory_order_release);
        ESP_LOGI(TAG, "BLE relay %s disconnected (handle=%u)", rid.c_str(), conn_handle);
    }
}

void relay_link_on_rssi(uint16_t conn_handle, int8_t rssi) {
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
    if (pr) {
        pr->rssi = rssi;
    }
}

void relay_link_on_conn_params_updated(uint16_t conn_handle, uint16_t conn_itvl, uint16_t conn_latency) {
    const bool is_fast = relay_conn_params_are_fast(conn_itvl, conn_latency);
    bool signal_fast = false;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_handle_locked(conn_handle);
        if (pr && conn_itvl > 0U) {
            pr->conn_itvl = conn_itvl;
            pr->conn_latency = conn_latency;
            pr->conn_params_known = true;
        }
        if (s_fast_wait.waiting && s_fast_wait.conn_handle == conn_handle && is_fast) {
            s_fast_wait.confirmed = true;
            signal_fast = true;
        }
    }
    if (signal_fast && s_conn_fast_sem) {
        xSemaphoreGive(s_conn_fast_sem);
    }
}

// ============================================================================
// Outbound Commands (S3 -> Relay)
// ============================================================================
esp_err_t relay_link_send_bus_config(const std::string& relay_id,
                                     uint8_t port,
                                     uint8_t logical_bus,
                                     RelayPhyMode phy_mode,
                                     bool listen_only) {
    if (!s_initialized.load(std::memory_order_acquire)) {
        return ESP_ERR_INVALID_STATE;
    }
    if (static_cast<uint8_t>(phy_mode) > static_cast<uint8_t>(RelayPhyMode::FD_500K_2M)) {
        return ESP_ERR_INVALID_ARG;
    }
    const std::string norm = to_lower_hex(relay_id);
    bool ready_now = false;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr) return ESP_ERR_NOT_FOUND;
        if (port >= pr->ports) return ESP_ERR_INVALID_ARG;
        if (phy_mode == RelayPhyMode::FD_500K_2M &&
            (pr->fd_mask & static_cast<uint8_t>(1U << port)) == 0) {
            return ESP_ERR_NOT_SUPPORTED;
        }
        pr->port_rt[port].assigned_bus = logical_bus;
        pr->port_rt[port].phy_mode = phy_mode;
        pr->port_rt[port].listen_only = listen_only;
        pr->port_rt[port].config_set = true;
        ++pr->port_rt[port].config_gen;
        pr->port_rt[port].config_retry_cnt = 0;
        pr->port_rt[port].config_retry_ms = 0;
        ready_now = (pr->state == RelayConnState::READY && pr->conn_handle != BLE_HS_CONN_HANDLE_NONE);
        pr->port_rt[port].config_dirty = ready_now;
        pr->port_rt[port].rx_filters_dirty = ready_now;
    }

    // Route live BUS_CONFIG through the same lossless, deduplicated step-2b channel as reconnect replay
    // so queue pressure can never drop PHY reconfiguration and BUS_CONFIG always precedes TX_SINGLE.
    s_ws_status_dirty.store(true, std::memory_order_release);
    if (ready_now) {
        s_bus_config_replay_dirty.store(true, std::memory_order_release);
        s_rx_filters_dirty.store(true, std::memory_order_release);
        ble_mgr_wake_worker();
        return ESP_OK;
    }
    ble_mgr_wake_worker();
    return ESP_ERR_INVALID_STATE;
}

esp_err_t relay_link_send_tx_single(const std::string& relay_id,
                                    uint8_t port,
                                    uint8_t frame_flags,
                                    uint32_t can_id,
                                    const uint8_t* data,
                                    uint8_t len) {
    const std::string norm = to_lower_hex(relay_id);
    const bool is_fd = (frame_flags & RELAY_FRAME_FLAG_FDF) != 0;
    const uint8_t max_len = is_fd ? RELAY_FD_MAX_DLC : RELAY_CLASSIC_MAX_DLC;
    if (len > max_len || (len > 0 && !data)) return ESP_ERR_INVALID_ARG;

    if (relay_ota_mgr_is_in_progress(norm.c_str())) return ESP_ERR_INVALID_STATE;

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr || pr->state != RelayConnState::READY) return ESP_ERR_INVALID_STATE;
        if (port >= pr->ports) return ESP_ERR_INVALID_ARG;
        if (is_fd && (pr->fd_mask & static_cast<uint8_t>(1U << port)) == 0) {
            return ESP_ERR_NOT_SUPPORTED;
        }
    }

    RelayTxSinglePayload tx = {};
    tx.port = port;
    tx.frame_flags = frame_flags;
    tx.can_id = can_id;
    tx.len = len;
    if (len > 0) {
        memcpy(tx.data, data, len);
    }

    uint8_t buf[7 + RELAY_FD_MAX_DLC];
    size_t n = relay_encode_tx_single(tx, buf, sizeof(buf));
    if (n == 0) return ESP_ERR_INVALID_ARG;
    return enqueue_ctrl_cmd(norm, RelayOpcode::TX_SINGLE, buf, n);
}

esp_err_t relay_link_send_identify(const std::string& relay_id, uint16_t duration_ms) {
    const std::string norm = to_lower_hex(relay_id);
    if (duration_ms < 500U) duration_ms = 500U;
    if (duration_ms > 30000U) duration_ms = 30000U;
    uint8_t buf[2];
    relay_encode_identify(duration_ms, buf, sizeof(buf));
    return enqueue_ctrl_cmd(norm, RelayOpcode::IDENTIFY, buf, sizeof(buf));
}

esp_err_t relay_link_send_standby_hint(const std::string& relay_id, bool standby) {
    const std::string norm = to_lower_hex(relay_id);
    uint8_t buf[RELAY_STANDBY_HINT_V2_LEN];
    size_t n = relay_encode_standby_hint_ext(standby, current_low_vbat_cutoff_mv(), buf, sizeof(buf));
    if (n == 0) return ESP_ERR_INVALID_ARG;
    return enqueue_ctrl_cmd(norm, RelayOpcode::STANDBY_HINT, buf, n);
}

bool relay_link_promote_fast(const std::string& relay_id, uint32_t timeout_ms) {
    if (!s_initialized.load(std::memory_order_acquire) || s_shutting_down.load(std::memory_order_relaxed)) {
        return false;
    }
    const std::string norm = to_lower_hex(relay_id);
    uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr || pr->state != RelayConnState::READY || pr->conn_handle == BLE_HS_CONN_HANDLE_NONE) {
            return false;
        }
        handle = pr->conn_handle;
    }

    // Request RELAY_FAST (15-30 ms, latency 0) and fast-path immediately if already FAST
    ble_gatt_srv_promote_relay_fast(handle);
    if (ble_gatt_srv_is_relay_conn_fast(handle)) {
        return true;
    }
    if (timeout_ms == 0U || !s_conn_fast_sem) {
        return false;
    }

    xSemaphoreTake(s_conn_fast_sem, 0);
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr || pr->state != RelayConnState::READY || pr->conn_handle != handle) {
            return false;
        }
        s_fast_wait = {};
        s_fast_wait.waiting = true;
        s_fast_wait.conn_handle = handle;
    }

    // Re-check after arming waiter to close race with concurrent onConnParamsUpdate
    if (ble_gatt_srv_is_relay_conn_fast(handle)) {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_fast_wait.waiting = false;
        return true;
    }

    const int64_t deadline_us = esp_timer_get_time() + static_cast<int64_t>(timeout_ms) * 1000LL;
    bool confirmed = false;
    while (!s_shutting_down.load(std::memory_order_relaxed)) {
        const int64_t rem_us = deadline_us - esp_timer_get_time();
        if (rem_us <= 0) break;
        TickType_t wait_ticks = pdMS_TO_TICKS(static_cast<uint32_t>((rem_us + 999LL) / 1000LL));
        if (wait_ticks == 0) wait_ticks = 1;
        xSemaphoreTake(s_conn_fast_sem, wait_ticks);

        bool done = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            if (s_fast_wait.confirmed) {
                confirmed = true;
                done = true;
            } else if (s_fast_wait.aborted) {
                done = true;
            }
        }
        if (done) break;
        if (ble_gatt_srv_is_relay_conn_fast(handle)) {
            confirmed = true;
            break;
        }
    }

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_fast_wait.waiting = false;
    }
    return confirmed || ble_gatt_srv_is_relay_conn_fast(handle);
}

void relay_link_release_fast(const std::string& relay_id) {
    if (!s_initialized.load(std::memory_order_acquire)) return;
    const std::string norm = to_lower_hex(relay_id);
    uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (pr && pr->conn_handle != BLE_HS_CONN_HANDLE_NONE) {
            handle = pr->conn_handle;
        }
    }
    if (handle != BLE_HS_CONN_HANDLE_NONE) {
        ble_gatt_srv_release_relay_fast(handle);
    }
}

bool relay_link_get_conn_timing(const std::string& relay_id,
                                uint16_t* out_conn_itvl,
                                uint16_t* out_conn_latency,
                                uint16_t* out_plan_rtt_ewma_ms) {
    if (out_conn_itvl) *out_conn_itvl = 0;
    if (out_conn_latency) *out_conn_latency = 0;
    if (out_plan_rtt_ewma_ms) *out_plan_rtt_ewma_ms = 0;
    if (!s_initialized.load(std::memory_order_acquire)) return false;

    const std::string norm = to_lower_hex(relay_id);
    uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
    bool known = false;
    uint16_t itvl = 0;
    uint16_t lat = 0;
    uint16_t rtt_ewma = 0;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr || pr->conn_handle == BLE_HS_CONN_HANDLE_NONE) {
            return false;
        }
        handle = pr->conn_handle;
        known = pr->conn_params_known && pr->conn_itvl > 0U;
        itvl = pr->conn_itvl;
        lat = pr->conn_latency;
        rtt_ewma = pr->plan_rtt_ewma_ms;
    }

    // Query ble_gatt_srv outside s_relay_mutex (strict lock ordering) if initial
    // onConnect params were never followed by an onConnParamsUpdate callback.
    if (!known && handle != BLE_HS_CONN_HANDLE_NONE) {
        if (ble_gatt_srv_get_relay_conn_params(handle, &itvl, &lat) && itvl > 0U) {
            known = true;
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            PairedRelay* pr = find_paired_by_id_locked(norm);
            if (pr && pr->conn_handle == handle) {
                pr->conn_itvl = itvl;
                pr->conn_latency = lat;
                pr->conn_params_known = true;
            }
        }
    }

    if (out_plan_rtt_ewma_ms) *out_plan_rtt_ewma_ms = rtt_ewma;
    if (known) {
        if (out_conn_itvl) *out_conn_itvl = itvl;
        if (out_conn_latency) *out_conn_latency = lat;
    }
    return known;
}

esp_err_t relay_link_install_plan(const std::string& relay_id,
                                  uint16_t plan_id,
                                  uint16_t lead_ms,
                                  const RelayPlanEntry* entries,
                                  uint8_t entry_count,
                                  uint32_t ack_timeout_ms,
                                  RelayPlanAckPayload* out_ack,
                                  int64_t* out_end_tx_us,
                                  int64_t* out_ack_rx_us) {
    if (out_ack) *out_ack = {};
    if (out_end_tx_us) *out_end_tx_us = 0;
    if (out_ack_rx_us) *out_ack_rx_us = 0;

    if (!s_initialized.load(std::memory_order_acquire) ||
        s_shutting_down.load(std::memory_order_relaxed) ||
        !s_plan_payload_buf || !s_plan_env_buf || !s_plan_send_buf || !s_plan_ack_sem) {
        return ESP_ERR_INVALID_STATE;
    }
    if (!entries || entry_count == 0 || entry_count > RELAY_MAX_PLAN_ENTRIES ||
        lead_ms < RELAY_MIN_LEAD_MS || lead_ms > RELAY_MAX_LEAD_MS) {
        return ESP_ERR_INVALID_ARG;
    }

    const std::string norm = to_lower_hex(relay_id);
    if (norm.size() != 12) return ESP_ERR_INVALID_ARG;

    if (relay_ota_mgr_is_in_progress(norm.c_str())) {
        return ESP_ERR_INVALID_STATE;
    }

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr || pr->state != RelayConnState::READY || pr->conn_handle == BLE_HS_CONN_HANDLE_NONE) {
            return ESP_ERR_INVALID_STATE;
        }
        if (entry_count > pr->max_plan_entries) {
            return ESP_ERR_INVALID_SIZE;
        }
        uint8_t ports_mask = 0;
        for (uint8_t i = 0; i < entry_count; ++i) {
            const RelayPlanEntry& e = entries[i];
            if (e.port >= pr->ports) return ESP_ERR_INVALID_ARG;
            const bool is_fd = (e.frame_flags & RELAY_FRAME_FLAG_FDF) != 0;
            if (is_fd && (pr->fd_mask & static_cast<uint8_t>(1U << e.port)) == 0) {
                return ESP_ERR_NOT_SUPPORTED;
            }
            ports_mask |= static_cast<uint8_t>(1U << e.port);
        }

        const size_t pl_len = relay_encode_plan_install(
            plan_id, lead_ms, entries, entry_count,
            s_plan_payload_buf, RELAY_MAX_CTRL_MSG_LEN - RELAY_ENVELOPE_OVERHEAD);
        if (pl_len == 0) {
            return ESP_ERR_INVALID_ARG;
        }
        const uint16_t mid = s_next_msg_id.fetch_add(1, std::memory_order_relaxed);
        const size_t env_len = relay_encode_envelope(
            RelayOpcode::PLAN_INSTALL, mid, s_plan_payload_buf, pl_len,
            s_plan_env_buf, RELAY_MAX_CTRL_MSG_LEN);
        if (env_len == 0) {
            return ESP_ERR_INVALID_SIZE;
        }

        xSemaphoreTake(s_plan_ack_sem, 0);
        s_pending_plan = {};
        s_pending_plan.tx_pending = true;
        s_pending_plan.waiting_ack = true;
        memcpy(s_pending_plan.relay_id, norm.c_str(), 12);
        s_pending_plan.relay_id[12] = '\0';
        s_pending_plan.plan_id = plan_id;
        s_pending_plan.ports_mask = ports_mask;
        s_pending_plan.env_len = env_len;
        s_plan_tx_pending.store(true, std::memory_order_release);
    }

    ble_mgr_wake_worker();

    // Wait for ble_worker_task to finish transmitting the chunked PLAN_INSTALL,
    // then wait up to ack_timeout_ms from the final chunk's transmit timestamp for PLAN_ACK.
    static constexpr int64_t TX_UPLOAD_TIMEOUT_US = 1500LL * 1000LL;
    const int64_t tx_deadline_us = esp_timer_get_time() + TX_UPLOAD_TIMEOUT_US;
    int64_t ack_deadline_us = 0;

    esp_err_t result = ESP_ERR_TIMEOUT;
    while (!s_shutting_down.load(std::memory_order_relaxed)) {
        bool done = false;
        bool tx_done = false;
        int64_t end_tx_us = 0;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            if (s_pending_plan.ack_received) {
                if (out_ack) *out_ack = s_pending_plan.ack;
                if (out_end_tx_us) *out_end_tx_us = s_pending_plan.end_tx_us;
                if (out_ack_rx_us) *out_ack_rx_us = s_pending_plan.ack_rx_us;
                result = ESP_OK;
                done = true;
            } else if (s_pending_plan.disconnected) {
                result = ESP_ERR_INVALID_STATE;
                done = true;
            } else if (s_pending_plan.tx_done && !s_pending_plan.tx_ok) {
                result = ESP_FAIL;
                done = true;
            } else {
                tx_done = s_pending_plan.tx_done;
                end_tx_us = s_pending_plan.end_tx_us;
            }
        }
        if (done) break;

        const int64_t now_us = esp_timer_get_time();
        if (tx_done && ack_deadline_us == 0) {
            const int64_t anchor_us = (end_tx_us > 0) ? end_tx_us : now_us;
            ack_deadline_us = anchor_us + static_cast<int64_t>(ack_timeout_ms) * 1000LL;
        }

        const int64_t active_deadline = tx_done ? ack_deadline_us : tx_deadline_us;
        const int64_t rem_us = active_deadline - now_us;
        if (rem_us <= 0) {
            result = ESP_ERR_TIMEOUT;
            break;
        }
        TickType_t wait_ticks = pdMS_TO_TICKS(static_cast<uint32_t>((rem_us + 999LL) / 1000LL));
        if (wait_ticks == 0) wait_ticks = 1;
        xSemaphoreTake(s_plan_ack_sem, wait_ticks);
    }

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        if (out_end_tx_us && *out_end_tx_us == 0 && s_pending_plan.end_tx_us > 0) {
            *out_end_tx_us = s_pending_plan.end_tx_us;
        }
        s_pending_plan.waiting_ack = false;
        s_pending_plan.tx_pending = false;
    }
    return result;
}

esp_err_t relay_link_send_plan_abort(const std::string& relay_id, uint16_t plan_id) {
    const std::string norm = to_lower_hex(relay_id);
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        if (s_pending_plan.tx_pending && norm == s_pending_plan.relay_id &&
            (plan_id == RELAY_PLAN_ABORT_ANY || plan_id == s_pending_plan.plan_id)) {
            s_pending_plan.tx_pending = false;
        }
    }
    uint8_t buf[2];
    relay_encode_plan_abort(plan_id, buf, sizeof(buf));
    return enqueue_ctrl_cmd(norm, RelayOpcode::PLAN_ABORT, buf, sizeof(buf));
}

void relay_link_refresh_rx_filters(void) {
    if (!s_initialized.load(std::memory_order_acquire)) return;
    bool any = false;
    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        for (auto& r : s_paired_relays) {
            if (r.state != RelayConnState::READY || r.conn_handle == BLE_HS_CONN_HANDLE_NONE) {
                continue;
            }
            for (uint8_t i = 0; i < r.ports && i < RELAY_MAX_PORTS; ++i) {
                if (r.port_rt[i].config_set) {
                    r.port_rt[i].rx_filters_dirty = true;
                    any = true;
                }
            }
        }
    }
    if (any) {
        s_rx_filters_dirty.store(true, std::memory_order_release);
        ble_mgr_wake_worker();
    }
}

esp_err_t relay_link_uds_query(const std::string& relay_id,
                               uint8_t port,
                               uint32_t req_can_id,
                               uint32_t resp_can_id,
                               const uint8_t* req_data,
                               uint8_t req_len,
                               uint16_t timeout_ms,
                               RelayUdsStatus* out_status,
                               uint8_t* out_resp,
                               size_t out_resp_cap,
                               size_t* out_resp_len,
                               bool extd) {
    if (out_status) *out_status = RelayUdsStatus::TIMEOUT;
    if (out_resp_len) *out_resp_len = 0;

    if (!s_initialized.load(std::memory_order_acquire) ||
        s_shutting_down.load(std::memory_order_relaxed) ||
        !s_uds_resp_sem || !s_uds_resp_buf) {
        return ESP_ERR_INVALID_STATE;
    }
    if (!req_data || req_len == 0U || req_len > RELAY_UDS_MAX_REQ_LEN) {
        return ESP_ERR_INVALID_ARG;
    }
    const std::string norm = to_lower_hex(relay_id);
    if (norm.size() != 12) return ESP_ERR_INVALID_ARG;
    if (relay_ota_mgr_is_in_progress(norm.c_str())) {
        if (out_status) *out_status = RelayUdsStatus::BUSY;
        return ESP_ERR_INVALID_STATE;
    }

    if (timeout_ms < RELAY_UDS_MIN_TIMEOUT_MS) timeout_ms = RELAY_UDS_MIN_TIMEOUT_MS;
    if (timeout_ms > RELAY_UDS_MAX_TIMEOUT_MS) timeout_ms = RELAY_UDS_MAX_TIMEOUT_MS;

    uint16_t qid = s_next_uds_qid.fetch_add(1, std::memory_order_relaxed);
    if (qid == 0U) qid = s_next_uds_qid.fetch_add(1, std::memory_order_relaxed);

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        PairedRelay* pr = find_paired_by_id_locked(norm);
        if (!pr || pr->state != RelayConnState::READY || pr->conn_handle == BLE_HS_CONN_HANDLE_NONE) {
            if (out_status) *out_status = RelayUdsStatus::PORT_OFFLINE;
            return ESP_ERR_INVALID_STATE;
        }
        if (port >= pr->ports) {
            if (out_status) *out_status = RelayUdsStatus::PORT_OFFLINE;
            return ESP_ERR_INVALID_ARG;
        }
        if (s_pending_uds.waiting) {
            if (out_status) *out_status = RelayUdsStatus::BUSY;
            return ESP_ERR_INVALID_STATE;
        }
        xSemaphoreTake(s_uds_resp_sem, 0);
        s_pending_uds = PendingUdsQuery{};
        s_pending_uds.waiting = true;
        memcpy(s_pending_uds.relay_id, norm.c_str(), 12);
        s_pending_uds.relay_id[12] = '\0';
        s_pending_uds.query_id = qid;
    }

    RelayUdsQueryPayload q = {};
    q.query_id   = qid;
    q.port       = port;
    q.flags      = extd ? RELAY_FRAME_FLAG_EXTD : 0U;
    q.req_id     = req_can_id;
    q.resp_id    = resp_can_id;
    q.timeout_ms = timeout_ms;
    q.req_len    = req_len;
    memcpy(q.req_data, req_data, req_len);

    uint8_t pl[RELAY_UDS_QUERY_HDR_LEN + RELAY_UDS_MAX_REQ_LEN];
    const size_t pl_len = relay_encode_uds_query(q, pl, sizeof(pl));
    if (pl_len == 0) {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_pending_uds.waiting = false;
        return ESP_ERR_INVALID_ARG;
    }

    esp_err_t qerr = enqueue_ctrl_cmd(norm, RelayOpcode::UDS_QUERY, pl, pl_len);
    if (qerr != ESP_OK) {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_pending_uds.waiting = false;
        return qerr;
    }

    const int64_t deadline_us = esp_timer_get_time() + static_cast<int64_t>(timeout_ms + 1500U) * 1000LL;
    esp_err_t result = ESP_ERR_TIMEOUT;
    while (!s_shutting_down.load(std::memory_order_relaxed)) {
        bool done = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            if (s_pending_uds.completed) {
                if (out_status) *out_status = s_pending_uds.status;
                if (s_pending_uds.resp_len > 0 && out_resp && out_resp_cap > 0) {
                    const size_t copy_n = std::min<size_t>(s_pending_uds.resp_len, out_resp_cap);
                    memcpy(out_resp, s_uds_resp_buf, copy_n);
                    if (out_resp_len) *out_resp_len = copy_n;
                }
                result = (s_pending_uds.status == RelayUdsStatus::OK) ? ESP_OK : ESP_FAIL;
                done = true;
            } else if (s_pending_uds.aborted) {
                if (out_status) *out_status = RelayUdsStatus::PORT_OFFLINE;
                result = ESP_ERR_INVALID_STATE;
                done = true;
            }
        }
        if (done) break;

        const int64_t rem_us = deadline_us - esp_timer_get_time();
        if (rem_us <= 0) {
            result = ESP_ERR_TIMEOUT;
            break;
        }
        TickType_t wait_ticks = pdMS_TO_TICKS(static_cast<uint32_t>((rem_us + 999LL) / 1000LL));
        if (wait_ticks == 0) wait_ticks = 1;
        xSemaphoreTake(s_uds_resp_sem, wait_ticks);
    }

    {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        s_pending_uds.waiting = false;
    }
    return result;
}

// ============================================================================
// Periodic Tick (Called ONLY on ble_worker_task with NO locks held)
// ============================================================================
void relay_link_tick(void) {
    if (!s_initialized.load(std::memory_order_relaxed) ||
        s_shutting_down.load(std::memory_order_relaxed)) {
        return;
    }

    const uint32_t ts = now_ms();

    // 1. Check targeted pairing window timeout
    bool pairing_expired = false;
    if (s_pairing_open.load(std::memory_order_relaxed)) {
        std::lock_guard<std::mutex> lock(s_relay_mutex);
        if (s_pairing_deadline_ms != 0 && static_cast<int32_t>(ts - s_pairing_deadline_ms) >= 0) {
            s_pairing_target_id.clear();
            s_pairing_deadline_ms = 0;
            pairing_expired = true;
        }
    }
    if (pairing_expired) {
        s_pairing_open.store(false, std::memory_order_release);
        s_pairing_target_suffix_u16.store(0, std::memory_order_release);
        ESP_LOGI(TAG, "Relay targeted pairing window timed out; closed");
        ble_gatt_srv_request_adv_refresh();
        s_ws_status_dirty.store(true, std::memory_order_release);
    }

    // 2. Push STANDBY_HINT to all READY relays when standby state transitions
    if (s_standby_hint_dirty.exchange(false, std::memory_order_acq_rel)) {
        const bool standby = s_standby.load(std::memory_order_acquire);
        PsramVector<uint16_t> handles;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            for (const auto& r : s_paired_relays) {
                if (r.state == RelayConnState::READY && r.conn_handle != BLE_HS_CONN_HANDLE_NONE) {
                    handles.push_back(r.conn_handle);
                }
            }
        }
        uint8_t pl[RELAY_STANDBY_HINT_V2_LEN];
        size_t pl_len = relay_encode_standby_hint_ext(standby, current_low_vbat_cutoff_mv(), pl, sizeof(pl));
        uint8_t env[RELAY_ENVELOPE_OVERHEAD + RELAY_STANDBY_HINT_V2_LEN];
        for (uint16_t h : handles) {
            uint16_t mid = s_next_msg_id.fetch_add(1, std::memory_order_relaxed);
            size_t n = relay_encode_envelope(RelayOpcode::STANDBY_HINT, mid, pl, pl_len, env, sizeof(env));
            if (n > 0) {
                ble_gatt_srv_send_relay_ctrl(h, env, n);
            }
        }
    }

    // 2b. Send / replay stored BUS_CONFIG for READY relays (with bounded retry on transient BLE failure).
    //     Runs BEFORE draining s_relay_tx_queue so PHY mode is restored before any TX_SINGLE.
    const bool replay_dirty = s_bus_config_replay_dirty.exchange(false, std::memory_order_acq_rel);
    const bool retry_pending = s_bus_config_retry_pending.load(std::memory_order_acquire);
    if (replay_dirty || retry_pending) {
        struct PendingBusConfigReplay {
            uint16_t handle;
            char relay_id[13];
            uint32_t config_gen;
            RelayBusConfigPayload cfg;
        };
        PsramVector<PendingBusConfigReplay> to_replay;
        bool any_future_retry = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            for (auto& r : s_paired_relays) {
                if (r.state != RelayConnState::READY || r.conn_handle == BLE_HS_CONN_HANDLE_NONE) {
                    continue;
                }
                for (uint8_t i = 0; i < r.ports && i < RELAY_MAX_PORTS; ++i) {
                    auto& prt = r.port_rt[i];
                    if (!prt.config_set || !prt.config_dirty) continue;
                    if (prt.config_retry_ms != 0 && static_cast<int32_t>(ts - prt.config_retry_ms) < 0) {
                        any_future_retry = true;
                        continue;
                    }
                    prt.config_dirty = false;
                    prt.config_retry_ms = 0;
                    PendingBusConfigReplay rec = {};
                    rec.handle = r.conn_handle;
                    memcpy(rec.relay_id, r.relay_id.c_str(), 12);
                    rec.relay_id[12] = '\0';
                    rec.config_gen = prt.config_gen;
                    rec.cfg.port = i;
                    rec.cfg.logical_bus = prt.assigned_bus;
                    rec.cfg.phy_mode = prt.phy_mode;
                    rec.cfg.listen_only = prt.listen_only ? 1 : 0;
                    to_replay.push_back(rec);
                }
            }
        }
        uint8_t pl[RELAY_BUS_CONFIG_PAYLOAD_LEN];
        uint8_t env[RELAY_ENVELOPE_OVERHEAD + RELAY_BUS_CONFIG_PAYLOAD_LEN];
        for (const auto& rec : to_replay) {
            size_t pl_len = relay_encode_bus_config(rec.cfg, pl, sizeof(pl));
            if (pl_len == 0) continue;
            uint16_t mid = s_next_msg_id.fetch_add(1, std::memory_order_relaxed);
            size_t env_len = relay_encode_envelope(RelayOpcode::BUS_CONFIG, mid, pl, pl_len, env, sizeof(env));
            if (env_len > 0) {
                if (!ble_gatt_srv_send_relay_ctrl(rec.handle, env, env_len)) {
                    bool scheduled_retry = false;
                    uint8_t retry_num = 0;
                    {
                        std::lock_guard<std::mutex> lock(s_relay_mutex);
                        PairedRelay* pr = find_paired_by_id_locked(std::string(rec.relay_id));
                        if (pr && pr->state == RelayConnState::READY &&
                            pr->conn_handle == rec.handle &&
                            rec.cfg.port < pr->ports &&
                            pr->port_rt[rec.cfg.port].config_gen == rec.config_gen) {
                            auto& prt = pr->port_rt[rec.cfg.port];
                            if (prt.config_retry_cnt < BUS_CONFIG_MAX_RETRIES) {
                                retry_num = ++prt.config_retry_cnt;
                                prt.config_dirty = true;
                                uint32_t next_ms = now_ms() + BUS_CONFIG_RETRY_BACKOFF_MS;
                                prt.config_retry_ms = next_ms ? next_ms : 1U;
                                scheduled_retry = true;
                                any_future_retry = true;
                            }
                        }
                    }
                    if (scheduled_retry) {
                        ESP_LOGW(TAG, "Failed sending BUS_CONFIG port=%u to relay %s (handle=%u); retry %u/%u in %ums",
                                 (unsigned)rec.cfg.port, rec.relay_id, rec.handle,
                                 (unsigned)retry_num, (unsigned)BUS_CONFIG_MAX_RETRIES,
                                 (unsigned)BUS_CONFIG_RETRY_BACKOFF_MS);
                    } else {
                        ESP_LOGW(TAG, "Failed sending BUS_CONFIG port=%u to relay %s (handle=%u); retries exhausted",
                                 (unsigned)rec.cfg.port, rec.relay_id, rec.handle);
                    }
                } else {
                    {
                        std::lock_guard<std::mutex> lock(s_relay_mutex);
                        PairedRelay* pr = find_paired_by_id_locked(std::string(rec.relay_id));
                        if (pr && rec.cfg.port < pr->ports &&
                            pr->port_rt[rec.cfg.port].config_gen == rec.config_gen) {
                            pr->port_rt[rec.cfg.port].config_retry_cnt = 0;
                            if (pr->port_rt[rec.cfg.port].rx_filters_dirty) {
                                s_rx_filters_dirty.store(true, std::memory_order_release);
                            }
                        }
                    }
                    ESP_LOGI(TAG, "Sent/replayed BUS_CONFIG port=%u bus=%u phy=%u listen=%u to relay %s",
                             (unsigned)rec.cfg.port, (unsigned)rec.cfg.logical_bus,
                             (unsigned)rec.cfg.phy_mode, (unsigned)rec.cfg.listen_only,
                             rec.relay_id);
                }
            }
        }
        s_bus_config_retry_pending.store(any_future_retry, std::memory_order_release);
    }

    // 2c. Transmit pending PLAN_INSTALL (after BUS_CONFIG replay so relay ports are configured first)
    if (s_plan_tx_pending.exchange(false, std::memory_order_acq_rel)) {
        uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
        uint16_t plan_id = 0;
        size_t env_len = 0;
        bool has_job = false;
        bool blocked_by_dirty_bus_cfg = false;
        char rid_buf[13] = {0};
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            if (s_pending_plan.tx_pending && s_plan_env_buf && s_plan_send_buf) {
                s_pending_plan.tx_pending = false;
                has_job = true;
                plan_id = s_pending_plan.plan_id;
                memcpy(rid_buf, s_pending_plan.relay_id, sizeof(rid_buf));
                PairedRelay* pr = find_paired_by_id_locked(std::string(rid_buf));
                if (pr && pr->state == RelayConnState::READY && pr->conn_handle != BLE_HS_CONN_HANDLE_NONE) {
                    for (uint8_t p = 0; p < pr->ports && p < RELAY_MAX_PORTS; ++p) {
                        if ((s_pending_plan.ports_mask & static_cast<uint8_t>(1U << p)) != 0 &&
                            pr->port_rt[p].config_dirty) {
                            blocked_by_dirty_bus_cfg = true;
                            break;
                        }
                    }
                    if (!blocked_by_dirty_bus_cfg && s_pending_plan.env_len > 0 &&
                        s_pending_plan.env_len <= RELAY_MAX_CTRL_MSG_LEN) {
                        handle = pr->conn_handle;
                        env_len = s_pending_plan.env_len;
                        memcpy(s_plan_send_buf, s_plan_env_buf, env_len);
                    }
                }
            }
        }
        if (has_job) {
            bool ok = false;
            int64_t end_tx_us = 0;
            if (blocked_by_dirty_bus_cfg) {
                ESP_LOGW(TAG, "Dropped PLAN_INSTALL plan_id=%u on relay %s: pending BUS_CONFIG not applied",
                         (unsigned)plan_id, rid_buf);
            } else if (handle != BLE_HS_CONN_HANDLE_NONE && env_len > 0) {
                ok = ble_gatt_srv_send_relay_ctrl(handle, s_plan_send_buf, env_len, &end_tx_us);
                if (!ok) {
                    ESP_LOGW(TAG, "Failed sending PLAN_INSTALL plan_id=%u (%zu B) to relay %s (handle=%u)",
                             (unsigned)plan_id, env_len, rid_buf, handle);
                }
            }
            bool signal = false;
            {
                std::lock_guard<std::mutex> lock(s_relay_mutex);
                if (s_pending_plan.waiting_ack && s_pending_plan.plan_id == plan_id) {
                    s_pending_plan.tx_done = true;
                    s_pending_plan.tx_ok = ok;
                    s_pending_plan.end_tx_us = end_tx_us;
                    signal = true;
                }
            }
            if (signal && s_plan_ack_sem) {
                xSemaphoreGive(s_plan_ack_sem);
            }
        }
    }

    // 2d. Push RX_FILTER_SET for READY relay ports whose filter table is dirty
    //     (runs after BUS_CONFIG replay so ports are configured before filters arm)
    if (s_rx_filters_dirty.exchange(false, std::memory_order_acq_rel) &&
        s_rx_filter_payload_buf && s_rx_filter_env_buf) {
        struct PendingRxFilterSync {
            uint16_t     handle;
            char         relay_id[13];
            uint8_t      port;
            uint8_t      assigned_bus;
            RelayPhyMode phy_mode;
        };
        PsramVector<PendingRxFilterSync> to_sync;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            for (auto& r : s_paired_relays) {
                if (r.state != RelayConnState::READY || r.conn_handle == BLE_HS_CONN_HANDLE_NONE) {
                    continue;
                }
                for (uint8_t i = 0; i < r.ports && i < RELAY_MAX_PORTS; ++i) {
                    auto& prt = r.port_rt[i];
                    if (!prt.config_set || !prt.rx_filters_dirty) continue;
                    if (prt.config_dirty) continue; // Wait until BUS_CONFIG finishes first
                    prt.rx_filters_dirty = false;
                    PendingRxFilterSync rec = {};
                    rec.handle = r.conn_handle;
                    memcpy(rec.relay_id, r.relay_id.c_str(), 12);
                    rec.relay_id[12] = '\0';
                    rec.port = i;
                    rec.assigned_bus = prt.assigned_bus;
                    rec.phy_mode = prt.phy_mode;
                    to_sync.push_back(rec);
                }
            }
        }

        RelayRxFilterEntry entries[RELAY_MAX_RX_FILTERS];
        for (const auto& rec : to_sync) {
            if (relay_ota_mgr_is_in_progress(rec.relay_id)) continue;
            uint8_t count = 0;
            if (rec.phy_mode != RelayPhyMode::OFF && rec.assigned_bus != 0) {
                count = static_cast<uint8_t>(can_engine_collect_remote_rx_filters(
                    static_cast<LogicalBus>(rec.assigned_bus), entries, RELAY_MAX_RX_FILTERS));
            }
            const size_t pl_len = relay_encode_rx_filter_set(
                rec.port, entries, count,
                s_rx_filter_payload_buf, RELAY_MAX_CTRL_MSG_LEN - RELAY_ENVELOPE_OVERHEAD);
            if (pl_len == 0) continue;
            const uint16_t mid = s_next_msg_id.fetch_add(1, std::memory_order_relaxed);
            const size_t env_len = relay_encode_envelope(
                RelayOpcode::RX_FILTER_SET, mid, s_rx_filter_payload_buf, pl_len,
                s_rx_filter_env_buf, RELAY_MAX_CTRL_MSG_LEN);
            if (env_len > 0) {
                if (ble_gatt_srv_send_relay_ctrl(rec.handle, s_rx_filter_env_buf, env_len)) {
                    ESP_LOGI(TAG, "Synced RX_FILTER_SET port=%u bus=%s count=%u to relay %s",
                             (unsigned)rec.port,
                             logical_bus_to_str(static_cast<LogicalBus>(rec.assigned_bus)),
                             (unsigned)count, rec.relay_id);
                } else {
                    ESP_LOGW(TAG, "Failed sending RX_FILTER_SET port=%u to relay %s (handle=%u)",
                             (unsigned)rec.port, rec.relay_id, rec.handle);
                }
            }
        }
    }

    // 3. Drain queued outbound ctrl commands
    if (s_relay_tx_queue) {
        RelayTxQueueItem item;
        int budget = 8;
        while (budget-- > 0 && xQueueReceive(s_relay_tx_queue, &item, 0) == pdTRUE) {
            uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
            bool blocked_by_dirty_bus_cfg = false;
            {
                std::lock_guard<std::mutex> lock(s_relay_mutex);
                PairedRelay* pr = find_paired_by_id_locked(std::string(item.relay_id));
                if (pr && pr->state == RelayConnState::READY) {
                    if (item.opcode == RelayOpcode::TX_SINGLE && item.payload_len >= 1) {
                        const uint8_t tx_port = item.payload[0];
                        if (tx_port < pr->ports && pr->port_rt[tx_port].config_dirty) {
                            blocked_by_dirty_bus_cfg = true;
                        }
                    }
                    if (!blocked_by_dirty_bus_cfg) {
                        handle = pr->conn_handle;
                    }
                }
            }
            if (blocked_by_dirty_bus_cfg) {
                ESP_LOGW(TAG, "Dropped TX_SINGLE on relay %s port %u: pending BUS_CONFIG retry not yet applied",
                         item.relay_id, (unsigned)item.payload[0]);
                continue;
            }
            if (handle == BLE_HS_CONN_HANDLE_NONE) {
                continue;
            }
            uint8_t env[RELAY_ENVELOPE_OVERHEAD + RELAY_TX_MAX_PAYLOAD];
            uint16_t mid = s_next_msg_id.fetch_add(1, std::memory_order_relaxed);
            size_t n = relay_encode_envelope(item.opcode, mid, item.payload, item.payload_len, env, sizeof(env));
            if (n > 0) {
                if (!ble_gatt_srv_send_relay_ctrl(handle, env, n)) {
                    ESP_LOGW(TAG, "Failed sending ctrl op=0x%02X to relay %s (handle=%u)",
                             (unsigned)item.opcode, item.relay_id, handle);
                }
            }
        }
    }

    // 4. Prune stale discovered relays (every 5 s)
    if ((ts - s_last_prune_ms) >= 5000U) {
        s_last_prune_ms = ts;
        bool pruned = false;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            for (auto it = s_discovered_relays.begin(); it != s_discovered_relays.end(); ) {
                if ((ts - it->last_seen_ms) >= DISCOVERED_STALE_MS) {
                    it = s_discovered_relays.erase(it);
                    pruned = true;
                } else {
                    ++it;
                }
            }
        }
        if (pruned) {
            s_ws_status_dirty.store(true, std::memory_order_release);
        }
    }

    // 5. Emit pending WebSocket events with NO mutex held
    if (s_ws_discovery_dirty.exchange(false, std::memory_order_acq_rel)) {
        PsramVector<DiscoveredRelay> to_emit;
        {
            std::lock_guard<std::mutex> lock(s_relay_mutex);
            for (auto& d : s_discovered_relays) {
                if (!d.ws_notified) {
                    d.ws_notified = true;
                    to_emit.push_back(d);
                }
            }
        }
        for (const auto& d : to_emit) {
            emit_ws_relay_discovered(d);
        }
    }

    if (s_ws_status_dirty.exchange(false, std::memory_order_acq_rel)) {
        emit_ws_relay_status();
    }
}

bool relay_link_get_ota_target(const std::string& relay_id,
                               uint16_t* out_conn_handle,
                               RelayHwType* out_hw_type,
                               bool* out_ota_subscribed) {
    if (out_conn_handle) *out_conn_handle = BLE_HS_CONN_HANDLE_NONE;
    if (out_hw_type) *out_hw_type = RelayHwType::UNKNOWN;
    if (out_ota_subscribed) *out_ota_subscribed = false;

    const std::string norm = to_lower_hex(relay_id);
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    PairedRelay* pr = find_paired_by_id_locked(norm);
    if (!pr || pr->state != RelayConnState::READY || pr->conn_handle == BLE_HS_CONN_HANDLE_NONE) {
        return false;
    }
    if (out_conn_handle) *out_conn_handle = pr->conn_handle;
    if (out_hw_type) *out_hw_type = pr->hw_type;
    if (out_ota_subscribed) *out_ota_subscribed = pr->ota_subscribed;
    return true;
}

bool relay_link_get_ota_candidates(const std::string& remote_version,
                                   std::vector<RelayAutoOtaCandidate>* out_candidates) {
    if (out_candidates) out_candidates->clear();
    if (remote_version.empty()) return false;

    bool any = false;
    std::lock_guard<std::mutex> lock(s_relay_mutex);
    for (const auto& r : s_paired_relays) {
        const char* target = relay_hw_type_to_target_str(r.hw_type);
        if (!target || target[0] == '\0') continue;

        const bool ota_sup = (r.state == RelayConnState::READY) ? r.ota_subscribed : r.ota_capable;
        if (!ota_sup) continue;

        std::string fw_str = r.fw_version;
        if (fw_str.empty()) {
            char fw_buf[24];
            snprintf(fw_buf, sizeof(fw_buf), "%u.%u.%u",
                     (unsigned)r.fw_major, (unsigned)r.fw_minor, (unsigned)r.fw_patch);
            fw_str = fw_buf;
        }
        if (!auto_updater_is_version_newer(remote_version, fw_str)) continue;

        any = true;
        if (out_candidates) {
            RelayAutoOtaCandidate c;
            c.relay_id = r.relay_id;
            c.fw_version = fw_str;
            c.ready = (r.state == RelayConnState::READY &&
                       r.conn_handle != BLE_HS_CONN_HANDLE_NONE &&
                       r.ota_subscribed);
            // Match relay_ota.cpp OTA_MIN_CAR_VBAT_MV (11.8 V car rail; < 5 V allows USB bench).
            c.vbat_ok = !(r.vbat_mv >= 5000U && r.vbat_mv < 11800U);
            out_candidates->push_back(std::move(c));
        }
    }
    return any;
}

void relay_link_emit_status_ws(void) {
    emit_ws_relay_status();
}

bool relay_link_is_ota_in_progress(const char* relay_id) {
    return relay_ota_mgr_is_in_progress(relay_id);
}

esp_err_t relay_link_start_ota_buffer(const std::string& relay_id,
                                      uint8_t* image_buf,
                                      size_t image_len,
                                      std::string* err_out) {
    return relay_ota_mgr_start_buffer(relay_id, image_buf, image_len, err_out);
}

esp_err_t relay_link_start_ota_cloud(const std::string& relay_id,
                                     const std::string& optional_url,
                                     std::string* err_out,
                                     const std::string& require_newer_than_fw,
                                     const std::string& auto_remote_version) {
    return relay_ota_mgr_start_cloud(relay_id, optional_url, err_out,
                                     require_newer_than_fw, auto_remote_version);
}

bool relay_link_abort_ota(void) {
    return relay_ota_mgr_abort();
}

cJSON* relay_link_build_status_json(void) {
    cJSON* root = cJSON_CreateObject();
    if (!root) return nullptr;

    // Fetch external statuses BEFORE locking s_relay_mutex (strict zero-nested-lock discipline)
    const esp_app_desc_t* app_desc = esp_app_get_description();
    const std::string primary_ver = (app_desc && app_desc->version[0]) ? std::string(app_desc->version) : "";
    const std::string remote_ver = auto_updater_get_remote_version();
    std::string latest_relay_ver = primary_ver;
    if (!remote_ver.empty() &&
        (latest_relay_ver.empty() || auto_updater_is_version_newer(remote_ver, latest_relay_ver))) {
        latest_relay_ver = remote_ver;
    }
    cJSON* ota_obj = relay_ota_mgr_build_status_json();

    const uint32_t ts = now_ms();
    std::lock_guard<std::mutex> lock(s_relay_mutex);

    const bool pairing_active = s_pairing_open.load(std::memory_order_acquire);
    cJSON_AddBoolToObject(root, "pairing_active", pairing_active);
    cJSON_AddStringToObject(root, "pairing_target_id", pairing_active ? s_pairing_target_id.c_str() : "");
    uint32_t rem_s = 0;
    if (pairing_active && s_pairing_deadline_ms != 0 &&
        static_cast<int32_t>(s_pairing_deadline_ms - ts) > 0) {
        rem_s = (s_pairing_deadline_ms - ts + 999U) / 1000U;
    }
    cJSON_AddNumberToObject(root, "pairing_remaining_s", rem_s);
    cJSON_AddStringToObject(root, "primary_version", primary_ver.c_str());
    cJSON_AddStringToObject(root, "latest_relay_version", latest_relay_ver.c_str());
    if (ota_obj) {
        cJSON_AddItemToObject(root, "ota", ota_obj);
    }

    cJSON* paired_arr = cJSON_CreateArray();
    if (paired_arr) {
        for (const auto& r : s_paired_relays) {
            cJSON* obj = cJSON_CreateObject();
            if (!obj) continue;
            cJSON_AddStringToObject(obj, "relay_id", r.relay_id.c_str());
            cJSON_AddStringToObject(obj, "name", r.name.c_str());
            cJSON_AddStringToObject(obj, "hw_type", relay_hw_type_to_str(r.hw_type));
            cJSON_AddStringToObject(obj, "fw_target", relay_hw_type_to_target_str(r.hw_type));
            cJSON_AddStringToObject(obj, "state", relay_state_str(r.state));
            cJSON_AddNumberToObject(obj, "ports", r.ports);
            cJSON_AddNumberToObject(obj, "fd_mask", r.fd_mask);
            cJSON_AddNumberToObject(obj, "rssi", r.rssi);
            cJSON_AddNumberToObject(obj, "vbat_volts", std::round(static_cast<double>(r.vbat_mv) / 10.0) / 100.0);
            std::string fw_str = r.fw_version;
            if (fw_str.empty()) {
                char fw_buf[24];
                snprintf(fw_buf, sizeof(fw_buf), "%u.%u.%u",
                         (unsigned)r.fw_major, (unsigned)r.fw_minor, (unsigned)r.fw_patch);
                fw_str = fw_buf;
            }
            cJSON_AddStringToObject(obj, "fw_version", fw_str.c_str());
            const bool ota_sup = (r.state == RelayConnState::READY) ? r.ota_subscribed : r.ota_capable;
            cJSON_AddBoolToObject(obj, "ota_supported", ota_sup);
            const bool upd_avail = !latest_relay_ver.empty() &&
                                   auto_updater_is_version_newer(latest_relay_ver, fw_str);
            cJSON_AddBoolToObject(obj, "update_available", upd_avail);
            uint32_t age_ms = (r.last_status_ms != 0) ? (ts - r.last_status_ms) : 0U;
            cJSON_AddNumberToObject(obj, "last_status_age_ms", age_ms);

            cJSON* p_arr = cJSON_CreateArray();
            if (p_arr) {
                for (uint8_t i = 0; i < r.ports && i < RELAY_MAX_PORTS; ++i) {
                    cJSON* po = cJSON_CreateObject();
                    if (!po) continue;
                    cJSON_AddNumberToObject(po, "port", i);
                    cJSON_AddStringToObject(po, "assigned_bus",
                                            logical_bus_to_str(static_cast<LogicalBus>(r.port_rt[i].assigned_bus)));
                    cJSON_AddStringToObject(po, "state", relay_port_state_to_str(r.port_rt[i].state));
                    cJSON_AddNumberToObject(po, "tec", r.port_rt[i].tec);
                    cJSON_AddNumberToObject(po, "rec", r.port_rt[i].rec);
                    cJSON_AddBoolToObject(po, "bus_off", r.port_rt[i].state == RelayPortState::BUS_OFF);
                    cJSON_AddNumberToObject(po, "tx_ok", r.port_rt[i].tx_ok_total);
                    cJSON_AddNumberToObject(po, "tx_fail", r.port_rt[i].tx_fail_total);
                    cJSON_AddItemToArray(p_arr, po);
                }
                cJSON_AddItemToObject(obj, "port_status", p_arr);
            }
            cJSON_AddItemToArray(paired_arr, obj);
        }
        cJSON_AddItemToObject(root, "paired_relays", paired_arr);
    }

    cJSON* disc_arr = cJSON_CreateArray();
    if (disc_arr) {
        for (const auto& d : s_discovered_relays) {
            cJSON* obj = cJSON_CreateObject();
            if (!obj) continue;
            cJSON_AddStringToObject(obj, "relay_id", d.relay_id.c_str());
            cJSON_AddStringToObject(obj, "name", d.name.c_str());
            cJSON_AddStringToObject(obj, "hw_type", relay_hw_type_to_str(d.hw_type));
            cJSON_AddNumberToObject(obj, "ports", d.ports);
            cJSON_AddNumberToObject(obj, "fd_mask", d.fd_mask);
            cJSON_AddNumberToObject(obj, "rssi", d.rssi);
            cJSON_AddBoolToObject(obj, "button_pressed", d.button_pressed);
            cJSON_AddNumberToObject(obj, "last_seen_age_ms", ts - d.last_seen_ms);
            cJSON_AddItemToArray(disc_arr, obj);
        }
        cJSON_AddItemToObject(root, "discovered_relays", disc_arr);
    }

    return root;
}

#else // !(CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL)

void relay_link_init(void) {}
void relay_link_tick(void) {}
void relay_link_set_standby(bool standby) { (void)standby; }
void relay_link_shutdown(void) {}
bool relay_link_has_pending_work(void) { return false; }
uint32_t relay_link_next_wakeup_ms(void) { return 1000U; }
void relay_link_on_beacon(const char*, uint8_t, int8_t, const RelayBeaconData&) {}
bool relay_link_start_pairing(const std::string&, uint32_t) { return false; }
void relay_link_cancel_pairing(void) {}
bool relay_link_is_pairing_open(uint8_t out_target_mac_suffix[2], std::string* out_target_id) {
    if (out_target_mac_suffix) { out_target_mac_suffix[0] = 0; out_target_mac_suffix[1] = 0; }
    if (out_target_id) out_target_id->clear();
    return false;
}
bool relay_link_has_paired_relays(void) { return false; }
bool relay_link_is_known_peer_addr(const char*) { return false; }
bool relay_link_unpair(const std::string&) { return false; }
bool relay_link_rename(const std::string&, const std::string&) { return false; }
void relay_link_dismiss_discovered(const std::string&) {}
void relay_link_clear_dismissed(void) {}
void relay_link_get_counts(size_t* out_paired, size_t* out_ready) {
    if (out_paired) *out_paired = 0;
    if (out_ready) *out_ready = 0;
}
void relay_link_apply_topology(const CanTopology&) {}
bool relay_link_is_ready(const std::string&) { return false; }
bool relay_link_is_connected(const std::string&) { return false; }
bool relay_link_get_port_caps(const std::string&, uint8_t*, uint8_t*) { return false; }
void relay_link_fill_info_char(uint8_t out_buf[RELAY_INFO_CHAR_LEN]) { memset(out_buf, 0, RELAY_INFO_CHAR_LEN); }
void relay_link_on_auth_write(uint16_t, const uint8_t*, size_t, bool, const uint8_t[16], const char*, uint8_t) {}
void relay_link_on_status_write(uint16_t, const uint8_t*, size_t, bool) {}
void relay_link_on_ctrl_subscribed(uint16_t, bool, uint32_t) {}
void relay_link_on_ota_subscribed(uint16_t, bool) {}
void relay_link_on_ota_write(uint16_t, const uint8_t*, size_t, bool) {}
void relay_link_on_disconnect(uint16_t) {}
void relay_link_on_rssi(uint16_t, int8_t) {}
void relay_link_on_conn_params_updated(uint16_t, uint16_t, uint16_t) {}
bool relay_link_get_ota_target(const std::string&, uint16_t* h, RelayHwType* hw, bool* sub) {
    if (h) *h = 0xFFFFU;
    if (hw) *hw = RelayHwType::UNKNOWN;
    if (sub) *sub = false;
    return false;
}
bool relay_link_get_ota_candidates(const std::string&, std::vector<RelayAutoOtaCandidate>* out_candidates) {
    if (out_candidates) out_candidates->clear();
    return false;
}
void relay_link_emit_status_ws(void) {}
bool relay_link_is_ota_in_progress(const char*) { return false; }
esp_err_t relay_link_start_ota_buffer(const std::string&, uint8_t* buf, size_t, std::string* err_out) {
    if (buf) free(buf);
    if (err_out) *err_out = "BLE disabled";
    return ESP_ERR_NOT_SUPPORTED;
}
esp_err_t relay_link_start_ota_cloud(const std::string&,
                                     const std::string&,
                                     std::string* err_out,
                                     const std::string&,
                                     const std::string&) {
    if (err_out) *err_out = "BLE disabled";
    return ESP_ERR_NOT_SUPPORTED;
}
bool relay_link_abort_ota(void) { return false; }
esp_err_t relay_link_send_bus_config(const std::string&, uint8_t, uint8_t, RelayPhyMode, bool) { return ESP_ERR_NOT_SUPPORTED; }
esp_err_t relay_link_send_tx_single(const std::string&, uint8_t, uint8_t, uint32_t, const uint8_t*, uint8_t) { return ESP_ERR_NOT_SUPPORTED; }
esp_err_t relay_link_send_identify(const std::string&, uint16_t) { return ESP_ERR_NOT_SUPPORTED; }
void relay_link_notify_power_config_changed(void) {}
esp_err_t relay_link_send_standby_hint(const std::string&, bool) { return ESP_ERR_NOT_SUPPORTED; }
bool relay_link_promote_fast(const std::string&, uint32_t) { return false; }
void relay_link_release_fast(const std::string&) {}
bool relay_link_get_conn_timing(const std::string&, uint16_t* out_itvl, uint16_t* out_lat, uint16_t* out_rtt) {
    if (out_itvl) *out_itvl = 0;
    if (out_lat) *out_lat = 0;
    if (out_rtt) *out_rtt = 0;
    return false;
}
esp_err_t relay_link_install_plan(const std::string&, uint16_t, uint16_t, const RelayPlanEntry*, uint8_t, uint32_t, RelayPlanAckPayload*, int64_t*, int64_t*) { return ESP_ERR_NOT_SUPPORTED; }
esp_err_t relay_link_send_plan_abort(const std::string&, uint16_t) { return ESP_ERR_NOT_SUPPORTED; }
void relay_link_refresh_rx_filters(void) {}
esp_err_t relay_link_uds_query(const std::string&, uint8_t, uint32_t, uint32_t, const uint8_t*, uint8_t, uint16_t, RelayUdsStatus* out_status, uint8_t*, size_t, size_t* out_resp_len, bool) {
    if (out_status) *out_status = RelayUdsStatus::PORT_OFFLINE;
    if (out_resp_len) *out_resp_len = 0;
    return ESP_ERR_NOT_SUPPORTED;
}
cJSON* relay_link_build_status_json(void) {
    cJSON* root = cJSON_CreateObject();
    if (root) {
        cJSON_AddBoolToObject(root, "pairing_active", false);
        cJSON_AddStringToObject(root, "pairing_target_id", "");
        cJSON_AddNumberToObject(root, "pairing_remaining_s", 0);
        cJSON_AddItemToObject(root, "paired_relays", cJSON_CreateArray());
        cJSON_AddItemToObject(root, "discovered_relays", cJSON_CreateArray());
    }
    return root;
}

#endif
