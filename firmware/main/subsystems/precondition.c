/*
 * Native CAN Do E-GMP battery preconditioning subsystem.
 * Originally adapted from L1Z3/wicant-i-precondition (GPL-3.0) and streamlined
 * for CAN Do (https://github.com/SuperSuave/can-do).
 */

#include <stdbool.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "can.h"
#include "hsm.h"
#include "precondition.h"
#include "persistent_settings.h"
#include "track_popup.h"
#include "config_server.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#define TAG __func__

#if defined(_WIN32) && !defined(__GNUC__)
#define strcasecmp _stricmp
#endif

typedef enum {
    ONCE = 0,
    CONTINUOUS = 1,
    PERSISTENT = 2,
} precon_mode_t;

typedef struct {
    uint8_t cmd; // 1: toggle, 2: start, 3: stop
    int8_t mode; // 0: ONCE, 1: CONTINUOUS, 2: PERSISTENT, -1: unchanged
} precon_req_t;

typedef struct {
    int8_t min_c;
    int8_t max_c;
    int64_t updated_at_us;
    bool valid;
} precon_temperature_t;

typedef struct {
    uint8_t raw; // half-percent steps (percent = raw * 0.5f)
    int64_t updated_at_us;
    bool valid;
} precon_soc_t;

// ********************* frame ids and timing constants *********************

// 0x2AD on Ioniq 5/EV6, 29-bit 0x0A82AA03 on Ioniq 6
#define IS_STATUS_FRAME(frame_id) \
    ((frame_id) == 0x2ADU || (frame_id) == 0x0A82AA03U)

#define STATUS_MASK 0b00011111U  // i.e. 0x15 and 0x55 are both valid "started" status
#define STATUS_IDLE(status_byte) \
    (((status_byte) & STATUS_MASK) == 0x01U)
#define STATUS_STARTING(status_byte) \
    (((status_byte) & STATUS_MASK) == 0x05U)
#define STATUS_STARTED(status_byte) \
    (((status_byte) & STATUS_MASK) == 0x15U)

// 0x038 for Ioniq 5/EV6, 0x00C03503 for Ioniq 6
#define IS_POWER_STATUS_FRAME(frame_id) \
    ((frame_id) == 0x038U || (frame_id) == 0x00C03503U)

#define IS_BMU_CONTROL_FRAME(frame_id) \
    ((frame_id) == 0x0C7U)

// 0x0C7 D3[7:6] = EV_HU_UTILMODESETREQ_C (0x80 = Utility Mode ON)
static bool is_utility_request(const twai_message_t *frame) {
    return IS_BMU_CONTROL_FRAME(frame->identifier)
           && frame->data_length_code >= 3U
           && (frame->data[2] & 0xC0U) == 0x80U;
}

#define POWER_STATUS_MASK 0x0FU
#define POWER_STATUS_READY(power_status_byte) \
    (((power_status_byte) & POWER_STATUS_MASK) == 0x04U)

#define PRECONDITION_DEBOUNCE_US 1000000U  // 1 second
#define PRECONDITION_START_PHASE1_TICKS 3U // 4003 message
#define PRECONDITION_START_PHASE2_TICKS 3U // E007 message
#define PRECONDITION_START_TICKS (PRECONDITION_START_PHASE1_TICKS + PRECONDITION_START_PHASE2_TICKS)
#define PRECONDITION_STOP_PHASE1_TICKS 3U  // 0000 message
#define PRECONDITION_STOP_PHASE2_TICKS 3U  // E007 message
#define PRECONDITION_STOP_TICKS (PRECONDITION_STOP_PHASE1_TICKS + PRECONDITION_STOP_PHASE2_TICKS)
#define PRECONDITION_RETRY_US 10000000U  // 10 seconds
#define PRECONDITION_MAX_RETRIES 4U
#define PRECONDITION_STARTED_TIMEOUT_US 70000000U  // 70 seconds
// the Ioniq 6 takes about 90 s from the start command to fully started
#define PRECONDITION_STARTED_TIMEOUT_IONIQ6_US 90000000U  // 90 seconds
#define PRECONDITION_CAR_START_DELAY_US 8000000U  // wait 8 seconds after READY before startup actions
#define REPEATING_MODE_COOL_WAIT_US (3LL * 60LL * 1000000LL)  // continuously below cutoff before first re-nudge
#define REPEATING_MODE_RETRY_INTERVAL_US (5LL * 60LL * 1000000LL)  // 5 minutes between re-nudges

#define BATTERY_TEMPERATURE_MIN_INDEX 0U
#define BATTERY_TEMPERATURE_MAX_INDEX 1U
#define BATTERY_TEMPERATURE_DATA_LENGTH 2U
#define PRECONDITION_BATTERY_TEMPERATURE_CUTOFF_C 21

// 0x152 for Ioniq 5/EV6, 0x05415002 for Ioniq 6
#define IS_BATTERY_TEMPERATURE_FRAME(frame_id) \
    ((frame_id) == 0x152U || (frame_id) == 0x05415002U)

// High-voltage battery state of charge. Last byte has SoC in half-percent steps.
#define BATTERY_SOC_INDEX 7U
#define BATTERY_SOC_DATA_LENGTH 8U
#define PRECONDITION_BATTERY_SOC_CUTOFF_PCT 20U
#define PRECONDITION_BATTERY_SOC_CUTOFF_RAW (PRECONDITION_BATTERY_SOC_CUTOFF_PCT * 2U)

// 0x2FC for Ioniq 5/EV6, 0x0BC2FA02 for Ioniq 6
#define IS_BATTERY_SOC_FRAME(frame_id) \
    ((frame_id) == 0x2FCU || (frame_id) == 0x0BC2FA02U)

// Battery conditioning mode is a latched vehicle setting. The car broadcasts
// it on 0x25D D6 bit 7, so the check needs no probe: 0x80 = enabled,
// 0x40 = disabled. The Ioniq 6 CCU hub re-addresses the frame to the 29-bit
// 0x09425A03 (BMS_04_100ms_1..4 family, base 0x25A, index 3); same bytes.
#define CONDITIONING_MODE_FRAME_ID 0x25DU
#define CONDITIONING_MODE_FRAME_ID_IONIQ6 0x09425A03U
#define CONDITIONING_MODE_INDEX 5U
#define CONDITIONING_MODE_DATA_LENGTH 6U
#define CONDITIONING_MODE_ENABLED_MASK 0x80U

// Enabling the mode is a 0x0C7 command pair, the same shape and cadence as the
// preconditioning start burst.
#define CONDITIONING_MODE_PHASE1_TICKS 3U // F007 message
#define CONDITIONING_MODE_PHASE2_TICKS 3U // E007 message
#define CONDITIONING_MODE_TICKS (CONDITIONING_MODE_PHASE1_TICKS + CONDITIONING_MODE_PHASE2_TICKS)
// How long the start burst waits for the car to report the mode enabled (0x25D
// is a ~200 ms broadcast). Falls back to the start command if it never does.
#define CONDITIONING_MODE_CONFIRM_TIMEOUT_US 2000000U  // 2 seconds
// The car flips the mode within a frame period of the enable burst, but it keeps
// refusing start commands for a while after that transaction. Its own processing
// is what has to finish, so the start sequence waits this long past the report.
#define CONDITIONING_MODE_SETTLE_US 3000000LL  // 3 seconds

