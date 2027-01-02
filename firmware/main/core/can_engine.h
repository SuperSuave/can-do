#pragma once

#include "types.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "driver/twai.h"
#include "can.h"
#include <unordered_map>
#include <array>
#include <atomic>

struct CachedCanFrame {
    uint8_t dlc;
    uint8_t data[8];
};

extern QueueHandle_t tx_command_queue;

// Global Control Flags
extern std::atomic<bool> g_automations_enabled;
extern std::atomic<bool> g_catalog_reloading;
extern std::atomic<bool> g_sniffer_mode;
extern std::atomic<bool> g_hardware_listen_only;
extern std::atomic<bool> g_mitm_bridge_enabled;
extern std::atomic<bool> g_twai_reconfig_pending;
extern std::atomic<twai_mode_t> g_twai_requested_mode;

void set_automations_enabled(bool enabled);
void set_sniffer_mode(bool enabled, bool hardware_listen_only);
bool set_mitm_bridge_enabled(bool enabled);
bool can_engine_can_enable_mitm(void);
CanTopology can_engine_get_topology(void);
bool can_engine_is_twai_fd_guarded(void);
int64_t can_engine_get_bus_last_rx_age_ms(can_bus_t bus);
void can_engine_apply_phy_config(bool hardware_ready = true);
void can_engine_load_preferences(bool hardware_ready = true);

void init_can_engine(void);
void can_engine_prepare_deep_sleep(void);
void can_engine_wake_from_standby(void);
bool can_engine_is_in_standby(void);
void can_engine_wake_time_scheduler(void);
esp_err_t can_engine_get_status_info(twai_status_info_t* status_info);
extern "C" bool can_engine_is_bus_awake(uint32_t max_silence_ms);
bool can_engine_inject_frame(const twai_message_t* msg, can_bus_t bus = CAN_BUS_0);
struct RelayRxFilterEntry;
bool can_engine_inject_remote_frame(LogicalBus logical_bus,
                                    uint32_t can_id,
                                    const uint8_t* data,
                                    uint8_t len,
                                    bool extd = false);
size_t can_engine_collect_remote_rx_filters(LogicalBus target_bus,
                                            RelayRxFilterEntry* out,
                                            size_t max_entries);
bool evaluate_condition(const AutomationCondition& cond, bool mutate_sustained = true);
bool evaluate_condition_readonly(const AutomationCondition& cond);
bool is_match(const uint8_t* incoming_data, const EntityOption& option, uint8_t dlc = 8);

void execute_can_burst(uint32_t can_id, const PsramVector<ActionStep>& steps, uint32_t delay_ms);
bool queue_entity_command(const std::string& entity_id, const std::string& command_label);
std::string can_engine_get_entity_state(const std::string& entity_id);
bool queue_action_steps(uint32_t can_id, uint32_t delay_ms, const PsramVector<ActionStep>& steps, const std::string& trigger_id = "", std::shared_ptr<std::atomic<bool>> rule_is_running = nullptr, std::shared_ptr<TraceSession> trace_session = nullptr);
bool get_cached_can_frame(uint32_t can_id, uint8_t out_data[8], uint8_t* out_dlc = nullptr, uint8_t bus = CAN_BUS_0, bool allow_bus_fallback = true);
bool get_cached_can_frame_for_mqtt(uint32_t can_id, uint8_t out_data[8], uint8_t* out_dlc = nullptr);
void can_engine_publish_cached_entity_states_to_mqtt(void);

struct BleButtonEvent;

void can_rx_task(void* arg);
void can_tx_task(void* arg);
void time_scheduler_task(void* arg);
void can_engine_on_device_event(const std::string& event_type, const std::string& detail_str, int8_t rssi = 0);
void can_engine_on_ble_event(const std::string& address, const std::string& button, const std::string& action, const std::string& combo = "", uint32_t hold_seconds = 0);
void can_engine_set_ble_learn_mode(bool active, uint32_t duration_ms = 30000);
void can_engine_on_ble_device_event(const std::string& address, const std::string& event, int8_t rssi, const std::string& name = "", bool is_paak = false);
void can_engine_on_ble_beacon_event(const std::string& uuid, const std::string& event, int8_t rssi, uint16_t major = 0, uint16_t minor = 0, const std::string& mac = "", const std::string& name = "");

#define RTC_CRASH_MAGIC 0xDEADBEE3
#define RTC_CAN_STATE_MAGIC 0xCA11D003
#define RTC_MAX_SAVED_FRAMES 128

struct RtcCanFrameEntry {
    uint32_t can_id;
    uint8_t  bus;
    uint8_t  dlc;
    uint8_t  data[8];
};

struct RtcCanStateCache {
    uint32_t magic;
    uint32_t crc32;
    uint32_t count;
    uint32_t timestamp_sec;
    int64_t  esp_timer_us_at_sync;
    uint64_t wall_time_epoch_at_sync;
    uint8_t  time_valid;
    RtcCanFrameEntry frames[RTC_MAX_SAVED_FRAMES];
};

