#include "relay_rx_uds.h"
#include "relay_board.h"
#include "relay_can_hal.h"
#include "relay_ota.h"
#include "relay_power.h"
#include "relay_proto_dispatch.h"

#include "esp_log.h"
#include "esp_timer.h"

#include <algorithm>
#include <cstring>

static const char* TAG = "RELAY_RX_UDS";

namespace {

static constexpr uint32_t RX_BATCH_MAX_WAIT_MS     = 60U;
static constexpr uint32_t UDS_ISOTP_CF_TIMEOUT_MS  = 1000U;
static constexpr uint32_t UDS_NRC78_EXTEND_MS      = 1000U;
static constexpr uint32_t UDS_MAX_EXTENDED_MS      = 5000U;
static constexpr size_t   RX_BATCH_HDR_LEN         = 2U;
static constexpr size_t   RX_BATCH_MAX_PAYLOAD_LEN = RELAY_MAX_STATUS_MSG_LEN - RELAY_ENVELOPE_OVERHEAD;
static constexpr int      RX_DRAIN_BUDGET_PER_PORT = 64;

struct RxFilterSlot {
    RelayRxFilterEntry cfg = {};
    bool     has_last = false;
    uint8_t  last_len = 0;
    uint8_t  last_data[8] = {0};
    uint32_t last_emit_ms = 0;
};

struct PortRxState {
    RxFilterSlot      filters[RELAY_MAX_RX_FILTERS];
    uint8_t           filter_count = 0;
    RelayRxBatchFrame pending[RELAY_MAX_RX_BATCH_FRAMES];
    uint8_t           pending_count = 0;
    size_t            pending_bytes = RX_BATCH_HDR_LEN;
    uint32_t          first_pending_ms = 0;
};

struct UdsSession {
    bool     active = false;
    uint8_t  port = 0;
    uint8_t  flags = 0;
    uint16_t query_id = 0;
    uint32_t req_can_id = 0;
    uint32_t resp_can_id = 0;
    uint32_t started_ms = 0;
    uint32_t deadline_ms = 0;
    uint32_t cf_deadline_ms = 0;
    bool     waiting_cf = false;
    uint8_t  next_sn = 1;
    uint16_t expected_len = 0;
    uint16_t received_len = 0;
    uint8_t  buf[RELAY_UDS_MAX_RESP_LEN] = {0};
};

static PortRxState s_rx[RELAY_MAX_PORTS];
static UdsSession  s_uds;

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

static bool any_port_has_filters(void) {
    for (uint8_t p = 0; p < RELAY_BOARD_PORTS && p < RELAY_MAX_PORTS; ++p) {
        if (s_rx[p].filter_count > 0) return true;
    }
    return false;
}

static void flush_rx_batch(uint8_t port) {
    if (port >= RELAY_BOARD_PORTS || port >= RELAY_MAX_PORTS) return;
    PortRxState& pr = s_rx[port];
    if (pr.pending_count == 0) return;

    relay_proto_send_rx_batch(port, pr.pending, pr.pending_count);
    pr.pending_count = 0;
    pr.pending_bytes = RX_BATCH_HDR_LEN;
    pr.first_pending_ms = 0;
}

static void process_rx_filters(uint8_t port, const RelayCanRxFrame& frame, uint32_t ts) {
    if (port >= RELAY_BOARD_PORTS || port >= RELAY_MAX_PORTS) return;
    PortRxState& pr = s_rx[port];
    if (pr.filter_count == 0) return;
    if ((frame.flags & RELAY_FRAME_FLAG_RTR) != 0) return;

    const bool frame_extd = (frame.flags & RELAY_FRAME_FLAG_EXTD) != 0;
    const uint8_t copy_len = (frame.len > 8U) ? 8U : frame.len;

    for (uint8_t i = 0; i < pr.filter_count; ++i) {
        RxFilterSlot& slot = pr.filters[i];
        if (slot.cfg.can_id != frame.can_id) continue;
        const bool want_extd = (slot.cfg.flags & RELAY_FRAME_FLAG_EXTD) != 0;
        if (frame_extd != want_extd) continue;

        if (slot.has_last) {
            if (slot.cfg.min_interval_ms > 0U &&
                static_cast<uint32_t>(ts - slot.last_emit_ms) < slot.cfg.min_interval_ms) {
                return;
            }
            bool any_mask_bit = false;
            bool changed = (copy_len != slot.last_len);
            for (uint8_t b = 0; b < 8U; ++b) {
                if (slot.cfg.change_mask[b] != 0U) {
                    any_mask_bit = true;
                    if (b < copy_len &&
                        ((frame.data[b] ^ slot.last_data[b]) & slot.cfg.change_mask[b]) != 0U) {
                        changed = true;
                    }
                }
            }
            // If mask is all-zero, treat as periodic unmasked filter (emit whenever min_interval_ms elapses)
            if (any_mask_bit && !changed) {
                return;
            }
        }

        // Update filter last-seen snapshot
        slot.has_last = true;
        slot.last_len = copy_len;
        if (copy_len > 0) {
            memcpy(slot.last_data, frame.data, copy_len);
        }
        if (copy_len < 8U) {
            memset(slot.last_data + copy_len, 0, 8U - copy_len);
        }
        slot.last_emit_ms = ts;

        // Coalesce into an existing pending entry for the same CAN ID if present
        const uint8_t batch_flags = frame_extd ? RELAY_FRAME_FLAG_EXTD : 0U;
        for (uint8_t k = 0; k < pr.pending_count; ++k) {
            if (pr.pending[k].can_id == frame.can_id && pr.pending[k].frame_flags == batch_flags) {
                const size_t new_bytes = pr.pending_bytes - pr.pending[k].len + copy_len;
                if (new_bytes <= RX_BATCH_MAX_PAYLOAD_LEN) {
                    pr.pending_bytes = new_bytes;
                    pr.pending[k].len = copy_len;
                    if (copy_len > 0) {
                        memcpy(pr.pending[k].data, frame.data, copy_len);
                    }
                    return;
                }
                break;
            }
        }

        const size_t entry_wire_len = 6U + copy_len;
        if (pr.pending_count >= RELAY_MAX_RX_BATCH_FRAMES ||
            (pr.pending_bytes + entry_wire_len) > RX_BATCH_MAX_PAYLOAD_LEN) {
            flush_rx_batch(port);
        }

        RelayRxBatchFrame& dst = pr.pending[pr.pending_count++];
        dst.can_id      = frame.can_id;
        dst.frame_flags = batch_flags;
        dst.len         = copy_len;
        if (copy_len > 0) {
            memcpy(dst.data, frame.data, copy_len);
        }
        pr.pending_bytes += entry_wire_len;
        if (pr.pending_count == 1U) {
            pr.first_pending_ms = ts;
        }
        if (pr.pending_count >= RELAY_MAX_RX_BATCH_FRAMES ||
            (pr.pending_bytes + 14U) > RX_BATCH_MAX_PAYLOAD_LEN) {
            flush_rx_batch(port);
        }
        return;
    }
}

static void finish_uds_session(RelayUdsStatus status, const uint8_t* payload, uint16_t len) {
    const uint16_t qid = s_uds.query_id;
    const uint8_t port = s_uds.port;
    s_uds.active = false;
    s_uds.waiting_cf = false;
    s_uds.expected_len = 0;
    s_uds.received_len = 0;
    relay_proto_send_uds_resp(qid, port, status, payload, len);
}

static void process_uds_frame(const RelayCanRxFrame& frame, uint32_t ts) {
    if (!s_uds.active) return;
    if ((frame.flags & RELAY_FRAME_FLAG_RTR) != 0) return;
    if (frame.can_id != s_uds.resp_can_id) return;
    const bool want_extd = (s_uds.flags & RELAY_FRAME_FLAG_EXTD) != 0;
    const bool frame_extd = (frame.flags & RELAY_FRAME_FLAG_EXTD) != 0;
    if (frame_extd != want_extd) return;
    if (frame.len < 2U) return;

    const uint8_t pci_type = static_cast<uint8_t>((frame.data[0] >> 4) & 0x0FU);
    if (pci_type == 0x0U) {
        // ISO-TP Single Frame
        const uint8_t sf_len = static_cast<uint8_t>(frame.data[0] & 0x0FU);
        if (sf_len == 0U || sf_len > 7U || static_cast<uint8_t>(1U + sf_len) > frame.len) {
            return;
        }
        // Check Negative Response Code (0x7F, sid, nrc)
        if (sf_len >= 3U && frame.data[1] == 0x7FU) {
            if (frame.data[3] == 0x78U) {
                // NRC 0x78 (requestCorrectlyReceived-ResponsePending): extend deadline within cap
                const uint32_t cap_deadline = s_uds.started_ms + UDS_MAX_EXTENDED_MS;
                const uint32_t next_dl = ts + UDS_NRC78_EXTEND_MS;
                s_uds.deadline_ms = (static_cast<int32_t>(cap_deadline - next_dl) > 0) ? next_dl : cap_deadline;
                return;
            }
            finish_uds_session(RelayUdsStatus::NRC, frame.data + 1, sf_len);
            return;
        }
        finish_uds_session(RelayUdsStatus::OK, frame.data + 1, sf_len);
        return;
    }

    if (pci_type == 0x1U) {
        // ISO-TP First Frame
        if (frame.len < 8U) return;
        const uint16_t total_len = static_cast<uint16_t>(
            (static_cast<uint16_t>(frame.data[0] & 0x0FU) << 8) | frame.data[1]);
        if (total_len < 8U || total_len > RELAY_UDS_MAX_RESP_LEN) {
            ESP_LOGW(TAG, "UDS qid=%u FF overflow (total_len=%u > %u)",
                     (unsigned)s_uds.query_id, (unsigned)total_len, (unsigned)RELAY_UDS_MAX_RESP_LEN);
            finish_uds_session(RelayUdsStatus::OVERFLOW, nullptr, 0);
            return;
        }
        memcpy(s_uds.buf, frame.data + 2, 6U);
        s_uds.expected_len = total_len;
        s_uds.received_len = 6U;
        s_uds.next_sn = 1U;
        s_uds.waiting_cf = true;
        s_uds.cf_deadline_ms = ts + UDS_ISOTP_CF_TIMEOUT_MS;

        // Immediately transmit ISO-TP Flow Control (CTS, BS=0, STmin=0) locally (<2 ms!)
        const uint8_t fc[8] = {0x30, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00};
        const uint8_t tx_flags = RELAY_FRAME_FLAG_SS | (want_extd ? RELAY_FRAME_FLAG_EXTD : 0U);
        esp_err_t fc_err = relay_can_hal_transmit(s_uds.port, tx_flags, s_uds.req_can_id, fc, 8U);
        if (fc_err != ESP_OK) {
            ESP_LOGW(TAG, "UDS qid=%u FC TX failed: %s",
                     (unsigned)s_uds.query_id, esp_err_to_name(fc_err));
            finish_uds_session(RelayUdsStatus::TX_FAILED, nullptr, 0);
        }
        return;
    }

    if (pci_type == 0x2U && s_uds.waiting_cf) {
        // ISO-TP Consecutive Frame
        const uint8_t sn = static_cast<uint8_t>(frame.data[0] & 0x0FU);
        if (sn != s_uds.next_sn) {
            ESP_LOGW(TAG, "UDS qid=%u CF seq mismatch (got %u, want %u)",
                     (unsigned)s_uds.query_id, (unsigned)sn, (unsigned)s_uds.next_sn);
            finish_uds_session(RelayUdsStatus::TIMEOUT, nullptr, 0);
            return;
        }
        s_uds.next_sn = static_cast<uint8_t>((s_uds.next_sn + 1U) & 0x0FU);
        const uint16_t rem = static_cast<uint16_t>(s_uds.expected_len - s_uds.received_len);
        const uint16_t avail = (frame.len > 1U) ? static_cast<uint16_t>(frame.len - 1U) : 0U;
        const uint16_t take = std::min<uint16_t>(rem, std::min<uint16_t>(7U, avail));
        if (take > 0U) {
            memcpy(s_uds.buf + s_uds.received_len, frame.data + 1, take);
            s_uds.received_len = static_cast<uint16_t>(s_uds.received_len + take);
        }
        s_uds.cf_deadline_ms = ts + UDS_ISOTP_CF_TIMEOUT_MS;

        if (s_uds.received_len >= s_uds.expected_len) {
            finish_uds_session(RelayUdsStatus::OK, s_uds.buf, s_uds.received_len);
        }
    }
}

} // namespace

