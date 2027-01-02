#include "relay_ota_mgr.h"
#include "sdkconfig.h"
#include "esp_log.h"

#if CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL

#include "api.h"
#include "auto_updater.h"
#include "ble_gatt_srv.h"
#include "network_mgr.h"
#include "power_mgr.h"
#include "relay_link.h"

#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "host/ble_hs.h"
#include "mbedtls/version.h"

#if defined(MBEDTLS_MAJOR_VERSION) && (MBEDTLS_MAJOR_VERSION >= 4)
#include "psa/crypto.h"
#define RELAY_OTA_MGR_USE_PSA_HASH 1
#else
#include "mbedtls/sha256.h"
#define RELAY_OTA_MGR_USE_PSA_HASH 0
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>

static const char* TAG = "RELAY_OTA_MGR";

namespace {

static constexpr const char* kRelayRawBaseUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/relay-firmware/can-do-relay-";
static constexpr size_t   kMinInternalHeapForCloudOta = 49152U; // 48 KB for TLS
static constexpr size_t   kMinInternalHeapForBufOta   = 28672U; // 28 KB (no TLS)
static constexpr uint32_t kAckTimeoutMs               = 4000U;
static constexpr uint32_t kEndTimeoutMs               = 6000U;
static constexpr uint32_t kReconnectTimeoutMs         = 22000U;
static constexpr int      kMaxWindowRetries           = 6;

struct RelayOtaRuntime {
    bool               in_progress = false;
    bool               abort_requested = false;
    char               relay_id[13] = {0};
    std::string        stage = "idle"; // idle, downloading, validating, transferring, verifying, rebooting, complete, error
    int                progress = 0;
    uint32_t           bytes_sent = 0;
    uint32_t           total_bytes = 0;
    std::string        target_version;
    std::string        message;
    std::string        error;

    // Live ACK & reconnect handoff from ble_worker_task -> relay_ota_task
    bool               waiting_ack = false;
    bool               ack_received = false;
    bool               disconnected = false;
    RelayOtaAckPayload last_ack = {};
    bool               waiting_reconnect = false;
    bool               reconnected = false;
    std::string        reconnected_fw;
};

struct RelayOtaTaskArgs {
    std::string relay_id;
    RelayHwType hw_type = RelayHwType::UNKNOWN;
    std::string download_url;
    std::string require_newer_than_fw;
    std::string auto_remote_version;
    uint8_t*    image_buf = nullptr;
    size_t      image_len = 0;
};

static std::mutex s_ota_mutex;
static SemaphoreHandle_t s_ota_ack_sem = nullptr;
static std::atomic<bool> s_initialized{false};
static std::atomic<bool> s_shutting_down{false};
static std::atomic<bool> s_ota_in_progress{false};
static RelayOtaRuntime   s_ota;

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static std::string to_lower_hex(const std::string& in) {
    std::string out;
    out.reserve(in.size());
    for (char c : in) {
        out.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(c))));
    }
    return out;
}

static bool compute_sha256_buffer(const uint8_t* data, size_t len, uint8_t out_hash[32]) {
    memset(out_hash, 0, 32);
#if RELAY_OTA_MGR_USE_PSA_HASH
    size_t out_len = 0;
    return psa_hash_compute(PSA_ALG_SHA_256, data, len, out_hash, 32, &out_len) == PSA_SUCCESS && out_len == 32;
#else
    return mbedtls_sha256(data, len, out_hash, 0) == 0;
#endif
}

static void ota_set_progress(const char* stage,
                             int progress,
                             uint32_t bytes_sent,
                             uint32_t total_bytes,
                             const std::string& message,
                             const std::string& error = "",
                             bool broadcast_now = true) {
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_ota.stage = stage;
        s_ota.progress = progress;
        s_ota.bytes_sent = bytes_sent;
        s_ota.total_bytes = total_bytes;
        s_ota.message = message;
        s_ota.error = error;
    }
    if (broadcast_now) {
        relay_link_emit_status_ws();
    }
}

static bool ota_is_abort_requested(void) {
    if (s_shutting_down.load(std::memory_order_relaxed)) return true;
    std::lock_guard<std::mutex> lock(s_ota_mutex);
    return s_ota.abort_requested;
}

static uint16_t ota_get_ready_handle(const std::string& relay_id) {
    uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
    bool ota_sub = false;
    if (!relay_link_get_ota_target(relay_id, &handle, nullptr, &ota_sub)) {
        return BLE_HS_CONN_HANDLE_NONE;
    }
    return ota_sub ? handle : BLE_HS_CONN_HANDLE_NONE;
}

