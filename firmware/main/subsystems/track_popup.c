/*
 * Adapted from L1Z3/wicant-i-precondition:
 * https://github.com/L1Z3/wicant-i-precondition
 *
 * Original authors: L1Z3, Tyler Harvey (@tylerharvey), and contributors
 * Upstream base: meatpiHQ/wican-fw (https://github.com/meatpiHQ/wican-fw)
 * License: GPL-3.0
 *
 * Modified and maintained in sync for CAN Do (https://github.com/SuperSuave/can-do).
 */

#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "beep.h"
#include "can.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "isotp_tx.h"
#include "track_popup.h"
#include "utf8_utf16_converter.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#define TAG "track_popup"

// ********************* popup and transport configuration *********************

#define TRACK_POPUP_MEDIA_OFF_TYPE 0x14U
#define TRACK_POPUP_MEDIA_POWEROFF_TYPE 0x16U
#define TRACK_POPUP_MEDIA_FRAME_ID 0x4CEU

// Media type pinned on the 0x4CE frame only when media is off (0x14 AVOFF /
// 0x16 POWEROFF) or the active type has no known ISO-TP channel.
// Default to 0x02 ("Apps", CLUSTER.OPSTATE.APPS = 0x01) instead of 0x04
// ("Sounds of Nature"): works consistently across EV6, Ioniq 5, and Ioniq 6,
// avoids spoofing "Sounds of Nature", and pairs with 0x6E0/0x677/0x684.
#define TRACK_POPUP_FALLBACK_MEDIA_TYPE 0x02U

// Live HUD ECU telemetry frames on M-CAN (HUD -> HU)
#define TRACK_POPUP_HUD_STATUS_FRAME_ID 0x660U
#define TRACK_POPUP_HUD_MODE_FRAME_ID   0x661U
#define TRACK_POPUP_HUD_FRESHNESS_US    10000000LL  // 10 s

// Dedicated 2-line HUD ISO-TP channels (TP_TxHandleCon_H_UHUD_202 / _203)
#define TRACK_POPUP_HUD_2LINE_TX_ID     0x684U
#define TRACK_POPUP_HUD_2LINE_FC_ID     0x685U
#define TRACK_POPUP_HUD_FOLDER_TX_ID    0x686U
#define TRACK_POPUP_HUD_FOLDER_FC_ID    0x687U
#define TRACK_POPUP_HUD_2LINE_PAYLOAD_BYTES 128U

// Handsfree Call Popup Modal (Cluster + HUD, inline MITM on 0x4CE B0 = OPSTATE << 1)
#define TRACK_POPUP_CALL_OPSTATE_INCOMING  0xE2U  // 0x71 << 1
#define TRACK_POPUP_CALL_OPSTATE_ACTIVE    0xE4U  // 0x72 << 1
#define TRACK_POPUP_CALL_OPSTATE_ENDED     0xE6U  // 0x73 << 1 (dismiss)
#define TRACK_POPUP_CALL_OPSTATE_OUTGOING  0xE8U  // 0x74 << 1

#define TRACK_POPUP_CALL_CLU_NAME_TX_ID    0x6DDU
#define TRACK_POPUP_CALL_CLU_NAME_FC_ID    0x6BCU
#define TRACK_POPUP_CALL_CLU_NUM_TX_ID     0x6DEU
#define TRACK_POPUP_CALL_CLU_NUM_FC_ID     0x6BDU
#define TRACK_POPUP_CALL_HUD_NAME_TX_ID    0x66EU
#define TRACK_POPUP_CALL_HUD_NAME_FC_ID    0x69EU
#define TRACK_POPUP_CALL_HUD_NUM_TX_ID     0x66DU
#define TRACK_POPUP_CALL_HUD_NUM_FC_ID     0x69DU

#define TRACK_POPUP_CALL_TRIGGER_SETTLE_US 100000LL  // ~100 ms after 0x4CE switch
#define TRACK_POPUP_CALL_DISMISS_HOLD_US   300000LL  // ~300 ms hold on 0xE6 before release
#define TRACK_POPUP_CALL_MAX_BYTES \
    (TRACK_POPUP_CALL_MAX_CODE_UNITS * sizeof(utf16_t))

#define TRACK_POPUP_TARGET_BUS (can_get_mitm_vehicle_bus())
#define TRACK_POPUP_SOURCE_BUS (can_get_mitm_module_bus())

#define TRACK_POPUP_TRIGGER_FRAME_COUNT 3U
#define TRACK_POPUP_TRIGGER_SETTLE_US 5000U
#define TRACK_POPUP_TRIGGER_TIMEOUT_US 2000000U
#define TRACK_POPUP_DISPLAY_HOLD_US ((int64_t)TRACK_POPUP_DEFAULT_HOLD_MS * 1000LL)

#define TRACK_POPUP_MAX_TEXT_BYTES \
    (TRACK_POPUP_MAX_TEXT_CODE_UNITS * sizeof(utf16_t))
#define TRACK_POPUP_HUD_TITLE_BYTES \
    (TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS * sizeof(utf16_t))
#define TRACK_POPUP_HUD_SUBTITLE_BYTES \
    (TRACK_POPUP_HUD_SUBTITLE_MAX_CODE_UNITS * sizeof(utf16_t))
#define TRACK_POPUP_MAX_PREFIX_BYTES 4U  // for track_popup_show_prefixed
#define TRACK_POPUP_QUEUE_DEPTH 2U

#define TRACK_POPUP_ISOTP_FLOW_CONTROL_TIMEOUT_US 1000000U
#define TRACK_POPUP_HUD_ISOTP_FLOW_CONTROL_TIMEOUT_US 300000U
#define TRACK_POPUP_ISOTP_MAX_WAIT_FRAMES 3U
#define TRACK_POPUP_ISOTP_TASK_STACK_SIZE (3U * 1024U)
#define TRACK_POPUP_ISOTP_TASK_PRIORITY 6U

// ********************* state machine storage *********************

typedef struct {
    size_t size;
    uint8_t data[TRACK_POPUP_CALL_MAX_BYTES];
    size_t hud_title_size;
    uint8_t hud_title[TRACK_POPUP_HUD_TITLE_BYTES];
    size_t hud_subtitle_size;
    uint8_t hud_subtitle[TRACK_POPUP_CALL_MAX_BYTES];
    track_popup_style_t style;
    uint8_t beep_count;
    uint32_t hold_ms;
    uint32_t seq;
} track_popup_request_t;

typedef struct {
    uint16_t tx_id;
    uint16_t flow_control_id;
    uint16_t hud_tx_id;
    uint16_t hud_flow_control_id;
    bool supports_hud_2line;
} track_popup_transport_t;

typedef enum {
    SEND_STAGE_NONE = 0,
    SEND_STAGE_HUD_2LINE,
    SEND_STAGE_CLUSTER,
    SEND_STAGE_HUD_MIRROR,
    SEND_STAGE_CALL_CLU_NAME,
    SEND_STAGE_CALL_CLU_NUM,
    SEND_STAGE_CALL_HUD_NAME,
    SEND_STAGE_CALL_HUD_NUM,
} popup_send_stage_t;

typedef enum {
    MEDIA_TRANSPORT_UNKNOWN = 0,
    MEDIA_TRANSPORT_APPS,
    MEDIA_TRANSPORT_BLUETOOTH,
    MEDIA_TRANSPORT_PANDORA_IPOD,
    MEDIA_TRANSPORT_RADIO,
    MEDIA_TRANSPORT_SXM,
    MEDIA_TRANSPORT_DAB,
    MEDIA_TRANSPORT_DMB_TV,
    MEDIA_TRANSPORT_USB,
    MEDIA_TRANSPORT_CARPLAY,
    MEDIA_TRANSPORT_ANDROID_AUTO,
    MEDIA_TRANSPORT_COUNT,
} media_transport_family_t;

static const track_popup_transport_t media_transports[MEDIA_TRANSPORT_COUNT] = {
    [MEDIA_TRANSPORT_APPS]         = {0x6E0U, 0x6BEU, 0x677U, 0x6A7U, true},
    [MEDIA_TRANSPORT_BLUETOOTH]    = {0x6D4U, 0x6B4U, 0x66CU, 0x69CU, true},
    [MEDIA_TRANSPORT_PANDORA_IPOD] = {0x6E1U, 0x6BFU, 0x000U, 0x000U, false},
    [MEDIA_TRANSPORT_RADIO]        = {0x6DCU, 0x6BBU, 0x664U, 0x694U, false},
    [MEDIA_TRANSPORT_SXM]          = {0x6ECU, 0x6CAU, 0x667U, 0x697U, false},
    [MEDIA_TRANSPORT_DAB]          = {0x6D8U, 0x6B8U, 0x666U, 0x696U, false},
    [MEDIA_TRANSPORT_DMB_TV]       = {0x6D9U, 0x6B9U, 0x665U, 0x695U, false},
    [MEDIA_TRANSPORT_USB]          = {0x6EAU, 0x6C8U, 0x668U, 0x698U, true},
    [MEDIA_TRANSPORT_CARPLAY]      = {0x6D6U, 0x6B6U, 0x66AU, 0x69AU, true},
    [MEDIA_TRANSPORT_ANDROID_AUTO] = {0x6D2U, 0x6B2U, 0x66BU, 0x69BU, true},
};

