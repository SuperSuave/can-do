#pragma once

#include <cstdint>
#include "relay_proto.h"

// ============================================================================
// Relay Self-Timed TX Plan Runner (esp_timer-anchored, zero BLE jitter)
// ============================================================================

void relay_plan_init(void);

// Validate and atomically install a TX plan anchored at (anchor_rx_us + lead_ms * 1000).
// Returns PLAN_ACK status code.
RelayPlanAckStatus relay_plan_install(const uint8_t* payload,
                                      size_t payload_len,
                                      int64_t anchor_rx_us,
                                      uint16_t* out_plan_id,
                                      uint16_t* out_anchored_lead_ms);

// Abort active plan if plan_id == RELAY_PLAN_ABORT_ANY (0xFFFF) or matches active plan_id.
void relay_plan_abort(uint16_t plan_id);

// Poll pending PLAN_DONE completion (called from relay BLE/main loop, never esp_timer CB)
bool relay_plan_pop_done(RelayPlanDonePayload& out_done);

// Status snapshot for STATUS_HEARTBEAT
void relay_plan_get_status(uint16_t* out_active_id,
                           uint16_t* out_last_id,
                           uint8_t* out_last_err);
