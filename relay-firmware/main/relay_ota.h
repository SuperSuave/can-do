#pragma once

#include <cstddef>
#include <cstdint>

// ============================================================================
// Relay-Side BLE OTA Receiver (Characteristic 0105 — Milestone 5)
//
// Receives 4 KB windowed firmware images over BLE, verifies per-window CRC-32,
// validates ESP-IDF image header (magic, chip_id, project_name="can-do-relay"),
// verifies full-image SHA-256 + esp_ota_end(), switches boot partition, and
// reboots cleanly with ESP-IDF bootloader rollback protection enabled.
// ============================================================================

using RelayOtaAckSendFn = bool (*)(const uint8_t* data, size_t len);

void relay_ota_init(RelayOtaAckSendFn send_fn);

// Safe to call from nimble_host notify callback (never blocks or touches flash)
void relay_ota_on_rx(const uint8_t* data, size_t len);

// Called from main relay loop (handles flash erase/write, SHA-256, and reboot)
void relay_ota_tick(void);

// Called on BLE disconnect to abort any partial transfer cleanly
void relay_ota_on_disconnect(void);

bool relay_ota_is_active(void);
bool relay_ota_has_pending_work(void);
