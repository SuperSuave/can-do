#include "network_mgr.h"
#include "api.h"
#include "mqtt_mgr.h"
#include "can_engine.h"
#include "uds_engine.h"
#include "cred_store.h"
#include "power_mgr.h"
#include <cstdio>
#include <cstring>
#include <algorithm>
#include <mutex>
#include <atomic>
#include <sys/unistd.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/event_groups.h"
#include "esp_system.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "cJSON.h"
#include "lwip/ip4_addr.h"
#include "board_pins.h"

static const char* TAG = "NET_MGR";
static const char* NETWORKS_FILE = "/spiffs/networks.json";
static const char* NETWORKS_TMP_FILE = "/spiffs/networks.json.tmp";

extern std::string g_device_id;

static esp_netif_t* s_netif_sta = nullptr;
static esp_netif_t* s_netif_ap = nullptr;

static std::mutex s_net_mutex;
static std::vector<KnownNetwork> s_known_networks;
static std::vector<WifiScanResult> s_scan_results;
static std::atomic<bool> s_is_scanning{false};
static std::atomic<uint32_t> s_scan_start_tick{0};
static std::atomic<bool> s_last_scan_ok{false};
static std::atomic<bool> s_is_connecting{false};
static std::atomic<bool> s_sta_connected{false};
static std::atomic<bool> s_ap_active{false};
static std::atomic<bool> s_net_shutting_down{false};
static std::atomic<bool> s_force_connect_pending{false};
static std::atomic<bool> s_switching{false};
static std::atomic<bool> s_ap_stopping{false};
static std::atomic<bool> s_net_standby{false};
static std::atomic<bool> s_ap_standby_paused{false};
static std::atomic<uint64_t> s_net_standby_since_ms{0};
static std::atomic<uint32_t> s_force_connect_not_before_tick{0};
static std::atomic<uint8_t> s_last_disconnect_reason{0};

static constexpr uint32_t STANDBY_AP_IDLE_PAUSE_MS   = 300000U; // Pause idle SoftAP after 5 min in Standby with 0 clients
static constexpr uint32_t STANDBY_SCAN_MAX_WAIT_MS   = 300000U; // Exponential scan backoff cap (5 min) while parked
static constexpr uint32_t ACTIVE_SCAN_MAX_WAIT_MS    = 30000U;  // Quick reconnect while driving / active

static ApFallbackMode s_ap_mode = AP_MODE_AUTO;
static std::string s_ap_ssid = "CAN Do";
static std::string s_ap_pass = "candorules";

static std::string s_cur_sta_ssid = "";
static std::string s_last_connected_ssid = "";
static int s_last_connected_prio = 0;
static std::string s_cur_sta_ip = "0.0.0.0";
static std::string s_cur_sta_gw = "0.0.0.0";
static std::string s_cur_sta_mask = "0.0.0.0";
static std::atomic<int8_t> s_cur_sta_rssi{0};
static std::string s_target_ssid = "";
static std::string s_switch_state = "idle";
static std::string s_switch_error = "";

static EventGroupHandle_t s_wifi_event_group;
static const int WIFI_CONNECTED_BIT    = BIT0;
static const int WIFI_FAIL_BIT         = BIT1;
static const int WIFI_SCAN_DONE_BIT    = BIT2;
// Deferred worker bits so sys_evt task NEVER runs heavy MQTT/CAN/SoftAP logic
static const int DEFER_GOT_IP_BIT      = BIT3;
static const int DEFER_DISCONN_BIT     = BIT4;
static const int DEFER_AP_STACONN_BIT  = BIT5;
static const int DEFER_AP_STADISC_BIT  = BIT6;
static const int WIFI_TRIGGER_ROAM_BIT = BIT7;

static char s_deferred_ap_mac[18] = {0};

// Forward declarations
static void load_settings_from_fs(void);
static void save_settings_to_fs(void);
static void start_softap(void);
static void stop_softap(void);
static void harvest_scan_results(void);
static void ensure_sta_scan_mode(void);
static void wifi_event_handler(void* arg, esp_event_base_t event_base, int32_t event_id, void* event_data);
static void network_roam_task(void* pvParameters);

static std::string build_mdns_host(void) {
    return (g_device_id.empty() ? std::string("can-do") : g_device_id) + ".local";
}

static bool is_auth_failure_reason(uint8_t reason) {
    switch (reason) {
        case WIFI_REASON_AUTH_FAIL:
        case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_MIC_FAILURE:
        case WIFI_REASON_GROUP_KEY_UPDATE_TIMEOUT:
        case WIFI_REASON_AUTH_EXPIRE:
            return true;
        default:
            return false;
    }
}

static std::string describe_disconnect_reason(uint8_t reason) {
    if (reason == 0) {
        return "Connection timed out — verify the network is 2.4 GHz and within range";
    }
    if (reason == WIFI_REASON_NO_AP_FOUND) {
        return "Network not found in range (ESP32 requires 2.4 GHz Wi-Fi)";
    }
    if (is_auth_failure_reason(reason)) {
        return "Authentication failed — check your Wi-Fi password";
    }
    if (reason == WIFI_REASON_ASSOC_FAIL) {
        return "Router rejected association — check MAC filtering or security mode";
    }
    if (reason == WIFI_REASON_BEACON_TIMEOUT) {
        return "Lost signal from access point (weak signal or out of range)";
    }
    char buf[64];
    snprintf(buf, sizeof(buf), "Connection failed (Wi-Fi reason %u)", (unsigned)reason);
    return std::string(buf);
}

static void request_explicit_connect(const std::string& ssid) {
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        s_target_ssid = ssid;
        s_switch_state = "switching";
        s_switch_error.clear();
    }
    s_switching.store(true);
    s_ap_stopping.store(false);
    // Allow HTTP response and WS notification to flush cleanly before radio channel hopping
    s_force_connect_not_before_tick.store((uint32_t)(xTaskGetTickCount() + pdMS_TO_TICKS(700)));
    s_force_connect_pending.store(true);
    network_mgr_trigger_roam();
}

