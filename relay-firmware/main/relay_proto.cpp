#include "relay_proto_dispatch.h"
#include "relay_board.h"
#include "relay_can_hal.h"
#include "relay_ota.h"
#include "relay_plan.h"
#include "relay_power.h"
#include "relay_rx_uds.h"

#include "esp_app_desc.h"
#include "esp_log.h"

#include <atomic>
#include <cstdio>

static const char* TAG = "RELAY_PROTO";

static RelayStatusSendFn s_send_fn = nullptr;
static RelayChunkReassembler s_reasm;
static std::atomic<uint16_t> s_tx_msg_id{1};

void relay_proto_init(RelayStatusSendFn send_fn) {
    s_send_fn = send_fn;
    s_reasm.reset();
}

void relay_proto_reset_reassembler(void) {
    s_reasm.reset();
}

static bool send_envelope(RelayOpcode op, const uint8_t* payload, size_t payload_len, bool require_response) {
    if (!s_send_fn) return false;
    uint8_t buf[RELAY_MAX_STATUS_MSG_LEN];
    const uint16_t mid = s_tx_msg_id.fetch_add(1, std::memory_order_relaxed);
    const size_t total = relay_encode_envelope(op, mid, payload, payload_len, buf, sizeof(buf));
    if (total == 0) return false;
    return s_send_fn(buf, total, require_response);
}

bool relay_proto_send_hello(const uint8_t mac_suffix[2]) {
    RelayHelloPayload h = {};
    h.hw_type          = RELAY_BOARD_HW_TYPE;
    h.ports            = RELAY_BOARD_PORTS;
    h.fd_mask          = RELAY_BOARD_FD_MASK;
    h.max_plan_entries = RELAY_MAX_PLAN_ENTRIES;
    h.fw_major         = RELAY_FW_MAJOR;
    h.fw_minor         = RELAY_FW_MINOR;
    h.fw_patch         = RELAY_FW_PATCH;
    h.mac_suffix[0]    = mac_suffix[0];
    h.mac_suffix[1]    = mac_suffix[1];

    const esp_app_desc_t* app = esp_app_get_description();
    if (app && app->version[0] != '\0') {
        snprintf(h.fw_version, sizeof(h.fw_version), "%s", app->version);
    }

    uint8_t pl[RELAY_HELLO_MAX_PAYLOAD_LEN];
    const size_t n = relay_encode_hello(h, pl, sizeof(pl));
    if (n == 0) return false;
    // HELLO uses Write-With-Response so S3 reliably transitions relay -> READY
    return send_envelope(RelayOpcode::HELLO, pl, n, true);
}

bool relay_proto_send_heartbeat(bool force_send, bool clear_deltas) {
    RelayHeartbeatPayload hb = {};
    const bool state_changed = relay_can_hal_sample_status(hb.ports, &hb.port_count, clear_deltas);
    if (!force_send && !state_changed) {
        return false;
    }

    hb.uptime_s = relay_power_get_uptime_s();
    hb.vbat_mv  = relay_power_get_vbat_mv();
    relay_plan_get_status(&hb.active_plan_id, &hb.last_plan_id, &hb.last_plan_err);

    uint8_t pl[RELAY_HB_FIXED_LEN + RELAY_MAX_PORTS * RELAY_HB_PORT_LEN];
    const size_t n = relay_encode_heartbeat(hb, pl, sizeof(pl));
    if (n == 0) return false;
    // Periodic heartbeats use Write-No-Response (§3.2) for minimal radio overhead
    return send_envelope(RelayOpcode::STATUS_HEARTBEAT, pl, n, false);
}

