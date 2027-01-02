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

#ifndef __TRACK_POPUP_H__
#define __TRACK_POPUP_H__

#include <stdbool.h>
#include <stdint.h>
#include "hsm.h"

#define TRACK_POPUP_DEFAULT_HOLD_MS 5000U
#define TRACK_POPUP_MIN_HOLD_MS     1000U
#define TRACK_POPUP_MAX_HOLD_MS     15000U

// The cluster payload holds up to 50 UTF-16 code units. A matching valid UTF-8
// string needs at most three bytes per UTF-16 code unit:
// https://stackoverflow.com/a/58581109
#define TRACK_POPUP_MAX_TEXT_CODE_UNITS 50U
#define TRACK_POPUP_MAX_TEXT_UTF8_BYTES \
    (TRACK_POPUP_MAX_TEXT_CODE_UNITS * 3U)

// Dedicated 2-line HUD ISO-TP channel (0x684, FC 0x685, fixed 128-byte payload):
//   Byte 0:       OpState (0x4CE D1 >> 1)
//   Bytes 1..63:  Title in UTF-16LE (up to 31 code units, zero-padded)
//   Bytes 64..127: Subtitle / Artist in UTF-16LE (up to 32 code units, zero-padded)
#define TRACK_POPUP_HUD_TITLE_MAX_CODE_UNITS    31U
#define TRACK_POPUP_HUD_SUBTITLE_MAX_CODE_UNITS 32U
#define TRACK_POPUP_HUD_SUBTITLE_MAX_UTF8_BYTES \
    (TRACK_POPUP_HUD_SUBTITLE_MAX_CODE_UNITS * 3U)

// Visual single-line auto-wrap budgets for HUD Line 1 before the larger title
// font truncates with "...". Standard HUD renders a larger top line (~13 code
// units visible before ellipsis, e.g. "ⓘ Welcome to ..."); AR-HUD fits more.
#define TRACK_POPUP_HUD_STD_LINE1_WRAP_UNITS    13U
#define TRACK_POPUP_HUD_AR_LINE1_WRAP_UNITS     20U

// Handsfree Call Popup Modal (0x4CE B0 = 0xE2/0xE4/0xE8, dismiss 0xE6) carries
// up to 64 UTF-16LE code units (no BOM) per line on both Cluster and HUD:
//   Cluster Name: 0x6DD (FC 0x6BC), Cluster Number: 0x6DE (FC 0x6BD)
//   HUD Name:     0x66E (FC 0x69E), HUD Number:     0x66D (FC 0x69D)
#define TRACK_POPUP_CALL_MAX_CODE_UNITS         64U

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    TRACK_POPUP_STYLE_MEDIA = 0,
    TRACK_POPUP_STYLE_CALL_INCOMING,  // 0x4CE B0 = 0xE2 (0x71 << 1)
    TRACK_POPUP_STYLE_CALL_ACTIVE,    // 0x4CE B0 = 0xE4 (0x72 << 1)
    TRACK_POPUP_STYLE_CALL_OUTGOING,  // 0x4CE B0 = 0xE8 (0x74 << 1)
} track_popup_style_t;

// Parse a popup style string ("media"/"toast", "call_incoming"/"call",
// "call_active", "call_outgoing") into track_popup_style_t. Defaults to MEDIA.
track_popup_style_t track_popup_parse_style(const char *style_str);

typedef enum {
    TRACK_POPUP_OUTCOME_NONE = 0,
    TRACK_POPUP_OUTCOME_PENDING,
    TRACK_POPUP_OUTCOME_ACK,
    TRACK_POPUP_OUTCOME_TRIGGER_TIMEOUT,
    TRACK_POPUP_OUTCOME_ISOTP_FAILED,
} track_popup_outcome_t;

typedef struct {
    uint32_t seq;
    track_popup_outcome_t outcome;
    bool cluster_ack;
    bool hud_ack;
    uint16_t cluster_tx_id;
    uint16_t cluster_fc_id;
} track_popup_status_t;

