#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "isotp_tx.h"
#include "hud_nav.h"
#include "utf8_utf16_converter.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#define TAG "hud_nav"

#define HUD_NAV_TARGET_BUS      (can_get_mitm_vehicle_bus())
#define HUD_NAV_SOURCE_BUS      (can_get_mitm_module_bus())

// Verified E-GMP M-CAN TBT Arbitration IDs (EV6 Micom dec_micom_sw.bin + live EV6 logs)
// Note: Both Standard (0x02) and AR (0x03) HUD modes consume this identical 2D TBT set.
#define HUD_NAV_EGMP_TBT_ID             0x4CCU // TBT_INFO (primary maneuver, 8B classic CAN)
#define HUD_NAV_EGMP_SUB_INFO_ID        0x4E8U // TBT_SUB_INFO (remaining dist, ETA, compass, flag)
#define HUD_NAV_EGMP_SUB_INFO2_ID       0x63EU // TBT_SUB_INFO2_C (point 1 & point 2 distances)
#define HUD_NAV_EGMP_REMAINDIS_ID       0x640U // REMAINDIS / ROADEVENTINFO_C / TBT_TRAP_INFO (D7 = bar graph 0..100%)
#define HUD_NAV_EGMP_CLU_PE14_ID        0x642U // CLU_PE_E_14 (advanced junction/pattern guidance)
#define HUD_NAV_EGMP_THEME_ID           0x644U // THEME_E_01 (TBT color theme; passed through to preserve drive-mode theme)
#define HUD_NAV_EGMP_CLU_PE05_ID        0x4F2U // All_HU_CLU_PE_05 (1 Hz idle / 5 Hz nav; D2[5:4] / 1-based D3:0x30 = HU_NaviStatus)
#define HUD_NAV_EGMP_NAVI_STATUS_MASK   0x30U  // 0x4F2 D2[5:4] (HU_NaviStatus)
#define HUD_NAV_EGMP_NAVI_STATUS_ACTIVE 0x10U  // HU_NaviStatus = 1 (empirical EV6: D3=0xCD idle -> 0xDD active)
#define HUD_NAV_EGMP_HU_STAT_ID         0x4D8U // HU status (200ms); D0[7:6] & D0[1:0] (1-based D1:0xC3) = Navi state
#define HUD_NAV_EGMP_4D8_NAVI_MASK      0xC3U  // 0x4D8 D0[7:6] (0xC0) + D0[1:0] (0x03)
#define HUD_NAV_EGMP_4D8_NAVI_ACTIVE    0x41U  // 0x4D8 D0[7:6]=1, D0[1:0]=1 (empirical EV6: D1=0xC3 idle -> 0x41 active)

// Bit-for-bit decoded M-CAN Speed Limit, Hazard, Blue Light & Weather frames (dec_micom_sw.bin)
#define HUD_NAV_EGMP_SLIF_ID            0x4A3U // SLIF_INFO (h=127): speedLimit, spdUnit, road/weather/time limits
#define HUD_NAV_EGMP_ISLW_ID            0x4A4U // ISLW_INFO (h=126): borderMotor, borderCountry, borderTown
#define HUD_NAV_EGMP_TRAP_ID            0x4E7U // TBT_TRAP_INFO + ISLA_ADD_C (h=88): cameras, hazards, curves, ISLA
#define HUD_NAV_EGMP_BLUELIGHT_ID       0x63FU // HU_CLU_BlueLight (h=60): B1:0xF0 level, B3:0x0C state (preserve radio bits!)
#define HUD_NAV_EGMP_WARN_DIST_ID       0x641U // WARN_DIST (h=58): speed camera / hazard / popup countdown distances
#define HUD_NAV_EGMP_WEATHER_ID         0x643U // HU_WeatherInfo (h=56): precipitation, weatherType, GPS time, weatherTypeNew

// HUD status & AR-HUD ADASIS v2.3 Electronic Horizon handshake/stream IDs
#define HUD_NAV_EGMP_HUD_CFG_ID         0x660U // HUD status RX; D2[1:0] = Enable (0=Off, 1/3=On; live EV6 0x2B -> 3)
#define HUD_NAV_EGMP_HUD_STATUS_ID      0x661U // HUD mode/AR RX; D0[2:0] = Mode (1=Off,2=Std,3=AR), D3..D4 LE = ADASMAP
#define HUD_NAV_EGMP_V23_POS_ID         0x4B4U // V2_3_POS_PE (live position/offset along route)
#define HUD_NAV_EGMP_V23_PATH_ID        0x4B5U // V2_3_PATH_PE_00 (path geometry, turn angle, lanes, slope)
#define HUD_NAV_EGMP_V23_META_ID        0x4B8U // V2_3_META_E
#define HUD_NAV_EGMP_V23_SEG_ID         0x4B9U // V2_3_SEG_E
#define HUD_NAV_EGMP_V23_PROSHORT0_ID   0x4BAU // V2_3_PROSHORT_E_00
#define HUD_NAV_EGMP_V23_PROSHORT_RSVD  0x4BBU // Reserved ADASIS v2.3 range slot
#define HUD_NAV_EGMP_V23_PROSHORT1_ID   0x4BCU // V2_3_PROSHORT_E_01
#define HUD_NAV_EGMP_V23_PROSHORT2_ID   0x4BDU // V2_3_PROSHORT_E_02
#define HUD_NAV_EGMP_V23_PROLONG_ID     0x4BEU // V2_3_PROLONG_E
#define HUD_NAV_EGMP_V23_STUB_ID        0x4BFU // V2_3_STUB_E
#define HUD_NAV_EGMP_V23_SEG_SUB_ID     0x4C1U // V2_3_SEG_SUB_E
#define HUD_NAV_EGMP_V23_PROSH_SUB_ID   0x4DCU // V2_3_PROSHORT_SUB_E
#define HUD_NAV_EGMP_V23_PROLN_SUB_ID   0x4DEU // V2_3_PROLONG_SUB_E

#define HUD_FACTORY_ROUTE_STALE_US      3000000LL  // 3s without active factory 0x4CC -> assume idle
#define HUD_AR_HUD_STALE_US             5000000LL  // 5s without 0x661 -> stale
#define HUD_STATUS_STALE_US             10000000LL // 10s without 0x660/0x661 -> stale

// Mirrored E-GMP M-CAN ISO-TP channels (Cluster + HUD)
#define HUD_NAV_EGMP_TEXT_CLU_TX_ID     0x6E7U // Crossroad/Dest text -> Cluster (opcode 0xF0/0xF2/0xF4)
#define HUD_NAV_EGMP_TEXT_CLU_FC_ID     0x6C5U // Cluster flow control
#define HUD_NAV_EGMP_TEXT_HUD_TX_ID     0x6DFU // Crossroad/Dest text -> HUD (mirrored)
#define HUD_NAV_EGMP_TEXT_HUD_FC_ID     0x6F4U // HUD flow control
#define HUD_NAV_EGMP_LANE_CLU_TX_ID     0x680U // 81-byte 0xF1 lane guidance -> Cluster
#define HUD_NAV_EGMP_LANE_CLU_FC_ID     0x6D0U // Cluster lane flow control
#define HUD_NAV_EGMP_LANE_HUD_TX_ID     0x681U // 81-byte 0xF1 lane guidance -> HUD (mirrored)
#define HUD_NAV_EGMP_LANE_HUD_FC_ID     0x6AAU // HUD lane flow control
#define HUD_NAV_EGMP_ISOTP_PADDING      0xAAU

// ISO-TP settle & flow-control timeouts (matches track_popup's 3-frame trigger settle & 300ms HUD timeout)
#define HUD_NAV_ISOTP_SETTLE_TICKS      3U         // Wait 3x 100ms active 0x4CC ticks before sending 0x6E7/0x6DF
#define HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US 1000000U
#define HUD_NAV_ISOTP_HUD_FC_TIMEOUT_US 500000U    // Live EV6 HUD 0x6F4 FC latency observed at 99-125 ms
#define HUD_NAV_ISOTP_MAX_RETRIES       1U

// Legacy Gen 2 C-CAN IDs (only when explicitly overridden via platform="gen2")
#define HUD_NAV_GEN2_FRAME_ID           0x562U
#define HUD_NAV_GEN2_CFG_ID             0x542U
#define HUD_NAV_GEN2_ISOTP_TX_ID        0x6E2U
#define HUD_NAV_GEN2_ISOTP_FC_ID        0x6C0U

// E-GMP Distance Scale/Unit nibbles (Navigation.Scale / Distance_Unit)
#define HUD_UNIT_METERS                 0x00U
#define HUD_UNIT_KM                     0x01U
#define HUD_UNIT_MILES                  0x02U
#define HUD_UNIT_FEET                   0x03U
#define HUD_UNIT_INVALID                0x0FU

// ISO-TP opcodes & sizes
#define HUD_ISOTP_OPCODE_CROSSROAD      0xF0U
#define HUD_ISOTP_OPCODE_LANE           0xF1U
#define HUD_EGMP_LANE_PAYLOAD_LEN       81U
#define HUD_GEN2_LANE_PAYLOAD_LEN       24U

#define HUD_MAX_STREET_CHARS            32U
#define HUD_MAX_LANES                   8U
#define HUD_CLEAR_FRAME_COUNT           5U   // 5 x 100ms = 500ms clear settle frames

// Bitmasks for sequential single-worker ISO-TP dispatch (zero extra FreeRTOS tasks/DRAM)
#define PENDING_CH_CLU                  (1U << 0)
#define PENDING_CH_HUD                  (1U << 1)

typedef enum {
    HUD_ISOTP_OP_NONE = 0,
    HUD_ISOTP_OP_CLEAR_CLU,
    HUD_ISOTP_OP_CLEAR_HUD,
    HUD_ISOTP_OP_STREET_CLU,
    HUD_ISOTP_OP_STREET_HUD,
    HUD_ISOTP_OP_LANE_CLU,
    HUD_ISOTP_OP_LANE_HUD,
} hud_isotp_op_t;

static hud_platform_type_t s_platform = HUD_PLATFORM_EGMP_CANFD;
static volatile hud_ar_horizon_mode_t s_ar_horizon_mode = HUD_AR_HORIZON_AUTO;
static volatile bool s_nav_active = false;
static uint8_t s_clear_frames_remaining = 0U;
static uint8_t s_active_tbt_ticks = 0U;
static uint8_t s_alive_counter = 0U;

// Lock-free telemetry sniffed on can_rx_task for HUD status, AR-HUD & dual-route conflict detection
static volatile uint8_t s_hud_mode_status = 0U;     // 0x661 D0[2:0]: 1=Disabled, 2=Std, 3=AR
static volatile uint8_t s_hud_enable_status = 0U;   // 0x660 D2[1:0]: 0=Off, 1/3=On
static volatile int64_t s_hud_660_last_seen_us = 0;
static volatile int64_t s_hud_661_last_seen_us = 0;
static volatile uint16_t s_ar_hud_adasmap_mask = 0U;
static volatile int64_t s_ar_hud_last_seen_us = 0;
static volatile bool s_factory_route_active = false;
static volatile int64_t s_factory_route_last_us = 0;

// Cached Head Unit 0x4F2 (All_HU_CLU_PE_05) & 0x4D8 (200 ms HU status) baselines — owned by can_rx_task
// Empirical EV6 idle baselines:
//   0x4F2: FF FF CD FF FF 03 00 00 (D3=0xCD idle -> 0xDD active)
//   0x4D8: C3 3C F6 F0 C0 FF FE 3C (D1=0xC3 idle -> 0x41 active)
static uint8_t s_last_4f2_data[8] = { 0xFFU, 0xFFU, 0xCDU, 0xFFU, 0xFFU, 0x03U, 0x00U, 0x00U };
static int64_t s_last_4f2_bridged_us = 0;
static uint8_t s_4f2_keepalive_ticks = 0U;
static uint8_t s_last_4d8_data[8] = { 0xC3U, 0x3CU, 0xF6U, 0xF0U, 0xC0U, 0xFFU, 0xFEU, 0x3CU };
static int64_t s_last_4d8_bridged_us = 0;
static uint8_t s_4d8_keepalive_ticks = 0U;

// Cached Head Unit 0x63F (HU_CLU_BlueLight) & 0x643 (HU_WeatherInfo) baselines + override state
// ROM Init 0x63F: 00 FF 00 C0 FF 00 00 00 | ROM Init 0x643: 00 FC FF FF FF FF F3 00
static uint8_t s_last_63f_data[8] = { 0x00U, 0xFFU, 0x00U, 0xC0U, 0xFFU, 0x00U, 0x00U, 0x00U };
static int64_t s_last_63f_bridged_us = 0;
static uint8_t s_63f_keepalive_ticks = 0U;
static volatile bool s_bluelight_override = false;
static volatile uint8_t s_bluelight_state = 0U;
static volatile uint8_t s_bluelight_level = 0U;
static volatile bool s_bluelight_kick_pending = false;