void relay_rx_uds_init(void) {
    for (uint8_t p = 0; p < RELAY_MAX_PORTS; ++p) {
        s_rx[p] = PortRxState{};
        s_rx[p].pending_bytes = RX_BATCH_HDR_LEN;
    }
    s_uds = UdsSession{};
    relay_can_hal_set_rx_active(false);
}

void relay_rx_uds_on_disconnect(void) {
    for (uint8_t p = 0; p < RELAY_MAX_PORTS; ++p) {
        s_rx[p].filter_count = 0;
        s_rx[p].pending_count = 0;
        s_rx[p].pending_bytes = RX_BATCH_HDR_LEN;
        s_rx[p].first_pending_ms = 0;
    }
    s_uds.active = false;
    s_uds.waiting_cf = false;
    relay_can_hal_set_rx_active(false);
}

void relay_rx_uds_on_ota_start(void) {
    if (s_uds.active) {
        finish_uds_session(RelayUdsStatus::BUSY, nullptr, 0);
    }
    for (uint8_t p = 0; p < RELAY_MAX_PORTS; ++p) {
        s_rx[p].filter_count = 0;
        s_rx[p].pending_count = 0;
        s_rx[p].pending_bytes = RX_BATCH_HDR_LEN;
        s_rx[p].first_pending_ms = 0;
    }
    relay_can_hal_set_rx_active(false);
}

