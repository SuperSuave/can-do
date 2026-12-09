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

#ifdef __cplusplus
extern "C" {
#endif

// Initialize the cluster track-selection popup service. Reuse a known active
// media type and transport when possible, otherwise force the fallback type.
void track_popup_init(void);

// Pin this media type instead of "Sounds of Nature" when no media is playing, or
// the playing type has no known channel.
// It must use the fallback's Apps channel; anything else is refused. Popups
// already under way keep the type they started with.
bool track_popup_set_fallback_media_type(uint8_t media_type);

// Drive the popup state machine from the precondition machine's global hooks.
void track_popup_tick(void);
void track_popup_rx(const twai_message_t *msg, can_bus_t rx_bus);
fwd_result_t track_popup_fwd(twai_message_t *msg, can_bus_t fwd_bus);

// Queue arbitrary UTF-8 text for the cluster's track-selection popup. The
// text is converted to UTF-16LE and copied before this function returns.
// When dequeued, request one head-unit beep (best effort).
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

#ifdef __cplusplus
}
#endif

#endif
