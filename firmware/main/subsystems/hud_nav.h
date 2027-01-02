#ifndef __HUD_NAV_H__
#define __HUD_NAV_H__

#include <stdbool.h>
#include <stdint.h>
#include "can.h"
#include "hsm.h"

#ifdef __cplusplus
extern "C" {
#endif

// OEM HKMC Navigation.DisplayType codes carried in 0x4CC Byte D0 (Catalog D1)
// Verified against EV6 Micom firmware (dec_micom_sw.bin), ClusterService.java,
// and live Kia EV6 M-CAN route-guidance captures.
typedef enum {
    HUD_MANEUVER_NONE               = 0x00, // NO_SYMBOL (Idle / Clear)
    HUD_MANEUVER_NO_INFO            = 0x01, // NO_INFO
    HUD_MANEUVER_DIRECT_TO_DEST     = 0x02, // DIRECT_TO_DEST
    HUD_MANEUVER_DESTINATION        = 0x03, // ARRIVED (Destination reached)
    HUD_MANEUVER_NEAR_DEST          = 0x04, // NEAR_DEST
    HUD_MANEUVER_NO_ROUTE_COMPASS   = 0x08, // NO_ROUTE_GUIDE (Compass / Idle)
    HUD_MANEUVER_CALC_ROUTE         = 0x09, // CALC_ROUTE
    HUD_MANEUVER_RECALC_ROUTE       = 0x0A, // RECALC_ROUTE
    HUD_MANEUVER_STRAIGHT           = 0x0B, // FOLLOW_STREET (Continue straight)
    HUD_MANEUVER_CHANGE_LANE        = 0x0C, // CHANGE_LANE
    HUD_MANEUVER_TURN               = 0x0D, // TURN (angle in D3 = direction_deg / 7.5)
    HUD_MANEUVER_TURN_RIGHT         = 0x0D, // Alias: TURN with direction_deg=90 (0x0C)
    HUD_MANEUVER_TURN_LEFT          = 0x0D, // Alias: TURN with direction_deg=270 (0x24)
    HUD_MANEUVER_TURN_ON_MAINROAD   = 0x0E, // TURN_ON_MAINROAD
    HUD_MANEUVER_EXIT_RIGHT         = 0x11, // EXIT_RIGHT (Offramp / Exit right)
    HUD_MANEUVER_OFFRAMP_RIGHT      = 0x11, // Alias for EXIT_RIGHT
    HUD_MANEUVER_EXIT_LEFT          = 0x12, // EXIT_LEFT (Offramp / Exit left)
    HUD_MANEUVER_OFFRAMP_LEFT       = 0x12, // Alias for EXIT_LEFT
    HUD_MANEUVER_FORK_2             = 0x19, // FORK_2 (2-way highway fork)
    HUD_MANEUVER_FORK_RIGHT         = 0x19, // Alias for FORK_2
    HUD_MANEUVER_FORK_3             = 0x1A, // FORK_3 (3-way highway fork)
    HUD_MANEUVER_FORK_LEFT          = 0x1A, // Alias for FORK_3
    HUD_MANEUVER_ROUNDABOUT_RIGHT   = 0x1B, // ROUNDABOUT_TRS_RIGHT (RHT roundabout)
    HUD_MANEUVER_ROUNDABOUT_LEFT    = 0x1C, // ROUNDABOUT_TRS_LEFT (LHT roundabout)
    HUD_MANEUVER_UTURN              = 0x1F, // U_TURN
    HUD_MANEUVER_UTURN_LEFT         = 0x1F, // Alias for U_TURN
    HUD_MANEUVER_UTURN_RIGHT        = 0x1F, // Alias for U_TURN
    HUD_MANEUVER_EXT_GUIDANCE_43    = 0x43, // Extended E-GMP guidance (observed live)
    HUD_MANEUVER_EXT_GUIDANCE_46    = 0x46, // Extended E-GMP guidance (observed live)
    HUD_MANEUVER_EXT_GUIDANCE_70    = 0x70, // Extended E-GMP guidance (observed live)
} hud_maneuver_icon_t;

typedef enum {
    HUD_PLATFORM_GEN2_CCAN  = 0, // Legacy Gen 2 C-CAN (0x562 / 0x542 / 0x6E2)
    HUD_PLATFORM_EGMP_CANFD = 1, // E-GMP M-CAN (0x4CC/0x4E8/0x63E/0x640/0x642 + 0x6E7/0x6DF + 0x680/0x681)
} hud_platform_type_t;

// Policy for handling factory ADASIS v2.3 Electronic Horizon frames (0x4B4-0x4C1, 0x4DC, 0x4DE)
// in MITM mode while third-party TBT guidance is active on AR-HUD equipped vehicles:
//   AUTO        — Pass ADASIS v2.3 through normally (preserves HDA2/NSCC/ISLA/Smart Regen),
//                 and only suppress it when factory nav simultaneously has an active route
//                 so the AR-HUD does not draw conflicting 3D world-projected turn chevrons.
//   PASSTHROUGH — Never suppress factory ADASIS v2.3 frames.
//   BLOCK       — Always suppress factory ADASIS v2.3 frames while third-party TBT is active.
typedef enum {
    HUD_AR_HORIZON_AUTO        = 0,
    HUD_AR_HORIZON_PASSTHROUGH = 1,
    HUD_AR_HORIZON_BLOCK       = 2,
} hud_ar_horizon_mode_t;

typedef struct {
    bool active;
    bool mitm_active;
    hud_platform_type_t platform;
    hud_ar_horizon_mode_t ar_horizon_mode;
    bool hud_telemetry_seen;        // Observed fresh 0x660 or 0x661 on vehicle bus
    uint8_t hud_mode_status;        // 0x661 D0[2:0]: 0=unknown, 1=Disabled, 2=Standard, 3=AR
    uint8_t hud_enable_status;      // 0x660 D2[1:0]: 0=Off/unknown, 1/3=On (live EV6 0x2B -> 3)
    bool ar_hud_detected;           // Observed 0x661 D3..D4 (HUD_REQUIRED_ADASMAP_MSG) != 0
    uint16_t ar_hud_adasmap_mask;   // Latest 16-bit LE bitmask from 0x661 D3..D4
    bool factory_route_active;      // Observed active factory route on source-bus 0x4CC
    bool adasis_suppressed;         // True when ADASIS v2.3 is actively being suppressed in MITM
    uint8_t clu_isotp_result;       // Latest isotp_tx_result_t for Cluster (0x6E7 / 0x680)
    uint8_t hud_isotp_result;       // Latest isotp_tx_result_t for HUD (0x6DF / 0x681)
    uint16_t clu_isotp_ok_count;
    uint16_t clu_isotp_err_count;
    uint16_t hud_isotp_ok_count;
    uint16_t hud_isotp_err_count;
    char active_street[64];
} hud_nav_status_t;

typedef struct {
    hud_maneuver_icon_t icon;
    uint16_t direction_deg;      // 0–359 degrees turn/heading angle (quantized in 7.5° steps)
    uint16_t distance_meters;    // 0–65534 meters (auto-scaled to km or mi/ft on E-GMP), 0xFFFF = invalid
    bool use_imperial_units;     // true -> scale E-GMP 0x4CC/0x4E8/0x63E/0x640 into feet (0x03) / miles (0x02)
    uint8_t bar_graph;           // Proximity bar: 0/0x0F=hidden, 1–8 blocks (or 10–100% on E-GMP 0x640 D7)
    uint8_t speed_limit_kph;     // 0x4A3 (SLIF_INFO) & 0x4E7 (TBT_TRAP_INFO) speed limit (0/0xFF = inactive)
    bool speed_camera_alert;     // 0x4E7 (TBT_TRAP_INFO) speed camera alert active
    uint8_t camera_alert_type;   // 0x4E7 B0:0xF0+B1:0x0F (0xFF = none; 0 with speed_camera_alert=true -> 1)
    uint8_t overspeed_alarm;     // 0x4E7 B1:0x30 (2b overspeed chime/alarm state)
    uint8_t warning_zone;        // 0x4E7 B3:0xF0 (4b primary hazard: 1=BlackSpot, 4=FallingRocks, 0/0x0F=none)
    uint8_t curve_warning;       // 0x4E7 B4:0x0F (0=None, 1=Right, 2=Left, 3=RightCont, 4=LeftCont, 15=Invalid)
    uint8_t isla_popup;          // 0x4E7 B0:0x07 (3b ISLA popup trigger)
    uint8_t isla_spd_wrn;        // 0x4E7 B5:0x18 (2b ISLA speed warning)
    uint8_t isla_flash_mode;     // 0x4E7 B5:0xE0 (3b ISLA speed-limit icon flashing mode)
    uint16_t warn_distance_meters;  // 0x641 B0..B2 countdown distance (0xFFFF = hidden / fallback to distance_meters)
    uint8_t popup_info;          // 0x641 B4:0xF0 secondary warning popup icon/type
    uint16_t popup_distance_meters; // 0x641 B5..B7 secondary popup countdown distance (0xFFFF = hidden)
    const char *street_name;     // UTF-8 road/crossroad name (sent via 0xF0 UTF-16LE on 0x6E7/0x6DF)
    bool has_lane_guidance;      // true if lane parameters are specified in this instruction
    uint8_t num_lanes;           // 0 to 8 lanes (0 = clear/disabled)
    uint8_t lane_directions[8];  // Lane arrow direction codes (0=none, 1=straight, 7=left, etc.)
    uint8_t lane_recommended[8]; // 1 = recommended/highlighted lane, 0 = normal
} hud_nav_instruction_t;

/**
 * Initialize the HUD navigation controller.
 * @param platform Target vehicle bus architecture (default: HUD_PLATFORM_EGMP_CANFD)
 */
void hud_nav_init(hud_platform_type_t platform);

/**
 * Switch vehicle bus architecture dynamically between E-GMP M-CAN and legacy Gen 2.
 */
void hud_nav_set_platform(hud_platform_type_t platform);

/**
 * Configure AR-HUD ADASIS v2.3 Electronic Horizon MITM suppression policy.
 */
void hud_nav_set_ar_horizon_mode(hud_ar_horizon_mode_t mode);

/**
 * Read current HUD navigation runtime state (including AR-HUD 0x661 and factory route conflict detection).
 */
void hud_nav_get_status(hud_nav_status_t *out_status);

/**
 * Periodic 100ms tick to transmit TBT CAN frames (0x4CC/0x4E8/0x63E/0x640/0x642 on E-GMP)
 * and service sequential mirrored ISO-TP street/lane transfers.
 */
void hud_nav_tick_100ms(void);

/**
 * CAN forward filter hook for dual-bus MITM bridge to suppress factory nav frames.
 */
fwd_result_t hud_nav_fwd(twai_message_t *msg, can_bus_t fwd_bus);

/**
 * Deliver received CAN frame for ISO-TP flow control handling.
 */
void hud_nav_rx(const twai_message_t *msg, can_bus_t rx_bus);

/**
 * Update the active turn-by-turn instruction projected on the HUD and cluster.
 */
bool hud_nav_update(const hud_nav_instruction_t *instr);

/**
 * Dispatch multi-lane guidance ISO-TP message (opcode 0xF1: 81-byte E-GMP payload on
 * 0x680/0x6D0 + 0x681/0x6AA, or 24-byte legacy Gen 2 payload on 0x6E2/0x6C0).
 * @param num_lanes Number of lanes (up to 8; 0 clears lane guidance)
 * @param lane_directions Array of up to 8 lane direction arrow codes
 * @param lane_recommended Array of up to 8 recommended highlight flags (1 = highlight, 0 = normal)
 * @return true if transmitted or queued, false on error
 */
bool hud_nav_send_lane_guidance(uint8_t num_lanes, const uint8_t *lane_directions, const uint8_t *lane_recommended);

/**
 * Clear the HUD navigation display and release the bus to factory head unit.
 */
void hud_nav_clear(void);

typedef struct {
    bool blue_light_override;    // True when patching 0x63F (HU_CLU_BlueLight)
    uint8_t blue_light_state;    // 0x63F B3:0x0C (0=Off, 1=On)
    uint8_t blue_light_level;    // 0x63F B1:0xF0 (0..15)
    bool weather_override;       // True when overriding 0x643 (HU_WeatherInfo)
    uint8_t weather_type;        // 0x643 B1:0x3C (4b primary weather enum)
    uint8_t weather_type_new;    // 0x643 B6:0xF0 (4b extended weather enum)
    uint16_t precipitation;      // 0x643 B0:0xFF+B1:0x03 (10b, 0..1023)
    int8_t hour_override;        // -1 = use SNTP local hour, 0..23 = explicit override
    int8_t minute_override;      // -1 = use SNTP local minute, 0..59 = explicit override
} hud_cluster_display_state_t;

/**
 * Configure 0x63F (HU_CLU_BlueLight) in-place MITM patch / override.
 * Pass enable_override=false to release back to factory Head Unit.
 * Pass state < 0 or level < 0 to preserve the current value for that field.
 * Always preserves sibling HD_SPS_ChannelNo and SXM_ChannelNo radio bits.
 */
void hud_nav_set_blue_light(bool enable_override, int8_t state, int8_t level);

/**
 * Configure 0x643 (HU_WeatherInfo) dynamic weather/time theme override.
 * Pass enable_override=false to release back to factory Head Unit.
 * Pass hour_override < 0 / minute_override < 0 to pack live SNTP local time.
 */
void hud_nav_set_weather_theme(bool enable_override, uint8_t weather_type, uint8_t weather_type_new,
                               uint16_t precipitation, int8_t hour_override, int8_t minute_override);

/**
 * Read current 0x63F / 0x643 cluster display override state.
 */
void hud_nav_get_cluster_display_state(hud_cluster_display_state_t *out_state);

#ifdef __cplusplus
}
#endif

#endif // __HUD_NAV_H__
