#include "relay_plan.h"
#include "relay_ble.h"
#include "relay_board.h"
#include "relay_can_hal.h"

#include "esp_log.h"
#include "esp_timer.h"

#include <cstring>
#include <mutex>

static const char* TAG = "RELAY_PLAN";

namespace {

struct ActivePlanState {
    bool               running = false;
    uint32_t           generation = 0;
    uint16_t           plan_id = 0;
    uint8_t            entry_count = 0;
    uint8_t            next_idx = 0;
    uint8_t            sent_count = 0;
    uint8_t            fail_count = 0;
    int64_t            t0_us = 0;
    RelayPlanEntry     entries[RELAY_MAX_PLAN_ENTRIES];
};

static std::mutex s_plan_mutex;
static esp_timer_handle_t s_plan_timer = nullptr;
static ActivePlanState s_plan;
static RelayPlanEntry s_parse_scratch[RELAY_MAX_PLAN_ENTRIES];

static uint16_t s_last_plan_id = 0;
static uint8_t  s_last_plan_err = 0;

static bool s_done_pending = false;
static RelayPlanDonePayload s_done_payload;

static void record_done_locked(uint16_t plan_id,
                               uint8_t sent_count,
                               uint8_t fail_count,
                               RelayPlanEndReason reason) {
    s_last_plan_id = plan_id;
    s_last_plan_err = static_cast<uint8_t>(reason);
    s_done_payload.plan_id = plan_id;
    s_done_payload.sent_count = sent_count;
    s_done_payload.fail_count = fail_count;
    s_done_payload.end_reason = reason;
    s_done_pending = true;
}

static void schedule_next_locked(void) {
    if (!s_plan.running || !s_plan_timer) return;
    if (s_plan.next_idx >= s_plan.entry_count) {
        const uint16_t pid = s_plan.plan_id;
        const uint8_t sent = s_plan.sent_count;
        const uint8_t fail = s_plan.fail_count;
        s_plan.running = false;
        record_done_locked(pid, sent, fail, RelayPlanEndReason::COMPLETE);
        relay_can_hal_set_plan_active(false);
        return;
    }

    const int64_t target_us = s_plan.t0_us + static_cast<int64_t>(s_plan.entries[s_plan.next_idx].offset_ms) * 1000LL;
    const int64_t now_us = esp_timer_get_time();
    int64_t delta_us = target_us - now_us;
    if (delta_us < 100LL) {
        delta_us = 100LL;
    }
    esp_timer_start_once(s_plan_timer, static_cast<uint64_t>(delta_us));
}

static void plan_timer_cb(void* arg) {
    (void)arg;
    while (true) {
        RelayPlanEntry entry = {};
        uint32_t run_gen = 0;
        bool have_entry = false;
        {
            std::lock_guard<std::mutex> lock(s_plan_mutex);
            if (!s_plan.running || s_plan.next_idx >= s_plan.entry_count) {
                return;
            }
            const int64_t target_us = s_plan.t0_us +
                static_cast<int64_t>(s_plan.entries[s_plan.next_idx].offset_ms) * 1000LL;
            const int64_t now_us = esp_timer_get_time();
            if (target_us - now_us > 500LL) {
                esp_timer_start_once(s_plan_timer, static_cast<uint64_t>(target_us - now_us));
                return;
            }
            entry = s_plan.entries[s_plan.next_idx];
            run_gen = s_plan.generation;
            ++s_plan.next_idx;
            have_entry = true;
        }

        if (!have_entry) return;

        // Check hard bus_off before transmitting (note: NACK on sleeping bus is normal, only bus_off is fatal)
        if (relay_can_hal_is_port_bus_off(entry.port)) {
            bool notify_done = false;
            {
                std::lock_guard<std::mutex> lock(s_plan_mutex);
                if (s_plan.running && s_plan.generation == run_gen) {
                    const uint16_t pid = s_plan.plan_id;
                    const uint8_t sent = s_plan.sent_count;
                    const uint8_t fail = static_cast<uint8_t>(s_plan.fail_count + 1);
                    s_plan.running = false;
                    record_done_locked(pid, sent, fail, RelayPlanEndReason::BUS_OFF);
                    relay_can_hal_set_plan_active(false);
                    notify_done = true;
                }
            }
            if (notify_done) {
                relay_ble_wake();
                ESP_LOGW(TAG, "Plan aborted mid-run due to BUS_OFF on port %u", (unsigned)entry.port);
            }
            return;
        }

        esp_err_t tx_err = relay_can_hal_transmit(entry.port, entry.frame_flags,
                                                  entry.can_id, entry.data, entry.len);

        bool notify_done = false;
        bool should_return = false;
        {
            std::lock_guard<std::mutex> lock(s_plan_mutex);
            // Guard with run_gen so an atomic PLAN_INSTALL replacement mid-TX is never corrupted!
            if (!s_plan.running || s_plan.generation != run_gen) return;
            if (tx_err == ESP_OK) {
                if (s_plan.sent_count < 255) ++s_plan.sent_count;
            } else {
                if (s_plan.fail_count < 255) ++s_plan.fail_count;
            }

            if (s_plan.next_idx >= s_plan.entry_count) {
                const uint16_t pid = s_plan.plan_id;
                const uint8_t sent = s_plan.sent_count;
                const uint8_t fail = s_plan.fail_count;
                s_plan.running = false;
                record_done_locked(pid, sent, fail, RelayPlanEndReason::COMPLETE);
                relay_can_hal_set_plan_active(false);
                notify_done = true;
                should_return = true;
            } else {
                const int64_t next_target_us = s_plan.t0_us +
                    static_cast<int64_t>(s_plan.entries[s_plan.next_idx].offset_ms) * 1000LL;
                if (next_target_us - esp_timer_get_time() > 500LL) {
                    schedule_next_locked();
                    should_return = true;
                }
            }
        }
        if (notify_done) {
            relay_ble_wake();
        }
        if (should_return) {
            return;
        }
        // If next entry shares the exact same offset_ms (or is due within 0.5ms), fire immediately in loop
    }
}

} // namespace