static bool ota_wait_ack(uint32_t timeout_ms, RelayOtaAckPayload* out_ack, bool* out_disconnected) {
    if (out_ack) *out_ack = {};
    if (out_disconnected) *out_disconnected = false;
    if (!s_ota_ack_sem) return false;

    const int64_t deadline_us = esp_timer_get_time() + static_cast<int64_t>(timeout_ms) * 1000LL;
    while (!s_shutting_down.load(std::memory_order_relaxed)) {
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            if (s_ota.ack_received) {
                if (out_ack) *out_ack = s_ota.last_ack;
                s_ota.waiting_ack = false;
                s_ota.ack_received = false;
                return true;
            }
            if (s_ota.disconnected || s_ota.abort_requested) {
                if (out_disconnected) *out_disconnected = s_ota.disconnected;
                s_ota.waiting_ack = false;
                return false;
            }
        }
        const int64_t rem_us = deadline_us - esp_timer_get_time();
        if (rem_us <= 0) break;
        TickType_t wait_ticks = pdMS_TO_TICKS(static_cast<uint32_t>((rem_us + 999LL) / 1000LL));
        if (wait_ticks == 0) wait_ticks = 1;
        xSemaphoreTake(s_ota_ack_sem, wait_ticks);
    }

    std::lock_guard<std::mutex> lock(s_ota_mutex);
    if (s_ota.ack_received) {
        if (out_ack) *out_ack = s_ota.last_ack;
        s_ota.waiting_ack = false;
        s_ota.ack_received = false;
        return true;
    }
    if (out_disconnected) *out_disconnected = s_ota.disconnected;
    s_ota.waiting_ack = false;
    return false;
}

static bool ota_arm_and_send_wait_ack(uint16_t handle,
                                      const uint8_t* pkt,
                                      size_t pkt_len,
                                      uint32_t timeout_ms,
                                      RelayOtaAckPayload* out_ack,
                                      bool* out_disconnected) {
    xSemaphoreTake(s_ota_ack_sem, 0);
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_ota.waiting_ack = true;
        s_ota.ack_received = false;
        s_ota.disconnected = false;
        s_ota.last_ack = {};
    }
    if (!ble_gatt_srv_send_relay_ota(handle, pkt, pkt_len)) {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_ota.waiting_ack = false;
        if (out_disconnected) *out_disconnected = s_ota.disconnected;
        return false;
    }
    return ota_wait_ack(timeout_ms, out_ack, out_disconnected);
}