// Some obscure media types don't seem to have associated ISO-TP frame IDs,
// and thus cannot be used to display text. Unlisted entries default to
// MEDIA_TRANSPORT_UNKNOWN and use the fallback media type.
static const uint8_t media_transport_map[UINT8_MAX + 1U] = {  // enums are 4 bytes, so use uint8_t as array type
    [0x02U] = MEDIA_TRANSPORT_APPS,
    [0x03U] = MEDIA_TRANSPORT_APPS,
    [0x04U] = MEDIA_TRANSPORT_APPS,
    [0x05U] = MEDIA_TRANSPORT_APPS,
    [0x06U] = MEDIA_TRANSPORT_APPS,
    [0x07U] = MEDIA_TRANSPORT_APPS,
    [0x10U] = MEDIA_TRANSPORT_BLUETOOTH,
    [0x11U] = MEDIA_TRANSPORT_BLUETOOTH,
    [0x1AU] = MEDIA_TRANSPORT_PANDORA_IPOD,
    [0x1BU] = MEDIA_TRANSPORT_PANDORA_IPOD,
    [0x22U] = MEDIA_TRANSPORT_RADIO,
    [0x23U] = MEDIA_TRANSPORT_RADIO,
    [0x28U] = MEDIA_TRANSPORT_RADIO,
    [0x29U] = MEDIA_TRANSPORT_RADIO,
    [0x2AU] = MEDIA_TRANSPORT_APPS,
    [0x2BU] = MEDIA_TRANSPORT_APPS,
    [0x2CU] = MEDIA_TRANSPORT_APPS,
    [0x2DU] = MEDIA_TRANSPORT_APPS,
    [0x2EU] = MEDIA_TRANSPORT_APPS,
    [0x2FU] = MEDIA_TRANSPORT_APPS,
    [0x3EU] = MEDIA_TRANSPORT_APPS,
    [0x3FU] = MEDIA_TRANSPORT_APPS,
    [0x40U] = MEDIA_TRANSPORT_APPS,
    [0x41U] = MEDIA_TRANSPORT_APPS,
    [0x42U] = MEDIA_TRANSPORT_RADIO,
    [0x43U] = MEDIA_TRANSPORT_RADIO,
    [0x44U] = MEDIA_TRANSPORT_RADIO,
    [0x45U] = MEDIA_TRANSPORT_RADIO,
    [0x46U] = MEDIA_TRANSPORT_RADIO,
    [0x47U] = MEDIA_TRANSPORT_RADIO,
    [0x48U] = MEDIA_TRANSPORT_RADIO,
    [0x49U] = MEDIA_TRANSPORT_RADIO,
    [0x4EU] = MEDIA_TRANSPORT_APPS,
    [0x4FU] = MEDIA_TRANSPORT_APPS,
    [0x50U] = MEDIA_TRANSPORT_APPS,
    [0x51U] = MEDIA_TRANSPORT_APPS,
    [0x52U] = MEDIA_TRANSPORT_APPS,
    [0x53U] = MEDIA_TRANSPORT_APPS,
    [0x5CU] = MEDIA_TRANSPORT_APPS,
    [0x5DU] = MEDIA_TRANSPORT_APPS,
    [0x5EU] = MEDIA_TRANSPORT_APPS,
    [0x5FU] = MEDIA_TRANSPORT_APPS,
    [0x60U] = MEDIA_TRANSPORT_APPS,
    [0x61U] = MEDIA_TRANSPORT_APPS,
    [0x62U] = MEDIA_TRANSPORT_SXM,
    [0x63U] = MEDIA_TRANSPORT_SXM,
    [0x6CU] = MEDIA_TRANSPORT_DAB,
    [0x6DU] = MEDIA_TRANSPORT_DAB,
    [0x74U] = MEDIA_TRANSPORT_APPS,
    [0x75U] = MEDIA_TRANSPORT_APPS,
    [0x7AU] = MEDIA_TRANSPORT_APPS,
    [0x7BU] = MEDIA_TRANSPORT_APPS,
    [0x80U] = MEDIA_TRANSPORT_APPS,
    [0x81U] = MEDIA_TRANSPORT_APPS,
    [0x82U] = MEDIA_TRANSPORT_DMB_TV,
    [0x83U] = MEDIA_TRANSPORT_DMB_TV,
    [0x86U] = MEDIA_TRANSPORT_APPS,
    [0x87U] = MEDIA_TRANSPORT_APPS,
    [0x88U] = MEDIA_TRANSPORT_APPS,
    [0x89U] = MEDIA_TRANSPORT_APPS,
    [0x8AU] = MEDIA_TRANSPORT_DMB_TV,
    [0x8BU] = MEDIA_TRANSPORT_DMB_TV,
    [0x8CU] = MEDIA_TRANSPORT_DMB_TV,
    [0x8DU] = MEDIA_TRANSPORT_DMB_TV,
    [0x90U] = MEDIA_TRANSPORT_APPS,
    [0x91U] = MEDIA_TRANSPORT_APPS,
    [0x92U] = MEDIA_TRANSPORT_APPS,
    [0x93U] = MEDIA_TRANSPORT_APPS,
    [0x94U] = MEDIA_TRANSPORT_APPS,
    [0x95U] = MEDIA_TRANSPORT_APPS,
    [0x9AU] = MEDIA_TRANSPORT_APPS,
    [0x9BU] = MEDIA_TRANSPORT_APPS,
    [0x9CU] = MEDIA_TRANSPORT_APPS,
    [0x9DU] = MEDIA_TRANSPORT_APPS,
    [0x9EU] = MEDIA_TRANSPORT_APPS,
    [0x9FU] = MEDIA_TRANSPORT_APPS,
    [0xAAU] = MEDIA_TRANSPORT_APPS,
    [0xABU] = MEDIA_TRANSPORT_APPS,
    [0xACU] = MEDIA_TRANSPORT_APPS,
    [0xADU] = MEDIA_TRANSPORT_APPS,
    [0xAEU] = MEDIA_TRANSPORT_APPS,
    [0xAFU] = MEDIA_TRANSPORT_APPS,
    [0xB0U] = MEDIA_TRANSPORT_APPS,
    [0xB1U] = MEDIA_TRANSPORT_APPS,
    [0xB8U] = MEDIA_TRANSPORT_APPS,
    [0xB9U] = MEDIA_TRANSPORT_APPS,
    [0xBEU] = MEDIA_TRANSPORT_APPS,
    [0xBFU] = MEDIA_TRANSPORT_APPS,
    [0xC2U] = MEDIA_TRANSPORT_PANDORA_IPOD,
    [0xC3U] = MEDIA_TRANSPORT_PANDORA_IPOD,
    [0xC4U] = MEDIA_TRANSPORT_USB,
    [0xC5U] = MEDIA_TRANSPORT_USB,
    [0xC8U] = MEDIA_TRANSPORT_USB,
    [0xC9U] = MEDIA_TRANSPORT_USB,
    [0xCAU] = MEDIA_TRANSPORT_USB,
    [0xCBU] = MEDIA_TRANSPORT_USB,
    [0xDAU] = MEDIA_TRANSPORT_APPS,
    [0xDBU] = MEDIA_TRANSPORT_APPS,
    [0xDCU] = MEDIA_TRANSPORT_CARPLAY,
    [0xDDU] = MEDIA_TRANSPORT_CARPLAY,
    [0xDEU] = MEDIA_TRANSPORT_ANDROID_AUTO,
    [0xDFU] = MEDIA_TRANSPORT_ANDROID_AUTO,
    [0xE0U] = MEDIA_TRANSPORT_APPS,
    [0xEAU] = MEDIA_TRANSPORT_APPS,
    [0xEBU] = MEDIA_TRANSPORT_APPS,
    [0xECU] = MEDIA_TRANSPORT_APPS,
    [0xEDU] = MEDIA_TRANSPORT_APPS,
    [0xF0U] = MEDIA_TRANSPORT_APPS,
    [0xF1U] = MEDIA_TRANSPORT_APPS,
    [0xF2U] = MEDIA_TRANSPORT_APPS,
    [0xF3U] = MEDIA_TRANSPORT_APPS,
};

_Static_assert(MEDIA_TRANSPORT_COUNT <= UINT8_MAX,
               "media transport family must fit in the lookup table");

typedef struct {
    sm_t sm;
    QueueHandle_t queue;
    isotp_tx_t isotp;
    track_popup_request_t pending_request;
    track_popup_transport_t active_transport;
    bool media_type_owned;
    // fallback type for the current popup, latched when the strategy is chosen
    uint8_t owned_media_type;
    // actual 0x4CE byte 0 used for this popup (reused active type or owned fallback)
    uint8_t active_media_type;
    bool hud_send_enabled;
} track_popup_t;

typedef struct {
    track_popup_request_t request;
    uint8_t trigger_frames_remaining;
    uint8_t trigger_media_type;
    bool strategy_selected;
    int64_t requested_at_us;
    int64_t trigger_forwarded_at_us;
} trigger_ctx_t;

typedef struct {
    popup_send_stage_t stage;
    bool any_succeeded;
    bool cluster_succeeded;
    bool hud_succeeded;
} sending_ctx_t;

static track_popup_t popup;
static trigger_ctx_t trigger_ctx;  // owned by TRIGGER state
static sending_ctx_t sending_ctx;  // owned by SENDING state

// Lock-free delivery status for active wiring verification (zero heap usage)
static _Atomic uint32_t s_popup_next_seq = 0U;
static _Atomic uint32_t s_popup_last_queued_seq = 0U;
static _Atomic uint32_t s_popup_last_done_seq = 0U;
static _Atomic uint8_t s_popup_last_outcome = (uint8_t)TRACK_POPUP_OUTCOME_NONE;
static _Atomic bool s_popup_last_cluster_ack = false;
static _Atomic bool s_popup_last_hud_ack = false;
static _Atomic uint16_t s_popup_last_tx_id = 0U;
static _Atomic uint16_t s_popup_last_fc_id = 0U;

static void record_popup_outcome(uint32_t seq, track_popup_outcome_t outcome,
                                 bool cluster_ack, bool hud_ack,
                                 uint16_t tx_id, uint16_t fc_id) {
    atomic_store_explicit(&s_popup_last_outcome, (uint8_t)outcome, memory_order_relaxed);
    atomic_store_explicit(&s_popup_last_cluster_ack, cluster_ack, memory_order_relaxed);
    atomic_store_explicit(&s_popup_last_hud_ack, hud_ack, memory_order_relaxed);
    atomic_store_explicit(&s_popup_last_tx_id, tx_id, memory_order_relaxed);
    atomic_store_explicit(&s_popup_last_fc_id, fc_id, memory_order_relaxed);
    atomic_store_explicit(&s_popup_last_done_seq, seq, memory_order_release);
}

// Live HUD telemetry observed on M-CAN (0x660 status + 0x661 mode)
static _Atomic int64_t s_hud_660_seen_us = 0;
static _Atomic int64_t s_hud_661_seen_us = 0;
static _Atomic uint8_t s_hud_enable_status = 0U;   // 0x660 D2[1:0]: 0=Off, 1/3=On (live EV6 0x2B -> 3)
static _Atomic uint8_t s_hud_hw_type = 0U;         // 0x660 D3[1:0]: 0=Std, 2=AR-HUD
static _Atomic bool s_hud_av_info_enabled = false; // 0x660 D5[3:2]: 0=Off, 1=On
static _Atomic uint8_t s_hud_mode_status = 0U;     // 0x661 D0[2:0]: 1=Disabled, 2=Std, 3=AR

