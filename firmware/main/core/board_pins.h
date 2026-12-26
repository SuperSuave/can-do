#pragma once

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "hal/adc_types.h"

#ifdef __cplusplus
extern "C" {
#endif
void board_can_set_standby(bool standby);
bool board_can_is_standby(void);
#ifdef __cplusplus
}
#endif

#if CONFIG_IDF_TARGET_ESP32S3

#if defined(CAN_DO_BOARD_DEVKIT)

// =========================================================================
// ESP32-S3 DevKitC-1-N8R2 + Waveshare 2-CH Isolated CAN FD HAT
// 10-Pin Header Alignment (Scooted down 2 pins: GPIO 6 through GPIO 9)
// =========================================================================

// Channel 1 (CAN FD / 500kbps nominal + 2Mbps data phase) - Top 5 pins of header
#define CAN1_SPI_HOST       SPI3_HOST
#define CAN1_INT_PIN        GPIO_NUM_6    // HAT Pin 1: INT_1
#define CAN1_CS_PIN         GPIO_NUM_7    // HAT Pin 2: CE_1
#define CAN1_SPI_SCK_PIN    GPIO_NUM_15   // HAT Pin 3: SCLK_1
#define CAN1_SPI_MOSI_PIN   GPIO_NUM_16   // HAT Pin 4: MOSI_1
#define CAN1_SPI_MISO_PIN   GPIO_NUM_17   // HAT Pin 5: MISO_1
#define CAN1_STB_PIN        GPIO_NUM_NC
#define CAN1_SPI_CLOCK_HZ   (10 * 1000 * 1000)

// Channel 0 (Standard CAN 2.0B / 500kbps) - Bottom 5 pins of header
#define CAN0_SPI_HOST       SPI2_HOST
#define CAN0_INT_PIN        GPIO_NUM_18   // HAT Pin 6: INT_0
#define CAN0_CS_PIN         GPIO_NUM_8    // HAT Pin 7: CE_0
#define CAN0_SPI_SCK_PIN    GPIO_NUM_3    // HAT Pin 8: SCLK_0
#define CAN0_SPI_MOSI_PIN   GPIO_NUM_46   // HAT Pin 9: MOSI_0
#define CAN0_SPI_MISO_PIN   GPIO_NUM_9    // HAT Pin 10: MISO_0
#define CAN0_SPI_CLOCK_HZ   (10 * 1000 * 1000)

// Fallback internal TWAI pins (if external MCP2518FD not detected)
#define CAN_TX_PIN          GPIO_NUM_13
#define CAN_RX_PIN          GPIO_NUM_14
#define CAN_STB_PIN         GPIO_NUM_NC

// DevKitC-1 Onboard Status LED (Active HIGH)
#define LED_POWER_PIN        GPIO_NUM_48
#define LED_POWER_ACTIVE_LOW 0
#define LED_WIFI_PIN         GPIO_NUM_NC
#define LED_MSG_PIN          GPIO_NUM_NC

#define VBAT_ADC_PIN        GPIO_NUM_1
#define VCAR_ON_ADC_PIN     GPIO_NUM_NC
#define VBAT_ADC_ATTEN      ADC_ATTEN_DB_12
#define VBAT_SCALE_NUM      116.0f
#define VBAT_SCALE_DEN      16.0f

#define BOARD_INIT_LOG_MSG  "ESP32-S3 DevKit Dual-CAN hardware initialized (Waveshare 2-CH CAN FD)"

#else

// =========================================================================
// Official MeatPi WiCAN-EB-S3 (WiCAN-EB-FD: ESP32-S3-WROOM-1 N16R8)
// Hybrid Dual-CAN: On-chip TWAI (Bus 0) + SPI MCP2518FD (Bus 1)
// =========================================================================

// Channel 0 (On-chip TWAI -> SN65HVD233 U2, OBD pins 6/14, Vehicle M-CAN)
#define CAN0_INT_PIN        GPIO_NUM_NC
#define CAN_TX_PIN          GPIO_NUM_2
#define CAN_RX_PIN          GPIO_NUM_1
#define CAN_STB_PIN         GPIO_NUM_11   // Active LOW: 0 = Normal, 1 = Standby (10k pull-up)

// Channel 1 (MCP2518FD U57 on SPI2 -> TCAN3413 U4, OBD pins 12/13, Head Unit CAN FD)
#define CAN1_SPI_HOST       SPI2_HOST
#define CAN1_INT_PIN        GPIO_NUM_7
#define CAN1_CS_PIN         GPIO_NUM_18
#define CAN1_SPI_SCK_PIN    GPIO_NUM_17
#define CAN1_SPI_MOSI_PIN   GPIO_NUM_16
#define CAN1_SPI_MISO_PIN   GPIO_NUM_15
#define CAN1_STB_PIN        GPIO_NUM_12   // Active LOW: 0 = Normal, 1 = Standby (10k pull-up)
#define CAN1_SPI_CLOCK_HZ   (16 * 1000 * 1000)

// WiCAN-EB-S3 Status LEDs (all Active LOW: 0 = ON, 1 = OFF)
#define LED_POWER_PIN        GPIO_NUM_42  // Blue Power LED
#define LED_POWER_ACTIVE_LOW 1
#define LED_WIFI_PIN         GPIO_NUM_41  // Green Wi-Fi LED
#define LED_MSG_PIN          GPIO_NUM_40  // Yellow CAN Activity LED