static bool ota_download_to_psram(const std::string& url,
                                  uint8_t** out_buf,
                                  size_t* out_len,
                                  std::string* err_out) {
    *out_buf = nullptr;
    *out_len = 0;

    esp_http_client_config_t cfg = {};
    cfg.url = url.c_str();
    cfg.crt_bundle_attach = esp_crt_bundle_attach;
    cfg.timeout_ms = 30000;
    cfg.buffer_size = 4096;
    cfg.buffer_size_tx = 2048;
    cfg.max_redirection_count = 5;
    cfg.keep_alive_enable = true;
    cfg.user_agent = "CAN-Do-ESP32S3";

    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (!client) {
        if (err_out) *err_out = "Failed to initialize HTTPS client";
        return false;
    }
    esp_http_client_set_header(client, "Cache-Control", "no-cache");

    esp_err_t err = esp_http_client_open(client, 0);
    if (err != ESP_OK) {
        if (err_out) *err_out = std::string("Download connection failed: ") + esp_err_to_name(err);
        esp_http_client_cleanup(client);
        return false;
    }

    int64_t content_len = esp_http_client_fetch_headers(client);
    int status_code = esp_http_client_get_status_code(client);
    int hops = 0;
    while ((status_code == 301 || status_code == 302 || status_code == 307 || status_code == 308) && hops < 5) {
        ++hops;
        if (esp_http_client_set_redirection(client) != ESP_OK) break;
        esp_http_client_close(client);
        err = esp_http_client_open(client, 0);
        if (err != ESP_OK) {
            if (err_out) *err_out = std::string("Redirect failed: ") + esp_err_to_name(err);
            esp_http_client_cleanup(client);
            return false;
        }
        content_len = esp_http_client_fetch_headers(client);
        status_code = esp_http_client_get_status_code(client);
    }

    if (status_code != 200) {
        char buf[64];
        snprintf(buf, sizeof(buf), "Download HTTP error %d", status_code);
        if (err_out) *err_out = buf;
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    size_t alloc_cap = 0;
    if (content_len > 0) {
        if (content_len < static_cast<int64_t>(RELAY_OTA_MIN_IMAGE_SIZE) ||
            content_len > static_cast<int64_t>(RELAY_OTA_MAX_IMAGE_SIZE)) {
            if (err_out) *err_out = "Downloaded relay binary size out of valid bounds";
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            return false;
        }
        alloc_cap = static_cast<size_t>(content_len);
    } else {
        alloc_cap = 1024U * 1024U; // Chunked fallback (1 MB in PSRAM)
    }

    uint8_t* buf = static_cast<uint8_t*>(
        heap_caps_malloc(alloc_cap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!buf) {
        if (err_out) *err_out = "Not enough free PSRAM to stage relay firmware";
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    size_t received = 0;
    size_t chunks = 0;
    uint32_t last_ws_ms = now_ms();
    while (received < alloc_cap) {
        if (ota_is_abort_requested()) {
            free(buf);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            if (err_out) *err_out = "Cancelled";
            return false;
        }
        const size_t want = std::min<size_t>(4096U, alloc_cap - received);
        const int r = esp_http_client_read(client, reinterpret_cast<char*>(buf + received), static_cast<int>(want));
        if (r < 0) {
            free(buf);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            if (err_out) *err_out = "Download stream interrupted";
            return false;
        }
        if (r == 0) break;
        received += static_cast<size_t>(r);
        if ((++chunks & 3U) == 0U) {
            vTaskDelay(1); // Keep IDLE0 fed during sustained TLS download bursts
        }
        const uint32_t ts = now_ms();
        if (content_len > 0 && (ts - last_ws_ms) >= 400U) {
            last_ws_ms = ts;
            const int pct = static_cast<int>((static_cast<uint64_t>(received) * 15ULL) / static_cast<uint64_t>(content_len));
            ota_set_progress("downloading", pct, 0, static_cast<uint32_t>(content_len),
                             "Downloading relay firmware...");
        }
    }

    esp_http_client_close(client);
    esp_http_client_cleanup(client);

    if (received < RELAY_OTA_MIN_IMAGE_SIZE ||
        (content_len > 0 && received != static_cast<size_t>(content_len))) {
        free(buf);
        if (err_out) *err_out = "Incomplete relay firmware download";
        return false;
    }

    *out_buf = buf;
    *out_len = received;
    return true;
}

static void relay_ota_task(void* pvParameters) {
    RelayOtaTaskArgs* args = static_cast<RelayOtaTaskArgs*>(pvParameters);
    uint8_t* image_buf = args->image_buf;
    size_t   image_len = args->image_len;
    const std::string relay_id              = args->relay_id;
    const RelayHwType hw_type               = args->hw_type;
    const std::string dl_url                = args->download_url;
    const std::string require_newer_than_fw = args->require_newer_than_fw;
    const std::string auto_remote_ver       = args->auto_remote_version;
    delete args;

    const bool is_cloud = !dl_url.empty();
    bool promoted_fast = false;

    auto finish_task = [&](const char* stage, int pct, uint32_t sent, uint32_t total,
                           const std::string& msg, const std::string& err,
                           bool skipped_not_newer = false) {
        if (image_buf) {
            free(image_buf);
            image_buf = nullptr;
        }
        if (promoted_fast) {
            relay_link_release_fast(relay_id);
            promoted_fast = false;
        }
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            s_ota.in_progress = false;
            s_ota.abort_requested = false;
            s_ota.waiting_ack = false;
            s_ota.waiting_reconnect = false;
            s_ota.stage = stage;
            s_ota.progress = pct;
            s_ota.bytes_sent = sent;
            s_ota.total_bytes = total;
            s_ota.message = msg;
            s_ota.error = err;
        }
        s_ota_in_progress.store(false, std::memory_order_release);
        if (!auto_remote_ver.empty()) {
            const bool succeeded = skipped_not_newer || (strcmp(stage, "complete") == 0);
            auto_updater_on_relay_ota_result(relay_id, auto_remote_ver, succeeded, skipped_not_newer);
        }
        relay_link_emit_status_ws();
        vTaskDelete(nullptr);
    };

    power_mgr_request_active(60000U);

    // Phase 1: Cloud HTTPS download into PSRAM (closes TLS before BLE starts!)
    if (!image_buf) {
        ota_set_progress("downloading", 1, 0, 0, "Downloading relay firmware...");
        std::string dl_err;
        if (!ota_download_to_psram(dl_url, &image_buf, &image_len, &dl_err)) {
            ESP_LOGW(TAG, "Relay %s cloud OTA download failed: %s", relay_id.c_str(), dl_err.c_str());
            finish_task("error", 0, 0, 0, "Download failed", dl_err);
            return;
        }
        ESP_LOGI(TAG, "Downloaded relay firmware (%zu B) from %s", image_len, dl_url.c_str());
    }

    // Phase 2: Validate ESP-IDF image header & compute full SHA-256
    ota_set_progress("validating", is_cloud ? 16 : 2, 0, static_cast<uint32_t>(image_len),
                     "Validating firmware image...");
    const uint16_t expected_chip_id = relay_hw_type_to_chip_id(hw_type);
    RelayEspImageInfo img_info = {};
    if (!relay_inspect_esp_image(image_buf, image_len, img_info) ||
        !relay_is_valid_relay_image(img_info, expected_chip_id)) {
        char ebuf[128];
        snprintf(ebuf, sizeof(ebuf), "Invalid relay firmware image (project='%s', chip=0x%04X, expected=0x%04X)",
                 img_info.project_name[0] ? img_info.project_name : "invalid",
                 (unsigned)img_info.chip_id, (unsigned)expected_chip_id);
        ESP_LOGW(TAG, "Relay %s OTA rejected: %s", relay_id.c_str(), ebuf);
        finish_task("error", 0, 0, static_cast<uint32_t>(image_len), "Validation failed", ebuf);
        return;
    }

    // Autonomous relay OTA loop-guard: never flash over BLE if the cloud binary's embedded
    // PROJECT_VER is not strictly newer than the relay's currently running firmware.
    if (!require_newer_than_fw.empty() &&
        !auto_updater_is_version_newer(img_info.version, require_newer_than_fw)) {
        ESP_LOGI(TAG, "Auto relay OTA skipped for %s: cloud binary (%s) is not newer than installed (%s)",
                 relay_id.c_str(), img_info.version, require_newer_than_fw.c_str());
        finish_task("idle", 0, 0, 0, "", "", /*skipped_not_newer=*/true);
        return;
    }

    uint8_t sha256[32] = {0};
    if (!compute_sha256_buffer(image_buf, image_len, sha256)) {
        finish_task("error", 0, 0, static_cast<uint32_t>(image_len), "Hash failed", "SHA-256 calculation failed");
        return;
    }

    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_ota.target_version = img_info.version[0] ? img_info.version : "unknown";
    }
    ESP_LOGI(TAG, "Starting BLE OTA to relay %s: %zu B, target_ver=%s, chip=0x%04X",
             relay_id.c_str(), image_len, img_info.version, (unsigned)img_info.chip_id);

    // Phase 3: Promote BLE link to fast parameters (15-30 ms, latency 0) & send OTA_BEGIN
    uint16_t handle = ota_get_ready_handle(relay_id);
    if (handle == BLE_HS_CONN_HANDLE_NONE) {
        finish_task("error", 0, 0, static_cast<uint32_t>(image_len), "Relay offline",
                    "Relay disconnected or does not support BLE OTA");
        return;
    }

    relay_link_promote_fast(relay_id, 1500U);
    promoted_fast = true;

    handle = ota_get_ready_handle(relay_id);
    if (handle == BLE_HS_CONN_HANDLE_NONE) {
        finish_task("error", 0, 0, static_cast<uint32_t>(image_len), "Relay offline",
                    "Relay disconnected before OTA start");
        return;
    }

    const uint16_t mtu = ble_gatt_srv_get_relay_mtu(handle);
    size_t chunk_len = (mtu > (3U + RELAY_OTA_DATA_HDR_LEN))
        ? static_cast<size_t>(mtu - 3U - RELAY_OTA_DATA_HDR_LEN)
        : 16U;
    if (chunk_len > RELAY_OTA_MAX_DATA_CHUNK) chunk_len = RELAY_OTA_MAX_DATA_CHUNK;
    if (chunk_len < 16U) chunk_len = 16U;

    RelayOtaBeginPayload beg = {};
    beg.proto_ver        = RELAY_OTA_PROTO_VER;
    beg.total_size       = static_cast<uint32_t>(image_len);
    beg.window_size      = RELAY_OTA_WINDOW_SIZE;
    beg.expected_chip_id = expected_chip_id;
    beg.flags            = 0;
    memcpy(beg.sha256, sha256, 32);

    uint8_t beg_pkt[RELAY_OTA_BEGIN_LEN];
    relay_encode_ota_begin(beg, beg_pkt, sizeof(beg_pkt));

    RelayOtaAckPayload ack = {};
    bool disconn = false;
    bool beg_ok = false;
    for (int attempt = 0; attempt < 2 && !beg_ok; ++attempt) {
        if (ota_arm_and_send_wait_ack(handle, beg_pkt, sizeof(beg_pkt), 5000U, &ack, &disconn)) {
            beg_ok = true;
            break;
        }
        if (disconn || ota_is_abort_requested()) break;
    }
    if (!beg_ok) {
        finish_task("error", 0, 0, static_cast<uint32_t>(image_len), "Start failed",
                    disconn ? "Relay disconnected during OTA start" : "Relay did not acknowledge OTA_BEGIN");
        return;
    }
    if (ack.status != RelayOtaStatus::OK) {
        finish_task("error", 0, 0, static_cast<uint32_t>(image_len), "Relay rejected update",
                    std::string("Relay rejected OTA_BEGIN: ") + relay_ota_status_to_str(ack.status));
        return;
    }

    uint16_t win_size = ack.max_window;
    if (win_size < RELAY_ESP_IMAGE_HDR_MIN_LEN || win_size > RELAY_OTA_WINDOW_SIZE) {
        win_size = RELAY_OTA_WINDOW_SIZE;
    }

    // Phase 4: Stream 4 KB windows with per-window CRC-32 & stop-and-wait ACK
    const int base_pct = is_cloud ? 18 : 4;
    const int span_pct = 94 - base_pct;
    ota_set_progress("transferring", base_pct, 0, static_cast<uint32_t>(image_len),
                     "Transferring firmware over BLE...");

    uint32_t offset = 0;
    uint8_t  win_seq = 0;
    int      win_retries = 0;
    uint32_t last_active_refresh_ms = now_ms();
    uint32_t last_ws_emit_ms = now_ms();
    int      last_ws_pct = base_pct;
    uint8_t  data_pkt[RELAY_OTA_DATA_HDR_LEN + RELAY_OTA_MAX_DATA_CHUNK];

    while (offset < image_len) {
        if (ota_is_abort_requested()) {
            uint8_t ab[RELAY_OTA_ABORT_LEN];
            relay_encode_ota_abort(1, ab, sizeof(ab));
            ble_gatt_srv_send_relay_ota(handle, ab, sizeof(ab));
            finish_task("error", 0, offset, static_cast<uint32_t>(image_len), "Cancelled", "Update cancelled by user");
            return;
        }

        const uint32_t ts = now_ms();
        if ((ts - last_active_refresh_ms) >= 10000U) {
            last_active_refresh_ms = ts;
            power_mgr_request_active(60000U);
        }

        const uint16_t win_len = static_cast<uint16_t>(
            std::min<size_t>(win_size, image_len - offset));
        const uint32_t win_crc = relay_crc32(image_buf + offset, win_len);

        bool send_failed = false;
        size_t sent_in_win = 0;
        size_t pkt_idx = 0;
        while (sent_in_win < win_len) {
            const size_t take = std::min<size_t>(chunk_len, win_len - sent_in_win);
            const size_t plen = relay_encode_ota_data(
                win_seq, offset + static_cast<uint32_t>(sent_in_win),
                image_buf + offset + sent_in_win, take,
                data_pkt, sizeof(data_pkt));
            if (plen == 0 || !ble_gatt_srv_send_relay_ota(handle, data_pkt, plen)) {
                send_failed = true;
                break;
            }
            sent_in_win += take;
            ++pkt_idx;
            if (win_retries > 0) {
                if ((pkt_idx % 2U) == 0U) vTaskDelay(pdMS_TO_TICKS(10));
            } else if ((pkt_idx % 4U) == 0U) {
                vTaskDelay(pdMS_TO_TICKS(5));
            }
        }

        if (send_failed) {
            if (ota_get_ready_handle(relay_id) == BLE_HS_CONN_HANDLE_NONE) {
                finish_task("error", 0, offset, static_cast<uint32_t>(image_len),
                            "Connection lost", "BLE link dropped during firmware transfer");
                return;
            }
            if (++win_retries > kMaxWindowRetries) {
                finish_task("error", 0, offset, static_cast<uint32_t>(image_len),
                            "Transfer failed", "BLE transmit stalled repeatedly");
                return;
            }
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }

        RelayOtaCommitPayload com = {};
        com.win_seq    = win_seq;
        com.win_offset = offset;
        com.win_len    = win_len;
        com.win_crc32  = win_crc;
        uint8_t com_pkt[RELAY_OTA_COMMIT_LEN];
        relay_encode_ota_commit(com, com_pkt, sizeof(com_pkt));

        ack = {};
        disconn = false;
        if (!ota_arm_and_send_wait_ack(handle, com_pkt, sizeof(com_pkt), kAckTimeoutMs, &ack, &disconn)) {
            if (disconn || ota_get_ready_handle(relay_id) == BLE_HS_CONN_HANDLE_NONE) {
                finish_task("error", 0, offset, static_cast<uint32_t>(image_len),
                            "Connection lost", "BLE link dropped while committing flash sector");
                return;
            }
            if (++win_retries > kMaxWindowRetries) {
                uint8_t ab[RELAY_OTA_ABORT_LEN];
                relay_encode_ota_abort(2, ab, sizeof(ab));
                ble_gatt_srv_send_relay_ota(handle, ab, sizeof(ab));
                finish_task("error", 0, offset, static_cast<uint32_t>(image_len),
                            "Transfer timed out", "Relay stopped acknowledging OTA windows");
                return;
            }
            ESP_LOGW(TAG, "Relay %s OTA window timeout at offset=%lu; retry %d/%d",
                     relay_id.c_str(), (unsigned long)offset, win_retries, kMaxWindowRetries);
            continue;
        }

        if (ack.status == RelayOtaStatus::OK) {
            offset = (ack.next_offset >= offset + win_len) ? ack.next_offset : (offset + win_len);
            if (offset > image_len) offset = static_cast<uint32_t>(image_len);
            ++win_seq;
            win_retries = 0;

            const int pct = base_pct + static_cast<int>(
                (static_cast<uint64_t>(offset) * static_cast<uint64_t>(span_pct)) / static_cast<uint64_t>(image_len));
            const uint32_t now = now_ms();
            const bool emit_now = (pct - last_ws_pct >= 3) || ((now - last_ws_emit_ms) >= 600U) || (offset >= image_len);
            if (emit_now) {
                last_ws_pct = pct;
                last_ws_emit_ms = now;
            }
            ota_set_progress("transferring", pct, offset, static_cast<uint32_t>(image_len),
                             "Transferring firmware over BLE...", "", emit_now);
        } else if (ack.status == RelayOtaStatus::NEED_RESEND) {
            if (ack.next_offset <= image_len) {
                offset = ack.next_offset;
            }
            ++win_seq;
            if (++win_retries > kMaxWindowRetries) {
                uint8_t ab[RELAY_OTA_ABORT_LEN];
                relay_encode_ota_abort(3, ab, sizeof(ab));
                ble_gatt_srv_send_relay_ota(handle, ab, sizeof(ab));
                finish_task("error", 0, offset, static_cast<uint32_t>(image_len),
                            "Transfer failed", "Too many CRC/packet retries");
                return;
            }
            ESP_LOGW(TAG, "Relay %s requested resend at offset=%lu (retry %d/%d)",
                     relay_id.c_str(), (unsigned long)offset, win_retries, kMaxWindowRetries);
        } else {
            finish_task("error", 0, offset, static_cast<uint32_t>(image_len),
                        "Relay flash error",
                        std::string("Relay error: ") + relay_ota_status_to_str(ack.status));
            return;
        }
    }

    // Phase 5: Send OTA_END, wait for SHA-256 verification + REBOOTING ACK
    ota_set_progress("verifying", 95, static_cast<uint32_t>(image_len), static_cast<uint32_t>(image_len),
                     "Verifying SHA-256 on relay...");

    RelayOtaEndPayload end_pl = {};
    end_pl.flags = RELAY_OTA_END_FLAG_REBOOT;
    end_pl.total_size = static_cast<uint32_t>(image_len);
    uint8_t end_pkt[RELAY_OTA_END_LEN];
    relay_encode_ota_end(end_pl, end_pkt, sizeof(end_pkt));

    ack = {};
    disconn = false;
    if (!ota_arm_and_send_wait_ack(handle, end_pkt, sizeof(end_pkt), kEndTimeoutMs, &ack, &disconn)) {
        finish_task("error", 95, static_cast<uint32_t>(image_len), static_cast<uint32_t>(image_len),
                    "Verification timed out",
                    disconn ? "Relay disconnected during verification" : "Relay did not confirm OTA_END");
        return;
    }
    if (ack.status != RelayOtaStatus::REBOOTING && ack.status != RelayOtaStatus::OK) {
        finish_task("error", 95, static_cast<uint32_t>(image_len), static_cast<uint32_t>(image_len),
                    "Verification failed",
                    std::string("Relay verification failed: ") + relay_ota_status_to_str(ack.status));
        return;
    }

    if (image_buf) {
        free(image_buf);
        image_buf = nullptr;
    }
    if (promoted_fast) {
        relay_link_release_fast(relay_id);
        promoted_fast = false;
    }

    xSemaphoreTake(s_ota_ack_sem, 0);
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_ota.waiting_reconnect = true;
        s_ota.reconnected = false;
        s_ota.reconnected_fw.clear();
    }
    ota_set_progress("rebooting", 98, static_cast<uint32_t>(image_len), static_cast<uint32_t>(image_len),
                     "Relay verified firmware and is rebooting...");

    const int64_t reconnect_deadline = esp_timer_get_time() + static_cast<int64_t>(kReconnectTimeoutMs) * 1000LL;
    bool reconnected = false;
    std::string new_fw;
    while (!s_shutting_down.load(std::memory_order_relaxed)) {
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            if (s_ota.reconnected) {
                reconnected = true;
                new_fw = s_ota.reconnected_fw;
                break;
            }
        }
        const int64_t rem_us = reconnect_deadline - esp_timer_get_time();
        if (rem_us <= 0) break;
        TickType_t wait_ticks = pdMS_TO_TICKS(static_cast<uint32_t>((rem_us + 999LL) / 1000LL));
        if (wait_ticks == 0) wait_ticks = 1;
        xSemaphoreTake(s_ota_ack_sem, wait_ticks);
    }

    if (reconnected) {
        ESP_LOGI(TAG, "Relay %s BLE OTA complete! Reconnected on fw=%s", relay_id.c_str(), new_fw.c_str());
        finish_task("complete", 100, static_cast<uint32_t>(image_len), static_cast<uint32_t>(image_len),
                    std::string("Updated to ") + (new_fw.empty() ? img_info.version : new_fw), "");
    } else {
        ESP_LOGI(TAG, "Relay %s BLE OTA flashed; waiting for reconnect", relay_id.c_str());
        finish_task("complete", 100, static_cast<uint32_t>(image_len), static_cast<uint32_t>(image_len),
                    "Firmware flashed; waiting for relay to reconnect", "");
    }
}

} // namespace