static uint8_t s_last_643_data[8] = { 0x00U, 0xFCU, 0xFFU, 0xFFU, 0xFFU, 0xFFU, 0xF3U, 0x00U };
static int64_t s_last_643_bridged_us = 0;
static uint8_t s_643_keepalive_ticks = 0U;
static volatile bool s_weather_override = false;
static volatile uint8_t s_weather_type = 0U;
static volatile uint8_t s_weather_type_new = 0U;
static volatile uint16_t s_weather_precip = 0U;
static volatile int8_t s_weather_hour_override = -1;
static volatile int8_t s_weather_min_override = -1;
static volatile bool s_weather_kick_pending = false;

// Active 0x4E7 / 0x641 / 0x4A3 override flags (derived from s_current_instruction)
static volatile bool s_trap_override_active = false;
static volatile bool s_slif_override_active = false;
static bool s_trap_clear_pending = false;
static bool s_slif_clear_pending = false;

static hud_nav_instruction_t s_current_instruction = {0};
static char s_active_street_name[HUD_MAX_STREET_CHARS * 4] = {0};
static char s_pending_street_name[HUD_MAX_STREET_CHARS * 4] = {0};
static char s_inflight_street_name[HUD_MAX_STREET_CHARS * 4] = {0};
static uint8_t s_pending_street_mask = 0U;
static uint8_t s_pending_clear_street_mask = 0U;
static bool s_street_clu_acked = false;
static bool s_street_hud_acked = false;
static uint8_t s_street_clu_retries = 0U;
static uint8_t s_street_hud_retries = 0U;

// Multi-lane guidance state
static uint8_t s_active_num_lanes = 0U;
static uint8_t s_active_lane_directions[HUD_MAX_LANES] = {0};
static uint8_t s_active_lane_recommended[HUD_MAX_LANES] = {0};
static uint8_t s_pending_num_lanes = 0U;
static uint8_t s_pending_lane_directions[HUD_MAX_LANES] = {0};
static uint8_t s_pending_lane_recommended[HUD_MAX_LANES] = {0};
static uint8_t s_pending_lane_mask = 0U;
static uint8_t s_lane_clu_retries = 0U;
static uint8_t s_lane_hud_retries = 0U;

// In-flight ISO-TP tracking & diagnostics
static hud_isotp_op_t s_inflight_op = HUD_ISOTP_OP_NONE;
static uint8_t s_last_clu_isotp_result = (uint8_t)ISOTP_TX_RESULT_IDLE;
static uint8_t s_last_hud_isotp_result = (uint8_t)ISOTP_TX_RESULT_IDLE;
static uint16_t s_clu_isotp_ok_count = 0U;
static uint16_t s_clu_isotp_err_count = 0U;
static uint16_t s_hud_isotp_ok_count = 0U;
static uint16_t s_hud_isotp_err_count = 0U;

static SemaphoreHandle_t s_lock = NULL;
static isotp_tx_t s_nav_isotp;

static void scale_egmp_distance(uint16_t distance_meters, bool use_imperial,
                                uint16_t *out_int, uint8_t *out_tenths, uint8_t *out_unit) {
    if (distance_meters == 0xFFFFU) {
        *out_int = 0xFFFFU;
        *out_tenths = 0x0FU;
        *out_unit = HUD_UNIT_INVALID;
        return;
    }
    if (use_imperial) {
        // >= 0.1 mi (~161 m / 528 ft) -> miles with tenths (unit=0x02); below -> feet (unit=0x03)
        if (distance_meters >= 161U) {
            uint32_t miles_tenths = (uint32_t)(((double)distance_meters / 160.9344) + 0.5);
            *out_int = (uint16_t)(miles_tenths / 10U);
            *out_tenths = (uint8_t)(miles_tenths % 10U);
            *out_unit = HUD_UNIT_MILES;
        } else {
            uint32_t feet = (uint32_t)(((double)distance_meters * 3.280839895) + 0.5);
            *out_int = (uint16_t)(feet > 65534U ? 65534U : feet);
            *out_tenths = 0U;
            *out_unit = HUD_UNIT_FEET;
        }
        return;
    }
    if (distance_meters >= 1000U) {
        *out_int = (uint16_t)(distance_meters / 1000U);
        *out_tenths = (uint8_t)((distance_meters % 1000U) / 100U);
        *out_unit = HUD_UNIT_KM;
    } else {
        *out_int = distance_meters;
        *out_tenths = 0U;
        *out_unit = HUD_UNIT_METERS;
    }
}

static uint8_t scale_egmp_bar_graph_pct(uint8_t bar_graph) {
    // Verified EV6 0x640 D7 (TBT_TRAP_INFO barGraphLevel): 0..100 in 10% steps (0x00..0x64; 0x00 = hidden).
    // Accepts legacy 1..8 countdown blocks, 9..10 tenths, 10..100 percent, or 0/0x0F/0xFF inactive sentinels.
    if (bar_graph == 0U || bar_graph == 0x0FU || bar_graph == 0xFFU) {
        return 0x00U;
    }
    if (bar_graph <= 8U) {
        return (uint8_t)(((bar_graph * 10U + 4U) / 8U) * 10U);
    }
    if (bar_graph <= 10U) {
        return (uint8_t)(bar_graph * 10U);
    }
    if (bar_graph >= 100U) {
        return 100U;
    }
    return (uint8_t)(((bar_graph + 5U) / 10U) * 10U);
}

static bool instruction_has_trap_override(const hud_nav_instruction_t *instr) {
    if (!instr) return false;
    bool has_cam = instr->speed_camera_alert ||
                   (instr->camera_alert_type != 0U && instr->camera_alert_type != 0xFFU);
    bool has_wz = (instr->warning_zone != 0U && instr->warning_zone != 0x0FU);
    bool has_curve = (instr->curve_warning >= 1U && instr->curve_warning <= 4U);
    bool has_isla = (instr->isla_popup != 0U || instr->isla_spd_wrn != 0U || instr->isla_flash_mode != 0U);
    bool has_overspeed = (instr->overspeed_alarm != 0U);
    bool has_popup = (instr->popup_info != 0U && instr->popup_info != 0x0FU);
    bool has_warn_dist = (instr->warn_distance_meters != 0U && instr->warn_distance_meters != 0xFFFFU);
    return has_cam || has_wz || has_curve || has_isla || has_overspeed || has_popup || has_warn_dist;
}

static bool instruction_has_slif_override(const hud_nav_instruction_t *instr) {
    return (instr != NULL && instr->speed_limit_kph > 0U && instr->speed_limit_kph != 0xFFU);
}

static void encode_egmp_trap_0x4e7(const hud_nav_instruction_t *instr, bool active, uint8_t out[8]) {
    // ROM Init: 00 F0 FF FF FF 01 FF 00 | Valid Mask: F7 FF FF FF FF F9 FF FF
    static const uint8_t k_init_4e7[8] = { 0x00U, 0xF0U, 0xFFU, 0xFFU, 0xFFU, 0x01U, 0xFFU, 0x00U };
    memcpy(out, k_init_4e7, 8U);
    if (!active || !instr) {
        return;
    }
    uint8_t cam = 0xFFU;
    if (instr->camera_alert_type != 0U && instr->camera_alert_type != 0xFFU) {
        cam = instr->camera_alert_type;
    } else if (instr->speed_camera_alert) {
        cam = 0x01U;
    }
    out[0] = (uint8_t)((instr->isla_popup & 0x07U) | ((cam & 0x0FU) << 4U));
    out[1] = (uint8_t)(((cam >> 4U) & 0x0FU) | ((instr->overspeed_alarm & 0x03U) << 4U) | 0xC0U);
    out[2] = 0xFFU; // warningZone2=0x1F, nonSpeed=0x1F
    uint8_t wz = (instr->warning_zone != 0U && instr->warning_zone != 0x0FU) ? (instr->warning_zone & 0x0FU) : 0x0FU;
    out[3] = (uint8_t)(0x0FU | (wz << 4U)); // warningZone3=0xF, warningZone=wz
    uint8_t cw = (instr->curve_warning <= 4U) ? instr->curve_warning : 0x0FU;
    out[4] = (uint8_t)(0xF0U | (cw & 0x0FU)); // warningZone4=0x1F (low nibble), curveWarning=cw
    out[5] = (uint8_t)(0x01U | ((instr->isla_spd_wrn & 0x03U) << 3U) | ((instr->isla_flash_mode & 0x07U) << 5U));
    if (instr->speed_limit_kph > 0U && instr->speed_limit_kph != 0xFFU) {
        uint8_t unit_bits = instr->use_imperial_units ? 0x01U : 0x00U;
        out[6] = (uint8_t)(0x01U | ((unit_bits & 0x03U) << 4U) | (0x01U << 6U));
        out[7] = instr->speed_limit_kph;
    }
}

static void encode_egmp_warn_dist_0x641(const hud_nav_instruction_t *instr, bool active, uint8_t out[8]) {
    // ROM Init: FF FF FF 00 00 FF FF FF | Valid Mask: FF FF FF F8 F0 FF FF FF
    static const uint8_t k_init_641[8] = { 0xFFU, 0xFFU, 0xFFU, 0x00U, 0x00U, 0xFFU, 0xFFU, 0xFFU };
    memcpy(out, k_init_641, 8U);
    if (!active || !instr) {
        return;
    }
    uint16_t warn_m = instr->warn_distance_meters;
    if ((warn_m == 0U || warn_m == 0xFFFFU) &&
        (instr->speed_camera_alert || (instr->camera_alert_type != 0U && instr->camera_alert_type != 0xFFU) ||
         (instr->warning_zone != 0U && instr->warning_zone != 0x0FU) ||
         (instr->curve_warning >= 1U && instr->curve_warning <= 4U))) {
        warn_m = instr->distance_meters;
    }
    if (warn_m != 0xFFFFU) {
        uint16_t d_int = 0xFFFFU;
        uint8_t d_tenths = 0x0FU;
        uint8_t d_unit = HUD_UNIT_INVALID;
        scale_egmp_distance(warn_m, instr->use_imperial_units, &d_int, &d_tenths, &d_unit);
        out[0] = (uint8_t)(d_int & 0xFFU);
        out[1] = (uint8_t)((d_int >> 8U) & 0xFFU);
        out[2] = (d_int == 0xFFFFU) ? 0xFFU : (uint8_t)(((d_tenths & 0x0FU) << 4U) | (d_unit & 0x0FU));
    }
    out[4] = (uint8_t)((instr->popup_info & 0x0FU) << 4U);
    if (instr->popup_distance_meters != 0U && instr->popup_distance_meters != 0xFFFFU) {
        uint16_t p_int = 0xFFFFU;
        uint8_t p_tenths = 0x0FU;
        uint8_t p_unit = HUD_UNIT_INVALID;
        scale_egmp_distance(instr->popup_distance_meters, instr->use_imperial_units, &p_int, &p_tenths, &p_unit);
        out[5] = (uint8_t)(p_int & 0xFFU);
        out[6] = (uint8_t)((p_int >> 8U) & 0xFFU);
        out[7] = (p_int == 0xFFFFU) ? 0xFFU : (uint8_t)(((p_tenths & 0x0FU) << 4U) | (p_unit & 0x0FU));
    }
}

static void encode_egmp_slif_0x4a3(const hud_nav_instruction_t *instr, bool active, uint8_t out[8]) {
    // ROM Init: FF FF FF FB FE FF 00 00 | Valid Mask: FF FF FF FB FE FF 00 00
    static const uint8_t k_init_4a3[8] = { 0xFFU, 0xFFU, 0xFFU, 0xFBU, 0xFEU, 0xFFU, 0x00U, 0x00U };
    memcpy(out, k_init_4a3, 8U);
    if (!active || !instr || instr->speed_limit_kph == 0U || instr->speed_limit_kph == 0xFFU) {
        return;
    }
    uint8_t unit_bits = instr->use_imperial_units ? 0x01U : 0x00U;
    out[0] = (uint8_t)((out[0] & 0x3FU) | ((unit_bits & 0x03U) << 6U));
    out[1] = instr->speed_limit_kph;
}

static void patch_egmp_bluelight_0x63f(uint8_t data[8], uint8_t state, uint8_t level) {
    // Strictly preserve B1:0x0F (HD_SPS_ChannelNo), B2:0xFF+B3:0x03, and B3:0xC0+B4:0xFF (SXM_ChannelNo)
    data[1] = (uint8_t)((data[1] & 0x0FU) | ((level & 0x0FU) << 4U));
    data[3] = (uint8_t)((data[3] & (uint8_t)(~0x0CU)) | ((state & 0x03U) << 2U));
}