void relay_plan_init(void) {
    if (s_plan_timer) return;
    esp_timer_create_args_t args = {};
    args.callback = &plan_timer_cb;
    args.arg = nullptr;
    args.dispatch_method = ESP_TIMER_TASK;
    args.name = "relay_plan";
    args.skip_unhandled_events = false;
    ESP_ERROR_CHECK(esp_timer_create(&args, &s_plan_timer));
}

RelayPlanAckStatus relay_plan_install(const uint8_t* payload,
                                      size_t payload_len,
                                      int64_t anchor_rx_us,
                                      uint16_t* out_plan_id,
                                      uint16_t* out_anchored_lead_ms) {
    RelayPlanHeader hdr = {};
    uint8_t needed_ports_mask = 0;
    uint8_t needed_fd_ports_mask = 0;

    {
        std::lock_guard<std::mutex> lock(s_plan_mutex);
        RelayPlanAckStatus st = relay_decode_and_validate_plan(
            payload, payload_len, RELAY_BOARD_PORTS, RELAY_BOARD_FD_MASK,
            hdr, s_parse_scratch, RELAY_MAX_PLAN_ENTRIES);

        if (out_plan_id) *out_plan_id = hdr.plan_id;
        if (out_anchored_lead_ms) *out_anchored_lead_ms = hdr.lead_ms;

        if (st != RelayPlanAckStatus::OK) {
            ESP_LOGW(TAG, "PLAN_INSTALL rejected (plan_id=%u, status=%u)", (unsigned)hdr.plan_id, (unsigned)st);
            return st;
        }
        for (uint8_t i = 0; i < hdr.entry_count; ++i) {
            const uint8_t pbit = static_cast<uint8_t>(1U << s_parse_scratch[i].port);
            needed_ports_mask |= pbit;
            if ((s_parse_scratch[i].frame_flags & RELAY_FRAME_FLAG_FDF) != 0) {
                needed_fd_ports_mask |= pbit;
            }
        }
    }

    // Verify all referenced ports are online, not bus_off, and configured for FD if FDF frames exist
    for (uint8_t p = 0; p < RELAY_BOARD_PORTS; ++p) {
        const uint8_t pbit = static_cast<uint8_t>(1U << p);
        if ((needed_ports_mask & pbit) == 0) continue;
        if (!relay_can_hal_is_port_ready(p)) {
            return RelayPlanAckStatus::ERR_PORT_OFFLINE;
        }
        if (relay_can_hal_is_port_bus_off(p)) {
            return RelayPlanAckStatus::ERR_BUS_OFF;
        }
        if ((needed_fd_ports_mask & pbit) != 0 && !relay_can_hal_is_port_fd_enabled(p)) {
            return RelayPlanAckStatus::ERR_FD_UNSUP;
        }
    }

    std::lock_guard<std::mutex> lock(s_plan_mutex);
    if (s_plan_timer) {
        esp_timer_stop(s_plan_timer);
    }
    if (s_plan.running) {
        record_done_locked(s_plan.plan_id, s_plan.sent_count, s_plan.fail_count, RelayPlanEndReason::REPLACED);
    }

    s_plan.running = true;
    ++s_plan.generation;
    s_plan.plan_id = hdr.plan_id;
    s_plan.entry_count = hdr.entry_count;
    s_plan.next_idx = 0;
    s_plan.sent_count = 0;
    s_plan.fail_count = 0;
    const int64_t anchor = (anchor_rx_us > 0) ? anchor_rx_us : esp_timer_get_time();
    s_plan.t0_us = anchor + static_cast<int64_t>(hdr.lead_ms) * 1000LL;
    memcpy(s_plan.entries, s_parse_scratch, sizeof(RelayPlanEntry) * hdr.entry_count);

    relay_can_hal_set_plan_active(true);
    schedule_next_locked();

    ESP_LOGI(TAG, "PLAN_INSTALL accepted: plan_id=%u entries=%u lead=%ums",
             (unsigned)hdr.plan_id, (unsigned)hdr.entry_count, (unsigned)hdr.lead_ms);
    return RelayPlanAckStatus::OK;
}

