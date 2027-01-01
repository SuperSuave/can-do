#include "relay_power.h"
#include "relay_board.h"
#include "relay_can_hal.h"
#include "relay_plan.h"

#include "driver/gpio.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_log.h"
#include "esp_pm.h"
#include "esp_sleep.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include "sdkconfig.h"

#include <atomic>
#include <cmath>

static const char* TAG = "RELAY_PWR";

static constexpr const char* RELAY_NVS_NS               = "relay_cfg";
static constexpr const char* NVS_KEY_BOOT_CNT           = "boot_cnt";
static constexpr const char* NVS_KEY_VBAT_CUTOFF_MV     = "vbat_cut_mv";
static constexpr uint8_t     FACTORY_RESET_BOOT_COUNT   = 3;
static constexpr uint32_t    BOOT_CNT_CLEAR_UPTIME_MS   = 10000U;

// Low-12V protection (§8.4): default 11.5 V, synced from Primary S3 (0 = disabled)
static constexpr uint16_t    VBAT_CAR_MIN_MV            = 5000U;
static constexpr uint16_t    VBAT_LOW_CUTOFF_MV         = 11500U;
static constexpr uint16_t    VBAT_CUTOFF_MIN_MV         = 9000U;
static constexpr uint16_t    VBAT_CUTOFF_MAX_MV         = 12800U;
static constexpr uint32_t    VBAT_SAMPLE_INTERVAL_MS    = 2000U;
static constexpr uint8_t     VBAT_LOW_CONSEC_LIMIT      = 30; // 30 * 2s = 60s
static constexpr uint64_t    LOW_VBAT_DEEP_SLEEP_US     = 30ULL * 60ULL * 1000000ULL;

static adc_oneshot_unit_handle_t s_adc1 = nullptr;
static adc_cali_handle_t s_adc_cali = nullptr;
static adc_channel_t s_vbat_chan = ADC_CHANNEL_0;
static bool s_vbat_enabled = false;
static bool s_vbat_calibrated = false;

static std::atomic<bool>     s_standby{false};
static std::atomic<uint16_t> s_low_vbat_cutoff_mv{VBAT_LOW_CUTOFF_MV};
static std::atomic<uint16_t> s_last_vbat_mv{0};
static std::atomic<bool>     s_factory_reset_req{false};
static bool                  s_boot_cnt_cleared = false;
static uint32_t              s_last_vbat_sample_ms = 0;
static std::atomic<uint8_t>  s_low_vbat_samples{0};
static uint32_t              s_identify_until_ms = 0;
static uint32_t              s_last_led_ms = 0;
static bool                  s_led_phase = false;

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

extern "C" power_tier_t power_mgr_get_tier(void) {
    return s_standby.load(std::memory_order_acquire) ? POWER_TIER_STANDBY : POWER_TIER_ACTIVE;
}

static bool create_cali(adc_channel_t chan, adc_cali_handle_t* out) {
#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    adc_cali_curve_fitting_config_t cfg = {};
    cfg.unit_id = ADC_UNIT_1;
    cfg.chan = chan;
    cfg.atten = VBAT_ADC_ATTEN;
    cfg.bitwidth = ADC_BITWIDTH_DEFAULT;
    return adc_cali_create_scheme_curve_fitting(&cfg, out) == ESP_OK;
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
    (void)chan;
    adc_cali_line_fitting_config_t cfg = {};
    cfg.unit_id = ADC_UNIT_1;
    cfg.atten = VBAT_ADC_ATTEN;
    cfg.bitwidth = ADC_BITWIDTH_DEFAULT;
    return adc_cali_create_scheme_line_fitting(&cfg, out) == ESP_OK;
#else
    (void)chan;
    (void)out;
    return false;
#endif
}

static void delete_cali(adc_cali_handle_t* handle) {
    if (!handle || !*handle) return;
#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    adc_cali_delete_scheme_curve_fitting(*handle);
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
    adc_cali_delete_scheme_line_fitting(*handle);
#endif
    *handle = nullptr;
}

