#include "automation_traces.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <vector>

#ifdef ESP_PLATFORM
#include "sdkconfig.h"
#if CONFIG_SPIRAM
#include "esp_heap_caps.h"
#endif
#endif

namespace {

static std::mutex s_traces_mutex;
static TraceRunRecord* s_ring = nullptr;
static size_t s_ring_head = 0;  // Next slot to write
static size_t s_ring_count = 0; // Active valid entries (<= AUTOMATION_TRACE_RING_CAPACITY)
static uint32_t s_seq_counter = 0;

struct BlockedThrottleEntry {
    char rule_id[48];
    uint32_t last_ms;
};
static constexpr size_t BLOCKED_THROTTLE_SLOTS = 16;
static BlockedThrottleEntry s_blocked_throttle[BLOCKED_THROTTLE_SLOTS] = {};
static size_t s_blocked_throttle_next = 0;

static void* alloc_psram_zeroed(size_t bytes) {
    if (bytes == 0) return nullptr;
#if defined(ESP_PLATFORM) && CONFIG_SPIRAM
    void* p = heap_caps_malloc_prefer(bytes, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT);
#else
    void* p = std::malloc(bytes);
#endif
    if (p) {
        std::memset(p, 0, bytes);
    }
    return p;
}

static void copy_cstr(char* dst, size_t dst_size, const char* src) {
    if (!dst || dst_size == 0) return;
    if (!src || src[0] == '\0') {
        dst[0] = '\0';
        return;
    }
    std::strncpy(dst, src, dst_size - 1);
    dst[dst_size - 1] = '\0';
}

static bool ensure_ring_locked() {
    if (s_ring) return true;
    s_ring = static_cast<TraceRunRecord*>(
        alloc_psram_zeroed(AUTOMATION_TRACE_RING_CAPACITY * sizeof(TraceRunRecord)));
    s_ring_head = 0;
    s_ring_count = 0;
    return s_ring != nullptr;
}

static const char* phase_to_str(uint8_t p) {
    switch (static_cast<TracePhase>(p)) {
        case TracePhase::TRIGGER:   return "trigger";
        case TracePhase::CONDITION: return "condition";
        case TracePhase::BRANCH:    return "branch";
        case TracePhase::ACTION:    return "action";
        case TracePhase::RESULT:    return "result";
        default:                    return "action";
    }
}

static const char* status_to_str(uint8_t s) {
    switch (static_cast<TraceStatus>(s)) {
        case TraceStatus::EXECUTED: return "executed";
        case TraceStatus::PASSED:   return "passed";
        case TraceStatus::FAILED:   return "failed";
        case TraceStatus::SKIPPED:  return "skipped";
        case TraceStatus::BYPASSED: return "bypassed";
        case TraceStatus::INFO:     return "info";
        default:                    return "executed";
    }
}

static const char* branch_kind_to_str(uint8_t b) {
    switch (static_cast<TraceBranchKind>(b)) {
        case TraceBranchKind::THEN:    return "then";
        case TraceBranchKind::ELSE:    return "else";
        case TraceBranchKind::CHOICE:  return "choice";
        case TraceBranchKind::DEFAULT: return "default";
        case TraceBranchKind::REPEAT:  return "repeat";
        case TraceBranchKind::NONE:
        default:                       return nullptr;
    }
}

static const char* outcome_to_str(uint8_t o) {
    switch (static_cast<TraceOutcome>(o)) {
        case TraceOutcome::COMPLETED:         return "completed";
        case TraceOutcome::STOPPED_CONDITION: return "stopped_condition";
        case TraceOutcome::FAILED:            return "failed";
        default:                              return "completed";
    }
}

static const char* source_to_str(uint8_t s) {
    switch (static_cast<TraceSource>(s)) {
        case TraceSource::MANUAL:       return "manual";
        case TraceSource::DEVICE_TRACE:
        default:                        return "device_trace";
    }
}

static void append_json_escaped(TraceJsonString& out, const char* s) {
    if (!s) return;
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
        const unsigned char c = *p;
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b";  break;
            case '\f': out += "\\f";  break;
            case '\n': out += "\\n";  break;
            case '\r': out += "\\r";  break;
            case '\t': out += "\\t";  break;
            default:
                if (c < 0x20) {
                    char esc[8];
                    std::snprintf(esc, sizeof(esc), "\\u%04x", static_cast<unsigned>(c));
                    out += esc;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
}

static void append_kv_str(TraceJsonString& out, const char* key, const char* val, bool leading_comma) {
    if (leading_comma) out.push_back(',');
    out.push_back('"');
    out += key;
    out += "\":\"";
    append_json_escaped(out, val ? val : "");
    out.push_back('"');
}

static void append_kv_u32(TraceJsonString& out, const char* key, uint32_t val, bool leading_comma) {
    char buf[48];
    std::snprintf(buf, sizeof(buf), "%s\"%s\":%lu",
                  leading_comma ? "," : "", key, static_cast<unsigned long>(val));
    out += buf;
}

static void append_kv_i64(TraceJsonString& out, const char* key, int64_t val, bool leading_comma) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%s\"%s\":%lld",
                  leading_comma ? "," : "", key, static_cast<long long>(val));
    out += buf;
}

} // namespace