static void encode_egmp_weather_0x643(uint8_t weather_type, uint8_t weather_type_new, uint16_t precipitation,
                                      int8_t hour_override, int8_t minute_override, uint8_t out[8]) {
    // ROM Init: 00 FC FF FF FF FF F3 00 | Valid Mask: FF FF FF FF FF FF F3 00
    time_t now = time(NULL);
    struct tm tm_now;
    memset(&tm_now, 0, sizeof(tm_now));
    if (localtime_r(&now, &tm_now) == NULL || tm_now.tm_year < 100) {
        tm_now.tm_year = 126; // Fallback 2026
        tm_now.tm_mon = 0;
        tm_now.tm_mday = 1;
        tm_now.tm_hour = 12;
        tm_now.tm_min = 0;
        tm_now.tm_sec = 0;
    }
    int year = tm_now.tm_year + 1900;
    uint8_t month = (uint8_t)(tm_now.tm_mon + 1);
    uint8_t day = (uint8_t)tm_now.tm_mday;
    uint8_t hour = (hour_override >= 0 && hour_override <= 23) ? (uint8_t)hour_override : (uint8_t)tm_now.tm_hour;
    uint8_t minute = (minute_override >= 0 && minute_override <= 59) ? (uint8_t)minute_override : (uint8_t)tm_now.tm_min;
    uint8_t second = (uint8_t)(tm_now.tm_sec >= 0 && tm_now.tm_sec <= 59 ? tm_now.tm_sec : 0);

    uint8_t century = (year >= 2000 && year <= 2099) ? 0U
                    : (year >= 2100 && year <= 2199) ? 1U
                    : (year >= 2200 && year <= 2299) ? 2U : 3U;
    uint8_t yr7 = (year >= 2000) ? (uint8_t)((year - 2000) % 100) : 0x7FU;
    uint16_t precip = (uint16_t)(precipitation & 0x03FFU);

    out[0] = (uint8_t)(precip & 0xFFU);
    out[1] = (uint8_t)(((precip >> 8U) & 0x03U) | ((weather_type & 0x0FU) << 2U) | ((century & 0x03U) << 6U));
    out[2] = (uint8_t)((yr7 & 0x7FU) | ((month & 0x01U) << 7U));
    out[3] = (uint8_t)(((month >> 1U) & 0x07U) | ((day & 0x1FU) << 3U));
    out[4] = (uint8_t)(((day >> 5U) & 0x01U) | ((hour & 0x1FU) << 1U) | ((minute & 0x03U) << 6U));
    out[5] = (uint8_t)(((minute >> 2U) & 0x0FU) | ((second & 0x0FU) << 4U));
    out[6] = (uint8_t)(((second >> 4U) & 0x03U) | ((weather_type_new & 0x0FU) << 4U));
    out[7] = 0x00U;
}

static bool is_egmp_adasis_v23_id(uint32_t id) {
    switch (id) {
        case HUD_NAV_EGMP_V23_POS_ID:
        case HUD_NAV_EGMP_V23_PATH_ID:
        case HUD_NAV_EGMP_V23_META_ID:
        case HUD_NAV_EGMP_V23_SEG_ID:
        case HUD_NAV_EGMP_V23_PROSHORT0_ID:
        case HUD_NAV_EGMP_V23_PROSHORT_RSVD:
        case HUD_NAV_EGMP_V23_PROSHORT1_ID:
        case HUD_NAV_EGMP_V23_PROSHORT2_ID:
        case HUD_NAV_EGMP_V23_PROLONG_ID:
        case HUD_NAV_EGMP_V23_STUB_ID:
        case HUD_NAV_EGMP_V23_SEG_SUB_ID:
        case HUD_NAV_EGMP_V23_PROSH_SUB_ID:
        case HUD_NAV_EGMP_V23_PROLN_SUB_ID:
            return true;
        default:
            return false;
    }
}

static bool is_factory_tbt_icon_active(uint8_t icon) {
    return (icon != HUD_MANEUVER_NONE &&
            icon != HUD_MANEUVER_NO_INFO &&
            icon != HUD_MANEUVER_NO_ROUTE_COMPASS);
}

static bool is_factory_route_active_now(int64_t now_us) {
    if (!s_factory_route_active) {
        return false;
    }
    int64_t last_us = s_factory_route_last_us;
    if (last_us <= 0 || (now_us - last_us) > HUD_FACTORY_ROUTE_STALE_US) {
        return false;
    }
    return true;
}

static bool should_suppress_adasis_v23_now(int64_t now_us) {
    if (!s_nav_active || s_platform != HUD_PLATFORM_EGMP_CANFD) {
        return false;
    }
    hud_ar_horizon_mode_t mode = s_ar_horizon_mode;
    if (mode == HUD_AR_HORIZON_BLOCK) {
        return true;
    }
    if (mode == HUD_AR_HORIZON_PASSTHROUGH) {
        return false;
    }
    // HUD_AR_HORIZON_AUTO: only suppress when factory nav simultaneously has an active route
    return is_factory_route_active_now(now_us);
}

static const char *isotp_result_name(isotp_tx_result_t result) {
    switch (result) {
        case ISOTP_TX_RESULT_IDLE: return "idle";
        case ISOTP_TX_RESULT_IN_PROGRESS: return "in_progress";
        case ISOTP_TX_RESULT_SUCCESS: return "success";
        case ISOTP_TX_RESULT_TIMEOUT: return "timeout";
        case ISOTP_TX_RESULT_OVERFLOW: return "overflow";
        case ISOTP_TX_RESULT_PROTOCOL_ERROR: return "protocol_error";
        case ISOTP_TX_RESULT_SEND_ERROR: return "send_error";
        default: return "unknown";
    }
}

static bool start_isotp_on_channel_unlocked(uint32_t tx_id, uint32_t fc_id, uint8_t padding,
                                            uint32_t fc_timeout_us,
                                            const uint8_t *payload, size_t len) {
    if (isotp_tx_busy(&s_nav_isotp)) {
        return false;
    }
    s_nav_isotp.config.bus = HUD_NAV_TARGET_BUS;
    s_nav_isotp.config.tx_id = tx_id;
    s_nav_isotp.config.flow_control_id = fc_id;
    s_nav_isotp.config.flow_control_timeout_us = fc_timeout_us;
    s_nav_isotp.config.padding_byte = padding;
    return isotp_tx_start(&s_nav_isotp, payload, len);
}

static bool send_street_channel_unlocked(const char *name, uint32_t tx_id, uint32_t fc_id,
                                         uint32_t fc_timeout_us, bool egmp_framed) {
    if (!name || name[0] == '\0') {
        return false;
    }
    utf16_t utf16[HUD_MAX_STREET_CHARS];
    size_t utf16_size = utf8_to_utf16((const utf8_t *)name,
                                      strlen(name),
                                      utf16,
                                      HUD_MAX_STREET_CHARS);
    if (utf16_size == 0) {
        return false;
    }

    uint8_t payload[1 + HUD_MAX_STREET_CHARS * 2];
    size_t offset = 0U;
    if (egmp_framed) {
        // ClusterService.updateTPCrossroadName(): 0xF0 opcode + UTF-16LE road name
        payload[offset++] = HUD_ISOTP_OPCODE_CROSSROAD;
    }
    for (size_t i = 0; i < utf16_size; i++) {
        payload[offset++] = (uint8_t)(utf16[i] & 0xFFU);
        payload[offset++] = (uint8_t)(utf16[i] >> 8U);
    }

    uint8_t pad = egmp_framed ? HUD_NAV_EGMP_ISOTP_PADDING : 0x00U;
    return start_isotp_on_channel_unlocked(tx_id, fc_id, pad, fc_timeout_us, payload, offset);
}

static bool send_lane_channel_unlocked(uint8_t num_lanes, const uint8_t *directions, const uint8_t *recommended,
                                       uint32_t tx_id, uint32_t fc_id, uint32_t fc_timeout_us, bool egmp_format) {
    if (num_lanes > HUD_MAX_LANES) {
        num_lanes = HUD_MAX_LANES;
    }

    if (egmp_format) {
        // Verified 81-byte (0x51) E-GMP TP_TxHandleCon_H_UCLU_193 payload on 0x680 / 0x681:
        //   Byte 0:      0xF1 (Lane guidance opcode)
        //   Byte 1:      num_lanes (0 = clear)
        //   Byte 2:      0x00 (pocket lane / flags)
        //   Bytes 3..18: per-lane status/highlight (16 slots; 0x01=recommended, 0x03=normal)
        //   Bytes 19..66: per-lane arrow codes (16 slots x 3 bytes; slot[i*3] = primary arrow)
        //   Bytes 67..80: 0x00 reserved
        uint8_t payload[HUD_EGMP_LANE_PAYLOAD_LEN] = {0};
        payload[0] = HUD_ISOTP_OPCODE_LANE;
        payload[1] = num_lanes;
        payload[2] = 0x00U;
        for (uint8_t i = 0; i < num_lanes; i++) {
            uint8_t rec = (recommended && recommended[i]) ? 0x01U : 0x03U;
            uint8_t dir = (directions && directions[i] != 0U) ? directions[i] : 0x01U;
            payload[3U + i] = rec;
            payload[19U + (i * 3U)] = dir;
        }
        return start_isotp_on_channel_unlocked(tx_id, fc_id, HUD_NAV_EGMP_ISOTP_PADDING,
                                               fc_timeout_us, payload, sizeof(payload));
    }

    // Legacy Gen 2 24-byte 0xF1 payload on 0x6E2 / 0x6C0
    uint8_t payload[HUD_GEN2_LANE_PAYLOAD_LEN] = {0};
    payload[0] = 0x17U;
    payload[1] = HUD_ISOTP_OPCODE_LANE;
    payload[2] = (uint8_t)((num_lanes & 0x0FU) << 4U);
    payload[3] = 0x00U;
    for (uint8_t i = 0; i < HUD_MAX_LANES; i++) {
        payload[4U + i] = (directions && i < num_lanes) ? directions[i] : 0x00U;
        payload[12U + i] = (recommended && i < num_lanes) ? recommended[i] : 0x00U;
    }
    return start_isotp_on_channel_unlocked(tx_id, fc_id, 0x00U, fc_timeout_us, payload, sizeof(payload));
}

static void complete_inflight_isotp_unlocked(void) {
    if (s_inflight_op == HUD_ISOTP_OP_NONE || isotp_tx_busy(&s_nav_isotp)) {
        return;
    }

    hud_isotp_op_t op = s_inflight_op;
    s_inflight_op = HUD_ISOTP_OP_NONE;
    isotp_tx_result_t res = isotp_tx_result(&s_nav_isotp);
    bool ok = (res == ISOTP_TX_RESULT_SUCCESS);

    switch (op) {
        case HUD_ISOTP_OP_CLEAR_CLU:
            s_last_clu_isotp_result = (uint8_t)res;
            if (ok) {
                s_clu_isotp_ok_count++;
            } else {
                s_clu_isotp_err_count++;
                ESP_LOGW(TAG, "Cluster crossroad clear ISO-TP (0x6E7) failed: %s", isotp_result_name(res));
            }
            break;
        case HUD_ISOTP_OP_CLEAR_HUD:
            s_last_hud_isotp_result = (uint8_t)res;
            if (ok) {
                s_hud_isotp_ok_count++;
            } else {
                s_hud_isotp_err_count++;
                ESP_LOGW(TAG, "HUD crossroad clear ISO-TP (0x6DF) failed: %s", isotp_result_name(res));
            }
            break;
        case HUD_ISOTP_OP_STREET_CLU:
            s_last_clu_isotp_result = (uint8_t)res;
            if (ok) {
                s_clu_isotp_ok_count++;
                s_street_clu_acked = true;
                strncpy(s_active_street_name, s_inflight_street_name, sizeof(s_active_street_name) - 1);
                s_active_street_name[sizeof(s_active_street_name) - 1] = '\0';
                ESP_LOGI(TAG, "Cluster street ISO-TP (0x6E7) complete: %s", s_inflight_street_name);
            } else {
                s_clu_isotp_err_count++;
                if (s_nav_active && s_street_clu_retries < HUD_NAV_ISOTP_MAX_RETRIES &&
                    strcmp(s_pending_street_name, s_inflight_street_name) == 0) {
                    s_street_clu_retries++;
                    s_pending_street_mask |= PENDING_CH_CLU;
                    ESP_LOGW(TAG, "Cluster street ISO-TP (0x6E7) failed (%s), retrying (%u/%u): %s",
                             isotp_result_name(res), (unsigned)s_street_clu_retries,
                             (unsigned)HUD_NAV_ISOTP_MAX_RETRIES, s_inflight_street_name);
                } else {
                    ESP_LOGW(TAG, "Cluster street ISO-TP (0x6E7) failed (%s): %s",
                             isotp_result_name(res), s_inflight_street_name);
                }
            }
            break;
        case HUD_ISOTP_OP_STREET_HUD:
            s_last_hud_isotp_result = (uint8_t)res;
            if (ok) {
                s_hud_isotp_ok_count++;
                s_street_hud_acked = true;
                if (!s_street_clu_acked && s_active_street_name[0] == '\0') {
                    strncpy(s_active_street_name, s_inflight_street_name, sizeof(s_active_street_name) - 1);
                    s_active_street_name[sizeof(s_active_street_name) - 1] = '\0';
                }
                ESP_LOGI(TAG, "HUD street ISO-TP (0x6DF) complete: %s", s_inflight_street_name);
            } else {
                s_hud_isotp_err_count++;
                if (s_nav_active && s_street_hud_retries < HUD_NAV_ISOTP_MAX_RETRIES &&
                    strcmp(s_pending_street_name, s_inflight_street_name) == 0) {
                    s_street_hud_retries++;
                    s_pending_street_mask |= PENDING_CH_HUD;
                    ESP_LOGW(TAG, "HUD street ISO-TP (0x6DF) failed (%s), retrying (%u/%u): %s",
                             isotp_result_name(res), (unsigned)s_street_hud_retries,
                             (unsigned)HUD_NAV_ISOTP_MAX_RETRIES, s_inflight_street_name);
                } else {
                    ESP_LOGW(TAG, "HUD street ISO-TP (0x6DF) failed (%s): %s",
                             isotp_result_name(res), s_inflight_street_name);
                }
            }
            break;
        case HUD_ISOTP_OP_LANE_CLU:
            s_last_clu_isotp_result = (uint8_t)res;
            if (ok) {
                s_clu_isotp_ok_count++;
                s_active_num_lanes = s_pending_num_lanes;
                memcpy(s_active_lane_directions, s_pending_lane_directions, sizeof(s_active_lane_directions));
                memcpy(s_active_lane_recommended, s_pending_lane_recommended, sizeof(s_active_lane_recommended));
                ESP_LOGI(TAG, "Cluster lane ISO-TP (0x680) complete: %u lanes", (unsigned)s_active_num_lanes);
            } else {
                s_clu_isotp_err_count++;
                if (s_nav_active && s_lane_clu_retries < HUD_NAV_ISOTP_MAX_RETRIES) {
                    s_lane_clu_retries++;
                    s_pending_lane_mask |= PENDING_CH_CLU;
                    ESP_LOGW(TAG, "Cluster lane ISO-TP (0x680) failed (%s), retrying (%u/%u)",
                             isotp_result_name(res), (unsigned)s_lane_clu_retries,
                             (unsigned)HUD_NAV_ISOTP_MAX_RETRIES);
                } else {
                    ESP_LOGW(TAG, "Cluster lane ISO-TP (0x680) failed (%s)", isotp_result_name(res));
                }
            }
            break;
        case HUD_ISOTP_OP_LANE_HUD:
            s_last_hud_isotp_result = (uint8_t)res;
            if (ok) {
                s_hud_isotp_ok_count++;
                ESP_LOGI(TAG, "HUD lane ISO-TP (0x681) complete: %u lanes", (unsigned)s_pending_num_lanes);
            } else {
                s_hud_isotp_err_count++;
                if (s_nav_active && s_lane_hud_retries < HUD_NAV_ISOTP_MAX_RETRIES) {
                    s_lane_hud_retries++;
                    s_pending_lane_mask |= PENDING_CH_HUD;
                    ESP_LOGW(TAG, "HUD lane ISO-TP (0x681) failed (%s), retrying (%u/%u)",
                             isotp_result_name(res), (unsigned)s_lane_hud_retries,
                             (unsigned)HUD_NAV_ISOTP_MAX_RETRIES);
                } else {
                    ESP_LOGW(TAG, "HUD lane ISO-TP (0x681) failed (%s)", isotp_result_name(res));
                }
            }
            break;
        default:
            break;
    }
}