static const sm_state_t S_IDLE, S_TRIGGER, S_SENDING, S_HOLD, S_DISMISS;

static bool is_call_style(track_popup_style_t style) {
    return style == TRACK_POPUP_STYLE_CALL_INCOMING
        || style == TRACK_POPUP_STYLE_CALL_ACTIVE
        || style == TRACK_POPUP_STYLE_CALL_OUTGOING;
}

static uint8_t call_opstate_byte(track_popup_style_t style) {
    switch (style) {
        case TRACK_POPUP_STYLE_CALL_ACTIVE:   return TRACK_POPUP_CALL_OPSTATE_ACTIVE;
        case TRACK_POPUP_STYLE_CALL_OUTGOING: return TRACK_POPUP_CALL_OPSTATE_OUTGOING;
        case TRACK_POPUP_STYLE_CALL_INCOMING:
        default:                              return TRACK_POPUP_CALL_OPSTATE_INCOMING;
    }
}

_Static_assert(offsetof(track_popup_t, sm) == 0,
               "sm must be the first track_popup_t field");

static track_popup_t *owner(sm_t *sm) {
    return (track_popup_t *)sm;
}

// ********************* UTF-16LE text encoding *********************

static bool is_high_surrogate(utf16_t ch) {
    return ch >= 0xD800U && ch <= 0xDBFFU;
}

static size_t clamp_utf16_units(const utf16_t *units, size_t count,
                                size_t max_units) {
    if (count <= max_units) {
        return count;
    }
    size_t cut = max_units;
    if (cut > 0U && is_high_surrogate(units[cut - 1U])) {
        cut--;
    }
    return cut;
}

static size_t write_utf16le(const utf16_t *units, size_t count, uint8_t *out) {
    for (size_t i = 0U; i < count; i++) {
        out[i * 2U] = (uint8_t)(units[i] & 0xFFU);
        out[i * 2U + 1U] = (uint8_t)(units[i] >> 8U);
    }
    return count * sizeof(utf16_t);
}

// Convert UTF-8 bytes into UTF-16 code units. When allow_truncate is true,
// oversized inputs are cleanly truncated to capacity without splitting a
// UTF-16 surrogate pair.
static bool utf8_slice_to_utf16(const char *utf8, size_t utf8_len,
                                utf16_t *out, size_t capacity,
                                bool allow_truncate, size_t *out_len) {
    if (utf8 == NULL || out == NULL || out_len == NULL || capacity == 0U) {
        return false;
    }
    if (utf8_len == 0U) {
        *out_len = 0U;
        return true;
    }
    size_t needed = utf8_to_utf16((const utf8_t *)utf8, utf8_len, NULL, 0U);
    if (needed == 0U) {
        return false;
    }
    if (!allow_truncate && needed > capacity) {
        return false;
    }
    size_t written = utf8_to_utf16((const utf8_t *)utf8, utf8_len, out, capacity);
    if (written == 0U) {
        return false;
    }
    if (needed > capacity && is_high_surrogate(out[written - 1U])) {
        written--;
    }
    *out_len = written;
    return written > 0U;
}

// Choose the visual Line 1 auto-wrap budget based on live 0x660/0x661 HUD mode
// telemetry. Standard HUD renders a larger top-line font (~13 chars before
// ellipsizing); AR-HUD fits more. Defaults to Standard HUD when unknown so
// single-line popups wrap cleanly onto Line 2 instead of ellipsizing.
static size_t hud_single_line_wrap_limit(void) {
    int64_t now_us = esp_timer_get_time();
    int64_t seen_661 = atomic_load_explicit(&s_hud_661_seen_us, memory_order_relaxed);
    if (seen_661 > 0 && (now_us - seen_661) <= TRACK_POPUP_HUD_FRESHNESS_US) {
        uint8_t mode = atomic_load_explicit(&s_hud_mode_status, memory_order_relaxed);
        if (mode == 3U) {
            return TRACK_POPUP_HUD_AR_LINE1_WRAP_UNITS;
        }
        if (mode == 2U) {
            return TRACK_POPUP_HUD_STD_LINE1_WRAP_UNITS;
        }
    }
    int64_t seen_660 = atomic_load_explicit(&s_hud_660_seen_us, memory_order_relaxed);
    if (seen_660 > 0 && (now_us - seen_660) <= TRACK_POPUP_HUD_FRESHNESS_US) {
        uint8_t hw_type = atomic_load_explicit(&s_hud_hw_type, memory_order_relaxed);
        if (hw_type == 2U) {
            return TRACK_POPUP_HUD_AR_LINE1_WRAP_UNITS;
        }
    }
    return TRACK_POPUP_HUD_STD_LINE1_WRAP_UNITS;
}

// Derive HUD 2-line (title + 32-char subtitle) from a single UTF-16 string
// (prefix + body). Prefers natural semantic separators (": ", " — ", " - ")
// when the left side fits within the active HUD mode's Line 1 wrap budget;
// otherwise word-wraps texts longer than that budget onto Line 2.
static void split_single_line_for_hud(const utf16_t *units, size_t len,
                                      size_t prefix_units,
                                      size_t line1_wrap_limit,
                                      track_popup_request_t *out) {
    if (line1_wrap_limit == 0U || line1_wrap_limit > TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS) {
        line1_wrap_limit = TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS;
    }

    size_t title_len = 0U;
    size_t sub_start = len;
    bool split_found = false;

    size_t scan_limit = len;
    if (scan_limit > line1_wrap_limit) {
        scan_limit = line1_wrap_limit;
    }

    // 1. Check natural semantic separators within line-1 budget
    for (size_t i = prefix_units + 1U; i + 1U < len && i <= scan_limit; i++) {
        size_t sep_end = 0U;
        if (units[i] == 0x003AU && units[i + 1U] == 0x0020U) {
            // ": "
            sep_end = i + 2U;
        } else if (i + 2U < len && units[i] == 0x0020U
                   && (units[i + 1U] == 0x2014U || units[i + 1U] == 0x002DU)
                   && units[i + 2U] == 0x0020U) {
            // " — " or " - "
            sep_end = i + 3U;
        }
        if (sep_end > 0U) {
            while (sep_end < len && units[sep_end] == 0x0020U) {
                sep_end++;
            }
            if (sep_end < len) {
                size_t left = i;
                while (left > prefix_units && units[left - 1U] == 0x0020U) {
                    left--;
                }
                if (left > prefix_units) {
                    title_len = left;
                    sub_start = sep_end;
                    split_found = true;
                    break;
                }
            }
        }
    }

    // 2. Otherwise keep single-line if <= line1_wrap_limit, or word-wrap overflow
    if (!split_found) {
        if (len <= line1_wrap_limit) {
            title_len = len;
            sub_start = len;
        } else {
            size_t wrap = 0U;
            for (size_t i = line1_wrap_limit; i > prefix_units; i--) {
                if (units[i] == 0x0020U) {
                    wrap = i;
                    break;
                }
            }
            if (wrap > prefix_units) {
                size_t left = wrap;
                while (left > prefix_units && units[left - 1U] == 0x0020U) {
                    left--;
                }
                title_len = (left > prefix_units) ? left : wrap;
                sub_start = wrap + 1U;
                while (sub_start < len && units[sub_start] == 0x0020U) {
                    sub_start++;
                }
            } else {
                title_len = clamp_utf16_units(units, len, line1_wrap_limit);
                sub_start = title_len;
            }
        }
    }

    title_len = clamp_utf16_units(units, title_len,
                                  TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS);
    out->hud_title_size = write_utf16le(units, title_len, out->hud_title);

    if (sub_start < len) {
        size_t sub_len = clamp_utf16_units(
            &units[sub_start], len - sub_start,
            TRACK_POPUP_HUD_SUBTITLE_MAX_CODE_UNITS);
        out->hud_subtitle_size = write_utf16le(&units[sub_start], sub_len,
                                               out->hud_subtitle);
    } else {
        out->hud_subtitle_size = 0U;
    }
}

