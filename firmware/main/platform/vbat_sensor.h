#pragma once

#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

// Initialize 12V Battery ADC (and optional ignition V_CAR_ON sense ADC)
void vbat_sensor_init(void);

// Read calibrated 12V Battery Voltage (in Volts, e.g. 12.6V)
float vbat_sensor_read(void);

// Get the latest cached battery voltage reading (returns 0.0f if CAN-sourced reading is stale >10s)
float vbat_sensor_get_last(void);
bool vbat_sensor_is_fresh(void);
const char* vbat_sensor_get_last_str(void);
size_t vbat_sensor_get_last_str_copy(char *out, size_t len);
void vbat_sensor_set_from_can(float voltage);

// Optional switched-ignition (V_CAR_ON / PWR_12V_7) ADC sense (WiCAN-EB-S3)
bool vbat_sensor_has_car_on_sense(void);
float vbat_sensor_read_car_on(void);
float vbat_sensor_get_car_on_volts(void);

#ifdef __cplusplus
}
#endif
