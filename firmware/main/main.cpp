#include <cstdio>
#include <string>
#include <vector>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_system.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "cJSON.h"
#include "nvs_flash.h"
#include "driver/twai.h"
#include "esp_littlefs.h"
#include "esp_sntp.h"
#include "mqtt_client.h"
#include <ctime>
#include <sys/time.h>

#include "types.h"
#include "parser.h"
#include "can_engine.h"
#include "api.h"
#include "auto_updater.h"
#include "beep.h"
#include "config_server.h"
#include "persistent_settings.h"
#include "cred_store.h"
#include "track_popup.h"
#include "precondition.h"
#include "board_pins.h"
#include "mcp2518fd.h"
#include "mqtt_mgr.h"
#include "network_mgr.h"
#include "gvret_server.h"
#include "vbat_sensor.h"
#include "uds_engine.h"
#include "power_mgr.h"
#include "timezone_mgr.h"
#include "remote_climate.h"
#include "ambient_anim.h"
#include "usb_can.h"
#include "ble_mgr.h"

#include "esp_mac.h"
#include "esp_ota_ops.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "mdns.h"

static const char* TAG = "MAIN";

std::string g_device_id = "can-do";
#define DEVICE_ID g_device_id

static void init_device_id(void) {
#ifdef CONFIG_CAN_DO_DEVICE_IDENTIFIER
    if (strlen(CONFIG_CAN_DO_DEVICE_IDENTIFIER) > 0) {
        g_device_id = CONFIG_CAN_DO_DEVICE_IDENTIFIER;
        ESP_LOGI(TAG, "Device ID configured via Kconfig: %s", g_device_id.c_str());
        return;
    }
#endif
    uint8_t mac[6] = {0};
    if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
        char buf[32];
        snprintf(buf, sizeof(buf), "can-do-%02X%02X", mac[4], mac[5]);
        g_device_id = buf;
    } else {
        g_device_id = "can-do-0000";
    }
    ESP_LOGI(TAG, "Device ID initialized from MAC: %s", g_device_id.c_str());
}

static esp_err_t init_fs(void) {
    esp_vfs_littlefs_conf_t conf = {};
    conf.base_path = "/spiffs";
    conf.partition_label = "storage";
    conf.format_if_mount_failed = true;
    conf.dont_mount = false;

    esp_err_t ret = esp_vfs_littlefs_register(&conf);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to mount LittleFS (%s)", esp_err_to_name(ret));
    }
    return ret;
}

static esp_err_t init_twai(void) {
    esp_err_t ret = ESP_OK;
    const CanTopology topo = can_engine_get_topology();
    const bool can0_fd = resolve_port_is_fd(topo.can0, topo.phy_can0);
    const bool can1_fd = resolve_port_is_fd(topo.can1, topo.phy_can1);
    const bool user_lo = g_sniffer_mode.load() && g_hardware_listen_only.load();
#if CONFIG_IDF_TARGET_ESP32S3
    ret = dual_can_init_with_phy(can0_fd, can1_fd, user_lo, user_lo);
    can_engine_apply_phy_config(true);
    if (ret == ESP_OK && dual_can_is_available(CAN_BUS_0)) {
        ESP_LOGI(TAG, "Dual-CAN MCP2518FD subsystem active on Bus 0 & Bus 1. On-chip TWAI bypassed.");
        return ESP_OK;
    }
    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "Hybrid Dual-CAN: Bus 1 MCP2518FD active; initializing on-chip TWAI for Bus 0...");
    } else {
        ESP_LOGW(TAG, "MCP2518FD not detected, falling back to on-chip TWAI for Bus 0...");
    }
#else
    (void)can0_fd;
    (void)can1_fd;
    (void)user_lo;
    can_engine_apply_phy_config(true);
