#pragma once

#include <cstddef>
#include <cstdint>
#include "relay_proto.h"

// ============================================================================
// Relay-Side Protocol Dispatcher & Outbound Envelope Builders
// ============================================================================

using RelayStatusSendFn = bool (*)(const uint8_t* data, size_t len, bool require_response);

void relay_proto_init(RelayStatusSendFn send_fn);
void relay_proto_reset_reassembler(void);

// Feed an incoming chunk from `ctrl` (0103); dispatches completed envelopes
void relay_proto_on_ctrl_chunk(const uint8_t* chunk, size_t len, int64_t rx_us);

// Outbound builders (Relay -> S3 on `status` 0104)
bool relay_proto_send_hello(const uint8_t mac_suffix[2]);
bool relay_proto_send_heartbeat(bool force_send, bool clear_deltas);
bool relay_proto_send_plan_ack(uint16_t plan_id, RelayPlanAckStatus status, uint16_t anchored_lead_ms);
bool relay_proto_send_plan_done(const RelayPlanDonePayload& done);
bool relay_proto_send_rx_batch(uint8_t port, const RelayRxBatchFrame* frames, uint8_t count);
bool relay_proto_send_uds_resp(uint16_t query_id, uint8_t port, RelayUdsStatus status, const uint8_t* data, uint16_t len);
