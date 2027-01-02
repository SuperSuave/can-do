#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>
#include "cJSON.h"
#include "esp_err.h"
#include "relay_proto.h"
#include "types.h"

// ============================================================================
// Primary S3 Relay Link Manager (Milestone 1)
//
// Manages passive discovery of unpaired relays, targeted 60s pairing,
// NVS credential/metadata persistence (ble_cfg/gatt_relays + cando_creds/br_*),
// HELLO/STATUS_HEARTBEAT tracking, and queued outbound ctrl commands
// (BUS_CONFIG, TX_SINGLE, IDENTIFY, STANDBY_HINT).
// ============================================================================

void relay_link_init(void);
void relay_link_tick(void);
void relay_link_set_standby(bool standby);
void relay_link_notify_power_config_changed(void);
void relay_link_shutdown(void);

bool relay_link_has_pending_work(void);
uint32_t relay_link_next_wakeup_ms(void);

// Passive BLE discovery hook (safe to call from nimble_host scan callback)
void relay_link_on_beacon(const char* peer_addr,
                          uint8_t addr_type,
                          int8_t rssi,
                          const RelayBeaconData& beacon);

// Pairing & registry management
bool relay_link_start_pairing(const std::string& target_id_or_suffix, uint32_t duration_s = 60U);
void relay_link_cancel_pairing(void);
bool relay_link_is_pairing_open(uint8_t out_target_mac_suffix[2] = nullptr,
                                std::string* out_target_id = nullptr);
bool relay_link_has_paired_relays(void);
bool relay_link_is_known_peer_addr(const char* id_addr_str);

bool relay_link_unpair(const std::string& relay_id);
bool relay_link_rename(const std::string& relay_id, const std::string& name);
void relay_link_dismiss_discovered(const std::string& relay_id);

bool relay_link_is_ready(const std::string& relay_id);
bool relay_link_is_connected(const std::string& relay_id);
bool relay_link_get_port_caps(const std::string& relay_id,
                              uint8_t* out_ports,
                              uint8_t* out_fd_mask);

// GATT server callbacks (called from ble_gatt_srv.cpp with NO s_gatt_mutex held)
void relay_link_fill_info_char(uint8_t out_buf[RELAY_INFO_CHAR_LEN]);
void relay_link_on_auth_write(uint16_t conn_handle,
                              const uint8_t* data,
                              size_t len,
                              bool sec_ok,
                              const uint8_t nonce[16],
                              const char* id_addr_str,
                              uint8_t id_addr_type);
void relay_link_on_status_write(uint16_t conn_handle,
                                const uint8_t* data,
                                size_t len,
                                bool sec_ok);
void relay_link_on_ctrl_subscribed(uint16_t conn_handle, bool subscribed, uint32_t sub_seq = 0);
void relay_link_on_ota_subscribed(uint16_t conn_handle, bool subscribed);
void relay_link_on_ota_write(uint16_t conn_handle,
                             const uint8_t* data,
                             size_t len,
                             bool sec_ok);
void relay_link_on_disconnect(uint16_t conn_handle);
void relay_link_on_rssi(uint16_t conn_handle, int8_t rssi);
void relay_link_on_conn_params_updated(uint16_t conn_handle, uint16_t conn_itvl, uint16_t conn_latency);

// Outbound commands S3 -> Relay (thread-safe; queued onto PSRAM queue for ble_worker_task)
esp_err_t relay_link_send_bus_config(const std::string& relay_id,
                                     uint8_t port,
                                     uint8_t logical_bus,
                                     RelayPhyMode phy_mode,
                                     bool listen_only);
esp_err_t relay_link_send_tx_single(const std::string& relay_id,
                                    uint8_t port,
                                    uint8_t frame_flags,
                                    uint32_t can_id,
                                    const uint8_t* data,
                                    uint8_t len);
esp_err_t relay_link_send_identify(const std::string& relay_id, uint16_t duration_ms = 5000U);
esp_err_t relay_link_send_standby_hint(const std::string& relay_id, bool standby);