static void service_pending_isotp_unlocked(void) {
    complete_inflight_isotp_unlocked();
    if (isotp_tx_busy(&s_nav_isotp)) {
        return;
    }

    if (s_platform == HUD_PLATFORM_EGMP_CANFD) {
        // 1. Crossroad clear frames (3-byte single frame: F0 00 00) — no settle delay needed
        if (s_pending_clear_street_mask != 0U) {
            static const uint8_t clear_crossroad[3] = { HUD_ISOTP_OPCODE_CROSSROAD, 0x00U, 0x00U };
            if (s_pending_clear_street_mask & PENDING_CH_CLU) {
                if (start_isotp_on_channel_unlocked(HUD_NAV_EGMP_TEXT_CLU_TX_ID, HUD_NAV_EGMP_TEXT_CLU_FC_ID,
                                                    HUD_NAV_EGMP_ISOTP_PADDING, HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US,
                                                    clear_crossroad, sizeof(clear_crossroad))) {
                    s_pending_clear_street_mask &= (uint8_t)(~PENDING_CH_CLU);
                    s_inflight_op = HUD_ISOTP_OP_CLEAR_CLU;
                }
                return;
            }
            if (s_pending_clear_street_mask & PENDING_CH_HUD) {
                if (start_isotp_on_channel_unlocked(HUD_NAV_EGMP_TEXT_HUD_TX_ID, HUD_NAV_EGMP_TEXT_HUD_FC_ID,
                                                    HUD_NAV_EGMP_ISOTP_PADDING, HUD_NAV_ISOTP_HUD_FC_TIMEOUT_US,
                                                    clear_crossroad, sizeof(clear_crossroad))) {
                    s_pending_clear_street_mask &= (uint8_t)(~PENDING_CH_HUD);
                    s_inflight_op = HUD_ISOTP_OP_CLEAR_HUD;
                }
                return;
            }
        }

        // Wait until active 0x4CC + companion TBT frames have settled on the bus before sending
        // street name (0x6E7/0x6DF) or lane guidance (0x680/0x681), so Cluster and HUD ECUs are
        // already in active TBT mode and do not discard/wipe ISO-TP text arriving during idle.
        if (s_nav_active && s_active_tbt_ticks < HUD_NAV_ISOTP_SETTLE_TICKS) {
            return;
        }

        // 2. Street / crossroad name (mirrored to Cluster 0x6E7 and HUD 0x6DF)
        if (s_pending_street_mask != 0U) {
            if (s_pending_street_mask & PENDING_CH_CLU) {
                if (send_street_channel_unlocked(s_pending_street_name, HUD_NAV_EGMP_TEXT_CLU_TX_ID,
                                                 HUD_NAV_EGMP_TEXT_CLU_FC_ID, HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US, true)) {
                    s_pending_street_mask &= (uint8_t)(~PENDING_CH_CLU);
                    strncpy(s_inflight_street_name, s_pending_street_name, sizeof(s_inflight_street_name) - 1);
                    s_inflight_street_name[sizeof(s_inflight_street_name) - 1] = '\0';
                    s_inflight_op = HUD_ISOTP_OP_STREET_CLU;
                }
                return;
            }
            if (s_pending_street_mask & PENDING_CH_HUD) {
                if (send_street_channel_unlocked(s_pending_street_name, HUD_NAV_EGMP_TEXT_HUD_TX_ID,
                                                 HUD_NAV_EGMP_TEXT_HUD_FC_ID, HUD_NAV_ISOTP_HUD_FC_TIMEOUT_US, true)) {
                    s_pending_street_mask &= (uint8_t)(~PENDING_CH_HUD);
                    strncpy(s_inflight_street_name, s_pending_street_name, sizeof(s_inflight_street_name) - 1);
                    s_inflight_street_name[sizeof(s_inflight_street_name) - 1] = '\0';
                    s_inflight_op = HUD_ISOTP_OP_STREET_HUD;
                }
                return;
            }
        }

        // 3. Multi-lane guidance (mirrored to Cluster 0x680 and HUD 0x681)
        if (s_pending_lane_mask != 0U) {
            if (s_pending_lane_mask & PENDING_CH_CLU) {
                if (send_lane_channel_unlocked(s_pending_num_lanes, s_pending_lane_directions,
                                               s_pending_lane_recommended,
                                               HUD_NAV_EGMP_LANE_CLU_TX_ID, HUD_NAV_EGMP_LANE_CLU_FC_ID,
                                               HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US, true)) {
                    s_pending_lane_mask &= (uint8_t)(~PENDING_CH_CLU);
                    s_inflight_op = HUD_ISOTP_OP_LANE_CLU;
                }
                return;
            }
            if (s_pending_lane_mask & PENDING_CH_HUD) {
                if (send_lane_channel_unlocked(s_pending_num_lanes, s_pending_lane_directions,
                                               s_pending_lane_recommended,
                                               HUD_NAV_EGMP_LANE_HUD_TX_ID, HUD_NAV_EGMP_LANE_HUD_FC_ID,
                                               HUD_NAV_ISOTP_HUD_FC_TIMEOUT_US, true)) {
                    s_pending_lane_mask &= (uint8_t)(~PENDING_CH_HUD);
                    s_inflight_op = HUD_ISOTP_OP_LANE_HUD;
                }
                return;
            }
        }
    } else {
        if (s_nav_active && s_active_tbt_ticks < HUD_NAV_ISOTP_SETTLE_TICKS) {
            return;
        }
        // Legacy Gen 2 single ISO-TP channel (0x6E2 / 0x6C0)
        if (s_pending_street_mask != 0U) {
            if (send_street_channel_unlocked(s_pending_street_name, HUD_NAV_GEN2_ISOTP_TX_ID,
                                             HUD_NAV_GEN2_ISOTP_FC_ID, HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US, false)) {
                s_pending_street_mask = 0U;
                strncpy(s_inflight_street_name, s_pending_street_name, sizeof(s_inflight_street_name) - 1);
                s_inflight_street_name[sizeof(s_inflight_street_name) - 1] = '\0';
                s_inflight_op = HUD_ISOTP_OP_STREET_CLU;
            }
            return;
        }
        if (s_pending_lane_mask != 0U) {
            if (send_lane_channel_unlocked(s_pending_num_lanes, s_pending_lane_directions,
                                           s_pending_lane_recommended,
                                           HUD_NAV_GEN2_ISOTP_TX_ID, HUD_NAV_GEN2_ISOTP_FC_ID,
                                           HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US, false)) {
                s_pending_lane_mask = 0U;
                s_inflight_op = HUD_ISOTP_OP_LANE_CLU;
            }
            return;
        }
    }
}

static void queue_street_name_unlocked(const char *name) {
    if (!name || name[0] == '\0') {
        return;
    }
    if (utf8_to_utf16((const utf8_t *)name, strlen(name), NULL, 0U) == 0U) {
        return;
    }
    strncpy(s_pending_street_name, name, sizeof(s_pending_street_name) - 1);
    s_pending_street_name[sizeof(s_pending_street_name) - 1] = '\0';
    s_pending_clear_street_mask = 0U;
    s_street_clu_acked = false;
    s_street_hud_acked = false;
    s_street_clu_retries = 0U;
    s_street_hud_retries = 0U;
    s_pending_street_mask = (s_platform == HUD_PLATFORM_EGMP_CANFD)
        ? (uint8_t)(PENDING_CH_CLU | PENDING_CH_HUD)
        : PENDING_CH_CLU;
    if (s_active_tbt_ticks >= HUD_NAV_ISOTP_SETTLE_TICKS) {
        service_pending_isotp_unlocked();
    }
}

static bool queue_lane_guidance_unlocked(uint8_t num_lanes, const uint8_t *directions, const uint8_t *recommended) {
    if (num_lanes > HUD_MAX_LANES) {
        num_lanes = HUD_MAX_LANES;
    }
    s_pending_num_lanes = num_lanes;
    memset(s_pending_lane_directions, 0, sizeof(s_pending_lane_directions));
    memset(s_pending_lane_recommended, 0, sizeof(s_pending_lane_recommended));
    if (directions && num_lanes > 0) {
        memcpy(s_pending_lane_directions, directions, num_lanes);
    }
    if (recommended && num_lanes > 0) {
        memcpy(s_pending_lane_recommended, recommended, num_lanes);
    }
    s_lane_clu_retries = 0U;
    s_lane_hud_retries = 0U;
    s_pending_lane_mask = (s_platform == HUD_PLATFORM_EGMP_CANFD)
        ? (uint8_t)(PENDING_CH_CLU | PENDING_CH_HUD)
        : PENDING_CH_CLU;
    if (!s_nav_active || s_active_tbt_ticks >= HUD_NAV_ISOTP_SETTLE_TICKS) {
        service_pending_isotp_unlocked();
    }
    return true;
}

bool hud_nav_send_lane_guidance(uint8_t num_lanes, const uint8_t *lane_directions, const uint8_t *lane_recommended) {
    if (s_lock == NULL) return false;
    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) != pdTRUE) {
        return false;
    }
    bool ok = queue_lane_guidance_unlocked(num_lanes, lane_directions, lane_recommended);
    xSemaphoreGive(s_lock);
    return ok;
}

extern bool can_engine_is_bus_awake(uint32_t max_silence_ms);