static void load_settings_from_fs(void) {
    bool needs_scrub = false;
    bool migration_ok = true;
    int migrated_wifi_count = 0;
    bool migrated_ap_pass = false;

    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        s_known_networks.clear();

        // Check if an AP password is already stored in NVS (falls back to default "candorules")
        std::string nvs_ap_pass;
        if (cred_store_get_ap_password(nvs_ap_pass)) {
            s_ap_pass = nvs_ap_pass;
        }

        FILE* f = fopen(NETWORKS_FILE, "r");
        if (!f) {
            ESP_LOGI(TAG, "No networks.json found, creating defaults");
#ifdef CONFIG_CAN_DO_WIFI_SSID
            if (strlen(CONFIG_CAN_DO_WIFI_SSID) > 0) {
                KnownNetwork def;
                def.ssid = CONFIG_CAN_DO_WIFI_SSID;
                if (!cred_store_get_wifi_password(def.ssid, def.password)) {
#ifdef CONFIG_CAN_DO_WIFI_PASSWORD
                    def.password = CONFIG_CAN_DO_WIFI_PASSWORD;
#else
                    def.password = "";
#endif
                }
                def.priority = 50;
                s_known_networks.push_back(def);
            }
#endif
            return;
        }

        fseek(f, 0, SEEK_END);
        long len = ftell(f);
        fseek(f, 0, SEEK_SET);

        if (len <= 0 || len > 16384) {
            fclose(f);
            return;
        }

        std::string content(static_cast<size_t>(len), '\0');
        size_t nread = fread(&content[0], 1, static_cast<size_t>(len), f);
        fclose(f);
        content.resize(nread);

        cJSON* root = cJSON_Parse(content.c_str());
        if (!root) return;

        cJSON* ap_mode_item = cJSON_GetObjectItem(root, "ap_mode");
        if (cJSON_IsString(ap_mode_item)) {
            if (strcmp(ap_mode_item->valuestring, "always_on") == 0) s_ap_mode = AP_MODE_ALWAYS_ON;
            else if (strcmp(ap_mode_item->valuestring, "disabled") == 0) s_ap_mode = AP_MODE_DISABLED;
            else s_ap_mode = AP_MODE_AUTO;
        }

        cJSON* ap_ssid_item = cJSON_GetObjectItem(root, "ap_ssid");
        if (cJSON_IsString(ap_ssid_item) && strlen(ap_ssid_item->valuestring) > 0) {
            s_ap_ssid = ap_ssid_item->valuestring;
        }

        // One-time migration: move legacy plaintext ap_password out of LittleFS into NVS
        cJSON* ap_pass_item = cJSON_GetObjectItem(root, "ap_password");
        if (ap_pass_item != nullptr) {
            needs_scrub = true;
            if (cJSON_IsString(ap_pass_item)) {
                s_ap_pass = ap_pass_item->valuestring;
                if (cred_store_set_ap_password(s_ap_pass)) {
                    migrated_ap_pass = true;
                } else {
                    migration_ok = false;
                    ESP_LOGE(TAG, "Failed migrating AP password to NVS; retaining networks.json until retry");
                }
            }
        }

        cJSON* networks_arr = cJSON_GetObjectItem(root, "known_networks");
        if (cJSON_IsArray(networks_arr)) {
            int count = cJSON_GetArraySize(networks_arr);
            for (int i = 0; i < count; i++) {
                cJSON* net_item = cJSON_GetArrayItem(networks_arr, i);
                if (!cJSON_IsObject(net_item)) continue;
                cJSON* ssid = cJSON_GetObjectItem(net_item, "ssid");
                cJSON* pass = cJSON_GetObjectItem(net_item, "password");
                cJSON* prio = cJSON_GetObjectItem(net_item, "priority");

                if (cJSON_IsString(ssid) && strlen(ssid->valuestring) > 0) {
                    KnownNetwork kn;
                    kn.ssid = ssid->valuestring;
                    kn.priority = cJSON_IsNumber(prio) ? prio->valueint : 50;

                    if (pass != nullptr) {
                        // Legacy plaintext password field present in LittleFS -> migrate to NVS
                        needs_scrub = true;
                        if (cJSON_IsString(pass)) {
                            kn.password = pass->valuestring;
                            if (cred_store_set_wifi_password(kn.ssid, kn.password)) {
                                migrated_wifi_count++;
                            } else {
                                migration_ok = false;
                                ESP_LOGE(TAG, "Failed migrating Wi-Fi password for '%s' to NVS", kn.ssid.c_str());
                            }
                        } else {
                            cred_store_get_wifi_password(kn.ssid, kn.password);
                        }
                    } else {
                        // Load credential from NVS (cando_creds)
                        cred_store_get_wifi_password(kn.ssid, kn.password);
                    }
                    s_known_networks.push_back(kn);
                }
            }
        }

        cJSON_Delete(root);
        ESP_LOGI(TAG, "Loaded %d known networks from %s (AP mode=%d)",
                 (int)s_known_networks.size(), NETWORKS_FILE, (int)s_ap_mode);
    }

    if (needs_scrub && migration_ok) {
        save_settings_to_fs();
        ESP_LOGI(TAG, "Migrated %d Wi-Fi password(s)%s to NVS (cando_creds) and scrubbed plaintext from %s",
                 migrated_wifi_count, migrated_ap_pass ? " + AP password" : "", NETWORKS_FILE);
    }
}

static void save_settings_to_fs(void) {
    cJSON* root = cJSON_CreateObject();
    if (!root) return;
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        const char* ap_mode_str = "auto";
        if (s_ap_mode == AP_MODE_ALWAYS_ON) ap_mode_str = "always_on";
        else if (s_ap_mode == AP_MODE_DISABLED) ap_mode_str = "disabled";
        cJSON_AddStringToObject(root, "ap_mode", ap_mode_str);
        cJSON_AddStringToObject(root, "ap_ssid", s_ap_ssid.c_str());
        // Passwords are stored exclusively in NVS namespace "cando_creds", NEVER in LittleFS JSON.

        cJSON* arr = cJSON_AddArrayToObject(root, "known_networks");
        for (const auto& net : s_known_networks) {
            cJSON* item = cJSON_CreateObject();
            cJSON_AddStringToObject(item, "ssid", net.ssid.c_str());
            cJSON_AddNumberToObject(item, "priority", net.priority);
            cJSON_AddItemToArray(arr, item);
        }
    }

    char* rendered = cJSON_Print(root);
    cJSON_Delete(root);

    if (!rendered) return;

    const size_t len = strlen(rendered);
    FILE* f = fopen(NETWORKS_TMP_FILE, "w");
    if (f) {
        size_t written = fwrite(rendered, 1, len, f);
        bool write_ok = (written == len) && (ferror(f) == 0);
        bool flush_ok = write_ok && (fflush(f) == 0);
        bool close_ok = (fclose(f) == 0);
        if (write_ok && flush_ok && close_ok && rename(NETWORKS_TMP_FILE, NETWORKS_FILE) == 0) {
            ESP_LOGI(TAG, "Saved non-secret network metadata to %s", NETWORKS_FILE);
        } else {
            unlink(NETWORKS_TMP_FILE);
            ESP_LOGE(TAG, "Failed atomic write to %s", NETWORKS_FILE);
        }
    } else {
        ESP_LOGE(TAG, "Failed to open %s for write", NETWORKS_TMP_FILE);
    }
    free(rendered);
}

static void start_softap(void) {
    if (s_ap_mode == AP_MODE_DISABLED) return;

    wifi_config_t ap_config = {};
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        strncpy(reinterpret_cast<char*>(ap_config.ap.ssid), s_ap_ssid.c_str(), sizeof(ap_config.ap.ssid) - 1);
        strncpy(reinterpret_cast<char*>(ap_config.ap.password), s_ap_pass.c_str(), sizeof(ap_config.ap.password) - 1);
        ap_config.ap.authmode = s_ap_pass.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
    }
    ap_config.ap.max_connection = 4;
    ap_config.ap.channel = 1;
    ap_config.ap.ssid_hidden = 0;

    wifi_mode_t mode = WIFI_MODE_NULL;
    esp_wifi_get_mode(&mode);
    if (mode == WIFI_MODE_STA) {
        esp_wifi_set_mode(WIFI_MODE_APSTA);
    } else if (mode != WIFI_MODE_APSTA) {
        esp_wifi_set_mode(WIFI_MODE_AP);
    }

    esp_wifi_set_config(WIFI_IF_AP, &ap_config);
    esp_wifi_set_ps(WIFI_PS_NONE);
    s_ap_active = true;
    s_ap_standby_paused.store(false, std::memory_order_relaxed);
    if (power_mgr_get_tier() == POWER_TIER_ACTIVE) {
        board_led_wifi(true);
    }
    ESP_LOGI(TAG, "SoftAP active: Gateway=192.168.4.1");
}

static void stop_softap(void) {
    if (!s_ap_active) return;

    wifi_mode_t mode = WIFI_MODE_NULL;
    esp_wifi_get_mode(&mode);
    if (mode == WIFI_MODE_APSTA) {
        esp_wifi_set_mode(WIFI_MODE_STA);
    } else if (mode == WIFI_MODE_AP) {
        esp_wifi_set_mode(WIFI_MODE_NULL);
    }
    s_ap_active = false;
    if (!s_sta_connected) board_led_wifi(false);
    ESP_LOGI(TAG, "SoftAP disabled to save power and eliminate 2.4GHz RF contention");
}

