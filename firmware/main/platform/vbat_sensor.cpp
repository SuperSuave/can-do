#include "vbat_sensor.h"
#include "board_pins.h"
#include "parser.h"
#include "api.h"
#include "mqtt_mgr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#if CONFIG_IDF_TARGET_ESP32S3
#include "driver/gpio.h"
#endif
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <freertos/idf_additions.h>
#include "sdkconfig.h"
#include "esp_heap_caps.h"
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <mutex>

static const char* TAG = "VBAT_ADC";
static constexpr int64_t VBAT_CAN_STALE_MS = 10000LL;

static adc_oneshot_unit_handle_t s_adc1_handle = nullptr;
static adc_cali_handle_t s_adc1_cali_handle = nullptr;
static adc_cali_handle_t s_car_on_cali_handle = nullptr;
static adc_channel_t s_adc_channel = ADC_CHANNEL_0;
static adc_channel_t s_car_on_channel = ADC_CHANNEL_0;
static bool s_adc_calibrated = false;
static bool s_car_on_calibrated = false;
static bool s_has_adc_divider = true;
static std::atomic<bool> s_has_car_on_sense{false};
static std::atomic<float> s_last_car_on_val{0.0f};

static std::mutex s_vbat_mutex;
static float s_last_vbat_val = 0.0f;
static char s_last_vbat_str[16] = "Unknown";
static int64_t s_last_can_vbat_ms = 0;
static bool s_has_can_vbat = false;

static float scale_raw_to_volts(int raw_avg, bool calibrated, adc_cali_handle_t cali_handle) {
    int voltage_mv = 0;
    if (calibrated && cali_handle) {
        adc_cali_raw_to_voltage(cali_handle, raw_avg, &voltage_mv);
    } else if (VBAT_ADC_ATTEN == ADC_ATTEN_DB_6) {
        // Nominal full-scale for 6dB attenuation on ESP32-S3 (~1750 mV)
        voltage_mv = (raw_avg * 1750) / 4095;
    } else {
        // Fallback for 12dB attenuation (~3100mV on S3, ~2500mV on C3)
#if CONFIG_IDF_TARGET_ESP32S3
        voltage_mv = (raw_avg * 3100) / 4095;
#else
        voltage_mv = (raw_avg * 2500) / 4095;
#endif
    }
    return (static_cast<float>(voltage_mv) * VBAT_SCALE_NUM) / (VBAT_SCALE_DEN * 1000.0f);
}

static bool create_cali_handle(adc_channel_t chan, adc_cali_handle_t* out_handle) {
#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    adc_cali_curve_fitting_config_t cali_cfg = {};
    cali_cfg.unit_id = ADC_UNIT_1;
    cali_cfg.chan = chan;
    cali_cfg.atten = VBAT_ADC_ATTEN;
    cali_cfg.bitwidth = ADC_BITWIDTH_DEFAULT;
    if (adc_cali_create_scheme_curve_fitting(&cali_cfg, out_handle) == ESP_OK) {
        return true;
    }
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
    (void)chan;
    adc_cali_line_fitting_config_t cali_cfg = {};
    cali_cfg.unit_id = ADC_UNIT_1;
    cali_cfg.atten = VBAT_ADC_ATTEN;
    cali_cfg.bitwidth = ADC_BITWIDTH_DEFAULT;
    if (adc_cali_create_scheme_line_fitting(&cali_cfg, out_handle) == ESP_OK) {
        return true;
    }
#else
    (void)chan;
    (void)out_handle;
#endif
    return false;
}

static void delete_cali_handle(adc_cali_handle_t* handle) {
    if (!handle || !*handle) return;
#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    adc_cali_delete_scheme_curve_fitting(*handle);
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
    adc_cali_delete_scheme_line_fitting(*handle);
#endif
    *handle = nullptr;
}

static float read_adc_channel_volts(adc_channel_t chan, bool calibrated, adc_cali_handle_t cali_handle) {
    if (!s_adc1_handle) return 0.0f;
    int raw_sum = 0;
    const int samples = 8;
    int valid = 0;
    for (int i = 0; i < samples; ++i) {
        int raw = 0;
        if (adc_oneshot_read(s_adc1_handle, chan, &raw) == ESP_OK) {
            raw_sum += raw;
            valid++;
        }
    }
    if (valid == 0) return 0.0f;
    int raw_avg = raw_sum / valid;
    return scale_raw_to_volts(raw_avg, calibrated, cali_handle);
}