void relay_ota_mgr_init(void) {
    if (s_initialized.exchange(true)) return;
    s_shutting_down.store(false, std::memory_order_relaxed);
    if (!s_ota_ack_sem) {
        s_ota_ack_sem = xSemaphoreCreateBinary();
    }
}

void relay_ota_mgr_shutdown(void) {
    s_shutting_down.store(true, std::memory_order_relaxed);
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_ota.abort_requested = true;
        s_ota.disconnected = true;
    }
    if (s_ota_ack_sem) xSemaphoreGive(s_ota_ack_sem);
}

bool relay_ota_mgr_is_in_progress(const char* relay_id) {
    if (!s_ota_in_progress.load(std::memory_order_acquire)) {
        return false;
    }
    if (!relay_id || relay_id[0] == '\0') {
        return true;
    }
    const std::string norm = to_lower_hex(relay_id);
    std::lock_guard<std::mutex> lock(s_ota_mutex);
    return s_ota.in_progress && norm == s_ota.relay_id;
}

void relay_ota_mgr_on_ack(const std::string& relay_id, const RelayOtaAckPayload& ack) {
    bool signal = false;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (s_ota.waiting_ack && relay_id == s_ota.relay_id) {
            s_ota.last_ack = ack;
            s_ota.ack_received = true;
            signal = true;
        }
    }
    if (signal && s_ota_ack_sem) {
        xSemaphoreGive(s_ota_ack_sem);
    }
}