static void ensure_sta_scan_mode(void) {
    wifi_mode_t mode = WIFI_MODE_NULL;
    if (esp_wifi_get_mode(&mode) != ESP_OK) return;
    if (mode == WIFI_MODE_AP) {
        esp_wifi_set_mode(WIFI_MODE_APSTA);
    } else if (mode == WIFI_MODE_NULL) {
        esp_wifi_set_mode(WIFI_MODE_STA);
    }
}

static void harvest_scan_results(void) {
    uint16_t ap_count = 0;
    if (esp_wifi_scan_get_ap_num(&ap_count) != ESP_OK) {
        esp_wifi_clear_ap_list();
        return;
    }

    if (ap_count == 0) {
        esp_wifi_clear_ap_list();
        std::lock_guard<std::mutex> lock(s_net_mutex);
        s_scan_results.clear();
        return;
    }

    if (ap_count > 32) ap_count = 32;
    std::vector<wifi_ap_record_t> ap_records(ap_count);
    if (esp_wifi_scan_get_ap_records(&ap_count, ap_records.data()) != ESP_OK) {
        esp_wifi_clear_ap_list();
        return;
    }

    std::lock_guard<std::mutex> lock(s_net_mutex);
    s_scan_results.clear();
    for (uint16_t i = 0; i < ap_count; i++) {
        char clean_ssid[33] = {0};
        memcpy(clean_ssid, ap_records[i].ssid, 32);
        clean_ssid[32] = '\0';
        if (clean_ssid[0] == '\0') continue;

        std::string ssid(clean_ssid);
        // Deduplicate multiple BSSIDs for the same SSID (keep strongest RSSI)
        bool updated_existing = false;
        for (auto& existing : s_scan_results) {
            if (existing.ssid == ssid) {
                if (ap_records[i].rssi > existing.rssi) {
                    existing.rssi = ap_records[i].rssi;
                }
                updated_existing = true;
                break;
            }
        }
        if (updated_existing) continue;

        bool in_known = false;
        for (const auto& kn : s_known_networks) {
            if (kn.ssid == ssid) {
                in_known = true;
                break;
            }
        }
        s_scan_results.push_back({ssid, ap_records[i].rssi, static_cast<uint8_t>(ap_records[i].authmode), in_known});
    }
}

// Lightweight, non-blocking event handler: NEVER call MQTT, LittleFS, or CAN engine directly on sys_evt stack!
static void wifi_event_handler(void* arg, esp_event_base_t event_base, int32_t event_id, void* event_data) {
    if (event_base == WIFI_EVENT) {
        if (event_id == WIFI_EVENT_STA_START || event_id == WIFI_EVENT_STA_CONNECTED) {
            esp_wifi_set_ps(WIFI_PS_NONE);
        } else if (event_id == WIFI_EVENT_STA_DISCONNECTED) {
            bool was_connected = s_sta_connected.exchange(false);
            {
                std::lock_guard<std::mutex> lock(s_net_mutex);
                s_cur_sta_ip = "0.0.0.0";
            }
            if (!s_ap_active) board_led_wifi(false);

            auto* disc = static_cast<wifi_event_sta_disconnected_t*>(event_data);
            s_last_disconnect_reason.store(disc ? disc->reason : 0);
            ESP_LOGW(TAG, "Wi-Fi disconnected (reason %d)", disc ? disc->reason : -1);

            if (was_connected) {
                xEventGroupSetBits(s_wifi_event_group, WIFI_FAIL_BIT | DEFER_DISCONN_BIT);
            } else {
                xEventGroupSetBits(s_wifi_event_group, WIFI_FAIL_BIT);
            }
        } else if (event_id == WIFI_EVENT_AP_STACONNECTED) {
            auto* event = static_cast<wifi_event_ap_staconnected_t*>(event_data);
            {
                std::lock_guard<std::mutex> lock(s_net_mutex);
                snprintf(s_deferred_ap_mac, sizeof(s_deferred_ap_mac), "%02X:%02X:%02X:%02X:%02X:%02X",
                         event->mac[0], event->mac[1], event->mac[2],
                         event->mac[3], event->mac[4], event->mac[5]);
            }
            xEventGroupSetBits(s_wifi_event_group, DEFER_AP_STACONN_BIT);
        } else if (event_id == WIFI_EVENT_AP_STADISCONNECTED) {
            auto* event = static_cast<wifi_event_ap_stadisconnected_t*>(event_data);
            {
                std::lock_guard<std::mutex> lock(s_net_mutex);
                snprintf(s_deferred_ap_mac, sizeof(s_deferred_ap_mac), "%02X:%02X:%02X:%02X:%02X:%02X",
                         event->mac[0], event->mac[1], event->mac[2],
                         event->mac[3], event->mac[4], event->mac[5]);
            }
            xEventGroupSetBits(s_wifi_event_group, DEFER_AP_STADISC_BIT);
        } else if (event_id == WIFI_EVENT_SCAN_DONE) {
            // Only harvest scans initiated by network_mgr (do not steal records from blocking serial_cli scans)
            if (s_is_scanning.load()) {
                auto* scan_done = static_cast<wifi_event_sta_scan_done_t*>(event_data);
                bool ok = (!scan_done || scan_done->status == 0);
                if (ok) {
                    harvest_scan_results();
                } else {
                    esp_wifi_clear_ap_list();
                    ESP_LOGW(TAG, "Wi-Fi scan completed with error status %lu", (unsigned long)scan_done->status);
                }
                s_last_scan_ok.store(ok);
                s_is_scanning = false;
                xEventGroupSetBits(s_wifi_event_group, WIFI_SCAN_DONE_BIT);
            }
        }
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        esp_wifi_set_ps(WIFI_PS_NONE);
        auto* event = static_cast<ip_event_got_ip_t*>(event_data);
        char ip_str[16], gw_str[16], mask_str[16];
        esp_ip4addr_ntoa(&event->ip_info.ip, ip_str, sizeof(ip_str));
        esp_ip4addr_ntoa(&event->ip_info.gw, gw_str, sizeof(gw_str));
        esp_ip4addr_ntoa(&event->ip_info.netmask, mask_str, sizeof(mask_str));

        {
            std::lock_guard<std::mutex> lock(s_net_mutex);
            s_cur_sta_ip = ip_str;
            s_cur_sta_gw = gw_str;
            s_cur_sta_mask = mask_str;
        }
        s_sta_connected = true;
        s_ap_standby_paused.store(false, std::memory_order_relaxed);
        if (power_mgr_get_tier() == POWER_TIER_ACTIVE) {
            board_led_wifi(true);
        }

        wifi_ap_record_t ap_info;
        if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
            s_cur_sta_rssi.store(ap_info.rssi);
        }

        xEventGroupSetBits(s_wifi_event_group, WIFI_CONNECTED_BIT | DEFER_GOT_IP_BIT);
    }
}