void relay_plan_abort(uint16_t plan_id) {
    bool notify_done = false;
    uint16_t pid = 0;
    uint8_t sent = 0;
    uint8_t fail = 0;
    {
        std::lock_guard<std::mutex> lock(s_plan_mutex);
        if (!s_plan.running) return;
        if (plan_id != RELAY_PLAN_ABORT_ANY && plan_id != s_plan.plan_id) return;

        if (s_plan_timer) {
            esp_timer_stop(s_plan_timer);
        }
        pid = s_plan.plan_id;
        sent = s_plan.sent_count;
        fail = s_plan.fail_count;
        s_plan.running = false;
        record_done_locked(pid, sent, fail, RelayPlanEndReason::ABORTED);
        relay_can_hal_set_plan_active(false);
        notify_done = true;
    }
    if (notify_done) {
        relay_ble_wake();
        ESP_LOGI(TAG, "PLAN_ABORT stopped plan_id=%u (sent=%u fail=%u)",
                 (unsigned)pid, (unsigned)sent, (unsigned)fail);
    }
}

bool relay_plan_pop_done(RelayPlanDonePayload& out_done) {
    std::lock_guard<std::mutex> lock(s_plan_mutex);
    if (!s_done_pending) return false;
    out_done = s_done_payload;
    s_done_pending = false;
    return true;
}

void relay_plan_get_status(uint16_t* out_active_id,
                           uint16_t* out_last_id,
                           uint8_t* out_last_err) {
    std::lock_guard<std::mutex> lock(s_plan_mutex);
    if (out_active_id) *out_active_id = s_plan.running ? s_plan.plan_id : 0U;
    if (out_last_id) *out_last_id = s_last_plan_id;
    if (out_last_err) *out_last_err = s_last_plan_err;
}