bool relay_proto_send_plan_ack(uint16_t plan_id, RelayPlanAckStatus status, uint16_t anchored_lead_ms) {
    RelayPlanAckPayload ack = {};
    ack.plan_id = plan_id;
    ack.status = status;
    ack.anchored_lead_ms = anchored_lead_ms;

    uint8_t pl[RELAY_PLAN_ACK_PAYLOAD_LEN];
    const size_t n = relay_encode_plan_ack(ack, pl, sizeof(pl));
    if (n == 0) return false;
    // PLAN_ACK uses Write-With-Response (§3.2)
    return send_envelope(RelayOpcode::PLAN_ACK, pl, n, true);
}

bool relay_proto_send_plan_done(const RelayPlanDonePayload& done) {
    uint8_t pl[RELAY_PLAN_DONE_PAYLOAD_LEN];
    const size_t n = relay_encode_plan_done(done, pl, sizeof(pl));
    if (n == 0) return false;
    // PLAN_DONE uses Write-With-Response
    return send_envelope(RelayOpcode::PLAN_DONE, pl, n, true);
}

bool relay_proto_send_rx_batch(uint8_t port, const RelayRxBatchFrame* frames, uint8_t count) {
    uint8_t pl[RELAY_MAX_STATUS_MSG_LEN - RELAY_ENVELOPE_OVERHEAD];
    const size_t n = relay_encode_rx_batch(port, frames, count, pl, sizeof(pl));
    if (n == 0) return false;
    // RX_BATCH uses Write-No-Response for minimal radio latency & overhead
    return send_envelope(RelayOpcode::RX_BATCH, pl, n, false);
}

bool relay_proto_send_uds_resp(uint16_t query_id, uint8_t port, RelayUdsStatus status, const uint8_t* data, uint16_t len) {
    RelayUdsRespHeader hdr = {};
    hdr.query_id = query_id;
    hdr.port     = port;
    hdr.status   = status;
    hdr.resp_len = len;
    uint8_t pl[RELAY_MAX_STATUS_MSG_LEN - RELAY_ENVELOPE_OVERHEAD];
    const size_t n = relay_encode_uds_resp(hdr, data, pl, sizeof(pl));
    if (n == 0) return false;
    // UDS_RESP uses Write-With-Response for reliable request-response completion
    return send_envelope(RelayOpcode::UDS_RESP, pl, n, true);
}