static void process_deferred_network_events(void) {
    EventBits_t bits = xEventGroupClearBits(s_wifi_event_group,
        DEFER_GOT_IP_BIT | DEFER_DISCONN_BIT | DEFER_AP_STACONN_BIT | DEFER_AP_STADISC_BIT);

    if (bits & DEFER_DISCONN_BIT) {
        std::string ssid_copy;
        {
            std::lock_guard<std::mutex> lock(s_net_mutex);
            ssid_copy = s_cur_sta_ssid;
        }
        mqtt_mgr_on_wifi_disconnect();
        can_engine_on_device_event("wifi_disconnected", ssid_copy, 0);
    }

    if (bits & DEFER_GOT_IP_BIT) {
        std::string ssid_copy, ip_copy;
        ApFallbackMode ap_mode_copy = AP_MODE_AUTO;
        {
            std::lock_guard<std::mutex> lock(s_net_mutex);
            ssid_copy = s_cur_sta_ssid;
            ip_copy = s_cur_sta_ip;
            ap_mode_copy = s_ap_mode;
            s_last_connected_ssid = s_cur_sta_ssid;
            s_target_ssid = s_cur_sta_ssid;
            s_switch_state = "connected";
            s_switch_error.clear();
            for (const auto& kn : s_known_networks) {
                if (kn.ssid == s_cur_sta_ssid) {
                    s_last_connected_prio = kn.priority;
                    break;
                }
            }
        }
        s_switching.store(false);
        int8_t rssi = s_cur_sta_rssi.load();
        ESP_LOGI(TAG, "Connected to '%s' (IP: %s, RSSI: %d dBm)", ssid_copy.c_str(), ip_copy.c_str(), (int)rssi);

        const std::string mdns_host = build_mdns_host();
        const bool ap_currently_active = s_ap_active.load();
        const bool will_stop_ap = (ap_mode_copy == AP_MODE_AUTO && ap_currently_active);
        if (will_stop_ap) {
            s_ap_stopping.store(true);
        }

        // Notify connected web clients (including SoftAP onboarding browsers) BEFORE tearing down SoftAP
        broadcast_ws_wifi_event("connected", ssid_copy, ip_copy, mdns_host, ap_currently_active, will_stop_ap);

        if (will_stop_ap) {
            // Grace window (~3.5s) so SoftAP clients receive the new IP & mDNS host via WS or /api/wifi/status
            for (int i = 0; i < 35; ++i) {
                if (s_net_shutting_down.load(std::memory_order_relaxed)) break;
                vTaskDelay(pdMS_TO_TICKS(100));
            }
            stop_softap();
            s_ap_stopping.store(false);
        }
        mqtt_mgr_on_wifi_connect();
        can_engine_on_device_event("wifi_connected", ssid_copy, rssi);
    }

    if (bits & DEFER_AP_STACONN_BIT) {
        char mac_copy[18];
        {
            std::lock_guard<std::mutex> lock(s_net_mutex);
            memcpy(mac_copy, s_deferred_ap_mac, sizeof(mac_copy));
        }
        int8_t sta_rssi = -50;
        wifi_sta_list_t sta_list = {};
        if (esp_wifi_ap_get_sta_list(&sta_list) == ESP_OK && sta_list.num > 0) {
            sta_rssi = sta_list.sta[sta_list.num - 1].rssi;
        }
        can_engine_on_device_event("ap_client_connected", mac_copy, sta_rssi);
    }

    if (bits & DEFER_AP_STADISC_BIT) {
        char mac_copy[18];
        {
            std::lock_guard<std::mutex> lock(s_net_mutex);
            memcpy(mac_copy, s_deferred_ap_mac, sizeof(mac_copy));
        }
        can_engine_on_device_event("ap_client_disconnected", mac_copy, 0);
    }
}