// Convert UTF-8 prefix + title + optional subtitle into:
//   - Cluster single-line unadorned UTF-16LE (up to 50 code units)
//   - 2-line HUD UTF-16LE title (up to 31 code units) + subtitle (up to 32 code units)
// If subtitle is omitted and title contains '\n', splits at the first newline.
static bool encode_popup_text(const char *prefix, const char *title,
                              const char *subtitle, track_popup_request_t *out) {
    if (title == NULL || out == NULL || title[0] == '\0') {
        return false;
    }
    if (prefix == NULL) {
        prefix = "";
    }

    const char *line1 = title;
    size_t line1_len = strlen(title);
    const char *line2 = (subtitle != NULL && subtitle[0] != '\0') ? subtitle : NULL;
    size_t line2_len = (line2 != NULL) ? strlen(line2) : 0U;

    // Allow explicit '\n' split when no separate subtitle was passed
    if (line2 == NULL) {
        const char *nl = strchr(title, '\n');
        if (nl != NULL) {
            size_t l1 = (size_t)(nl - title);
            while (l1 > 0U && (title[l1 - 1U] == '\r' || title[l1 - 1U] == ' ')) {
                l1--;
            }
            const char *l2 = nl + 1;
            while (*l2 == '\r' || *l2 == '\n' || *l2 == ' ') {
                l2++;
            }
            if (l1 > 0U && *l2 != '\0') {
                line1 = title;
                line1_len = l1;
                line2 = l2;
                line2_len = strlen(l2);
            }
        }
    }

    size_t prefix_len = strlen(prefix);
    utf16_t prefix_u16[4];
    size_t prefix_u16_len = 0U;
    if (prefix_len > 0U) {
        if (!utf8_slice_to_utf16(prefix, prefix_len, prefix_u16,
                                 sizeof(prefix_u16) / sizeof(prefix_u16[0]),
                                 false, &prefix_u16_len)) {
            return false;
        }
    }

    if (line2 != NULL && line2_len > 0U) {
        // Explicit 2-line popup:
        //   HUD Line 1 = prefix + line1 (clamped to 31 code units)
        //   HUD Line 2 = line2 (clamped to 32 code units)
        //   Cluster    = prefix + line1 + ": " + line2 (clamped to 50 code units)
        utf16_t l1_u16[TRACK_POPUP_MAX_TEXT_CODE_UNITS];
        size_t l1_u16_len = 0U;
        if (!utf8_slice_to_utf16(line1, line1_len, l1_u16,
                                 TRACK_POPUP_MAX_TEXT_CODE_UNITS,
                                 true, &l1_u16_len)) {
            return false;
        }

        utf16_t l2_u16[TRACK_POPUP_MAX_TEXT_CODE_UNITS];
        size_t l2_u16_len = 0U;
        if (!utf8_slice_to_utf16(line2, line2_len, l2_u16,
                                 TRACK_POPUP_MAX_TEXT_CODE_UNITS,
                                 true, &l2_u16_len)) {
            return false;
        }

        // Compose HUD Line 1 (prefix + l1, max 31 code units)
        utf16_t hud_l1[TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS];
        size_t hud_l1_len = 0U;
        for (size_t i = 0U;
                i < prefix_u16_len && hud_l1_len < TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS;
                i++) {
            hud_l1[hud_l1_len++] = prefix_u16[i];
        }
        size_t rem_l1 = TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS - hud_l1_len;
        size_t copy_l1 = clamp_utf16_units(l1_u16, l1_u16_len, rem_l1);
        for (size_t i = 0U; i < copy_l1; i++) {
            hud_l1[hud_l1_len++] = l1_u16[i];
        }
        out->hud_title_size = write_utf16le(hud_l1, hud_l1_len, out->hud_title);

        // Compose HUD Line 2 (l2, max 32 code units)
        size_t copy_l2 = clamp_utf16_units(l2_u16, l2_u16_len,
                                           TRACK_POPUP_HUD_SUBTITLE_MAX_CODE_UNITS);
        out->hud_subtitle_size = write_utf16le(l2_u16, copy_l2, out->hud_subtitle);

        // Compose Cluster single-line (prefix + l1 + ": " + l2, max 50 code units)
        utf16_t clu[TRACK_POPUP_MAX_TEXT_CODE_UNITS];
        size_t clu_len = 0U;
        for (size_t i = 0U;
                i < prefix_u16_len && clu_len < TRACK_POPUP_MAX_TEXT_CODE_UNITS;
                i++) {
            clu[clu_len++] = prefix_u16[i];
        }
        size_t clu_l1 = clamp_utf16_units(l1_u16, l1_u16_len,
                                          TRACK_POPUP_MAX_TEXT_CODE_UNITS - clu_len);
        for (size_t i = 0U; i < clu_l1; i++) {
            clu[clu_len++] = l1_u16[i];
        }
        if (clu_len + 2U < TRACK_POPUP_MAX_TEXT_CODE_UNITS) {
            clu[clu_len++] = 0x003AU;  // ':'
            clu[clu_len++] = 0x0020U;  // ' '
            size_t clu_l2 = clamp_utf16_units(
                l2_u16, l2_u16_len, TRACK_POPUP_MAX_TEXT_CODE_UNITS - clu_len);
            for (size_t i = 0U; i < clu_l2; i++) {
                clu[clu_len++] = l2_u16[i];
            }
        }
        out->size = write_utf16le(clu, clu_len, out->data);
        return out->size > 0U;
    }

    // Single-line popup: strictly reject > 50 UTF-16 code units for Cluster
    // (preserving existing API contract), and auto-split / word-wrap for HUD.
    utf16_t body_u16[TRACK_POPUP_MAX_TEXT_CODE_UNITS];
    size_t body_u16_len = 0U;
    if (prefix_u16_len >= TRACK_POPUP_MAX_TEXT_CODE_UNITS) {
        return false;
    }
    if (!utf8_slice_to_utf16(line1, line1_len, body_u16,
                             TRACK_POPUP_MAX_TEXT_CODE_UNITS - prefix_u16_len,
                             false, &body_u16_len)) {
        return false;
    }

    utf16_t full_u16[TRACK_POPUP_MAX_TEXT_CODE_UNITS];
    size_t full_len = 0U;
    for (size_t i = 0U; i < prefix_u16_len; i++) {
        full_u16[full_len++] = prefix_u16[i];
    }
    for (size_t i = 0U; i < body_u16_len; i++) {
        full_u16[full_len++] = body_u16[i];
    }

    out->size = write_utf16le(full_u16, full_len, out->data);
    split_single_line_for_hud(full_u16, full_len, prefix_u16_len,
                              hud_single_line_wrap_limit(), out);
    return out->size > 0U;
}

// Convert UTF-8 prefix + title + optional subtitle into Handsfree Call Popup
// UTF-16LE buffers (no BOM, up to 64 code units per line):
//   - out->data / out->size: Caller Name (Line 1, Cluster 0x6DD + HUD 0x66E)
//   - out->hud_subtitle / out->hud_subtitle_size: Caller Number (Line 2,
//     Cluster 0x6DE + HUD 0x66D); 2-byte null clear when empty.
static bool encode_call_popup_text(const char *prefix, const char *title,
                                   const char *subtitle,
                                   track_popup_request_t *out) {
    if (title == NULL || out == NULL || title[0] == '\0') {
        return false;
    }
    if (prefix == NULL) {
        prefix = "";
    }

    const char *line1 = title;
    size_t line1_len = strlen(title);
    const char *line2 = (subtitle != NULL && subtitle[0] != '\0') ? subtitle : NULL;
    size_t line2_len = (line2 != NULL) ? strlen(line2) : 0U;

    if (line2 == NULL) {
        const char *nl = strchr(title, '\n');
        if (nl != NULL) {
            size_t l1 = (size_t)(nl - title);
            while (l1 > 0U && (title[l1 - 1U] == '\r' || title[l1 - 1U] == ' ')) {
                l1--;
            }
            const char *l2 = nl + 1;
            while (*l2 == '\r' || *l2 == '\n' || *l2 == ' ') {
                l2++;
            }
            if (l1 > 0U && *l2 != '\0') {
                line1 = title;
                line1_len = l1;
                line2 = l2;
                line2_len = strlen(l2);
            }
        }
    }

    size_t prefix_len = strlen(prefix);
    utf16_t prefix_u16[4];
    size_t prefix_u16_len = 0U;
    if (prefix_len > 0U) {
        if (!utf8_slice_to_utf16(prefix, prefix_len, prefix_u16,
                                 sizeof(prefix_u16) / sizeof(prefix_u16[0]),
                                 false, &prefix_u16_len)) {
            return false;
        }
    }

    utf16_t l1_u16[TRACK_POPUP_CALL_MAX_CODE_UNITS];
    size_t l1_u16_len = 0U;
    if (!utf8_slice_to_utf16(line1, line1_len, l1_u16,
                             TRACK_POPUP_CALL_MAX_CODE_UNITS,
                             true, &l1_u16_len)) {
        return false;
    }

    utf16_t full_l1[TRACK_POPUP_CALL_MAX_CODE_UNITS];
    size_t full_l1_len = 0U;
    for (size_t i = 0U;
            i < prefix_u16_len && full_l1_len < TRACK_POPUP_CALL_MAX_CODE_UNITS;
            i++) {
        full_l1[full_l1_len++] = prefix_u16[i];
    }
    size_t copy_l1 = clamp_utf16_units(
        l1_u16, l1_u16_len, TRACK_POPUP_CALL_MAX_CODE_UNITS - full_l1_len);
    for (size_t i = 0U; i < copy_l1; i++) {
        full_l1[full_l1_len++] = l1_u16[i];
    }
    out->size = write_utf16le(full_l1, full_l1_len, out->data);
    if (out->size == 0U) {
        return false;
    }

    if (line2 != NULL && line2_len > 0U) {
        utf16_t l2_u16[TRACK_POPUP_CALL_MAX_CODE_UNITS];
        size_t l2_u16_len = 0U;
        if (utf8_slice_to_utf16(line2, line2_len, l2_u16,
                                TRACK_POPUP_CALL_MAX_CODE_UNITS,
                                true, &l2_u16_len) && l2_u16_len > 0U) {
            out->hud_subtitle_size = write_utf16le(l2_u16, l2_u16_len,
                                                   out->hud_subtitle);
        } else {
            out->hud_subtitle[0] = 0x00U;
            out->hud_subtitle[1] = 0x00U;
            out->hud_subtitle_size = 2U;
        }
    } else {
        // Send 2-byte UTF-16LE null clear so stale Line 2 text does not persist
        out->hud_subtitle[0] = 0x00U;
        out->hud_subtitle[1] = 0x00U;
        out->hud_subtitle_size = 2U;
    }

    out->hud_title_size = 0U;
    return true;
}

// ********************* shared state helpers *********************

static const char *result_name(isotp_tx_result_t result) {
    switch (result) {
        case ISOTP_TX_RESULT_SUCCESS: return "success";
        case ISOTP_TX_RESULT_TIMEOUT: return "timeout";
        case ISOTP_TX_RESULT_OVERFLOW: return "receiver overflow";
        case ISOTP_TX_RESULT_PROTOCOL_ERROR: return "protocol error";
        case ISOTP_TX_RESULT_SEND_ERROR: return "CAN send error";
        default: return "unknown";
    }
}

static bool is_media_off_type(uint8_t media_type) {
    uint8_t base = (uint8_t)(media_type & 0xFEU);
    return base == TRACK_POPUP_MEDIA_OFF_TYPE
        || base == TRACK_POPUP_MEDIA_POWEROFF_TYPE;
}

static bool transport_for_media_type(uint8_t media_type,
                                     track_popup_transport_t *transport) {
    uint8_t family = media_transport_map[media_type];
    if (family == MEDIA_TRANSPORT_UNKNOWN) {
        return false;
    }
    *transport = media_transports[family];
    return true;
}

static bool hud_is_enabled_at(int64_t now_us) {
    int64_t seen_660 = atomic_load_explicit(&s_hud_660_seen_us, memory_order_relaxed);
    int64_t seen_661 = atomic_load_explicit(&s_hud_661_seen_us, memory_order_relaxed);
    bool has_660 = seen_660 > 0 && (now_us - seen_660) <= TRACK_POPUP_HUD_FRESHNESS_US;
    bool has_661 = seen_661 > 0 && (now_us - seen_661) <= TRACK_POPUP_HUD_FRESHNESS_US;
    if (!has_660 && !has_661) {
        return false;
    }
    if (has_661) {
        uint8_t mode = atomic_load_explicit(&s_hud_mode_status, memory_order_relaxed);
        // 1 = Disabled, 2 = Standard, 3 = Augmented Reality (AR)
        return mode == 2U || mode == 3U;
    }
    uint8_t en = atomic_load_explicit(&s_hud_enable_status, memory_order_relaxed);
    if (en != 1U && en != 3U) {
        return false;
    }
    return true;
}