// Initialize the cluster + HUD track-selection popup service. Reuse a known active
// media type and transport when possible, otherwise fall back to Apps (0x02).
void track_popup_init(void);

// Snapshot the latest queued/completed cluster popup delivery outcome (lock-free).
void track_popup_get_status(track_popup_status_t *out_status);
uint32_t track_popup_get_last_queued_seq(void);

// Returns true when live 0x660/0x661 M-CAN telemetry indicates an enabled HUD
// (Standard or AR mode) with AV Info content selection turned on.
bool track_popup_hud_is_available(void);

// Drive the popup state machine from the precondition machine's global hooks.
void track_popup_tick(void);
void track_popup_rx(const twai_message_t *msg, can_bus_t rx_bus);
fwd_result_t track_popup_fwd(twai_message_t *msg, can_bus_t fwd_bus);

// Queue arbitrary UTF-8 text for the cluster's track-selection popup (and 2-line
// HUD when available/enabled). The text is converted to UTF-16LE and copied before
// this function returns. When dequeued, request one head-unit beep (best effort).
// Returns false if uninitialized, for invalid/oversized text, or a full queue.
bool track_popup_show(const char *utf8_text);
bool track_popup_show_ex(const char *utf8_text, int32_t hold_ms);

// Queue a popup with a severity marker prefixed to the supplied text.
// When dequeued, request 1 (info), 2 (warning), or 3 (error)
// head-unit beeps through the independent beep service (best effort).
bool track_popup_show_info(const char *utf8_text);
bool track_popup_show_warning(const char *utf8_text);
bool track_popup_show_error(const char *utf8_text);

// Extended variants accepting an optional hold duration in ms (clamped to
// [TRACK_POPUP_MIN_HOLD_MS, TRACK_POPUP_MAX_HOLD_MS]; <= 0 uses default 5000 ms).
bool track_popup_show_info_ex(const char *utf8_text, int32_t hold_ms);
bool track_popup_show_warning_ex(const char *utf8_text, int32_t hold_ms);
bool track_popup_show_error_ex(const char *utf8_text, int32_t hold_ms);

// 2-line variants carrying an explicit title (HUD Line 1, up to 31 code units
// including severity prefix) and optional subtitle (HUD Line 2, up to 32 code
// units). On single-line cluster displays, title and subtitle are joined as
// "title: subtitle" (truncated to 50 code units if needed). If subtitle is NULL
// or empty, single-line smart split / word-wrap applies automatically.
bool track_popup_show_2line(const char *title_utf8, const char *subtitle_utf8,
                            int32_t hold_ms);
bool track_popup_show_info_2line(const char *title_utf8, const char *subtitle_utf8,
                                 int32_t hold_ms);
bool track_popup_show_warning_2line(const char *title_utf8, const char *subtitle_utf8,
                                    int32_t hold_ms);
bool track_popup_show_error_2line(const char *title_utf8, const char *subtitle_utf8,
                                  int32_t hold_ms);

// Style-aware variants supporting both media OSD toasts (TRACK_POPUP_STYLE_MEDIA)
// and Handsfree Call Popup modals (TRACK_POPUP_STYLE_CALL_INCOMING / ACTIVE / OUTGOING).
bool track_popup_show_styled(track_popup_style_t style,
                             const char *title_utf8, const char *subtitle_utf8,
                             int32_t hold_ms);
bool track_popup_show_info_styled(track_popup_style_t style,
                                  const char *title_utf8, const char *subtitle_utf8,
                                  int32_t hold_ms);
bool track_popup_show_warning_styled(track_popup_style_t style,
                                     const char *title_utf8, const char *subtitle_utf8,
                                     int32_t hold_ms);
bool track_popup_show_error_styled(track_popup_style_t style,
                                   const char *title_utf8, const char *subtitle_utf8,
                                   int32_t hold_ms);

#ifdef __cplusplus
}
#endif

#endif