static void network_roam_task(void* pvParameters) {
    ESP_LOGI(TAG, "Network roaming & watchdog task started");
    uint8_t high_prio_hold_retries = 0;
    uint8_t empty_scan_streak = 0;
    uint32_t roam_wait_ms = 5000;
    uint64_t next_scan_due_ms = 0;
    uint64_t ap_standby_idle_since_ms = 0;
    uint64_t last_ap_client_seen_ms = 0;

    while (true) {
        if (s_net_shutting_down.load(std::memory_order_relaxed)) {
            vTaskDelay(pdMS_TO_TICKS(200));
            continue;
        }
        process_deferred_network_events();

        if (!s_net_standby.load(std::memory_order_relaxed)) {
            ap_standby_idle_since_ms = 0;
            s_ap_standby_paused.store(false, std::memory_order_relaxed);
            if (empty_scan_streak > 2) {
                empty_scan_streak = 2;
            }
        }

        // Explicit user-initiated network switch (onboarding finish or Wi-Fi manager):
        // Runs even when a client is connected to SoftAP or STA is currently on another network.
        if (s_force_connect_pending.load() && !s_net_shutting_down.load(std::memory_order_relaxed)) {
            KnownNetwork explicit_target;
            bool found_target = false;
            std::string requested_ssid;
            {
                std::lock_guard<std::mutex> lock(s_net_mutex);
                requested_ssid = s_target_ssid;
                for (const auto& kn : s_known_networks) {
                    if (kn.ssid == requested_ssid) {
                        explicit_target = kn;
                        found_target = true;
                        break;
                    }
                }
            }

            const std::string mdns_host = build_mdns_host();
            if (found_target) {
                // Announce switch over WS while still on current link, then wait grace window for flush
                broadcast_ws_wifi_event("switching", explicit_target.ssid, "", mdns_host, s_ap_active.load(), false);

                uint32_t now_tick = (uint32_t)xTaskGetTickCount();
                uint32_t not_before = s_force_connect_not_before_tick.load();
                int32_t remain_ticks = (int32_t)(not_before - now_tick);
                if (remain_ticks > 0) {
                    if (remain_ticks > (int32_t)pdMS_TO_TICKS(1500)) {
                        remain_ticks = (int32_t)pdMS_TO_TICKS(1500);
                    }
                    vTaskDelay((TickType_t)remain_ticks);
                }

                if (!s_net_shutting_down.load(std::memory_order_relaxed)) {
                    s_force_connect_pending.store(false);

                    // Stop any active scan before switching
                    if (s_is_scanning.exchange(false)) {
                        esp_wifi_scan_stop();
                        esp_wifi_clear_ap_list();
                    }

                    ESP_LOGI(TAG, "Executing explicit Wi-Fi switch to '%s' (Priority=%d)",
                             explicit_target.ssid.c_str(), explicit_target.priority);

                    ensure_sta_scan_mode();
                    wifi_config_t sta_config = {};
                    strncpy(reinterpret_cast<char*>(sta_config.sta.ssid), explicit_target.ssid.c_str(), sizeof(sta_config.sta.ssid) - 1);
                    strncpy(reinterpret_cast<char*>(sta_config.sta.password), explicit_target.password.c_str(), sizeof(sta_config.sta.password) - 1);
                    sta_config.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
                    sta_config.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
                    sta_config.sta.threshold.rssi = -88;
                    sta_config.sta.threshold.authmode = explicit_target.password.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
                    sta_config.sta.listen_interval = 1;
                    sta_config.sta.pmf_cfg.capable = true;
                    sta_config.sta.pmf_cfg.required = false;

                    bool connected = false;
                    uint8_t last_reason = 0;
                    s_is_connecting = true;

                    for (int attempt = 0; attempt < 2 && !connected; ++attempt) {
                        if (s_net_shutting_down.load(std::memory_order_relaxed)) break;
                        s_last_disconnect_reason.store(0);
                        esp_wifi_disconnect();
                        vTaskDelay(pdMS_TO_TICKS(150));
                        xEventGroupClearBits(s_wifi_event_group, WIFI_CONNECTED_BIT | WIFI_FAIL_BIT);

                        {
                            std::lock_guard<std::mutex> lock(s_net_mutex);
                            s_cur_sta_ssid = explicit_target.ssid;
                        }
                        esp_wifi_set_config(WIFI_IF_STA, &sta_config);
                        esp_wifi_connect();

                        EventBits_t conn_bits = xEventGroupWaitBits(s_wifi_event_group,
                            WIFI_CONNECTED_BIT | WIFI_FAIL_BIT,
                            pdTRUE, pdFALSE, pdMS_TO_TICKS(8000));

                        if (conn_bits & WIFI_CONNECTED_BIT) {
                            connected = true;
                            high_prio_hold_retries = 0;
                            break;
                        }
                        last_reason = s_last_disconnect_reason.load();
                        if (is_auth_failure_reason(last_reason)) {
                            break; // Do not retry obvious wrong password
                        }
                        if (attempt == 0) {
                            ESP_LOGW(TAG, "Explicit connect attempt 1 to '%s' failed (reason %u); retrying once",
                                     explicit_target.ssid.c_str(), (unsigned)last_reason);
                            vTaskDelay(pdMS_TO_TICKS(300));
                        }
                    }

                    s_is_connecting = false;

                    if (connected) {
                        process_deferred_network_events();
                        roam_wait_ms = 5000;
                    } else {
                        esp_wifi_disconnect();
                        vTaskDelay(pdMS_TO_TICKS(100));
                        std::string err_msg = describe_disconnect_reason(last_reason);
                        ESP_LOGW(TAG, "Explicit switch to '%s' failed: %s", explicit_target.ssid.c_str(), err_msg.c_str());

                        ApFallbackMode ap_mode_copy = AP_MODE_AUTO;
                        {
                            std::lock_guard<std::mutex> lock(s_net_mutex);
                            if (!s_sta_connected) {
                                s_cur_sta_ssid.clear();
                            }
                            s_switch_state = "failed";
                            s_switch_error = err_msg;
                            ap_mode_copy = s_ap_mode;
                        }
                        s_switching.store(false);
                        s_ap_stopping.store(false);

                        if (!s_sta_connected && (ap_mode_copy == AP_MODE_AUTO || ap_mode_copy == AP_MODE_ALWAYS_ON) && !s_ap_active) {
                            start_softap();
                        }
                        broadcast_ws_wifi_event("failed", explicit_target.ssid, "", mdns_host, s_ap_active.load(), false, err_msg);
                        roam_wait_ms = 20000; // Keep SoftAP calm after failed explicit attempt
                    }
                }
            } else {
                s_force_connect_pending.store(false);
                {
                    std::lock_guard<std::mutex> lock(s_net_mutex);
                    s_switch_state = "failed";
                    s_switch_error = "Requested network not found in saved list";
                }
                s_switching.store(false);
            }
        }

        if (!s_sta_connected && !s_net_shutting_down.load(std::memory_order_relaxed)) {
            std::vector<KnownNetwork> targets;
            std::string prev_ssid;
            int prev_prio = 0;
            {
                std::lock_guard<std::mutex> lock(s_net_mutex);
                targets = s_known_networks;
                prev_ssid = s_last_connected_ssid;
                prev_prio = s_last_connected_prio;
            }

            wifi_sta_list_t ap_stas = {};
            bool has_ap_client = (s_ap_active && esp_wifi_ap_get_sta_list(&ap_stas) == ESP_OK && ap_stas.num > 0);
            const uint64_t scan_now_ms = static_cast<uint64_t>(esp_timer_get_time() / 1000ULL);
            if (has_ap_client) {
                last_ap_client_seen_ms = scan_now_ms;
            }
            const bool scan_due = (next_scan_due_ms == 0) || (scan_now_ms >= next_scan_due_ms);

            if (scan_due && !targets.empty() && !has_ap_client && !s_is_scanning.exchange(true)) {
                // Ensure STA is cleanly idle before starting an active scan
                s_scan_start_tick.store((uint32_t)xTaskGetTickCount());
                ensure_sta_scan_mode();
                esp_wifi_disconnect();
                vTaskDelay(pdMS_TO_TICKS(100));

                xEventGroupClearBits(s_wifi_event_group, WIFI_SCAN_DONE_BIT);

                // Active probe scan (home_chan_dwell_time keeps SoftAP & BT coexistence stable)
                wifi_scan_config_t scan_cfg = {};
                scan_cfg.show_hidden = false;
                scan_cfg.scan_type = WIFI_SCAN_TYPE_ACTIVE;
                scan_cfg.scan_time.active.min = 0;
                scan_cfg.scan_time.active.max = 120;
                scan_cfg.home_chan_dwell_time = 50;

                if (esp_wifi_scan_start(&scan_cfg, false) == ESP_OK) {
                    EventBits_t bits = xEventGroupWaitBits(s_wifi_event_group, WIFI_SCAN_DONE_BIT, pdTRUE, pdFALSE, pdMS_TO_TICKS(6000));
                    if ((bits & WIFI_SCAN_DONE_BIT) && s_last_scan_ok.load()) {
                        // 2. Rank candidate networks (results harvested in WIFI_EVENT_SCAN_DONE)
                        std::vector<std::pair<KnownNetwork, int8_t>> candidates;
                        {
                            std::lock_guard<std::mutex> lock(s_net_mutex);
                            for (const auto& scan_ap : s_scan_results) {
                                for (const auto& kn : targets) {
                                    if (kn.ssid == scan_ap.ssid) {
                                        // Ignore very weak low-priority guest networks (<-82 dBm)
                                        if (scan_ap.rssi < -82 && kn.priority < 50) continue;
                                        candidates.push_back({kn, scan_ap.rssi});
                                        break;
                                    }
                                }
                            }
                        }

                        // Sort by priority DESC, then RSSI DESC
                        std::sort(candidates.begin(), candidates.end(), [](const auto& a, const auto& b) {
                            if (a.first.priority != b.first.priority) {
                                return a.first.priority > b.first.priority;
                            }
                            return a.second > b.second;
                        });

                        // 3. Sticky Hotspot Hold: if we just dropped from a priority >= 50 network (e.g. mobile hotspot)
                        // and only low-priority (< 50) networks are visible in this scan pass, wait 2 scan cycles
                        // and directly probe the hotspot SSID before falling back to a priority 25 guest network!
                        if (!prev_ssid.empty() && prev_prio >= 50 && high_prio_hold_retries < 2) {
                            bool high_prio_seen = false;
                            for (const auto& c : candidates) {
                                if (c.first.priority >= 50) {
                                    high_prio_seen = true;
                                    break;
                                }
                            }
                            if (!high_prio_seen) {
                                for (const auto& kn : targets) {
                                    if (kn.ssid == prev_ssid) {
                                        high_prio_hold_retries++;
                                        ESP_LOGI(TAG, "Holding for priority %d network '%s' (attempt %u/2) before falling back to lower priority",
                                                 prev_prio, prev_ssid.c_str(), (unsigned)high_prio_hold_retries);
                                        candidates.insert(candidates.begin(), {kn, -70});
                                        break;
                                    }
                                }
                            }
                        }

                        if (candidates.empty()) {
                            if (empty_scan_streak < 8) {
                                empty_scan_streak++;
                            }
                            if (s_net_standby.load(std::memory_order_relaxed)) {
                                uint32_t shift = (empty_scan_streak > 1) ? std::min<uint32_t>(empty_scan_streak - 1U, 4U) : 0U;
                                roam_wait_ms = std::min<uint32_t>(20000U << shift, STANDBY_SCAN_MAX_WAIT_MS);
                            } else {
                                roam_wait_ms = (empty_scan_streak >= 2) ? ACTIVE_SCAN_MAX_WAIT_MS : 20000U;
                            }
                        } else {
                            empty_scan_streak = 0;
                            roam_wait_ms = 5000;
                        }

                        // 4. Attempt association with best ranked candidates
                        bool connected = false;
                        for (const auto& cand : candidates) {
                            // If holding for high-priority network, skip low-priority candidates during hold window
                            if (high_prio_hold_retries > 0 && high_prio_hold_retries <= 2 && cand.first.priority < 50) {
                                continue;
                            }

                            ESP_LOGI(TAG, "Attempting connection to '%s' (Priority=%d, RSSI=%d)",
                                     cand.first.ssid.c_str(), cand.first.priority, cand.second);

                            wifi_config_t sta_config = {};
                            strncpy(reinterpret_cast<char*>(sta_config.sta.ssid), cand.first.ssid.c_str(), sizeof(sta_config.sta.ssid) - 1);
                            strncpy(reinterpret_cast<char*>(sta_config.sta.password), cand.first.password.c_str(), sizeof(sta_config.sta.password) - 1);
                            sta_config.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
                            sta_config.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
                            sta_config.sta.threshold.rssi = -85;
                            sta_config.sta.threshold.authmode = cand.first.password.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
                            sta_config.sta.listen_interval = 1;
                            sta_config.sta.pmf_cfg.capable = true;
                            sta_config.sta.pmf_cfg.required = false;

                            {
                                std::lock_guard<std::mutex> lock(s_net_mutex);
                                s_cur_sta_ssid = cand.first.ssid;
                                s_target_ssid = cand.first.ssid;
                                s_switch_state = "switching";
                                s_switch_error.clear();
                            }
                            s_switching.store(true);
                            broadcast_ws_wifi_event("switching", cand.first.ssid, "", build_mdns_host(), s_ap_active.load(), false);

                            s_is_connecting = true;
                            esp_wifi_disconnect();
                            vTaskDelay(pdMS_TO_TICKS(150));
                            xEventGroupClearBits(s_wifi_event_group, WIFI_CONNECTED_BIT | WIFI_FAIL_BIT);

                            esp_wifi_set_config(WIFI_IF_STA, &sta_config);
                            esp_wifi_connect();

                            EventBits_t conn_bits = xEventGroupWaitBits(s_wifi_event_group,
                                WIFI_CONNECTED_BIT | WIFI_FAIL_BIT,
                                pdTRUE, pdFALSE, pdMS_TO_TICKS(8000));

                            if (conn_bits & WIFI_CONNECTED_BIT) {
                                connected = true;
                                high_prio_hold_retries = 0;
                                s_is_connecting = false;
                                break;
                            } else {
                                // Cleanly abort in-flight association before moving on
                                esp_wifi_disconnect();
                                vTaskDelay(pdMS_TO_TICKS(100));
                                s_is_connecting = false;
                            }
                        }

                        if (!connected) {
                            s_switching.store(false);
                            {
                                std::lock_guard<std::mutex> lock(s_net_mutex);
                                if (s_switch_state == "switching") {
                                    s_switch_state = "idle";
                                }
                            }
                        }
                        if (!connected && high_prio_hold_retries >= 2) {
                            high_prio_hold_retries = 0; // Release hold so next cycle allows low-priority fallback
                        }
                    } else if (!(bits & WIFI_SCAN_DONE_BIT)) {
                        esp_wifi_scan_stop();
                        esp_wifi_clear_ap_list();
                        s_is_scanning = false;
                    }
                } else {
                    s_is_scanning = false;
                }
                next_scan_due_ms = static_cast<uint64_t>(esp_timer_get_time() / 1000ULL) + roam_wait_ms;
            }

            process_deferred_network_events();

            ApFallbackMode cur_ap_mode = AP_MODE_AUTO;
            {
                std::lock_guard<std::mutex> lock(s_net_mutex);
                cur_ap_mode = s_ap_mode;
            }
            const bool in_standby = s_net_standby.load(std::memory_order_relaxed);
            wifi_sta_list_t ap_stas_post = {};
            const bool ap_has_client_now = (s_ap_active && esp_wifi_ap_get_sta_list(&ap_stas_post) == ESP_OK && ap_stas_post.num > 0);
            const uint64_t now_ms = static_cast<uint64_t>(esp_timer_get_time() / 1000ULL);
            if (ap_has_client_now) {
                last_ap_client_seen_ms = now_ms;
            }

            // Never leave SoftAP paused if no saved networks remain, AP mode changed, or Active tier resumed
            if (targets.empty() || cur_ap_mode != AP_MODE_AUTO || !in_standby) {
                s_ap_standby_paused.store(false, std::memory_order_relaxed);
            }

            // Auto-pause idle SoftAP in Tier 2 Standby after 5 min with 0 clients when saved networks exist
            // (eliminates continuous 2.4 GHz beacon TX & WIFI_PS_NONE burn while parked away from home).
            if (!s_sta_connected && in_standby && cur_ap_mode == AP_MODE_AUTO &&
                !targets.empty() && !ap_has_client_now && !s_switching.load()) {
                if (s_ap_active) {
                    if (ap_standby_idle_since_ms == 0) {
                        const uint64_t standby_since = s_net_standby_since_ms.load(std::memory_order_relaxed);
                        uint64_t base_since = (standby_since > last_ap_client_seen_ms) ? standby_since : last_ap_client_seen_ms;
                        ap_standby_idle_since_ms = (base_since != 0 && base_since <= now_ms) ? base_since : now_ms;
                    }
                    if ((now_ms - ap_standby_idle_since_ms) >= STANDBY_AP_IDLE_PAUSE_MS) {
                        stop_softap();
                        s_ap_standby_paused.store(true, std::memory_order_relaxed);
                        if (!s_is_scanning.load()) {
                            esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
                        }
                        power_mgr_notify_state_changed();
                        ESP_LOGI(TAG, "Standby away-from-home: paused idle SoftAP after %lus with 0 clients (car wake/BLE restores)",
                                 (unsigned long)(STANDBY_AP_IDLE_PAUSE_MS / 1000U));
                    }
                } else if (s_ap_standby_paused.load(std::memory_order_relaxed) && !s_is_scanning.load()) {
                    // Restore disconnected STA modem sleep after periodic backoff scans
                    esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
                    power_mgr_notify_state_changed();
                }
            } else {
                ap_standby_idle_since_ms = 0;
            }

            // Fallback SoftAP if disconnected and mode permits (unless auto-paused in Standby away from home)
            if (!s_sta_connected && (cur_ap_mode == AP_MODE_AUTO || cur_ap_mode == AP_MODE_ALWAYS_ON)) {
                const bool paused_auto = (cur_ap_mode == AP_MODE_AUTO) && s_ap_standby_paused.load(std::memory_order_relaxed);
                if (!s_ap_active && !paused_auto) {
                    start_softap();
                }
            }
        } else {
            empty_scan_streak = 0;
            ap_standby_idle_since_ms = 0;
            next_scan_due_ms = 0;
            roam_wait_ms = 5000;
        }

        uint32_t wait_ms = roam_wait_ms;
        if (!s_sta_connected) {
            const uint64_t wait_now_ms = static_cast<uint64_t>(esp_timer_get_time() / 1000ULL);
            if (next_scan_due_ms > wait_now_ms) {
                wait_ms = static_cast<uint32_t>(std::min<uint64_t>(next_scan_due_ms - wait_now_ms, roam_wait_ms));
            }
            if (s_ap_active && ap_standby_idle_since_ms != 0 && wait_now_ms >= ap_standby_idle_since_ms) {
                const uint64_t ap_elapsed = wait_now_ms - ap_standby_idle_since_ms;
                if (ap_elapsed < STANDBY_AP_IDLE_PAUSE_MS) {
                    const uint32_t rem_ap_ms = static_cast<uint32_t>(STANDBY_AP_IDLE_PAUSE_MS - ap_elapsed);
                    if (rem_ap_ms < wait_ms) wait_ms = rem_ap_ms;
                } else {
                    wait_ms = 100U;
                }
            }
            if (wait_ms < 100U) wait_ms = 100U;
        }

        // Wait up to wait_ms, waking immediately if any deferred network event or trigger fires
        EventBits_t wake_bits = xEventGroupWaitBits(s_wifi_event_group,
            DEFER_GOT_IP_BIT | DEFER_DISCONN_BIT | DEFER_AP_STACONN_BIT | DEFER_AP_STADISC_BIT | WIFI_TRIGGER_ROAM_BIT,
            pdTRUE, pdFALSE, pdMS_TO_TICKS(wait_ms));

        if (s_net_shutting_down.load(std::memory_order_relaxed)) {
            vTaskDelay(pdMS_TO_TICKS(200));
            continue;
        }

        if (wake_bits & WIFI_TRIGGER_ROAM_BIT) {
            empty_scan_streak = 0;
            next_scan_due_ms = 0;
            roam_wait_ms = 500; // Immediate scan and roam requested
        }

        if (wake_bits != 0) {
            process_deferred_network_events();
        }

        if (s_sta_connected) {
            if (uds_engine_is_vehicle_awake()) {
                wifi_ps_type_t cur_ps = WIFI_PS_MIN_MODEM;
                if (esp_wifi_get_ps(&cur_ps) != ESP_OK || cur_ps != WIFI_PS_NONE) {
                    esp_wifi_set_ps(WIFI_PS_NONE);
                }
            }
            static uint8_t s_weak_rssi_count = 0;
            wifi_ap_record_t ap_info;
            if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
                s_cur_sta_rssi.store(ap_info.rssi);
                if (ap_info.rssi < -78) {
                    if (++s_weak_rssi_count >= 3) {
                        ESP_LOGW(TAG, "STA RSSI weak (%d dBm for 15s); roaming to stronger BSSID", (int)ap_info.rssi);
                        s_weak_rssi_count = 0;
                        esp_wifi_disconnect();
                    }
                } else {
                    s_weak_rssi_count = 0;
                }
            } else {
                s_sta_connected = false;
                s_weak_rssi_count = 0;
            }
            mqtt_mgr_watchdog();
        }
    }
}

