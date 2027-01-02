#pragma once

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>
#include <array>
#include <memory>
#include <atomic>
#include <mutex>
#include "psram_alloc.h"

constexpr inline uint32_t make_bus_can_key(uint8_t bus, uint32_t can_id) {
    return (static_cast<uint32_t>(bus & 0x07U) << 29) | (can_id & 0x1FFFFFFFU);
}
constexpr inline uint8_t bus_from_can_key(uint32_t key) {
    return static_cast<uint8_t>((key >> 29) & 0x07U);
}
constexpr inline uint32_t can_id_from_key(uint32_t key) {
    return key & 0x1FFFFFFFU;
}

constexpr uint8_t CAN_PORT_UNASSIGNED = 0x07U;

enum class LogicalBus : uint8_t {
    NONE  = 0,
    M_CAN = 1, // Classic 500k (default when vehicle_bus is omitted)
    B_CAN = 2, // Classic 500k
    I_CAN = 3, // Classic 500k
    D_CAN = 4, // Classic 500k (OBD-II)
    C_CAN = 5, // CAN FD 500k/2M
    E_CAN = 6, // CAN FD 500k/2M
    G_CAN = 7, // CAN FD 500k/2M
    P_CAN = 8, // CAN FD 500k/2M
};

enum class CanPhyOverride : uint8_t {
    AUTO         = 0,
    CLASSIC_500K = 1,
    CAN_FD       = 2,
};

enum class BusEndpointKind : uint8_t {
    NONE   = 0,
    LOCAL  = 1,
    REMOTE = 2,
};

// Binds a canonical logical bus (M_CAN..P_CAN) to a port on a paired BLE relay.
struct RemoteBusBinding {
    char relay_id[13] = {0}; // 12-char lowercase hex + NUL; empty = unbound
    uint8_t port = 0;
    bool bound() const { return relay_id[0] != '\0'; }
    bool operator==(const RemoteBusBinding& o) const {
        return port == o.port && std::memcmp(relay_id, o.relay_id, sizeof(relay_id)) == 0;
    }
};

struct BusEndpoint {
    BusEndpointKind kind = BusEndpointKind::NONE;
    uint8_t port = CAN_PORT_UNASSIGNED; // Local CAN0/1 or remote relay port 0/1
    char relay_id[13] = {0};
};

struct CanTopology {
    LogicalBus can0 = LogicalBus::M_CAN;
    LogicalBus can1 = LogicalBus::NONE;
    uint8_t mitm_vehicle_port = 0; // 0 = CAN0 is vehicle side, 1 = CAN1 is vehicle side
    CanPhyOverride phy_can0 = CanPhyOverride::AUTO;
    CanPhyOverride phy_can1 = CanPhyOverride::AUTO;
    // Indexed by static_cast<uint8_t>(bus) - 1 for M_CAN..P_CAN (no heap).
    RemoteBusBinding remote_buses[8];
    bool operator==(const CanTopology& o) const {
        if (!(can0 == o.can0 && can1 == o.can1 &&
              mitm_vehicle_port == o.mitm_vehicle_port &&
              phy_can0 == o.phy_can0 && phy_can1 == o.phy_can1)) {
            return false;
        }
        for (size_t i = 0; i < 8; ++i) {
            if (!(remote_buses[i] == o.remote_buses[i])) return false;
        }
        return true;
    }
    bool operator!=(const CanTopology& o) const { return !(*this == o); }
};

constexpr inline const char* logical_bus_to_str(LogicalBus bus) {
    switch (bus) {
        case LogicalBus::M_CAN: return "m_can";
        case LogicalBus::B_CAN: return "b_can";
        case LogicalBus::I_CAN: return "i_can";
        case LogicalBus::D_CAN: return "d_can";
        case LogicalBus::C_CAN: return "c_can";
        case LogicalBus::E_CAN: return "e_can";
        case LogicalBus::G_CAN: return "g_can";
        case LogicalBus::P_CAN: return "p_can";
        case LogicalBus::NONE:
        default:                return "none";
    }
}