extern std::atomic<bool> g_state_restored_from_rtc;

enum class TimeSyncSource : uint8_t {
    NONE    = 0,
    RTC     = 1,
    HTTP    = 2,
    NTP     = 3,
    CAN_GPS = 4,
};

struct VehicleClockFrame {
    uint8_t  time_setting = 0; // D1[1:0]: 0=Unset, 1=Manual, 2=GPS Auto-Time, 3=Invalid
    uint8_t  hu_status    = 0; // D1[5:2]: 1=Booting, 2=GPS Available, 3=Setting, 4=GPS Unavail, 15=Invalid
    uint8_t  time_format  = 0; // D1[7:6]: 0=Unknown, 1=12h, 2=24h, 3=Invalid
    uint8_t  am_pm        = 0; // D8[1:0]: 0=24h/NA, 1=AM, 2=PM, 3=Invalid
    uint16_t year         = 0; // 1900..2199 when valid
    uint8_t  month        = 0; // 1..12 when valid
    uint8_t  day          = 0; // 1..31 when valid
    uint8_t  hour         = 0; // 0..23 when valid
    uint8_t  minute       = 0; // 0..59 when valid
    uint8_t  second       = 0; // 0..59 when valid
    bool     date_valid   = false;
    bool     time_valid   = false;
    bool     gps_available = false;
};

void rtc_can_state_save(void);
bool rtc_can_state_restore(void);
void rtc_clock_anchor_update(uint64_t epoch_sec);
void can_engine_set_time_sync_source(TimeSyncSource source);
TimeSyncSource can_engine_get_time_sync_source(void);
const char* can_engine_time_sync_source_str(TimeSyncSource source);
bool decode_vehicle_clock_4f0(const uint8_t* data, uint8_t dlc, VehicleClockFrame* out);
void can_engine_hydrate_from_mqtt(const std::string& entity_id, const std::string& state);

// Phone location (pushed from the mobile app over BLE, LAN HTTP, or MQTT)
struct PhoneLocationSnapshot {
    bool     valid = false;
    bool     fresh = false;
    double   lat = 0.0;
    double   lon = 0.0;
    float    accuracy_m = -1.0f;
    uint64_t timestamp_ms = 0;
    uint32_t age_ms = 0;
    bool     age_known = false;
};
bool can_engine_update_phone_location(double lat, double lon, float accuracy_m = -1.0f, uint64_t timestamp_ms = 0);
bool can_engine_get_phone_location(double* lat, double* lon, float* accuracy_m = nullptr);
bool can_engine_get_phone_location_snapshot(PhoneLocationSnapshot* out);
double can_engine_distance_to_phone_location_m(double lat, double lon);
void decode_can_frame_entities(uint32_t identifier, const uint8_t* data, uint8_t data_length_code, uint8_t frame_bus = CAN_BUS_0, bool allow_clock_sync = true);

// Active CAN ID discovery tracking
void can_engine_record_active_id(uint32_t can_id);
std::vector<uint32_t> can_engine_get_active_ids(void);
bool can_engine_has_active_ids_changed(void);
void can_engine_clear_active_ids_changed(void);

// Lightweight per-bus recent CAN ID probe (rolling 5s window, zero heap churn)
constexpr uint32_t CAN_BUS_PROBE_WINDOW_MS = 5000;
constexpr size_t CAN_BUS_PROBE_MAX_EXT_IDS = 8;

struct BusProbeSnapshot {
    uint32_t std_bits[64]; // 2048 standard 11-bit IDs (256 bytes)
    uint32_t ext_ids[CAN_BUS_PROBE_MAX_EXT_IDS];
    uint8_t  ext_count;
    uint32_t recent_frames;
};

void can_engine_record_bus_probe_id(can_bus_t bus, uint32_t can_id, uint32_t now_ms);
void can_engine_get_bus_probe(can_bus_t bus, BusProbeSnapshot* out_snap);

struct RtcCrashInfo {
    uint32_t magic;
    uint32_t can_id;
    uint8_t  dlc;
    uint8_t  data[8];
    uint32_t step_marker;
    char     last_decoder[32];
    uint32_t uptime_sec;
    uint32_t free_heap;
    uint32_t min_free_heap;
    uint32_t internal_free_heap;
    uint32_t can0_rx_overflow;
    uint32_t can1_rx_overflow;
    uint8_t  twdt_triggered;
    uint8_t  last_abnormal_reset_reason;
    uint8_t  twdt_cpus_fail;
    char     cpu0_task[16];
    char     cpu1_task[16];
    char     twdt_tasks[48];
    char     last_event[32];
};

const RtcCrashInfo* get_rtc_crash_info(void);
void rtc_crash_record(uint32_t can_id, uint8_t dlc, const uint8_t* data, uint32_t step, const char* decoder);
void rtc_crash_record_event(const char* event_name);
void init_crash_diagnostics(void);