#endif
    twai_mode_t init_mode = g_twai_requested_mode.load();
    twai_general_config_t g_config = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, init_mode);
    g_config.rx_queue_len = 128;
    g_config.tx_queue_len = 64;
    g_config.alerts_enabled = TWAI_ALERT_BUS_OFF | TWAI_ALERT_BUS_RECOVERED | TWAI_ALERT_RX_QUEUE_FULL;
    twai_timing_config_t t_config = TWAI_TIMING_CONFIG_500KBITS();
    twai_filter_config_t f_config = TWAI_FILTER_CONFIG_ACCEPT_ALL();

    ret = twai_driver_install(&g_config, &t_config, &f_config);
    if (ret != ESP_OK) return ret;
    g_twai_reconfig_pending.store(false);
    return twai_start();
}

static bool s_sntp_initialized = false;
static void time_sync_notification_cb(struct timeval *tv) {
    time_t now = tv->tv_sec;
    rtc_clock_anchor_update((uint64_t)now);
    can_engine_set_time_sync_source(TimeSyncSource::NTP);
    char strftime_buf[64];
    timezone_mgr_format_local(now, strftime_buf, sizeof(strftime_buf));
    ESP_LOGI(TAG, "Time synchronized via NTP: %s (%s)", strftime_buf, timezone_mgr_get_id());
    broadcast_ws_state("system_time", strftime_buf);
}

static void init_sntp(void) {
    if (s_sntp_initialized) return;
    s_sntp_initialized = true;
    ESP_LOGI(TAG, "Initializing SNTP time synchronization (pool.ntp.org, time.google.com, time.cloudflare.com)...");
    esp_sntp_setoperatingmode(SNTP_OPMODE_POLL);
    esp_sntp_setservername(0, "pool.ntp.org");
    esp_sntp_setservername(1, "time.google.com");
    esp_sntp_setservername(2, "time.cloudflare.com");
    esp_sntp_set_time_sync_notification_cb(time_sync_notification_cb);
    esp_sntp_init();
}

static bool s_mdns_initialized = false;
static void init_mdns(void) {
    if (s_mdns_initialized) return;
    esp_err_t err = mdns_init();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "mDNS init failed: %s", esp_err_to_name(err));
        return;
    }
    s_mdns_initialized = true;
    mdns_hostname_set(g_device_id.c_str());
    mdns_instance_name_set("CAN Do Vehicle Interface");
    mdns_service_add(nullptr, "_http", "_tcp", 80, nullptr, 0);
    ESP_LOGI(TAG, "mDNS responder started: http://%s.local", g_device_id.c_str());
}

static void network_ready_task(void* pvParameters) {
    init_sntp();
    init_mdns();
    vTaskDelete(nullptr);
}

static void app_ip_event_handler(void* arg, esp_event_base_t event_base, int32_t event_id, void* event_data) {
    if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        auto event = static_cast<ip_event_got_ip_t*>(event_data);
        ESP_LOGI(TAG, "Network ready. IP: " IPSTR, IP2STR(&event->ip_info.ip));
        if (!s_sntp_initialized || !s_mdns_initialized) {
            if (xTaskCreate(network_ready_task, "net_ready", 4096, nullptr, 3, nullptr) != pdPASS) {
                ESP_LOGE(TAG, "Failed to create net_ready task (internal free: %lu B)",
                         (unsigned long)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
            }
        }
    }
}

#if CONFIG_SPIRAM
static void* psram_cjson_malloc(size_t sz) {
    return heap_caps_malloc_prefer(sz, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT);
}
#endif

