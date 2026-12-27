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

// Relay Service (CA11D000-0100-...) low-level transport hooks used by relay_link.cpp
bool ble_gatt_srv_send_relay_auth(uint16_t conn_handle, const uint8_t* data, size_t len);
bool ble_gatt_srv_send_relay_ctrl(uint16_t conn_handle,
                                  const uint8_t* data,
                                  size_t len,
                                  int64_t* out_end_tx_us = nullptr);
bool ble_gatt_srv_send_relay_ota(uint16_t conn_handle,
                                 const uint8_t* data,
                                 size_t len,
                                 bool force_indicate = false);
bool ble_gatt_srv_is_relay_ota_subscribed(uint16_t conn_handle);
uint16_t ble_gatt_srv_get_relay_mtu(uint16_t conn_handle);
bool ble_gatt_srv_set_relay_authenticated(uint16_t conn_handle,
                                          const char* relay_id,
                                          const uint8_t expected_nonce[16] = nullptr,
                                          bool* out_ctrl_subscribed = nullptr,
                                          uint32_t* out_ctrl_sub_seq = nullptr);
bool ble_gatt_srv_get_relay_session_state(uint16_t conn_handle,
                                          const uint8_t expected_nonce[16],
                                          bool* out_ctrl_subscribed,
                                          uint32_t* out_ctrl_sub_seq);
void ble_gatt_srv_disconnect_handle(uint16_t conn_handle);
void ble_gatt_srv_delete_peer_bond(const char* id_addr_str, uint8_t addr_type);
void ble_gatt_srv_request_adv_refresh(void);
void ble_gatt_srv_promote_relay_fast(uint16_t conn_handle);
void ble_gatt_srv_release_relay_fast(uint16_t conn_handle);
bool ble_gatt_srv_is_relay_conn_fast(uint16_t conn_handle);
bool ble_gatt_srv_get_relay_conn_params(uint16_t conn_handle,
                                        uint16_t* out_conn_itvl,
                                        uint16_t* out_conn_latency);