inline LogicalBus parse_logical_bus_str(const char* s, LogicalBus fallback = LogicalBus::M_CAN, bool allow_none = false) {
    if (!s || s[0] == '\0') return fallback;
    auto eq_ci = [](const char* a, const char* b) -> bool {
        while (*a && *b) {
            char ca = (*a >= 'A' && *a <= 'Z') ? static_cast<char>(*a - 'A' + 'a') : *a;
            char cb = (*b >= 'A' && *b <= 'Z') ? static_cast<char>(*b - 'A' + 'a') : *b;
            if (ca != cb) return false;
            ++a;
            ++b;
        }
        return *a == '\0' && *b == '\0';
    };
    if (eq_ci(s, "m_can")) return LogicalBus::M_CAN;
    if (eq_ci(s, "b_can")) return LogicalBus::B_CAN;
    if (eq_ci(s, "i_can")) return LogicalBus::I_CAN;
    if (eq_ci(s, "d_can")) return LogicalBus::D_CAN;
    if (eq_ci(s, "c_can")) return LogicalBus::C_CAN;
    if (eq_ci(s, "e_can")) return LogicalBus::E_CAN;
    if (eq_ci(s, "g_can")) return LogicalBus::G_CAN;
    if (eq_ci(s, "p_can")) return LogicalBus::P_CAN;
    if (allow_none && eq_ci(s, "none")) return LogicalBus::NONE;
    return fallback;
}

inline CanPhyOverride parse_phy_override_str(const char* s) {
    if (!s || s[0] == '\0') return CanPhyOverride::AUTO;
    auto eq_ci = [](const char* a, const char* b) -> bool {
        while (*a && *b) {
            char ca = (*a >= 'A' && *a <= 'Z') ? static_cast<char>(*a - 'A' + 'a') : *a;
            char cb = (*b >= 'A' && *b <= 'Z') ? static_cast<char>(*b - 'A' + 'a') : *b;
            if (ca != cb) return false;
            ++a;
            ++b;
        }
        return *a == '\0' && *b == '\0';
    };
    if (eq_ci(s, "classic_500k") || eq_ci(s, "classic")) return CanPhyOverride::CLASSIC_500K;
    if (eq_ci(s, "can_fd_500k_2m") || eq_ci(s, "can_fd") || eq_ci(s, "fd")) return CanPhyOverride::CAN_FD;
    return CanPhyOverride::AUTO;
}

constexpr inline bool logical_bus_is_fd(LogicalBus bus) {
    return bus == LogicalBus::C_CAN || bus == LogicalBus::E_CAN ||
           bus == LogicalBus::G_CAN || bus == LogicalBus::P_CAN;
}

constexpr inline bool resolve_port_is_fd(LogicalBus bus, CanPhyOverride ovr) {
    if (ovr == CanPhyOverride::CAN_FD) return true;
    if (ovr == CanPhyOverride::CLASSIC_500K) return false;
    return logical_bus_is_fd(bus);
}

constexpr inline bool can_topology_allows_mitm(const CanTopology& topo) {
    return topo.can0 != LogicalBus::NONE && topo.can0 == topo.can1;
}

constexpr inline uint8_t resolve_logical_bus_port(LogicalBus target, const CanTopology& topo) {
    if (target == LogicalBus::NONE) return CAN_PORT_UNASSIGNED;
    if (topo.can0 == target && topo.can1 == target) {
        return (topo.mitm_vehicle_port == 1) ? 1U : 0U;
    }
    if (topo.can0 == target) return 0U;
    if (topo.can1 == target) return 1U;
    return CAN_PORT_UNASSIGNED;
}

// Local ports always win; otherwise falls back to a bound remote relay port.
inline BusEndpoint resolve_logical_bus_endpoint(LogicalBus target, const CanTopology& topo) {
    BusEndpoint ep;
    const uint8_t local = resolve_logical_bus_port(target, topo);
    if (local < 2U) {
        ep.kind = BusEndpointKind::LOCAL;
        ep.port = local;
        return ep;
    }
    const uint8_t v = static_cast<uint8_t>(target);
    if (v >= 1U && v <= 8U && topo.remote_buses[v - 1U].bound()) {
        ep.kind = BusEndpointKind::REMOTE;
        ep.port = topo.remote_buses[v - 1U].port;
        std::memcpy(ep.relay_id, topo.remote_buses[v - 1U].relay_id, sizeof(ep.relay_id));
        ep.relay_id[12] = '\0';
    }
    return ep;
}

constexpr inline uint8_t logical_bus_bit(LogicalBus bus) {
    uint8_t v = static_cast<uint8_t>(bus);
    return (v >= 1U && v <= 8U) ? static_cast<uint8_t>(1U << (v - 1U)) : 0U;
}

