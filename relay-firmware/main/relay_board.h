#pragma once

#include "sdkconfig.h"
#include "board_pins.h"
#include "relay_proto.h"

// ============================================================================
// Relay Board & Hardware Capability Profile
//
// Maps compile-time target + board flags onto dynamic HELLO / Beacon fields:
//   - WiCAN-OBD-C3   (esp32c3)         : 1 port,  fd_mask=0b00 (ports_fd=0x01)
//   - WiCAN-EB-S3    (esp32s3 default) : 2 ports, fd_mask=0b10 (ports_fd=0x22)
//   - S3 DevKit HAT  (esp32s3 devkit)  : 2 ports, fd_mask=0b11 (ports_fd=0x32)
// ============================================================================

static constexpr uint8_t RELAY_FW_MAJOR = 0;
static constexpr uint8_t RELAY_FW_MINOR = 2;
static constexpr uint8_t RELAY_FW_PATCH = 0;

#if CONFIG_IDF_TARGET_ESP32S3
static constexpr uint16_t RELAY_BOARD_CHIP_ID = RELAY_ESP_CHIP_ID_S3;

#if defined(CAN_DO_BOARD_DEVKIT)
static constexpr RelayHwType RELAY_BOARD_HW_TYPE  = RelayHwType::S3_DEVKIT;
static constexpr uint8_t     RELAY_BOARD_PORTS    = 2;
static constexpr uint8_t     RELAY_BOARD_FD_MASK  = 0x03; // Port 0 & Port 1 both MCP2518FD
static constexpr bool        RELAY_PORT0_IS_TWAI  = false;
static constexpr bool        RELAY_PORT1_IS_MCP   = true;
#define RELAY_HAS_BUTTON     1
#define RELAY_BTN_PIN        GPIO_NUM_0                   // DevKit BOOT button (Active LOW)
#define RELAY_BOARD_NAME     "ESP32-S3 DevKit Dual-MCP2518FD Relay"
#else
static constexpr RelayHwType RELAY_BOARD_HW_TYPE  = RelayHwType::WICAN_EB_S3;
static constexpr uint8_t     RELAY_BOARD_PORTS    = 2;
static constexpr uint8_t     RELAY_BOARD_FD_MASK  = 0x02; // Port 0 TWAI Classic, Port 1 MCP2518FD
static constexpr bool        RELAY_PORT0_IS_TWAI  = true;
static constexpr bool        RELAY_PORT1_IS_MCP   = true;
#define RELAY_HAS_BUTTON     0
#define RELAY_BTN_PIN        GPIO_NUM_NC
#define RELAY_BOARD_NAME     "WiCAN-EB-S3 Hybrid TWAI+MCP2518FD Relay"
#endif

#elif CONFIG_IDF_TARGET_ESP32C3
static constexpr uint16_t RELAY_BOARD_CHIP_ID = RELAY_ESP_CHIP_ID_C3;

static constexpr RelayHwType RELAY_BOARD_HW_TYPE  = RelayHwType::WICAN_OBD_C3;
static constexpr uint8_t     RELAY_BOARD_PORTS    = 1;
static constexpr uint8_t     RELAY_BOARD_FD_MASK  = 0x00; // Port 0 on-chip TWAI Classic only
static constexpr bool        RELAY_PORT0_IS_TWAI  = true;
static constexpr bool        RELAY_PORT1_IS_MCP   = false;
#define RELAY_HAS_BUTTON     0
#define RELAY_BTN_PIN        GPIO_NUM_NC                  // WiCAN-OBD-C3 has no user button (GPIO9 is LED_MSG)
#define RELAY_BOARD_NAME     "WiCAN-OBD-C3 Single-Port TWAI Relay"

#else
#error "Unsupported relay-firmware target; build with esp32c3 or esp32s3"
#endif

static inline bool relay_board_button_pressed(void) {
#if RELAY_HAS_BUTTON
    return gpio_get_level(RELAY_BTN_PIN) == 0;
#else
    return false;
#endif
}

static inline void relay_board_init_button(void) {
#if RELAY_HAS_BUTTON
    gpio_config_t cfg = {};
    cfg.intr_type = GPIO_INTR_DISABLE;
    cfg.mode = GPIO_MODE_INPUT;
    cfg.pin_bit_mask = (1ULL << static_cast<unsigned>(RELAY_BTN_PIN));
    cfg.pull_up_en = GPIO_PULLUP_ENABLE;
    cfg.pull_down_en = GPIO_PULLDOWN_DISABLE;
    gpio_config(&cfg);
#endif
}