static bool hud_is_av_available_at(int64_t now_us) {
    if (!hud_is_enabled_at(now_us)) {
        return false;
    }
    int64_t seen_660 = atomic_load_explicit(&s_hud_660_seen_us, memory_order_relaxed);
    bool has_660 = seen_660 > 0 && (now_us - seen_660) <= TRACK_POPUP_HUD_FRESHNESS_US;
    if (has_660 && !atomic_load_explicit(&s_hud_av_info_enabled, memory_order_relaxed)) {
        return false;
    }
    return true;
}

static bool is_media_frame(const twai_message_t *msg, can_bus_t fwd_bus) {
    return fwd_bus == TRACK_POPUP_TARGET_BUS
        && msg->identifier == TRACK_POPUP_MEDIA_FRAME_ID
        && msg->data_length_code >= 2U;
}

static bool is_owned_tx_id(const track_popup_t *service, uint32_t can_id) {
    if (is_call_style(service->pending_request.style)) {
        return can_id == TRACK_POPUP_CALL_CLU_NAME_TX_ID
            || can_id == TRACK_POPUP_CALL_CLU_NUM_TX_ID
            || can_id == TRACK_POPUP_CALL_HUD_NAME_TX_ID
            || can_id == TRACK_POPUP_CALL_HUD_NUM_TX_ID;
    }
    return can_id == service->active_transport.tx_id
        || (service->active_transport.hud_tx_id != 0U
            && can_id == service->active_transport.hud_tx_id)
        || can_id == TRACK_POPUP_HUD_2LINE_TX_ID
        || can_id == TRACK_POPUP_HUD_FOLDER_TX_ID;
}

static bool is_owned_fc_id(const track_popup_t *service, uint32_t can_id) {
    if (is_call_style(service->pending_request.style)) {
        return can_id == TRACK_POPUP_CALL_CLU_NAME_FC_ID
            || can_id == TRACK_POPUP_CALL_CLU_NUM_FC_ID
            || can_id == TRACK_POPUP_CALL_HUD_NAME_FC_ID
            || can_id == TRACK_POPUP_CALL_HUD_NUM_FC_ID;
    }
    return can_id == service->active_transport.flow_control_id
        || (service->active_transport.hud_flow_control_id != 0U
            && can_id == service->active_transport.hud_flow_control_id)
        || can_id == TRACK_POPUP_HUD_2LINE_FC_ID;
}

static void set_active_transport(track_popup_t *service,
                                 const track_popup_transport_t *transport) {
    // Strategy selection happens before the ISO-TP transfer starts,
    // while its worker is idle.
    service->active_transport = *transport;
    service->isotp.config.tx_id = transport->tx_id;
    service->isotp.config.flow_control_id = transport->flow_control_id;
}

static void select_fallback_strategy(track_popup_t *service) {
    const track_popup_transport_t fallback = media_transports[MEDIA_TRANSPORT_APPS];
    set_active_transport(service, &fallback);
    service->media_type_owned = true;
    service->owned_media_type = TRACK_POPUP_FALLBACK_MEDIA_TYPE;
    service->active_media_type = service->owned_media_type;
    trigger_ctx.strategy_selected = true;
    ESP_LOGI(TAG, "fallback media type 0x%02X (OpState=0x%02X) with CLU 0x%03X/0x%03X, HUD 0x%03X/0x%03X",
             service->owned_media_type, (unsigned)(service->owned_media_type >> 1U),
             fallback.tx_id, fallback.flow_control_id,
             fallback.hud_tx_id, fallback.hud_flow_control_id);
}

static bool select_active_media_strategy(track_popup_t *service,
                                         uint8_t media_type) {
    track_popup_transport_t transport;
    if (is_media_off_type(media_type)
            || !transport_for_media_type(media_type, &transport)) {
        return false;
    }
    set_active_transport(service, &transport);
    service->media_type_owned = false;
    service->active_media_type = media_type;
    trigger_ctx.strategy_selected = true;
    ESP_LOGI(TAG, "reusing media type 0x%02X (OpState=0x%02X) with CLU 0x%03X/0x%03X, HUD 0x%03X/0x%03X",
             media_type, (unsigned)(media_type >> 1U),
             transport.tx_id, transport.flow_control_id,
             transport.hud_tx_id, transport.hud_flow_control_id);
    return true;
}

static fwd_result_t pin_media_type(track_popup_t *service,
                                   twai_message_t *msg, can_bus_t fwd_bus) {
    if (!service->media_type_owned
            || !is_media_frame(msg, fwd_bus)) {
        return FWD_PASSTHROUGH;
    }
    msg->data[0] = service->owned_media_type;
    return FWD_MODIFIED;
}

// ********************* idle state *********************

static uint8_t s_last_media_type = TRACK_POPUP_FALLBACK_MEDIA_TYPE;
static int64_t s_last_media_seen_us = 0;

static void idle_enter(sm_t *sm) {
    // Media-type ownership is scoped to one popup attempt. Release it after
    // the display hold finishes or any setup/transfer failure returns here.
    owner(sm)->media_type_owned = false;
}

static void idle_tick(sm_t *sm) {
    track_popup_t *service = owner(sm);
    if (xQueueReceive(service->queue, &service->pending_request, 0) == pdTRUE) {
        if (!beep_play(service->pending_request.beep_count)) {
            ESP_LOGW(TAG, "could not queue popup beeps");
        }
        sm_transition(sm, &S_TRIGGER);
    }
}

// ********************* trigger state *********************

static void trigger_enter(sm_t *sm) {
    track_popup_t *service = owner(sm);
    trigger_ctx.request = service->pending_request;
    trigger_ctx.requested_at_us = sm_now(sm);

    if (is_call_style(service->pending_request.style)) {
        const track_popup_transport_t call_transport = {
            .tx_id = TRACK_POPUP_CALL_CLU_NAME_TX_ID,
            .flow_control_id = TRACK_POPUP_CALL_CLU_NAME_FC_ID,
            .hud_tx_id = TRACK_POPUP_CALL_HUD_NAME_TX_ID,
            .hud_flow_control_id = TRACK_POPUP_CALL_HUD_NAME_FC_ID,
            .supports_hud_2line = false,
        };
        uint8_t op_byte = call_opstate_byte(service->pending_request.style);
        set_active_transport(service, &call_transport);
        service->media_type_owned = true;
        service->owned_media_type = op_byte;
        service->active_media_type = op_byte;
        trigger_ctx.trigger_media_type = op_byte;
        trigger_ctx.strategy_selected = true;
        trigger_ctx.trigger_frames_remaining = 1U;

        if (!can_is_mitm_bridge_active()) {
            ESP_LOGW(TAG, "Call popup (0x4CE B0=0x%02X) requires inline MITM; sending best-effort injection",
                     op_byte);
            twai_message_t inj = {
                .identifier = TRACK_POPUP_MEDIA_FRAME_ID,
                .data_length_code = 8,
                .data = { op_byte, 0x00U, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 }
            };
            can_send(TRACK_POPUP_TARGET_BUS, &inj, 1);
            trigger_ctx.trigger_frames_remaining = 0U;
            trigger_ctx.trigger_forwarded_at_us = sm_now(sm);
        } else {
            ESP_LOGI(TAG, "Arming call popup modal (0x4CE B0=0x%02X, CLU 0x6DD/0x6DE, HUD 0x66E/0x66D)",
                     op_byte);
        }
        return;
    }

    trigger_ctx.trigger_frames_remaining = TRACK_POPUP_TRIGGER_FRAME_COUNT;

    // In MITM bridge mode, defer strategy selection and 0x4CE pulsing to
    // trigger_fwd() on the head unit's bridged 0x4CE frames so we reuse the
    // active media source cleanly (and only pin Apps 0x02 when media is off).
    // In parallel/single-bus mode (no MITM bridge), actively inject 0x4CE.
    if (!can_is_mitm_bridge_active()) {
        if (s_last_media_seen_us > 0
                && (sm_now(sm) - s_last_media_seen_us <= 10000000LL)
                && select_active_media_strategy(service, s_last_media_type)) {
            // Active media strategy selected
        } else {
            select_fallback_strategy(service);
        }

        uint8_t mtype = service->active_media_type;
        trigger_ctx.trigger_media_type = mtype;

        twai_message_t inj = {
            .identifier = TRACK_POPUP_MEDIA_FRAME_ID,
            .data_length_code = 8,
            .data = { mtype, 0x11U, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 }
        };
        can_send(TRACK_POPUP_TARGET_BUS, &inj, 1);
        trigger_ctx.trigger_frames_remaining =
            (TRACK_POPUP_TRIGGER_FRAME_COUNT > 0U) ? (TRACK_POPUP_TRIGGER_FRAME_COUNT - 1U) : 0U;
        if (trigger_ctx.trigger_frames_remaining == 0U) {
            trigger_ctx.trigger_forwarded_at_us = sm_now(sm);
        }
        ESP_LOGI(TAG, "Sent 0x4CE trigger injection (media=0x%02X)", mtype);
    }
}

static void trigger_tick(sm_t *sm) {
    track_popup_t *service = owner(sm);
    bool call_mode = is_call_style(service->pending_request.style);
    if (!call_mode && !can_is_mitm_bridge_active() && trigger_ctx.trigger_frames_remaining > 0U) {
        twai_message_t inj = {
            .identifier = TRACK_POPUP_MEDIA_FRAME_ID,
            .data_length_code = 8,
            .data = { trigger_ctx.trigger_media_type, 0x11U, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 }
        };
        can_send(TRACK_POPUP_TARGET_BUS, &inj, 1);
        trigger_ctx.trigger_frames_remaining--;
        if (trigger_ctx.trigger_frames_remaining == 0U) {
            trigger_ctx.trigger_forwarded_at_us = sm_now(sm);
        }
        return;
    }
    int64_t settle_us = call_mode ? TRACK_POPUP_CALL_TRIGGER_SETTLE_US
                                  : (int64_t)TRACK_POPUP_TRIGGER_SETTLE_US;
    if (trigger_ctx.strategy_selected
            && trigger_ctx.trigger_frames_remaining == 0U
            && sm_now(sm) - trigger_ctx.trigger_forwarded_at_us >= settle_us) {
        service->hud_send_enabled = call_mode
            ? hud_is_enabled_at(sm_now(sm))
            : hud_is_av_available_at(sm_now(sm));
        sm_transition(sm, &S_SENDING);
    } else if (sm_now(sm) - trigger_ctx.requested_at_us
                    >= TRACK_POPUP_TRIGGER_TIMEOUT_US) {
        ESP_LOGW(TAG, "timed out waiting for 0x4CE trigger frames");
        record_popup_outcome(service->pending_request.seq,
                             TRACK_POPUP_OUTCOME_TRIGGER_TIMEOUT,
                             false, false,
                             service->active_transport.tx_id,
                             service->active_transport.flow_control_id);
        sm_transition(sm, &S_IDLE);
    }
}