constexpr inline uint8_t resolve_rx_bus_port(LogicalBus primary_rx, uint8_t fallback_rx_mask,
                                             LogicalBus vehicle_bus, const CanTopology& topo) {
    if (primary_rx != LogicalBus::NONE) {
        uint8_t p = resolve_logical_bus_port(primary_rx, topo);
        if (p < 2U) return p;
        if (fallback_rx_mask != 0U) {
            if (topo.can0 != LogicalBus::NONE && (fallback_rx_mask & logical_bus_bit(topo.can0))) {
                return (topo.can1 == topo.can0 && topo.mitm_vehicle_port == 1) ? 1U : 0U;
            }
            if (topo.can1 != LogicalBus::NONE && (fallback_rx_mask & logical_bus_bit(topo.can1))) {
                return 1U;
            }
        }
        return CAN_PORT_UNASSIGNED;
    }
    return resolve_logical_bus_port(vehicle_bus, topo);
}

constexpr inline uint8_t resolve_tx_bus_port(LogicalBus primary_tx, uint8_t fallback_tx_mask,
                                             LogicalBus vehicle_bus, const CanTopology& topo) {
    if (primary_tx != LogicalBus::NONE) {
        uint8_t p = resolve_logical_bus_port(primary_tx, topo);
        if (p < 2U) return p;
        if (fallback_tx_mask != 0U) {
            if (topo.can0 != LogicalBus::NONE && (fallback_tx_mask & logical_bus_bit(topo.can0))) {
                return (topo.can1 == topo.can0 && topo.mitm_vehicle_port == 1) ? 1U : 0U;
            }
            if (topo.can1 != LogicalBus::NONE && (fallback_tx_mask & logical_bus_bit(topo.can1))) {
                return 1U;
            }
        }
        return CAN_PORT_UNASSIGNED;
    }
    return resolve_logical_bus_port(vehicle_bus, topo);
}

struct SustainedState {
    std::mutex mtx;
    bool active = false;
    uint32_t since_ms = 0;
    bool fired = false;
};

enum class ConditionLogic {
    LEAF,
    AND_GROUP,
    OR_GROUP,
    NOT_GROUP
};

enum class ConditionOperator {
    EQUAL,
    NOT_EQUAL,
    LESS_THAN,
    LESS_THAN_OR_EQUAL,
    GREATER_THAN,
    GREATER_THAN_OR_EQUAL
};

struct AutomationCondition;
struct ActionStep;

struct AutomationCondition {
    ConditionLogic logic = ConditionLogic::LEAF;
    std::string type = "can_state"; // "can_state", "time_condition", or "triggered_by"
    std::string source;             // Optional source category ("can", "wifi", "ble", "device", etc.)

    // Trigger ID evaluation field (for type == "triggered_by")
    std::string trigger_id;

    // Leaf CAN evaluation fields
    uint32_t can_id = 0;
    uint8_t bus = 0;
    uint8_t byte_index = 0; // 0..7 (from D1..D8)
    uint8_t byte_mask = 0xFF; // Bitmask (e.g. 0xF0, 0xFF)
    bool has_bus = false;
    ConditionOperator op = ConditionOperator::EQUAL;
    uint8_t target_value = 0;
    float target_float = 0.0f;

    // Time window evaluation fields (minutes from midnight 0..1439, bitmask 1 << tm_wday)
    uint16_t start_time_min = 0;
    uint16_t end_time_min = 1439;
    uint8_t weekdays_mask = 0x7F; // Default all 7 days (bits 0..6: Sun..Sat)
    LogicalBus logical_bus = LogicalBus::NONE;
    uint8_t logical_bus_fallbacks = 0;

    // ESP32 Device / Wi-Fi evaluation fields
    std::string device_property; // "wifi_ssid", "wifi_connected", "wifi_mode", "wifi_rssi", "ap_client_connected", "ap_client_rssi", "ble_connected", "ble_rssi"
    std::string target_string;   // SSID, mode ("ap", "sta", "both", "disabled"), client MAC ("AA:BB:CC:DD:EE:FF"), or button name
    int8_t target_rssi = 0;      // Target RSSI in dBm
    bool target_bool = true;     // Boolean expectation

    // Phone location geofence evaluation fields
    double location_lat = 0.0;
    double location_lon = 0.0;
    float location_radius_m = 150.0f;