void relay_ota_mgr_on_disconnect(const std::string& relay_id) {
    bool signal = false;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (s_ota.waiting_ack && relay_id == s_ota.relay_id) {
            s_ota.disconnected = true;
            signal = true;
        }
    }
    if (signal && s_ota_ack_sem) {
        xSemaphoreGive(s_ota_ack_sem);
    }
}

void relay_ota_mgr_on_hello(const std::string& relay_id, const std::string& fw_version) {
    bool signal = false;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (s_ota.waiting_reconnect && relay_id == s_ota.relay_id) {
            s_ota.reconnected = true;
            s_ota.reconnected_fw = fw_version;
            signal = true;
        }
    }
    if (signal && s_ota_ack_sem) {
        xSemaphoreGive(s_ota_ack_sem);
    }
}

esp_err_t relay_ota_mgr_start_buffer(const std::string& relay_id,
                                     uint8_t* image_buf,
                                     size_t image_len,
                                     std::string* err_out) {
    auto fail = [&](esp_err_t code, const char* msg) {
        if (image_buf) free(image_buf);
        if (err_out) *err_out = msg;
        return code;
    };

    if (!image_buf || image_len < RELAY_OTA_MIN_IMAGE_SIZE || image_len > RELAY_OTA_MAX_IMAGE_SIZE) {
        return fail(ESP_ERR_INVALID_SIZE, "Invalid relay firmware file size");
    }
    if (!s_initialized.load(std::memory_order_acquire) || !s_ota_ack_sem) {
        return fail(ESP_ERR_INVALID_STATE, "Relay OTA manager not initialized");
    }
    if (api_is_ota_in_progress() || auto_updater_is_installing()) {
        return fail(ESP_ERR_INVALID_STATE, "Primary firmware update already in progress");
    }

    const std::string norm = to_lower_hex(relay_id);
    uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
    RelayHwType hw_type = RelayHwType::UNKNOWN;
    bool ota_sub = false;
    if (!relay_link_get_ota_target(norm, &handle, &hw_type, &ota_sub)) {
        return fail(ESP_ERR_INVALID_STATE, "Relay must be paired and online (ready) to update");
    }
    if (!ota_sub) {
        return fail(ESP_ERR_NOT_SUPPORTED, "Relay firmware does not support BLE OTA yet (flash once via USB)");
    }

    const uint16_t expected_chip = relay_hw_type_to_chip_id(hw_type);
    RelayEspImageInfo img_info = {};
    if (!relay_inspect_esp_image(image_buf, image_len, img_info) ||
        !relay_is_valid_relay_image(img_info, expected_chip)) {
        const char* want_target = relay_hw_type_to_target_str(hw_type);
        char msg[128];
        snprintf(msg, sizeof(msg), "Wrong firmware file: expected can-do-relay for %s",
                 (want_target && want_target[0]) ? want_target : "this relay");
        return fail(ESP_ERR_INVALID_ARG, msg);
    }

    const size_t internal_free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (internal_free < kMinInternalHeapForBufOta) {
        ESP_LOGE(TAG, "Low internal DRAM for relay OTA task (%zu B)", internal_free);
        return fail(ESP_ERR_NO_MEM, "Low internal memory; retry in a moment");
    }

    RelayOtaTaskArgs* args = new (std::nothrow) RelayOtaTaskArgs();
    if (!args) {
        return fail(ESP_ERR_NO_MEM, "Out of memory");
    }
    args->relay_id = norm;
    args->hw_type = hw_type;
    args->image_buf = image_buf;
    args->image_len = image_len;

    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (s_ota.in_progress) {
            delete args;
            return fail(ESP_ERR_INVALID_STATE, "Relay firmware update already in progress");
        }
        s_ota = {};
        s_ota.in_progress = true;
        memcpy(s_ota.relay_id, norm.c_str(), 12);
        s_ota.relay_id[12] = '\0';
        s_ota.stage = "validating";
        s_ota.progress = 1;
        s_ota.total_bytes = static_cast<uint32_t>(image_len);
        s_ota.target_version = img_info.version;
        s_ota.message = "Starting BLE firmware update...";
        s_ota_in_progress.store(true, std::memory_order_release);
    }

    if (xTaskCreate(relay_ota_task, "relay_ota", 6144, args, 2, nullptr) != pdPASS) {
        delete args;
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            s_ota.in_progress = false;
            s_ota.stage = "error";
            s_ota.error = "Failed to spawn relay OTA task";
            s_ota_in_progress.store(false, std::memory_order_release);
        }
        return fail(ESP_ERR_NO_MEM, "Failed to start relay OTA task");
    }

    relay_link_emit_status_ws();
    return ESP_OK;
}

