#include "relay_ble.h"
#include "relay_board.h"
#include "relay_can_hal.h"
#include "relay_ota.h"
#include "relay_plan.h"
#include "relay_power.h"
#include "relay_proto_dispatch.h"
#include "relay_rx_uds.h"

#include <NimBLEDevice.h>
#include "host/ble_store.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "mbedtls/platform_util.h"
#include "nvs.h"
#include "sdkconfig.h"

#if defined(MBEDTLS_MAJOR_VERSION) && (MBEDTLS_MAJOR_VERSION >= 4)
#include "psa/crypto.h"
#define RELAY_USE_PSA_CRYPTO 1
#else
#include "mbedtls/md.h"
#define RELAY_USE_PSA_CRYPTO 0
#endif

#include <atomic>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <strings.h>

static const char* TAG = "RELAY_BLE";

namespace {

static constexpr const char* RELAY_NVS_NS       = "relay_cfg";
static constexpr const char* NVS_KEY_PAIRED     = "paired";
static constexpr const char* NVS_KEY_PRIMARY_ID = "primary_id";
static constexpr const char* NVS_KEY_PRIM_ADDR  = "prim_addr";
static constexpr const char* NVS_KEY_PRIM_ATYPE = "prim_atype";
static constexpr const char* NVS_KEY_RELAY_KEY  = "relay_key";

// Unpaired beacon/scan cadence (§2.4)
static constexpr uint32_t UNPAIRED_ADV_WINDOW_MS   = 2000U;
static constexpr uint32_t UNPAIRED_SCAN_WINDOW_MS  = 400U;

// Paired reconnect backoff (§8.3): active 10s -> 1s scan every 25s
static constexpr uint32_t RECONNECT_ACTIVE_PHASE_MS = 10000U;
static constexpr uint32_t RECONNECT_SCAN_DUR_MS     = 1000U;
static constexpr uint32_t RECONNECT_BACKOFF_IDLE_MS = 25000U;

// Heartbeat cadence (§5.2)
static constexpr uint32_t HB_ACTIVE_MS  = 2000U;
static constexpr uint32_t HB_STANDBY_MS = 5000U;

static constexpr size_t CTRL_RX_MAX_CHUNK    = 248;
static constexpr UBaseType_t CTRL_RX_Q_LEN   = 16;

struct CtrlChunkItem {
    int64_t  rx_us;
    uint16_t len;
    uint8_t  data[CTRL_RX_MAX_CHUNK];
};

static uint8_t s_base_mac[6] = {0};
static uint8_t s_mac_suffix[2] = {0, 0};
static char    s_device_name[24] = "can-do-relay-0000";

// Persisted pairing credentials
static bool    s_paired = false;
static char    s_primary_id[20] = {0};
static char    s_primary_addr[20] = {0};
static uint8_t s_primary_atype = 0;
static uint8_t s_relay_key[32] = {0};

// Live BLE handles
static NimBLEClient* s_client = nullptr;
static NimBLERemoteCharacteristic* s_chr_auth   = nullptr;
static NimBLERemoteCharacteristic* s_chr_ctrl   = nullptr;
static NimBLERemoteCharacteristic* s_chr_status = nullptr;
static NimBLERemoteCharacteristic* s_chr_ota    = nullptr;

static std::atomic<bool> s_connected{false};
static std::atomic<bool> s_ready{false};
static std::atomic<bool> s_disconnected_event{false};
static std::atomic<bool> s_disconnected_was_ready{false};

// Auth response handoff from nimble_host notify callback -> main/ble task
static std::mutex s_auth_rsp_mutex;
static SemaphoreHandle_t s_auth_rsp_sem = nullptr;
static uint8_t s_auth_rsp_buf[64] = {0};
static size_t  s_auth_rsp_len = 0;

// Incoming ctrl chunk queue from nimble_host notify callback -> main/ble task
// StaticQueue_t stays in internal DRAM (.bss); backing storage prefers PSRAM on CONFIG_SPIRAM targets
static StaticQueue_t s_ctrl_rx_queue_struct;
static uint8_t* s_ctrl_rx_queue_storage = nullptr;
static QueueHandle_t s_ctrl_rx_queue = nullptr;
static TaskHandle_t s_ble_loop_task = nullptr;

static inline void wake_ble_loop(void) {
    TaskHandle_t t = s_ble_loop_task;
    if (t) {
        xTaskNotifyGive(t);
    }
}

// Scheduling timers
static uint32_t s_disconnected_since_ms = 0;
static uint32_t s_last_reconnect_try_ms = 0;
static bool     s_try_direct_connect = true;
static uint32_t s_last_hb_ms = 0;
static uint32_t s_last_state_check_ms = 0;
static bool     s_adv_active = false;
static uint32_t s_adv_started_ms = 0;
static bool     s_adv_last_btn = false;

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static bool compute_hmac_sha256(const uint8_t key[32],
                                const uint8_t* msg,
                                size_t msg_len,
                                uint8_t out_mac[32]) {
    memset(out_mac, 0, 32);
#if RELAY_USE_PSA_CRYPTO
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_HMAC);
    psa_set_key_bits(&attr, 256);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);
    psa_set_key_algorithm(&attr, PSA_ALG_HMAC(PSA_ALG_SHA_256));
    psa_key_id_t key_id = 0;
    if (psa_import_key(&attr, key, 32, &key_id) != PSA_SUCCESS) {
        return false;
    }
    size_t mac_len = 0;
    psa_status_t st = psa_mac_compute(key_id, PSA_ALG_HMAC(PSA_ALG_SHA_256),
                                      msg, msg_len, out_mac, 32, &mac_len);
    psa_destroy_key(key_id);
    return (st == PSA_SUCCESS && mac_len == 32);