    // Bluetooth BLE evaluation fields
    std::string ble_button;      // e.g. "volume_up", "mute+volume_down"
    std::string ble_action;      // "press", "tap", "release", "hold", "hold_1s".."hold_Ns", "any"
    std::string ble_device;      // Optional device address or name filter
    std::string beacon_uuid;     // Optional iBeacon UUID or beacon MAC filter
    uint16_t beacon_major = 0;
    uint16_t beacon_minor = 0;

    // Sustained state duration requirement (0 = immediate)
    uint32_t for_ms = 0;
    std::shared_ptr<SustainedState> sustained;

    // Nested sub-conditions for AND, OR, NOT groups
    PsramVector<AutomationCondition> sub_conditions;
};

enum class ActionType {
    TRANSMIT_FRAME,
    ENTITY_COMMAND,
    DELAY,
    IF_THEN,
    CHOOSE,
    CYCLE_ENTITY,
    TRACK_POPUP,
    CLIMATE_TARGET,
    PRECONDITION,
    HUD_NAV,
    REPEAT_UNTIL,
    WAIT_FOR
};

struct ChoiceBranch {
    PsramVector<AutomationCondition> conditions;
    PsramVector<ActionStep> sequence;
    bool conditions_invalid = false;
};

struct ActionStep {
    ActionType type = ActionType::TRANSMIT_FRAME;
    uint32_t can_id = 0;
    uint8_t bus = 0;
    uint8_t payload[8] = {0};
    uint8_t mask = 0;
    uint8_t repeat = 1;
    uint8_t dlc = 8;
    LogicalBus logical_bus = LogicalBus::NONE;
    uint8_t logical_bus_fallbacks = 0;
    uint32_t delay_ms = 0;
    std::string entity_id;
    std::string command;
    std::string popup_message;
    std::string popup_level = "info"; // "none", "info", "warning", "error"
    std::string popup_text;
    std::string popup_subtitle; // Optional HUD line 2 (artist/subtitle) or Call Line 2 (number)
    std::string popup_style;    // "media" (default), "call_incoming", "call_active", "call_outgoing"
    uint32_t hold_ms = 5000;

    // For CLIMATE_TARGET
    float target_temp_c = 21.0f;
    uint32_t duration_minutes = 10;
    bool defrost = false;
    std::string zone = "driver";
    bool sync_on = false;
    bool driver_only = false;
    bool monitor_0x38 = true;

    // For PRECONDITION
    std::string precon_mode = "persistent";
    std::string precon_action = "start";

    // For HUD_NAV
    uint8_t nav_icon = 0;
    uint16_t nav_direction_deg = 0;
    uint16_t nav_distance_meters = 0xFFFF;
    uint8_t nav_bars = 0;
    uint8_t nav_speed_limit = 0;
    bool nav_camera_alert = false;
    std::string nav_street;
    std::string nav_action;
    bool nav_has_lane_guidance = false;
    uint8_t nav_num_lanes = 0;
    uint8_t nav_lane_directions[8] = {0};
    uint8_t nav_lane_recommended[8] = {0};

    // For IF_THEN
    PsramVector<AutomationCondition> if_conditions;
    PsramVector<ActionStep> then_steps;
    PsramVector<ActionStep> else_steps;
    bool if_conditions_invalid = false;

    // For CHOOSE / CYCLE_ENTITY
    PsramVector<ChoiceBranch> choices;
    PsramVector<ActionStep> default_steps;
    PsramVector<std::string> cycle_states;
    std::string cycle_direction = "forward"; // "forward", "reverse", "ping_pong"
    bool cycle_wrap = true;
    std::string cycle_fallback_state = "__first__";
    bool cycle_show_popup = true;
    std::string cycle_popup_prefix;
    bool cycle_ping_pong = false;
    std::shared_ptr<std::atomic<int>> ping_pong_dir; // +1 forward, -1 reverse

    // For REPEAT_UNTIL / WAIT_FOR
    uint32_t interval_ms = 1000;
    uint32_t timeout_ms = 30000;
    AutomationCondition condition;
    PsramVector<ActionStep> sequence;
};

struct CatalogStep {
    ActionType type = ActionType::TRANSMIT_FRAME; // TRANSMIT_FRAME, DELAY, or HUD_NAV
    uint32_t can_id = 0;
    uint32_t delay_ms = 0;
    uint8_t bus = 0;
    uint8_t payload[8] = {0};
    uint8_t mask = 0;
    uint8_t repeat = 1;
    uint8_t nav_icon = 0;
    uint8_t dlc = 8;
    LogicalBus logical_bus = LogicalBus::NONE; // Used for remote relay dispatch when `bus` is unwired locally
    uint8_t logical_bus_fallbacks = 0;
};