esp_err_t relay_ota_mgr_start_cloud(const std::string& relay_id,
                                    const std::string& optional_url,
                                    std::string* err_out,
                                    const std::string& require_newer_than_fw,
                                    const std::string& auto_remote_version) {
    auto fail = [&](esp_err_t code, const char* msg) {
        if (err_out) *err_out = msg;
        return code;
    };

    if (!s_initialized.load(std::memory_order_acquire) || !s_ota_ack_sem) {
        return fail(ESP_ERR_INVALID_STATE, "Relay OTA manager not initialized");
    }
    if (api_is_ota_in_progress() || auto_updater_is_installing()) {
        return fail(ESP_ERR_INVALID_STATE, "Primary firmware update already in progress");
    }
    NetworkStatusInfo net = network_mgr_get_status();
    if (!net.sta_connected) {
        return fail(ESP_ERR_INVALID_STATE, "Wi-Fi internet connection required for cloud update");
    }

    const std::string norm = to_lower_hex(relay_id);
    uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
    RelayHwType hw_type = RelayHwType::UNKNOWN;
    bool ota_sub = false;
    if (!relay_link_get_ota_target(norm, &handle, &hw_type, &ota_sub)) {
        return fail(ESP_ERR_INVALID_STATE, "Relay must be paired and online (ready) to update");
    }
    if (!ota_sub) {
        return fail(ESP_ERR_NOT_SUPPORTED, "Relay firmware does not support BLE OTA yet (flash once via USB)");
    }

    std::string url = optional_url;
    if (url.empty()) {
        const char* target = relay_hw_type_to_target_str(hw_type);
        if (!target || target[0] == '\0') {
            return fail(ESP_ERR_NOT_SUPPORTED, "Unknown relay hardware target; upload a .bin file manually");
        }
        url = std::string(kRelayRawBaseUrl) + target + ".bin";
    } else {
        const bool valid_scheme =
            (url.rfind("https://", 0) == 0 && url.size() > 8) ||
            (url.rfind("http://", 0) == 0 && url.size() > 7);
        if (!valid_scheme) {
            return fail(ESP_ERR_INVALID_ARG, "Invalid download URL");
        }
    }

    const size_t internal_free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (internal_free < kMinInternalHeapForCloudOta) {
        ESP_LOGE(TAG, "Low internal DRAM for relay cloud OTA (%zu B < %zu B)",
                 internal_free, kMinInternalHeapForCloudOta);
        return fail(ESP_ERR_NO_MEM, "Low internal memory for HTTPS download; use manual .bin upload");
    }

    RelayOtaTaskArgs* args = new (std::nothrow) RelayOtaTaskArgs();
    if (!args) {
        return fail(ESP_ERR_NO_MEM, "Out of memory");
    }
    args->relay_id = norm;
    args->hw_type = hw_type;
    args->download_url = url;
    args->require_newer_than_fw = require_newer_than_fw;
    args->auto_remote_version = auto_remote_version;

    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (s_ota.in_progress) {
            delete args;
            return fail(ESP_ERR_INVALID_STATE, "Relay firmware update already in progress");
        }
        s_ota = {};
        s_ota.in_progress = true;
        memcpy(s_ota.relay_id, norm.c_str(), 12);
        s_ota.relay_id[12] = '\0';
        s_ota.stage = "downloading";
        s_ota.progress = 0;
        s_ota.message = "Downloading relay firmware...";
        s_ota_in_progress.store(true, std::memory_order_release);
    }

    if (xTaskCreate(relay_ota_task, "relay_ota", 10240, args, 2, nullptr) != pdPASS) {
        delete args;
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            s_ota.in_progress = false;
            s_ota.stage = "error";
            s_ota.error = "Failed to spawn relay OTA task";
            s_ota_in_progress.store(false, std::memory_order_release);
        }
        return fail(ESP_ERR_NO_MEM, "Failed to start relay cloud OTA task");
    }

    relay_link_emit_status_ws();
    return ESP_OK;
}