static int read_pin_mv_raw(void) {
    if (!s_adc1) return -1;
    int sum = 0;
    int valid = 0;
    for (int i = 0; i < 8; ++i) {
        int raw = 0;
        if (adc_oneshot_read(s_adc1, s_vbat_chan, &raw) == ESP_OK) {
            sum += raw;
            ++valid;
        }
    }
    if (valid == 0) return -1;
    const int avg = sum / valid;
    int mv = 0;
    if (s_vbat_calibrated && s_adc_cali) {
        adc_cali_raw_to_voltage(s_adc_cali, avg, &mv);
    } else if (VBAT_ADC_ATTEN == ADC_ATTEN_DB_6) {
        mv = (avg * 1750) / 4095;
    } else {
#if CONFIG_IDF_TARGET_ESP32S3
        mv = (avg * 3100) / 4095;
#else
        mv = (avg * 2500) / 4095;
#endif
    }
    return mv;
}

static uint16_t read_vbat_mv_once(void) {
    if (!s_vbat_enabled) return 0;
    const int pin_mv = read_pin_mv_raw();
    if (pin_mv <= 0) return 0;
    const float vbat_mv_f = (static_cast<float>(pin_mv) * VBAT_SCALE_NUM) / VBAT_SCALE_DEN;
    if (vbat_mv_f < 1000.0f || vbat_mv_f > 24000.0f) return 0;
    return static_cast<uint16_t>(std::lround(vbat_mv_f));
}

static void init_vbat_adc(void) {
    if (VBAT_ADC_PIN < 0) return;

    adc_oneshot_unit_init_cfg_t unit_cfg = {};
    unit_cfg.unit_id = ADC_UNIT_1;
    unit_cfg.ulp_mode = ADC_ULP_MODE_DISABLE;
    if (adc_oneshot_new_unit(&unit_cfg, &s_adc1) != ESP_OK) {
        return;
    }

    adc_unit_t unit = ADC_UNIT_1;
    if (adc_oneshot_io_to_channel(VBAT_ADC_PIN, &unit, &s_vbat_chan) != ESP_OK || unit != ADC_UNIT_1) {
        adc_oneshot_del_unit(s_adc1);
        s_adc1 = nullptr;
        return;
    }

    adc_oneshot_chan_cfg_t chan_cfg = {};
    chan_cfg.atten = VBAT_ADC_ATTEN;
    chan_cfg.bitwidth = ADC_BITWIDTH_DEFAULT;
    if (adc_oneshot_config_channel(s_adc1, s_vbat_chan, &chan_cfg) != ESP_OK) {
        adc_oneshot_del_unit(s_adc1);
        s_adc1 = nullptr;
        return;
    }

    s_vbat_calibrated = create_cali(s_vbat_chan, &s_adc_cali);

    // Floating-pin check so bare DevKit boards without a 12V voltage divider don't false-trigger deep sleep
    if (GPIO_IS_VALID_OUTPUT_GPIO(static_cast<gpio_num_t>(VBAT_ADC_PIN))) {
        gpio_pullup_en(static_cast<gpio_num_t>(VBAT_ADC_PIN));
        vTaskDelay(pdMS_TO_TICKS(5));
        const int mv_pu = read_pin_mv_raw();
        gpio_pullup_dis(static_cast<gpio_num_t>(VBAT_ADC_PIN));

        gpio_pulldown_en(static_cast<gpio_num_t>(VBAT_ADC_PIN));
        vTaskDelay(pdMS_TO_TICKS(5));
        const int mv_pd = read_pin_mv_raw();
        gpio_pulldown_dis(static_cast<gpio_num_t>(VBAT_ADC_PIN));

        const int pu_thresh = (VBAT_ADC_ATTEN == ADC_ATTEN_DB_6) ? 1500 : 2200;
        if (mv_pu > pu_thresh && mv_pd >= 0 && mv_pd < 400) {
            delete_cali(&s_adc_cali);
            adc_oneshot_del_unit(s_adc1);
            s_adc1 = nullptr;
            s_vbat_enabled = false;
            ESP_LOGW(TAG, "VBAT GPIO %d floating (PU=%dmV, PD=%dmV); disabling VBAT monitor",
                     (int)VBAT_ADC_PIN, mv_pu, mv_pd);
            return;
        }
        adc_oneshot_config_channel(s_adc1, s_vbat_chan, &chan_cfg);
    }

    s_vbat_enabled = true;
    const uint16_t init_mv = read_vbat_mv_once();
    s_last_vbat_mv.store(init_mv, std::memory_order_release);
    ESP_LOGI(TAG, "VBAT ADC initialized on GPIO %d (initial=%umV)", (int)VBAT_ADC_PIN, (unsigned)init_mv);
}