inline PsramVector<ActionStep> catalog_steps_to_action_steps(const PsramVector<CatalogStep>& src) {
    PsramVector<ActionStep> out;
    out.reserve(src.size());
    for (const auto& cs : src) {
        ActionStep a;
        a.type = cs.type;
        a.can_id = cs.can_id;
        a.delay_ms = cs.delay_ms;
        a.bus = cs.bus;
        std::memcpy(a.payload, cs.payload, sizeof(a.payload));
        a.mask = cs.mask;
        a.repeat = cs.repeat;
        a.dlc = cs.dlc;
        a.logical_bus = cs.logical_bus;
        a.logical_bus_fallbacks = cs.logical_bus_fallbacks;
        a.nav_icon = cs.nav_icon;
        out.push_back(std::move(a));
    }
    return out;
}

struct EntityOption {
    std::string label;
    bool is_default = false;
    uint8_t match_payload[8] = {0};
    uint8_t match_mask = 0;
    uint8_t invert_mask = 0; // Bit set if comparison is inverted ('!0x..')
    uint8_t byte_masks[8] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
    PsramVector<CatalogStep> steps;
};

enum class MitmMode {
    NONE = 0,
    ALWAYS = 1,
    ON_DEMAND = 2
};

enum class MitmDirection : uint8_t {
    LEGACY_RAW        = 0, // Resolve from cfg_source_bus / cfg_target_bus
    MODULE_TO_VEHICLE = 1, // Block frames from module side -> vehicle side
    VEHICLE_TO_MODULE = 2  // Block frames from vehicle side -> module side
};

struct EntityMitmConfig {
    MitmMode mode = MitmMode::NONE;
    uint8_t source_bus = 1;
    uint8_t target_bus = 0;
    uint8_t cfg_source_bus = 1;
    uint8_t cfg_target_bus = 0;
    LogicalBus bus = LogicalBus::NONE; // Logical MITM bus (defaults to entity's primary bus)
    MitmDirection direction = MitmDirection::LEGACY_RAW;
    bool topology_active = false; // True only when active topology has MITM inline on this logical bus
    PsramVector<uint32_t> block_can_ids;
    PsramVector<uint32_t> reverse_block_can_ids;
    bool has_match = false;
    uint8_t match_payload[8] = {0};
    uint8_t match_mask = 0;
    uint8_t invert_mask = 0;
    uint8_t byte_masks[8] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
    uint32_t hold_ms = 5000;
};

struct CanEntity {
    std::string id;
    std::string ha_name;
    std::string ha_domain;
    std::string ha_icon;
    std::string requires_feature; // Vehicle feature gate (e.g. "sunroof"), empty when none

    uint32_t state_can_id = 0;
    uint32_t action_can_id = 0;
    uint32_t delay_ms = 20;
    uint8_t bus = 0;
    uint8_t action_bus = 0;
    int8_t state_byte = -1;        // 0..7 (from D1..D8), -1 if unset or invalid
    int8_t action_byte = -1;       // 0..7 (from D1..D8) for param_range TX, -1 if unset
    int16_t range_min = 0;         // Physical min for param_range TX (e.g. 62)
    int16_t range_max = 0;         // Physical max for param_range TX (e.g. 82)
    uint8_t range_raw_min = 0;     // Raw CAN byte at range_min (e.g. 0x06)
    uint8_t range_raw_max = 0;     // Raw CAN byte at range_max (e.g. 0x1A)
    uint8_t state_byte_length = 1; // 1 (default) or 2 (16-bit unsigned)
    bool state_big_endian = false; // false = "little" (default), true = "big"
    LogicalBus vehicle_bus = LogicalBus::M_CAN;
    LogicalBus rx_bus_primary = LogicalBus::NONE;
    uint8_t rx_bus_fallbacks = 0;
    LogicalBus tx_bus_primary = LogicalBus::NONE;
    uint8_t tx_bus_fallbacks = 0;
    uint8_t category_idx = 0; // 0 = uncategorized, 1..N = index into parser category table
    EntityMitmConfig mitm;

    PsramVector<EntityOption> options;
    std::string current_state = "";
};

