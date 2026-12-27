#include "relay_ota.h"
#include "relay_ble.h"
#include "relay_board.h"
#include "relay_can_hal.h"
#include "relay_plan.h"
#include "relay_power.h"
#include "relay_proto.h"
#include "relay_rx_uds.h"

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "mbedtls/version.h"
#include "sdkconfig.h"

#if defined(MBEDTLS_MAJOR_VERSION) && (MBEDTLS_MAJOR_VERSION >= 4)
#include "psa/crypto.h"
#define RELAY_OTA_USE_PSA_HASH 1
#else
#include "mbedtls/sha256.h"
#define RELAY_OTA_USE_PSA_HASH 0
#endif

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <mutex>

static const char* TAG = "RELAY_OTA";

namespace {

static constexpr UBaseType_t OTA_CTRL_Q_LEN        = 8;
static constexpr size_t      OTA_CTRL_MAX_LEN      = 64;
static constexpr uint32_t    OTA_INACTIVITY_MS     = 20000U;
static constexpr uint32_t    OTA_REBOOT_DELAY_MS   = 250U;
static constexpr uint16_t    OTA_MIN_CAR_VBAT_MV   = 11800U;
static constexpr uint16_t    OTA_CAR_POWER_MIN_MV  = 5000U;

struct OtaCtrlItem {
    uint16_t len;
    uint8_t  data[OTA_CTRL_MAX_LEN];
};

static RelayOtaAckSendFn s_send_ack_fn = nullptr;
static std::mutex s_ota_mutex;

static StaticQueue_t s_ctrl_q_struct;
static uint8_t s_ctrl_q_storage[OTA_CTRL_Q_LEN * sizeof(OtaCtrlItem)];
static QueueHandle_t s_ctrl_q = nullptr;

// Shared state protected by s_ota_mutex (read/written by nimble_host for OTA_DATA)
static std::atomic<bool> s_active{false};
static bool     s_flushing = false;
static uint8_t* s_win_buf = nullptr;
static uint16_t s_win_cap = 0;
static uint32_t s_committed_offset = 0;
static uint16_t s_win_filled = 0;
static uint8_t  s_win_seq = 0;
static bool     s_win_started = false;
static uint32_t s_last_rx_ms = 0;

// Main-task-only OTA flash & hash state
static esp_ota_handle_t       s_ota_handle = 0;
static const esp_partition_t* s_ota_part = nullptr;
static uint32_t               s_total_size = 0;
static uint8_t                s_expected_sha256[32] = {0};
static bool                   s_hash_active = false;
static bool                   s_reboot_pending = false;
static uint32_t               s_reboot_at_ms = 0;

#if RELAY_OTA_USE_PSA_HASH
static psa_hash_operation_t s_hash_op = PSA_HASH_OPERATION_INIT;
#else
static mbedtls_sha256_context s_sha_ctx;
#endif

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static void hash_reset(void) {
    if (!s_hash_active) return;
#if RELAY_OTA_USE_PSA_HASH
    psa_hash_abort(&s_hash_op);
    s_hash_op = PSA_HASH_OPERATION_INIT;
#else
    mbedtls_sha256_free(&s_sha_ctx);
#endif
    s_hash_active = false;
}

static bool hash_begin(void) {
    hash_reset();
#if RELAY_OTA_USE_PSA_HASH
    s_hash_op = PSA_HASH_OPERATION_INIT;
    if (psa_hash_setup(&s_hash_op, PSA_ALG_SHA_256) != PSA_SUCCESS) {
        return false;
    }
#else
    mbedtls_sha256_init(&s_sha_ctx);
    if (mbedtls_sha256_starts(&s_sha_ctx, 0) != 0) {
        mbedtls_sha256_free(&s_sha_ctx);
        return false;
    }
#endif
    s_hash_active = true;
    return true;
}

static bool hash_update(const uint8_t* data, size_t len) {
    if (!s_hash_active) return false;
#if RELAY_OTA_USE_PSA_HASH
    return psa_hash_update(&s_hash_op, data, len) == PSA_SUCCESS;
#else
    return mbedtls_sha256_update(&s_sha_ctx, data, len) == 0;
#endif
}

static bool hash_finish(uint8_t out_hash[32]) {
    if (!s_hash_active) return false;
    bool ok = false;
#if RELAY_OTA_USE_PSA_HASH
    size_t out_len = 0;
    ok = (psa_hash_finish(&s_hash_op, out_hash, 32, &out_len) == PSA_SUCCESS && out_len == 32);
    s_hash_op = PSA_HASH_OPERATION_INIT;
#else
    ok = (mbedtls_sha256_finish(&s_sha_ctx, out_hash) == 0);
    mbedtls_sha256_free(&s_sha_ctx);
#endif
    s_hash_active = false;
    return ok;
}

static bool ct_equal_32(const uint8_t a[32], const uint8_t b[32]) {
    uint8_t diff = 0;
    for (int i = 0; i < 32; ++i) {
        diff |= static_cast<uint8_t>(a[i] ^ b[i]);
    }
    return diff == 0;
}

static void send_ack(RelayOtaStatus st, uint32_t next_offset, uint16_t max_win = RELAY_OTA_WINDOW_SIZE, uint16_t detail = 0) {
    if (!s_send_ack_fn) return;
    RelayOtaAckPayload ack = {};
    ack.status      = st;
    ack.next_offset = next_offset;
    ack.max_window  = max_win;
    ack.detail      = detail;
    uint8_t buf[RELAY_OTA_ACK_LEN];
    const size_t n = relay_encode_ota_ack(ack, buf, sizeof(buf));
    if (n > 0) {
        s_send_ack_fn(buf, n);
    }
}

static void cleanup_session(bool abort_ota_handle) {
    uint8_t* to_free = nullptr;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_active.store(false, std::memory_order_release);
        s_flushing = false;
        to_free = s_win_buf;
        s_win_buf = nullptr;
        s_win_cap = 0;
        s_committed_offset = 0;
        s_win_filled = 0;
        s_win_seq = 0;
        s_win_started = false;
        s_last_rx_ms = 0;
    }
    if (to_free) {
        free(to_free);
    }
    hash_reset();
    if (abort_ota_handle && s_ota_handle != 0) {
        esp_ota_abort(s_ota_handle);
    }
    s_ota_handle = 0;
    s_ota_part = nullptr;
    s_total_size = 0;
    memset(s_expected_sha256, 0, sizeof(s_expected_sha256));
    // Restore transceiver standby hint to normal power policy
    relay_can_hal_set_standby_hint(relay_power_is_standby());
}