esp_err_t network_mgr_init(void) {
    ESP_LOGI(TAG, "Initializing CAN Do Network Manager...");

    s_wifi_event_group = xEventGroupCreate();

    load_settings_from_fs();

    s_netif_sta = esp_netif_create_default_wifi_sta();
    s_netif_ap = esp_netif_create_default_wifi_ap();

    if (!g_device_id.empty()) {
        esp_netif_set_hostname(s_netif_sta, g_device_id.c_str());
        esp_netif_set_hostname(s_netif_ap, g_device_id.c_str());
        ESP_LOGI(TAG, "Network hostname configured: %s", g_device_id.c_str());

        if (s_ap_ssid == "CAN Do") {
            auto dash = g_device_id.find_last_of('-');
            if (dash != std::string::npos) {
                s_ap_ssid = "CAN Do-" + g_device_id.substr(dash + 1);
            }
        }
    }

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));

    ESP_ERROR_CHECK(esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, &wifi_event_handler, nullptr, nullptr));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &wifi_event_handler, nullptr, nullptr));

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));

    if (s_ap_mode != AP_MODE_DISABLED) {
        wifi_config_t ap_config = {};
        strncpy(reinterpret_cast<char*>(ap_config.ap.ssid), s_ap_ssid.c_str(), sizeof(ap_config.ap.ssid) - 1);
        strncpy(reinterpret_cast<char*>(ap_config.ap.password), s_ap_pass.c_str(), sizeof(ap_config.ap.password) - 1);
        ap_config.ap.authmode = s_ap_pass.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
        ap_config.ap.max_connection = 4;
        ap_config.ap.channel = 1;
        ap_config.ap.ssid_hidden = 0;
        ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap_config));
        s_ap_active = true;
        board_led_wifi(true);
    }

    ESP_ERROR_CHECK(esp_wifi_start());
    esp_wifi_set_ps(WIFI_PS_NONE);
    ESP_LOGI(TAG, "Wi-Fi started. SoftAP '%s' ready (modem sleep disabled).", s_ap_ssid.c_str());

    // 6144 stack size so deferred MQTT/CAN automation callbacks have plenty of headroom
    xTaskCreate(network_roam_task, "net_roam", 6144, nullptr, 3, nullptr);

    return ESP_OK;
}