#else
    const mbedtls_md_info_t* md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    if (!md) return false;
    return mbedtls_md_hmac(md, key, 32, msg, msg_len, out_mac) == 0;
#endif
}

// ============================================================================
// NVS Credential Persistence
// ============================================================================
static void load_credentials(void) {
    s_paired = false;
    s_primary_id[0] = '\0';
    s_primary_addr[0] = '\0';
    s_primary_atype = 0;
    mbedtls_platform_zeroize(s_relay_key, sizeof(s_relay_key));

    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READONLY, &h) != ESP_OK) return;

    uint8_t paired = 0;
    size_t key_sz = sizeof(s_relay_key);
    size_t pid_sz = sizeof(s_primary_id);
    size_t addr_sz = sizeof(s_primary_addr);

    if (nvs_get_u8(h, NVS_KEY_PAIRED, &paired) == ESP_OK && paired == 1 &&
        nvs_get_blob(h, NVS_KEY_RELAY_KEY, s_relay_key, &key_sz) == ESP_OK && key_sz == 32) {
        nvs_get_str(h, NVS_KEY_PRIMARY_ID, s_primary_id, &pid_sz);
        nvs_get_str(h, NVS_KEY_PRIM_ADDR, s_primary_addr, &addr_sz);
        nvs_get_u8(h, NVS_KEY_PRIM_ATYPE, &s_primary_atype);
        s_paired = true;
        ESP_LOGI(TAG, "Loaded paired primary '%s' (addr=%s)", s_primary_id, s_primary_addr);
    }
    nvs_close(h);
}

static bool save_credentials(const char* primary_id,
                             const char* primary_addr,
                             uint8_t primary_atype,
                             const uint8_t key[32]) {
    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READWRITE, &h) != ESP_OK) return false;

    esp_err_t err = nvs_set_str(h, NVS_KEY_PRIMARY_ID, primary_id ? primary_id : "");
    if (err == ESP_OK) err = nvs_set_str(h, NVS_KEY_PRIM_ADDR, primary_addr ? primary_addr : "");
    if (err == ESP_OK) err = nvs_set_u8(h, NVS_KEY_PRIM_ATYPE, primary_atype);
    if (err == ESP_OK) err = nvs_set_blob(h, NVS_KEY_RELAY_KEY, key, 32);
    if (err == ESP_OK) err = nvs_set_u8(h, NVS_KEY_PAIRED, 1);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);

    if (err == ESP_OK) {
        snprintf(s_primary_id, sizeof(s_primary_id), "%s", primary_id ? primary_id : "");
        snprintf(s_primary_addr, sizeof(s_primary_addr), "%s", primary_addr ? primary_addr : "");
        s_primary_atype = primary_atype;
        memcpy(s_relay_key, key, 32);
        s_paired = true;
        return true;
    }
    return false;
}

static bool save_primary_address(const char* primary_addr, uint8_t primary_atype) {
    if (!primary_addr || primary_addr[0] == '\0') return false;
    char prev_addr[20] = {0};
    snprintf(prev_addr, sizeof(prev_addr), "%s", s_primary_addr);
    const uint8_t prev_atype = s_primary_atype;

    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READWRITE, &h) != ESP_OK) return false;

    esp_err_t err = nvs_set_str(h, NVS_KEY_PRIM_ADDR, primary_addr);
    if (err == ESP_OK) err = nvs_set_u8(h, NVS_KEY_PRIM_ATYPE, primary_atype);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);

    if (err == ESP_OK) {
        snprintf(s_primary_addr, sizeof(s_primary_addr), "%s", primary_addr);
        s_primary_atype = primary_atype;
        // Clean up the replaced primary address's orphan bond so MAX_BONDS=2 never fills up
        // across repeated primary MAC changes (only when the address itself changed).
        if (prev_addr[0] != '\0' && strcasecmp(prev_addr, primary_addr) != 0 &&
            NimBLEDevice::isInitialized()) {
            NimBLEAddress old_addr(std::string(prev_addr), prev_atype);
            if (!old_addr.isNull()) {
                ble_store_util_delete_peer(old_addr.getBase());
            }
        }
        return true;
    }
    return false;
}

static void erase_credentials(void) {
    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_key(h, NVS_KEY_PAIRED);
        nvs_erase_key(h, NVS_KEY_PRIMARY_ID);
        nvs_erase_key(h, NVS_KEY_PRIM_ADDR);
        nvs_erase_key(h, NVS_KEY_PRIM_ATYPE);
        nvs_erase_key(h, NVS_KEY_RELAY_KEY);
        nvs_commit(h);
        nvs_close(h);
    }
    s_paired = false;
    s_primary_id[0] = '\0';
    s_primary_addr[0] = '\0';
    s_primary_atype = 0;
    mbedtls_platform_zeroize(s_relay_key, sizeof(s_relay_key));
}