static void handle_begin(const uint8_t* raw, size_t len) {
    RelayOtaBeginPayload beg = {};
    if (!relay_decode_ota_begin(raw, len, beg)) {
        send_ack(RelayOtaStatus::ERR_BAD_STATE, 0);
        return;
    }

    // Cancel any previous incomplete OTA session cleanly
    if (s_active.load(std::memory_order_acquire) || s_ota_handle != 0) {
        ESP_LOGW(TAG, "Replacing previous incomplete OTA session");
        cleanup_session(true);
    }
    s_reboot_pending = false;

    // 1. Battery safety guard on vehicle power (USB bench power reads 0 or < 5V and is allowed)
    const uint16_t vbat_mv = relay_power_get_vbat_mv();
    if (vbat_mv >= OTA_CAR_POWER_MIN_MV && vbat_mv < OTA_MIN_CAR_VBAT_MV) {
        ESP_LOGW(TAG, "OTA_BEGIN rejected: low 12V battery (%umV < %umV)",
                 (unsigned)vbat_mv, (unsigned)OTA_MIN_CAR_VBAT_MV);
        send_ack(RelayOtaStatus::ERR_LOW_VBAT, 0, RELAY_OTA_WINDOW_SIZE, vbat_mv);
        return;
    }

    // 2. Chip ID guard (blocks C3 <-> S3 cross-flashing immediately)
    if (beg.expected_chip_id != 0U && beg.expected_chip_id != RELAY_BOARD_CHIP_ID) {
        ESP_LOGW(TAG, "OTA_BEGIN rejected: chip_id mismatch (got 0x%04X, board 0x%04X)",
                 (unsigned)beg.expected_chip_id, (unsigned)RELAY_BOARD_CHIP_ID);
        send_ack(RelayOtaStatus::ERR_CHIP_MISMATCH, 0, RELAY_OTA_WINDOW_SIZE, RELAY_BOARD_CHIP_ID);
        return;
    }

    // 3. Partition & size bounds
    const esp_partition_t* next_part = esp_ota_get_next_update_partition(nullptr);
    if (!next_part) {
        ESP_LOGE(TAG, "OTA_BEGIN failed: no next OTA partition");
        send_ack(RelayOtaStatus::ERR_FLASH, 0);
        return;
    }
    if (beg.total_size < RELAY_OTA_MIN_IMAGE_SIZE ||
        beg.total_size > next_part->size ||
        beg.total_size > RELAY_OTA_MAX_IMAGE_SIZE) {
        ESP_LOGW(TAG, "OTA_BEGIN rejected: invalid image size %lu (part=%lu)",
                 (unsigned long)beg.total_size, (unsigned long)next_part->size);
        send_ack(RelayOtaStatus::ERR_TOO_LARGE, 0);
        return;
    }

    uint16_t win_cap = beg.window_size;
    if (win_cap == 0U || win_cap > RELAY_OTA_WINDOW_SIZE) {
        win_cap = RELAY_OTA_WINDOW_SIZE;
    }
    if (win_cap < RELAY_ESP_IMAGE_HDR_MIN_LEN) {
        win_cap = RELAY_OTA_WINDOW_SIZE;
    }

    // 4. Stop active CAN plans, UDS/RX, & put CAN transceivers into standby during flash update
    relay_plan_abort(RELAY_PLAN_ABORT_ANY);
    relay_rx_uds_on_ota_start();
    relay_can_hal_set_standby_hint(true);

    uint8_t* win_buf = static_cast<uint8_t*>(malloc(win_cap));
    if (!win_buf) {
        ESP_LOGE(TAG, "OTA_BEGIN failed: OOM allocating %uB staging buffer", (unsigned)win_cap);
        cleanup_session(false);
        send_ack(RelayOtaStatus::ERR_OOM, 0);
        return;
    }

    if (!hash_begin()) {
        free(win_buf);
        cleanup_session(false);
        send_ack(RelayOtaStatus::ERR_FLASH, 0);
        return;
    }

    esp_ota_handle_t handle = 0;
    esp_err_t err = esp_ota_begin(next_part, OTA_WITH_SEQUENTIAL_WRITES, &handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_begin(%s) failed: %s", next_part->label, esp_err_to_name(err));
        free(win_buf);
        cleanup_session(false);
        send_ack(RelayOtaStatus::ERR_FLASH, 0);
        return;
    }

    s_ota_handle = handle;
    s_ota_part = next_part;
    s_total_size = beg.total_size;
    memcpy(s_expected_sha256, beg.sha256, 32);

    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_win_buf = win_buf;
        s_win_cap = win_cap;
        s_committed_offset = 0;
        s_win_filled = 0;
        s_win_seq = 0;
        s_win_started = false;
        s_flushing = false;
        s_last_rx_ms = now_ms();
        s_active.store(true, std::memory_order_release);
    }

    ESP_LOGI(TAG, "BLE OTA started: part=%s size=%lu B window=%u B",
             next_part->label, (unsigned long)s_total_size, (unsigned)win_cap);
    send_ack(RelayOtaStatus::OK, 0, win_cap, 0);
}