#define IS_CONDITIONING_MODE_FRAME(frame_id) \
    ((frame_id) == CONDITIONING_MODE_FRAME_ID || (frame_id) == CONDITIONING_MODE_FRAME_ID_IONIQ6)

#define CAR_BUS (can_get_mitm_vehicle_bus())
#if CAN_BUS_COUNT > 1
#define HEAD_UNIT_BUS (can_get_mitm_module_bus())
#else
#define HEAD_UNIT_BUS CAN_BUS_0
#endif

static int64_t ts_elapsed(int64_t now, int64_t old) {
    return now - old;
}

// ********************* state machine outline *********************
//
// IDLE                       Preconditioning is not requested.
// REQUESTED                  Owns an enabled session and prevents the car from cancelling it.
// +- CAR_START_DELAY         Waits briefly after READY before a persistent-mode relaunch.
// +- START_BURST (initial)   Enables conditioning mode if needed, then the start sequence.
// +- WAIT_CONDITIONING_MODE  Waits for the car to report conditioning mode on, then for it to settle.
// +- WAIT_STARTING           Waits for the car to begin starting.
// +- WAIT_STARTED            Waits for preconditioning to become fully active.
// +- ACTIVE                  Monitors active preconditioning in every mode.
// +- MANAGED                 Waits between attempts while a repeating mode remains enabled.
// STOPPING                   Owns an active stop request.
// +- STOP_BURST (initial)    Sends the stop command sequence.
// +- WAIT_STOPPED            Waits for the car to confirm that it stopped.
//
// Global hooks decode input and status frames independently of the active state.

enum {
    EV_TOGGLE,            // toggle request received
    EV_STATUS_IDLE,       // car reports preconditioning off/idle
    EV_STATUS_STARTING,   // car reports preconditioning starting
    EV_STATUS_STARTED,    // car reports preconditioning fully running
    EV_CAR_READY,         // car power entered READY (power-status edge)
    EV_CAR_NOT_READY,     // car power left READY (power-status edge)
    EV_TEMPERATURE_FRAME, // valid battery temperature sample received
    EV_SOC_BECAME_LOW,    // HV battery SoC crossed below the start cutoff
    EV_UTILITY_MODE,      // car entered utility mode
};

static const sm_state_t S_IDLE, S_REQUESTED, S_CAR_START_DELAY, S_START_BURST,
                        S_WAIT_CONDITIONING_MODE, S_WAIT_STARTING, S_WAIT_STARTED, S_ACTIVE,
                        S_MANAGED, S_STOPPING, S_STOP_BURST, S_WAIT_STOPPED;

static sm_t precon_sm;

// ********************* state machine context *********************
// Context is grouped by owner. The `idle`, `requested`, `managed`, and
// `stopping` structs are engine-managed (.ctx on their states): they belong to
// those states and their children, and the engine zeroes them on entry so they
// can never carry stale values across episodes. `platform`, `s_battery_temp`,
// `s_battery_soc`, and `s_is_ioniq6` are machine-wide and protected by
// `precon_sm.lock` (every HSM callback runs under that recursive mutex).

typedef enum {
    PRECON_STATUS_UNKNOWN = 0,
    PRECON_STATUS_IDLE,
    PRECON_STATUS_STARTING,
    PRECON_STATUS_STARTED,
} precon_status_t;

typedef enum {
    READY_STATUS_UNKNOWN = 0,
    READY_STATUS_NOT_READY,
    READY_STATUS_READY,
} ready_status_t;

typedef enum {
    CONDITIONING_MODE_UNKNOWN = 0, // no 0x25D seen yet
    CONDITIONING_MODE_DISABLED,
    CONDITIONING_MODE_ENABLED,
} conditioning_mode_t;

// Why the current start attempt was launched. MANUAL must be zero: it is the
// entry argument plain sm_transition supplies.
typedef enum {
    ATTEMPT_MANUAL = 0,  // user / automation start; shows toast notice
    ATTEMPT_CAR_START,   // persistent-mode relaunch on a car-ready edge; shows toast notice
    ATTEMPT_PERIODIC,    // repeating-mode re-nudge; silent and one-shot
    ATTEMPT_BMU_RESTART, // status-only BMU restart; silent and not retried directly
    ATTEMPT_RESTORE,     // restored persistent mode on boot; silent
} attempt_kind_t;

typedef enum {
    STOP_REASON_USER = 0,
    STOP_REASON_UNEXPECTED_IDLE,
    STOP_REASON_TEMPERATURE_REACHED,
    STOP_REASON_LOW_SOC,
    STOP_REASON_CONDITIONING_MODE_OFF,
    STOP_REASON_START_BLOCKED,
    STOP_REASON_RETRIES_EXHAUSTED,
    STOP_REASON_UTILITY_MODE,
} stop_reason_t;

typedef uint8_t precondition_blockers_t;

enum {
    PRECONDITION_BLOCK_NONE = 0U,
    // Higher bits have higher display and stop-reason priority.
    // The car's conditioning mode being off only ranks above nothing: the
    // firmware turns it back on itself (see PRECONDITION_BLOCK_ABORTS), so a
    // car-imposed condition is the more useful thing to report.
    PRECONDITION_BLOCK_CONDITIONING_MODE_OFF = 1U << 0,
    PRECONDITION_BLOCK_BATTERY_WARM = 1U << 1,
    PRECONDITION_BLOCK_BATTERY_LOW_SOC = 1U << 2,
    PRECONDITION_BLOCK_UTILITY_MODE = 1U << 3,
};

// Blockers that stop a start attempt outright. Conditioning mode off is absent
// on purpose: the start burst turns the mode back on before its first start
// frame, so aborting on it would make that fix unreachable and leave the mode
// off for good. It is still ranked and reported, which is what names the failure
// when the mode never comes back.
#define PRECONDITION_BLOCK_ABORTS \
    (PRECONDITION_BLOCK_BATTERY_WARM | PRECONDITION_BLOCK_BATTERY_LOW_SOC \
     | PRECONDITION_BLOCK_UTILITY_MODE)

// owned by IDLE
static struct {
    // one-shot notice carried across the off-to-ready power cycle
    // when turning the car off implicitly disables an active Continuous session
    bool continuous_disabled_by_car_off;
    int64_t continuous_disabled_ready_at_us;
} idle;