// ============================================================================
// NimBLE Client & Notification Callbacks (Run on nimble_host task!)
// ============================================================================
class RelayClientCallbacks : public NimBLEClientCallbacks {
    void onConnect(NimBLEClient* pClient) override {
        (void)pClient;
        s_connected.store(true, std::memory_order_release);
    }

    void onDisconnect(NimBLEClient* pClient, int reason) override {
        (void)pClient;
        const bool was_ready = s_ready.exchange(false, std::memory_order_acq_rel);
        if (was_ready) {
            s_disconnected_was_ready.store(true, std::memory_order_release);
        }
        s_connected.store(false, std::memory_order_release);
        s_disconnected_event.store(true, std::memory_order_release);
        wake_ble_loop();
        ESP_LOGW(TAG, "Disconnected from primary S3 (reason=0x%02X)", reason);
    }

    bool onConnParamsUpdateRequest(NimBLEClient* pClient, const ble_gap_upd_params* params) override {
        if (!pClient || !params) return false;
        // Validate BLE spec bounds before accepting Primary S3's RELAY_IDLE / RELAY_FAST updates
        if (params->itvl_min < 6 || params->itvl_max < params->itvl_min ||
            params->itvl_max > 3200 || params->latency > 32 ||
            params->supervision_timeout < 100 || params->supervision_timeout > 3200) {
            ESP_LOGW(TAG, "Rejected out-of-range conn params (itvl=%u..%u, lat=%u, sup=%u)",
                     (unsigned)params->itvl_min, (unsigned)params->itvl_max,
                     (unsigned)params->latency, (unsigned)params->supervision_timeout);
            return false;
        }
        // CRITICAL: NimBLEClient copies m_connParams into self_params on BLE_GAP_EVENT_CONN_UPDATE_REQ.
        // Without updating m_connParams here, S3's RELAY_IDLE (100-150ms, lat=1) request would be
        // silently overwritten back to fast 15ms defaults!
        pClient->setConnectionParams(params->itvl_min, params->itvl_max,
                                     params->latency, params->supervision_timeout);
        ESP_LOGI(TAG, "Accepted primary conn params: itvl=%u..%u, lat=%u, sup=%ums",
                 (unsigned)params->itvl_min, (unsigned)params->itvl_max,
                 (unsigned)params->latency, (unsigned)params->supervision_timeout * 10U);
        return true;
    }
} s_client_callbacks;

static void on_auth_notify(NimBLERemoteCharacteristic* pChr, uint8_t* pData, size_t len, bool isNotify) {
    (void)pChr;
    (void)isNotify;
    if (!pData || len == 0 || len > sizeof(s_auth_rsp_buf)) return;
    {
        std::lock_guard<std::mutex> lock(s_auth_rsp_mutex);
        memcpy(s_auth_rsp_buf, pData, len);
        s_auth_rsp_len = len;
    }
    if (s_auth_rsp_sem) {
        xSemaphoreGive(s_auth_rsp_sem);
    }
}

static void on_ctrl_notify(NimBLERemoteCharacteristic* pChr, uint8_t* pData, size_t len, bool isNotify) {
    (void)pChr;
    (void)isNotify;
    if (!s_ctrl_rx_queue || !pData || len == 0 || len > CTRL_RX_MAX_CHUNK) return;
    CtrlChunkItem item = {};
    item.rx_us = esp_timer_get_time();
    item.len = static_cast<uint16_t>(len);
    memcpy(item.data, pData, len);
    if (xQueueSend(s_ctrl_rx_queue, &item, 0) == pdTRUE) {
        wake_ble_loop();
    }
}

static void on_ota_notify(NimBLERemoteCharacteristic* pChr, uint8_t* pData, size_t len, bool isNotify) {
    (void)pChr;
    (void)isNotify;
    if (!pData || len == 0) return;
    relay_ota_on_rx(pData, len);
}

static bool send_status_write(const uint8_t* data, size_t len, bool require_response) {
    if (!s_client || !s_client->isConnected() || !s_chr_status || !data || len == 0) {
        return false;
    }
    return s_chr_status->writeValue(data, len, require_response);
}

static bool send_ota_ack_write(const uint8_t* data, size_t len) {
    if (!s_client || !s_client->isConnected() || !s_chr_ota || !data || len == 0) {
        return false;
    }
    return s_chr_ota->writeValue(data, len, true);
}

// ============================================================================
// Unpaired 31-Byte Discovery Beacon (§2.2)
// ============================================================================
static void stop_unpaired_beacon(void) {
    if (!s_adv_active) return;
    NimBLEAdvertising* pAdv = NimBLEDevice::getAdvertising();
    if (pAdv && pAdv->isAdvertising()) {
        pAdv->stop();
    }
    s_adv_active = false;
}

