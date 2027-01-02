#pragma once

#include <cstdint>
#include <string>
#include "cJSON.h"

struct AutoUpdateComponents {
    bool frontend = true;
    bool catalog = true;
    bool firmware = true;
    bool relays = true;
};

/**
 * Initialize autonomous updater and load preferences from /spiffs/preferences.json.
 */
void auto_updater_init(void);

/**
 * Reload update_policy, update_components, and update_schedule from /spiffs/preferences.json.
 * Safe to call whenever /api/preferences is updated.
 */
void auto_updater_load_preferences(void);

/**
 * Lightweight periodic tick (non-blocking, safe to call every ~5s from power_mgr_task).
 * Evaluates check intervals, off-hours schedule windows, and vehicle safety gates,
 * spawning a short-lived worker task only when a check or autonomous install is due.
 */
void auto_updater_tick(void);

/**
 * Returns true while the autonomous updater is actively installing (downloading/writing LittleFS or OTA).
 */
bool auto_updater_is_installing(void);

/**
 * Returns true while any updater worker (check or install) is currently active.
 */
bool auto_updater_is_busy(void);

/**
 * Trigger an asynchronous version check on the ESP32 against GitHub raw main.
 * Returns false with err_out populated if busy, offline, or out of internal DRAM.
 */
bool auto_updater_trigger_check(std::string* err_out = nullptr);

/**
 * Trigger an asynchronous 3-stage on-device update (Frontend -> Catalog -> Firmware).
 * @param override_components Optional component selection override (nullptr uses saved preferences).
 * @param force               If true, re-install selected components even if versions already match.
 * @param err_out             Optional human-readable error if launch is rejected.
 */
bool auto_updater_trigger_install(const AutoUpdateComponents* override_components = nullptr,
                                  bool force = false,
                                  std::string* err_out = nullptr);

/**
 * Build a cJSON object representing full updater configuration, installed/available versions,
 * active progress, and autonomous safety-gate status (for GET /api/updates/status).
 * Caller owns the returned cJSON* and must delete it.
 */
cJSON* auto_updater_build_status_json(void);

/**
 * Compare two CalVer/SemVer version strings (e.g., "2026.12.20-r002" > "2026.12.20-r001").
 */
bool auto_updater_is_version_newer(const std::string& remote, const std::string& current);

/**
 * Return the latest remote version discovered by the updater (empty if not checked yet).
 */
std::string auto_updater_get_remote_version(void);

/**
 * Record completion/skip/failure of an autonomous BLE relay cloud OTA so auto_updater
 * applies exponential backoff on failure or suppresses repeat downloads when the cloud
 * binary is not newer than the relay's installed version.
 * Safe to call from relay_ota_task (never acquires s_ota_mutex).
 */
void auto_updater_on_relay_ota_result(const std::string& relay_id,
                                      const std::string& remote_version,
                                      bool succeeded,
                                      bool skipped_not_newer);
