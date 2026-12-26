#include "usb_can.h"
#include "serial_cli.h"
#include <unistd.h>
#include <fcntl.h>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include "sdkconfig.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "can_engine.h"
#include "power_mgr.h"
#include "esp_log.h"
#include "driver/usb_serial_jtag_vfs.h"

static const char* TAG = "USB_CAN";

static inline int hex_char_to_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static void usb_can_task(void* pvParameters) {
#if defined(CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG) || defined(CONFIG_ESP_CONSOLE_SECONDARY_USB_SERIAL_JTAG)
    // Disable CRLF conversion on stdin so raw binary or \r does not get mangled
    usb_serial_jtag_vfs_set_rx_line_endings(ESP_LINE_ENDINGS_LF);
#endif

    static constexpr size_t kUsbRxBufSize = 256;
    static constexpr size_t kUsbAccumSize = 1024;
    static constexpr size_t kUsbLineBufSize = 256;
#if CONFIG_SPIRAM
    uint8_t* mem = static_cast<uint8_t*>(
        heap_caps_malloc_prefer(kUsbRxBufSize + kUsbAccumSize + kUsbLineBufSize, 2,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT));
#else
    uint8_t* mem = static_cast<uint8_t*>(malloc(kUsbRxBufSize + kUsbAccumSize + kUsbLineBufSize));
#endif
    if (!mem) {
        ESP_LOGE(TAG, "Failed to allocate USB_CAN buffers");
        vTaskDelete(nullptr);
        return;
    }
    uint8_t* rx_buf = mem;
    uint8_t* accum = mem + kUsbRxBufSize;
    char* line_buf = reinterpret_cast<char*>(mem + kUsbRxBufSize + kUsbAccumSize);
    size_t accum_len = 0;

    ESP_LOGI(TAG, "USB Serial CAN ingestion & CLI task started (SLCAN, GVRET & CLI on COM/USB)");
    serial_cli_init();

    static uint32_t s_injected_count = 0;
    int64_t last_rx_ms = esp_timer_get_time() / 1000LL;

    while (true) {
        errno = 0;
        int n = read(STDIN_FILENO, rx_buf, kUsbRxBufSize);
        if (n > 0) {
            last_rx_ms = esp_timer_get_time() / 1000LL;
            if (accum_len + n <= kUsbAccumSize) {
                memcpy(accum + accum_len, rx_buf, n);
                accum_len += n;
            } else {
                accum_len = 0;
            }

            size_t idx = 0;
            while (idx < accum_len) {
                uint8_t b = accum[idx];

                // 1. Check for binary GVRET (starts with 0xF1)
                if (b == 0xF1) {
                    if (idx + 1 >= accum_len) break;
                    uint8_t cmd = accum[idx + 1];
                    if (cmd == 0x00) {
                        if (idx + 8 > accum_len) break;
                        uint8_t dlc = accum[idx + 7] & 0x0F;
                        if (dlc > 8) dlc = 8;
                        size_t total_len = 8 + dlc + 1;
                        if (idx + total_len > accum_len) break;

                        size_t fpos = idx + 2;
                        uint32_t id = accum[fpos] | (accum[fpos+1] << 8) | 
                                      (accum[fpos+2] << 16) | (accum[fpos+3] << 24);
                        fpos += 4;
                        uint8_t bus = accum[fpos++];
                        can_bus_t target_bus = (bus == 1) ? CAN_BUS_1 : CAN_BUS_0;
                        fpos++; // len
                        twai_message_t tx_msg = {};
                        tx_msg.extd = (id & 0x80000000U) ? 1 : 0;
                        tx_msg.rtr = (id & 0x40000000U) ? 1 : 0;
                        tx_msg.identifier = id & 0x1FFFFFFFU;
                        tx_msg.data_length_code = dlc;
                        for (int d = 0; d < dlc; d++) {
                            tx_msg.data[d] = accum[fpos++];
                        }
                        can_engine_inject_frame(&tx_msg, target_bus);
                        s_injected_count++;
                        if (s_injected_count % 1000 == 0) {
                            ESP_LOGI(TAG, "USB Ingested %lu frames", (unsigned long)s_injected_count);
                        }
                        idx += total_len;
                        continue;
                    } else {
                        idx += 2;
                        continue;
                    }
                }

                // 2. Check for newline-delimited command (SLCAN or Serial CLI)
                size_t eol = idx;
                while (eol < accum_len && accum[eol] != '\r' && accum[eol] != '\n') {
                    eol++;
                }

                if (eol >= accum_len) {
                    // Line is not complete yet, wait for more data
                    if (accum_len >= kUsbAccumSize) {
                        accum_len = 0;
                    }
                    break;
                }

                // Complete line found: accum[idx ... eol - 1]
                bool handled_slcan = false;
                if (b == 't' || b == 'T') {
                    bool is_ext = (b == 'T');
                    size_t id_len = is_ext ? 8 : 3;
                    size_t min_len = 1 + id_len + 1; // prefix + ID + DLC

                    if (eol - idx >= min_len) {
                        uint32_t id = 0;
                        bool valid = true;
                        for (size_t i = 0; i < id_len; i++) {
                            int v = hex_char_to_val((char)accum[idx + 1 + i]);
                            if (v < 0) { valid = false; break; }
                            id = (id << 4) | v;
                        }

                        int dlc = hex_char_to_val((char)accum[idx + 1 + id_len]);
                        if (valid && dlc >= 0 && dlc <= 8 && (eol - idx >= min_len + dlc * 2)) {
                            twai_message_t tx_msg = {};
                            tx_msg.extd = is_ext ? 1 : 0;
                            tx_msg.identifier = id;
                            tx_msg.data_length_code = dlc;

                            size_t dpos = idx + 1 + id_len + 1;
                            for (int d = 0; d < dlc; d++) {
                                int h = hex_char_to_val((char)accum[dpos + d * 2]);
                                int l = hex_char_to_val((char)accum[dpos + d * 2 + 1]);
                                if (h < 0 || l < 0) { valid = false; break; }
                                tx_msg.data[d] = (uint8_t)((h << 4) | l);
                            }

                            if (valid) {
                                can_engine_inject_frame(&tx_msg);
                                s_injected_count++;
                                handled_slcan = true;
                            }
                        }
                    }
                }

                if (!handled_slcan) {
                    // Text command or JSON
                    size_t line_len = eol - idx;
                    if (line_len >= kUsbLineBufSize) line_len = kUsbLineBufSize - 1;
                    memcpy(line_buf, accum + idx, line_len);
                    line_buf[line_len] = '\0';
                    serial_cli_process_line(line_buf, line_len);
                }

                idx = eol + 1;
                while (idx < accum_len && (accum[idx] == '\r' || accum[idx] == '\n')) {
                    idx++;
                }
            }

            if (idx > 0) {
                if (idx < accum_len) {
                    memmove(accum, accum + idx, accum_len - idx);
                    accum_len -= idx;
                } else {
                    accum_len = 0;
                }
            }
        } else {
            const int err = errno;
            const int64_t now_ms = esp_timer_get_time() / 1000LL;
            const bool usb_idle = (now_ms - last_rx_ms) >= 2000LL;
            uint32_t delay_ms = 10U;
            if (n < 0 && err == EIO) {
                // Native USB Serial/JTAG host disconnected (no SOF packets)
                delay_ms = 500U;
            } else if (usb_idle && power_mgr_get_tier() == POWER_TIER_STANDBY) {
                delay_ms = 250U;
            } else if (usb_idle) {
                delay_ms = 50U;
            }
            vTaskDelay(pdMS_TO_TICKS(delay_ms));
        }
    }
}

esp_err_t usb_can_init(void) {
    BaseType_t res = xTaskCreate(usb_can_task, "USB_CAN", 6144, nullptr, 3, nullptr);
    if (res != pdPASS) {
        ESP_LOGE(TAG, "Failed to create USB_CAN task");
        return ESP_FAIL;
    }
    return ESP_OK;
}