void hud_nav_init(hud_platform_type_t platform) {
    s_platform = platform;
    s_ar_horizon_mode = HUD_AR_HORIZON_AUTO;
    s_nav_active = false;
    s_clear_frames_remaining = 0U;
    s_active_tbt_ticks = 0U;
    s_alive_counter = 0U;
    s_hud_mode_status = 0U;
    s_hud_enable_status = 0U;
    s_hud_660_last_seen_us = 0;
    s_hud_661_last_seen_us = 0;
    s_ar_hud_adasmap_mask = 0U;
    s_ar_hud_last_seen_us = 0;
    s_factory_route_active = false;
    s_factory_route_last_us = 0;
    static const uint8_t k_default_4f2[8] = { 0xFFU, 0xFFU, 0xCDU, 0xFFU, 0xFFU, 0x03U, 0x00U, 0x00U };
    memcpy(s_last_4f2_data, k_default_4f2, sizeof(s_last_4f2_data));
    s_last_4f2_bridged_us = 0;
    s_4f2_keepalive_ticks = 0U;
    static const uint8_t k_default_4d8[8] = { 0xC3U, 0x3CU, 0xF6U, 0xF0U, 0xC0U, 0xFFU, 0xFEU, 0x3CU };
    memcpy(s_last_4d8_data, k_default_4d8, sizeof(s_last_4d8_data));
    s_last_4d8_bridged_us = 0;
    s_4d8_keepalive_ticks = 0U;
    static const uint8_t k_default_63f[8] = { 0x00U, 0xFFU, 0x00U, 0xC0U, 0xFFU, 0x00U, 0x00U, 0x00U };
    memcpy(s_last_63f_data, k_default_63f, sizeof(s_last_63f_data));
    s_last_63f_bridged_us = 0;
    s_63f_keepalive_ticks = 0U;
    s_bluelight_override = false;
    s_bluelight_state = 0U;
    s_bluelight_level = 0U;
    s_bluelight_kick_pending = false;
    static const uint8_t k_default_643[8] = { 0x00U, 0xFCU, 0xFFU, 0xFFU, 0xFFU, 0xFFU, 0xF3U, 0x00U };
    memcpy(s_last_643_data, k_default_643, sizeof(s_last_643_data));
    s_last_643_bridged_us = 0;
    s_643_keepalive_ticks = 0U;
    s_weather_override = false;
    s_weather_type = 0U;
    s_weather_type_new = 0U;
    s_weather_precip = 0U;
    s_weather_hour_override = -1;
    s_weather_min_override = -1;
    s_weather_kick_pending = false;
    s_trap_override_active = false;
    s_slif_override_active = false;
    s_trap_clear_pending = false;
    s_slif_clear_pending = false;
    s_pending_street_mask = 0U;
    s_pending_clear_street_mask = 0U;
    s_street_clu_acked = false;
    s_street_hud_acked = false;
    s_street_clu_retries = 0U;
    s_street_hud_retries = 0U;
    s_pending_lane_mask = 0U;
    s_lane_clu_retries = 0U;
    s_lane_hud_retries = 0U;
    s_active_num_lanes = 0U;
    s_inflight_op = HUD_ISOTP_OP_NONE;
    s_last_clu_isotp_result = (uint8_t)ISOTP_TX_RESULT_IDLE;
    s_last_hud_isotp_result = (uint8_t)ISOTP_TX_RESULT_IDLE;
    s_clu_isotp_ok_count = 0U;
    s_clu_isotp_err_count = 0U;
    s_hud_isotp_ok_count = 0U;
    s_hud_isotp_err_count = 0U;
    s_active_street_name[0] = '\0';
    s_pending_street_name[0] = '\0';
    s_inflight_street_name[0] = '\0';
    memset(&s_current_instruction, 0, sizeof(s_current_instruction));

    if (s_lock == NULL) {
        s_lock = xSemaphoreCreateMutex();
    }

    const isotp_tx_config_t cfg = {
        .bus = HUD_NAV_TARGET_BUS,
        .tx_id = (platform == HUD_PLATFORM_GEN2_CCAN) ? HUD_NAV_GEN2_ISOTP_TX_ID : HUD_NAV_EGMP_TEXT_CLU_TX_ID,
        .flow_control_id = (platform == HUD_PLATFORM_GEN2_CCAN) ? HUD_NAV_GEN2_ISOTP_FC_ID : HUD_NAV_EGMP_TEXT_CLU_FC_ID,
        .flow_control_timeout_us = HUD_NAV_ISOTP_CLU_FC_TIMEOUT_US,
        .can_send_wait_ticks = 1,
        .max_wait_frames = 3,
        .padding_byte = (platform == HUD_PLATFORM_GEN2_CCAN) ? 0x00U : HUD_NAV_EGMP_ISOTP_PADDING,
    };
    isotp_tx_init(&s_nav_isotp, "hud-nav-isotp", &cfg);
    isotp_tx_start_worker(&s_nav_isotp, "hud_nav_isotp", 3072, 5);

    ESP_LOGI(TAG, "HUD Navigation initialized (platform=%s, tbt_id=0x%03X)",
             (s_platform == HUD_PLATFORM_GEN2_CCAN) ? "gen2" : "egmp",
             (unsigned int)((s_platform == HUD_PLATFORM_GEN2_CCAN) ? HUD_NAV_GEN2_FRAME_ID : HUD_NAV_EGMP_TBT_ID));
}

void hud_nav_set_platform(hud_platform_type_t platform) {
    if (s_lock && xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) == pdTRUE) {
        s_platform = platform;
        xSemaphoreGive(s_lock);
    } else {
        s_platform = platform;
    }
    ESP_LOGI(TAG, "Switched HUD platform to %s",
             (s_platform == HUD_PLATFORM_GEN2_CCAN) ? "gen2 (0x562)" : "egmp (0x4CC/0x4E8/0x63E/0x640/0x642)");
}

void hud_nav_set_ar_horizon_mode(hud_ar_horizon_mode_t mode) {
    s_ar_horizon_mode = mode;
    const char *mode_str = (mode == HUD_AR_HORIZON_BLOCK) ? "block"
                         : (mode == HUD_AR_HORIZON_PASSTHROUGH) ? "passthrough"
                         : "auto";
    ESP_LOGI(TAG, "Set AR-HUD ADASIS v2.3 horizon MITM mode to %s", mode_str);
}

void hud_nav_get_status(hud_nav_status_t *out_status) {
    if (!out_status) {
        return;
    }
    memset(out_status, 0, sizeof(*out_status));
    int64_t now_us = esp_timer_get_time();
    int64_t ar_last = s_ar_hud_last_seen_us;
    bool ar_fresh = (ar_last > 0 && (now_us - ar_last) <= HUD_AR_HUD_STALE_US);
    uint16_t ar_mask = ar_fresh ? s_ar_hud_adasmap_mask : 0U;

    int64_t hud660_last = s_hud_660_last_seen_us;
    int64_t hud661_last = s_hud_661_last_seen_us;
    bool has_660 = (hud660_last > 0 && (now_us - hud660_last) <= HUD_STATUS_STALE_US);
    bool has_661 = (hud661_last > 0 && (now_us - hud661_last) <= HUD_STATUS_STALE_US);

    out_status->active = s_nav_active;
    out_status->mitm_active = can_is_mitm_bridge_active();
    out_status->platform = s_platform;
    out_status->ar_horizon_mode = s_ar_horizon_mode;
    out_status->hud_telemetry_seen = (has_660 || has_661);
    out_status->hud_mode_status = has_661 ? s_hud_mode_status : 0U;
    out_status->hud_enable_status = has_660 ? s_hud_enable_status : 0U;
    out_status->ar_hud_detected = (ar_mask != 0U);
    out_status->ar_hud_adasmap_mask = ar_mask;
    out_status->factory_route_active = is_factory_route_active_now(now_us);
    out_status->adasis_suppressed = should_suppress_adasis_v23_now(now_us);

    if (s_lock && xSemaphoreTake(s_lock, pdMS_TO_TICKS(10)) == pdTRUE) {
        out_status->clu_isotp_result = s_last_clu_isotp_result;
        out_status->hud_isotp_result = s_last_hud_isotp_result;
        out_status->clu_isotp_ok_count = s_clu_isotp_ok_count;
        out_status->clu_isotp_err_count = s_clu_isotp_err_count;
        out_status->hud_isotp_ok_count = s_hud_isotp_ok_count;
        out_status->hud_isotp_err_count = s_hud_isotp_err_count;
        strncpy(out_status->active_street, s_active_street_name, sizeof(out_status->active_street) - 1);
        out_status->active_street[sizeof(out_status->active_street) - 1] = '\0';
        xSemaphoreGive(s_lock);
    }
}