TraceSession::~TraceSession() {
    if (rec) {
        std::free(rec);
        rec = nullptr;
    }
}

void automation_traces_init(void) {
    std::lock_guard<std::mutex> lock(s_traces_mutex);
    ensure_ring_locked();
}

std::shared_ptr<TraceSession> automation_traces_begin(
    const char* rule_id,
    const char* rule_name,
    const char* trigger_id,
    const char* trigger_label,
    TraceSource source,
    uint32_t started_uptime_ms,
    int64_t started_epoch_ms,
    uint16_t vbat_mv,
    bool wifi_known,
    bool wifi_connected,
    const char* wifi_ssid) {
    if (!rule_id || rule_id[0] == '\0') return nullptr;

    TraceRunRecord* rec = static_cast<TraceRunRecord*>(alloc_psram_zeroed(sizeof(TraceRunRecord)));
    if (!rec) return nullptr;

#ifdef ESP_PLATFORM
    auto session = std::allocate_shared<TraceSession>(PsramAllocator<TraceSession>{});
#else
    auto session = std::make_shared<TraceSession>();
#endif
    session->rec = rec;
    rec->valid = 1;
    rec->started_uptime_ms = started_uptime_ms;
    rec->started_epoch_ms = (started_epoch_ms > 1700000000000LL) ? started_epoch_ms : 0;
    rec->trigger_source = static_cast<uint8_t>(source);
    rec->outcome = static_cast<uint8_t>(TraceOutcome::COMPLETED);
    rec->vbat_mv = vbat_mv;
    rec->wifi_known = wifi_known ? 1 : 0;
    rec->wifi_connected = wifi_connected ? 1 : 0;

    copy_cstr(rec->rule_id, sizeof(rec->rule_id), rule_id);
    copy_cstr(rec->rule_name, sizeof(rec->rule_name), (rule_name && rule_name[0]) ? rule_name : rule_id);
    copy_cstr(rec->trigger_id, sizeof(rec->trigger_id), trigger_id);
    copy_cstr(rec->trigger_label, sizeof(rec->trigger_label),
              (trigger_label && trigger_label[0]) ? trigger_label : "ESP32 trigger");
    copy_cstr(rec->wifi_ssid, sizeof(rec->wifi_ssid), wifi_ssid);
    return session;
}