static fwd_result_t trigger_fwd(sm_t *sm, twai_message_t *msg,
                                can_bus_t fwd_bus) {
    track_popup_t *service = owner(sm);
    if (is_media_frame(msg, fwd_bus)) {
        if (is_call_style(service->pending_request.style)) {
            fwd_result_t res = pin_media_type(service, msg, fwd_bus);
            if (trigger_ctx.trigger_frames_remaining > 0U) {
                trigger_ctx.trigger_frames_remaining = 0U;
                trigger_ctx.trigger_forwarded_at_us = sm_now(sm);
            }
            return res;
        }

        if (!trigger_ctx.strategy_selected
                && !select_active_media_strategy(service, msg->data[0])) {
            select_fallback_strategy(service);
        }

        bool modified = pin_media_type(service, msg, fwd_bus) == FWD_MODIFIED;
        if (trigger_ctx.trigger_frames_remaining > 0U) {
            msg->data[1] = 0x11U;
            trigger_ctx.trigger_frames_remaining--;
            modified = true;
            if (trigger_ctx.trigger_frames_remaining == 0U) {
                trigger_ctx.trigger_forwarded_at_us = sm_now(sm);
            }
        }
        return modified ? FWD_MODIFIED : FWD_PASSTHROUGH;
    }
    if (trigger_ctx.strategy_selected
            && fwd_bus == TRACK_POPUP_TARGET_BUS
            && is_owned_tx_id(service, msg->identifier)) {
        return FWD_BLOCK;
    }
    return FWD_PASSTHROUGH;
}

// ********************* sending state *********************

static void popup_owned_rx(sm_t *sm, const twai_message_t *msg, can_bus_t rx_bus) {
    (void)rx_bus;
    if (can_is_mitm_bridge_active()) {
        // MITM bridge modifies 0x4CE in place via popup_owned_fwd -> pin_media_type
        return;
    }
    track_popup_t *service = owner(sm);
    if (service->media_type_owned
            && msg->identifier == TRACK_POPUP_MEDIA_FRAME_ID
            && msg->data_length_code >= 2U) {
        twai_message_t inj = *msg;
        inj.extd = 0;
        inj.rtr = 0;
        inj.data[0] = service->owned_media_type;
        can_send(TRACK_POPUP_TARGET_BUS, &inj, pdMS_TO_TICKS(10));
    }
}

static bool start_hud_2line_transfer(track_popup_t *service) {
    const track_popup_request_t *req = &service->pending_request;
    uint8_t payload[TRACK_POPUP_HUD_2LINE_PAYLOAD_BYTES];
    memset(payload, 0, sizeof(payload));
    payload[0] = (uint8_t)(service->active_media_type >> 1U);  // CLUSTER.OPSTATE
    if (req->hud_title_size > 0U) {
        size_t n = req->hud_title_size <= TRACK_POPUP_HUD_TITLE_BYTES
            ? req->hud_title_size : TRACK_POPUP_HUD_TITLE_BYTES;
        memcpy(&payload[1], req->hud_title, n);
    }
    if (req->hud_subtitle_size > 0U) {
        size_t n = req->hud_subtitle_size <= TRACK_POPUP_HUD_SUBTITLE_BYTES
            ? req->hud_subtitle_size : TRACK_POPUP_HUD_SUBTITLE_BYTES;
        memcpy(&payload[64], req->hud_subtitle, n);
    }

    service->isotp.config.bus = TRACK_POPUP_TARGET_BUS;
    service->isotp.config.tx_id = TRACK_POPUP_HUD_2LINE_TX_ID;
    service->isotp.config.flow_control_id = TRACK_POPUP_HUD_2LINE_FC_ID;
    service->isotp.config.flow_control_timeout_us =
        TRACK_POPUP_HUD_ISOTP_FLOW_CONTROL_TIMEOUT_US;
    return isotp_tx_start(&service->isotp, payload, sizeof(payload));
}

static bool start_cluster_transfer(track_popup_t *service) {
    const track_popup_request_t *req = &service->pending_request;
    service->isotp.config.bus = TRACK_POPUP_TARGET_BUS;
    service->isotp.config.tx_id = service->active_transport.tx_id;
    service->isotp.config.flow_control_id =
        service->active_transport.flow_control_id;
    service->isotp.config.flow_control_timeout_us =
        TRACK_POPUP_ISOTP_FLOW_CONTROL_TIMEOUT_US;
    return isotp_tx_start(&service->isotp, req->data, req->size);
}

static bool start_hud_mirror_transfer(track_popup_t *service) {
    const track_popup_request_t *req = &service->pending_request;
    service->isotp.config.bus = TRACK_POPUP_TARGET_BUS;
    service->isotp.config.tx_id = service->active_transport.hud_tx_id;
    service->isotp.config.flow_control_id =
        service->active_transport.hud_flow_control_id;
    service->isotp.config.flow_control_timeout_us =
        TRACK_POPUP_HUD_ISOTP_FLOW_CONTROL_TIMEOUT_US;
    return isotp_tx_start(&service->isotp, req->data, req->size);
}

static bool start_call_isotp_transfer(track_popup_t *service,
                                      uint16_t tx_id, uint16_t fc_id,
                                      const uint8_t *payload, size_t len,
                                      uint32_t fc_timeout_us) {
    service->isotp.config.bus = TRACK_POPUP_TARGET_BUS;
    service->isotp.config.tx_id = tx_id;
    service->isotp.config.flow_control_id = fc_id;
    service->isotp.config.flow_control_timeout_us = fc_timeout_us;
    return isotp_tx_start(&service->isotp, payload, len);
}

static void finish_sending(sm_t *sm) {
    track_popup_t *service = owner(sm);
    record_popup_outcome(
        service->pending_request.seq,
        sending_ctx.any_succeeded ? TRACK_POPUP_OUTCOME_ACK
                                  : TRACK_POPUP_OUTCOME_ISOTP_FAILED,
        sending_ctx.cluster_succeeded,
        sending_ctx.hud_succeeded,
        service->active_transport.tx_id,
        service->active_transport.flow_control_id);
    if (sending_ctx.any_succeeded) {
        sm_transition(sm, &S_HOLD);
    } else if (is_call_style(service->pending_request.style)) {
        sm_transition(sm, &S_DISMISS);
    } else {
        sm_transition(sm, &S_IDLE);
    }
}

static void advance_send_stage(sm_t *sm) {
    track_popup_t *service = owner(sm);
    const track_popup_request_t *req = &service->pending_request;

    if (is_call_style(req->style)) {
        // Handsfree Call Popup order:
        //   Cluster Name (0x6DD) -> Cluster Number (0x6DE)
        //   -> HUD Name (0x66E) -> HUD Number (0x66D)
        if (sending_ctx.stage == SEND_STAGE_NONE) {
            sending_ctx.stage = SEND_STAGE_CALL_CLU_NAME;
            if (start_call_isotp_transfer(service,
                                          TRACK_POPUP_CALL_CLU_NAME_TX_ID,
                                          TRACK_POPUP_CALL_CLU_NAME_FC_ID,
                                          req->data, req->size,
                                          TRACK_POPUP_ISOTP_FLOW_CONTROL_TIMEOUT_US)) {
                return;
            }
            ESP_LOGW(TAG, "Call Cluster Name ISO-TP (0x6DD) busy");
        }
        if (sending_ctx.stage == SEND_STAGE_CALL_CLU_NAME) {
            sending_ctx.stage = SEND_STAGE_CALL_CLU_NUM;
            if (req->hud_subtitle_size > 0U &&
                    start_call_isotp_transfer(service,
                                              TRACK_POPUP_CALL_CLU_NUM_TX_ID,
                                              TRACK_POPUP_CALL_CLU_NUM_FC_ID,
                                              req->hud_subtitle, req->hud_subtitle_size,
                                              TRACK_POPUP_ISOTP_FLOW_CONTROL_TIMEOUT_US)) {
                return;
            }
        }
        if (sending_ctx.stage == SEND_STAGE_CALL_CLU_NUM) {
            if (service->hud_send_enabled) {
                sending_ctx.stage = SEND_STAGE_CALL_HUD_NAME;
                if (start_call_isotp_transfer(service,
                                              TRACK_POPUP_CALL_HUD_NAME_TX_ID,
                                              TRACK_POPUP_CALL_HUD_NAME_FC_ID,
                                              req->data, req->size,
                                              TRACK_POPUP_HUD_ISOTP_FLOW_CONTROL_TIMEOUT_US)) {
                    return;
                }
                ESP_LOGW(TAG, "Call HUD Name ISO-TP (0x66E) busy");
            } else {
                finish_sending(sm);
                return;
            }
        }
        if (sending_ctx.stage == SEND_STAGE_CALL_HUD_NAME) {
            sending_ctx.stage = SEND_STAGE_CALL_HUD_NUM;
            if (req->hud_subtitle_size > 0U &&
                    start_call_isotp_transfer(service,
                                              TRACK_POPUP_CALL_HUD_NUM_TX_ID,
                                              TRACK_POPUP_CALL_HUD_NUM_FC_ID,
                                              req->hud_subtitle, req->hud_subtitle_size,
                                              TRACK_POPUP_HUD_ISOTP_FLOW_CONTROL_TIMEOUT_US)) {
                return;
            }
        }
        finish_sending(sm);
        return;
    }

    // OEM order: 2-line HUD (0x684) -> Cluster single-line -> mirrored HUD single-line
    if (sending_ctx.stage == SEND_STAGE_NONE) {
        if (service->hud_send_enabled && service->active_transport.supports_hud_2line) {
            sending_ctx.stage = SEND_STAGE_HUD_2LINE;
            if (start_hud_2line_transfer(service)) {
                return;
            }
            ESP_LOGW(TAG, "2-line HUD ISO-TP (0x684) busy, skipping to cluster");
        }
        sending_ctx.stage = SEND_STAGE_CLUSTER;
        if (start_cluster_transfer(service)) {
            return;
        }
        ESP_LOGW(TAG, "Cluster ISO-TP (0x%03X) busy", service->active_transport.tx_id);
        finish_sending(sm);
        return;
    }

    if (sending_ctx.stage == SEND_STAGE_HUD_2LINE) {
        sending_ctx.stage = SEND_STAGE_CLUSTER;
        if (start_cluster_transfer(service)) {
            return;
        }
        ESP_LOGW(TAG, "Cluster ISO-TP (0x%03X) busy", service->active_transport.tx_id);
        finish_sending(sm);
        return;
    }

    if (sending_ctx.stage == SEND_STAGE_CLUSTER) {
        if (service->hud_send_enabled && service->active_transport.hud_tx_id != 0U) {
            sending_ctx.stage = SEND_STAGE_HUD_MIRROR;
            if (start_hud_mirror_transfer(service)) {
                return;
            }
            ESP_LOGW(TAG, "Mirrored HUD ISO-TP (0x%03X) busy",
                     service->active_transport.hud_tx_id);
        }
        finish_sending(sm);
        return;
    }

    finish_sending(sm);
}