void hud_nav_tick_100ms(void) {
    if (s_lock == NULL) {
        return;
    }

    if ((!s_nav_active && s_clear_frames_remaining == 0U &&
         !s_bluelight_override && !s_bluelight_kick_pending &&
         !s_weather_override && !s_weather_kick_pending &&
         s_pending_street_mask == 0U && s_pending_clear_street_mask == 0U &&
         s_pending_lane_mask == 0U && s_inflight_op == HUD_ISOTP_OP_NONE) ||
        (!can_engine_is_bus_awake(1500) && (s_nav_active = false, s_clear_frames_remaining = 0U,
                                            s_active_tbt_ticks = 0U,
                                            s_trap_override_active = false, s_slif_override_active = false,
                                            s_trap_clear_pending = false, s_slif_clear_pending = false,
                                            s_bluelight_kick_pending = false, s_weather_kick_pending = false,
                                            s_pending_street_mask = 0U, s_pending_clear_street_mask = 0U,
                                            s_pending_lane_mask = 0U, true))) {
        return;
    }

    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(5)) != pdTRUE) {
        return;
    }

    // Service standalone 0x63F (HU_CLU_BlueLight) & 0x643 (HU_WeatherInfo) overrides on E-GMP
    twai_message_t bluelight_frame = { .identifier = HUD_NAV_EGMP_BLUELIGHT_ID, .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t weather_frame = { .identifier = HUD_NAV_EGMP_WEATHER_ID, .data_length_code = 8, .extd = 0, .rtr = 0 };
    bool send_bluelight = false;
    bool send_weather = false;
    if (s_platform == HUD_PLATFORM_EGMP_CANFD) {
        int64_t now_us = esp_timer_get_time();
        if (s_bluelight_kick_pending) {
            s_bluelight_kick_pending = false;
            s_63f_keepalive_ticks = 0U;
            memcpy(bluelight_frame.data, s_last_63f_data, 8U);
            if (s_bluelight_override) {
                patch_egmp_bluelight_0x63f(bluelight_frame.data, s_bluelight_state, s_bluelight_level);
            }
            send_bluelight = true;
        } else if (s_bluelight_override) {
            bool mitm_63f_recent = can_is_mitm_bridge_active() &&
                s_last_63f_bridged_us > 0 && (now_us - s_last_63f_bridged_us) <= 2000000LL;
            if (!mitm_63f_recent) {
                s_63f_keepalive_ticks++;
                if (s_63f_keepalive_ticks >= 5U) { // 500 ms keepalive when not bridged
                    s_63f_keepalive_ticks = 0U;
                    memcpy(bluelight_frame.data, s_last_63f_data, 8U);
                    patch_egmp_bluelight_0x63f(bluelight_frame.data, s_bluelight_state, s_bluelight_level);
                    send_bluelight = true;
                }
            }
        }

        if (s_weather_kick_pending) {
            s_weather_kick_pending = false;
            s_643_keepalive_ticks = 0U;
            if (s_weather_override) {
                encode_egmp_weather_0x643(s_weather_type, s_weather_type_new, s_weather_precip,
                                          s_weather_hour_override, s_weather_min_override, weather_frame.data);
            } else {
                memcpy(weather_frame.data, s_last_643_data, 8U);
            }
            send_weather = true;
        } else if (s_weather_override) {
            bool mitm_643_recent = can_is_mitm_bridge_active() &&
                s_last_643_bridged_us > 0 && (now_us - s_last_643_bridged_us) <= 2000000LL;
            if (!mitm_643_recent) {
                s_643_keepalive_ticks++;
                if (s_643_keepalive_ticks >= 10U) { // 1 Hz keepalive when not bridged
                    s_643_keepalive_ticks = 0U;
                    encode_egmp_weather_0x643(s_weather_type, s_weather_type_new, s_weather_precip,
                                              s_weather_hour_override, s_weather_min_override, weather_frame.data);
                    send_weather = true;
                }
            }
        }
    }

    bool send_periodic = (s_nav_active || s_clear_frames_remaining > 0U);
    bool was_active_tick = s_nav_active;
    if (!send_periodic) {
        service_pending_isotp_unlocked();
        xSemaphoreGive(s_lock);
        if (send_bluelight) {
            can_send(HUD_NAV_TARGET_BUS, &bluelight_frame, pdMS_TO_TICKS(10));
        }
        if (send_weather) {
            can_send(HUD_NAV_TARGET_BUS, &weather_frame, pdMS_TO_TICKS(10));
        }
        return;
    }

    hud_platform_type_t platform = s_platform;
    twai_message_t tbt_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t sub_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t sub2_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t remain_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t clu14_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t clu05_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t hu_stat_frame = { .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t trap_frame = { .identifier = HUD_NAV_EGMP_TRAP_ID, .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t warn_dist_frame = { .identifier = HUD_NAV_EGMP_WARN_DIST_ID, .data_length_code = 8, .extd = 0, .rtr = 0 };
    twai_message_t slif_frame = { .identifier = HUD_NAV_EGMP_SLIF_ID, .data_length_code = 8, .extd = 0, .rtr = 0 };
    bool send_sub = false;
    bool send_sub2 = false;
    bool send_remain = false;
    bool send_clu14 = false;
    bool send_clu05 = false;
    bool send_hu_stat = false;
    bool send_trap = false;
    bool send_warn_dist = false;
    bool send_slif = false;

    s_alive_counter = (s_alive_counter + 1U) & 0x0FU;

    if (platform == HUD_PLATFORM_EGMP_CANFD) {
        tbt_frame.identifier = HUD_NAV_EGMP_TBT_ID;        // 0x4CC
        sub_frame.identifier = HUD_NAV_EGMP_SUB_INFO_ID;   // 0x4E8
        sub2_frame.identifier = HUD_NAV_EGMP_SUB_INFO2_ID; // 0x63E
        remain_frame.identifier = HUD_NAV_EGMP_REMAINDIS_ID; // 0x640
        clu14_frame.identifier = HUD_NAV_EGMP_CLU_PE14_ID; // 0x642
        clu05_frame.identifier = HUD_NAV_EGMP_CLU_PE05_ID; // 0x4F2
        hu_stat_frame.identifier = HUD_NAV_EGMP_HU_STAT_ID; // 0x4D8
        send_sub = true;
        send_sub2 = true;
        send_remain = true;
        send_clu14 = true;

        if (s_nav_active) {
            // MICOM nav-periodic function (FUN_00074aac) flips 0x4CC D0, 0x4F2 D2[5:4] (HU_NaviStatus),
            // and 0x4D8 D0[7:6]+D0[1:0] (0xC3 idle -> 0x41 active) together.
            // Kick immediate patched clones on the first active tick so the HUD activates immediately,
            // and keep alive at 5 Hz (200 ms) if MITM isn't bridging the HU's native frames.
            int64_t now_us = esp_timer_get_time();
            bool need_kick = (s_active_tbt_ticks == 0U);
            bool mitm_4f2_recent = can_is_mitm_bridge_active() &&
                s_last_4f2_bridged_us > 0 && (now_us - s_last_4f2_bridged_us) <= 1500000LL;
            if (need_kick) {
                s_4f2_keepalive_ticks = 0U;
                send_clu05 = true;
            } else if (!mitm_4f2_recent) {
                s_4f2_keepalive_ticks++;
                if (s_4f2_keepalive_ticks >= 2U) {
                    s_4f2_keepalive_ticks = 0U;
                    send_clu05 = true;
                }
            }
            if (send_clu05) {
                memcpy(clu05_frame.data, s_last_4f2_data, sizeof(clu05_frame.data));
                clu05_frame.data[2] = (uint8_t)((clu05_frame.data[2] & (uint8_t)(~HUD_NAV_EGMP_NAVI_STATUS_MASK)) |
                                                HUD_NAV_EGMP_NAVI_STATUS_ACTIVE);
            }

            bool mitm_4d8_recent = can_is_mitm_bridge_active() &&
                s_last_4d8_bridged_us > 0 && (now_us - s_last_4d8_bridged_us) <= 500000LL;
            if (need_kick) {
                s_4d8_keepalive_ticks = 0U;
                send_hu_stat = true;
            } else if (!mitm_4d8_recent) {
                s_4d8_keepalive_ticks++;
                if (s_4d8_keepalive_ticks >= 2U) {
                    s_4d8_keepalive_ticks = 0U;
                    send_hu_stat = true;
                }
            }
            if (send_hu_stat) {
                memcpy(hu_stat_frame.data, s_last_4d8_data, sizeof(hu_stat_frame.data));
                hu_stat_frame.data[0] = (uint8_t)((hu_stat_frame.data[0] & (uint8_t)(~HUD_NAV_EGMP_4D8_NAVI_MASK)) |
                                                  HUD_NAV_EGMP_4D8_NAVI_ACTIVE);
            }
            uint16_t dist_int = 0xFFFFU;
            uint8_t dist_tenths = 0x0FU;
            uint8_t dist_unit = HUD_UNIT_INVALID;
            scale_egmp_distance(s_current_instruction.distance_meters,
                                s_current_instruction.use_imperial_units,
                                &dist_int, &dist_tenths, &dist_unit);

            uint8_t dir_raw = (uint8_t)((s_current_instruction.direction_deg % 360U) / 7.5f);

            // 0x4CC (TBT_INFO) — verified EV6 Micom byte layout:
            //   D0: Display type / turn icon (Navigation.DisplayType)
            //   D1-D2: Side street bitmask, 16-bit LE
            //   D3: Direction (0-47, degrees / 7.5)
            //   D4-D5: Distance to turn, 16-bit LE (0xFFFF = invalid)
            //   D6: (combi_side_street << 4) | scale_unit (0=m, 1=km, 2=mi, 3=ft, 15=invalid)
            //   D7: (distance_tenths << 4) | 0x00
            tbt_frame.data[0] = (uint8_t)s_current_instruction.icon;
            tbt_frame.data[1] = 0x00U;
            tbt_frame.data[2] = 0x00U;
            tbt_frame.data[3] = dir_raw;
            tbt_frame.data[4] = (uint8_t)(dist_int & 0xFFU);
            tbt_frame.data[5] = (uint8_t)((dist_int >> 8U) & 0xFFU);
            tbt_frame.data[6] = (uint8_t)(dist_unit & 0x0FU);
            tbt_frame.data[7] = (uint8_t)((dist_tenths & 0x0FU) << 4U);

            // 0x4E8 (TBT_SUB_INFO):
            //   D0: (tenths << 4) | unit (0xFF if invalid)
            //   D1-D2: ETA hours/minutes (0xFF = not provided)
            //   D3: Compass heading (0-47, 0x3F invalid)
            //   D4-D5: Remaining distance integer, 16-bit LE
            //   D6: 0x50 (active guidance / destination flag 0)
            //   D7: 0x00
            sub_frame.data[0] = (dist_int == 0xFFFFU) ? 0xFFU : (uint8_t)(((dist_tenths & 0x0FU) << 4U) | (dist_unit & 0x0FU));
            sub_frame.data[1] = 0xFFU;
            sub_frame.data[2] = 0xFFU;
            sub_frame.data[3] = dir_raw;
            sub_frame.data[4] = (uint8_t)(dist_int & 0xFFU);
            sub_frame.data[5] = (uint8_t)((dist_int >> 8U) & 0xFFU);
            sub_frame.data[6] = (dist_int == 0xFFFFU) ? 0xFFU : 0x50U;
            sub_frame.data[7] = 0x00U;

            // 0x63E (TBT_SUB_INFO2_C — Point 1 + Point 2 / HUD distance):
            //   D0: Point 1 (tenths << 4) | unit (0xFF if invalid)
            //   D1: Point 2 (unit << 4) | tenths (SWAPPED nibbles vs D0; 0xFF if invalid)
            //   D2-D3: Point 1 distance integer, 16-bit LE (0xFFFF if invalid)
            //   D4-D5: Point 2 distance integer, 16-bit LE (0xFFFF if invalid)
            //   D6-D7: 0x00, 0x00
            // Empirical live EV6 proof:
            //   200 ft left turn: 03 30 C8 00 C8 00 00 00 (D0=0x03, D1=0x30, D2-D3=200, D4-D5=200)
            //   1.9 mi / 100 ft:  92 30 01 00 64 00 00 00 (D0=0x92, D1=0x30, D2-D3=1,   D4-D5=100)
            sub2_frame.data[0] = (dist_int == 0xFFFFU)
                ? 0xFFU
                : (uint8_t)(((dist_tenths & 0x0FU) << 4U) | (dist_unit & 0x0FU));
            sub2_frame.data[1] = (dist_int == 0xFFFFU)
                ? 0xFFU
                : (uint8_t)(((dist_unit & 0x0FU) << 4U) | (dist_tenths & 0x0FU));
            sub2_frame.data[2] = (uint8_t)(dist_int & 0xFFU);
            sub2_frame.data[3] = (uint8_t)((dist_int >> 8U) & 0xFFU);
            sub2_frame.data[4] = (uint8_t)(dist_int & 0xFFU);
            sub2_frame.data[5] = (uint8_t)((dist_int >> 8U) & 0xFFU);
            sub2_frame.data[6] = 0x00U;
            sub2_frame.data[7] = 0x00U;

            // 0x640 (REMAINDIS / ROADEVENTINFO_C / TBT_TRAP_INFO):
            //   D0-D1: Remaining distance to maneuver, 16-bit LE (0xFFFF invalid)
            //   D2:    (scale_unit << 4) | tenths (0xFF invalid; nibbles swapped vs 0x4E8/0x63E)
            //   D3-D6: 00 FF FF FF (idle nv_display_TG & ROADEVENTINFO_C)
            //   D7:    barGraphLevel (0..100 in 10% steps: 0x00..0x64; 0x00 hidden)
            remain_frame.data[0] = (uint8_t)(dist_int & 0xFFU);
            remain_frame.data[1] = (uint8_t)((dist_int >> 8U) & 0xFFU);
            remain_frame.data[2] = (dist_int == 0xFFFFU)
                ? 0xFFU
                : (uint8_t)(((dist_unit & 0x0FU) << 4U) | (dist_tenths & 0x0FU));
            remain_frame.data[3] = 0x00U;
            remain_frame.data[4] = 0xFFU;
            remain_frame.data[5] = 0xFFU;
            remain_frame.data[6] = 0xFFU;
            remain_frame.data[7] = scale_egmp_bar_graph_pct(s_current_instruction.bar_graph);

            // 0x642 (CLU_PE_E_14) — empirical EV6 active-guidance neutral frame
            // (prevents stale factory advanced junction/pattern guidance from persisting)
            clu14_frame.data[0] = 0x00U;
            clu14_frame.data[1] = 0x00U;
            clu14_frame.data[2] = 0xFFU;
            clu14_frame.data[3] = 0xFFU;
            clu14_frame.data[4] = 0xFFU;
            clu14_frame.data[5] = 0xFFU;
            clu14_frame.data[6] = 0x00U;
            clu14_frame.data[7] = 0x00U;

            // 0x4E7 (TBT_TRAP_INFO + ISLA_ADD_C) & 0x641 (WARN_DIST) — speed camera / hazard alerts
            if (s_trap_override_active) {
                encode_egmp_trap_0x4e7(&s_current_instruction, true, trap_frame.data);
                encode_egmp_warn_dist_0x641(&s_current_instruction, true, warn_dist_frame.data);
                send_trap = true;
                send_warn_dist = true;
            }
            // 0x4A3 (SLIF_INFO) — map speed limit injection when speed_limit_kph > 0
            if (s_slif_override_active) {
                encode_egmp_slif_0x4a3(&s_current_instruction, true, slif_frame.data);
                send_slif = true;
            }
        } else {
            // Clear / idle settle frames matching empirical EV6 idle bus state
            tbt_frame.data[0] = HUD_MANEUVER_NONE;
            tbt_frame.data[1] = 0xFFU;
            tbt_frame.data[2] = 0xFFU;
            tbt_frame.data[3] = 0x00U;
            tbt_frame.data[4] = 0xFFU;
            tbt_frame.data[5] = 0xFFU;
            tbt_frame.data[6] = 0x0FU;
            tbt_frame.data[7] = 0xF0U;

            sub_frame.data[0] = 0xFFU;
            sub_frame.data[1] = 0xFFU;
            sub_frame.data[2] = 0xFFU;
            sub_frame.data[3] = 0x3FU;
            sub_frame.data[4] = 0xFFU;
            sub_frame.data[5] = 0xFFU;
            sub_frame.data[6] = 0xFFU;
            sub_frame.data[7] = 0x00U;

            sub2_frame.data[0] = 0xFFU;
            sub2_frame.data[1] = 0xFFU;
            sub2_frame.data[2] = 0xFFU;
            sub2_frame.data[3] = 0xFFU;
            sub2_frame.data[4] = 0xFFU;
            sub2_frame.data[5] = 0xFFU;
            sub2_frame.data[6] = 0x00U;
            sub2_frame.data[7] = 0x00U;

            remain_frame.data[0] = 0xFFU;
            remain_frame.data[1] = 0xFFU;
            remain_frame.data[2] = 0xFFU;
            remain_frame.data[3] = 0x00U;
            remain_frame.data[4] = 0xFFU;
            remain_frame.data[5] = 0xFFU;
            remain_frame.data[6] = 0xFFU;
            remain_frame.data[7] = 0x00U;

            clu14_frame.data[0] = 0xFFU;
            clu14_frame.data[1] = 0xFFU;
            clu14_frame.data[2] = 0xFFU;
            clu14_frame.data[3] = 0xFFU;
            clu14_frame.data[4] = 0xFFU;
            clu14_frame.data[5] = 0xFFU;
            clu14_frame.data[6] = 0x00U;
            clu14_frame.data[7] = 0x00U;

            if (s_clear_frames_remaining == HUD_CLEAR_FRAME_COUNT) {
                // Immediately restore cached Head Unit 0x4F2 & 0x4D8 back to idle on first clear tick
                memcpy(clu05_frame.data, s_last_4f2_data, sizeof(clu05_frame.data));
                send_clu05 = true;
                s_4f2_keepalive_ticks = 0U;
                memcpy(hu_stat_frame.data, s_last_4d8_data, sizeof(hu_stat_frame.data));
                send_hu_stat = true;
                s_4d8_keepalive_ticks = 0U;
            }
            if (s_trap_clear_pending) {
                encode_egmp_trap_0x4e7(NULL, false, trap_frame.data);
                encode_egmp_warn_dist_0x641(NULL, false, warn_dist_frame.data);
                send_trap = true;
                send_warn_dist = true;
            }
            if (s_slif_clear_pending) {
                encode_egmp_slif_0x4a3(NULL, false, slif_frame.data);
                send_slif = true;
            }
            if (s_clear_frames_remaining > 0U) {
                s_clear_frames_remaining--;
                if (s_clear_frames_remaining == 0U) {
                    s_trap_clear_pending = false;
                    s_slif_clear_pending = false;
                }
            }
        }
    } else {
        // Legacy Gen 2 C-CAN (0x562 + 0x542)
        tbt_frame.identifier = HUD_NAV_GEN2_FRAME_ID;
        sub_frame.identifier = HUD_NAV_GEN2_CFG_ID;
        if (s_nav_active) {
            tbt_frame.data[0] = (uint8_t)s_current_instruction.icon;
            tbt_frame.data[1] = 0x00U;
            tbt_frame.data[2] = 0x00U;
            tbt_frame.data[3] = (uint8_t)((s_current_instruction.direction_deg % 360U) / 7.5f);
            tbt_frame.data[4] = (uint8_t)(s_current_instruction.distance_meters >> 8U);
            tbt_frame.data[5] = (uint8_t)(s_current_instruction.distance_meters & 0xFFU);
            tbt_frame.data[6] = 0x00U;
            uint8_t bar = s_current_instruction.bar_graph;
            if (bar > 8U && bar != 0x0FU) bar = 8U;
            if (s_current_instruction.distance_meters == 0xFFFFU ||
                (bar == 0U && s_current_instruction.distance_meters > 300U)) {
                bar = 0x0FU;
            }
            tbt_frame.data[7] = (uint8_t)((bar << 4U) | s_alive_counter);

            sub_frame.data[0] = 0x31U;
            sub_frame.data[1] = 0x00U;
            sub_frame.data[2] = 0x0AU;
            sub_frame.data[3] = 0x0EU;
            sub_frame.data[4] = 0xFCU;
            sub_frame.data[5] = 0x11U;
            sub_frame.data[6] = 0x00U;
            sub_frame.data[7] = s_alive_counter;
            send_sub = true;
        } else {
            tbt_frame.data[0] = 0x00U;
            tbt_frame.data[1] = 0x00U;
            tbt_frame.data[2] = 0x00U;
            tbt_frame.data[3] = 0x00U;
            tbt_frame.data[4] = 0xFFU;
            tbt_frame.data[5] = 0xFFU;
            tbt_frame.data[6] = 0x00U;
            tbt_frame.data[7] = (uint8_t)((0x0FU << 4U) | s_alive_counter);
            if (s_clear_frames_remaining > 0U) {
                s_clear_frames_remaining--;
            }
        }
    }

    xSemaphoreGive(s_lock);

    if (send_clu05) {
        can_send(HUD_NAV_TARGET_BUS, &clu05_frame, pdMS_TO_TICKS(10));
    }
    if (send_hu_stat) {
        can_send(HUD_NAV_TARGET_BUS, &hu_stat_frame, pdMS_TO_TICKS(10));
    }
    can_send(HUD_NAV_TARGET_BUS, &tbt_frame, pdMS_TO_TICKS(10));
    if (send_sub) {
        can_send(HUD_NAV_TARGET_BUS, &sub_frame, pdMS_TO_TICKS(10));
    }
    if (send_sub2) {
        can_send(HUD_NAV_TARGET_BUS, &sub2_frame, pdMS_TO_TICKS(10));
    }
    if (send_remain) {
        can_send(HUD_NAV_TARGET_BUS, &remain_frame, pdMS_TO_TICKS(10));
    }
    if (send_clu14) {
        can_send(HUD_NAV_TARGET_BUS, &clu14_frame, pdMS_TO_TICKS(10));
    }
    if (send_trap) {
        can_send(HUD_NAV_TARGET_BUS, &trap_frame, pdMS_TO_TICKS(10));
    }
    if (send_warn_dist) {
        can_send(HUD_NAV_TARGET_BUS, &warn_dist_frame, pdMS_TO_TICKS(10));
    }
    if (send_slif) {
        can_send(HUD_NAV_TARGET_BUS, &slif_frame, pdMS_TO_TICKS(10));
    }
    if (send_bluelight) {
        can_send(HUD_NAV_TARGET_BUS, &bluelight_frame, pdMS_TO_TICKS(10));
    }
    if (send_weather) {
        can_send(HUD_NAV_TARGET_BUS, &weather_frame, pdMS_TO_TICKS(10));
    }

    // Service ISO-TP transfers AFTER periodic 0x4CC/0x4E8/0x63E/0x640/0x642 frames are on the bus
    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(5)) == pdTRUE) {
        if (was_active_tick && s_nav_active && s_active_tbt_ticks < UINT8_MAX) {
            s_active_tbt_ticks++;
        }
        service_pending_isotp_unlocked();
        xSemaphoreGive(s_lock);
    }
}