static void start_unpaired_beacon(void) {
    if (s_paired) return;
    NimBLEAdvertising* pAdv = NimBLEDevice::getAdvertising();
    if (!pAdv) return;
    if (pAdv->isAdvertising()) {
        pAdv->stop();
    }

    const bool btn = relay_board_button_pressed();
    RelayBeaconData bd = {};
    bd.proto_ver = RELAY_PROTO_VER;
    bd.hw_type   = RELAY_BOARD_HW_TYPE;
    bd.ports     = RELAY_BOARD_PORTS;
    bd.fd_mask   = RELAY_BOARD_FD_MASK;
    bd.flags     = RELAY_ADV_FLAG_UNPAIRED | (btn ? RELAY_ADV_FLAG_BTN_PRESSED : 0);
    bd.mac_suffix[0] = s_mac_suffix[0];
    bd.mac_suffix[1] = s_mac_suffix[1];

    uint8_t mfg[RELAY_BEACON_MFG_LEN];
    relay_beacon_encode_mfg(bd, mfg);

    // Primary ADV (EXACT 31/31 bytes): Flags (3B) + 128-bit UUID (18B) + Mfg (10B)
    NimBLEAdvertisementData advData;
    advData.setFlags(BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP);
    advData.addServiceUUID(NimBLEUUID(RELAY_SERVICE_UUID));
    advData.setManufacturerData(mfg, sizeof(mfg));

    // Scan Response (19/31 bytes): Complete Local Name "can-do-relay-XXXX"
    NimBLEAdvertisementData scanData;
    scanData.setName(s_device_name);

    pAdv->setConnectableMode(BLE_GAP_CONN_MODE_NON);
    pAdv->setDiscoverableMode(BLE_GAP_DISC_MODE_GEN);
    pAdv->enableScanResponse(true);
    pAdv->setAdvertisementData(advData);
    pAdv->setScanResponseData(scanData);
    pAdv->setMinInterval(244); // 152.5 ms
    pAdv->setMaxInterval(320); // 200 ms

    if (pAdv->start(0)) {
        s_adv_active = true;
        s_adv_started_ms = now_ms();
        s_adv_last_btn = btn;
    }
}

// ============================================================================
// Connect, Pair & Authenticate Handshakes (§4.2, §4.3)
// ============================================================================
static void reset_client_session(void) {
    s_ready.store(false, std::memory_order_release);
    s_chr_auth = nullptr;
    s_chr_ctrl = nullptr;
    s_chr_status = nullptr;
    s_chr_ota = nullptr;
    relay_ota_on_disconnect();
    relay_rx_uds_on_disconnect();
    relay_proto_reset_reassembler();
    if (s_client && s_client->isConnected()) {
        s_client->disconnect();
        for (int i = 0; i < 30 && (s_connected.load(std::memory_order_acquire) || s_client->isConnected()); ++i) {
            vTaskDelay(pdMS_TO_TICKS(10));
        }
    }
    if (!s_disconnected_was_ready.load(std::memory_order_acquire)) {
        s_disconnected_event.store(false, std::memory_order_release);
    }
}

static bool wait_auth_rsp(uint8_t* out_buf, size_t cap, size_t* out_len, uint32_t timeout_ms) {
    if (!s_auth_rsp_sem) return false;
    if (xSemaphoreTake(s_auth_rsp_sem, pdMS_TO_TICKS(timeout_ms)) != pdTRUE) {
        return false;
    }
    std::lock_guard<std::mutex> lock(s_auth_rsp_mutex);
    if (s_auth_rsp_len == 0 || s_auth_rsp_len > cap) return false;
    memcpy(out_buf, s_auth_rsp_buf, s_auth_rsp_len);
    *out_len = s_auth_rsp_len;
    s_auth_rsp_len = 0;
    return true;
}