// Voltage dividers: R1=62k, R2=6.2k (11.0x) with 6dB ADC1 attenuation
#define VBAT_ADC_PIN        GPIO_NUM_4    // ADC1_CH3: Permanent 12V battery
#define VCAR_ON_ADC_PIN     GPIO_NUM_5    // ADC1_CH4: Switched ignition (PWR_12V_7 / MODULE5)
#define VBAT_ADC_ATTEN      ADC_ATTEN_DB_6
#define VBAT_SCALE_NUM      68200.0f
#define VBAT_SCALE_DEN      6200.0f

#define BOARD_INIT_LOG_MSG  "WiCAN-EB-S3 hardware initialized: Power LED ON, CAN0/CAN1 transceivers enabled"

#endif

#else

// =========================================================================
// MeatPi WiCAN-OBD (ESP32-C3) Pin Definitions
// =========================================================================
#define CAN_TX_PIN           GPIO_NUM_0
#define CAN_RX_PIN           GPIO_NUM_3
#define CAN_STB_PIN          GPIO_NUM_6   // Active LOW: 0 = Transceiver ENABLED, 1 = Standby
#define CAN1_STB_PIN         GPIO_NUM_NC

#define LED_POWER_PIN        GPIO_NUM_7   // Left: Power icon (Blue LED, Active HIGH)
#define LED_POWER_ACTIVE_LOW 0
#define LED_WIFI_PIN         GPIO_NUM_8   // Middle: Wi-Fi icon (Green LED, Active LOW)
#define LED_MSG_PIN          GPIO_NUM_9   // Right: Envelope icon (Yellow LED, Active LOW)

#define VBAT_ADC_PIN         GPIO_NUM_4   // OBD Battery voltage ADC
#define VCAR_ON_ADC_PIN      GPIO_NUM_NC
#define VBAT_ADC_ATTEN       ADC_ATTEN_DB_12
#define VBAT_SCALE_NUM       116.0f
#define VBAT_SCALE_DEN       16.0f

#define BOARD_INIT_LOG_MSG   "WiCAN-OBD hardware initialized: Power LED ON, CAN STB=0 enabled"

#endif

static inline void board_led_power(bool on) {
    if (LED_POWER_PIN >= 0) {
        int level = LED_POWER_ACTIVE_LOW ? (on ? 0 : 1) : (on ? 1 : 0);
        gpio_set_level(LED_POWER_PIN, level);
    }
}

static inline void board_led_wifi(bool active) {
    if (LED_WIFI_PIN >= 0) {
        gpio_set_level(LED_WIFI_PIN, active ? 0 : 1);
    }
}

static inline void board_led_can_set(bool on) {
    if (LED_MSG_PIN >= 0) {
        gpio_set_level(LED_MSG_PIN, on ? 0 : 1);
    }
}

static inline void board_led_can_activity(void) {
    static int64_t s_last_toggle_us = 0;
    static bool s_state = false;
    int64_t now_us = esp_timer_get_time();
    if (now_us - s_last_toggle_us >= 50000) {
        s_last_toggle_us = now_us;
        s_state = !s_state;
        if (LED_MSG_PIN >= 0) {
            gpio_set_level(LED_MSG_PIN, s_state ? 0 : 1);
        } else if (LED_POWER_PIN >= 0) {
            board_led_power(s_state);
        }
    }
}

static inline void board_hardware_init(void) {
    uint64_t out_mask = 0;
#define BOARD_PIN_BIT(p) (((p) >= 0) ? (1ULL << ((p) >= 0 ? (unsigned)(p) : 0U)) : 0ULL)
    out_mask |= BOARD_PIN_BIT(CAN_STB_PIN);
    out_mask |= BOARD_PIN_BIT(CAN1_STB_PIN);
    out_mask |= BOARD_PIN_BIT(LED_POWER_PIN);
    out_mask |= BOARD_PIN_BIT(LED_WIFI_PIN);
    out_mask |= BOARD_PIN_BIT(LED_MSG_PIN);
#undef BOARD_PIN_BIT

    if (out_mask != 0) {
        gpio_config_t io_conf = {};
        io_conf.intr_type = GPIO_INTR_DISABLE;
        io_conf.mode = GPIO_MODE_OUTPUT;
        io_conf.pin_bit_mask = out_mask;
        io_conf.pull_down_en = GPIO_PULLDOWN_DISABLE;
        io_conf.pull_up_en = GPIO_PULLUP_DISABLE;
        gpio_config(&io_conf);
    }

    if (CAN_STB_PIN >= 0) {
        gpio_set_level(CAN_STB_PIN, 0);
    }
    if (CAN1_STB_PIN >= 0) {
        gpio_set_level(CAN1_STB_PIN, 0);
        esp_rom_delay_us(30); // TCAN3413: up to 30 us from standby to normal
    }

    board_led_power(true);
    board_led_wifi(false);
    board_led_can_set(false);

    ESP_LOGI("BOARD", "%s", BOARD_INIT_LOG_MSG);
}

static inline void board_prepare_deep_sleep(void) {
#if CONFIG_IDF_TARGET_ESP32S3 && !defined(CAN_DO_BOARD_DEVKIT)
    if (CAN_STB_PIN >= 0) {
        gpio_set_level(CAN_STB_PIN, 1);
    }
    if (CAN1_STB_PIN >= 0) {
        gpio_set_level(CAN1_STB_PIN, 1);
    }
#elif !CONFIG_IDF_TARGET_ESP32S3
    // Keep C3 CAN transceiver STB LOW (0 = enabled) so CAN RX passes bus wake edges
    if (CAN_STB_PIN >= 0) {
        gpio_set_level(CAN_STB_PIN, 0);
    }
#endif
}