bool relay_ota_mgr_abort(void) {
    bool active = false;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (s_ota.in_progress) {
            s_ota.abort_requested = true;
            active = true;
        }
    }
    if (active && s_ota_ack_sem) {
        xSemaphoreGive(s_ota_ack_sem);
    }
    return active;
}

cJSON* relay_ota_mgr_build_status_json(void) {
    cJSON* obj = cJSON_CreateObject();
    if (!obj) return nullptr;
    std::lock_guard<std::mutex> lock(s_ota_mutex);
    cJSON_AddBoolToObject(obj, "in_progress", s_ota.in_progress);
    cJSON_AddStringToObject(obj, "relay_id", s_ota.relay_id);
    cJSON_AddStringToObject(obj, "stage", s_ota.stage.c_str());
    cJSON_AddNumberToObject(obj, "progress", s_ota.progress);
    cJSON_AddNumberToObject(obj, "bytes_sent", s_ota.bytes_sent);
    cJSON_AddNumberToObject(obj, "total_bytes", s_ota.total_bytes);
    cJSON_AddStringToObject(obj, "target_version", s_ota.target_version.c_str());
    cJSON_AddStringToObject(obj, "message", s_ota.message.c_str());
    cJSON_AddStringToObject(obj, "error", s_ota.error.c_str());
    return obj;
}