static bool connect_and_handshake(const NimBLEAddress& target_addr, bool pairing_mode) {
    if (!s_client) {
        s_client = NimBLEDevice::createClient();
        if (!s_client) return false;
        s_client->setClientCallbacks(&s_client_callbacks, false);
        s_client->setConnectTimeout(2500);
        s_client->setConnectRetries(0); // Bound failed connect stall to ~2.5s (no 15s loop freeze)
    }
    if (s_client->isConnected()) {
        reset_client_session();
    }
    s_disconnected_event.store(false, std::memory_order_release);
    s_disconnected_was_ready.store(false, std::memory_order_release);
    // Always initiate connections with fast handshake parameters (never stale RELAY_IDLE params)
    s_client->setConnectionParams(12, 24, 0, 400);

    ESP_LOGI(TAG, "Connecting to primary %s (%s)...",
             target_addr.toString().c_str(), pairing_mode ? "PAIR" : "AUTH");

    if (!s_client->connect(target_addr, true, false, true)) {
        ESP_LOGW(TAG, "BLE connect failed");
        return false;
    }

    if (!s_client->secureConnection(false)) {
        ESP_LOGW(TAG, "BLE LE Secure Connections encryption failed");
        reset_client_session();
        return false;
    }

    NimBLERemoteService* pRelaySvc = s_client->getService(RELAY_SERVICE_UUID);
    if (!pRelaySvc) {
        ESP_LOGW(TAG, "Primary missing Relay GATT service (%s)", RELAY_SERVICE_UUID);
        reset_client_session();
        return false;
    }

    NimBLERemoteCharacteristic* pInfo = pRelaySvc->getCharacteristic(RELAY_CHAR_INFO_UUID);
    s_chr_auth   = pRelaySvc->getCharacteristic(RELAY_CHAR_AUTH_UUID);
    s_chr_ctrl   = pRelaySvc->getCharacteristic(RELAY_CHAR_CTRL_UUID);
    s_chr_status = pRelaySvc->getCharacteristic(RELAY_CHAR_STATUS_UUID);
    s_chr_ota    = pRelaySvc->getCharacteristic(RELAY_CHAR_OTA_UUID);
    if (!pInfo || !s_chr_auth || !s_chr_ctrl || !s_chr_status) {
        ESP_LOGW(TAG, "Relay service incomplete (missing required characteristics)");
        reset_client_session();
        return false;
    }

    // Per §4.2: in pairing mode, validate info (0101) BEFORE subscribing to auth (0102)
    if (pairing_mode) {
        NimBLEAttValue info_val = pInfo->readValue();
        RelayInfoCharData info = {};
        if (!relay_decode_info_char(info_val.data(), info_val.size(), info) ||
            !info.pairing_open ||
            info.target_mac_suffix[0] != s_mac_suffix[0] ||
            info.target_mac_suffix[1] != s_mac_suffix[1]) {
            ESP_LOGW(TAG, "Primary info check failed (pairing_open=%d, suffix=%02X%02X vs %02X%02X)",
                     info.pairing_open ? 1 : 0,
                     info.target_mac_suffix[0], info.target_mac_suffix[1],
                     s_mac_suffix[0], s_mac_suffix[1]);
            reset_client_session();
            return false;
        }
    }

    // Drain any stale auth semaphore token
    xSemaphoreTake(s_auth_rsp_sem, 0);

    if (!s_chr_auth->subscribe(true, on_auth_notify, true)) {
        ESP_LOGW(TAG, "Failed subscribing to relay auth characteristic");
        reset_client_session();
        return false;
    }

    if (pairing_mode) {
        // Write PAIR_REQ
        uint8_t req[RELAY_AUTH_PAIR_REQ_LEN] = {0};
        req[0] = static_cast<uint8_t>(RelayAuthOp::PAIR_REQ);
        memcpy(req + 1, s_base_mac, 6);
        req[7] = static_cast<uint8_t>(RELAY_BOARD_HW_TYPE);
        req[8] = relay_pack_ports_fd(RELAY_BOARD_PORTS, RELAY_BOARD_FD_MASK);
        req[9] = RELAY_FW_MAJOR;
        req[10] = RELAY_FW_MINOR;
        req[11] = RELAY_FW_PATCH;

        if (!s_chr_auth->writeValue(req, sizeof(req), true)) {
            ESP_LOGW(TAG, "Failed writing PAIR_REQ");
            reset_client_session();
            return false;
        }

        uint8_t rsp[64] = {0};
        size_t rsp_len = 0;
        if (!wait_auth_rsp(rsp, sizeof(rsp), &rsp_len, 4000U) ||
            rsp_len < RELAY_AUTH_PAIR_OK_LEN ||
            rsp[0] != static_cast<uint8_t>(RelayAuthOp::PAIR_OK)) {
            ESP_LOGW(TAG, "PAIR_OK not received (len=%zu, op=0x%02X, err=%u)",
                     rsp_len, rsp_len > 0 ? rsp[0] : 0, rsp_len > 1 ? rsp[1] : 0);
            reset_client_session();
            return false;
        }

        uint8_t new_key[32];
        memcpy(new_key, rsp + 1, 32);
        size_t pid_len = rsp[33];
        if (pid_len > 16) pid_len = 16;
        char pid[17] = {0};
        if (pid_len > 0) memcpy(pid, rsp + 34, pid_len);
        mbedtls_platform_zeroize(rsp, sizeof(rsp));

        NimBLEAddress id_addr = s_client->getConnInfo().getIdAddress();
        std::string addr_str = id_addr.isNull() ? target_addr.toString() : id_addr.toString();
        uint8_t addr_type = id_addr.isNull() ? target_addr.getType() : id_addr.getType();

        bool saved = save_credentials(pid, addr_str.c_str(), addr_type, new_key);
        mbedtls_platform_zeroize(new_key, sizeof(new_key));
        if (!saved) {
            ESP_LOGE(TAG, "Failed persisting relay credentials to NVS");
            reset_client_session();
            return false;
        }
        stop_unpaired_beacon();
        ESP_LOGI(TAG, "Paired successfully with primary '%s' (%s)", s_primary_id, s_primary_addr);
    } else {
        // Reconnect AUTH: read 16-byte nonce from auth (0102), compute HMAC-SHA256(relay_key, nonce)
        NimBLEAttValue auth_val = s_chr_auth->readValue();
        if (auth_val.size() < RELAY_AUTH_READ_LEN || auth_val.data()[0] != RELAY_PROTO_VER) {
            ESP_LOGW(TAG, "Failed reading auth nonce (len=%zu)", auth_val.size());
            reset_client_session();
            return false;
        }
        const uint8_t* nonce = auth_val.data() + 2;
        uint8_t mac[32] = {0};
        if (!compute_hmac_sha256(s_relay_key, nonce, 16, mac)) {
            ESP_LOGE(TAG, "HMAC-SHA256 computation failed");
            reset_client_session();
            return false;
        }

        uint8_t req[RELAY_AUTH_AUTH_REQ_LEN] = {0};
        req[0] = static_cast<uint8_t>(RelayAuthOp::AUTH_REQ);
        memcpy(req + 1, s_base_mac, 6);
        memcpy(req + 7, mac, 32);
        mbedtls_platform_zeroize(mac, sizeof(mac));

        if (!s_chr_auth->writeValue(req, sizeof(req), true)) {
            ESP_LOGW(TAG, "Failed writing AUTH_REQ");
            reset_client_session();
            return false;
        }

        uint8_t rsp[64] = {0};
        size_t rsp_len = 0;
        if (!wait_auth_rsp(rsp, sizeof(rsp), &rsp_len, 4000U) ||
            rsp_len < 2 || rsp[0] != static_cast<uint8_t>(RelayAuthOp::AUTH_OK)) {
            ESP_LOGW(TAG, "AUTH_OK not received (len=%zu, op=0x%02X, err=%u)",
                     rsp_len, rsp_len > 0 ? rsp[0] : 0, rsp_len > 1 ? rsp[1] : 0);
            reset_client_session();
            return false;
        }
        ESP_LOGI(TAG, "Authenticated with primary '%s'", s_primary_id);

        // Refresh persisted primary identity address if it changed (e.g., reconnect matched via primary_id name)
        NimBLEAddress id_addr = s_client->getConnInfo().getIdAddress();
        const std::string addr_str = id_addr.isNull() ? target_addr.toString() : id_addr.toString();
        const uint8_t addr_type = id_addr.isNull() ? target_addr.getType() : id_addr.getType();
        if (!addr_str.empty() &&
            (strcasecmp(addr_str.c_str(), s_primary_addr) != 0 || addr_type != s_primary_atype)) {
            if (save_primary_address(addr_str.c_str(), addr_type)) {
                ESP_LOGI(TAG, "Refreshed persisted primary address to %s (type=%u)",
                         s_primary_addr, (unsigned)s_primary_atype);
            } else {
                ESP_LOGW(TAG, "Failed persisting refreshed primary address %s", addr_str.c_str());
            }
        }
    }

    // Subscribe to `ctrl` (0103) notifications for incoming S3 commands
    if (!s_chr_ctrl->subscribe(true, on_ctrl_notify, true)) {
        ESP_LOGW(TAG, "Failed subscribing to relay ctrl characteristic");
        reset_client_session();
        return false;
    }

    // Subscribe to `ota` (0105) notifications BEFORE sending HELLO so primary S3 immediately
    // sees ota_supported=true (gracefully optional when connected to an older primary).
    if (s_chr_ota) {
        if (s_chr_ota->canNotify()) {
            if (!s_chr_ota->subscribe(true, on_ota_notify, true)) {
                ESP_LOGW(TAG, "Failed subscribing to relay OTA characteristic (BLE OTA disabled for this session)");
            }
        } else if (s_chr_ota->canIndicate()) {
            if (!s_chr_ota->subscribe(false, on_ota_notify, true)) {
                ESP_LOGW(TAG, "Failed subscribing to relay OTA indications");
            }
        }
    }

    relay_proto_reset_reassembler();

    // Send HELLO (0x01) via Write-With-Response so primary transitions us -> READY
    if (!relay_proto_send_hello(s_mac_suffix)) {
        ESP_LOGW(TAG, "Failed sending HELLO to primary");
        reset_client_session();
        return false;
    }

    s_ready.store(true, std::memory_order_release);
    s_last_hb_ms = now_ms();
    // Send initial heartbeat right away
    relay_proto_send_heartbeat(true, false);
    ESP_LOGI(TAG, "Relay link READY (hw=%s, ports=%u, fd_mask=0x%X)",
             relay_hw_type_to_str(RELAY_BOARD_HW_TYPE),
             (unsigned)RELAY_BOARD_PORTS, (unsigned)RELAY_BOARD_FD_MASK);
    return true;
}

