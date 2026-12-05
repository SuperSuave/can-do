#pragma once

#include <cstdint>
#include <stdbool.h>
#include "esp_err.h"
#include "driver/twai.h"
#include "can.h"

#ifdef __cplusplus
extern "C" {
#endif

// Option bitmask for remote_climate_start_ex() (matches 0x4A2 payload options)
#define REMOTE_CLIMATE_OPT_FRONT_DEFROST  (1U << 0)
#define REMOTE_CLIMATE_OPT_REAR_DEFROST   (1U << 1)
#define REMOTE_CLIMATE_OPT_STEERING_HEAT  (1U << 2)

/**
 * @brief Initialize the remote climate subsystem and spawn background FreeRTOS task.
 */
void remote_climate_init(void);

/**
 * @brief Start E-GMP remote climate using dual-bus M-CAN (0x4F1/0x4A2/0x0C7/0x4DD)
 *        and I-CAN (0x39B TMU session announce & heartbeat).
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
 * @brief Check if remote climate is currently active (replaying or session running).
 */
bool remote_climate_is_active(void);

/**
 * @brief Get status of remote climate session.
 */
void remote_climate_get_status(bool* active, float* target_temp, bool* defrost, uint32_t* remaining_sec);

#ifdef __cplusplus
}
#endif