extern "C" void app_main(void) {
#if CONFIG_SPIRAM
    cJSON_Hooks cjson_hooks = {
        .malloc_fn = psram_cjson_malloc,
        .free_fn = free
    };
    cJSON_InitHooks(&cjson_hooks);
#endif
    // 0. Initialize WiCAN board hardware (CAN Transceiver STB pin and LEDs)
    board_hardware_init();
    vbat_sensor_init();

    // 1. Core Networking Subsystems (MUST be initialized before any sockets or wifi)
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    ESP_ERROR_CHECK(esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &app_ip_event_handler, nullptr, nullptr));

    // Initialize unique Device ID from hardware MAC (can-do-[last 4 of MAC])
    init_device_id();

    ESP_LOGI(TAG, "CAN Do ESP32 Firmware starting (Device ID: %s)...", g_device_id.c_str());

    // 2. NVS flash (uses hardware HMAC encryption only if already opted-in; never burns eFuses by default)
    ESP_ERROR_CHECK(cred_store_init_nvs());

    // 3. Mount LittleFS, check/persist crash diagnostics, and initialize system timezone
    init_fs();
    init_crash_diagnostics();
    timezone_mgr_init();
    config_server_load_preferences();
    persistent_settings_init();
    mqtt_mgr_init();

    // 4. Network connectivity FIRST (Multi-SSID Roaming, Auto-AP Fallback, 192.168.4.1)
    network_mgr_init();

    // 5. Start Web Server and WS Hook (ensures web UI & OTA are accessible immediately)
    start_webserver();

    // 6. Start GVRET TCP Port 23 Server (SavvyCAN / SavvyLens)
    gvret_server_init(23);

    // 7. Init Subsystems, Command Queues & Load Automations BEFORE opening CAN RX FIFOs
    beep_init();
    precondition_init();
    remote_climate_init();
    ambient_anim_init();
    ble_mgr_init();

    init_can_engine();
    can_engine_load_preferences(false);
    load_catalog_from_fs("/spiffs/catalog.json");
    load_automations_from_fs("/spiffs/automations.json");
    rtc_can_state_restore();
    uds_engine_init();
    auto_updater_init();
    power_mgr_init();
    usb_can_init();

    // 8. Init TWAI / Dual-CAN Hardware and launch RX/TX tasks immediately to prevent boot RX overflow
    ESP_ERROR_CHECK(init_twai());
    // Pin to core 1 so Wi-Fi/lwIP/BLE (core 0) cannot starve the 4000+ fps E-GMP RX drain.
    xTaskCreatePinnedToCore(can_rx_task, "CAN_RX", 8192, nullptr, 5, nullptr, 1);
    xTaskCreate(can_tx_task, "CAN_TX", 6144, nullptr, 4, nullptr);
    xTaskCreate(time_scheduler_task, "TIME_SCHED", 4096, nullptr, 3, nullptr);
#if CONFIG_IDF_TARGET_ESP32S3
    dual_can_clear_boot_overflows();
#endif
    rtc_crash_record_event("boot_complete");

    // Confirm newly flashed OTA firmware image so bootloader cancels rollback
    const esp_partition_t* running_part = esp_ota_get_running_partition();
    esp_ota_img_states_t ota_img_state = ESP_OTA_IMG_UNDEFINED;
    if (running_part && esp_ota_get_state_partition(running_part, &ota_img_state) == ESP_OK &&
        ota_img_state == ESP_OTA_IMG_PENDING_VERIFY) {
        esp_err_t valid_err = esp_ota_mark_app_valid_cancel_rollback();
        if (valid_err == ESP_OK) {
            ESP_LOGI(TAG, "Confirmed OTA firmware boot on partition '%s' (rollback cancelled)", running_part->label);
        } else {
            ESP_LOGW(TAG, "Failed to confirm OTA firmware image: %s", esp_err_to_name(valid_err));
        }
    }

    size_t free_heap = esp_get_free_heap_size();
    size_t internal_free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    ESP_LOGI(TAG, "Hardware & Network Initialization complete. Free heap: %lu bytes (internal DRAM: %lu bytes)",
             (unsigned long)free_heap, (unsigned long)internal_free);
    if (internal_free < 49152) {
        ESP_LOGW(TAG, "Low internal DRAM at boot (%lu bytes < 48 KB); Wi-Fi/MQTT/OTA tasks may fail",
                 (unsigned long)internal_free);
    }
}
