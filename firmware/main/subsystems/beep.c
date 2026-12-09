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

#include "beep.h"
#include "can.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#define TAG "beep"

// Nominal time between beep starts, including across queued requests.
#define BEEP_INTERVAL_MS 100U
#define BEEP_RELEASE_DELAY_MS 10U
#define BEEP_FRAME_ID 0x465U
#define BEEP_ACTIVE_VALUE 0x04U
#define BEEP_IDLE_VALUE 0x0CU
#define BEEP_QUEUE_DEPTH 4U
#define BEEP_SEND_ATTEMPTS 3U
#define BEEP_SEND_RETRY_MS 10U
#define BEEP_TASK_STACK_SIZE (3U * 1024U)
#define BEEP_TASK_PRIORITY 5U

_Static_assert(BEEP_INTERVAL_MS > BEEP_RELEASE_DELAY_MS,
               "beep interval must leave time after the release frame");
_Static_assert(pdMS_TO_TICKS(BEEP_RELEASE_DELAY_MS) > 0U
               && pdMS_TO_TICKS(BEEP_INTERVAL_MS - BEEP_RELEASE_DELAY_MS) > 0U,
               "beep timing must fit the FreeRTOS tick resolution");

static QueueHandle_t beep_queue = NULL;

static bool send_frame(uint8_t value) {
    // Head unit is on the MITM module port in bridge mode, and on the primary
    // M-CAN bus in parallel or single-bus mode (matches upstream beep.c).
    can_bus_t beep_bus = can_is_mitm_bridge_active()
        ? can_get_mitm_module_bus()
        : can_get_mcan_bus();
    twai_message_t frame = {
        .identifier = BEEP_FRAME_ID,
        .data_length_code = 8U,
        .data = {0, 0, 0, 0, 0, 0, value, 0},
    };
    for (unsigned attempt = 0U; attempt < BEEP_SEND_ATTEMPTS; attempt++) {
        if (can_send(beep_bus, &frame, 0) == ESP_OK) {
            return true;
        }
        if (attempt + 1U < BEEP_SEND_ATTEMPTS) {
            vTaskDelay(pdMS_TO_TICKS(BEEP_SEND_RETRY_MS));
        }
    }
    ESP_LOGW(TAG, "could not send beep frame 0x%02X", value);
    return false;
}

static void play_sequence(uint8_t count) {
    for (unsigned i = 0U; i < count; i++) {
        bool started = send_frame(BEEP_ACTIVE_VALUE);
        vTaskDelay(pdMS_TO_TICKS(BEEP_RELEASE_DELAY_MS));
        // Attempt the release even if the start failed; abort further beeps
        // after a persistent send failure so a disabled bus cannot stall us.
        bool released = send_frame(BEEP_IDLE_VALUE);
        vTaskDelay(pdMS_TO_TICKS(BEEP_INTERVAL_MS - BEEP_RELEASE_DELAY_MS));
        if (!started || !released) {
            return;
        }
    }
}

static void beep_task(void *arg) {
    (void)arg;
    for (;;) {
        uint8_t count;
        if (xQueueReceive(beep_queue, &count, portMAX_DELAY) == pdTRUE) {
            play_sequence(count);
        }
    }
}

void beep_init(void) {
    beep_queue = xQueueCreate(BEEP_QUEUE_DEPTH, sizeof(uint8_t));
    if (beep_queue == NULL) {
        ESP_LOGE(TAG, "Failed to create beep queue");
        return;
    }
    BaseType_t created = xTaskCreate(beep_task, "beep", BEEP_TASK_STACK_SIZE,
                                     NULL, BEEP_TASK_PRIORITY, NULL);
    if (created != pdPASS) {
        ESP_LOGE(TAG, "Failed to start beep task");
    }
}

bool beep_play(uint8_t count) {
    return beep_queue != NULL && count > 0U
        && xQueueSend(beep_queue, &count, 0) == pdTRUE;
}
