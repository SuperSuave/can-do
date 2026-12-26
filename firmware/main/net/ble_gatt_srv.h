#pragma once

#include <cstdint>
#include <string>
#include "cJSON.h"

void ble_gatt_srv_init(void);
void ble_gatt_srv_tick(void);
void ble_gatt_srv_set_standby(bool standby);
void ble_gatt_srv_shutdown(void);

void ble_gatt_srv_on_state_change(const std::string& entity_id, const std::string& state);
void ble_gatt_srv_set_pairing_mode(uint32_t duration_s);

bool ble_gatt_srv_update_phone(const std::string& phone_id,
                               const std::string* name,
                               const bool* paak_enabled,
                               const int* enter_rssi,
                               const int* exit_rssi,
                               const int* exit_timeout_s,
                               const bool* auto_lock = nullptr,
                               const bool* auto_unlock = nullptr,
                               const uint8_t* driver_profile = nullptr);
bool ble_gatt_srv_delete_phone(const std::string& phone_id);
bool ble_gatt_srv_is_paak_near(const std::string& phone_filter, int8_t* out_rssi = nullptr);
bool ble_gatt_srv_any_paak_near(void);

cJSON* ble_gatt_srv_build_status_json(void);
bool ble_gatt_srv_has_pending_work(void);
bool ble_gatt_srv_has_interactive_client(void);
uint32_t ble_gatt_srv_next_wakeup_ms(void);