static void dispatch_envelope(const uint8_t* raw, size_t len, int64_t end_rx_us) {
    RelayEnvelopeView env;
    if (!relay_decode_envelope(raw, len, env)) {
        ESP_LOGW(TAG, "Rejected ctrl message: invalid version or CRC-16 (len=%zu)", len);
        // If opcode looks like PLAN_INSTALL (0x04), report ERR_CRC back to primary
        if (len >= RELAY_ENVELOPE_OVERHEAD && raw[1] == static_cast<uint8_t>(RelayOpcode::PLAN_INSTALL)) {
            // Envelope has 4-byte header + N-byte payload + 2-byte CRC; need >= 8 bytes for plan_id at raw[4..5]
            uint16_t pid = (len >= RELAY_ENVELOPE_OVERHEAD + 2U) ? relay_get_u16_le(raw + 4) : 0U;
            relay_proto_send_plan_ack(pid, RelayPlanAckStatus::ERR_CRC, 0);
        }
        return;
    }

    switch (env.opcode) {
        case RelayOpcode::BUS_CONFIG: {
            RelayBusConfigPayload cfg;
            if (relay_decode_bus_config(env.payload, env.payload_len, cfg)) {
                esp_err_t err = relay_can_hal_configure_port(
                    cfg.port, cfg.logical_bus, cfg.phy_mode, cfg.listen_only != 0);
                if (err != ESP_OK) {
                    ESP_LOGW(TAG, "BUS_CONFIG failed on port %u: %s",
                             (unsigned)cfg.port, esp_err_to_name(err));
                }
                // Immediately publish updated port status
                relay_proto_send_heartbeat(true, false);
            }
            break;
        }

        case RelayOpcode::TX_SINGLE: {
            if (relay_ota_is_active()) {
                ESP_LOGW(TAG, "Ignoring TX_SINGLE while BLE OTA is active");
                break;
            }
            RelayTxSinglePayload tx;
            if (relay_decode_tx_single(env.payload, env.payload_len, tx)) {
                esp_err_t err = relay_can_hal_transmit(
                    tx.port, tx.frame_flags, tx.can_id, tx.data, tx.len);
                if (err != ESP_OK) {
                    ESP_LOGW(TAG, "TX_SINGLE port=%u id=0x%lX len=%u failed: %s",
                             (unsigned)tx.port, (unsigned long)tx.can_id, (unsigned)tx.len,
                             esp_err_to_name(err));
                }
            }
            break;
        }

        case RelayOpcode::PLAN_INSTALL: {
            if (relay_ota_is_active()) {
                const uint16_t pid = (env.payload && env.payload_len >= 2U) ? relay_get_u16_le(env.payload) : 0U;
                ESP_LOGW(TAG, "Rejecting PLAN_INSTALL plan_id=%u while BLE OTA is active", (unsigned)pid);
                relay_proto_send_plan_ack(pid, RelayPlanAckStatus::ERR_PORT_OFFLINE, 0U);
                break;
            }
            uint16_t pid = 0;
            uint16_t lead_ms = 0;
            RelayPlanAckStatus st = relay_plan_install(
                env.payload, env.payload_len, end_rx_us, &pid, &lead_ms);
            relay_proto_send_plan_ack(pid, st, (st == RelayPlanAckStatus::OK) ? lead_ms : 0U);
            break;
        }

        case RelayOpcode::PLAN_ABORT: {
            uint16_t pid = RELAY_PLAN_ABORT_ANY;
            if (relay_decode_plan_abort(env.payload, env.payload_len, pid)) {
                relay_plan_abort(pid);
            }
            break;
        }

        case RelayOpcode::IDENTIFY: {
            uint16_t dur_ms = 5000U;
            if (relay_decode_identify(env.payload, env.payload_len, dur_ms)) {
                relay_power_start_identify(dur_ms);
            }
            break;
        }

        case RelayOpcode::STANDBY_HINT: {
            bool standby = false;
            bool has_cutoff = false;
            uint16_t cutoff_mv = 0;
            if (relay_decode_standby_hint_ext(env.payload, env.payload_len, standby, has_cutoff, cutoff_mv)) {
                relay_power_set_standby(standby);
                if (has_cutoff) {
                    relay_power_set_low_vbat_cutoff_mv(cutoff_mv);
                }
            }
            break;
        }

        case RelayOpcode::RX_FILTER_SET: {
            uint8_t port = 0;
            uint8_t count = 0;
            RelayRxFilterEntry entries[RELAY_MAX_RX_FILTERS];
            if (relay_decode_rx_filter_set(env.payload, env.payload_len,
                                           port, entries, RELAY_MAX_RX_FILTERS, count)) {
                relay_rx_uds_set_filters(port, entries, count);
            } else {
                ESP_LOGW(TAG, "Malformed RX_FILTER_SET payload (len=%zu)", env.payload_len);
            }
            break;
        }

        case RelayOpcode::UDS_QUERY: {
            RelayUdsQueryPayload q = {};
            if (relay_decode_uds_query(env.payload, env.payload_len, q)) {
                relay_rx_uds_start_query(q);
            } else {
                ESP_LOGW(TAG, "Malformed UDS_QUERY payload (len=%zu)", env.payload_len);
            }
            break;
        }

        default:
            ESP_LOGD(TAG, "Ignoring unsupported ctrl opcode 0x%02X (msg_id=%u)",
                     (unsigned)env.opcode, (unsigned)env.msg_id);
            break;
    }
}

void relay_proto_on_ctrl_chunk(const uint8_t* chunk, size_t len, int64_t rx_us) {
    if (s_reasm.feed(chunk, len, rx_us)) {
        dispatch_envelope(s_reasm.data(), s_reasm.size(), s_reasm.end_rx_us());
    }
}
