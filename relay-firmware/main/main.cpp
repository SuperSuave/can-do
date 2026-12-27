#include "relay_ble.h"
#include "relay_board.h"
#include "relay_can_hal.h"
#include "relay_ota.h"
#include "relay_plan.h"
#include "relay_power.h"
#include "relay_rx_uds.h"

#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"

static const char* TAG = "RELAY_MAIN";

extern "C" void app_main(void) {
    // 1. Initialize board GPIO (CAN transceivers & LEDs)
    board_hardware_init();

    // 2. Initialize NVS flash
    esp_err_t nvs_err = nvs_flash_init();
    if (nvs_err == ESP_ERR_NVS_NO_FREE_PAGES || nvs_err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        nvs_err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(nvs_err);

    const esp_app_desc_t* app = esp_app_get_description();
    ESP_LOGI(TAG, "=== CAN Do BLE Relay %s (proto v%u.%u.%u, %s) ===",
             (app && app->version[0]) ? app->version : "unknown",
             (unsigned)RELAY_FW_MAJOR, (unsigned)RELAY_FW_MINOR, (unsigned)RELAY_FW_PATCH,
             RELAY_BOARD_NAME);

    // 3. Initialize power, DFS, 12V ADC monitor, and 3x power-cycle factory reset detection
    relay_power_init();

    // 4. Initialize board CAN HAL (TWAI and/or MCP2518FD; puts transceivers in standby when idle)
    ESP_ERROR_CHECK(relay_can_hal_init());

    // 5. Initialize esp_timer TX Plan runner & Phase 2 RX/UDS engine
    relay_plan_init();
    relay_rx_uds_init();

    // 6. Initialize NimBLE Central/Broadcaster state machine
    relay_ble_init(relay_power_factory_reset_requested());

    // 7. Confirm OTA firmware image so bootloader cancels rollback
    const esp_partition_t* running = esp_ota_get_running_partition();
    esp_ota_img_states_t ota_state = ESP_OTA_IMG_UNDEFINED;
    if (running && esp_ota_get_state_partition(running, &ota_state) == ESP_OK &&
        ota_state == ESP_OTA_IMG_PENDING_VERIFY) {
        if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
            ESP_LOGI(TAG, "Confirmed OTA relay firmware boot on '%s'", running->label);
        }
    }

    ESP_LOGI(TAG, "Relay boot complete. Free heap: %lu B (internal DRAM: %lu B)",
             (unsigned long)esp_get_free_heap_size(),
             (unsigned long)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));

    // 8. Cooperative event-driven main loop (immediate wake on ctrl/OTA RX/disconnect;
    //    tighten poll cadence to 2ms during active ISO-TP UDS so 0x30 FC fires within <3ms)
    while (true) {
        relay_ble_tick();
        relay_can_hal_tick();
        relay_power_tick(relay_ble_is_paired(), relay_ble_is_ready(), relay_ota_is_active());
        const uint32_t wait_ms = relay_rx_uds_has_active_uds()
            ? 2U
            : (relay_rx_uds_has_active_rx() ? 5U : 20U);
        relay_ble_wait_event(wait_ms);
    }
}
