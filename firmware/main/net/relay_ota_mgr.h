#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include "cJSON.h"
#include "esp_err.h"
#include "relay_proto.h"

// ============================================================================
// Primary S3 BLE Relay OTA Manager (Characteristic 0105 — Milestone 5)
//
// Keeps relay_link.cpp completely task-free while running on-demand BLE OTA
// transfers on a short-lived priority-2 worker task backed by PSRAM staging.
// ============================================================================

void relay_ota_mgr_init(void);
void relay_ota_mgr_shutdown(void);

bool relay_ota_mgr_is_in_progress(const char* relay_id = nullptr);
void relay_ota_mgr_on_ack(const std::string& relay_id, const RelayOtaAckPayload& ack);
void relay_ota_mgr_on_disconnect(const std::string& relay_id);
void relay_ota_mgr_on_hello(const std::string& relay_id, const std::string& fw_version);

// Takes ownership of heap-allocated (PSRAM) image_buf and frees it even on error.
esp_err_t relay_ota_mgr_start_buffer(const std::string& relay_id,
                                     uint8_t* image_buf,
                                     size_t image_len,
                                     std::string* err_out = nullptr);
esp_err_t relay_ota_mgr_start_cloud(const std::string& relay_id,
                                    const std::string& optional_url = "",
                                    std::string* err_out = nullptr,
                                    const std::string& require_newer_than_fw = "",
                                    const std::string& auto_remote_version = "");
bool relay_ota_mgr_abort(void);

cJSON* relay_ota_mgr_build_status_json(void);