static void handle_commit(const uint8_t* raw, size_t len) {
    RelayOtaCommitPayload c = {};
    if (!relay_decode_ota_commit(raw, len, c)) {
        send_ack(RelayOtaStatus::ERR_BAD_STATE, s_committed_offset);
        return;
    }

    uint32_t committed = 0;
    uint16_t win_cap = RELAY_OTA_WINDOW_SIZE;
    bool already_committed = false;
    bool need_resend = false;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (!s_active.load(std::memory_order_acquire) || !s_win_buf) {
            send_ack(RelayOtaStatus::ERR_BAD_STATE, 0);
            return;
        }
        s_last_rx_ms = now_ms();
        committed = s_committed_offset;
        win_cap = s_win_cap;

        // Idempotent ACK if S3 retransmitted a window we already committed
        if (c.win_offset < committed && (c.win_offset + c.win_len) <= committed) {
            s_win_filled = 0;
            s_win_started = false;
            already_committed = true;
        } else if (c.win_offset != committed ||
                   c.win_len == 0U ||
                   c.win_len > s_win_cap ||
                   (c.win_offset + c.win_len) > s_total_size ||
                   !s_win_started ||
                   s_win_seq != c.win_seq ||
                   s_win_filled != c.win_len) {
            s_win_filled = 0;
            s_win_started = false;
            need_resend = true;
        } else {
            s_flushing = true;
        }
    }

    if (already_committed) {
        send_ack(RelayOtaStatus::OK, committed, win_cap, c.win_seq);
        return;
    }
    if (need_resend) {
        ESP_LOGW(TAG, "OTA window incomplete at offset=%lu (want_len=%u, seq=%u); requesting resend",
                 (unsigned long)committed, (unsigned)c.win_len, (unsigned)c.win_seq);
        send_ack(RelayOtaStatus::NEED_RESEND, committed, win_cap, c.win_seq);
        return;
    }

    // s_flushing == true: nimble_host will not touch s_win_buf until we clear s_flushing
    const uint32_t actual_crc = relay_crc32(s_win_buf, c.win_len);
    if (actual_crc != c.win_crc32) {
        ESP_LOGW(TAG, "OTA window CRC mismatch at offset=%lu (got 0x%08lX, want 0x%08lX)",
                 (unsigned long)committed, (unsigned long)actual_crc, (unsigned long)c.win_crc32);
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            s_win_filled = 0;
            s_win_started = false;
            s_flushing = false;
        }
        send_ack(RelayOtaStatus::NEED_RESEND, committed, win_cap, c.win_seq);
        return;
    }

    // Window 0 check: validate ESP-IDF image magic, chip_id, and project_name == "can-do-relay"
    if (committed == 0U) {
        RelayEspImageInfo img = {};
        if (!relay_inspect_esp_image(s_win_buf, c.win_len, img) ||
            !relay_is_valid_relay_image(img, RELAY_BOARD_CHIP_ID)) {
            ESP_LOGE(TAG, "OTA rejected: invalid relay firmware header (chip=0x%04X proj='%s')",
                     (unsigned)img.chip_id, img.project_name);
            cleanup_session(true);
            send_ack(RelayOtaStatus::ERR_CHIP_MISMATCH, 0, win_cap, img.chip_id);
            return;
        }
        ESP_LOGI(TAG, "Verified OTA image header: project='%s' version='%s' chip=0x%04X",
                 img.project_name, img.version, (unsigned)img.chip_id);
    }

    esp_err_t werr = esp_ota_write(s_ota_handle, s_win_buf, c.win_len);
    if (werr != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_write(offset=%lu, len=%u) failed: %s",
                 (unsigned long)committed, (unsigned)c.win_len, esp_err_to_name(werr));
        cleanup_session(true);
        send_ack(RelayOtaStatus::ERR_FLASH, committed, win_cap, c.win_seq);
        return;
    }

    if (!hash_update(s_win_buf, c.win_len)) {
        ESP_LOGE(TAG, "SHA-256 update failed at offset=%lu", (unsigned long)committed);
        cleanup_session(true);
        send_ack(RelayOtaStatus::ERR_FLASH, committed, win_cap, c.win_seq);
        return;
    }

    const uint32_t next_off = committed + c.win_len;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        s_committed_offset = next_off;
        s_win_filled = 0;
        s_win_started = false;
        s_flushing = false;
    }
    send_ack(RelayOtaStatus::OK, next_off, win_cap, c.win_seq);
}