#else // !(CONFIG_BT_ENABLED && CONFIG_BT_NIMBLE_ROLE_PERIPHERAL)

void relay_ota_mgr_init(void) {}
void relay_ota_mgr_shutdown(void) {}
bool relay_ota_mgr_is_in_progress(const char*) { return false; }
void relay_ota_mgr_on_ack(const std::string&, const RelayOtaAckPayload&) {}
void relay_ota_mgr_on_disconnect(const std::string&) {}
void relay_ota_mgr_on_hello(const std::string&, const std::string&) {}
esp_err_t relay_ota_mgr_start_buffer(const std::string&, uint8_t* buf, size_t, std::string* err_out) {
    if (buf) free(buf);
    if (err_out) *err_out = "BLE disabled";
    return ESP_ERR_NOT_SUPPORTED;
}
esp_err_t relay_ota_mgr_start_cloud(const std::string&,
                                    const std::string&,
                                    std::string* err_out,
                                    const std::string&,
                                    const std::string&) {
    if (err_out) *err_out = "BLE disabled";
    return ESP_ERR_NOT_SUPPORTED;
}
bool relay_ota_mgr_abort(void) { return false; }
cJSON* relay_ota_mgr_build_status_json(void) {
    cJSON* obj = cJSON_CreateObject();
    if (obj) {
        cJSON_AddBoolToObject(obj, "in_progress", false);
        cJSON_AddStringToObject(obj, "relay_id", "");
        cJSON_AddStringToObject(obj, "stage", "idle");
        cJSON_AddNumberToObject(obj, "progress", 0);
        cJSON_AddNumberToObject(obj, "bytes_sent", 0);
        cJSON_AddNumberToObject(obj, "total_bytes", 0);
        cJSON_AddStringToObject(obj, "target_version", "");
        cJSON_AddStringToObject(obj, "message", "");
        cJSON_AddStringToObject(obj, "error", "");
    }
    return obj;
}

#endif