static void sending_enter(sm_t *sm) {
    advance_send_stage(sm);
}

static void sending_tick(sm_t *sm) {
    track_popup_t *service = owner(sm);
    if (isotp_tx_busy(&service->isotp)) {
        return;
    }

    isotp_tx_result_t result = isotp_tx_result(&service->isotp);
    if (result == ISOTP_TX_RESULT_SUCCESS) {
        sending_ctx.any_succeeded = true;
        if (sending_ctx.stage == SEND_STAGE_HUD_2LINE) {
            sending_ctx.hud_succeeded = true;
            ESP_LOGI(TAG, "2-line HUD ISO-TP (0x684) transfer complete (OpState=0x%02X)",
                     (unsigned)(service->active_media_type >> 1U));
        } else if (sending_ctx.stage == SEND_STAGE_CLUSTER) {
            sending_ctx.cluster_succeeded = true;
            ESP_LOGI(TAG, "Cluster ISO-TP (0x%03X) transfer complete",
                     service->active_transport.tx_id);
        } else if (sending_ctx.stage == SEND_STAGE_HUD_MIRROR) {
            sending_ctx.hud_succeeded = true;
            ESP_LOGI(TAG, "Mirrored HUD ISO-TP (0x%03X) transfer complete",
                     service->active_transport.hud_tx_id);
        } else if (sending_ctx.stage == SEND_STAGE_CALL_CLU_NAME) {
            sending_ctx.cluster_succeeded = true;
            ESP_LOGI(TAG, "Call Cluster Name ISO-TP (0x6DD) transfer complete");
        } else if (sending_ctx.stage == SEND_STAGE_CALL_CLU_NUM) {
            sending_ctx.cluster_succeeded = true;
            ESP_LOGI(TAG, "Call Cluster Number ISO-TP (0x6DE) transfer complete");
        } else if (sending_ctx.stage == SEND_STAGE_CALL_HUD_NAME) {
            sending_ctx.hud_succeeded = true;
            ESP_LOGI(TAG, "Call HUD Name ISO-TP (0x66E) transfer complete");
        } else if (sending_ctx.stage == SEND_STAGE_CALL_HUD_NUM) {
            sending_ctx.hud_succeeded = true;
            ESP_LOGI(TAG, "Call HUD Number ISO-TP (0x66D) transfer complete");
        }
    } else {
        if (sending_ctx.stage == SEND_STAGE_HUD_2LINE) {
            ESP_LOGW(TAG, "2-line HUD ISO-TP (0x684) failed: %s (continuing to cluster)",
                     result_name(result));
        } else if (sending_ctx.stage == SEND_STAGE_CLUSTER) {
            ESP_LOGW(TAG, "Cluster ISO-TP (0x%03X) failed: %s",
                     service->active_transport.tx_id, result_name(result));
        } else if (sending_ctx.stage == SEND_STAGE_HUD_MIRROR) {
            ESP_LOGW(TAG, "Mirrored HUD ISO-TP (0x%03X) failed: %s",
                     service->active_transport.hud_tx_id, result_name(result));
        } else if (sending_ctx.stage == SEND_STAGE_CALL_CLU_NAME) {
            ESP_LOGW(TAG, "Call Cluster Name ISO-TP (0x6DD) failed: %s", result_name(result));
        } else if (sending_ctx.stage == SEND_STAGE_CALL_CLU_NUM) {
            ESP_LOGW(TAG, "Call Cluster Number ISO-TP (0x6DE) failed: %s", result_name(result));
        } else if (sending_ctx.stage == SEND_STAGE_CALL_HUD_NAME) {
            ESP_LOGW(TAG, "Call HUD Name ISO-TP (0x66E) failed: %s", result_name(result));
        } else if (sending_ctx.stage == SEND_STAGE_CALL_HUD_NUM) {
            ESP_LOGW(TAG, "Call HUD Number ISO-TP (0x66D) failed: %s", result_name(result));
        }
    }

    advance_send_stage(sm);
}

static void sending_rx(sm_t *sm, const twai_message_t *msg, can_bus_t rx_bus) {
    popup_owned_rx(sm, msg, rx_bus);
    isotp_tx_rx(&owner(sm)->isotp, msg, rx_bus);
}

static fwd_result_t popup_owned_fwd(sm_t *sm, twai_message_t *msg,
                                    can_bus_t fwd_bus) {
    track_popup_t *service = owner(sm);
    fwd_result_t media_result = pin_media_type(service, msg, fwd_bus);
    if (media_result != FWD_PASSTHROUGH) {
        return media_result;
    }

    // Our injected frames bypass the bridge hook. Suppress competing head-unit
    // text (Cluster, mirrored HUD, and 2-line HUD 0x684/0x686) and receiver FC
    // responses while this request owns the channels.
    if (fwd_bus == TRACK_POPUP_TARGET_BUS && is_owned_tx_id(service, msg->identifier)) {
        return FWD_BLOCK;
    }
    if (fwd_bus == TRACK_POPUP_SOURCE_BUS && is_owned_fc_id(service, msg->identifier)) {
        return FWD_BLOCK;
    }
    return FWD_PASSTHROUGH;
}

// ********************* display hold state *********************

static void hold_tick(sm_t *sm) {
    track_popup_t *service = owner(sm);
    int64_t hold_us = (service->pending_request.hold_ms > 0U)
        ? ((int64_t)service->pending_request.hold_ms * 1000LL)
        : TRACK_POPUP_DISPLAY_HOLD_US;
    if (sm_time_in_us(sm, &S_HOLD) >= hold_us) {
        if (is_call_style(service->pending_request.style)) {
            sm_transition(sm, &S_DISMISS);
            return;
        }
        if (!can_is_mitm_bridge_active()) {
            uint8_t mtype = service->active_media_type;
            twai_message_t dis = {
                .identifier = TRACK_POPUP_MEDIA_FRAME_ID,
                .data_length_code = 8,
                .data = { mtype, 0x00U, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 }
            };
            can_send(TRACK_POPUP_TARGET_BUS, &dis, pdMS_TO_TICKS(10));
        }
        sm_transition(sm, &S_IDLE);
    }
}

static void hold_rx(sm_t *sm, const twai_message_t *msg, can_bus_t rx_bus) {
    popup_owned_rx(sm, msg, rx_bus);
}

// ********************* call dismiss state *********************

static void dismiss_enter(sm_t *sm) {
    track_popup_t *service = owner(sm);
    service->media_type_owned = true;
    service->owned_media_type = TRACK_POPUP_CALL_OPSTATE_ENDED;
    service->active_media_type = TRACK_POPUP_CALL_OPSTATE_ENDED;
    if (!can_is_mitm_bridge_active()) {
        twai_message_t dis = {
            .identifier = TRACK_POPUP_MEDIA_FRAME_ID,
            .data_length_code = 8,
            .data = { TRACK_POPUP_CALL_OPSTATE_ENDED, 0x00U, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 }
        };
        can_send(TRACK_POPUP_TARGET_BUS, &dis, pdMS_TO_TICKS(10));
    }
    ESP_LOGI(TAG, "Dismissing call popup modal (0x4CE B0=0xE6)");
}

static void dismiss_tick(sm_t *sm) {
    if (sm_time_in_us(sm, &S_DISMISS) >= TRACK_POPUP_CALL_DISMISS_HOLD_US) {
        sm_transition(sm, &S_IDLE);
    }
}

static void dismiss_rx(sm_t *sm, const twai_message_t *msg, can_bus_t rx_bus) {
    popup_owned_rx(sm, msg, rx_bus);
}

// ********************* state definitions *********************

static const sm_state_t S_IDLE = {
    .name = "idle",
    .enter = idle_enter,
    .tick = idle_tick,
};

static const sm_state_t S_TRIGGER = {
    .name = "trigger",
    .ctx = &trigger_ctx,
    .ctx_size = sizeof(trigger_ctx),
    .enter = trigger_enter,
    .tick = trigger_tick,
    .fwd = trigger_fwd,
};

static const sm_state_t S_SENDING = {
    .name = "sending",
    .ctx = &sending_ctx,
    .ctx_size = sizeof(sending_ctx),
    .enter = sending_enter,
    .tick = sending_tick,
    .rx = sending_rx,
    .fwd = popup_owned_fwd,
};

static const sm_state_t S_HOLD = {
    .name = "hold",
    .tick = hold_tick,
    .rx = hold_rx,
    .fwd = popup_owned_fwd,
};

static const sm_state_t S_DISMISS = {
    .name = "dismiss",
    .enter = dismiss_enter,
    .tick = dismiss_tick,
    .rx = dismiss_rx,
    .fwd = popup_owned_fwd,
};

// ********************* public API *********************

bool track_popup_hud_is_available(void) {
    return hud_is_av_available_at(esp_timer_get_time());
}

uint32_t track_popup_get_last_queued_seq(void) {
    return atomic_load_explicit(&s_popup_last_queued_seq, memory_order_acquire);
}