static void handle_end(const uint8_t* raw, size_t len) {
    RelayOtaEndPayload end = {};
    if (!relay_decode_ota_end(raw, len, end)) {
        send_ack(RelayOtaStatus::ERR_BAD_STATE, 0);
        return;
    }

    uint32_t committed = 0;
    {
        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (!s_active.load(std::memory_order_acquire) || s_ota_handle == 0 || !s_ota_part) {
            send_ack(RelayOtaStatus::ERR_BAD_STATE, 0);
            return;
        }
        committed = s_committed_offset;
    }

    if (committed != s_total_size || end.total_size != s_total_size) {
        ESP_LOGW(TAG, "OTA_END size mismatch: committed=%lu expected=%lu",
                 (unsigned long)committed, (unsigned long)s_total_size);
        send_ack(RelayOtaStatus::NEED_RESEND, committed);
        return;
    }

    uint8_t actual_sha[32] = {0};
    if (!hash_finish(actual_sha) || !ct_equal_32(actual_sha, s_expected_sha256)) {
        ESP_LOGE(TAG, "OTA_END SHA-256 verification FAILED; aborting update");
        cleanup_session(true);
        send_ack(RelayOtaStatus::ERR_SHA256, 0);
        return;
    }

    esp_err_t err = esp_ota_end(s_ota_handle);
    s_ota_handle = 0; // esp_ota_end() always frees handle
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_end failed: %s", esp_err_to_name(err));
        cleanup_session(false);
        send_ack(RelayOtaStatus::ERR_FLASH, 0);
        return;
    }

    const esp_partition_t* boot_part = s_ota_part;
    err = esp_ota_set_boot_partition(boot_part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_set_boot_partition(%s) failed: %s",
                 boot_part->label, esp_err_to_name(err));
        cleanup_session(false);
        send_ack(RelayOtaStatus::ERR_FLASH, 0);
        return;
    }

    ESP_LOGI(TAG, "BLE OTA verified (%lu B, SHA-256 OK). Boot partition set to '%s'. Rebooting...",
             (unsigned long)committed, boot_part->label);
    cleanup_session(false);
    send_ack(RelayOtaStatus::REBOOTING, committed);

    if ((end.flags & RELAY_OTA_END_FLAG_REBOOT) != 0U) {
        s_reboot_pending = true;
        s_reboot_at_ms = now_ms() + OTA_REBOOT_DELAY_MS;
    }
}

