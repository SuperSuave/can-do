#include "auto_updater.h"

#include "api.h"
#include "can_engine.h"
#include "gvret_server.h"
#include "network_mgr.h"
#include "parser.h"
#include "power_mgr.h"
#include "relay_link.h"
#include "timezone_mgr.h"
#include "uds_engine.h"
#include "vbat_sensor.h"

#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_sntp.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <dirent.h>
#include <mutex>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <unordered_set>
#include <vector>

static const char* TAG = "AUTO_UPD";

static constexpr const char* kVersionUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/firmware/version.txt";
static constexpr const char* kFrontendManifestUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/firmware/data/www/frontend_manifest.json";
static constexpr const char* kFrontendAssetsBaseUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/firmware/data/www";
static constexpr const char* kCatalogUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/catalog/can_do_catalog.json";

#if defined(CAN_DO_BOARD_DEVKIT)
static constexpr const char* kTargetName = "esp32s3-devkit";
static constexpr const char* kFirmwareBinUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/firmware/can-do-esp32s3-devkit.bin";
#else
static constexpr const char* kTargetName = "esp32s3";
static constexpr const char* kFirmwareBinUrl =
    "https://raw.githubusercontent.com/SuperSuave/can-do/main/firmware/can-do-esp32s3.bin";
#endif

static constexpr size_t kMinInternalHeapForTlsBytes = 49152; // 48 KB
static constexpr size_t kMaxManifestBytes = 64 * 1024;
static constexpr size_t kMaxCatalogDownloadBytes = 1280 * 1024; // 1.25 MB (PSRAM)
static constexpr size_t kMinFirmwareBytes = 100 * 1024;
static constexpr uint32_t kWorkerStackBytes = 10240;

static constexpr int64_t kBootSettleBeforeFirstCheckUs = 90LL * 1000000LL;         // 90s after STA IP
static constexpr int64_t kPeriodicCheckIntervalUs = 15LL * 60LL * 1000000LL;       // 15 minutes
static constexpr int kScheduleWindowMinutes = 120;                                 // 2-hour off-hours window
static constexpr int kMaxAutoInstallFailuresPerVersion = 3;
static constexpr int64_t kRelayAutoPostSuccessCooldownUs = 120LL * 1000000LL;      // Wait for relay reboot + HELLO

struct RelayAutoOtaTrack {
    std::string relay_id;
    std::string version;
    int         failures = 0;
    int64_t     next_retry_monotonic_us = 0;
    bool        skipped_not_newer = false;
};

struct RelayAutoSummary {
    bool                  any_outdated = false;
    bool                  has_runnable = false;
    RelayAutoOtaCandidate next_candidate{};
    std::string           relay_block_reason;
};

enum class UpdatePolicyMode {
    AUTO = 0,
    PROMPT,
    MANUAL
};

struct UpdaterConfig {
    UpdatePolicyMode policy = UpdatePolicyMode::PROMPT;
    AutoUpdateComponents components{};
    bool schedule_enabled = false;
    int schedule_hour = 3;
    int schedule_minute = 0;
};

struct UpdaterRuntimeState {
    std::string state = "idle";   // idle, checking, updating, rebooting, complete, error
    std::string stage = "idle";   // idle, checking, frontend, catalog, firmware, rebooting, complete, error
    int progress = 0;
    std::string message;
    std::string error;

    bool has_update = false;
    std::string remote_version;
    bool avail_frontend = false;
    bool avail_catalog = false;
    bool avail_firmware = false;

    int64_t last_check_epoch = 0;
    int64_t last_check_monotonic_us = 0;
    bool last_check_ok = false;
    std::string last_check_error;

    std::string last_failed_version;
    int consecutive_failures = 0;
    int64_t next_retry_monotonic_us = 0;
};

struct PsramBuffer {
    char* data = nullptr;
    size_t capacity = 0;