NetworkStatusInfo network_mgr_get_status(void) {
    NetworkStatusInfo info;
    info.sta_connected = s_sta_connected.load();
    if (info.sta_connected) {
        wifi_ap_record_t ap_info;
        if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
            s_cur_sta_rssi.store(ap_info.rssi);
        }
    }
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        info.sta_ssid = s_cur_sta_ssid;
        info.sta_ip = s_cur_sta_ip;
        info.sta_gw = s_cur_sta_gw;
        info.sta_mask = s_cur_sta_mask;
        info.ap_ssid = s_ap_ssid;
        info.ap_mode = s_ap_mode;
        info.has_ap_password = !s_ap_pass.empty();
        info.target_ssid = s_target_ssid;
        info.switch_state = s_switch_state;
        info.switch_error = s_switch_error;
    }
    info.sta_rssi = s_cur_sta_rssi.load();
    info.ap_active = s_ap_active.load();
    info.ap_ip = "192.168.4.1";
    info.switching = s_switching.load();
    info.ap_stopping = s_ap_stopping.load();
    info.mdns_host = build_mdns_host();

    wifi_sta_list_t sta_list;
    if (info.ap_active && esp_wifi_ap_get_sta_list(&sta_list) == ESP_OK) {
        info.ap_clients = sta_list.num;
    } else {
        info.ap_clients = 0;
    }

    return info;
}

std::vector<KnownNetwork> network_mgr_get_known_networks(void) {
    std::lock_guard<std::mutex> lock(s_net_mutex);
    return s_known_networks;
}

bool network_mgr_add_known_network(const std::string& ssid, const std::string& password, int priority, bool keep_existing_password, bool connect_now) {
    if (ssid.empty() || ssid.size() > 32 || password.size() > 64) return false;
    if (priority < 1) priority = 1;
    if (priority > 100) priority = 100;

    std::string effective_password = password;
    bool update_nvs_password = true;
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        bool found = false;
        for (auto& kn : s_known_networks) {
            if (kn.ssid == ssid) {
                if (keep_existing_password && password.empty()) {
                    effective_password = kn.password;
                    update_nvs_password = false;
                } else {
                    kn.password = password;
                }
                kn.priority = priority;
                found = true;
                break;
            }
        }
        if (!found) {
            s_known_networks.push_back({ssid, effective_password, priority});
        }
    }
    if (update_nvs_password) {
        if (!cred_store_set_wifi_password(ssid, effective_password)) {
            ESP_LOGE(TAG, "Failed persisting Wi-Fi password for '%s' to NVS", ssid.c_str());
            return false;
        }
    }
    save_settings_to_fs();
    if (connect_now) {
        request_explicit_connect(ssid);
    }
    return true;
}

bool network_mgr_connect_known_network(const std::string& ssid) {
    if (ssid.empty() || ssid.size() > 32) return false;
    bool exists = false;
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        for (const auto& kn : s_known_networks) {
            if (kn.ssid == ssid) {
                exists = true;
                break;
            }
        }
    }
    if (!exists) return false;
    request_explicit_connect(ssid);
    return true;
}