int automation_traces_add_step(
    const std::shared_ptr<TraceSession>& session,
    TracePhase phase,
    TraceStatus status,
    uint8_t indent,
    TraceBranchKind branch_kind,
    uint32_t offset_ms,
    uint32_t duration_ms,
    const char* id,
    const char* title,
    const char* subtitle,
    const char* detail) {
    if (!session || !session->rec || session->committed.load(std::memory_order_acquire)) return -1;
    TraceRunRecord* rec = session->rec;

    if (phase == TracePhase::ACTION && (status == TraceStatus::EXECUTED || status == TraceStatus::PASSED)) {
        if (rec->action_steps < 255) rec->action_steps++;
    }
    if (status == TraceStatus::FAILED) {
        if (rec->failed_steps < 255) rec->failed_steps++;
    }

    // Reserve the final slot for the terminal RESULT step so it is never lost
    const uint8_t limit = (phase == TracePhase::RESULT)
                              ? static_cast<uint8_t>(AUTOMATION_TRACE_MAX_STEPS)
                              : static_cast<uint8_t>(AUTOMATION_TRACE_MAX_STEPS - 1);
    if (rec->step_count >= limit) {
        rec->truncated = 1;
        return -1;
    }

    const int step_idx = static_cast<int>(rec->step_count);
    TraceStepRecord& dst = rec->steps[rec->step_count++];
    std::memset(&dst, 0, sizeof(dst));
    dst.phase = static_cast<uint8_t>(phase);
    dst.status = static_cast<uint8_t>(status);
    dst.indent = (indent > 3) ? 3 : indent;
    dst.branch_kind = static_cast<uint8_t>(branch_kind);
    dst.offset_ms = offset_ms;
    dst.duration_ms = duration_ms;

    if (id && id[0]) {
        copy_cstr(dst.id, sizeof(dst.id), id);
    } else {
        std::snprintf(dst.id, sizeof(dst.id), "step_%u", static_cast<unsigned>(session->next_step_seq++));
    }
    copy_cstr(dst.title, sizeof(dst.title), (title && title[0]) ? title : "Step");
    copy_cstr(dst.subtitle, sizeof(dst.subtitle), subtitle);
    copy_cstr(dst.detail, sizeof(dst.detail), detail);
    return step_idx;
}

void automation_traces_update_step(
    const std::shared_ptr<TraceSession>& session,
    int step_index,
    TraceStatus status,
    uint32_t duration_ms,
    const char* subtitle,
    const char* detail) {
    if (!session || !session->rec || session->committed.load(std::memory_order_acquire)) return;
    TraceRunRecord* rec = session->rec;
    if (step_index < 0 || static_cast<uint8_t>(step_index) >= rec->step_count) return;

    TraceStepRecord& dst = rec->steps[step_index];
    const TraceStatus prev_status = static_cast<TraceStatus>(dst.status);
    if (prev_status != TraceStatus::FAILED && status == TraceStatus::FAILED) {
        if (rec->failed_steps < 255) rec->failed_steps++;
    } else if (prev_status == TraceStatus::FAILED && status != TraceStatus::FAILED) {
        if (rec->failed_steps > 0) rec->failed_steps--;
    }

    dst.status = static_cast<uint8_t>(status);
    dst.duration_ms = duration_ms;
    if (subtitle != nullptr) {
        copy_cstr(dst.subtitle, sizeof(dst.subtitle), subtitle);
    }
    if (detail != nullptr) {
        copy_cstr(dst.detail, sizeof(dst.detail), detail);
    }
}