static bool is_can_vbat_fresh_locked(void) {
    if (!s_has_can_vbat) return false;
    int64_t now_ms = esp_timer_get_time() / 1000LL;
    return (now_ms - s_last_can_vbat_ms) <= VBAT_CAN_STALE_MS;
}

bool vbat_sensor_is_fresh(void) {
    if (s_has_adc_divider) return true;
    std::lock_guard<std::mutex> lock(s_vbat_mutex);
    return is_can_vbat_fresh_locked();
}

float vbat_sensor_get_last(void) {
    std::lock_guard<std::mutex> lock(s_vbat_mutex);
    if (!s_has_adc_divider && !is_can_vbat_fresh_locked()) {
        return 0.0f;
    }
    return s_last_vbat_val;
}

const char* vbat_sensor_get_last_str(void) {
    return s_last_vbat_str;
}

size_t vbat_sensor_get_last_str_copy(char *out, size_t len) {
    if (!out || len == 0) return 0;
    std::lock_guard<std::mutex> lock(s_vbat_mutex);
    int n = snprintf(out, len, "%s", s_last_vbat_str);
    if (n < 0) {
        out[0] = '\0';
        return 0;
    }
    return (static_cast<size_t>(n) < len) ? static_cast<size_t>(n) : (len - 1);
}

void vbat_sensor_set_from_can(float voltage) {
    if (s_has_adc_divider) return;
    if (voltage >= 5.0f && voltage <= 18.0f) {
        std::lock_guard<std::mutex> lock(s_vbat_mutex);
        s_last_vbat_val = voltage;
        s_last_can_vbat_ms = esp_timer_get_time() / 1000LL;
        s_has_can_vbat = true;
        snprintf(s_last_vbat_str, sizeof(s_last_vbat_str), "%.1f V", voltage);
    }
}

bool vbat_sensor_has_car_on_sense(void) {
    return s_has_car_on_sense.load(std::memory_order_relaxed);
}

float vbat_sensor_read_car_on(void) {
    if (!s_adc1_handle || !s_has_car_on_sense.load(std::memory_order_relaxed)) {
        return 0.0f;
    }
    float v = read_adc_channel_volts(s_car_on_channel, s_car_on_calibrated, s_car_on_cali_handle);
    return (v < 1.0f) ? 0.0f : v;
}

float vbat_sensor_get_car_on_volts(void) {
    return s_last_car_on_val.load(std::memory_order_relaxed);
}

static void vbat_monitor_task(void* arg) {
    ESP_LOGI(TAG, "12V Battery monitor task started");
    float last_vbat = -1.0f;
    bool last_car_on = false;
    char last_mqtt_vbat_str[16] = "";
    int64_t last_mqtt_pub_ms = 0;

    while (true) {
        vTaskDelay(pdMS_TO_TICKS(3000));

        if (s_has_car_on_sense.load(std::memory_order_relaxed)) {
            float v_car = vbat_sensor_read_car_on();
            s_last_car_on_val.store(v_car, std::memory_order_relaxed);
            bool car_on_now = (v_car >= 8.0f);
            if (car_on_now != last_car_on) {
                last_car_on = car_on_now;
                ESP_LOGI(TAG, "Ignition sense (V_CAR_ON): %s (%.2f V)", car_on_now ? "ON" : "OFF", v_car);
            }
        }

        if (!s_has_adc_divider) {
            continue;
        }

        float v = vbat_sensor_read();
        if (v < 5.0f || v > 18.0f) {
            continue;
        }

        char vbat_str[16];
        snprintf(vbat_str, sizeof(vbat_str), "%.1f V", v);
        {
            std::lock_guard<std::mutex> lock(s_vbat_mutex);
            s_last_vbat_val = v;
            snprintf(s_last_vbat_str, sizeof(s_last_vbat_str), "%s", vbat_str);
        }

        // Update catalog entity current_state
        {
            std::lock_guard<std::mutex> lock(g_catalog_mutex);
            for (auto& entity : global_catalog) {
                if (entity.id == "cond_aux_12v_battery") {
                    entity.current_state = vbat_str;
                    break;
                }
            }
        }

        // Broadcast to Web Dashboard WebSocket
        broadcast_ws_state("cond_aux_12v_battery", vbat_str);

        // Publish to MQTT immediately on 0.1 V change, or as a 30 s heartbeat when unchanged
        int64_t now_ms = esp_timer_get_time() / 1000LL;
        if (strcmp(vbat_str, last_mqtt_vbat_str) != 0 || (now_ms - last_mqtt_pub_ms >= 30000LL)) {
            mqtt_mgr_publish_vbat(v);
            snprintf(last_mqtt_vbat_str, sizeof(last_mqtt_vbat_str), "%s", vbat_str);
            last_mqtt_pub_ms = now_ms;
        }

        if (std::abs(v - last_vbat) >= 0.2f) {
            ESP_LOGI(TAG, "12V Battery Voltage: %.2f V", v);
            last_vbat = v;
        }
    }
}