void hud_nav_rx(const twai_message_t *msg, can_bus_t rx_bus) {
    if (!msg) {
        return;
    }

    if (s_platform == HUD_PLATFORM_EGMP_CANFD) {
        int64_t now_us = esp_timer_get_time();
        // Track HUD enable / mode & AR-HUD ADASIS v2.3 handshake from HUD ECU on vehicle bus (0x660 / 0x661)
        if (rx_bus == HUD_NAV_TARGET_BUS) {
            if (msg->identifier == HUD_NAV_EGMP_HUD_CFG_ID &&
                msg->data_length_code >= 3U) {
                s_hud_enable_status = (uint8_t)(msg->data[2] & 0x03U);
                s_hud_660_last_seen_us = now_us;
            } else if (msg->identifier == HUD_NAV_EGMP_HUD_STATUS_ID &&
                       msg->data_length_code >= 1U) {
                s_hud_mode_status = (uint8_t)(msg->data[0] & 0x07U);
                s_hud_661_last_seen_us = now_us;
                if (msg->data_length_code >= 5U) {
                    s_ar_hud_adasmap_mask = (uint16_t)msg->data[3] | ((uint16_t)msg->data[4] << 8U);
                    s_ar_hud_last_seen_us = now_us;
                }
            }
        }
        // Track whether factory Head Unit navigation currently has an active route (source-bus 0x4CC)
        if (rx_bus == HUD_NAV_SOURCE_BUS &&
            msg->identifier == HUD_NAV_EGMP_TBT_ID &&
            msg->data_length_code >= 1U) {
            s_factory_route_active = is_factory_tbt_icon_active(msg->data[0]);
            s_factory_route_last_us = now_us;
        }
        // Cache latest unmodified Head Unit 0x4F2 (All_HU_CLU_PE_05) and 0x4D8 (200 ms HU status)
        // baselines so in-place/cloned nav-state patching preserves live sibling signals (language,
        // backlight PWM, RSPA HMI, hazard state, and active driver profile).
        if (msg->identifier == HUD_NAV_EGMP_CLU_PE05_ID &&
            msg->data_length_code >= 8U &&
            (!can_is_mitm_bridge_active() || rx_bus == HUD_NAV_SOURCE_BUS)) {
            memcpy(s_last_4f2_data, msg->data, sizeof(s_last_4f2_data));
        } else if (msg->identifier == HUD_NAV_EGMP_HU_STAT_ID &&
                   msg->data_length_code >= 8U &&
                   (!can_is_mitm_bridge_active() || rx_bus == HUD_NAV_SOURCE_BUS)) {
            memcpy(s_last_4d8_data, msg->data, sizeof(s_last_4d8_data));
        } else if (msg->identifier == HUD_NAV_EGMP_BLUELIGHT_ID &&
                   msg->data_length_code >= 8U &&
                   (!can_is_mitm_bridge_active() || rx_bus == HUD_NAV_SOURCE_BUS)) {
            memcpy(s_last_63f_data, msg->data, sizeof(s_last_63f_data));
        } else if (msg->identifier == HUD_NAV_EGMP_WEATHER_ID &&
                   msg->data_length_code >= 8U &&
                   (!can_is_mitm_bridge_active() || rx_bus == HUD_NAV_SOURCE_BUS)) {
            memcpy(s_last_643_data, msg->data, sizeof(s_last_643_data));
        }
    }

    if (s_nav_active || s_clear_frames_remaining > 0U || isotp_tx_busy(&s_nav_isotp)) {
        isotp_tx_rx(&s_nav_isotp, msg, rx_bus);
    }
}

fwd_result_t hud_nav_fwd(twai_message_t *msg, can_bus_t fwd_bus) {
    if (!msg) {
        return FWD_PASSTHROUGH;
    }

    // Observe factory Head Unit route state even while suppressing 0x4CC in MITM
    if (s_platform == HUD_PLATFORM_EGMP_CANFD &&
        fwd_bus == HUD_NAV_TARGET_BUS &&
        msg->identifier == HUD_NAV_EGMP_TBT_ID &&
        msg->data_length_code >= 1U) {
        s_factory_route_active = is_factory_tbt_icon_active(msg->data[0]);
        s_factory_route_last_us = esp_timer_get_time();
    }

    // Standalone MITM in-place patching for 0x63F (HU_CLU_BlueLight) & 0x643 (HU_WeatherInfo)
    if (s_platform == HUD_PLATFORM_EGMP_CANFD && fwd_bus == HUD_NAV_TARGET_BUS) {
        if (s_bluelight_override &&
            msg->identifier == HUD_NAV_EGMP_BLUELIGHT_ID &&
            msg->data_length_code >= 8U) {
            uint8_t prev_b1 = msg->data[1];
            uint8_t prev_b3 = msg->data[3];
            patch_egmp_bluelight_0x63f(msg->data, s_bluelight_state, s_bluelight_level);
            s_last_63f_bridged_us = esp_timer_get_time();
            return (msg->data[1] != prev_b1 || msg->data[3] != prev_b3) ? FWD_MODIFIED : FWD_PASSTHROUGH;
        }
        if (s_weather_override &&
            msg->identifier == HUD_NAV_EGMP_WEATHER_ID &&
            msg->data_length_code >= 8U) {
            uint8_t patched[8];
            encode_egmp_weather_0x643(s_weather_type, s_weather_type_new, s_weather_precip,
                                      s_weather_hour_override, s_weather_min_override, patched);
            s_last_643_bridged_us = esp_timer_get_time();
            if (memcmp(msg->data, patched, 8U) != 0) {
                memcpy(msg->data, patched, 8U);
                return FWD_MODIFIED;
            }
            return FWD_PASSTHROUGH;
        }
    }

    if (!s_nav_active && s_clear_frames_remaining == 0U &&
        s_pending_street_mask == 0U && s_pending_clear_street_mask == 0U &&
        s_pending_lane_mask == 0U && !isotp_tx_busy(&s_nav_isotp)) {
        return FWD_PASSTHROUGH;
    }

    if (s_platform == HUD_PLATFORM_EGMP_CANFD) {
        // Suppress factory AVN TBT frames & ISO-TP channels bound for Cluster / HUD
        if (fwd_bus == HUD_NAV_TARGET_BUS) {
            if (msg->identifier == HUD_NAV_EGMP_TBT_ID ||
                msg->identifier == HUD_NAV_EGMP_SUB_INFO_ID ||
                msg->identifier == HUD_NAV_EGMP_SUB_INFO2_ID ||
                msg->identifier == HUD_NAV_EGMP_REMAINDIS_ID ||
                msg->identifier == HUD_NAV_EGMP_CLU_PE14_ID ||
                msg->identifier == HUD_NAV_EGMP_TEXT_CLU_TX_ID ||
                msg->identifier == HUD_NAV_EGMP_TEXT_HUD_TX_ID ||
                msg->identifier == HUD_NAV_EGMP_LANE_CLU_TX_ID ||
                msg->identifier == HUD_NAV_EGMP_LANE_HUD_TX_ID) {
                return FWD_BLOCK;
            }
            // Suppress factory 0x4E7 / 0x641 only when third-party speed camera / hazard alerts are active
            if ((s_trap_override_active || s_trap_clear_pending) &&
                (msg->identifier == HUD_NAV_EGMP_TRAP_ID ||
                 msg->identifier == HUD_NAV_EGMP_WARN_DIST_ID)) {
                return FWD_BLOCK;
            }
            // Suppress factory 0x4A3 only when third-party SLIF speed limit override is active
            if ((s_slif_override_active || s_slif_clear_pending) &&
                msg->identifier == HUD_NAV_EGMP_SLIF_ID) {
                return FWD_BLOCK;
            }
            // Patch 0x4F2 (All_HU_CLU_PE_05) HU_NaviStatus (D2[5:4] = 0x10; D3 0xCD -> 0xDD) in-place
            // while third-party guidance is active so the HUD ECU enables TBT rendering without clobbering
            // language, welcome, camera, EV support, or 10-bit backlight PWM bytes.
            if (s_nav_active &&
                msg->identifier == HUD_NAV_EGMP_CLU_PE05_ID &&
                msg->data_length_code >= 3U) {
                uint8_t patched_d2 = (uint8_t)((msg->data[2] & (uint8_t)(~HUD_NAV_EGMP_NAVI_STATUS_MASK)) |
                                               HUD_NAV_EGMP_NAVI_STATUS_ACTIVE);
                s_last_4f2_bridged_us = esp_timer_get_time();
                if (msg->data[2] != patched_d2) {
                    msg->data[2] = patched_d2;
                    return FWD_MODIFIED;
                }
                return FWD_PASSTHROUGH;
            }
            // Patch 0x4D8 (200 ms HU status) nav-state bits D0[7:6] & D0[1:0] (0xC3 idle -> 0x41 active)
            // in-place while preserving D0[5:2] and D1..D7 (RSPA HMI, Hazard, Driver Profile).
            if (s_nav_active &&
                msg->identifier == HUD_NAV_EGMP_HU_STAT_ID &&
                msg->data_length_code >= 1U) {
                uint8_t patched_d0 = (uint8_t)((msg->data[0] & (uint8_t)(~HUD_NAV_EGMP_4D8_NAVI_MASK)) |
                                               HUD_NAV_EGMP_4D8_NAVI_ACTIVE);
                s_last_4d8_bridged_us = esp_timer_get_time();
                if (msg->data[0] != patched_d0) {
                    msg->data[0] = patched_d0;
                    return FWD_MODIFIED;
                }
                return FWD_PASSTHROUGH;
            }
            // In AR-HUD mode, suppress conflicting factory ADASIS v2.3 route geometry
            // only when factory nav also has an active route (AUTO) or explicitly blocked.
            // When no factory route is active, ADASIS v2.3 passes through for HDA/NSCC/ISLA.
            if (is_egmp_adasis_v23_id(msg->identifier) &&
                should_suppress_adasis_v23_now(esp_timer_get_time())) {
                return FWD_BLOCK;
            }
        }
        // Suppress Cluster / HUD ISO-TP flow-control replies back to factory AVN
        if (fwd_bus == HUD_NAV_SOURCE_BUS) {
            if (msg->identifier == HUD_NAV_EGMP_TEXT_CLU_FC_ID ||
                msg->identifier == HUD_NAV_EGMP_TEXT_HUD_FC_ID ||
                msg->identifier == HUD_NAV_EGMP_LANE_CLU_FC_ID ||
                msg->identifier == HUD_NAV_EGMP_LANE_HUD_FC_ID) {
                return FWD_BLOCK;
            }
        }
    } else {
        if (fwd_bus == HUD_NAV_TARGET_BUS &&
            (msg->identifier == HUD_NAV_GEN2_FRAME_ID ||
             (s_nav_active && msg->identifier == HUD_NAV_GEN2_CFG_ID) ||
             msg->identifier == HUD_NAV_GEN2_ISOTP_TX_ID)) {
            return FWD_BLOCK;
        }
        if (fwd_bus == HUD_NAV_SOURCE_BUS && msg->identifier == HUD_NAV_GEN2_ISOTP_FC_ID) {
            return FWD_BLOCK;
        }
    }

    return FWD_PASSTHROUGH;
}