// owned by REQUESTED and its children; describes the current session and its
// most recent start attempt. Attempt fields are dormant in ACTIVE and MANAGED.
static struct {
    attempt_kind_t kind;
    int64_t last_attempt_ts;
    uint8_t retries;
    bool conditioning_mode_first;
    bool mode_enable_already_sent;
    int64_t mode_confirmed_ts;
} requested;

// owned by MANAGED
static struct {
    int64_t nudge_at_us;
} managed;

// owned by STOPPING and its children
static struct {
    stop_reason_t reason;
    int64_t last_attempt_ts;
    uint8_t retries;
} stopping;

// process-lifetime platform state (serialized by precon_sm.lock)
static struct {
    precon_status_t precon_status;
    ready_status_t ready_status;
    bool car_in_utility;
    conditioning_mode_t conditioning_mode;
} platform;

static precon_temperature_t s_battery_temp;
static precon_soc_t s_battery_soc;
static bool s_is_ioniq6 = false;

static QueueHandle_t precondition_toggle_queue = NULL;
static _Atomic uint8_t s_active_option_code = 0U;

static precondition_blockers_t precon_blockers = PRECONDITION_BLOCK_NONE;
static precon_mode_t precon_mode = PERSISTENT;

static bool car_in_ready(void) {
    return platform.ready_status == READY_STATUS_READY;
}

static bool precon_status_available(void) {
    return platform.precon_status != PRECON_STATUS_UNKNOWN;
}

static bool ready_status_available(void) {
    return platform.ready_status != READY_STATUS_UNKNOWN;
}

static bool conditioning_mode_enable_needed(void) {
    return platform.conditioning_mode != CONDITIONING_MODE_ENABLED;
}

static int64_t started_timeout_us(void) {
    return s_is_ioniq6 ? PRECONDITION_STARTED_TIMEOUT_IONIQ6_US
                       : PRECONDITION_STARTED_TIMEOUT_US;
}

// Update one blocker and report only its inactive-to-active edge.
static bool update_precon_blocker(precondition_blockers_t blocker, bool active) {
    bool was_active = (precon_blockers & blocker) != 0U;
    if (active) {
        precon_blockers |= blocker;
    } else {
        precon_blockers &= ~blocker;
    }
    return active && !was_active;
}

// Select the highest set bit, since the blocker enum itself defines priority.
static precondition_blockers_t primary_precon_blocker(void) {
    precondition_blockers_t remaining = precon_blockers;
    precondition_blockers_t primary = PRECONDITION_BLOCK_NONE;
    unsigned int bit = 1U;

    while (remaining != PRECONDITION_BLOCK_NONE) {
        if (remaining & 1U) {
            primary = (precondition_blockers_t)bit;
        }
        remaining >>= 1U;
        bit <<= 1U;
    }
    return primary;
}

// ********************* repeating-mode latch *********************

static bool repeating_mode(void) {
    return precon_mode == CONTINUOUS || precon_mode == PERSISTENT;
}

// RAM-only latch for continuous mode. Persistent mode uses
// persistent_settings_(get|set)_precon_enabled, which asynchronously mirrors
// the value to NVS.
static bool continuous_enabled = false;

static bool repeating_mode_enabled(void) {
    if (precon_mode == PERSISTENT) {
        return persistent_settings_get_precon_enabled();
    }
    return continuous_enabled;
}

static void set_repeating_enabled(bool enabled) {
    if (precon_mode == PERSISTENT) {
        persistent_settings_set_precon_enabled(enabled);
    } else {
        continuous_enabled = enabled;
    }
}

// ********************* notifications *********************

static const char *precondition_mode_name(bool abbreviated) {
    switch (precon_mode) {
        case PERSISTENT:
            return abbreviated ? "Pers." : "Persistent";
        case CONTINUOUS:
            return abbreviated ? "Cont." : "Continuous";
        default:
            return "Once";
    }
}

static int display_temperature(int celsius) {
    if (!config_server_temperature_fahrenheit()) {
        return celsius;
    }
    int n = 9 * celsius + 160;
    return n >= 0 ? (n + 2) / 5 : (n - 2) / 5;
}

// Signed-byte Celsius readings need at most "-198°F" plus the NUL byte.
#define TEMPERATURE_TEXT_SIZE 8U

static char *format_temperature(int celsius, char text[TEMPERATURE_TEXT_SIZE]) {
    snprintf(text, TEMPERATURE_TEXT_SIZE, "%d°%c", display_temperature(celsius),
             config_server_temperature_fahrenheit() ? 'F' : 'C');
    return text;
}

static void show_once_blocker_notice(precondition_blockers_t blocker) {
    char message[48];
    if (blocker == PRECONDITION_BLOCK_UTILITY_MODE) {
        track_popup_show_error("Once: can't start in utility mode");
        return;
    }

    if (blocker == PRECONDITION_BLOCK_BATTERY_LOW_SOC) {
        if (s_battery_soc.valid) {
            snprintf(message, sizeof(message),
                     "Once: SoC too low: %u%s%% < %u%%",
                     s_battery_soc.raw / 2U, s_battery_soc.raw % 2U ? ".5" : "",
                     PRECONDITION_BATTERY_SOC_CUTOFF_PCT);
        } else {
            snprintf(message, sizeof(message),
                     "Once: SoC too low: < %u%%",
                     PRECONDITION_BATTERY_SOC_CUTOFF_PCT);
        }
        track_popup_show_error(message);
        return;
    }

    if (blocker == PRECONDITION_BLOCK_BATTERY_WARM) {
        char current[TEMPERATURE_TEXT_SIZE];
        char target[TEMPERATURE_TEXT_SIZE];
        format_temperature(PRECONDITION_BATTERY_TEMPERATURE_CUTOFF_C, target);
        if (s_battery_temp.valid) {
            snprintf(message, sizeof(message),
                     "Once: temp too high: %s ≥ %s",
                     format_temperature(s_battery_temp.min_c, current), target);
        } else {
            snprintf(message, sizeof(message),
                     "Once: temp too high: ≥ %s", target);
        }
        track_popup_show_error(message);
    }
}

static void show_repeating_soc_notice(void) {
    char message[48];
    snprintf(message, sizeof(message),
             "%s: resuming when SoC ≥ %u%%",
             precondition_mode_name(true), PRECONDITION_BATTERY_SOC_CUTOFF_PCT);
    track_popup_show_warning(message);
}

static void show_repeating_utility_notice(void) {
    char message[48];
    snprintf(message, sizeof(message),
             "%s: blocked by utility mode",
             precondition_mode_name(false));
    track_popup_show_warning(message);
}

static void show_repeating_maintaining_notice(void) {
    char message[64];
    char current[TEMPERATURE_TEXT_SIZE];
    char target[TEMPERATURE_TEXT_SIZE];
    format_temperature(PRECONDITION_BATTERY_TEMPERATURE_CUTOFF_C, target);
    if (s_battery_temp.valid) {
        snprintf(message, sizeof(message),
                 "%s: maintaining %s (%s now)",
                 precondition_mode_name(true), target,
                 format_temperature(s_battery_temp.min_c, current));
    } else {
        snprintf(message, sizeof(message),
                 "%s: maintaining %s", precondition_mode_name(false), target);
    }
    track_popup_show_info(message);
}