static bool scan_for_primary(uint32_t duration_ms, bool pairing_mode, NimBLEAddress& out_addr) {
    NimBLEScan* pScan = NimBLEDevice::getScan();
    if (!pScan) return false;
    pScan->clearResults();
    pScan->setActiveScan(true); // Need Scan Response (mfg bytes 4..5 + primary name)
    pScan->setInterval(100);
    pScan->setWindow(80);
    pScan->setDuplicateFilter(false); // Allow SCAN_RSP retries if first packet collides with Wi-Fi
    pScan->setMaxResults(32);         // Bound scan vector RAM in crowded RF environments

    static const NimBLEUUID kPrimarySvcUuid(RELAY_PRIMARY_SVC_UUID);
    NimBLEScanResults results = pScan->getResults(duration_ms, false);
    const int count = results.getCount();
    for (int i = 0; i < count; ++i) {
        const NimBLEAdvertisedDevice* dev = results.getDevice(i);
        if (!dev || !dev->isAdvertisingService(kPrimarySvcUuid)) continue;

        if (pairing_mode) {
            uint8_t mfg_cnt = dev->getManufacturerDataCount();
            for (uint8_t m = 0; m < mfg_cnt; ++m) {
                std::string mfg = dev->getManufacturerData(m);
                if (mfg.size() >= 6 &&
                    static_cast<uint8_t>(mfg[0]) == RELAY_MFG_COMPANY_LO &&
                    static_cast<uint8_t>(mfg[1]) == RELAY_MFG_COMPANY_HI &&
                    (static_cast<uint8_t>(mfg[3]) & PRIMARY_ADV_FLAG_RELAY_PAIRING) != 0 &&
                    static_cast<uint8_t>(mfg[4]) == s_mac_suffix[0] &&
                    static_cast<uint8_t>(mfg[5]) == s_mac_suffix[1]) {
                    out_addr = dev->getAddress();
                    pScan->clearResults();
                    return true;
                }
            }
        } else {
            // Reconnect scan: match stored primary_addr or primary_id device name
            const std::string addr_str = dev->getAddress().toString();
            const std::string dev_name = dev->getName();
            const bool addr_match = (s_primary_addr[0] != '\0' && strcasecmp(addr_str.c_str(), s_primary_addr) == 0);
            const bool name_match = (s_primary_id[0] != '\0' && dev_name == s_primary_id);
            if (addr_match || name_match) {
                out_addr = dev->getAddress();
                pScan->clearResults();
                return true;
            }
        }
    }
    pScan->clearResults();
    return false;
}

} // namespace