struct LocationFenceState {
    std::mutex mtx;
    bool has_prev = false;
    bool last_inside = false;
};

struct AutomationTrigger {
    std::string id;
    std::string type = "can_rx"; // "can_rx", "byte_transition", "mqtt", or "time_schedule"
    std::string source;          // Optional source category ("can", "wifi", "ble", "device", etc.)
    uint32_t can_id = 0;
    uint8_t bus = 0;
    LogicalBus logical_bus = LogicalBus::NONE;
    uint8_t logical_bus_fallbacks = 0;
    int byte_index = -1;
    uint8_t byte_mask = 0xFF; // Bitmask for specific byte/nibble (e.g. 0xF0)
    bool has_from_value = false;
    uint8_t from_value = 0;
    uint8_t to_value = 0;
    ConditionOperator op = ConditionOperator::EQUAL;
    uint8_t match_payload[8] = {0};
    uint8_t match_mask = 0;
    uint8_t byte_masks[8] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };

    // For time_schedule
    uint16_t schedule_time_min = 0; // minutes from midnight (0..1439)
    uint8_t weekdays_mask = 0x7F;   // bitmask (bits 0..6: Sun..Sat)

    // For ESP32 Device / Wi-Fi events
    std::string wifi_event;         // "wifi_connected", "wifi_disconnected", "ap_client_connected", "ap_client_disconnected", "ap_client_rssi"
    std::string ssid;               // Optional SSID filter
    std::string client_mac;         // Optional client MAC filter
    int8_t target_rssi = 0;         // Optional RSSI threshold

    // For Bluetooth BLE events
    std::string ble_event;          // "button", "connected", "disconnected", "proximity", "enter", "exit"
    std::string ble_button;         // "volume_up", "mute+volume_down", etc.
    std::string ble_action = "press"; // "press", "tap", "release", "hold", "hold_1s".."hold_Ns", "any"
    std::string ble_device;         // Optional device address or name filter
    std::string beacon_uuid;        // Optional iBeacon UUID or beacon MAC filter
    uint16_t beacon_major = 0;
    uint16_t beacon_minor = 0;

    // For phone location geofence events
    std::string location_event = "enter"; // "enter" or "exit"
    double location_lat = 0.0;
    double location_lon = 0.0;
    float location_radius_m = 150.0f;
    std::shared_ptr<LocationFenceState> location_state;

    // Sustained state duration requirement (0 = immediate/edge)
    uint32_t for_ms = 0;
    std::shared_ptr<SustainedState> sustained;

    // Multi-press click count requirement (1 = single, 2 = double, 3 = triple)
    uint8_t click_count = 1;
    // Block matching vehicle->module CAN frame on the MITM bridge while this rule is enabled
    bool mitm_block = false;
    std::shared_ptr<struct MultiClickState> multi_click;
};

struct MultiClickState {
    std::mutex mtx;
    uint8_t count = 0;
    uint32_t last_press_ms = 0;
    bool pending = false;
};

struct TriggerCombineState {
    std::vector<uint32_t> last_hit_ms;
    size_t seq_step = 0;
    uint32_t seq_last_hit_ms = 0;
};

struct AutomationRule {
    std::string id;
    std::string name;
    bool enabled = true;
    bool ha_expose = true;
    bool hold_beep = false;
    std::string ha_icon = "mdi:car-cog";
    uint32_t cooldown_ms = 0;
    std::string exec_mode = "one_shot"; // Retained for schema compatibility
    std::string trigger_mode = "any";   // "any", "all", "sequence"
    uint32_t trigger_window_ms = 8000;  // Window for "all" and "sequence" trigger modes (ms)
    uint32_t last_exec_time_ms = 0;
    std::shared_ptr<std::atomic<bool>> is_running = std::make_shared<std::atomic<bool>>(false);
    std::shared_ptr<TriggerCombineState> trigger_state = std::make_shared<TriggerCombineState>();
    PsramVector<AutomationTrigger> triggers;
    PsramVector<AutomationCondition> conditions;
    PsramVector<ActionStep> actions;
};

struct TraceSession;

struct CanBurstCmd {
    uint32_t can_id = 0;
    uint32_t delay_ms = 20;
    std::string trigger_id;
    PsramVector<ActionStep> inline_steps;
    bool async = false;
    std::shared_ptr<std::atomic<bool>> rule_is_running = nullptr;
    std::shared_ptr<TraceSession> trace_session = nullptr;
};
