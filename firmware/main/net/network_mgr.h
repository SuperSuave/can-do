#pragma once

#include <string>
#include <vector>
#include <cstdint>
#include "esp_err.h"
#include "esp_wifi_types.h"

enum ApFallbackMode {
    AP_MODE_AUTO = 0,    // Auto teardown when STA gets IP, auto bring up when lost
    AP_MODE_ALWAYS_ON,   // AP remains running alongside STA
    AP_MODE_DISABLED     // AP never turns on
};

struct KnownNetwork {
    std::string ssid;
    std::string password;
    int priority; // 1 - 100 (higher = preferred)
};

struct WifiScanResult {
    std::string ssid;
    int8_t rssi;
    uint8_t authmode;
    bool in_known_list;
};

struct NetworkStatusInfo {
    bool sta_connected;
    std::string sta_ssid;
    std::string sta_ip;
    std::string sta_gw;
    std::string sta_mask;
    int8_t sta_rssi;
    bool ap_active;
    std::string ap_ssid;
    std::string ap_ip;
    int ap_clients;
    ApFallbackMode ap_mode;
    bool has_ap_password;
    bool switching;
    std::string target_ssid;
    std::string switch_state; // "idle", "switching", "connected", "failed"
    std::string switch_error;
    bool ap_stopping;
    std::string mdns_host;
};

// Lifecycle & Control
esp_err_t network_mgr_init(void);
void network_mgr_shutdown(void);
NetworkStatusInfo network_mgr_get_status(void);

// Known Networks Management
std::vector<KnownNetwork> network_mgr_get_known_networks(void);
bool network_mgr_add_known_network(const std::string& ssid, const std::string& password, int priority, bool keep_existing_password = false, bool connect_now = true);
bool network_mgr_connect_known_network(const std::string& ssid);
bool network_mgr_remove_known_network(const std::string& ssid);
void network_mgr_clear_known_networks(void);
void network_mgr_trigger_roam(void);

// AP Settings
void network_mgr_set_ap_mode(ApFallbackMode mode);
ApFallbackMode network_mgr_get_ap_mode(void);
void network_mgr_set_ap_credentials(const std::string& ssid, const std::string& password, bool keep_existing_password = false);
std::string network_mgr_get_ap_password(void);

// Asynchronous Wi-Fi Scanning
bool network_mgr_start_scan(void);
bool network_mgr_is_scanning(void);
std::vector<WifiScanResult> network_mgr_get_scan_results(void);

// Connected Stations (SoftAP Mode with Proximity RSSI)
struct WifiConnectedStation {
    std::string mac;
    int8_t rssi;
};
std::vector<WifiConnectedStation> network_mgr_get_ap_stations(void);

// Power Save Management
void network_mgr_on_vehicle_awake(void);
void network_mgr_set_standby(bool standby);