void automation_traces_commit(
    const std::shared_ptr<TraceSession>& session,
    TraceOutcome outcome,
    uint32_t finished_uptime_ms,
    const char* summary_override) {
    if (!session || !session->rec) return;
    if (session->committed.exchange(true, std::memory_order_acq_rel)) return;

    TraceRunRecord* rec = session->rec;
    const uint32_t duration_ms = (finished_uptime_ms >= rec->started_uptime_ms)
                                     ? (finished_uptime_ms - rec->started_uptime_ms)
                                     : 0;
    rec->duration_ms = duration_ms;

    TraceOutcome final_outcome = outcome;
    if (final_outcome == TraceOutcome::COMPLETED && rec->failed_steps > 0) {
        final_outcome = TraceOutcome::FAILED;
    }
    rec->outcome = static_cast<uint8_t>(final_outcome);

    if (summary_override && summary_override[0]) {
        copy_cstr(rec->summary, sizeof(rec->summary), summary_override);
    } else if (final_outcome == TraceOutcome::STOPPED_CONDITION) {
        copy_cstr(rec->summary, sizeof(rec->summary), "Stopped — guard condition not met");
    } else if (final_outcome == TraceOutcome::FAILED) {
        std::snprintf(rec->summary, sizeof(rec->summary),
                      "Completed with %u error%s (%u action%s ok) in %lu ms",
                      static_cast<unsigned>(rec->failed_steps),
                      rec->failed_steps == 1 ? "" : "s",
                      static_cast<unsigned>(rec->action_steps),
                      rec->action_steps == 1 ? "" : "s",
                      static_cast<unsigned long>(duration_ms));
    } else {
        std::snprintf(rec->summary, sizeof(rec->summary),
                      "Ran %u action%s on ESP32 in %lu ms",
                      static_cast<unsigned>(rec->action_steps),
                      rec->action_steps == 1 ? "" : "s",
                      static_cast<unsigned long>(duration_ms));
    }

    // Append terminal result step directly (we already marked committed=true)
    if (rec->step_count < AUTOMATION_TRACE_MAX_STEPS) {
        TraceStepRecord& res_step = rec->steps[rec->step_count++];
        std::memset(&res_step, 0, sizeof(res_step));
        res_step.phase = static_cast<uint8_t>(TracePhase::RESULT);
        res_step.status = static_cast<uint8_t>(
            final_outcome == TraceOutcome::FAILED
                ? TraceStatus::FAILED
                : (final_outcome == TraceOutcome::STOPPED_CONDITION ? TraceStatus::SKIPPED : TraceStatus::PASSED));
        res_step.indent = 0;
        res_step.branch_kind = static_cast<uint8_t>(TraceBranchKind::NONE);
        res_step.offset_ms = duration_ms;
        res_step.duration_ms = 0;
        copy_cstr(res_step.id, sizeof(res_step.id), "result");
        copy_cstr(res_step.title, sizeof(res_step.title),
                  final_outcome == TraceOutcome::FAILED
                      ? "Finished with errors on ESP32"
                      : (final_outcome == TraceOutcome::STOPPED_CONDITION
                             ? "Stopped at guard condition"
                             : "Finished on ESP32"));
        copy_cstr(res_step.subtitle, sizeof(res_step.subtitle), rec->summary);
        if (rec->truncated) {
            copy_cstr(res_step.detail, sizeof(res_step.detail),
                      "Trace step buffer reached 24-step cap; intermediate steps were truncated.");
        }
    }

    std::lock_guard<std::mutex> lock(s_traces_mutex);
    if (!ensure_ring_locked()) return;
    rec->seq_id = ++s_seq_counter;
    s_ring[s_ring_head] = *rec;
    s_ring_head = (s_ring_head + 1) % AUTOMATION_TRACE_RING_CAPACITY;
    if (s_ring_count < AUTOMATION_TRACE_RING_CAPACITY) {
        s_ring_count++;
    }
}

bool automation_traces_should_record_blocked(
    const char* rule_id,
    uint32_t now_uptime_ms,
    uint32_t min_interval_ms) {
    if (!rule_id || rule_id[0] == '\0') return false;
    std::lock_guard<std::mutex> lock(s_traces_mutex);
    for (size_t i = 0; i < BLOCKED_THROTTLE_SLOTS; ++i) {
        if (s_blocked_throttle[i].rule_id[0] != '\0' &&
            std::strcmp(s_blocked_throttle[i].rule_id, rule_id) == 0) {
            if (now_uptime_ms - s_blocked_throttle[i].last_ms < min_interval_ms) {
                return false;
            }
            s_blocked_throttle[i].last_ms = now_uptime_ms;
            return true;
        }
    }
    BlockedThrottleEntry& slot = s_blocked_throttle[s_blocked_throttle_next];
    s_blocked_throttle_next = (s_blocked_throttle_next + 1) % BLOCKED_THROTTLE_SLOTS;
    copy_cstr(slot.rule_id, sizeof(slot.rule_id), rule_id);
    slot.last_ms = now_uptime_ms;
    return true;
}