// Milestone 3: Timed plan coordination & Standby BLE fast-interval warmup
// NOTE: relay_link_promote_fast() and relay_link_install_plan() block the calling task
// (REMOTE_CLIM) while ble_worker_task performs BLE I/O; NEVER call them from ble_worker_task.
bool relay_link_promote_fast(const std::string& relay_id, uint32_t timeout_ms = 1500U);
void relay_link_release_fast(const std::string& relay_id);
bool relay_link_get_conn_timing(const std::string& relay_id,
                                uint16_t* out_conn_itvl,
                                uint16_t* out_conn_latency,
                                uint16_t* out_plan_rtt_ewma_ms = nullptr);
esp_err_t relay_link_install_plan(const std::string& relay_id,
                                  uint16_t plan_id,
                                  uint16_t lead_ms,
                                  const RelayPlanEntry* entries,
                                  uint8_t entry_count,
                                  uint32_t ack_timeout_ms,
                                  RelayPlanAckPayload* out_ack,
                                  int64_t* out_end_tx_us,
                                  int64_t* out_ack_rx_us = nullptr);
esp_err_t relay_link_send_plan_abort(const std::string& relay_id,
                                     uint16_t plan_id = RELAY_PLAN_ABORT_ANY);

// Milestone 2: push BUS_CONFIG for every `topo.remote_buses` binding (stored and replayed when the
// relay is/becomes READY) and switch off relay ports that are no longer bound. Bindings that the
// relay cannot honour (unknown relay, bad port, FD bus on a classic-only port) are logged and skipped.
void relay_link_apply_topology(const CanTopology& topo);
// Forget "Ignore" decisions so previously dismissed relays are offered again on the next beacon.
void relay_link_clear_dismissed(void);
// Paired relay totals for /api/system/status (ready = authenticated, subscribed, HELLO received).
void relay_link_get_counts(size_t* out_paired, size_t* out_ready);

// Milestone 5: BLE OTA (characteristic 0105)
struct RelayAutoOtaCandidate {
    std::string relay_id;
    std::string fw_version;
    bool        ready = false;
    bool        vbat_ok = true;
};

bool relay_link_get_ota_target(const std::string& relay_id,
                               uint16_t* out_conn_handle,
                               RelayHwType* out_hw_type,
                               bool* out_ota_subscribed);
// Returns true if any paired, BLE-OTA-capable relay with a known firmware target is older
// than `remote_version`. Never acquires nested locks (caller supplies `remote_version`).
bool relay_link_get_ota_candidates(const std::string& remote_version,
                                   std::vector<RelayAutoOtaCandidate>* out_candidates);
void relay_link_emit_status_ws(void);
bool relay_link_is_ota_in_progress(const char* relay_id = nullptr);
// Takes ownership of heap-allocated (PSRAM) image_buf and frees it even on error.
esp_err_t relay_link_start_ota_buffer(const std::string& relay_id,
                                      uint8_t* image_buf,
                                      size_t image_len,
                                      std::string* err_out = nullptr);
esp_err_t relay_link_start_ota_cloud(const std::string& relay_id,
                                     const std::string& optional_url = "",
                                     std::string* err_out = nullptr,
                                     const std::string& require_newer_than_fw = "",
                                     const std::string& auto_remote_version = "");
bool relay_link_abort_ota(void);

// Milestone 5 Phase 2: Remote RX filter sync & Local ISO-TP UDS query
void relay_link_refresh_rx_filters(void);
esp_err_t relay_link_uds_query(const std::string& relay_id,
                               uint8_t port,
                               uint32_t req_can_id,
                               uint32_t resp_can_id,
                               const uint8_t* req_data,
                               uint8_t req_len,
                               uint16_t timeout_ms,
                               RelayUdsStatus* out_status,
                               uint8_t* out_resp,
                               size_t out_resp_cap,
                               size_t* out_resp_len,
                               bool extd = false);

// Status JSON builder (matches docs/relay_architecture.md §9 schema)
cJSON* relay_link_build_status_json(void);