bool network_mgr_remove_known_network(const std::string& ssid) {
    bool removed = false;
    bool is_current = false;
    bool now_empty = false;
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        if (s_sta_connected && s_cur_sta_ssid == ssid) {
            is_current = true;
        }
        auto it = std::remove_if(s_known_networks.begin(), s_known_networks.end(),
            [&ssid](const KnownNetwork& kn) { return kn.ssid == ssid; });
        if (it != s_known_networks.end()) {
            s_known_networks.erase(it, s_known_networks.end());
            removed = true;
        }
        now_empty = s_known_networks.empty();
    }
    if (removed) {
        cred_store_delete_wifi_password(ssid);
        save_settings_to_fs();
        if (is_current) {
            ESP_LOGI(TAG, "Active network '%s' removed; disconnecting STA", ssid.c_str());
            esp_wifi_disconnect();
        }
        if (now_empty) {
            // Never strand device with 0 saved networks and a standby-paused SoftAP
            s_ap_standby_paused.store(false, std::memory_order_relaxed);
            network_mgr_trigger_roam();
        }
    }
    return removed;
}

void network_mgr_set_ap_mode(ApFallbackMode mode) {
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        s_ap_mode = mode;
    }
    save_settings_to_fs();
    if (mode == AP_MODE_DISABLED) {
        s_ap_standby_paused.store(false, std::memory_order_relaxed);
        stop_softap();
    } else if (mode == AP_MODE_ALWAYS_ON && !s_ap_active) {
        s_ap_standby_paused.store(false, std::memory_order_relaxed);
        start_softap();
    }
}

ApFallbackMode network_mgr_get_ap_mode(void) {
    std::lock_guard<std::mutex> lock(s_net_mutex);
    return s_ap_mode;
}

void network_mgr_set_ap_credentials(const std::string& ssid, const std::string& password, bool keep_existing_password) {
    if (ssid.empty() || ssid.size() > 32 || password.size() > 64) return;
    bool update_nvs_password = true;
    std::string effective_password = password;
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        s_ap_ssid = ssid;
        if (keep_existing_password && password.empty()) {
            effective_password = s_ap_pass;
            update_nvs_password = false;
        } else {
            s_ap_pass = password;
        }
    }
    if (update_nvs_password) {
        if (!cred_store_set_ap_password(effective_password)) {
            ESP_LOGE(TAG, "Failed persisting AP password to NVS");
        }
    }
    save_settings_to_fs();
    if (s_ap_active) {
        start_softap();
    }
}

std::string network_mgr_get_ap_password(void) {
    std::lock_guard<std::mutex> lock(s_net_mutex);
    return s_ap_pass;
}

bool network_mgr_start_scan(void) {
    network_mgr_is_scanning();
    if (s_is_connecting.load()) {
        ESP_LOGW(TAG, "Skipping Wi-Fi scan while STA association is in progress");
        return false;
    }
    if (s_is_scanning.exchange(true)) return false;

    s_scan_start_tick.store((uint32_t)xTaskGetTickCount());
    ensure_sta_scan_mode();
    esp_wifi_set_ps(WIFI_PS_NONE);
    if (s_wifi_event_group) {
        xEventGroupClearBits(s_wifi_event_group, WIFI_SCAN_DONE_BIT);
    }

    wifi_scan_config_t scan_cfg = {};
    scan_cfg.show_hidden = false;
    scan_cfg.scan_type = WIFI_SCAN_TYPE_ACTIVE;
    scan_cfg.scan_time.active.min = 0;
    scan_cfg.scan_time.active.max = 120;
    scan_cfg.home_chan_dwell_time = 50;

    esp_err_t err = esp_wifi_scan_start(&scan_cfg, false);
    if (err == ESP_ERR_WIFI_STATE && !s_sta_connected.load() && !s_is_connecting.load()) {
        esp_wifi_disconnect();
        vTaskDelay(pdMS_TO_TICKS(50));
        err = esp_wifi_scan_start(&scan_cfg, false);
    }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Wi-Fi scan start failed: %s (0x%x)", esp_err_to_name(err), (unsigned)err);
        s_is_scanning = false;
        return false;
    }
    return true;
}

bool network_mgr_is_scanning(void) {
    if (s_is_scanning.load() &&
        ((uint32_t)xTaskGetTickCount() - s_scan_start_tick.load()) > pdMS_TO_TICKS(10000)) {
        ESP_LOGW(TAG, "Wi-Fi scan timed out (>10s); resetting scan state");
        esp_wifi_scan_stop();
        esp_wifi_clear_ap_list();
        s_is_scanning = false;
    }
    return s_is_scanning.load();
}

std::vector<WifiScanResult> network_mgr_get_scan_results(void) {
    std::lock_guard<std::mutex> lock(s_net_mutex);
    return s_scan_results;
}

std::vector<WifiConnectedStation> network_mgr_get_ap_stations(void) {
    std::vector<WifiConnectedStation> stations;
    if (!s_ap_active) return stations;

    wifi_sta_list_t sta_list = {};
    if (esp_wifi_ap_get_sta_list(&sta_list) == ESP_OK) {
        for (int i = 0; i < sta_list.num; i++) {
            char mac_str[18];
            snprintf(mac_str, sizeof(mac_str), "%02X:%02X:%02X:%02X:%02X:%02X",
                     sta_list.sta[i].mac[0], sta_list.sta[i].mac[1], sta_list.sta[i].mac[2],
                     sta_list.sta[i].mac[3], sta_list.sta[i].mac[4], sta_list.sta[i].mac[5]);
            stations.push_back({mac_str, sta_list.sta[i].rssi});
        }
    }
    return stations;
}

void network_mgr_on_vehicle_awake(void) {
    s_net_standby.store(false, std::memory_order_relaxed);
    s_net_standby_since_ms.store(0, std::memory_order_relaxed);
    esp_wifi_set_ps(WIFI_PS_NONE);
    bool was_paused = s_ap_standby_paused.exchange(false, std::memory_order_relaxed);
    if (was_paused || !s_sta_connected.load()) {
        network_mgr_trigger_roam();
    }
}

void network_mgr_set_standby(bool standby) {
    bool prev = s_net_standby.exchange(standby, std::memory_order_relaxed);
    if (prev == standby) return;
    if (standby) {
        s_net_standby_since_ms.store(static_cast<uint64_t>(esp_timer_get_time() / 1000ULL), std::memory_order_relaxed);
    } else {
        s_net_standby_since_ms.store(0, std::memory_order_relaxed);
        bool was_paused = s_ap_standby_paused.exchange(false, std::memory_order_relaxed);
        if (was_paused || !s_sta_connected.load()) {
            network_mgr_trigger_roam();
        }
    }
}



void network_mgr_clear_known_networks(void) {
    {
        std::lock_guard<std::mutex> lock(s_net_mutex);
        s_known_networks.clear();
    }
    cred_store_clear_wifi_passwords();
    save_settings_to_fs();
    if (s_sta_connected) {
        esp_wifi_disconnect();
    }
    start_softap();
    ESP_LOGI(TAG, "All known networks cleared. SoftAP active.");
}

void network_mgr_trigger_roam(void) {
    if (s_wifi_event_group) {
        xEventGroupSetBits(s_wifi_event_group, WIFI_TRIGGER_ROAM_BIT);
    }
}

void network_mgr_shutdown(void) {
    if (s_net_shutting_down.exchange(true)) return;
    s_sta_connected = false;
    s_ap_active = false;
    if (s_is_scanning.exchange(false)) {
        esp_wifi_scan_stop();
    }
    if (s_wifi_event_group) {
        xEventGroupSetBits(s_wifi_event_group, WIFI_FAIL_BIT | WIFI_SCAN_DONE_BIT);
    }
    esp_wifi_disconnect();
    esp_wifi_stop();
    board_led_wifi(false);
    ESP_LOGI(TAG, "Wi-Fi stopped for sleep/shutdown");
}