static void handle_abort(const uint8_t* raw, size_t len) {
    uint8_t reason = 0;
    relay_decode_ota_abort(raw, len, reason);
    ESP_LOGW(TAG, "BLE OTA aborted by primary (reason=%u)", (unsigned)reason);
    s_reboot_pending = false;
    cleanup_session(true);
    send_ack(RelayOtaStatus::ABORTED, 0, RELAY_OTA_WINDOW_SIZE, reason);
}

} // namespace

void relay_ota_init(RelayOtaAckSendFn send_fn) {
    s_send_ack_fn = send_fn;
    if (!s_ctrl_q) {
        s_ctrl_q = xQueueCreateStatic(OTA_CTRL_Q_LEN, sizeof(OtaCtrlItem),
                                      s_ctrl_q_storage, &s_ctrl_q_struct);
    }
}

void relay_ota_on_rx(const uint8_t* data, size_t len) {
    if (!data || len == 0) return;
    const RelayOtaOp op = static_cast<RelayOtaOp>(data[0]);

    // Fast path: OTA_DATA copies directly into RAM staging buffer on nimble_host
    // (zero flash I/O, zero blocking, zero queue overflow risk)
    if (op == RelayOtaOp::DATA) {
        RelayOtaDataView v = {};
        if (!relay_decode_ota_data(data, len, v)) return;

        std::lock_guard<std::mutex> lock(s_ota_mutex);
        if (!s_active.load(std::memory_order_acquire) || s_flushing || !s_win_buf) {
            return;
        }
        s_last_rx_ms = now_ms();

        if (v.offset == s_committed_offset && v.data_len <= s_win_cap) {
            // Start (or clean retry) of the current window
            memcpy(s_win_buf, v.data, v.data_len);
            s_win_filled = static_cast<uint16_t>(v.data_len);
            s_win_seq = v.win_seq;
            s_win_started = true;
        } else if (s_win_started &&
                   v.win_seq == s_win_seq &&
                   v.offset == (s_committed_offset + s_win_filled) &&
                   (static_cast<size_t>(s_win_filled) + v.data_len) <= s_win_cap) {
            memcpy(s_win_buf + s_win_filled, v.data, v.data_len);
            s_win_filled = static_cast<uint16_t>(s_win_filled + v.data_len);
        }
        return;
    }

    // Control path: BEGIN / COMMIT / END / ABORT offloaded to main loop
    if (!s_ctrl_q || len > OTA_CTRL_MAX_LEN) return;
    OtaCtrlItem item = {};
    item.len = static_cast<uint16_t>(len);
    memcpy(item.data, data, len);
    if (xQueueSend(s_ctrl_q, &item, 0) == pdTRUE) {
        relay_ble_wake();
    }
}