void vbat_sensor_init(void) {
    if (VBAT_ADC_PIN < 0 && VCAR_ON_ADC_PIN < 0) {
        s_has_adc_divider = false;
        ESP_LOGI(TAG, "VBAT ADC disabled (no pins configured); relying on CAN 12V telemetry");
        return;
    }

    adc_oneshot_unit_init_cfg_t init_config = {};
    init_config.unit_id = ADC_UNIT_1;
    init_config.ulp_mode = ADC_ULP_MODE_DISABLE;

    esp_err_t ret = adc_oneshot_new_unit(&init_config, &s_adc1_handle);
    if (ret != ESP_OK) {
        s_has_adc_divider = false;
        ESP_LOGE(TAG, "Failed to initialize ADC1 unit (%s)", esp_err_to_name(ret));
        return;
    }

    adc_oneshot_chan_cfg_t chan_cfg = {};
    chan_cfg.atten = VBAT_ADC_ATTEN;
    chan_cfg.bitwidth = ADC_BITWIDTH_DEFAULT;

    if (VBAT_ADC_PIN >= 0) {
        adc_unit_t adc_unit = ADC_UNIT_1;
        ret = adc_oneshot_io_to_channel(VBAT_ADC_PIN, &adc_unit, &s_adc_channel);
        if (ret != ESP_OK || adc_unit != ADC_UNIT_1) {
            s_has_adc_divider = false;
            ESP_LOGW(TAG, "VBAT_ADC_PIN (GPIO %d) is not an ADC1 pin (%s)", (int)VBAT_ADC_PIN, esp_err_to_name(ret));
        } else {
            ret = adc_oneshot_config_channel(s_adc1_handle, s_adc_channel, &chan_cfg);
            if (ret != ESP_OK) {
                s_has_adc_divider = false;
                ESP_LOGE(TAG, "Failed to configure ADC1 channel %d (%s)", (int)s_adc_channel, esp_err_to_name(ret));
            } else {
                s_adc_calibrated = create_cali_handle(s_adc_channel, &s_adc1_cali_handle);
                if (s_adc_calibrated) {
                    ESP_LOGI(TAG, "VBAT ADC1 calibrated");
                } else {
                    ESP_LOGW(TAG, "VBAT ADC1 calibration scheme unavailable, falling back to nominal scaling");
                }

#if CONFIG_IDF_TARGET_ESP32S3
                // Detect floating/unwired ADC pin on prototype boards so phantom noise doesn't gate UDS or power_mgr.
                if (GPIO_IS_VALID_OUTPUT_GPIO((gpio_num_t)VBAT_ADC_PIN)) {
                    auto read_pin_mv = []() -> int {
                        int raw_sum = 0;
                        int valid = 0;
                        for (int i = 0; i < 4; ++i) {
                            int raw = 0;
                            if (adc_oneshot_read(s_adc1_handle, s_adc_channel, &raw) == ESP_OK) {
                                raw_sum += raw;
                                valid++;
                            }
                        }
                        if (valid == 0) return -1;
                        int raw_avg = raw_sum / valid;
                        int mv = 0;
                        if (s_adc_calibrated && s_adc1_cali_handle) {
                            adc_cali_raw_to_voltage(s_adc1_cali_handle, raw_avg, &mv);
                        } else if (VBAT_ADC_ATTEN == ADC_ATTEN_DB_6) {
                            mv = (raw_avg * 1750) / 4095;
                        } else {
                            mv = (raw_avg * 3100) / 4095;
                        }
                        return mv;
                    };

                    gpio_pullup_en((gpio_num_t)VBAT_ADC_PIN);
                    vTaskDelay(pdMS_TO_TICKS(5));
                    int mv_pu = read_pin_mv();
                    gpio_pullup_dis((gpio_num_t)VBAT_ADC_PIN);

                    gpio_pulldown_en((gpio_num_t)VBAT_ADC_PIN);
                    vTaskDelay(pdMS_TO_TICKS(5));
                    int mv_pd = read_pin_mv();
                    gpio_pulldown_dis((gpio_num_t)VBAT_ADC_PIN);

                    const int pu_thresh_mv = (VBAT_ADC_ATTEN == ADC_ATTEN_DB_6) ? 1500 : 2600;
                    if (mv_pu > pu_thresh_mv && mv_pd >= 0 && mv_pd < 400) {
                        s_has_adc_divider = false;
                        delete_cali_handle(&s_adc1_cali_handle);
                        s_adc_calibrated = false;
                        ESP_LOGW(TAG, "VBAT GPIO %d appears floating (PU=%dmV, PD=%dmV); disabling VBAT ADC and using CAN 12V telemetry",
                                 (int)VBAT_ADC_PIN, mv_pu, mv_pd);
                    } else {
                        // Restore pure high-Z analog configuration when an external divider is present
                        adc_oneshot_config_channel(s_adc1_handle, s_adc_channel, &chan_cfg);
                    }
                }
#endif
            }
        }
    } else {
        s_has_adc_divider = false;
    }

    if (VCAR_ON_ADC_PIN >= 0) {
        adc_unit_t car_unit = ADC_UNIT_1;
        ret = adc_oneshot_io_to_channel(VCAR_ON_ADC_PIN, &car_unit, &s_car_on_channel);
        if (ret == ESP_OK && car_unit == ADC_UNIT_1 &&
            adc_oneshot_config_channel(s_adc1_handle, s_car_on_channel, &chan_cfg) == ESP_OK) {
            s_car_on_calibrated = create_cali_handle(s_car_on_channel, &s_car_on_cali_handle);
            s_has_car_on_sense.store(true, std::memory_order_relaxed);
            ESP_LOGI(TAG, "V_CAR_ON ignition sense ADC initialized on GPIO %d (ADC1_CH%d)",
                     (int)VCAR_ON_ADC_PIN, (int)s_car_on_channel);
        } else {
            ESP_LOGW(TAG, "Failed to initialize V_CAR_ON ADC on GPIO %d (%s)",
                     (int)VCAR_ON_ADC_PIN, esp_err_to_name(ret));
        }
    }

    if (!s_has_adc_divider && !s_has_car_on_sense.load(std::memory_order_relaxed)) {
        adc_oneshot_del_unit(s_adc1_handle);
        s_adc1_handle = nullptr;
        return;
    }

    if (s_has_adc_divider) {
        ESP_LOGI(TAG, "12V Battery ADC initialized on GPIO %d (ADC1_CH%d, scale=%.2fx)",
                 (int)VBAT_ADC_PIN, (int)s_adc_channel, VBAT_SCALE_NUM / VBAT_SCALE_DEN);
    }

    // Spawn 24/7 background voltage monitor task (no Flash/NVS/DMA calls -> safe on PSRAM stack)
    BaseType_t vbat_ok = pdFAIL;
#if CONFIG_SPIRAM
    vbat_ok = xTaskCreateWithCaps(vbat_monitor_task, "VBAT_MON", 4096, nullptr, 2, nullptr, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
#endif
    if (vbat_ok != pdPASS) {
        xTaskCreate(vbat_monitor_task, "VBAT_MON", 4096, nullptr, 2, nullptr);
    }
}

float vbat_sensor_read(void) {
    if (!s_adc1_handle || !s_has_adc_divider) return 0.0f;
    return read_adc_channel_volts(s_adc_channel, s_adc_calibrated, s_adc1_cali_handle);
}