TraceJsonString automation_traces_to_json(
    const char* rule_id_filter,
    size_t max_results,
    uint32_t now_uptime_ms) {
    const size_t limit = (max_results == 0 || max_results > AUTOMATION_TRACE_RING_CAPACITY)
                             ? AUTOMATION_TRACE_DEFAULT_LIMIT
                             : max_results;
    const bool has_filter = (rule_id_filter && rule_id_filter[0] != '\0');

#ifdef ESP_PLATFORM
    PsramVector<TraceRunRecord> snapshot;
#else
    std::vector<TraceRunRecord> snapshot;
#endif
    {
        std::lock_guard<std::mutex> lock(s_traces_mutex);
        if (s_ring && s_ring_count > 0) {
            snapshot.reserve(limit);
            for (size_t i = 0; i < s_ring_count && snapshot.size() < limit; ++i) {
                const size_t idx = (s_ring_head + AUTOMATION_TRACE_RING_CAPACITY - 1 - i) %
                                   AUTOMATION_TRACE_RING_CAPACITY;
                const TraceRunRecord& rec = s_ring[idx];
                if (!rec.valid) continue;
                if (has_filter && std::strcmp(rec.rule_id, rule_id_filter) != 0) continue;
                snapshot.push_back(rec);
            }
        }
    }

    TraceJsonString out;
    out.reserve(64 + snapshot.size() * 1400);
    out += "{\"traces\":[";

    for (size_t t = 0; t < snapshot.size(); ++t) {
        const TraceRunRecord& rec = snapshot[t];
        if (t > 0) out.push_back(',');
        out.push_back('{');

        char run_id_buf[80];
        std::snprintf(run_id_buf, sizeof(run_id_buf), "esp_%lu_%s",
                      static_cast<unsigned long>(rec.seq_id), rec.rule_id);
        append_kv_str(out, "run_id", run_id_buf, false);
        append_kv_str(out, "rule_id", rec.rule_id, true);
        append_kv_str(out, "rule_name", rec.rule_name, true);
        if (rec.trigger_id[0] != '\0') {
            append_kv_str(out, "trigger_id", rec.trigger_id, true);
        }
        append_kv_str(out, "trigger_source", source_to_str(rec.trigger_source), true);
        append_kv_str(out, "trigger_label", rec.trigger_label, true);
        append_kv_str(out, "outcome", outcome_to_str(rec.outcome), true);
        append_kv_str(out, "summary", rec.summary, true);

        if (rec.started_epoch_ms > 1700000000000LL) {
            append_kv_i64(out, "started_at_ms", rec.started_epoch_ms, true);
        }
        const uint32_t age_ms = (now_uptime_ms >= rec.started_uptime_ms)
                                    ? (now_uptime_ms - rec.started_uptime_ms)
                                    : 0;
        append_kv_u32(out, "age_ms", age_ms, true);
        append_kv_u32(out, "duration_ms", rec.duration_ms, true);
        if (rec.truncated) {
            out += ",\"truncated\":true";
        }

        // Context snapshot
        out += ",\"context\":{\"executed_on\":\"device\"";
        if (rec.vbat_mv > 0) {
            const uint32_t centivolts = (static_cast<uint32_t>(rec.vbat_mv) + 5U) / 10U;
            char vbuf[24];
            std::snprintf(vbuf, sizeof(vbuf), "%lu.%02lu",
                          static_cast<unsigned long>(centivolts / 100U),
                          static_cast<unsigned long>(centivolts % 100U));
            append_kv_str(out, "voltage", vbuf, true);
        }
        if (rec.wifi_known) {
            out += ",\"wifi_connected\":";
            out += rec.wifi_connected ? "true" : "false";
            if (rec.wifi_ssid[0] != '\0') {
                append_kv_str(out, "wifi_ssid", rec.wifi_ssid, true);
            }
        }
        out.push_back('}');

        // Steps array
        out += ",\"steps\":[";
        for (uint8_t s = 0; s < rec.step_count && s < AUTOMATION_TRACE_MAX_STEPS; ++s) {
            const TraceStepRecord& st = rec.steps[s];
            if (s > 0) out.push_back(',');
            out.push_back('{');
            append_kv_str(out, "id", st.id, false);
            append_kv_str(out, "phase", phase_to_str(st.phase), true);
            append_kv_str(out, "status", status_to_str(st.status), true);
            append_kv_str(out, "title", st.title, true);
            if (st.subtitle[0] != '\0') {
                append_kv_str(out, "subtitle", st.subtitle, true);
            }
            if (st.detail[0] != '\0') {
                append_kv_str(out, "detail", st.detail, true);
            }
            append_kv_u32(out, "offset_ms", st.offset_ms, true);
            if (st.duration_ms > 0) {
                append_kv_u32(out, "duration_ms", st.duration_ms, true);
            }
            append_kv_u32(out, "indent", st.indent, true);
            const char* bkind = branch_kind_to_str(st.branch_kind);
            if (bkind) {
                append_kv_str(out, "branch_kind", bkind, true);
            }
            out.push_back('}');
        }
        out += "]}";
    }

    out += "]}";
    return out;
}