// ============================================================================
// Public API
// ============================================================================
void relay_ble_init(bool do_factory_reset) {
#if RELAY_USE_PSA_CRYPTO
    psa_crypto_init();
#endif

    esp_efuse_mac_get_default(s_base_mac);
    s_mac_suffix[0] = s_base_mac[4];
    s_mac_suffix[1] = s_base_mac[5];
    snprintf(s_device_name, sizeof(s_device_name), "can-do-relay-%02X%02X",
             s_mac_suffix[0], s_mac_suffix[1]);

    s_ble_loop_task = xTaskGetCurrentTaskHandle();
    s_auth_rsp_sem = xSemaphoreCreateBinary();
#if CONFIG_SPIRAM
    s_ctrl_rx_queue_storage = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(CTRL_RX_Q_LEN * sizeof(CtrlChunkItem), 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
    s_ctrl_rx_queue_storage = static_cast<uint8_t*>(
        malloc(CTRL_RX_Q_LEN * sizeof(CtrlChunkItem)));
#endif
    if (s_ctrl_rx_queue_storage) {
        s_ctrl_rx_queue = xQueueCreateStatic(CTRL_RX_Q_LEN, sizeof(CtrlChunkItem),
                                             s_ctrl_rx_queue_storage, &s_ctrl_rx_queue_struct);
    }

    relay_proto_init(&send_status_write);
    relay_ota_init(&send_ota_ack_write);

    ESP_LOGI(TAG, "Initializing Relay NimBLE (%s, hw=%s, ports=%u, fd=0x%X)...",
             s_device_name, relay_hw_type_to_str(RELAY_BOARD_HW_TYPE),
             (unsigned)RELAY_BOARD_PORTS, (unsigned)RELAY_BOARD_FD_MASK);

    if (!NimBLEDevice::init(s_device_name)) {
        ESP_LOGE(TAG, "NimBLEDevice::init() failed");
        return;
    }
    NimBLEDevice::setMTU(247);
    NimBLEDevice::setSecurityAuth(true, false, true); // Bonding + LE Secure Connections (Just Works)
    NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);

    if (do_factory_reset) {
        relay_ble_factory_reset();
    } else {
        load_credentials();
    }

    s_disconnected_since_ms = now_ms();
    if (!s_paired) {
        start_unpaired_beacon();
    }
}

void relay_ble_factory_reset(void) {
    ESP_LOGW(TAG, "Executing factory reset: wiping NVS credentials + NimBLE bonds");
    reset_client_session();
    stop_unpaired_beacon();
    erase_credentials();
    if (NimBLEDevice::isInitialized()) {
        // ble_gap_unpair() returns BLE_HS_EBUSY if advertising or scanning is active
        NimBLEScan* pScan = NimBLEDevice::getScan();
        if (pScan && pScan->isScanning()) {
            pScan->stop();
        }
        if (!NimBLEDevice::deleteAllBonds()) {
            ESP_LOGW(TAG, "deleteAllBonds() returned false; falling back to ble_store_clear()");
            ble_store_clear();
        }
    }
    relay_power_clear_factory_reset_flag();
    relay_power_start_identify(2000U);
    start_unpaired_beacon();
}

void relay_ble_wake(void) {
    wake_ble_loop();
}

bool relay_ble_is_paired(void) {
    return s_paired;
}

bool relay_ble_is_ready(void) {
    return s_ready.load(std::memory_order_acquire);
}

void relay_ble_wait_event(uint32_t max_wait_ms) {
    if (s_ctrl_rx_queue && uxQueueMessagesWaiting(s_ctrl_rx_queue) > 0) {
        return;
    }
    if (relay_ota_has_pending_work()) {
        return;
    }
    if (s_disconnected_event.load(std::memory_order_acquire)) {
        return;
    }
    ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(max_wait_ms));
}

