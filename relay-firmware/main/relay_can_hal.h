#pragma once

#include <cstdint>
#include "esp_err.h"
#include "relay_proto.h"

// ============================================================================
// Relay Multi-Port CAN HAL (Thin board-specific driver wrapper)
//   - esp32c3 (WiCAN-OBD-C3)      : Port 0 = on-chip TWAI (Classic 500k)
//   - esp32s3 (WiCAN-EB-S3)       : Port 0 = TWAI (Classic 500k), Port 1 = MCP2518FD (Classic/FD)
//   - esp32s3 (DevKit 2-CH HAT)   : Port 0 & Port 1 = dual MCP2518FD (Classic/FD)
// ============================================================================

esp_err_t relay_can_hal_init(void);
void relay_can_hal_tick(void);
void relay_can_hal_prepare_deep_sleep(void);

esp_err_t relay_can_hal_configure_port(uint8_t port,
                                       uint8_t logical_bus,
                                       RelayPhyMode phy_mode,
                                       bool listen_only);

esp_err_t relay_can_hal_transmit(uint8_t port,
                                 uint8_t frame_flags,
                                 uint32_t can_id,
                                 const uint8_t* data,
                                 uint8_t len);

struct RelayCanRxFrame {
    uint32_t can_id = 0;
    uint8_t  len = 0;
    uint8_t  flags = 0; // RELAY_FRAME_FLAG_EXTD | RELAY_FRAME_FLAG_FDF | RELAY_FRAME_FLAG_BRS | RELAY_FRAME_FLAG_RTR
    uint8_t  data[RELAY_FD_MAX_DLC] = {0};
};

// Non-blocking CAN frame receive on a configured port (returns true if a frame was dequeued)
bool relay_can_hal_receive(uint8_t port, RelayCanRxFrame* out);

bool relay_can_hal_is_port_ready(uint8_t port);
bool relay_can_hal_is_port_rx_ready(uint8_t port);
bool relay_can_hal_is_port_fd_enabled(uint8_t port);
bool relay_can_hal_is_port_bus_off(uint8_t port);

void relay_can_hal_set_plan_active(bool active);
void relay_can_hal_set_rx_active(bool active);
void relay_can_hal_hold_active(uint32_t hold_ms);
void relay_can_hal_set_standby_hint(bool standby);

// Snapshot per-port status for STATUS_HEARTBEAT; returns true if state changed since last sample
bool relay_can_hal_sample_status(RelayPortStatusSample out_ports[RELAY_MAX_PORTS],
                                 uint8_t* out_port_count,
                                 bool clear_deltas);