bool relay_rx_uds_set_filters(uint8_t port,
                              const RelayRxFilterEntry* entries,
                              uint8_t count) {
    if (port >= RELAY_BOARD_PORTS || port >= RELAY_MAX_PORTS) {
        return false;
    }
    if (count > RELAY_MAX_RX_FILTERS) {
        count = RELAY_MAX_RX_FILTERS;
    }
    PortRxState& pr = s_rx[port];
    pr.filter_count = 0;
    pr.pending_count = 0;
    pr.pending_bytes = RX_BATCH_HDR_LEN;
    pr.first_pending_ms = 0;

    for (uint8_t i = 0; i < count && entries; ++i) {
        pr.filters[i] = RxFilterSlot{};
        pr.filters[i].cfg = entries[i];
        pr.filter_count++;
    }

    relay_can_hal_set_rx_active(any_port_has_filters());
    ESP_LOGI(TAG, "RX_FILTER_SET port=%u count=%u", (unsigned)port, (unsigned)pr.filter_count);
    return true;
}

void relay_rx_uds_start_query(const RelayUdsQueryPayload& q) {
    if (relay_ota_is_active()) {
        relay_proto_send_uds_resp(q.query_id, q.port, RelayUdsStatus::BUSY, nullptr, 0);
        return;
    }
    if (s_uds.active) {
        relay_proto_send_uds_resp(q.query_id, q.port, RelayUdsStatus::BUSY, nullptr, 0);
        return;
    }
    if (q.port >= RELAY_BOARD_PORTS || !relay_can_hal_is_port_ready(q.port)) {
        relay_proto_send_uds_resp(q.query_id, q.port, RelayUdsStatus::PORT_OFFLINE, nullptr, 0);
        return;
    }
    if (relay_can_hal_is_port_bus_off(q.port)) {
        relay_proto_send_uds_resp(q.query_id, q.port, RelayUdsStatus::BUS_OFF, nullptr, 0);
        return;
    }
    if (q.req_len == 0U || q.req_len > RELAY_UDS_MAX_REQ_LEN) {
        relay_proto_send_uds_resp(q.query_id, q.port, RelayUdsStatus::TX_FAILED, nullptr, 0);
        return;
    }

    uint16_t timeout_ms = q.timeout_ms;
    if (timeout_ms < RELAY_UDS_MIN_TIMEOUT_MS) timeout_ms = RELAY_UDS_MIN_TIMEOUT_MS;
    if (timeout_ms > RELAY_UDS_MAX_TIMEOUT_MS) timeout_ms = RELAY_UDS_MAX_TIMEOUT_MS;

    // Wake transceiver and hold awake for the entire query window + settle margin
    relay_can_hal_hold_active(static_cast<uint32_t>(timeout_ms) + 250U);

    // Drain any stale RX frames on this port before sending the request (still honor RX filters)
    const uint32_t ts = now_ms();
    RelayCanRxFrame stale = {};
    int drain = 32;
    while (drain-- > 0 && relay_can_hal_receive(q.port, &stale)) {
        process_rx_filters(q.port, stale, ts);
    }

    uint8_t sf[8] = {0};
    sf[0] = q.req_len;
    memcpy(sf + 1, q.req_data, q.req_len);
    const uint8_t tx_flags = RELAY_FRAME_FLAG_SS |
        ((q.flags & RELAY_FRAME_FLAG_EXTD) ? RELAY_FRAME_FLAG_EXTD : 0U);

    esp_err_t err = relay_can_hal_transmit(q.port, tx_flags, q.req_id, sf, 8U);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "UDS qid=%u req TX failed on port=%u id=0x%lX: %s",
                 (unsigned)q.query_id, (unsigned)q.port,
                 (unsigned long)q.req_id, esp_err_to_name(err));
        relay_proto_send_uds_resp(q.query_id, q.port, RelayUdsStatus::TX_FAILED, nullptr, 0);
        return;
    }

    s_uds = UdsSession{};
    s_uds.active      = true;
    s_uds.port        = q.port;
    s_uds.flags       = q.flags;
    s_uds.query_id    = q.query_id;
    s_uds.req_can_id  = q.req_id;
    s_uds.resp_can_id = q.resp_id;
    s_uds.started_ms  = ts;
    s_uds.deadline_ms = ts + timeout_ms;
}