void relay_ota_tick(void) {
    if (s_ctrl_q) {
        OtaCtrlItem item = {};
        while (xQueueReceive(s_ctrl_q, &item, 0) == pdTRUE) {
            if (item.len == 0) continue;
            const RelayOtaOp op = static_cast<RelayOtaOp>(item.data[0]);
            switch (op) {
                case RelayOtaOp::BEGIN:  handle_begin(item.data, item.len); break;
                case RelayOtaOp::COMMIT: handle_commit(item.data, item.len); break;
                case RelayOtaOp::END:    handle_end(item.data, item.len); break;
                case RelayOtaOp::ABORT:  handle_abort(item.data, item.len); break;
                default: break;
            }
        }
    }

    if (s_active.load(std::memory_order_acquire)) {
        uint32_t last_ms = 0;
        {
            std::lock_guard<std::mutex> lock(s_ota_mutex);
            last_ms = s_last_rx_ms;
        }
        if (last_ms != 0 && (now_ms() - last_ms) >= OTA_INACTIVITY_MS) {
            ESP_LOGW(TAG, "BLE OTA timed out after %ums of inactivity; aborting", (unsigned)OTA_INACTIVITY_MS);
            cleanup_session(true);
            send_ack(RelayOtaStatus::ABORTED, 0);
        }
    }

    if (s_reboot_pending && static_cast<int32_t>(now_ms() - s_reboot_at_ms) >= 0) {
        s_reboot_pending = false;
        ESP_LOGI(TAG, "Restarting into newly flashed relay firmware...");
        vTaskDelay(pdMS_TO_TICKS(50));
        esp_restart();
    }
}

void relay_ota_on_disconnect(void) {
    if (s_ctrl_q) {
        xQueueReset(s_ctrl_q);
    }
    if (s_active.load(std::memory_order_acquire) || s_ota_handle != 0) {
        ESP_LOGW(TAG, "BLE link dropped during OTA; aborting partial flash safely");
        cleanup_session(true);
    }
    // Note: if s_reboot_pending is already true (OTA_END succeeded and primary closed link),
    // keep s_reboot_pending so the relay still reboots into the new partition!
}

bool relay_ota_is_active(void) {
    return s_active.load(std::memory_order_acquire) || s_reboot_pending;
}

bool relay_ota_has_pending_work(void) {
    if (s_reboot_pending && static_cast<int32_t>(now_ms() - s_reboot_at_ms) >= 0) {
        return true;
    }
    return s_ctrl_q && uxQueueMessagesWaiting(s_ctrl_q) > 0;
}