    explicit PsramBuffer(size_t sz) : capacity(sz) {
        if (sz > 0) {
            data = static_cast<char*>(heap_caps_malloc_prefer(
                sz, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
        }
    }
    ~PsramBuffer() {
        if (data) free(data);
    }
    PsramBuffer(const PsramBuffer&) = delete;
    PsramBuffer& operator=(const PsramBuffer&) = delete;
    explicit operator bool() const { return data != nullptr; }
};

struct FlashTransferScope {
    FlashTransferScope() { api_begin_flash_transfer(); }
    ~FlashTransferScope() { api_end_flash_transfer(); }
    FlashTransferScope(const FlashTransferScope&) = delete;
    FlashTransferScope& operator=(const FlashTransferScope&) = delete;
};

static std::mutex s_upd_mutex;
static UpdaterConfig s_cfg;
static UpdaterRuntimeState s_state;
static std::vector<RelayAutoOtaTrack> s_relay_tracks;
static std::atomic<bool> s_worker_running{false};
static std::atomic<bool> s_installing{false};
static int64_t s_sta_connected_since_us = 0;

static const char* policy_to_str(UpdatePolicyMode mode) {
    switch (mode) {
        case UpdatePolicyMode::AUTO: return "auto";
        case UpdatePolicyMode::MANUAL: return "manual";
        default: return "prompt";
    }
}

static std::string format_hhmm(int hour, int minute) {
    char buf[8];
    snprintf(buf, sizeof(buf), "%02d:%02d", hour, minute);
    return std::string(buf);
}

static std::string trim_string(const std::string& in) {
    size_t start = 0;
    while (start < in.size() && std::isspace(static_cast<unsigned char>(in[start]))) start++;
    size_t end = in.size();
    while (end > start && std::isspace(static_cast<unsigned char>(in[end - 1]))) end--;
    return in.substr(start, end - start);
}

static std::string strip_version_prefix(const std::string& raw) {
    std::string s = trim_string(raw);
    if (s.rfind("catalog-v", 0) == 0) {
        s = s.substr(9);
    } else if (!s.empty() && (s[0] == 'v' || s[0] == 'V')) {
        s = s.substr(1);
    }
    return trim_string(s);
}

static std::vector<std::string> split_version_tokens(const std::string& s) {
    std::vector<std::string> tokens;
    std::string cur;
    for (char c : s) {
        if (c == '.' || c == '-' || c == '+') {
            tokens.push_back(cur);
            cur.clear();
        } else {
            cur.push_back(c);
        }
    }
    tokens.push_back(cur);
    return tokens;
}

static bool is_all_digits(const std::string& s) {
    if (s.empty()) return false;
    for (char c : s) {
        if (!std::isdigit(static_cast<unsigned char>(c))) return false;
    }
    return true;
}

static int compare_natural_token(const std::string& a, const std::string& b) {
    size_t i = 0, j = 0;
    while (i < a.size() && j < b.size()) {
        bool da = std::isdigit(static_cast<unsigned char>(a[i])) != 0;
        bool db = std::isdigit(static_cast<unsigned char>(b[j])) != 0;
        if (da && db) {
            unsigned long long na = 0, nb = 0;
            while (i < a.size() && std::isdigit(static_cast<unsigned char>(a[i]))) {
                na = na * 10ULL + static_cast<unsigned long long>(a[i++] - '0');
            }
            while (j < b.size() && std::isdigit(static_cast<unsigned char>(b[j]))) {
                nb = nb * 10ULL + static_cast<unsigned long long>(b[j++] - '0');
            }
            if (na != nb) return (na > nb) ? 1 : -1;
        } else {
            unsigned char ca = static_cast<unsigned char>(std::tolower(static_cast<unsigned char>(a[i++])));
            unsigned char cb = static_cast<unsigned char>(std::tolower(static_cast<unsigned char>(b[j++])));
            if (ca != cb) return (ca > cb) ? 1 : -1;
        }
    }
    if (i < a.size()) return 1;
    if (j < b.size()) return -1;
    return 0;
}

bool auto_updater_is_version_newer(const std::string& remote, const std::string& current) {
    std::string r = strip_version_prefix(remote);
    std::string c = strip_version_prefix(current);
    if (r.empty()) return false;
    if (c.empty() || c == "unknown") return true;
    if (r == c) return false;

    auto rt = split_version_tokens(r);
    auto ct = split_version_tokens(c);
    size_t max_len = std::max(rt.size(), ct.size());

    for (size_t i = 0; i < max_len; ++i) {
        std::string a = (i < rt.size()) ? rt[i] : "";
        std::string b = (i < ct.size()) ? ct[i] : "";
        if (is_all_digits(a) && is_all_digits(b)) {
            long long na = std::strtoll(a.c_str(), nullptr, 10);
            long long nb = std::strtoll(b.c_str(), nullptr, 10);
            if (na != nb) return na > nb;
        } else {
            int cmp = compare_natural_token(a, b);
            if (cmp != 0) return cmp > 0;
        }
    }
    return false;
}

static std::string get_installed_firmware_version() {
    const esp_app_desc_t* desc = esp_app_get_description();
    if (desc && desc->version[0] != '\0') {
        return std::string(desc->version);
    }
    return "unknown";
}

static std::string get_installed_catalog_version() {
    std::string ver = parser_get_catalog_version();
    if (!ver.empty() && ver != "unknown") {
        return ver;
    }
    return "unknown";
}

static std::string get_installed_frontend_version() {
    FILE* f = fopen("/spiffs/www/frontend_manifest.json", "r");
    if (f) {
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (sz > 0 && sz <= static_cast<long>(kMaxManifestBytes)) {
            PsramBuffer buf(static_cast<size_t>(sz) + 1);
            if (buf) {
                size_t n = fread(buf.data, 1, static_cast<size_t>(sz), f);
                buf.data[n] = '\0';
                cJSON* root = cJSON_Parse(buf.data);
                if (root) {
                    cJSON* v = cJSON_GetObjectItem(root, "version");
                    std::string out;
                    if (cJSON_IsString(v) && v->valuestring && v->valuestring[0] != '\0') {
                        out = v->valuestring;
                    }
                    cJSON_Delete(root);
                    if (!out.empty()) {
                        fclose(f);
                        return out;
                    }
                }
            }
        }
        fclose(f);
    }
    // Fallback to firmware version if frontend manifest isn't on LittleFS yet
    return get_installed_firmware_version();
}

static bool is_time_synced() {
    time_t now = time(nullptr);
    return (sntp_get_sync_status() == SNTP_SYNC_STATUS_COMPLETED) || (now >= 1704067200);
}

static bool is_in_schedule_window(int sched_hour, int sched_minute) {
    if (!is_time_synced()) return false;
    time_t now = time(nullptr);
    struct tm local_tm = {};
    localtime_r(&now, &local_tm);
    int now_min = local_tm.tm_hour * 60 + local_tm.tm_min;
    int start_min = sched_hour * 60 + sched_minute;
    int delta = (now_min - start_min + 1440) % 1440;
    return delta >= 0 && delta < kScheduleWindowMinutes;
}

static bool is_vehicle_driving() {
    // 1. Cluster road speed (0x1AC D1 km/h)
    uint8_t frame[8] = {};
    if (get_cached_can_frame(0x1AC, frame, nullptr, CAN_BUS_0, true)) {
        if (frame[0] > 0) return true;
    }
    // 2. Active gear (0x036 VCU_01_10ms_1 D5, mask 0x0F: 0x00=P, 0x05=D, 0x06=N, 0x07=R)
    if (get_cached_can_frame(0x036, frame, nullptr, CAN_BUS_0, true)) {
        uint8_t gear = frame[4] & 0x0F;
        if (gear == 0x05 || gear == 0x07) return true;
    }
    return false;
}

static bool is_vbat_safe_for_auto_flash(float* out_vbat = nullptr) {
    bool fresh = vbat_sensor_is_fresh();
    float vbat = vbat_sensor_get_last();
    if (out_vbat) *out_vbat = vbat;
    // USB bench power reads < 5.0V (or not fresh): allow bench testing
    if (!fresh || vbat < 5.0f) return true;
    float cutoff = power_mgr_get_low_vbat_cutoff();
    float min_safe = std::max(12.0f, cutoff > 0.0f ? (cutoff + 0.5f) : 12.0f);
    return vbat >= min_safe;
}

static bool has_selected_component_update(const UpdaterConfig& cfg, const UpdaterRuntimeState& st) {
    if (!st.has_update || st.remote_version.empty()) return false;
    return (cfg.components.frontend && st.avail_frontend) ||
           (cfg.components.catalog && st.avail_catalog) ||
           (cfg.components.firmware && st.avail_firmware);
}

// Inspect paired relays outside s_upd_mutex (zero nested locks with s_relay_mutex),
// then filter against per-relay backoff/skip tracking under s_upd_mutex.
static RelayAutoSummary inspect_relay_auto_summary(const std::string& remote_version) {
    RelayAutoSummary out{};
    if (remote_version.empty()) return out;

    std::vector<RelayAutoOtaCandidate> candidates;
    if (!relay_link_get_ota_candidates(remote_version, &candidates) || candidates.empty()) {
        return out;
    }

    const int64_t now_us = esp_timer_get_time();
    bool saw_offline = false;
    bool saw_low_vbat = false;
    bool saw_backoff = false;
    bool saw_max_retries = false;

    std::lock_guard<std::mutex> lock(s_upd_mutex);
    for (const auto& c : candidates) {
        const RelayAutoOtaTrack* tr = nullptr;
        for (const auto& t : s_relay_tracks) {
            if (t.relay_id == c.relay_id && t.version == remote_version) {
                tr = &t;
                break;
            }
        }
        if (tr && tr->skipped_not_newer) {
            // Cloud binary for this release isn't newer than this relay's installed fw.
            continue;
        }
        out.any_outdated = true;
        if (!c.ready) {
            saw_offline = true;
            continue;
        }
        if (!c.vbat_ok) {
            saw_low_vbat = true;
            continue;
        }
        if (tr) {
            if (tr->failures >= kMaxAutoInstallFailuresPerVersion) {
                saw_max_retries = true;
                continue;
            }
            if (now_us < tr->next_retry_monotonic_us) {
                saw_backoff = true;
                continue;
            }
        }
        if (!out.has_runnable) {
            out.has_runnable = true;
            out.next_candidate = c;
        }
    }

    if (!out.has_runnable && out.any_outdated) {
        if (saw_low_vbat) out.relay_block_reason = "relay_low_vbat";
        else if (saw_offline) out.relay_block_reason = "relay_offline";
        else if (saw_backoff) out.relay_block_reason = "backoff_active";
        else if (saw_max_retries) out.relay_block_reason = "max_retries_reached";
    }
    return out;
}

/**
 * Evaluate shared vehicle, power, network, and schedule safety gates for autonomous updates.
 * Returns "" when all shared gates pass.
 */
static std::string evaluate_shared_auto_safety_gates(const UpdaterConfig& cfg) {
    if (cfg.policy != UpdatePolicyMode::AUTO) return "policy_not_auto";
    if (api_is_ota_in_progress() || relay_link_is_ota_in_progress() || power_mgr_is_restarting()) return "ota_busy";

    NetworkStatusInfo net = network_mgr_get_status();
    if (!net.sta_connected || net.switching) return "wifi_disconnected";

    if (gvret_get_client_count() > 0) return "gvret_active";
    if (is_vehicle_driving()) return "vehicle_driving";
    if (vbat_sensor_has_car_on_sense() && vbat_sensor_get_car_on_volts() >= 8.0f) return "ignition_on";
    if (uds_engine_is_vehicle_awake()) return "vehicle_awake";
    if (!is_vbat_safe_for_auto_flash()) return "low_vbat";

    if (cfg.schedule_enabled) {
        if (!is_time_synced()) return "time_unsynced";
        if (!is_in_schedule_window(cfg.schedule_hour, cfg.schedule_minute)) return "outside_schedule_window";
    }

    size_t internal_free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (internal_free < kMinInternalHeapForTlsBytes) return "low_heap";

    return "";
}

/**
 * Evaluate why an autonomous install (primary or paired BLE relay) would currently be blocked.
 * Returns "" when all safety and scheduling conditions are satisfied.
 */
static std::string evaluate_auto_install_block_reason(const UpdaterConfig& cfg,
                                                      const UpdaterRuntimeState& st,
                                                      const RelayAutoSummary* relay_summary = nullptr) {
    if (cfg.policy != UpdatePolicyMode::AUTO) return "policy_not_auto";

    const bool has_primary = has_selected_component_update(cfg, st);
    const bool has_relay = cfg.components.relays && relay_summary && relay_summary->any_outdated;
    if (!has_primary && !has_relay) return "no_update";

    std::string shared = evaluate_shared_auto_safety_gates(cfg);
    if (!shared.empty()) return shared;

    if (has_primary) {
        int64_t now_us = esp_timer_get_time();
        if (!st.last_failed_version.empty() && st.last_failed_version == st.remote_version) {
            if (st.consecutive_failures >= kMaxAutoInstallFailuresPerVersion) {
                return "max_retries_reached";
            }
            if (now_us < st.next_retry_monotonic_us) {
                return "backoff_active";
            }
        }
        return "";
    }

    // Only relay updates are pending: check relay readiness/VBAT/backoff.
    if (!relay_summary->has_runnable) {
        return relay_summary->relay_block_reason.empty() ? "no_update" : relay_summary->relay_block_reason;
    }
    return "";
}

static void broadcast_update_status() {
    cJSON* root = auto_updater_build_status_json();
    if (!root) return;
    cJSON_AddStringToObject(root, "type", "update_status");
    char* rendered = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (rendered) {
        broadcast_ws_raw(rendered);
        free(rendered);
    }
}

static void set_progress(const char* state_str,
                         const char* stage_str,
                         int progress,
                         const std::string& message,
                         const std::string& error_str = "") {
    {
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        s_state.state = state_str;
        s_state.stage = stage_str;
        s_state.progress = progress;
        s_state.message = message;
        s_state.error = error_str;
    }
    broadcast_update_status();
}

static bool is_retryable_http_status(int status_code) {
    return status_code <= 0 ||
           status_code == 408 ||
           status_code == 429 ||
           status_code == 500 ||
           status_code == 502 ||
           status_code == 503 ||
           status_code == 504;
}

static bool is_immutable_hashed_asset(const std::string& name) {
    auto ends_with = [&](const char* suffix) {
        size_t slen = strlen(suffix);
        return name.size() > slen && name.compare(name.size() - slen, slen, suffix) == 0;
    };
    return ends_with(".js.gz") || ends_with(".css.gz");
}

// Open an HTTPS connection following up to 5 redirects, with exponential backoff on
// transient CDN/origin errors (e.g., raw.githubusercontent.com Fastly HTTP 503/429).
// On success returns an open esp_http_client_handle_t with status 200 and headers fetched.
static esp_http_client_handle_t http_open_get(const char* url,
                                              int64_t* out_content_length,
                                              std::string* err_out,
                                              bool bypass_cache = true) {
    static constexpr int kMaxAttempts = 4;
    static constexpr uint32_t kBackoffMs[kMaxAttempts - 1] = { 1000, 2000, 4000 };

    for (int attempt = 1; attempt <= kMaxAttempts; ++attempt) {
        esp_http_client_config_t config = {};
        config.url = url;
        config.crt_bundle_attach = esp_crt_bundle_attach;
        config.timeout_ms = 30000;
        config.buffer_size = 4096;
        config.buffer_size_tx = 2048;
        config.max_redirection_count = 5;
        config.keep_alive_enable = true;
        config.user_agent = "CAN-Do-ESP32S3";

        esp_http_client_handle_t client = esp_http_client_init(&config);
        if (!client) {
            if (err_out) *err_out = "HTTP client init failed";
            return nullptr;
        }
        if (bypass_cache) {
            esp_http_client_set_header(client, "Cache-Control", "no-cache");
        }

        esp_err_t err = esp_http_client_open(client, 0);
        if (err != ESP_OK) {
            esp_http_client_cleanup(client);
            if (err_out) *err_out = std::string("Connect failed: ") + esp_err_to_name(err);
            if (attempt < kMaxAttempts) {
                uint32_t wait_ms = kBackoffMs[attempt - 1];
                ESP_LOGW(TAG, "HTTPS connect failed (%s) for %s (attempt %d/%d, retrying in %lums)",
                         esp_err_to_name(err), url, attempt, kMaxAttempts, (unsigned long)wait_ms);
                vTaskDelay(pdMS_TO_TICKS(wait_ms));
                continue;
            }
            return nullptr;
        }

        int64_t content_len = esp_http_client_fetch_headers(client);
        int status_code = esp_http_client_get_status_code(client);

        int hops = 0;
        bool redirect_failed = false;
        while ((status_code == 301 || status_code == 302 || status_code == 307 || status_code == 308) && hops < 5) {
            hops++;
            if (esp_http_client_set_redirection(client) != ESP_OK) break;
            esp_http_client_close(client);
            err = esp_http_client_open(client, 0);
            if (err != ESP_OK) {
                if (err_out) *err_out = std::string("Redirect connect failed: ") + esp_err_to_name(err);
                redirect_failed = true;
                break;
            }
            content_len = esp_http_client_fetch_headers(client);
            status_code = esp_http_client_get_status_code(client);
        }

        if (!redirect_failed && status_code == 200) {
            if (out_content_length) *out_content_length = content_len;
            return client;
        }

        esp_http_client_close(client);
        esp_http_client_cleanup(client);

        if (!redirect_failed && err_out) {
            char buf[64];
            snprintf(buf, sizeof(buf), "HTTP %d", status_code);
            *err_out = buf;
        }

        if ((redirect_failed || is_retryable_http_status(status_code)) && attempt < kMaxAttempts) {
            uint32_t wait_ms = kBackoffMs[attempt - 1];
            ESP_LOGW(TAG, "Transient HTTP %d for %s (attempt %d/%d, retrying in %lums)",
                     status_code, url, attempt, kMaxAttempts, (unsigned long)wait_ms);
            vTaskDelay(pdMS_TO_TICKS(wait_ms));
            continue;
        }
        return nullptr;
    }
    return nullptr;
}

static bool http_download_to_psram(const char* url,
                                   size_t max_bytes,
                                   char** out_buf,
                                   size_t* out_len,
                                   std::string* err_out) {
    int64_t content_len = -1;
    esp_http_client_handle_t client = http_open_get(url, &content_len, err_out);
    if (!client) return false;

    if (content_len > 0 && static_cast<size_t>(content_len) > max_bytes) {
        if (err_out) *err_out = "Remote response exceeds max size";
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    size_t alloc_cap = (content_len > 0) ? (static_cast<size_t>(content_len) + 1) : std::min<size_t>(max_bytes + 1, 65536);
    char* buf = static_cast<char*>(heap_caps_malloc_prefer(
        alloc_cap, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
    if (!buf) {
        if (err_out) *err_out = "Out of memory allocating download buffer";
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    size_t total = 0;
    size_t chunks = 0;
    while (true) {
        if (total + 1 >= alloc_cap) {
            size_t next_cap = std::min(max_bytes + 1, alloc_cap * 2);
            if (next_cap <= alloc_cap) {
                if (err_out) *err_out = "Download exceeded max size";
                free(buf);
                esp_http_client_close(client);
                esp_http_client_cleanup(client);
                return false;
            }
            char* grown = static_cast<char*>(heap_caps_realloc_prefer(
                buf, next_cap, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
            if (!grown) {
                if (err_out) *err_out = "Out of memory growing download buffer";
                free(buf);
                esp_http_client_close(client);
                esp_http_client_cleanup(client);
                return false;
            }
            buf = grown;
            alloc_cap = next_cap;
        }

        size_t to_read = std::min<size_t>(4096, alloc_cap - 1 - total);
        int n = esp_http_client_read(client, buf + total, static_cast<int>(to_read));
        if (n < 0) {
            if (err_out) *err_out = "TLS/HTTP read error";
            free(buf);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            return false;
        }
        if (n == 0) break;
        total += static_cast<size_t>(n);
        if ((++chunks & 3U) == 0U) {
            vTaskDelay(1); // Keep IDLE0 fed during sustained TLS decryption bursts
        }
    }

    bool complete = esp_http_client_is_complete_data_received(client);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);

    if (!complete && content_len > 0 && static_cast<int64_t>(total) != content_len) {
        if (err_out) *err_out = "Truncated HTTP response";
        free(buf);
        return false;
    }

    buf[total] = '\0';
    *out_buf = buf;
    if (out_len) *out_len = total;
    return true;
}

static bool http_stream_to_file(const char* url,
                                const char* target_path,
                                std::string* err_out,
                                bool bypass_cache = true) {
    static constexpr int kMaxStreamAttempts = 2;
    for (int attempt = 1; attempt <= kMaxStreamAttempts; ++attempt) {
        int64_t content_len = -1;
        esp_http_client_handle_t client = http_open_get(url, &content_len, err_out, bypass_cache);
        if (!client) return false;

        PsramBuffer chunk(4096);
        if (!chunk) {
            if (err_out) *err_out = "Out of memory for file chunk buffer";
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            return false;
        }

        std::string tmp_path = std::string(target_path) + ".tmp";
        FILE* f = fopen(tmp_path.c_str(), "wb");
        if (!f) {
            if (err_out) *err_out = std::string("Failed to open ") + tmp_path;
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            return false;
        }

        size_t total = 0;
        bool ok = true;
        bool fs_write_error = false;
        {
            FlashTransferScope transfer_guard;
            while (true) {
                int n = esp_http_client_read(client, chunk.data, static_cast<int>(chunk.capacity));
                if (n < 0) {
                    if (err_out) *err_out = "HTTP stream read error";
                    ok = false;
                    break;
                }
                if (n == 0) break;
                if (fwrite(chunk.data, 1, static_cast<size_t>(n), f) != static_cast<size_t>(n)) {
                    if (err_out) *err_out = "LittleFS write failed (partition full?)";
                    ok = false;
                    fs_write_error = true;
                    break;
                }
                total += static_cast<size_t>(n);
                vTaskDelay(1); // Yield after each LittleFS flash chunk so IDLE0 always feeds TWDT
            }
            if (ok) {
                if (fflush(f) != 0) {
                    ok = false;
                    fs_write_error = true;
                }
            }
            if (fclose(f) != 0) {
                ok = false;
                fs_write_error = true;
            }
        }

        bool complete = esp_http_client_is_complete_data_received(client);
        esp_http_client_close(client);
        esp_http_client_cleanup(client);

        if (!ok || total == 0 || (!complete && content_len > 0 && static_cast<int64_t>(total) != content_len)) {
            remove(tmp_path.c_str());
            if (!fs_write_error && attempt < kMaxStreamAttempts) {
                ESP_LOGW(TAG, "Stream interrupted for %s (attempt %d/%d), retrying in 1500ms",
                         url, attempt, kMaxStreamAttempts);
                vTaskDelay(pdMS_TO_TICKS(1500));
                continue;
            }
            if (err_out && err_out->empty()) *err_out = "Incomplete file download";
            return false;
        }

        if (rename(tmp_path.c_str(), target_path) != 0) {
            remove(tmp_path.c_str());
            if (err_out) *err_out = std::string("Failed committing ") + target_path;
            return false;
        }
        return true;
    }
    return false;
}

static bool perform_version_check_sync(std::string* err_out) {
    char* ver_buf = nullptr;
    size_t ver_len = 0;
    std::string dl_err;
    if (!http_download_to_psram(kVersionUrl, 256, &ver_buf, &ver_len, &dl_err)) {
        if (err_out) *err_out = std::string("Version check failed (") + dl_err + ")";
        {
            std::lock_guard<std::mutex> lock(s_upd_mutex);
            s_state.last_check_monotonic_us = esp_timer_get_time();
            s_state.last_check_epoch = is_time_synced() ? static_cast<int64_t>(time(nullptr)) : 0;
            s_state.last_check_ok = false;
            s_state.last_check_error = err_out ? *err_out : dl_err;
        }
        return false;
    }

    std::string remote_ver = trim_string(std::string(ver_buf, ver_len));
    free(ver_buf);

    if (remote_ver.empty() || remote_ver.size() > 64) {
        if (err_out) *err_out = "Invalid remote version.txt";
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        s_state.last_check_monotonic_us = esp_timer_get_time();
        s_state.last_check_epoch = is_time_synced() ? static_cast<int64_t>(time(nullptr)) : 0;
        s_state.last_check_ok = false;
        s_state.last_check_error = "Invalid remote version.txt";
        return false;
    }

    std::string local_fw = get_installed_firmware_version();
    std::string local_cat = get_installed_catalog_version();
    std::string local_fe = get_installed_frontend_version();

    bool fw_newer = auto_updater_is_version_newer(remote_ver, local_fw);
    bool cat_newer = auto_updater_is_version_newer(remote_ver, local_cat);
    bool fe_newer = auto_updater_is_version_newer(remote_ver, local_fe);
    bool any_newer = fw_newer || cat_newer || fe_newer;

    {
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        s_state.remote_version = remote_ver;
        s_state.avail_firmware = fw_newer;
        s_state.avail_catalog = cat_newer;
        s_state.avail_frontend = fe_newer;
        s_state.has_update = any_newer;
        s_state.last_check_monotonic_us = esp_timer_get_time();
        s_state.last_check_epoch = is_time_synced() ? static_cast<int64_t>(time(nullptr)) : 0;
        s_state.last_check_ok = true;
        s_state.last_check_error.clear();
    }

    ESP_LOGI(TAG, "Version check complete: remote=%s (fw=%s%s, cat=%s%s, fe=%s%s)",
             remote_ver.c_str(),
             local_fw.c_str(), fw_newer ? "*" : "",
             local_cat.c_str(), cat_newer ? "*" : "",
             local_fe.c_str(), fe_newer ? "*" : "");
    return true;
}

static bool stage_update_frontend(std::string* err_out) {
    set_progress("updating", "frontend", 10, "Downloading web frontend manifest...");

    char* manifest_buf = nullptr;
    size_t manifest_len = 0;
    std::string dl_err;
    if (!http_download_to_psram(kFrontendManifestUrl, kMaxManifestBytes, &manifest_buf, &manifest_len, &dl_err)) {
        if (err_out) *err_out = std::string("Frontend manifest download failed: ") + dl_err;
        return false;
    }

    cJSON* manifest = cJSON_Parse(manifest_buf);
    if (!manifest || !cJSON_IsObject(manifest)) {
        if (manifest) cJSON_Delete(manifest);
        free(manifest_buf);
        if (err_out) *err_out = "Invalid frontend_manifest.json";
        return false;
    }

    cJSON* files = cJSON_GetObjectItem(manifest, "files");
    if (!cJSON_IsArray(files) || cJSON_GetArraySize(files) == 0) {
        cJSON_Delete(manifest);
        free(manifest_buf);
        if (err_out) *err_out = "frontend_manifest.json has no files";
        return false;
    }

    struct WebAssetEntry {
        std::string name;
        std::string path;
        int64_t expected_size = -1;
    };
    std::vector<WebAssetEntry> entries;
    std::unordered_set<std::string> keep_names;
    keep_names.insert("frontend_manifest.json");

    int count = cJSON_GetArraySize(files);
    for (int i = 0; i < count; ++i) {
        cJSON* item = cJSON_GetArrayItem(files, i);
        cJSON* name_item = cJSON_GetObjectItem(item, "name");
        cJSON* path_item = cJSON_GetObjectItem(item, "path");
        cJSON* size_item = cJSON_GetObjectItem(item, "size");
        if (!cJSON_IsString(name_item) || !name_item->valuestring || name_item->valuestring[0] == '\0') continue;
        std::string fname = name_item->valuestring;
        if (fname.find("..") != std::string::npos || fname.find('/') != std::string::npos) continue;

        std::string fpath = (cJSON_IsString(path_item) && path_item->valuestring &&
                             strncmp(path_item->valuestring, "/spiffs/www/", 12) == 0 &&
                             strstr(path_item->valuestring, "..") == nullptr)
                                ? std::string(path_item->valuestring)
                                : (std::string("/spiffs/www/") + fname);
        int64_t exp_size = (cJSON_IsNumber(size_item) && size_item->valuedouble > 0.0)
                               ? static_cast<int64_t>(size_item->valuedouble)
                               : -1;
        entries.push_back({fname, fpath, exp_size});
        keep_names.insert(fname);
    }
    cJSON_Delete(manifest);

    if (entries.empty()) {
        free(manifest_buf);
        if (err_out) *err_out = "No valid frontend assets in manifest";
        return false;
    }

    // Ensure /spiffs/www exists and purge stale files first to keep LittleFS headroom clean
    mkdir("/spiffs/www", 0755);
    set_progress("updating", "frontend", 14, "Purging stale web assets from LittleFS...");
    {
        FlashTransferScope transfer_guard;
        DIR* d = opendir("/spiffs/www");
        if (d) {
            struct dirent* de;
            while ((de = readdir(d)) != nullptr) {
                if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0) continue;
                if (keep_names.find(de->d_name) == keep_names.end()) {
                    char full[320];
                    snprintf(full, sizeof(full), "/spiffs/www/%s", de->d_name);
                    unlink(full);
                }
            }
            closedir(d);
        }
    }

    size_t downloaded_count = 0;
    size_t skipped_count = 0;
    for (size_t i = 0; i < entries.size(); ++i) {
        const auto& e = entries[i];
        const bool hashed_immutable = is_immutable_hashed_asset(e.name);
        if (hashed_immutable && e.expected_size > 0) {
            struct stat st{};
            if (stat(e.path.c_str(), &st) == 0 && static_cast<int64_t>(st.st_size) == e.expected_size) {
                skipped_count++;
                continue;
            }
        }

        int pct = 15 + static_cast<int>(((i + 1) * 23) / entries.size());
        char msg[128];
        snprintf(msg, sizeof(msg), "Updating web asset %zu/%zu (%s)...", i + 1, entries.size(), e.name.c_str());
        set_progress("updating", "frontend", pct, msg);

        std::string url = std::string(kFrontendAssetsBaseUrl) + "/" + e.name;
        std::string file_err;
        if (!http_stream_to_file(url.c_str(), e.path.c_str(), &file_err, !hashed_immutable)) {
            free(manifest_buf);
            if (err_out) *err_out = std::string("Failed updating ") + e.name + ": " + file_err;
            return false;
        }
        downloaded_count++;
        vTaskDelay(pdMS_TO_TICKS(100));
    }
    ESP_LOGI(TAG, "Frontend assets synced: %zu downloaded, %zu unchanged skipped",
             downloaded_count, skipped_count);

    // Persist new frontend_manifest.json atomically
    bool manifest_ok = false;
    {
        FlashTransferScope transfer_guard;
        const char* tmp_manifest = "/spiffs/www/frontend_manifest.json.tmp";
        FILE* f = fopen(tmp_manifest, "wb");
        if (f) {
            bool w = (fwrite(manifest_buf, 1, manifest_len, f) == manifest_len);
            bool fl = w && (fflush(f) == 0);
            bool cl = (fclose(f) == 0);
            if (w && fl && cl && rename(tmp_manifest, "/spiffs/www/frontend_manifest.json") == 0) {
                manifest_ok = true;
            } else {
                remove(tmp_manifest);
            }
        }
    }
    free(manifest_buf);

    if (!manifest_ok) {
        if (err_out) *err_out = "Failed saving frontend_manifest.json";
        return false;
    }

    set_progress("updating", "frontend", 40, "Web frontend updated");
    return true;
}

static bool stage_update_catalog(bool hot_reload_after, std::string* err_out) {
    set_progress("updating", "catalog", 45, "Downloading message catalog from GitHub...");

    char* cat_buf = nullptr;
    size_t cat_len = 0;
    std::string dl_err;
    if (!http_download_to_psram(kCatalogUrl, kMaxCatalogDownloadBytes, &cat_buf, &cat_len, &dl_err)) {
        if (err_out) *err_out = std::string("Catalog download failed: ") + dl_err;
        return false;
    }

    set_progress("updating", "catalog", 55, "Validating and minifying message catalog...");
    cJSON* root = cJSON_Parse(cat_buf);
    free(cat_buf);
    if (!root || !cJSON_IsObject(root)) {
        if (root) cJSON_Delete(root);
        if (err_out) *err_out = "Downloaded catalog JSON is invalid";
        return false;
    }
    if (!cJSON_GetObjectItem(root, "commands") && !cJSON_GetObjectItem(root, "can_do_version")) {
        cJSON_Delete(root);
        if (err_out) *err_out = "Downloaded catalog missing required fields";
        return false;
    }

    char* minified = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!minified) {
        if (err_out) *err_out = "Out of memory minifying catalog JSON";
        return false;
    }

    set_progress("updating", "catalog", 60, "Writing catalog.json to LittleFS...");
    size_t min_len = strlen(minified);
    bool write_ok = false;
    {
        FlashTransferScope transfer_guard;
        const char* tmp_cat = "/spiffs/catalog.json.tmp";
        FILE* f = fopen(tmp_cat, "wb");
        if (f) {
            bool w = (fwrite(minified, 1, min_len, f) == min_len);
            bool fl = w && (fflush(f) == 0);
            bool cl = (fclose(f) == 0);
            if (w && fl && cl && rename(tmp_cat, "/spiffs/catalog.json") == 0) {
                unlink("/spiffs/catalog.json.gz");
                write_ok = true;
            } else {
                remove(tmp_cat);
            }
        }
    }
    free(minified);

    if (!write_ok) {
        if (err_out) *err_out = "Failed writing catalog.json to LittleFS";
        return false;
    }

    if (hot_reload_after) {
        set_progress("updating", "catalog", 64, "Hot-reloading updated message catalog...");
        FlashTransferScope transfer_guard;
        g_catalog_reloading.store(true, std::memory_order_release);
        load_catalog_from_fs("/spiffs/catalog.json");
        g_catalog_reloading.store(false, std::memory_order_release);
    }

    set_progress("updating", "catalog", 65, "Message catalog updated");
    return true;
}

static bool stage_update_firmware(std::string* err_out) {
    set_progress("updating", "firmware", 68, "Connecting to GitHub firmware binary...");
    rtc_crash_record_event("auto_ota_start");

    int64_t content_len = -1;
    std::string dl_err;
    esp_http_client_handle_t client = http_open_get(kFirmwareBinUrl, &content_len, &dl_err);
    if (!client) {
        if (err_out) *err_out = std::string("Firmware download failed: ") + dl_err;
        rtc_crash_record_event("auto_ota_fail");
        return false;
    }

    const esp_partition_t* update_part = esp_ota_get_next_update_partition(nullptr);
    if (!update_part) {
        if (err_out) *err_out = "No OTA update partition available";
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        rtc_crash_record_event("auto_ota_fail");
        return false;
    }

    if (content_len > 0 && static_cast<size_t>(content_len) > update_part->size) {
        if (err_out) *err_out = "Firmware binary exceeds OTA partition size";
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        rtc_crash_record_event("auto_ota_fail");
        return false;
    }

    PsramBuffer buf(4096);
    if (!buf) {
        if (err_out) *err_out = "Out of memory for OTA buffer";
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        rtc_crash_record_event("auto_ota_fail");
        return false;
    }

    bool flash_ok = false;
    size_t written_total = 0;
    {
        FlashTransferScope transfer_guard;
        esp_ota_handle_t ota_handle = 0;
        esp_err_t err = esp_ota_begin(update_part, OTA_WITH_SEQUENTIAL_WRITES, &ota_handle);
        if (err != ESP_OK) {
            if (err_out) *err_out = std::string("esp_ota_begin failed: ") + esp_err_to_name(err);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            rtc_crash_record_event("auto_ota_fail");
            return false;
        }

        int last_reported_pct = 68;
        bool checked_magic = false;
        while (true) {
            int n = esp_http_client_read(client, buf.data, static_cast<int>(buf.capacity));
            if (n < 0) {
                if (err_out) *err_out = "Firmware stream read error";
                err = ESP_FAIL;
                break;
            }
            if (n == 0) break;

            if (!checked_magic) {
                checked_magic = true;
                if (static_cast<uint8_t>(buf.data[0]) != 0xE9) {
                    if (err_out) *err_out = "Invalid ESP32 firmware image header (expected 0xE9)";
                    err = ESP_ERR_INVALID_ARG;
                    break;
                }
            }

            err = esp_ota_write(ota_handle, buf.data, static_cast<size_t>(n));
            if (err != ESP_OK) {
                if (err_out) *err_out = std::string("esp_ota_write failed: ") + esp_err_to_name(err);
                break;
            }
            written_total += static_cast<size_t>(n);
            if (content_len > 0) {
                int fw_pct = static_cast<int>((static_cast<int64_t>(written_total) * 100LL) / content_len);
                int overall = 68 + (fw_pct * 30) / 100;
                if (overall > 98) overall = 98;
                if (overall >= last_reported_pct + 4) {
                    last_reported_pct = overall;
                    char msg[96];
                    snprintf(msg, sizeof(msg), "Flashing firmware binary (%d%%)...", fw_pct);
                    std::lock_guard<std::mutex> lock(s_upd_mutex);
                    s_state.progress = overall;
                    s_state.message = msg;
                }
            }
            // Explicit 1-tick yield per 4 KB flash chunk: with CONFIG_FREERTOS_HZ=1000 and
            // CONFIG_SPI_FLASH_ERASE_YIELD_TICKS=1 (1 ms), >1 ms TLS decryption between flash writes
            // resets spi_flash's internal yield timer without letting IDLE0 run, risking a 5s TWDT panic
            // when the TCP window stays full.
            vTaskDelay(1);
        }

        bool complete = esp_http_client_is_complete_data_received(client);
        esp_http_client_close(client);
        esp_http_client_cleanup(client);

        if (err == ESP_OK && written_total >= kMinFirmwareBytes &&
            (complete || content_len <= 0 || static_cast<int64_t>(written_total) == content_len)) {
            err = esp_ota_end(ota_handle);
            if (err == ESP_OK) {
                err = esp_ota_set_boot_partition(update_part);
                if (err == ESP_OK) {
                    flash_ok = true;
                } else if (err_out) {
                    *err_out = std::string("esp_ota_set_boot_partition failed: ") + esp_err_to_name(err);
                }
            } else if (err_out) {
                *err_out = std::string("esp_ota_end failed: ") + esp_err_to_name(err);
            }
        } else {
            esp_ota_abort(ota_handle);
            if (err_out && err_out->empty()) {
                *err_out = "Incomplete firmware binary download";
            }
        }
    }

    if (!flash_ok) {
        rtc_crash_record_event("auto_ota_fail");
        return false;
    }

    rtc_crash_record_event("auto_ota_ok");
    ESP_LOGI(TAG, "Autonomous firmware flash succeeded (%zu bytes). Scheduling reboot...", written_total);
    set_progress("rebooting", "rebooting", 100, "Firmware flashed! Device rebooting...");
    power_mgr_schedule_restart(1500);
    return true;
}

struct WorkerArgs {
    bool do_install = false;
    bool is_autonomous = false;
    bool force = false;
    bool has_override_components = false;
    AutoUpdateComponents components{};
};

static void run_auto_updater_worker(const WorkerArgs& args) {
    if (!args.do_install) {
        set_progress("checking", "checking", 10, "Checking GitHub for updates...");
        std::string err;
        if (perform_version_check_sync(&err)) {
            std::string remote_ver;
            bool has_upd = false;
            {
                std::lock_guard<std::mutex> lock(s_upd_mutex);
                remote_ver = s_state.remote_version;
                has_upd = s_state.has_update;
            }
            if (has_upd) {
                set_progress("idle", "idle", 0, std::string("Update available: ") + remote_ver);
            } else {
                set_progress("idle", "idle", 0, std::string("Up to date (") + remote_ver + ")");
            }
        } else {
            ESP_LOGW(TAG, "%s", err.c_str());
            set_progress("idle", "idle", 0, "", err);
        }
        return;
    }

    s_installing.store(true);
    power_mgr_request_active(30000U); // Exit Standby (80 MHz DFS / Wi-Fi modem sleep) immediately for OTA
    set_progress("updating", "checking", 5, "Refreshing release version before install...");

    std::string err;
    if (!perform_version_check_sync(&err)) {
        ESP_LOGE(TAG, "Install aborted — version check failed: %s", err.c_str());
        {
            std::lock_guard<std::mutex> lock(s_upd_mutex);
            if (args.is_autonomous) {
                s_state.consecutive_failures++;
                int64_t backoff_sec = (s_state.consecutive_failures <= 1) ? 3600LL : (6LL * 3600LL);
                s_state.next_retry_monotonic_us = esp_timer_get_time() + backoff_sec * 1000000LL;
            }
        }
        set_progress("error", "error", 0, "Update check failed", err);
        return;
    }

    AutoUpdateComponents comps;
    bool run_fe = false, run_cat = false, run_fw = false;
    std::string target_ver;
    {
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        comps = args.has_override_components ? args.components : s_cfg.components;
        run_fe = comps.frontend && (args.force || s_state.avail_frontend);
        run_cat = comps.catalog && (args.force || s_state.avail_catalog);
        run_fw = comps.firmware && (args.force || s_state.avail_firmware);
        target_ver = s_state.remote_version;
    }

    if (!run_fe && !run_cat && !run_fw) {
        set_progress("complete", "complete", 100, "All selected components are already up to date");
        return;
    }

    // Re-verify driving safety right before touching flash
    if (is_vehicle_driving()) {
        set_progress("error", "error", 0, "Update aborted: vehicle is in motion or in gear", "vehicle_driving");
        return;
    }

    bool ok = true;
    if (ok && run_fe) {
        ok = stage_update_frontend(&err);
    }
    if (ok && run_cat) {
        ok = stage_update_catalog(!run_fw, &err);
    }
    if (ok && run_fw) {
        ok = stage_update_firmware(&err);
    }

    if (!ok) {
        ESP_LOGE(TAG, "Device update failed: %s", err.c_str());
        {
            std::lock_guard<std::mutex> lock(s_upd_mutex);
            if (args.is_autonomous) {
                if (s_state.last_failed_version == target_ver) {
                    s_state.consecutive_failures++;
                } else {
                    s_state.last_failed_version = target_ver;
                    s_state.consecutive_failures = 1;
                }
                int64_t backoff_sec = (s_state.consecutive_failures <= 1) ? 3600LL : (6LL * 3600LL);
                s_state.next_retry_monotonic_us = esp_timer_get_time() + backoff_sec * 1000000LL;
            }
        }
        set_progress("error", "error", 0, std::string("Update failed: ") + err, err);
        return;
    }

    // Refresh availability flags after non-rebooting frontend/catalog update
    if (!run_fw) {
        std::string local_fw = get_installed_firmware_version();
        std::string local_cat = get_installed_catalog_version();
        std::string local_fe = get_installed_frontend_version();
        {
            std::lock_guard<std::mutex> lock(s_upd_mutex);
            s_state.avail_firmware = auto_updater_is_version_newer(s_state.remote_version, local_fw);
            s_state.avail_catalog = auto_updater_is_version_newer(s_state.remote_version, local_cat);
            s_state.avail_frontend = auto_updater_is_version_newer(s_state.remote_version, local_fe);
            s_state.has_update = s_state.avail_firmware || s_state.avail_catalog || s_state.avail_frontend;
            s_state.consecutive_failures = 0;
            s_state.last_failed_version.clear();
        }
        set_progress("complete", "complete", 100, "Updates applied successfully!");
    }
}

static void auto_updater_worker_task(void* pvParameters) {
    WorkerArgs args = *static_cast<WorkerArgs*>(pvParameters);
    delete static_cast<WorkerArgs*>(pvParameters);

    // Run worker inside a dedicated function so all C++ locals unwind BEFORE vTaskDelete(nullptr).
    run_auto_updater_worker(args);

    s_installing.store(false);
    s_worker_running.store(false);
    vTaskDelete(nullptr);
}

static bool spawn_worker(const WorkerArgs& args, std::string* err_out) {
    if (api_is_ota_in_progress() || relay_link_is_ota_in_progress() || power_mgr_is_restarting()) {
        if (err_out) *err_out = "OTA or restart already in progress";
        return false;
    }

    NetworkStatusInfo net = network_mgr_get_status();
    if (!net.sta_connected || net.switching) {
        if (err_out) *err_out = "Device is not connected to a Wi-Fi network with internet access";
        return false;
    }

    size_t internal_free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (internal_free < kMinInternalHeapForTlsBytes) {
        if (err_out) *err_out = "Insufficient internal DRAM for HTTPS update";
        ESP_LOGW(TAG, "Skipping update worker: low internal DRAM (%zu B < %zu B)",
                 internal_free, kMinInternalHeapForTlsBytes);
        return false;
    }

    if (args.do_install && is_vehicle_driving()) {
        if (err_out) *err_out = "Cannot install updates while vehicle is driving or in gear";
        return false;
    }

    if (s_worker_running.exchange(true)) {
        if (err_out) *err_out = "Update operation already in progress";
        return false;
    }

    WorkerArgs* heap_args = new (std::nothrow) WorkerArgs(args);
    if (!heap_args) {
        s_worker_running.store(false);
        if (err_out) *err_out = "Out of memory";
        return false;
    }

    if (xTaskCreate(auto_updater_worker_task, "auto_upd_wkr", kWorkerStackBytes, heap_args, 3, nullptr) != pdPASS) {
        delete heap_args;
        s_worker_running.store(false);
        ESP_LOGE(TAG, "Failed to create auto_upd_wkr task (internal_free=%zu)",
                 heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
        if (err_out) *err_out = "Failed to spawn updater task";
        return false;
    }
    return true;
}

void auto_updater_load_preferences(void) {
    UpdaterConfig next{};

    FILE* f = fopen("/spiffs/preferences.json", "r");
    if (f) {
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (sz > 0 && sz <= 16384) {
            PsramBuffer buf(static_cast<size_t>(sz) + 1);
            if (buf) {
                size_t n = fread(buf.data, 1, static_cast<size_t>(sz), f);
                buf.data[n] = '\0';
                cJSON* root = cJSON_Parse(buf.data);
                if (root && cJSON_IsObject(root)) {
                    cJSON* pol = cJSON_GetObjectItem(root, "update_policy");
                    if (cJSON_IsString(pol) && pol->valuestring) {
                        if (strcmp(pol->valuestring, "auto") == 0) next.policy = UpdatePolicyMode::AUTO;
                        else if (strcmp(pol->valuestring, "manual") == 0) next.policy = UpdatePolicyMode::MANUAL;
                        else next.policy = UpdatePolicyMode::PROMPT;
                    }

                    cJSON* comps = cJSON_GetObjectItem(root, "update_components");
                    if (cJSON_IsObject(comps)) {
                        cJSON* fe = cJSON_GetObjectItem(comps, "frontend");
                        cJSON* cat = cJSON_GetObjectItem(comps, "catalog");
                        cJSON* fw = cJSON_GetObjectItem(comps, "firmware");
                        cJSON* rel = cJSON_GetObjectItem(comps, "relays");
                        if (cJSON_IsBool(fe)) next.components.frontend = cJSON_IsTrue(fe);
                        if (cJSON_IsBool(cat)) next.components.catalog = cJSON_IsTrue(cat);
                        if (cJSON_IsBool(fw)) next.components.firmware = cJSON_IsTrue(fw);
                        if (cJSON_IsBool(rel)) next.components.relays = cJSON_IsTrue(rel);
                    }

                    cJSON* sched = cJSON_GetObjectItem(root, "update_schedule");
                    if (cJSON_IsObject(sched)) {
                        cJSON* en = cJSON_GetObjectItem(sched, "enabled");
                        if (cJSON_IsBool(en)) next.schedule_enabled = cJSON_IsTrue(en);
                        cJSON* tm = cJSON_GetObjectItem(sched, "time");
                        if (cJSON_IsString(tm) && tm->valuestring) {
                            int hh = 3, mm = 0;
                            if (sscanf(tm->valuestring, "%d:%d", &hh, &mm) == 2 &&
                                hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
                                next.schedule_hour = hh;
                                next.schedule_minute = mm;
                            }
                        }
                    }
                }
                if (root) cJSON_Delete(root);
            }
        }
        fclose(f);
    }

    {
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        s_cfg = next;
    }

    ESP_LOGI(TAG, "Autonomous updater prefs: policy=%s, comps=[fe:%d,cat:%d,fw:%d,rel:%d], schedule=%s@%02d:%02d",
             policy_to_str(next.policy),
             next.components.frontend ? 1 : 0,
             next.components.catalog ? 1 : 0,
             next.components.firmware ? 1 : 0,
             next.components.relays ? 1 : 0,
             next.schedule_enabled ? "on" : "off",
             next.schedule_hour, next.schedule_minute);
}

void auto_updater_init(void) {
    auto_updater_load_preferences();
}

bool auto_updater_is_installing(void) {
    return s_installing.load();
}

bool auto_updater_is_busy(void) {
    return s_worker_running.load();
}

bool auto_updater_trigger_check(std::string* err_out) {
    WorkerArgs args{};
    args.do_install = false;
    args.is_autonomous = false;
    return spawn_worker(args, err_out);
}

bool auto_updater_trigger_install(const AutoUpdateComponents* override_components,
                                  bool force,
                                  std::string* err_out) {
    WorkerArgs args{};
    args.do_install = true;
    args.is_autonomous = false;
    args.force = force;
    if (override_components) {
        args.has_override_components = true;
        args.components = *override_components;
    }
    return spawn_worker(args, err_out);
}

void auto_updater_tick(void) {
    if (s_worker_running.load() || api_is_ota_in_progress() ||
        relay_link_is_ota_in_progress() || power_mgr_is_restarting()) {
        return;
    }

    NetworkStatusInfo net = network_mgr_get_status();
    int64_t now_us = esp_timer_get_time();

    if (!net.sta_connected || net.switching) {
        s_sta_connected_since_us = 0;
        return;
    }
    if (s_sta_connected_since_us == 0) {
        s_sta_connected_since_us = now_us;
    }

    // Let Wi-Fi, SNTP, MQTT, and BLE finish booting before doing any background HTTPS check
    if ((now_us - s_sta_connected_since_us) < kBootSettleBeforeFirstCheckUs) {
        return;
    }

    UpdaterConfig cfg_copy;
    UpdaterRuntimeState st_copy;
    {
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        cfg_copy = s_cfg;
        st_copy = s_state;
    }

    if (cfg_copy.policy == UpdatePolicyMode::MANUAL) {
        return;
    }

    // 1. Check if a periodic version check is due (skip background TLS checks while driving)
    bool check_due = false;
    if (!is_vehicle_driving()) {
        if (st_copy.last_check_monotonic_us == 0) {
            check_due = true;
        } else if ((now_us - st_copy.last_check_monotonic_us) >= kPeriodicCheckIntervalUs) {
            check_due = true;
        }
    }

    if (check_due) {
        WorkerArgs args{};
        args.do_install = false;
        args.is_autonomous = true;
        spawn_worker(args, nullptr);
        return;
    }

    // 2. If Full Auto is enabled and a primary update is available, install primary first
    if (cfg_copy.policy == UpdatePolicyMode::AUTO && has_selected_component_update(cfg_copy, st_copy)) {
        std::string block_reason = evaluate_auto_install_block_reason(cfg_copy, st_copy);
        if (block_reason.empty()) {
            ESP_LOGI(TAG, "All autonomous update safety gates passed — starting automatic install of %s",
                     st_copy.remote_version.c_str());
            WorkerArgs args{};
            args.do_install = true;
            args.is_autonomous = true;
            args.force = false;
            spawn_worker(args, nullptr);
        }
        return;
    }

    // 3. Otherwise, if Full Auto + relay updates are enabled, update one eligible paired relay at a time
    if (cfg_copy.policy == UpdatePolicyMode::AUTO && cfg_copy.components.relays && !st_copy.remote_version.empty()) {
        RelayAutoSummary relay_sum = inspect_relay_auto_summary(st_copy.remote_version);
        if (relay_sum.has_runnable) {
            std::string block_reason = evaluate_auto_install_block_reason(cfg_copy, st_copy, &relay_sum);
            if (block_reason.empty()) {
                ESP_LOGI(TAG, "All autonomous update safety gates passed — starting automatic BLE OTA for relay %s (%s -> %s)",
                         relay_sum.next_candidate.relay_id.c_str(),
                         relay_sum.next_candidate.fw_version.c_str(),
                         st_copy.remote_version.c_str());
                std::string ota_err;
                esp_err_t err = relay_link_start_ota_cloud(
                    relay_sum.next_candidate.relay_id,
                    "",
                    &ota_err,
                    relay_sum.next_candidate.fw_version,
                    st_copy.remote_version);
                if (err != ESP_OK) {
                    ESP_LOGW(TAG, "Failed to launch automatic BLE OTA for relay %s: %s",
                             relay_sum.next_candidate.relay_id.c_str(), ota_err.c_str());
                    auto_updater_on_relay_ota_result(
                        relay_sum.next_candidate.relay_id, st_copy.remote_version, false, false);
                }
            }
        }
    }
}

cJSON* auto_updater_build_status_json(void) {
    UpdaterConfig cfg_copy;
    UpdaterRuntimeState st_copy;
    {
        std::lock_guard<std::mutex> lock(s_upd_mutex);
        cfg_copy = s_cfg;
        st_copy = s_state;
    }

    std::string local_fw = get_installed_firmware_version();
    std::string local_cat = get_installed_catalog_version();
    std::string local_fe = get_installed_frontend_version();
    RelayAutoSummary relay_sum = inspect_relay_auto_summary(st_copy.remote_version);
    std::string block_reason = evaluate_auto_install_block_reason(cfg_copy, st_copy, &relay_sum);

    cJSON* root = cJSON_CreateObject();
    if (!root) return nullptr;

    cJSON_AddStringToObject(root, "state", st_copy.state.c_str());
    cJSON_AddStringToObject(root, "stage", st_copy.stage.c_str());
    cJSON_AddNumberToObject(root, "progress", st_copy.progress);
    cJSON_AddStringToObject(root, "message", st_copy.message.c_str());
    cJSON_AddStringToObject(root, "error", st_copy.error.c_str());
    cJSON_AddBoolToObject(root, "busy", s_worker_running.load());
    cJSON_AddStringToObject(root, "target", kTargetName);
    cJSON_AddStringToObject(root, "policy", policy_to_str(cfg_copy.policy));
    cJSON_AddStringToObject(root, "auto_install_blocked_reason", block_reason.c_str());

    cJSON* comps = cJSON_CreateObject();
    cJSON_AddBoolToObject(comps, "frontend", cfg_copy.components.frontend);
    cJSON_AddBoolToObject(comps, "catalog", cfg_copy.components.catalog);
    cJSON_AddBoolToObject(comps, "firmware", cfg_copy.components.firmware);
    cJSON_AddBoolToObject(comps, "relays", cfg_copy.components.relays);
    cJSON_AddItemToObject(root, "components", comps);

    cJSON* sched = cJSON_CreateObject();
    cJSON_AddBoolToObject(sched, "enabled", cfg_copy.schedule_enabled);
    std::string hhmm = format_hhmm(cfg_copy.schedule_hour, cfg_copy.schedule_minute);
    cJSON_AddStringToObject(sched, "time", hhmm.c_str());
    cJSON_AddNumberToObject(sched, "window_minutes", kScheduleWindowMinutes);
    cJSON_AddItemToObject(root, "schedule", sched);

    cJSON* installed = cJSON_CreateObject();
    cJSON_AddStringToObject(installed, "firmware", local_fw.c_str());
    cJSON_AddStringToObject(installed, "catalog", local_cat.c_str());
    cJSON_AddStringToObject(installed, "frontend", local_fe.c_str());
    cJSON_AddItemToObject(root, "installed", installed);

    cJSON* avail = cJSON_CreateObject();
    cJSON_AddBoolToObject(avail, "has_update", st_copy.has_update);
    cJSON_AddStringToObject(avail, "version", st_copy.remote_version.c_str());
    cJSON_AddBoolToObject(avail, "frontend", st_copy.avail_frontend);
    cJSON_AddBoolToObject(avail, "catalog", st_copy.avail_catalog);
    cJSON_AddBoolToObject(avail, "firmware", st_copy.avail_firmware);
    cJSON_AddBoolToObject(avail, "relays", relay_sum.any_outdated);
    cJSON_AddStringToObject(avail, "firmware_url", kFirmwareBinUrl);
    cJSON_AddStringToObject(avail, "catalog_url", kCatalogUrl);
    cJSON_AddStringToObject(avail, "frontend_manifest_url", kFrontendManifestUrl);
    cJSON_AddItemToObject(root, "available", avail);

    cJSON_AddNumberToObject(root, "last_check_epoch", static_cast<double>(st_copy.last_check_epoch));
    cJSON_AddBoolToObject(root, "last_check_ok", st_copy.last_check_ok);
    cJSON_AddStringToObject(root, "last_check_error", st_copy.last_check_error.c_str());

    return root;
}

std::string auto_updater_get_remote_version(void) {
    std::lock_guard<std::mutex> lock(s_upd_mutex);
    return s_state.remote_version;
}

void auto_updater_on_relay_ota_result(const std::string& relay_id,
                                      const std::string& remote_version,
                                      bool succeeded,
                                      bool skipped_not_newer) {
    if (relay_id.empty() || remote_version.empty()) return;
    const int64_t now_us = esp_timer_get_time();

    std::lock_guard<std::mutex> lock(s_upd_mutex);
    RelayAutoOtaTrack* tr = nullptr;
    for (auto& t : s_relay_tracks) {
        if (t.relay_id == relay_id) {
            tr = &t;
            break;
        }
    }
    if (!tr) {
        s_relay_tracks.push_back(RelayAutoOtaTrack{});
        tr = &s_relay_tracks.back();
        tr->relay_id = relay_id;
    }

    if (tr->version != remote_version) {
        tr->version = remote_version;
        tr->failures = 0;
        tr->next_retry_monotonic_us = 0;
        tr->skipped_not_newer = false;
    }

    if (skipped_not_newer) {
        tr->skipped_not_newer = true;
        tr->failures = 0;
        tr->next_retry_monotonic_us = 0;
    } else if (succeeded) {
        tr->failures = 0;
        tr->next_retry_monotonic_us = now_us + kRelayAutoPostSuccessCooldownUs;
    } else {
        tr->failures++;
        int64_t backoff_sec = (tr->failures <= 1) ? 3600LL : (6LL * 3600LL);
        tr->next_retry_monotonic_us = now_us + backoff_sec * 1000000LL;
    }
}