void relay_ble_tick(void) {
    const uint32_t ts = now_ms();

    // Handle async disconnect cleanup
    if (s_disconnected_event.exchange(false, std::memory_order_acq_rel)) {
        const bool was_ready = s_disconnected_was_ready.exchange(false, std::memory_order_acq_rel);
        s_chr_auth = nullptr;
        s_chr_ctrl = nullptr;
        s_chr_status = nullptr;
        s_chr_ota = nullptr;
        relay_ota_on_disconnect();
        relay_rx_uds_on_disconnect();
        relay_proto_reset_reassembler();
        // Only restart the 10s fast-reconnect active window when an established READY link drops;
        // failed handshake attempts must preserve the 1.5s -> 25s backoff schedule (§8.3).
        if (was_ready) {
            s_disconnected_since_ms = ts;
            s_last_reconnect_try_ms = 0;
            s_try_direct_connect = true;
        }
        // Note: any running TX plan continues autonomously to completion (§7.3)
    }

    // Service BLE OTA control commands, flash commits, inactivity timeout, and post-OTA reboot
    relay_ota_tick();

    // 1. READY state: drain ctrl chunks, send PLAN_DONE, send periodic / state-change heartbeats
    if (s_ready.load(std::memory_order_acquire) && s_client && s_client->isConnected()) {
        if (s_ctrl_rx_queue) {
            CtrlChunkItem item;
            int budget = 16;
            while (budget-- > 0 && xQueueReceive(s_ctrl_rx_queue, &item, 0) == pdTRUE) {
                relay_proto_on_ctrl_chunk(item.data, item.len, item.rx_us);
            }
        }

        RelayPlanDonePayload done;
        if (relay_plan_pop_done(done)) {
            relay_proto_send_plan_done(done);
        }

        // Suppress periodic heartbeats & CAN RX/UDS while BLE OTA is actively streaming
        if (!relay_ota_is_active()) {
            relay_rx_uds_tick();
            const uint32_t hb_period = relay_power_is_standby() ? HB_STANDBY_MS : HB_ACTIVE_MS;
            if ((ts - s_last_hb_ms) >= hb_period) {
                s_last_hb_ms = ts;
                relay_proto_send_heartbeat(true, true);
            } else if ((ts - s_last_state_check_ms) >= 250U) {
                s_last_state_check_ms = ts;
                // Send immediately on port state transition without clearing periodic TX deltas
                relay_proto_send_heartbeat(false, false);
            }
        }
        return;
    }

    // 2. UNPAIRED state (§2.4): alternate ~2.0s unpaired beacon & ~0.4s scan for targeted pairing
    if (!s_paired) {
        const bool btn = relay_board_button_pressed();
        if (!s_adv_active) {
            start_unpaired_beacon();
            return;
        }
        if (btn != s_adv_last_btn) {
            // Refresh beacon flags.bit1 immediately when physical button toggles
            start_unpaired_beacon();
        }
        if ((ts - s_adv_started_ms) >= UNPAIRED_ADV_WINDOW_MS) {
            stop_unpaired_beacon();
            NimBLEAddress found_addr;
            if (scan_for_primary(UNPAIRED_SCAN_WINDOW_MS, true, found_addr)) {
                if (connect_and_handshake(found_addr, true)) {
                    return;
                }
            }
            if (!s_paired) {
                start_unpaired_beacon();
            }
        }
        return;
    }

    // 3. PAIRED & DISCONNECTED state (§8.3): 10s active reconnect -> 1s scan every 25s backoff
    stop_unpaired_beacon();
    const uint32_t disconn_elapsed = ts - s_disconnected_since_ms;
    const uint32_t retry_interval = (disconn_elapsed < RECONNECT_ACTIVE_PHASE_MS)
        ? 1500U
        : RECONNECT_BACKOFF_IDLE_MS;

    if (s_last_reconnect_try_ms != 0 && (ts - s_last_reconnect_try_ms) < retry_interval) {
        return;
    }

    // Never run a blocking direct-connect AND a blocking scan back-to-back in the same tick:
    // alternate during active phase, then use pure 1s scan every 25s in backoff phase.
    if (disconn_elapsed < RECONNECT_ACTIVE_PHASE_MS && s_try_direct_connect && s_primary_addr[0] != '\0') {
        s_try_direct_connect = false;
        NimBLEAddress saved_addr(std::string(s_primary_addr), s_primary_atype);
        if (!saved_addr.isNull() && connect_and_handshake(saved_addr, false)) {
            s_last_reconnect_try_ms = now_ms();
            return;
        }
        s_last_reconnect_try_ms = now_ms();
        return;
    }

    // Scan 1s for primary S3 advertisement (catches reboot/address changes & backs off to 1s/25s when sleeping)
    s_try_direct_connect = true;
    NimBLEAddress found_addr;
    if (scan_for_primary(RECONNECT_SCAN_DUR_MS, false, found_addr)) {
        connect_and_handshake(found_addr, false);
    }
    // Timestamp AFTER attempt so the full 1.5s / 25s backoff interval elapses between scans
    s_last_reconnect_try_ms = now_ms();
}