void track_popup_get_status(track_popup_status_t *out_status) {
    if (out_status == NULL) {
        return;
    }
    memset(out_status, 0, sizeof(*out_status));
    uint32_t queued = atomic_load_explicit(&s_popup_last_queued_seq, memory_order_acquire);
    uint32_t done = atomic_load_explicit(&s_popup_last_done_seq, memory_order_acquire);
    if (queued == 0U) {
        out_status->outcome = TRACK_POPUP_OUTCOME_NONE;
        return;
    }
    if (done < queued) {
        out_status->seq = queued;
        out_status->outcome = TRACK_POPUP_OUTCOME_PENDING;
        return;
    }
    out_status->seq = done;
    out_status->outcome = (track_popup_outcome_t)atomic_load_explicit(
        &s_popup_last_outcome, memory_order_relaxed);
    out_status->cluster_ack = atomic_load_explicit(&s_popup_last_cluster_ack, memory_order_relaxed);
    out_status->hud_ack = atomic_load_explicit(&s_popup_last_hud_ack, memory_order_relaxed);
    out_status->cluster_tx_id = atomic_load_explicit(&s_popup_last_tx_id, memory_order_relaxed);
    out_status->cluster_fc_id = atomic_load_explicit(&s_popup_last_fc_id, memory_order_relaxed);
}

void track_popup_init(void) {
    memset(&popup, 0, sizeof(popup));
    popup.active_transport = media_transports[MEDIA_TRANSPORT_APPS];
    popup.active_media_type = TRACK_POPUP_FALLBACK_MEDIA_TYPE;
    popup.queue = xQueueCreate(TRACK_POPUP_QUEUE_DEPTH,
                               sizeof(track_popup_request_t));
    if (popup.queue == NULL) {
        ESP_LOGE(TAG, "Failed to allocate track_popup queue (out of memory)");
        return;
    }

    const isotp_tx_config_t config = {
        .bus = TRACK_POPUP_TARGET_BUS,
        .tx_id = popup.active_transport.tx_id,
        .flow_control_id = popup.active_transport.flow_control_id,
        .flow_control_timeout_us = TRACK_POPUP_ISOTP_FLOW_CONTROL_TIMEOUT_US,
        .can_send_wait_ticks = 1,
        .max_wait_frames = TRACK_POPUP_ISOTP_MAX_WAIT_FRAMES,
        .padding_byte = 0x00U,
    };
    isotp_tx_init(&popup.isotp, "track-popup-isotp", &config);
    bool worker_started = isotp_tx_start_worker(
        &popup.isotp, "track_popup_isotp",
        TRACK_POPUP_ISOTP_TASK_STACK_SIZE, TRACK_POPUP_ISOTP_TASK_PRIORITY);
    if (!worker_started) {
        ESP_LOGE(TAG, "Failed to start track_popup_isotp worker (out of memory)");
    } else {
        sm_init(&popup.sm, "track-popup", &S_IDLE, NULL);
    }
}

void track_popup_tick(void) {
    if (popup.queue != NULL) {
        sm_tick(&popup.sm);
    }
}

void track_popup_rx(const twai_message_t *msg, can_bus_t rx_bus) {
    if (msg == NULL) {
        return;
    }
    int64_t now_us = esp_timer_get_time();

    // Always track latest head-unit media source (0x4CE) across all states
    if (msg->identifier == TRACK_POPUP_MEDIA_FRAME_ID && msg->data_length_code >= 2U) {
        if (!can_is_mitm_bridge_active() || rx_bus == TRACK_POPUP_SOURCE_BUS) {
            s_last_media_type = msg->data[0];
            s_last_media_seen_us = now_us;
        }
    }

    // Track live HUD availability, mode (Standard vs AR), and AV Info checkbox
    // from HUD ECU frames on the vehicle bus (0x660 / 0x661).
    if (rx_bus == TRACK_POPUP_TARGET_BUS) {
        if (msg->identifier == TRACK_POPUP_HUD_STATUS_FRAME_ID
                && msg->data_length_code >= 6U) {
            atomic_store_explicit(&s_hud_enable_status,
                                  (uint8_t)(msg->data[2] & 0x03U),
                                  memory_order_relaxed);
            atomic_store_explicit(&s_hud_hw_type,
                                  (uint8_t)(msg->data[3] & 0x03U),
                                  memory_order_relaxed);
            atomic_store_explicit(&s_hud_av_info_enabled,
                                  ((msg->data[5] & 0x0CU) >> 2U) == 1U,
                                  memory_order_relaxed);
            atomic_store_explicit(&s_hud_660_seen_us, now_us, memory_order_relaxed);
        } else if (msg->identifier == TRACK_POPUP_HUD_MODE_FRAME_ID
                && msg->data_length_code >= 1U) {
            atomic_store_explicit(&s_hud_mode_status,
                                  (uint8_t)(msg->data[0] & 0x07U),
                                  memory_order_relaxed);
            atomic_store_explicit(&s_hud_661_seen_us, now_us, memory_order_relaxed);
        }
    }

    if (popup.queue != NULL) {
        sm_rx(&popup.sm, msg, rx_bus);
    }
}

fwd_result_t track_popup_fwd(twai_message_t *msg, can_bus_t fwd_bus) {
    if (popup.queue == NULL) {
        return FWD_PASSTHROUGH;
    }
    return sm_fwd(&popup.sm, msg, fwd_bus);
}

static uint32_t normalize_hold_ms(int32_t hold_ms) {
    if (hold_ms <= 0) {
        return TRACK_POPUP_DEFAULT_HOLD_MS;
    }
    if ((uint32_t)hold_ms < TRACK_POPUP_MIN_HOLD_MS) {
        return TRACK_POPUP_MIN_HOLD_MS;
    }
    if ((uint32_t)hold_ms > TRACK_POPUP_MAX_HOLD_MS) {
        return TRACK_POPUP_MAX_HOLD_MS;
    }
    return (uint32_t)hold_ms;
}

track_popup_style_t track_popup_parse_style(const char *style_str) {
    if (style_str == NULL || style_str[0] == '\0') {
        return TRACK_POPUP_STYLE_MEDIA;
    }
    if (strcmp(style_str, "call_incoming") == 0
            || strcmp(style_str, "incoming_call") == 0
            || strcmp(style_str, "call") == 0) {
        return TRACK_POPUP_STYLE_CALL_INCOMING;
    }
    if (strcmp(style_str, "call_active") == 0
            || strcmp(style_str, "active_call") == 0
            || strcmp(style_str, "call_talking") == 0) {
        return TRACK_POPUP_STYLE_CALL_ACTIVE;
    }
    if (strcmp(style_str, "call_outgoing") == 0
            || strcmp(style_str, "outgoing_call") == 0) {
        return TRACK_POPUP_STYLE_CALL_OUTGOING;
    }
    return TRACK_POPUP_STYLE_MEDIA;
}

static bool queue_popup_styled(track_popup_style_t style,
                               const char *prefix, const char *title_utf8,
                               const char *subtitle_utf8, uint8_t beep_count,
                               int32_t hold_ms) {
    if (popup.queue == NULL) {
        return false;
    }
    uint32_t seq = atomic_fetch_add_explicit(&s_popup_next_seq, 1U, memory_order_relaxed) + 1U;
    track_popup_request_t request = {
        .style = style,
        .beep_count = beep_count,
        .hold_ms = normalize_hold_ms(hold_ms),
        .seq = seq,
    };
    bool encoded = is_call_style(style)
        ? encode_call_popup_text(prefix, title_utf8, subtitle_utf8, &request)
        : encode_popup_text(prefix, title_utf8, subtitle_utf8, &request);
    if (!encoded) {
        return false;
    }
    if (xQueueSend(popup.queue, &request, 0) == pdTRUE) {
        atomic_store_explicit(&s_popup_last_queued_seq, seq, memory_order_release);
        return true;
    }
    return false;
}

bool track_popup_show(const char *utf8_text) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "", utf8_text, NULL, 1U, 0);
}

bool track_popup_show_ex(const char *utf8_text, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "", utf8_text, NULL, 1U, hold_ms);
}

bool track_popup_show_info(const char *utf8_text) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "ⓘ ", utf8_text, NULL, 1U, 0);
}

bool track_popup_show_warning(const char *utf8_text) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "⚠ ", utf8_text, NULL, 2U, 0);
}

bool track_popup_show_error(const char *utf8_text) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "‼ ", utf8_text, NULL, 3U, 0);
}

bool track_popup_show_info_ex(const char *utf8_text, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "ⓘ ", utf8_text, NULL, 1U, hold_ms);
}

bool track_popup_show_warning_ex(const char *utf8_text, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "⚠ ", utf8_text, NULL, 2U, hold_ms);
}

bool track_popup_show_error_ex(const char *utf8_text, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "‼ ", utf8_text, NULL, 3U, hold_ms);
}

bool track_popup_show_2line(const char *title_utf8, const char *subtitle_utf8,
                            int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "", title_utf8, subtitle_utf8, 1U, hold_ms);
}

bool track_popup_show_info_2line(const char *title_utf8,
                                 const char *subtitle_utf8, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "ⓘ ", title_utf8, subtitle_utf8, 1U, hold_ms);
}

bool track_popup_show_warning_2line(const char *title_utf8,
                                    const char *subtitle_utf8, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "⚠ ", title_utf8, subtitle_utf8, 2U, hold_ms);
}

bool track_popup_show_error_2line(const char *title_utf8,
                                  const char *subtitle_utf8, int32_t hold_ms) {
    return queue_popup_styled(TRACK_POPUP_STYLE_MEDIA, "‼ ", title_utf8, subtitle_utf8, 3U, hold_ms);
}

bool track_popup_show_styled(track_popup_style_t style,
                             const char *title_utf8, const char *subtitle_utf8,
                             int32_t hold_ms) {
    return queue_popup_styled(style, "", title_utf8, subtitle_utf8, 1U, hold_ms);
}

bool track_popup_show_info_styled(track_popup_style_t style,
                                  const char *title_utf8,
                                  const char *subtitle_utf8, int32_t hold_ms) {
    return queue_popup_styled(style, "ⓘ ", title_utf8, subtitle_utf8, 1U, hold_ms);
}

bool track_popup_show_warning_styled(track_popup_style_t style,
                                     const char *title_utf8,
                                     const char *subtitle_utf8, int32_t hold_ms) {
    return queue_popup_styled(style, "⚠ ", title_utf8, subtitle_utf8, 2U, hold_ms);
}

bool track_popup_show_error_styled(track_popup_style_t style,
                                   const char *title_utf8,
                                   const char *subtitle_utf8, int32_t hold_ms) {
    return queue_popup_styled(style, "‼ ", title_utf8, subtitle_utf8, 3U, hold_ms);
}