// Manual starts and persistent car-restart resumes are user-visible. Periodic
// nudges and BMU-observed restarts are silent.
static void show_request_started_notice(void) {
    if (requested.kind != ATTEMPT_MANUAL && requested.kind != ATTEMPT_CAR_START) {
        return;
    }

    precondition_blockers_t blocker = primary_precon_blocker();
    if (precon_mode == ONCE) {
        if (blocker == PRECONDITION_BLOCK_NONE) {
            char message[48];
            if (s_battery_temp.valid) {
                char current[TEMPERATURE_TEXT_SIZE];
                snprintf(message, sizeof(message),
                         "Once: starting (%s now)",
                         format_temperature(s_battery_temp.min_c, current));
            } else {
                snprintf(message, sizeof(message), "Once: starting");
            }
            track_popup_show_info(message);
        }
        // Blocked starts announce their error on entry to STOPPING.
        return;
    }

    if (blocker == PRECONDITION_BLOCK_BATTERY_LOW_SOC) {
        show_repeating_soc_notice();
    } else if (blocker == PRECONDITION_BLOCK_UTILITY_MODE) {
        show_repeating_utility_notice();
    } else {
        show_repeating_maintaining_notice();
    }
}

static stop_reason_t once_stop_reason(void) {
    switch (primary_precon_blocker()) {
        case PRECONDITION_BLOCK_BATTERY_LOW_SOC:
            return STOP_REASON_LOW_SOC;
        case PRECONDITION_BLOCK_BATTERY_WARM:
            return STOP_REASON_TEMPERATURE_REACHED;
        case PRECONDITION_BLOCK_UTILITY_MODE:
            return STOP_REASON_UTILITY_MODE;
        case PRECONDITION_BLOCK_CONDITIONING_MODE_OFF:
            return STOP_REASON_CONDITIONING_MODE_OFF;
        default:
            return STOP_REASON_UNEXPECTED_IDLE;
    }
}

static void show_stopping_notice(stop_reason_t reason) {
    if (reason != STOP_REASON_USER && precon_mode != ONCE) {
        ESP_LOGE(TAG, "Stop reason %d is only valid in Once mode; current mode is %d",
                 reason, precon_mode);
        configASSERT(false);
        return;
    }

    char message[48];
    switch (reason) {
        case STOP_REASON_USER:
            snprintf(message, sizeof(message), "%s: stopping",
                     precondition_mode_name(false));
            track_popup_show_info(message);
            break;
        case STOP_REASON_UNEXPECTED_IDLE:
            track_popup_show_warning("Once: stopping (unknown reason)");
            break;
        case STOP_REASON_TEMPERATURE_REACHED: {
            char target[TEMPERATURE_TEXT_SIZE];
            snprintf(message, sizeof(message),
                     "Once: stopping (reached %s)",
                     format_temperature(PRECONDITION_BATTERY_TEMPERATURE_CUTOFF_C, target));
            track_popup_show_info(message);
            break;
        }
        case STOP_REASON_LOW_SOC:
            snprintf(message, sizeof(message),
                     "Once: stopping (<%u%% SoC)",
                     PRECONDITION_BATTERY_SOC_CUTOFF_PCT);
            track_popup_show_warning(message);
            break;
        case STOP_REASON_START_BLOCKED:
            show_once_blocker_notice(primary_precon_blocker());
            break;
        case STOP_REASON_CONDITIONING_MODE_OFF:
            track_popup_show_warning("Once: stopping (cond. mode off)");
            break;
        case STOP_REASON_RETRIES_EXHAUSTED:
            if ((precon_blockers & PRECONDITION_BLOCK_CONDITIONING_MODE_OFF) != 0U) {
                track_popup_show_error("Once: start failed (cond. mode off)");
            } else {
                track_popup_show_error("Once: start failed (out of retries)");
            }
            break;
        case STOP_REASON_UTILITY_MODE:
            track_popup_show_info("Once: utility mode stopped precon.");
            break;
    }
}

// ********************* CAN tx helper *********************

// Two-phase 0x0C7 burst (event-driven frame on M-CAN):
//   Phase 1 (burst_tick < phase1_ticks): command bytes (d4, d5)
//     - Conditioning mode enable: (0xF0, 0x07)
//     - Preconditioning start:    (0x40, 0x03)
//     - Preconditioning stop:     (0x00, 0x00)
//   Phase 2 (burst_tick >= phase1_ticks): release bytes (0xE0, 0x07)
static void send_0c7_burst(uint8_t d4, uint8_t d5, uint32_t phase1_ticks, uint32_t burst_tick) {
    twai_message_t packet = {0};
    packet.identifier = 0x0C7U;
    packet.data_length_code = 8U;
    if (burst_tick < phase1_ticks) {
        packet.data[3] = d4;
        packet.data[4] = d5;
    } else {
        packet.data[3] = 0xE0U;
        packet.data[4] = 0x07U;
    }
    can_send(CAR_BUS, &packet, 1);
}

// ********************* shared state helpers *********************

static void start_timeout(sm_t *sm) {
    if (requested.kind == ATTEMPT_PERIODIC || requested.kind == ATTEMPT_BMU_RESTART) {
        sm_transition(sm, &S_MANAGED);
    } else if (requested.retries < PRECONDITION_MAX_RETRIES) {
        requested.retries++;
        sm_transition(sm, &S_START_BURST);
    } else if (repeating_mode_enabled()) {
        sm_transition(sm, &S_MANAGED);
    } else {
        sm_transition_arg(sm, &S_STOPPING, STOP_REASON_RETRIES_EXHAUSTED);
    }
}

// ********************* IDLE *********************

static void idle_enter(sm_t *sm) {
    bool disabled_by_car_off = sm_entry_arg(sm) != 0;
    idle.continuous_disabled_by_car_off = disabled_by_car_off
                                       && precon_mode == CONTINUOUS;
    if (repeating_mode() && repeating_mode_enabled()) {
        // Restored persistent mode from NVS on boot -> wait in MANAGED for car READY
        sm_transition_arg(sm, &S_MANAGED, ATTEMPT_RESTORE);
    }
}

static void idle_tick(sm_t *sm) {
    if (idle.continuous_disabled_by_car_off && car_in_ready()
            && ts_elapsed(sm_now(sm), idle.continuous_disabled_ready_at_us)
                    >= PRECONDITION_CAR_START_DELAY_US) {
        idle.continuous_disabled_by_car_off = false;
        track_popup_show_info("Continuous: disabled by car restart");
    }
}

static bool idle_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_TOGGLE:
            sm_transition(sm, &S_REQUESTED);
            return true;
        case EV_CAR_READY:
            if (idle.continuous_disabled_by_car_off) {
                idle.continuous_disabled_ready_at_us = sm_now(sm);
            }
            return true;
    }
    return false;
}

