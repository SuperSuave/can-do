#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>

#ifdef ESP_PLATFORM
#include "psram_alloc.h"
using TraceJsonString = PsramString;
#else
using TraceJsonString = std::string;
#endif

constexpr size_t AUTOMATION_TRACE_RING_CAPACITY = 40;
constexpr size_t AUTOMATION_TRACE_MAX_STEPS = 24;
constexpr size_t AUTOMATION_TRACE_DEFAULT_LIMIT = 10;

enum class TracePhase : uint8_t {
    TRIGGER   = 0,
    CONDITION = 1,
    BRANCH    = 2,
    ACTION    = 3,
    RESULT    = 4,
};

enum class TraceStatus : uint8_t {
    EXECUTED = 0,
    PASSED   = 1,
    FAILED   = 2,
    SKIPPED  = 3,
    BYPASSED = 4,
    INFO     = 5,
};

enum class TraceBranchKind : uint8_t {
    NONE    = 0,
    THEN    = 1,
    ELSE    = 2,
    CHOICE  = 3,
    DEFAULT = 4,
    REPEAT  = 5,
};

enum class TraceOutcome : uint8_t {
    COMPLETED         = 0,
    STOPPED_CONDITION = 1,
    FAILED            = 2,
};

enum class TraceSource : uint8_t {
    DEVICE_TRACE = 0,
    MANUAL       = 1,
};

struct TraceStepRecord {
    uint8_t  phase;       // TracePhase
    uint8_t  status;      // TraceStatus
    uint8_t  indent;      // 0..3
    uint8_t  branch_kind; // TraceBranchKind
    uint32_t offset_ms;
    uint32_t duration_ms;
    char     id[28];
    char     title[72];
    char     subtitle[56];
    char     detail[120];
};

struct TraceRunRecord {
    uint32_t seq_id;
    uint32_t started_uptime_ms;
    uint32_t duration_ms;
    int64_t  started_epoch_ms; // 0 when wall clock is unset/offline
    uint8_t  outcome;          // TraceOutcome
    uint8_t  trigger_source;   // TraceSource
    uint8_t  step_count;
    uint8_t  truncated;
    uint8_t  action_steps;
    uint8_t  failed_steps;
    uint16_t vbat_mv;          // 0 when unknown
    uint8_t  wifi_known;
    uint8_t  wifi_connected;
    uint8_t  valid;
    char     rule_id[48];
    char     rule_name[64];
    char     trigger_id[36];
    char     trigger_label[80];
    char     summary[96];
    char     wifi_ssid[33];
    TraceStepRecord steps[AUTOMATION_TRACE_MAX_STEPS];
};

struct TraceSession {
    TraceRunRecord* rec = nullptr;
    std::atomic<bool> committed{false};
    uint16_t next_step_seq = 0;

    TraceSession() = default;
    TraceSession(const TraceSession&) = delete;
    TraceSession& operator=(const TraceSession&) = delete;
    ~TraceSession();
};

// Initialize the PSRAM-backed trace ring buffer (safe to call multiple times; also auto-inits lazily).
void automation_traces_init(void);

// Start a new hardware trace session allocated in PSRAM (returns nullptr only on OOM).
std::shared_ptr<TraceSession> automation_traces_begin(
    const char* rule_id,
    const char* rule_name,
    const char* trigger_id,
    const char* trigger_label,
    TraceSource source,
    uint32_t started_uptime_ms,
    int64_t started_epoch_ms = 0,
    uint16_t vbat_mv = 0,
    bool wifi_known = false,
    bool wifi_connected = false,
    const char* wifi_ssid = nullptr);

// Append an execution step to an in-flight trace session (zero heap allocations).
// Reserves the final slot for the terminal result step; sets truncated=1 if exceeded.
// Returns the 0-based step index when recorded, or -1 if skipped/truncated.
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
    const char* subtitle = nullptr,
    const char* detail = nullptr);

// Update a previously recorded step (e.g. a REPEAT branch header once loop execution finishes).
void automation_traces_update_step(
    const std::shared_ptr<TraceSession>& session,
    int step_index,
    TraceStatus status,
    uint32_t duration_ms,
    const char* subtitle = nullptr,
    const char* detail = nullptr);

// Finalize and commit a trace session into the PSRAM ring buffer (idempotent — commits at most once).
void automation_traces_commit(
    const std::shared_ptr<TraceSession>& session,
    TraceOutcome outcome,
    uint32_t finished_uptime_ms,
    const char* summary_override = nullptr);

// Rate-limit helper so periodic CAN triggers that fail a guard condition do not flood the ring buffer.
bool automation_traces_should_record_blocked(
    const char* rule_id,
    uint32_t now_uptime_ms,
    uint32_t min_interval_ms = 1000);

// Serialize matching traces (newest-first) as JSON {"traces":[...]} directly into PSRAM.
TraceJsonString automation_traces_to_json(
    const char* rule_id_filter,
    size_t max_results,
    uint32_t now_uptime_ms);

// Clear all buffered traces (when rule_id_filter is null/empty) or only traces for one rule.
size_t automation_traces_clear(const char* rule_id_filter = nullptr);

// Current number of buffered traces (optionally filtered by rule_id).
size_t automation_traces_count(const char* rule_id_filter = nullptr);
