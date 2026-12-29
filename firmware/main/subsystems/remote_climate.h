#pragma once

#include <cstdint>
#include <stdbool.h>
#include "esp_err.h"
#include "driver/twai.h"
#include "can.h"
#include "hsm.h"

#ifdef __cplusplus
extern "C" {
#endif

// Option bitmask for remote_climate_start_ex():
//   FRONT_DEFROST -> I-CAN 0x39B byte 3 [1:0] (TMU1_CF_TMU_DEFROSTCTR)
//   REAR_DEFROST / STEERING_HEAT -> M-CAN 0x4A2 byte 2 [7:6] / [5:4] (ALL_HU_GW_E_02)
#define REMOTE_CLIMATE_OPT_FRONT_DEFROST  (1U << 0)
#define REMOTE_CLIMATE_OPT_REAR_DEFROST   (1U << 1)
#define REMOTE_CLIMATE_OPT_STEERING_HEAT  (1U << 2)

// 4-bit seat comfort level nibbles for M-CAN 0x4A2 byte 4 (1-based D5, front) / byte 5 (1-based D6, rear)
#define REMOTE_CLIMATE_SEAT_NONE          0U  // Untouched / not requested
#define REMOTE_CLIMATE_SEAT_OFF           2U  // Explicitly off
#define REMOTE_CLIMATE_SEAT_COOL_LOW      3U  // Ventilation Level 1 (Low)
#define REMOTE_CLIMATE_SEAT_COOL_MED      4U  // Ventilation Level 2 (Medium)
#define REMOTE_CLIMATE_SEAT_COOL_HIGH     5U  // Ventilation Level 3 (High)
#define REMOTE_CLIMATE_SEAT_HEAT_LOW      6U  // Heat Level 1 (Low)
#define REMOTE_CLIMATE_SEAT_HEAT_MED      7U  // Heat Level 2 (Medium)
#define REMOTE_CLIMATE_SEAT_HEAT_HIGH     8U  // Heat Level 3 (High)

typedef struct {
    uint8_t driver;     // 0x4A2 byte 4 [7:4] / D5[7:4] (Front-Left on LHD; REMOTE_CLIMATE_SEAT_*)
    uint8_t passenger;  // 0x4A2 byte 4 [3:0] / D5[3:0] (Front-Right on LHD; REMOTE_CLIMATE_SEAT_*)
    uint8_t rear_left;  // 0x4A2 byte 5 [7:4] / D6[7:4] (REMOTE_CLIMATE_SEAT_*)
    uint8_t rear_right; // 0x4A2 byte 5 [3:0] / D6[3:0] (REMOTE_CLIMATE_SEAT_*)
} remote_climate_seats_t;

typedef struct {
    bool enabled;
    bool temperature;
    bool steering_heat;
    bool seats;
    bool rear_defrost;
    bool front_defrost;
} remote_climate_handoff_cfg_t;

/**
 * @brief Initialize the remote climate subsystem and spawn background FreeRTOS task.
 */
void remote_climate_init(void);

/**
 * @brief Reload remote_climate_handoff split toggle preferences from /spiffs/preferences.json.
 */
void remote_climate_load_preferences(void);

/**
 * @brief Read current remote_climate_handoff split toggle configuration.
 */
void remote_climate_get_handoff_config(remote_climate_handoff_cfg_t* out);

/**
 * @brief Update remote_climate_handoff split toggle configuration (and optionally persist
 *        asynchronously to /spiffs/preferences.json on the internal-DRAM REMOTE_CLIM task).
 */
void remote_climate_set_handoff_config(const remote_climate_handoff_cfg_t* cfg, bool persist);

/**
 * @brief Start E-GMP remote climate using dual-bus M-CAN (0x4F1/0x4A2/0x4DD)
 *        and I-CAN (0x39B TMU session announce, front defrost & heartbeat).
 *
 * Requires I-CAN to be wired in the active bus topology (and M-CAN for the head-unit
 * command burst). Automatically adapts between awake and sleeping vehicle states
 * using live 0x4F1 and 0x2AD feedback, with 1x automatic retry on mismatch.
 *
 * @param target_temp_c Target cabin temperature in Celsius (14.0..32.0, auto-converts >40 F).
 * @param defrost Enable front windshield defrost if true.
 * @param duration_sec Optional auto-stop timer in seconds (0 = let vehicle run autonomously, default 900).
 * @return esp_err_t ESP_OK on success, ESP_ERR_INVALID_STATE if I-CAN/M-CAN is unavailable.
 */
esp_err_t remote_climate_start(float target_temp_c, bool defrost, uint32_t duration_sec);

/**
 * @brief Extended start with full option bitmask (front defrost, rear/side defrost, steering heat).
 */
esp_err_t remote_climate_start_ex(float target_temp_c, uint16_t options, uint32_t duration_sec);

/**
 * @brief Extended start with option bitmask plus M-CAN 0x4A2 seat heating/ventilation nibbles.
 */
esp_err_t remote_climate_start_with_seats(float target_temp_c, uint16_t options,
                                          remote_climate_seats_t seats, uint32_t duration_sec);

/**
 * @brief Stop active remote climate session via the I-CAN 0x39B stop telegram
 *        (class 0x01 phase 0x10 -> class 0x03 phase 0x10 -> class 0x03 phase 0x14).
 *
 * Non-blocking: schedules the stop sequence on the background remote climate task.
 *
 * @return esp_err_t ESP_OK on success, ESP_ERR_INVALID_STATE if I-CAN is unavailable.
 */
esp_err_t remote_climate_stop(void);

/**
 * @brief Feed received CAN frames into remote climate for live awake (0x4F1)
 *        and BMS/climate state (0x2AD) detection.
 */
void remote_climate_rx_hook(const twai_message_t* msg, can_bus_t rx_bus);

/**
 * @brief Feed remote BLE-relay I-CAN frames (e.g. 0x39B) into passive OEM
 *        remote climate handoff tracking without passing a local can_bus_t.
 */
void remote_climate_observe_remote_ican(const twai_message_t* msg);

/**
 * @brief Inline MITM forwarding hook for M-CAN (Head Unit -> Vehicle).
 *        Patches conflicting Head Unit 0x4F1 (D1[5:4]) and 0x4EB (D4[7]=1)
 *        in-place while a remote climate sequence is active.
 */
fwd_result_t remote_climate_fwd_hook(twai_message_t* msg, can_bus_t dst_bus);

/**
 * @brief Check if remote climate is currently active (replaying or session running).
 */
bool remote_climate_is_active(void);

/**
 * @brief Get status of remote climate session.
 */
void remote_climate_get_status(bool* active, float* target_temp, bool* defrost, uint32_t* remaining_sec);

/**
 * @brief Notify remote climate when a paired BLE relay transitions to READY.
 *        Non-blocking: wakes REMOTE_CLIM if a pending_stop is armed for this relay.
 */
void remote_climate_on_relay_ready(const char* relay_id);

#ifdef __cplusplus
}
#endif