static void check_boot_factory_reset(void) {
    // 1. Optional physical button held for 3s at boot (DevKit profile)
    if (relay_board_button_pressed()) {
        uint32_t held_ms = 0;
        while (relay_board_button_pressed() && held_ms < 3000U) {
            vTaskDelay(pdMS_TO_TICKS(50));
            held_ms += 50U;
        }
        if (held_ms >= 3000U) {
            ESP_LOGW(TAG, "Button held 3s at boot -> factory reset requested!");
            s_factory_reset_req.store(true, std::memory_order_release);
            return;
        }
    }

    // 2. Buttonless 3x power-cycle within 10s (NVS boot counter, cleared after 10s uptime).
    //    Only count actual power-cycle / external / brownout boots — never software reboots (BLE OTA),
    //    deep sleep timer wakes, or transient panics/WDT resets!
    const esp_reset_reason_t reason = esp_reset_reason();
    const bool is_power_cycle = (reason == ESP_RST_POWERON ||
                                 reason == ESP_RST_EXT ||
                                 reason == ESP_RST_BROWNOUT);
    if (!is_power_cycle) {
        s_boot_cnt_cleared = true;
        return;
    }

    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READWRITE, &h) != ESP_OK) {
        return;
    }
    uint8_t cnt = 0;
    nvs_get_u8(h, NVS_KEY_BOOT_CNT, &cnt);
    ++cnt;
    if (cnt >= FACTORY_RESET_BOOT_COUNT) {
        nvs_set_u8(h, NVS_KEY_BOOT_CNT, 0);
        nvs_commit(h);
        nvs_close(h);
        s_boot_cnt_cleared = true;
        s_factory_reset_req.store(true, std::memory_order_release);
        ESP_LOGW(TAG, "3 quick power cycles detected -> buttonless factory reset requested!");
    } else {
        nvs_set_u8(h, NVS_KEY_BOOT_CNT, cnt);
        nvs_commit(h);
        nvs_close(h);
        ESP_LOGI(TAG, "Boot counter = %u/%u (clears at 10s uptime)",
                 (unsigned)cnt, (unsigned)FACTORY_RESET_BOOT_COUNT);
    }
}

static uint16_t normalize_low_vbat_cutoff_mv(uint16_t mv) {
    if (mv == 0U) return 0U;
    if (mv < VBAT_CUTOFF_MIN_MV) return VBAT_CUTOFF_MIN_MV;
    if (mv > VBAT_CUTOFF_MAX_MV) return VBAT_CUTOFF_MAX_MV;
    return mv;
}

static void load_low_vbat_cutoff_nvs(void) {
    uint16_t cutoff_mv = VBAT_LOW_CUTOFF_MV;
    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READONLY, &h) == ESP_OK) {
        uint16_t stored = VBAT_LOW_CUTOFF_MV;
        if (nvs_get_u16(h, NVS_KEY_VBAT_CUTOFF_MV, &stored) == ESP_OK) {
            cutoff_mv = normalize_low_vbat_cutoff_mv(stored);
        }
        nvs_close(h);
    }
    s_low_vbat_cutoff_mv.store(cutoff_mv, std::memory_order_release);
    if (cutoff_mv == 0U) {
        ESP_LOGI(TAG, "Low-12V deep-sleep cutoff: DISABLED (from NVS)");
    } else {
        ESP_LOGI(TAG, "Low-12V deep-sleep cutoff: %umV", (unsigned)cutoff_mv);
    }
}