// ********************* REQUESTED (superstate) *********************

static void requested_enter(sm_t *sm) {
    requested.kind = (attempt_kind_t)sm_entry_arg(sm);
    if (repeating_mode()) {
        set_repeating_enabled(true);
    }
    show_request_started_notice();
    if (requested.kind == ATTEMPT_BMU_RESTART) {
        requested.last_attempt_ts = sm_now(sm);
        sm_transition(sm, platform.precon_status == PRECON_STATUS_STARTED
                          ? &S_ACTIVE : &S_WAIT_STARTED);
    }
}

static bool requested_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_TOGGLE:
            if (sm_time_in_us(sm, &S_REQUESTED) > PRECONDITION_DEBOUNCE_US) {
                sm_transition_arg(sm, &S_STOPPING, STOP_REASON_USER);
            }
            return true;
        case EV_CAR_NOT_READY:
            if (precon_mode == PERSISTENT && repeating_mode_enabled()) {
                sm_transition(sm, &S_MANAGED);
            } else {
                sm_transition_arg(sm, &S_IDLE, true);
            }
            return true;
        case EV_SOC_BECAME_LOW:
            if (repeating_mode() && requested.kind != ATTEMPT_RESTORE) {
                show_repeating_soc_notice();
            }
            return true;
        case EV_UTILITY_MODE:
            if (precon_mode == ONCE) {
                sm_transition_arg(sm, &S_STOPPING, STOP_REASON_UTILITY_MODE);
            } else {
                show_repeating_utility_notice();
                sm_transition(sm, &S_MANAGED);
            }
            return true;
    }
    return false;
}

// MITM runs for every child of REQUESTED, including ACTIVE and MANAGED:
// keep the head unit (and sibling catalog actions) from cancelling an active
// preconditioning session while preserving every non-preconditioning field on
// 0x0C7 (Utility Mode, V2L/V2G, V2L min SOC, AC current limit, PnC, EcoVehicle,
// Max Power, Quick Charge Custom).
static fwd_result_t requested_fwd(sm_t *sm, twai_message_t *to_send, can_bus_t fwd_bus) {
    (void)sm;
    if (fwd_bus != CAR_BUS) {
        return FWD_PASSTHROUGH;
    }
    // Force only the 0x0C7 preconditioning bitfields to their release/no-op values:
    //   D4[4:3] HU_EV_BATTERY_CONDITIONING_C = 0 (release)
    //   D4[7:5] EVStationFlag                = 7 (0xE0, release)
    //   D5[2:0] EVStationType                = 7 (0x07, release)
    // Preserves D4[2:0] (EV_HU_CHGINCURRSET_C), D5[7:3] (incl. MaxPower), and D1..D3/D6..D8.
    // Never drops frames with all non-precon bits zero so sibling release edges survive.
    if (IS_BMU_CONTROL_FRAME(to_send->identifier)
            && to_send->data_length_code >= 5U
            && !(ready_status_available() && platform.car_in_utility)) {
        to_send->data[3] = (to_send->data[3] & 0x07U) | 0xE0U;
        to_send->data[4] = (to_send->data[4] & 0xF8U) | 0x07U;
        return FWD_MODIFIED;
    }
    // MITM 0x4ED (200 ms cyclic from HU) while preconditioning is requested:
    // D6..D8 = 10 A0 00 -> routeDis = 16, remainMin = 20 min (overrides idle FF FF 1F)
    if (to_send->identifier == 0x4EDU && to_send->data_length_code >= 8U) {
        to_send->data[5] = 0x10U;
        to_send->data[6] = 0xA0U;
        to_send->data[7] = 0x00U;
        return FWD_MODIFIED;
    }
    return FWD_PASSTHROUGH;
}

static void requested_exit(sm_t *sm) {
    (void)sm;
    if (repeating_mode()) {
        set_repeating_enabled(false);
    }
}

// ********************* REQUESTED / CAR_START_DELAY *********************

static void car_start_delay_tick(sm_t *sm) {
    if (sm_time_in_us(sm, &S_CAR_START_DELAY) >= PRECONDITION_CAR_START_DELAY_US) {
        sm_transition_arg(sm, &S_REQUESTED, ATTEMPT_CAR_START);
    }
}

// ********************* REQUESTED / START_BURST *********************

static bool abort_start_if_blocked(sm_t *sm) {
    precondition_blockers_t blocker = primary_precon_blocker();
    if ((blocker & PRECONDITION_BLOCK_ABORTS) == PRECONDITION_BLOCK_NONE) {
        return false;
    }

    if (blocker == PRECONDITION_BLOCK_BATTERY_LOW_SOC) {
        if (s_battery_soc.valid) {
            ESP_LOGI(TAG, "Attempt blocked: HV battery SoC is %u.%u%%",
                     s_battery_soc.raw / 2U, (s_battery_soc.raw % 2U) * 5U);
        }
    } else if (blocker == PRECONDITION_BLOCK_UTILITY_MODE) {
        ESP_LOGI(TAG, "Attempt blocked: car is in utility mode");
    } else if (s_battery_temp.valid) {
        ESP_LOGI(TAG, "Attempt blocked: battery minimum temperature is %d C", s_battery_temp.min_c);
    }

    if (precon_mode == ONCE) {
        sm_transition_arg(sm, &S_STOPPING, STOP_REASON_START_BLOCKED);
    } else {
        sm_transition(sm, &S_MANAGED);
    }
    return true;
}

static void start_burst_enter(sm_t *sm) {
    bool mode_enable_sent = requested.mode_enable_already_sent;
    requested.mode_enable_already_sent = false;
    requested.conditioning_mode_first = !mode_enable_sent && conditioning_mode_enable_needed();
    if (requested.conditioning_mode_first) {
        requested.mode_confirmed_ts = 0;
    } else {
        requested.last_attempt_ts = sm_now(sm);
    }
    abort_start_if_blocked(sm);
}

static void start_burst_tick(sm_t *sm) {
    if (abort_start_if_blocked(sm)) {
        return;
    }
    uint32_t t = sm_ticks_in_state(sm);
    if (requested.conditioning_mode_first) {
        send_0c7_burst(0xF0U, 0x07U, CONDITIONING_MODE_PHASE1_TICKS, t);
        if (t + 1U >= CONDITIONING_MODE_TICKS) {
            sm_transition(sm, &S_WAIT_CONDITIONING_MODE);
        }
        return;
    }
    send_0c7_burst(0x40U, 0x03U, PRECONDITION_START_PHASE1_TICKS, t);
    if (t + 1U >= PRECONDITION_START_TICKS) {
        switch (platform.precon_status) {
            case PRECON_STATUS_STARTED:
                sm_transition(sm, &S_ACTIVE);
                break;
            case PRECON_STATUS_STARTING:
                sm_transition(sm, &S_WAIT_STARTED);
                break;
            default:
                sm_transition(sm, &S_WAIT_STARTING);
                break;
        }
    }
}

