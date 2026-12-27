#pragma once

#include <cstdint>
#include "power_mgr.h"

// ============================================================================
// Relay Power, 12V Battery Safety, Factory Reset & LED Manager
// ============================================================================

void relay_power_init(void);
void relay_power_tick(bool ble_paired, bool ble_ready, bool ota_active = false);

// Returns true if 3x quick power-cycle (or held button at boot) requested factory reset
bool relay_power_factory_reset_requested(void);
void relay_power_clear_factory_reset_flag(void);

// Coordinated standby hint from Primary S3
void relay_power_set_standby(bool standby);
bool relay_power_is_standby(void);

// Rapid-blink LED for physical identification (IDENTIFY opcode)
void relay_power_start_identify(uint16_t duration_ms);

// Latest calibrated 12V battery voltage in millivolts (0 if USB-powered / unwired)
uint16_t relay_power_get_vbat_mv(void);
uint32_t relay_power_get_uptime_s(void);