bool hud_nav_update(const hud_nav_instruction_t *instr) {
    if (!instr || s_lock == NULL) return false;

    if (instr->icon == HUD_MANEUVER_NONE) {
        hud_nav_clear();
        return true;
    }

    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) != pdTRUE) {
        return false;
    }

    bool was_active = s_nav_active;
    hud_maneuver_icon_t prev_icon = s_current_instruction.icon;
    uint16_t prev_dir = s_current_instruction.direction_deg;

    s_current_instruction = *instr;
    s_current_instruction.street_name = s_active_street_name;
    s_nav_active = true;
    s_clear_frames_remaining = 0U;
    s_trap_override_active = instruction_has_trap_override(instr);
    s_slif_override_active = instruction_has_slif_override(instr);
    s_trap_clear_pending = false;
    s_slif_clear_pending = false;
    if (!was_active) {
        s_active_tbt_ticks = 0U;
        s_street_clu_acked = false;
        s_street_hud_acked = false;
    }

    // Queue mirrored 0xF0 ISO-TP street transfer when entering guidance, street changes,
    // maneuver changes, or prior Cluster street transfer did not receive Flow Control ACK.
    if (instr->street_name) {
        if (instr->street_name[0] == '\0') {
            if (s_active_street_name[0] != '\0' || s_pending_street_mask != 0U) {
                s_active_street_name[0] = '\0';
                s_pending_street_name[0] = '\0';
                s_pending_street_mask = 0U;
                s_street_clu_acked = false;
                s_street_hud_acked = false;
                if (s_platform == HUD_PLATFORM_EGMP_CANFD) {
                    s_pending_clear_street_mask = (uint8_t)(PENDING_CH_CLU | PENDING_CH_HUD);
                }
            }
        } else {
            complete_inflight_isotp_unlocked();
            bool street_changed = (strcmp(instr->street_name, s_active_street_name) != 0);
            bool maneuver_changed = (!was_active || instr->icon != prev_icon || instr->direction_deg != prev_dir);
            bool already_queued_same = (s_pending_street_mask != 0U &&
                                        strcmp(instr->street_name, s_pending_street_name) == 0);
            bool already_inflight_same =
                ((s_inflight_op == HUD_ISOTP_OP_STREET_CLU || s_inflight_op == HUD_ISOTP_OP_STREET_HUD) &&
                 strcmp(instr->street_name, s_inflight_street_name) == 0);
            bool hud_present = (s_platform == HUD_PLATFORM_EGMP_CANFD &&
                                (s_hud_660_last_seen_us > 0 || s_hud_661_last_seen_us > 0));
            bool clu_missing = !s_street_clu_acked;
            bool hud_missing = (hud_present && !s_street_hud_acked);
            if (!already_queued_same && !already_inflight_same &&
                (street_changed || maneuver_changed || clu_missing || hud_missing)) {
                if (!street_changed && !maneuver_changed && !clu_missing && hud_missing) {
                    strncpy(s_pending_street_name, instr->street_name, sizeof(s_pending_street_name) - 1);
                    s_pending_street_name[sizeof(s_pending_street_name) - 1] = '\0';
                    s_pending_clear_street_mask = 0U;
                    s_street_hud_retries = 0U;
                    s_pending_street_mask |= PENDING_CH_HUD;
                    if (s_active_tbt_ticks >= HUD_NAV_ISOTP_SETTLE_TICKS) {
                        service_pending_isotp_unlocked();
                    }
                } else {
                    queue_street_name_unlocked(instr->street_name);
                }
                s_current_instruction.street_name = s_active_street_name;
            }
        }
    }

    // If multi-lane guidance was explicitly provided, queue mirrored 0xF1 ISO-TP transfer
    if (instr->has_lane_guidance) {
        bool lane_changed = !was_active;
        if (instr->num_lanes != s_active_num_lanes) {
            lane_changed = true;
        } else if (instr->num_lanes > 0) {
            if (memcmp(instr->lane_directions, s_active_lane_directions, instr->num_lanes) != 0 ||
                memcmp(instr->lane_recommended, s_active_lane_recommended, instr->num_lanes) != 0) {
                lane_changed = true;
            }
        }
        if (lane_changed && (instr->num_lanes > 0 || s_active_num_lanes > 0)) {
            queue_lane_guidance_unlocked(instr->num_lanes, instr->lane_directions, instr->lane_recommended);
        }
    }

    xSemaphoreGive(s_lock);
    return true;
}

void hud_nav_clear(void) {
    if (s_lock == NULL) return;
    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) == pdTRUE) {
        if (s_nav_active) {
            bool had_street = (s_active_street_name[0] != '\0' || s_pending_street_mask != 0U ||
                               s_inflight_op == HUD_ISOTP_OP_STREET_CLU || s_inflight_op == HUD_ISOTP_OP_STREET_HUD);
            bool had_lanes = (s_active_num_lanes > 0U || s_pending_lane_mask != 0U);
            s_nav_active = false;
            s_clear_frames_remaining = HUD_CLEAR_FRAME_COUNT;
            s_active_tbt_ticks = 0U;
            s_trap_clear_pending = s_trap_override_active;
            s_slif_clear_pending = s_slif_override_active;
            s_trap_override_active = false;
            s_slif_override_active = false;
            memset(&s_current_instruction, 0, sizeof(s_current_instruction));
            s_active_street_name[0] = '\0';
            s_pending_street_name[0] = '\0';
            s_pending_street_mask = 0U;
            s_street_clu_acked = false;
            s_street_hud_acked = false;
            s_street_clu_retries = 0U;
            s_street_hud_retries = 0U;
            s_active_num_lanes = 0U;
            memset(s_active_lane_directions, 0, sizeof(s_active_lane_directions));
            memset(s_active_lane_recommended, 0, sizeof(s_active_lane_recommended));
            s_pending_num_lanes = 0U;
            memset(s_pending_lane_directions, 0, sizeof(s_pending_lane_directions));
            memset(s_pending_lane_recommended, 0, sizeof(s_pending_lane_recommended));
            s_pending_lane_mask = 0U;
            s_lane_clu_retries = 0U;
            s_lane_hud_retries = 0U;
            if (s_platform == HUD_PLATFORM_EGMP_CANFD) {
                if (had_street) {
                    s_pending_clear_street_mask = (uint8_t)(PENDING_CH_CLU | PENDING_CH_HUD);
                }
                if (had_lanes) {
                    s_pending_lane_mask = (uint8_t)(PENDING_CH_CLU | PENDING_CH_HUD);
                }
                service_pending_isotp_unlocked();
            }
            ESP_LOGI(TAG, "Cleared HUD navigation guidance");
        }
        xSemaphoreGive(s_lock);
    }
}

void hud_nav_set_blue_light(bool enable_override, int8_t state, int8_t level) {
    if (s_lock && xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) == pdTRUE) {
        if (state >= 0) {
            s_bluelight_state = (uint8_t)(state & 0x03);
        }
        if (level >= 0) {
            s_bluelight_level = (uint8_t)(level & 0x0F);
        }
        s_bluelight_override = enable_override;
        s_bluelight_kick_pending = true;
        xSemaphoreGive(s_lock);
    } else {
        if (state >= 0) s_bluelight_state = (uint8_t)(state & 0x03);
        if (level >= 0) s_bluelight_level = (uint8_t)(level & 0x0F);
        s_bluelight_override = enable_override;
        s_bluelight_kick_pending = true;
    }
    ESP_LOGI(TAG, "Cluster Blue Light 0x63F override=%s state=%u level=%u",
             enable_override ? "on" : "auto", (unsigned)s_bluelight_state, (unsigned)s_bluelight_level);
}

void hud_nav_set_weather_theme(bool enable_override, uint8_t weather_type, uint8_t weather_type_new,
                               uint16_t precipitation, int8_t hour_override, int8_t minute_override) {
    if (s_lock && xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) == pdTRUE) {
        s_weather_type = (uint8_t)(weather_type & 0x0FU);
        s_weather_type_new = (uint8_t)(weather_type_new & 0x0FU);
        s_weather_precip = (uint16_t)(precipitation & 0x03FFU);
        s_weather_hour_override = (hour_override >= 0 && hour_override <= 23) ? hour_override : -1;
        s_weather_min_override = (minute_override >= 0 && minute_override <= 59) ? minute_override : -1;
        s_weather_override = enable_override;
        s_weather_kick_pending = true;
        xSemaphoreGive(s_lock);
    } else {
        s_weather_type = (uint8_t)(weather_type & 0x0FU);
        s_weather_type_new = (uint8_t)(weather_type_new & 0x0FU);
        s_weather_precip = (uint16_t)(precipitation & 0x03FFU);
        s_weather_hour_override = (hour_override >= 0 && hour_override <= 23) ? hour_override : -1;
        s_weather_min_override = (minute_override >= 0 && minute_override <= 59) ? minute_override : -1;
        s_weather_override = enable_override;
        s_weather_kick_pending = true;
    }
    ESP_LOGI(TAG, "Cluster Weather 0x643 override=%s type=%u new=%u precip=%u time=%d:%d",
             enable_override ? "on" : "auto", (unsigned)s_weather_type, (unsigned)s_weather_type_new,
             (unsigned)s_weather_precip, (int)s_weather_hour_override, (int)s_weather_min_override);
}

void hud_nav_get_cluster_display_state(hud_cluster_display_state_t *out_state) {
    if (!out_state) return;
    memset(out_state, 0, sizeof(*out_state));
    out_state->blue_light_override = s_bluelight_override;
    out_state->blue_light_state = s_bluelight_state;
    out_state->blue_light_level = s_bluelight_level;
    out_state->weather_override = s_weather_override;
    out_state->weather_type = s_weather_type;
    out_state->weather_type_new = s_weather_type_new;
    out_state->precipitation = s_weather_precip;
    out_state->hour_override = s_weather_hour_override;
    out_state->minute_override = s_weather_min_override;
}