// ********************* REQUESTED / WAIT_CONDITIONING_MODE *********************

static void wait_conditioning_mode_tick(sm_t *sm) {
    if (abort_start_if_blocked(sm)) {
        return;
    }
    if (!conditioning_mode_enable_needed()) {
        if (requested.mode_confirmed_ts == 0) {
            requested.mode_confirmed_ts = sm_now(sm);
        }
        if (ts_elapsed(sm_now(sm), requested.mode_confirmed_ts) < CONDITIONING_MODE_SETTLE_US) {
            return;
        }
        sm_transition(sm, &S_START_BURST);
    } else if (sm_time_in_us(sm, &S_WAIT_CONDITIONING_MODE) >= CONDITIONING_MODE_CONFIRM_TIMEOUT_US) {
        requested.mode_enable_already_sent = true;
        sm_transition(sm, &S_START_BURST);
    }
}

// ********************* REQUESTED / WAIT_STARTING *********************

static void wait_starting_tick(sm_t *sm) {
    if (abort_start_if_blocked(sm)) {
        return;
    }
    int64_t time_since_last_attempt = ts_elapsed(sm_now(sm), requested.last_attempt_ts);
    if (!precon_status_available()) {
        if (time_since_last_attempt > started_timeout_us()) {
            sm_transition(sm, &S_ACTIVE);
        }
        return;
    }
    if (time_since_last_attempt > PRECONDITION_RETRY_US) {
        start_timeout(sm);
    }
}

static bool wait_starting_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_STATUS_STARTING:
            sm_transition(sm, &S_WAIT_STARTED);
            return true;
        case EV_STATUS_STARTED:
            sm_transition(sm, &S_ACTIVE);
            return true;
        case EV_STATUS_IDLE:
            return true;
    }
    return false;
}

// ********************* REQUESTED / WAIT_STARTED *********************

static void wait_started_tick(sm_t *sm) {
    if (abort_start_if_blocked(sm)) {
        return;
    }
    int64_t time_since_last_attempt = ts_elapsed(sm_now(sm), requested.last_attempt_ts);
    if (time_since_last_attempt > started_timeout_us()) {
        start_timeout(sm);
    }
}

static bool wait_started_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_STATUS_STARTED:
            sm_transition(sm, &S_ACTIVE);
            return true;
        case EV_STATUS_STARTING:
        case EV_STATUS_IDLE:
            return true;
    }
    return false;
}

// ********************* REQUESTED / ACTIVE *********************

static bool active_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_STATUS_STARTED:
        case EV_STATUS_STARTING:
            return true;
        case EV_STATUS_IDLE:
            if (repeating_mode()) {
                sm_transition(sm, &S_MANAGED);
            } else {
                sm_transition_arg(sm, &S_STOPPING, once_stop_reason());
            }
            return true;
    }
    return false;
}

// ********************* REQUESTED / MANAGED *********************

static void managed_enter(sm_t *sm) {
    managed.nudge_at_us = (precon_blockers & PRECONDITION_BLOCK_BATTERY_WARM)
                         ? 0 : sm_now(sm) + REPEATING_MODE_RETRY_INTERVAL_US;
}

static void managed_tick(sm_t *sm) {
    if (car_in_ready() && managed.nudge_at_us != 0
            && (precon_blockers & PRECONDITION_BLOCK_ABORTS) == PRECONDITION_BLOCK_NONE
            && sm_now(sm) >= managed.nudge_at_us) {
        sm_transition_arg(sm, &S_REQUESTED, ATTEMPT_PERIODIC);
    }
}

static bool managed_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_TEMPERATURE_FRAME:
            if (precon_blockers & PRECONDITION_BLOCK_BATTERY_WARM) {
                managed.nudge_at_us = 0;
            } else if (managed.nudge_at_us == 0) {
                managed.nudge_at_us = sm_now(sm) + REPEATING_MODE_COOL_WAIT_US;
            }
            return true;
        case EV_STATUS_IDLE:
            return true;
        case EV_STATUS_STARTING:
        case EV_STATUS_STARTED:
            sm_transition_arg(sm, &S_REQUESTED, ATTEMPT_BMU_RESTART);
            return true;
        case EV_CAR_READY:
            if (precon_mode == PERSISTENT) {
                sm_transition(sm, &S_CAR_START_DELAY);
            }
            return true;
    }
    return false;
}

// ********************* STOPPING (superstate) *********************

static void stopping_enter(sm_t *sm) {
    stopping.reason = (stop_reason_t)sm_entry_arg(sm);
    show_stopping_notice(stopping.reason);
    if (stopping.reason == STOP_REASON_UTILITY_MODE
            || (precon_blockers & PRECONDITION_BLOCK_UTILITY_MODE)) {
        // Stop commands would interrupt utility mode, even for a user-requested stop.
        sm_transition(sm, &S_IDLE);
        return;
    }
    stopping.retries = (stopping.reason == STOP_REASON_START_BLOCKED
                       || stopping.reason == STOP_REASON_RETRIES_EXHAUSTED)
                     ? PRECONDITION_MAX_RETRIES : 0U;
}

static bool stopping_event(sm_t *sm, sm_event_t ev) {
    switch (ev) {
        case EV_TOGGLE:
            sm_transition(sm, &S_REQUESTED);
            return true;
        case EV_CAR_NOT_READY:
            sm_transition(sm, &S_IDLE);
            return true;
    }
    return false;
}

// ********************* STOPPING / STOP_BURST *********************

static void stop_burst_enter(sm_t *sm) {
    stopping.last_attempt_ts = sm_now(sm);
}

static void stop_burst_tick(sm_t *sm) {
    uint32_t t = sm_ticks_in_state(sm);
    send_0c7_burst(0x00U, 0x00U, PRECONDITION_STOP_PHASE1_TICKS, t);
    if (t + 1U >= PRECONDITION_STOP_TICKS) {
        sm_transition(sm, precon_status_available() ? &S_WAIT_STOPPED : &S_IDLE);
    }
}

static bool stop_burst_event(sm_t *sm, sm_event_t ev) {
    (void)sm;
    return ev == EV_STATUS_IDLE;
}

// ********************* STOPPING / WAIT_STOPPED *********************

static void wait_stopped_tick(sm_t *sm) {
    int64_t time_since_last_attempt = ts_elapsed(sm_now(sm), stopping.last_attempt_ts);
    if (time_since_last_attempt > PRECONDITION_RETRY_US) {
        if (stopping.retries < PRECONDITION_MAX_RETRIES) {
            stopping.retries++;
            sm_transition(sm, &S_STOP_BURST);
        } else {
            sm_transition(sm, &S_IDLE);
        }
    }
}

static bool wait_stopped_event(sm_t *sm, sm_event_t ev) {
    if (ev == EV_STATUS_IDLE) {
        sm_transition(sm, &S_IDLE);
        return true;
    }
    return false;
}