void relay_power_init(void) {
    relay_board_init_button();
    check_boot_factory_reset();
    load_low_vbat_cutoff_nvs();
    init_vbat_adc();

#if CONFIG_PM_ENABLE
    esp_pm_config_t pm_cfg = {};
    pm_cfg.max_freq_mhz = CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ;
    pm_cfg.min_freq_mhz = (CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ > 80) ? 80 : CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ;
    pm_cfg.light_sleep_enable = false;
    esp_err_t pm_err = esp_pm_configure(&pm_cfg);
    if (pm_err != ESP_OK) {
        ESP_LOGW(TAG, "esp_pm_configure failed: %s", esp_err_to_name(pm_err));
    } else {
        ESP_LOGI(TAG, "DFS enabled (%d <-> %d MHz)", pm_cfg.max_freq_mhz, pm_cfg.min_freq_mhz);
    }
#endif
}

bool relay_power_factory_reset_requested(void) {
    return s_factory_reset_req.load(std::memory_order_acquire);
}

void relay_power_clear_factory_reset_flag(void) {
    s_factory_reset_req.store(false, std::memory_order_release);
}

void relay_power_set_standby(bool standby) {
    if (s_standby.exchange(standby, std::memory_order_acq_rel) != standby) {
        relay_can_hal_set_standby_hint(standby);
        ESP_LOGI(TAG, "Relay power mode -> %s", standby ? "STANDBY" : "ACTIVE");
    }
}

bool relay_power_is_standby(void) {
    return s_standby.load(std::memory_order_acquire);
}

void relay_power_set_low_vbat_cutoff_mv(uint16_t cutoff_mv) {
    const uint16_t norm = normalize_low_vbat_cutoff_mv(cutoff_mv);
    const uint16_t prev = s_low_vbat_cutoff_mv.exchange(norm, std::memory_order_acq_rel);
    if (prev == norm) {
        return;
    }
    s_low_vbat_samples.store(0, std::memory_order_relaxed);
    nvs_handle_t h;
    if (nvs_open(RELAY_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_u16(h, NVS_KEY_VBAT_CUTOFF_MV, norm);
        nvs_commit(h);
        nvs_close(h);
    }
    if (norm == 0U) {
        ESP_LOGI(TAG, "Synced low-12V deep-sleep cutoff -> DISABLED");
    } else {
        ESP_LOGI(TAG, "Synced low-12V deep-sleep cutoff -> %umV", (unsigned)norm);
    }
}

uint16_t relay_power_get_low_vbat_cutoff_mv(void) {
    return s_low_vbat_cutoff_mv.load(std::memory_order_acquire);
}

void relay_power_start_identify(uint16_t duration_ms) {
    if (duration_ms < 500U) duration_ms = 500U;
    if (duration_ms > 30000U) duration_ms = 30000U;
    uint32_t until = now_ms() + duration_ms;
    s_identify_until_ms = until ? until : 1U;
    ESP_LOGI(TAG, "IDENTIFY LED blink active for %ums", (unsigned)duration_ms);
}

uint16_t relay_power_get_vbat_mv(void) {
    return s_last_vbat_mv.load(std::memory_order_acquire);
}

uint32_t relay_power_get_uptime_s(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000000ULL);
}

