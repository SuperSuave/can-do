#pragma once

#include <cstdint>
#include "relay_proto.h"

// ============================================================================
// Relay Phase 2 Engine: Filtered CAN RX Batching & Local ISO-TP UDS Runner
//   - RX_FILTER_SET (0x20) -> change-mask + rate-cap filter -> RX_BATCH (0x21)
//   - UDS_QUERY (0x30) -> local ISO-TP SF/FF+FC/CF reassembly -> UDS_RESP (0x31)
// ============================================================================

void relay_rx_uds_init(void);
void relay_rx_uds_tick(void);
void relay_rx_uds_on_disconnect(void);
void relay_rx_uds_on_ota_start(void);

// Replace the active RX filter table on `port` (count == 0 disables RX filtering on that port)
bool relay_rx_uds_set_filters(uint8_t port,
                              const RelayRxFilterEntry* entries,
                              uint8_t count);

// Start a local ISO-TP UDS query on `q.port` (sends UDS_RESP asynchronously or immediately on error)
void relay_rx_uds_start_query(const RelayUdsQueryPayload& q);

// Query state helpers used by the main loop to tune wake latency
bool relay_rx_uds_has_active_uds(void);
bool relay_rx_uds_has_active_rx(void);