void relay_rx_uds_tick(void) {
    const uint32_t ts = now_ms();

    for (uint8_t p = 0; p < RELAY_BOARD_PORTS && p < RELAY_MAX_PORTS; ++p) {
        const bool need_rx = (s_rx[p].filter_count > 0 && !relay_power_is_standby()) ||
                             (s_uds.active && s_uds.port == p);
        if (!need_rx) continue;
        if (!relay_can_hal_is_port_rx_ready(p)) continue;

        RelayCanRxFrame frame = {};
        int budget = RX_DRAIN_BUDGET_PER_PORT;
        while (budget-- > 0 && relay_can_hal_receive(p, &frame)) {
            if (s_uds.active && s_uds.port == p) {
                process_uds_frame(frame, ts);
            }
            if (s_rx[p].filter_count > 0) {
                process_rx_filters(p, frame, ts);
            }
        }

        if (s_rx[p].pending_count > 0 &&
            static_cast<uint32_t>(ts - s_rx[p].first_pending_ms) >= RX_BATCH_MAX_WAIT_MS) {
            flush_rx_batch(p);
        }
    }

    if (s_uds.active) {
        const bool overall_expired = static_cast<int32_t>(ts - s_uds.deadline_ms) >= 0;
        const bool cf_expired = s_uds.waiting_cf && static_cast<int32_t>(ts - s_uds.cf_deadline_ms) >= 0;
        if (overall_expired || cf_expired) {
            ESP_LOGD(TAG, "UDS qid=%u timed out (waiting_cf=%d, rx=%u/%u)",
                     (unsigned)s_uds.query_id, s_uds.waiting_cf ? 1 : 0,
                     (unsigned)s_uds.received_len, (unsigned)s_uds.expected_len);
            finish_uds_session(RelayUdsStatus::TIMEOUT, nullptr, 0);
        }
    }
}

bool relay_rx_uds_has_active_uds(void) {
    return s_uds.active;
}

bool relay_rx_uds_has_active_rx(void) {
    return !relay_power_is_standby() && any_port_has_filters();
}