static void enter_low_vbat_deep_sleep(uint16_t vbat_mv, uint16_t cutoff_mv) {
    ESP_LOGE(TAG, "Sustained low 12V battery (%umV < %umV for 60s). Entering 30-min deep sleep!",
             (unsigned)vbat_mv, (unsigned)cutoff_mv);
    relay_plan_abort(RELAY_PLAN_ABORT_ANY);
    relay_can_hal_prepare_deep_sleep();
    board_led_power(false);
    board_led_wifi(false);
    board_led_can_set(false);
    esp_sleep_enable_timer_wakeup(LOW_VBAT_DEEP_SLEEP_US);
    vTaskDelay(pdMS_TO_TICKS(50));
    esp_deep_sleep_start();
}

void relay_power_tick(bool ble_paired, bool ble_ready, bool ota_active) {
    const uint32_t ts = now_ms();

    // 1. Clear factory-reset boot counter after 10s of stable uptime
    if (!s_boot_cnt_cleared && ts >= BOOT_CNT_CLEAR_UPTIME_MS) {
        nvs_handle_t h;
        if (nvs_open(RELAY_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
            nvs_set_u8(h, NVS_KEY_BOOT_CNT, 0);
            nvs_commit(h);
            nvs_close(h);
        }
        s_boot_cnt_cleared = true;
    }

    // 2. Sample 12V battery every 2s & enforce low-12V emergency deep sleep (if enabled)
    if (s_vbat_enabled && (ts - s_last_vbat_sample_ms) >= VBAT_SAMPLE_INTERVAL_MS) {
        s_last_vbat_sample_ms = ts;
        const uint16_t mv = read_vbat_mv_once();
        s_last_vbat_mv.store(mv, std::memory_order_release);

        const uint16_t cutoff_mv = s_low_vbat_cutoff_mv.load(std::memory_order_acquire);
        if (cutoff_mv > 0U && mv >= VBAT_CAR_MIN_MV && mv < cutoff_mv) {
            const uint8_t samples = static_cast<uint8_t>(
                s_low_vbat_samples.fetch_add(1, std::memory_order_relaxed) + 1U);
            if (samples >= VBAT_LOW_CONSEC_LIMIT) {
                enter_low_vbat_deep_sleep(mv, cutoff_mv);
            } else if (samples == 1 || (samples % 10) == 0) {
                ESP_LOGW(TAG, "Low 12V warning: %umV < %umV (%u/%u samples)",
                         (unsigned)mv, (unsigned)cutoff_mv,
                         (unsigned)samples, (unsigned)VBAT_LOW_CONSEC_LIMIT);
            }
        } else {
            s_low_vbat_samples.store(0, std::memory_order_relaxed);
        }
    }

    // 3. LED feedback: OTA alternating > IDENTIFY rapid blink > UNPAIRED fast blink > SEARCHING slow pulse > READY solid
    if (ota_active) {
        if ((ts - s_last_led_ms) >= 120U) {
            s_last_led_ms = ts;
            s_led_phase = !s_led_phase;
            board_led_power(true);
            board_led_wifi(s_led_phase);
            board_led_can_set(!s_led_phase);
        }
        return;
    }

    if (s_identify_until_ms != 0 && static_cast<int32_t>(s_identify_until_ms - ts) > 0) {
        if ((ts - s_last_led_ms) >= 100U) {
            s_last_led_ms = ts;
            s_led_phase = !s_led_phase;
            board_led_power(s_led_phase);
            board_led_wifi(s_led_phase);
            board_led_can_set(s_led_phase);
        }
        return;
    }
    if (s_identify_until_ms != 0) {
        s_identify_until_ms = 0;
        board_led_can_set(false);
    }

    if (ble_ready) {
        board_led_power(true);
        board_led_wifi(true);
    } else if (!ble_paired) {
        if ((ts - s_last_led_ms) >= 250U) {
            s_last_led_ms = ts;
            s_led_phase = !s_led_phase;
            board_led_power(true);
            board_led_wifi(s_led_phase);
        }
    } else {
        if ((ts - s_last_led_ms) >= 1000U) {
            s_last_led_ms = ts;
            s_led_phase = !s_led_phase;
            board_led_power(true);
            board_led_wifi(s_led_phase);
        }
    }
}