// ********************* state table *********************

static const sm_state_t S_IDLE = {
    .name = "idle",
    .ctx = &idle,
    .ctx_size = sizeof(idle),
    .enter = idle_enter,
    .tick = idle_tick,
    .event = idle_event,
};

static const sm_state_t S_REQUESTED = {
    .name = "requested",
    .initial = &S_START_BURST,
    .ctx = &requested,
    .ctx_size = sizeof(requested),
    .enter = requested_enter,
    .event = requested_event,
    .fwd = requested_fwd,
    .exit = requested_exit,
};

static const sm_state_t S_CAR_START_DELAY = {
    .name = "car-start-delay",
    .parent = &S_REQUESTED,
    .tick = car_start_delay_tick,
};

static const sm_state_t S_START_BURST = {
    .name = "start-burst",
    .parent = &S_REQUESTED,
    .enter = start_burst_enter,
    .tick = start_burst_tick,
};

static const sm_state_t S_WAIT_CONDITIONING_MODE = {
    .name = "wait-conditioning-mode",
    .parent = &S_REQUESTED,
    .tick = wait_conditioning_mode_tick,
};

static const sm_state_t S_WAIT_STARTING = {
    .name = "wait-starting",
    .parent = &S_REQUESTED,
    .tick = wait_starting_tick,
    .event = wait_starting_event,
};

static const sm_state_t S_WAIT_STARTED = {
    .name = "wait-started",
    .parent = &S_REQUESTED,
    .tick = wait_started_tick,
    .event = wait_started_event,
};

static const sm_state_t S_ACTIVE = {
    .name = "active",
    .parent = &S_REQUESTED,
    .event = active_event,
};

static const sm_state_t S_MANAGED = {
    .name = "managed",
    .parent = &S_REQUESTED,
    .ctx = &managed,
    .ctx_size = sizeof(managed),
    .enter = managed_enter,
    .tick = managed_tick,
    .event = managed_event,
};

static const sm_state_t S_STOPPING = {
    .name = "stopping",
    .initial = &S_STOP_BURST,
    .ctx = &stopping,
    .ctx_size = sizeof(stopping),
    .enter = stopping_enter,
    .event = stopping_event,
};

static const sm_state_t S_STOP_BURST = {
    .name = "stop-burst",
    .parent = &S_STOPPING,
    .enter = stop_burst_enter,
    .tick = stop_burst_tick,
    .event = stop_burst_event,
};

static const sm_state_t S_WAIT_STOPPED = {
    .name = "wait-stopped",
    .parent = &S_STOPPING,
    .tick = wait_stopped_tick,
    .event = wait_stopped_event,
};

// ********************* global hooks *********************

static void update_active_option_code(void) {
    uint8_t opt_code = 0U;
    if (sm_in(&precon_sm, &S_REQUESTED)) {
        if (precon_mode == ONCE) {
            opt_code = 1U;
        } else if (precon_mode == CONTINUOUS) {
            opt_code = 2U;
        } else {
            opt_code = 3U;
        }
    }
    atomic_store_explicit(&s_active_option_code, opt_code, memory_order_relaxed);
}

static int64_t s_last_power_status_us = 0;

static void precondition_global_tick(sm_t *sm) {
    track_popup_tick();

    // If the CAN bus went to sleep while ready_status was still READY, transition cleanly to NOT_READY
    if (car_in_ready() && s_last_power_status_us != 0
            && ts_elapsed(sm_now(sm), s_last_power_status_us) >= 2500000LL) {
        ESP_LOGI(TAG, "0x038 timeout (CAN bus asleep) -> car power: off");
        platform.ready_status = READY_STATUS_NOT_READY;
        platform.car_in_utility = false;
        update_precon_blocker(PRECONDITION_BLOCK_UTILITY_MODE, false);
        sm_send_event(sm, EV_CAR_NOT_READY);
    }

    // Drain cross-task start/stop/toggle requests on the CAN task so the HSM stays single-writer
    precon_req_t req = {0};
    if (precondition_toggle_queue != NULL
            && xQueueReceive(precondition_toggle_queue, &req, 0) == pdTRUE) {
        bool mode_changed = false;
        if (req.mode >= 0 && req.mode <= 2 && (precon_mode_t)req.mode != precon_mode) {
            // Clear the old mode's repeating latch before switching modes so NVS/RAM never leaks
            if (precon_mode == PERSISTENT) {
                persistent_settings_set_precon_enabled(false);
            } else if (precon_mode == CONTINUOUS) {
                continuous_enabled = false;
            }
            precon_mode = (precon_mode_t)req.mode;
            mode_changed = true;
        }
        if (req.cmd == 1) {
            sm_send_event(&precon_sm, EV_TOGGLE);
        } else if (req.cmd == 2) {
            if (sm_in(&precon_sm, &S_IDLE)
                    || sm_in(&precon_sm, &S_STOPPING)
                    || sm_in(&precon_sm, &S_MANAGED)
                    || sm_in(&precon_sm, &S_CAR_START_DELAY)) {
                sm_transition(&precon_sm, &S_REQUESTED);
            } else if (sm_in(&precon_sm, &S_REQUESTED) && mode_changed) {
                if (repeating_mode()) {
                    set_repeating_enabled(true);
                }
                show_request_started_notice();
            }
        } else if (req.cmd == 3) {
            if (sm_in(&precon_sm, &S_REQUESTED)) {
                sm_transition_arg(&precon_sm, &S_STOPPING, STOP_REASON_USER);
            }
        }
    }

    update_active_option_code();
}