size_t automation_traces_clear(const char* rule_id_filter) {
    std::lock_guard<std::mutex> lock(s_traces_mutex);
    if (!s_ring || s_ring_count == 0) return 0;

    const bool has_filter = (rule_id_filter && rule_id_filter[0] != '\0');
    if (!has_filter) {
        const size_t removed = s_ring_count;
        std::memset(s_ring, 0, AUTOMATION_TRACE_RING_CAPACITY * sizeof(TraceRunRecord));
        s_ring_head = 0;
        s_ring_count = 0;
        std::memset(s_blocked_throttle, 0, sizeof(s_blocked_throttle));
        return removed;
    }

    // Compact remaining entries preserving oldest-to-newest order
    size_t removed = 0;
    const size_t oldest = (s_ring_head + AUTOMATION_TRACE_RING_CAPACITY - s_ring_count) %
                          AUTOMATION_TRACE_RING_CAPACITY;
#ifdef ESP_PLATFORM
    PsramVector<TraceRunRecord> kept;
#else
    std::vector<TraceRunRecord> kept;
#endif
    kept.reserve(s_ring_count);
    for (size_t i = 0; i < s_ring_count; ++i) {
        const size_t idx = (oldest + i) % AUTOMATION_TRACE_RING_CAPACITY;
        if (s_ring[idx].valid && std::strcmp(s_ring[idx].rule_id, rule_id_filter) == 0) {
            removed++;
        } else if (s_ring[idx].valid) {
            kept.push_back(s_ring[idx]);
        }
    }
    std::memset(s_ring, 0, AUTOMATION_TRACE_RING_CAPACITY * sizeof(TraceRunRecord));
    for (size_t i = 0; i < kept.size(); ++i) {
        s_ring[i] = kept[i];
    }
    s_ring_count = kept.size();
    s_ring_head = kept.size() % AUTOMATION_TRACE_RING_CAPACITY;

    for (size_t i = 0; i < BLOCKED_THROTTLE_SLOTS; ++i) {
        if (std::strcmp(s_blocked_throttle[i].rule_id, rule_id_filter) == 0) {
            s_blocked_throttle[i].rule_id[0] = '\0';
            s_blocked_throttle[i].last_ms = 0;
        }
    }
    return removed;
}

size_t automation_traces_count(const char* rule_id_filter) {
    std::lock_guard<std::mutex> lock(s_traces_mutex);
    if (!s_ring || s_ring_count == 0) return 0;
    const bool has_filter = (rule_id_filter && rule_id_filter[0] != '\0');
    if (!has_filter) return s_ring_count;

    size_t count = 0;
    for (size_t i = 0; i < s_ring_count; ++i) {
        const size_t idx = (s_ring_head + AUTOMATION_TRACE_RING_CAPACITY - 1 - i) %
                           AUTOMATION_TRACE_RING_CAPACITY;
        if (s_ring[idx].valid && std::strcmp(s_ring[idx].rule_id, rule_id_filter) == 0) {
            count++;
        }
    }
    return count;
}
