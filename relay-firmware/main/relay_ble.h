#pragma once

#include <cstdint>

// ============================================================================
// Relay NimBLE Central / Broadcaster State Machine
// ============================================================================

void relay_ble_init(bool do_factory_reset);
void relay_ble_tick(void);
void relay_ble_wait_event(uint32_t max_wait_ms);
void relay_ble_wake(void);
void relay_ble_factory_reset(void);

bool relay_ble_is_paired(void);
bool relay_ble_is_ready(void);