static void precondition_global_rx(sm_t *sm, const twai_message_t *to_push, can_bus_t rx_bus) {
    track_popup_rx(to_push, rx_bus);

    // 0x038/0x00C03503 power status: low nibble of byte 0 reads 0x04 in READY
    if (IS_POWER_STATUS_FRAME(to_push->identifier)
            && rx_bus == CAR_BUS
            && to_push->data_length_code >= 1U) {
        s_last_power_status_us = sm_now(sm);
        ready_status_t ready = POWER_STATUS_READY(to_push->data[0])
                               ? READY_STATUS_READY : READY_STATUS_NOT_READY;
        bool was_ready = car_in_ready();
        bool is_ready = (ready == READY_STATUS_READY);
        platform.ready_status = ready;
        if (is_ready != was_ready) {
            ESP_LOGI(TAG, "car power: %s", is_ready ? "ready" : "off");
            platform.car_in_utility = false;
            update_precon_blocker(PRECONDITION_BLOCK_UTILITY_MODE, false);
            sm_send_event(sm, is_ready ? EV_CAR_READY : EV_CAR_NOT_READY);
        }
    }

    // Only act on the first utility request: repeat frames must not revert a
    // preconditioning request the user makes while utility mode is on.
    if (rx_bus == HEAD_UNIT_BUS
            && is_utility_request(to_push)
            && !platform.car_in_utility) {
        platform.car_in_utility = true;
        update_precon_blocker(
            PRECONDITION_BLOCK_UTILITY_MODE,
            ready_status_available()
        );
        sm_send_event(sm, EV_UTILITY_MODE);
    }

    // 0x2AD (Ioniq 5 / EV6) or 29-bit 0x0A82AA03 (Ioniq 6): D2 & 0x1F
    //   0x01 = off/idle, 0x05 = starting, 0x15 = fully running
    if (IS_STATUS_FRAME(to_push->identifier)
            && rx_bus == CAR_BUS
            && to_push->data_length_code >= 2U) {
        uint8_t status = to_push->data[1];
        if (STATUS_STARTED(status)) {
            platform.precon_status = PRECON_STATUS_STARTED;
            sm_send_event(sm, EV_STATUS_STARTED);
        } else if (STATUS_STARTING(status)) {
            platform.precon_status = PRECON_STATUS_STARTING;
            sm_send_event(sm, EV_STATUS_STARTING);
        } else if (STATUS_IDLE(status)) {
            platform.precon_status = PRECON_STATUS_IDLE;
            sm_send_event(sm, EV_STATUS_IDLE);
        }

        if (to_push->identifier == 0x0A82AA03U) {
            s_is_ioniq6 = true;
        }
    }

    if (IS_BATTERY_TEMPERATURE_FRAME(to_push->identifier)
            && rx_bus == CAR_BUS
            && to_push->data_length_code >= BATTERY_TEMPERATURE_DATA_LENGTH) {
        s_battery_temp.min_c = (int8_t)to_push->data[BATTERY_TEMPERATURE_MIN_INDEX];
        s_battery_temp.max_c = (int8_t)to_push->data[BATTERY_TEMPERATURE_MAX_INDEX];
        s_battery_temp.updated_at_us = sm_now(sm);
        s_battery_temp.valid = true;

        update_precon_blocker(
            PRECONDITION_BLOCK_BATTERY_WARM,
            s_battery_temp.min_c >= PRECONDITION_BATTERY_TEMPERATURE_CUTOFF_C
        );
        sm_send_event(sm, EV_TEMPERATURE_FRAME);
    }

    if (IS_BATTERY_SOC_FRAME(to_push->identifier)
            && rx_bus == CAR_BUS
            && to_push->data_length_code >= BATTERY_SOC_DATA_LENGTH) {
        s_battery_soc.raw = to_push->data[BATTERY_SOC_INDEX];
        s_battery_soc.updated_at_us = sm_now(sm);
        s_battery_soc.valid = true;

        bool became_low = update_precon_blocker(
            PRECONDITION_BLOCK_BATTERY_LOW_SOC,
            s_battery_soc.raw < PRECONDITION_BATTERY_SOC_CUTOFF_RAW
        );
        if (became_low) {
            sm_send_event(sm, EV_SOC_BECAME_LOW);
        }
    }

    // 0x25D / 0x09425A03 D6 bit 7: latched battery conditioning mode (0x80=ON, 0x40=OFF)
    if (IS_CONDITIONING_MODE_FRAME(to_push->identifier)
            && rx_bus == CAR_BUS
            && to_push->data_length_code >= CONDITIONING_MODE_DATA_LENGTH) {
        platform.conditioning_mode =
            (to_push->data[CONDITIONING_MODE_INDEX] & CONDITIONING_MODE_ENABLED_MASK) != 0U
            ? CONDITIONING_MODE_ENABLED : CONDITIONING_MODE_DISABLED;
        (void)update_precon_blocker(
            PRECONDITION_BLOCK_CONDITIONING_MODE_OFF,
            platform.conditioning_mode == CONDITIONING_MODE_DISABLED
        );
    }
}

static fwd_result_t precondition_global_fwd(sm_t *sm, twai_message_t *to_send,
                                            can_bus_t fwd_bus) {
    (void)sm;
    return track_popup_fwd(to_send, fwd_bus);
}

static const sm_hooks_t precondition_global_hooks = {
    .tick = precondition_global_tick,
    .rx = precondition_global_rx,
    .fwd = precondition_global_fwd,
};

// ********************* public API *********************

static void precondition_enqueue_req(uint8_t cmd, int8_t mode) {
    if (precondition_toggle_queue == NULL) {
        return;
    }
    precon_req_t req = { .cmd = cmd, .mode = mode };
    xQueueOverwrite(precondition_toggle_queue, &req);
}

const char *precondition_get_active_option_label(void) {
    switch (atomic_load_explicit(&s_active_option_code, memory_order_relaxed)) {
        case 1U:
            return "Single Cycle";
        case 2U:
            return "Continuous";
        case 3U:
            return "Persistent";
        default:
            return "Cancel / Off";
    }
}

void precondition_execute_action(const char *mode, const char *action) {
    if (action != NULL && (strcasecmp(action, "stop") == 0
            || strcasecmp(action, "cancel") == 0
            || strcasecmp(action, "off") == 0)) {
        precondition_enqueue_req(3U, -1);
        return;
    }
    if (action != NULL && strcasecmp(action, "toggle") == 0) {
        precondition_enqueue_req(1U, -1);
        return;
    }
    if (mode != NULL && (strcasecmp(mode, "cancel") == 0
            || strcasecmp(mode, "off") == 0)) {
        precondition_enqueue_req(3U, -1);
        return;
    }

    int8_t m = PERSISTENT;
    if (mode != NULL) {
        if (strcasecmp(mode, "continuous") == 0) m = CONTINUOUS;
        else if (strcasecmp(mode, "once") == 0 || strcasecmp(mode, "single") == 0) m = ONCE;
        else if (strcasecmp(mode, "persistent") == 0) m = PERSISTENT;
    }
    precondition_enqueue_req(2U, m);
}

void precondition_init(void) {
    precon_mode = PERSISTENT;
    precon_blockers = PRECONDITION_BLOCK_NONE;
    memset(&platform, 0, sizeof(platform));
    memset(&s_battery_temp, 0, sizeof(s_battery_temp));
    memset(&s_battery_soc, 0, sizeof(s_battery_soc));
    s_is_ioniq6 = false;
    s_last_power_status_us = 0;

    persistent_settings_init();

    precondition_toggle_queue = xQueueCreate(1, sizeof(precon_req_t));
    configASSERT(precondition_toggle_queue != NULL);
    track_popup_init();
    sm_init(&precon_sm, "precondition", &S_IDLE, &precondition_global_hooks);
    update_active_option_code();
}

// called every 40ms
void precondition_tick(void) {
    sm_tick(&precon_sm);
}

void precondition_can_rx_hook(twai_message_t *to_push, can_bus_t rx_bus) {
    sm_rx(&precon_sm, to_push, rx_bus);
}

fwd_result_t precondition_fwd_hook(twai_message_t *to_send, can_bus_t fwd_bus) {
    return sm_fwd(&precon_sm, to_send, fwd_bus);
}
