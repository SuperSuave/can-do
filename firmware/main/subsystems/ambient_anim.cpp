#include "ambient_anim.h"
#include "can.h"
#include "can_engine.h"
#include "driver/twai.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <freertos/idf_additions.h>
#include "esp_heap_caps.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>

static const char* TAG = "AMBIENT_ANIM";

// Ground-truth 64-color palette captured directly on E-GMP CAN ID 0x4AD (ambient.csv)
static const uint8_t PALETTE_64[64][4] = {
    {0xF6, 0xFC, 0x63, 0x0F}, // Color 1: Mint Whisper
    {0xE9, 0xFC, 0xD3, 0x0D}, // Color 2: Soft Mint
    {0xDC, 0xFC, 0xC3, 0x0B}, // Color 3: Lime / Mint Glow
    {0xCA, 0xF0, 0x33, 0x09}, // Color 4: Pastel Lime
    {0xA6, 0x88, 0xB3, 0x05}, // Color 5: Yellow Lime
    {0xA8, 0xCC, 0x23, 0x06}, // Color 6: Spring Lime
    {0x95, 0xAC, 0x23, 0x06}, // Color 7: Chartreuse Green
    {0x84, 0x94, 0x23, 0x06}, // Color 8: Fresh Grass
    {0x75, 0x7C, 0x23, 0x06}, // Color 9: Meadow Green
    {0x68, 0x74, 0x23, 0x06}, // Color 10: Leaf Green
    {0x5D, 0x78, 0x93, 0x06}, // Color 11: Emerald Green
    {0x51, 0x84, 0x63, 0x07}, // Color 12: Bright Emerald
    {0x47, 0x9C, 0x53, 0x08}, // Color 13: Mint Green
    {0x3E, 0xB8, 0x83, 0x09}, // Color 14: Seafoam Green
    {0x35, 0xD4, 0x93, 0x0A}, // Color 15: Pastel Mint
    {0x2C, 0xE8, 0xD3, 0x0B}, // Color 16: Light Aqua
    {0x25, 0xE8, 0xF3, 0x0C}, // Color 17: Bright Turquoise
    {0x1E, 0xE8, 0x13, 0x0E}, // Color 18: Deep Turquoise
    {0x19, 0xE8, 0xD3, 0x0E}, // Color 19: Aqua Wave
    {0x14, 0xE8, 0x93, 0x0F}, // Color 20: Pure Cyan
    {0x10, 0xD0, 0xC3, 0x0F}, // Color 21: Electric Cyan
    {0x10, 0x98, 0xC3, 0x0F}, // Color 22: Sky Blue Light
    {0x10, 0x48, 0xC3, 0x0F}, // Color 23: Sky Blue
    {0x10, 0xEC, 0xC2, 0x0F}, // Color 24: Glacier Blue
    {0x10, 0x8C, 0xC2, 0x0F}, // Color 25: Cerulean
    {0x10, 0x28, 0xC2, 0x0F}, // Color 26: Cobalt Light
    {0x10, 0xBC, 0xC1, 0x0F}, // Color 27: Pacific Blue
    {0x10, 0x64, 0x81, 0x0F}, // Color 28: Electric Blue
    {0x10, 0x0C, 0x41, 0x0F}, // Color 29: Royal Blue
    {0x10, 0xB8, 0x20, 0x0F}, // Color 30: Sapphire Blue
    {0x10, 0x80, 0xF0, 0x0E}, // Color 31: Deep Blue
    {0x21, 0x70, 0xF0, 0x0E}, // Color 32: Cobalt Indigo
    {0x2F, 0x70, 0xF0, 0x0E}, // Color 33: Indigo Blue
    {0x40, 0x70, 0xF0, 0x0E}, // Color 34: Blue Violet
    {0x52, 0x70, 0xF0, 0x0E}, // Color 35: Electric Indigo
    {0x64, 0x70, 0xF0, 0x0E}, // Color 36: Lavender Violet
    {0x78, 0x70, 0xF0, 0x0E}, // Color 37: Grape Purple
    {0x88, 0x74, 0xF0, 0x0E}, // Color 38: Electric Purple
    {0x9B, 0x84, 0xF0, 0x0E}, // Color 39: Bright Violet
    {0xA9, 0x8C, 0xF0, 0x0E}, // Color 40: Deep Purple / Violet
    {0xB7, 0x8C, 0xA0, 0x0E}, // Color 41: Amethyst
    {0xC1, 0x84, 0x00, 0x0E}, // Color 42: Royal Purple
    {0xCC, 0x7C, 0x20, 0x0D}, // Color 43: Purple Orchid
    {0xD5, 0x6C, 0x00, 0x0C}, // Color 44: Purple Magenta
    {0xDD, 0x5C, 0xE0, 0x0A}, // Color 45: Bright Magenta
    {0xE4, 0x4C, 0x90, 0x09}, // Color 46: Deep Fuchsia
    {0xEB, 0x38, 0x90, 0x09}, // Color 47: Hot Fuchsia
    {0xEF, 0x28, 0x40, 0x07}, // Color 48: Neon Pink
    {0xF6, 0x18, 0x00, 0x06}, // Color 49: Deep Rose Pink
    {0xFA, 0x10, 0x10, 0x05}, // Color 50: Crimson Pink
    {0xFE, 0x04, 0x50, 0x04}, // Color 51: Crimson Red
    {0xFF, 0xC8, 0xD0, 0x01}, // Color 52: Scarlet Red
    {0xFF, 0x10, 0x31, 0x02}, // Color 53: Vermilion Red-Orange
    {0xFF, 0x40, 0x71, 0x02}, // Color 54: Deep Orange
    {0xFF, 0xA4, 0x01, 0x03}, // Color 55: Bright Orange
    {0xFF, 0xE0, 0x51, 0x03}, // Color 56: Tangerine
    {0xFF, 0x3C, 0xE2, 0x03}, // Color 57: Warm Sunset / Amber
    {0xFF, 0x98, 0x62, 0x04}, // Color 58: Golden Orange
    {0xFF, 0x0C, 0x83, 0x05}, // Color 59: Amber Gold
    {0xFF, 0x34, 0x63, 0x07}, // Color 60: Champagne Gold
    {0xFF, 0x68, 0xE3, 0x09}, // Color 61: Peach Cream
    {0xFF, 0xA0, 0x83, 0x0C}, // Color 62: Warm Ivory
    {0xFE, 0xCC, 0x63, 0x0E}, // Color 63: Warm White
    {0xFF, 0xFC, 0xF3, 0x0F}  // Color 64: Pure White
};

// Decoded 8-bit RGB coordinates from 0x4AD (R=bits 0..7, G=bits 10..17, B=bits 20..27)
static const uint8_t PALETTE_RGB[64][3] = {
    {246, 255, 246}, {233, 255, 221}, {220, 255, 188}, {202, 252, 147},
    {166, 226,  91}, {168, 243,  98}, {149, 235,  98}, {132, 229,  98},
    {117, 223,  98}, {104, 221,  98}, { 93, 222, 105}, { 81, 225, 118},
    { 71, 231, 133}, { 62, 238, 152}, { 53, 245, 169}, { 44, 250, 189},
    { 37, 250, 207}, { 30, 250, 225}, { 25, 250, 237}, { 20, 250, 249},
    { 16, 244, 252}, { 16, 230, 252}, { 16, 210, 252}, { 16, 187, 252},
    { 16, 163, 252}, { 16, 138, 252}, { 16, 111, 252}, { 16,  89, 248},
    { 16,  67, 244}, { 16,  46, 242}, { 16,  32, 239}, { 33,  28, 239},
    { 47,  28, 239}, { 64,  28, 239}, { 82,  28, 239}, {100,  28, 239},
    {120,  28, 239}, {136,  29, 239}, {155,  33, 239}, {169,  35, 239},
    {183,  35, 234}, {193,  33, 224}, {204,  31, 210}, {213,  27, 192},
    {221,  23, 174}, {228,  19, 153}, {235,  14, 153}, {239,  10, 116},
    {246,   6,  96}, {250,   4,  81}, {254,   1,  69}, {255,  50,  29},
    {255,  68,  35}, {255,  80,  39}, {255, 105,  48}, {255, 120,  53},
    {255, 143,  62}, {255, 166,  70}, {255, 195,  88}, {255, 205, 118},
    {255, 218, 158}, {255, 232, 200}, {254, 243, 230}, {255, 255, 255}
};

static std::atomic<bool> s_running{false};
static std::atomic<AmbientEffect> s_current_effect{AmbientEffect::NONE};
static std::atomic<uint32_t> s_step_interval_ms{1500};
static TaskHandle_t s_anim_task_handle = nullptr;

static void send_raw_frame(uint32_t id, const uint8_t* data, uint8_t dlc) {
    can_bus_t bus = can_get_mcan_bus();
    if (!can_bus_is_available(bus)) {
        return;
    }
    twai_message_t tx_msg = {};
    tx_msg.identifier = id;
    tx_msg.data_length_code = dlc;
    tx_msg.extd = 0;
    tx_msg.rtr = 0;
    tx_msg.ss = 0; // Allow standard CAN arbitration and ACK retry on M-CAN
    memcpy(tx_msg.data, data, dlc);
    can_send(bus, &tx_msg, pdMS_TO_TICKS(20));
}

void ambient_anim_send_burst(uint32_t can_id, const uint8_t* payload_4bytes) {
    if (!payload_4bytes) return;

    // Stage 1: Active color burst (3 frames @ 40ms OEM Head Unit cadence)
    uint8_t stage1[8] = {
        payload_4bytes[0], payload_4bytes[1], payload_4bytes[2], payload_4bytes[3],
        0x00, 0x00, 0x00, 0x00
    };
    for (int i = 0; i < 3; i++) {
        send_raw_frame(can_id, stage1, 8);
        vTaskDelay(pdMS_TO_TICKS(40));
    }

    // Stage 2: Latch commit frame (3 frames @ 40ms: 00 02 08 20 00 00 00 00)
    const uint8_t stage2[8] = { 0x00, 0x02, 0x08, 0x20, 0x00, 0x00, 0x00, 0x00 };
    for (int i = 0; i < 3; i++) {
        send_raw_frame(can_id, stage2, 8);
        vTaskDelay(pdMS_TO_TICKS(40));
    }
}

bool ambient_anim_get_palette_color(uint8_t index, uint8_t* out_payload) {
    if (index < 1 || index > 64 || !out_payload) return false;
    memcpy(out_payload, PALETTE_64[index - 1], 4);
    return true;
}

uint8_t ambient_anim_find_closest_palette_index(uint8_t r, uint8_t g, uint8_t b) {
    uint8_t best_index = 1;
    uint32_t min_dist_sq = UINT32_MAX;

    for (uint8_t i = 0; i < 64; i++) {
        int dr = (int)r - (int)PALETTE_RGB[i][0];
        int dg = (int)g - (int)PALETTE_RGB[i][1];
        int db = (int)b - (int)PALETTE_RGB[i][2];
        uint32_t dist_sq = (uint32_t)(dr * dr + dg * dg + db * db);
        if (dist_sq < min_dist_sq) {
            min_dist_sq = dist_sq;
            best_index = i + 1; // 1-based index
        }
    }
    return best_index;
}

static void ambient_anim_task(void* pvParameters) {
    ESP_LOGI(TAG, "Ambient lighting animation FreeRTOS worker started");

    uint32_t step_count = 0;

    // Anchor colors for dynamic modes (0-based indices into PALETTE_64)
    const uint8_t* c_blue    = PALETTE_64[27]; // #28 Electric Blue
    const uint8_t* c_red     = PALETTE_64[50]; // #51 Crimson Red
    const uint8_t* c_white   = PALETTE_64[63]; // #64 Pure White

    while (true) {
        if (!s_running.load()) {
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
            continue;
        }

        AmbientEffect eff = s_current_effect.load();
        uint32_t interval = s_step_interval_ms.load();

        switch (eff) {
            case AmbientEffect::RAINBOW_WAVE: {
                // Smooth continuous 64-step progression around the color wheel
                uint8_t idx_dash = (step_count % 64);

                ambient_anim_send_burst(AMBIENT_CAN_ID_DASH, PALETTE_64[idx_dash]);

                uint32_t delay_ms = interval > 0 ? interval : 600;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            case AmbientEffect::FOURTH_JULY_WAVE: {
                // 🎆 3-stage patriotic rotation: Red, White, and Blue
                uint32_t phase = step_count % 3;
                const uint8_t* p_dash = (phase == 0) ? c_red : ((phase == 1) ? c_white : c_blue);

                ambient_anim_send_burst(AMBIENT_CAN_ID_DASH, p_dash);

                uint32_t delay_ms = interval > 0 ? interval : 1200;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            case AmbientEffect::POLICE_STROBE: {
                // 🚨 Fast alternating strobe between Red and Blue
                bool swap = (step_count % 2 == 1);
                const uint8_t* p_dash = swap ? c_blue : c_red;

                ambient_anim_send_burst(AMBIENT_CAN_ID_DASH, p_dash);

                uint32_t delay_ms = interval > 0 ? interval : 350;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            case AmbientEffect::OCEAN_TIDE: {
                // 🌊 Swells through Pure Cyan, Sky Blue, Electric Blue, and Cerulean
                uint8_t ocean_indices[4] = { 19, 22, 27, 24 };
                uint8_t cur = ocean_indices[step_count % 4];

                ambient_anim_send_burst(AMBIENT_CAN_ID_DASH, PALETTE_64[cur]);

                uint32_t delay_ms = interval > 0 ? interval : 1800;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            case AmbientEffect::SUNSET_GLOW: {
                // 🌅 Warm embers flowing from Scarlet Red to Warm Sunset to Amber/Champagne Gold
                uint8_t sunset_indices[4] = { 51, 56, 58, 59 };
                uint8_t cur = sunset_indices[step_count % 4];

                ambient_anim_send_burst(AMBIENT_CAN_ID_DASH, PALETTE_64[cur]);

                uint32_t delay_ms = interval > 0 ? interval : 2000;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            case AmbientEffect::AURORA_BOREALIS: {
                // 🌲 Shifting hues between Spring Lime, Bright Emerald, Turquoise, and Pure Cyan
                uint8_t aurora_indices[4] = { 5, 11, 16, 19 };
                uint8_t cur = aurora_indices[step_count % 4];

                ambient_anim_send_burst(AMBIENT_CAN_ID_DASH, PALETTE_64[cur]);

                uint32_t delay_ms = interval > 0 ? interval : 1800;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            case AmbientEffect::BREATHE: {
                // 💓 Modulate OEM brightness levels (2 -> 5 -> 8 -> 10 -> 8 -> 5) on 0x4AD
                static const uint8_t breathe_frames[6][8] = {
                    { 0x00, 0x02, 0x08, 0xA0, 0x01, 0x00, 0x00, 0x00 }, // Level 2
                    { 0x00, 0x02, 0x08, 0x20, 0x03, 0x00, 0x00, 0x00 }, // Level 5
                    { 0x00, 0x02, 0x08, 0xA0, 0x04, 0x00, 0x00, 0x00 }, // Level 8
                    { 0x00, 0x02, 0x08, 0xA0, 0x05, 0x00, 0x00, 0x00 }, // Level 10 (Max)
                    { 0x00, 0x02, 0x08, 0xA0, 0x04, 0x00, 0x00, 0x00 }, // Level 8
                    { 0x00, 0x02, 0x08, 0x20, 0x03, 0x00, 0x00, 0x00 }  // Level 5
                };
                static const uint8_t latch[8] = { 0x00, 0x02, 0x08, 0x20, 0x00, 0x00, 0x00, 0x00 };
                const uint8_t* frame = breathe_frames[step_count % 6];
                for (int i = 0; i < 3; i++) {
                    send_raw_frame(AMBIENT_CAN_ID_DASH, frame, 8);
                    vTaskDelay(pdMS_TO_TICKS(40));
                }
                for (int i = 0; i < 3; i++) {
                    send_raw_frame(AMBIENT_CAN_ID_DASH, latch, 8);
                    vTaskDelay(pdMS_TO_TICKS(40));
                }

                uint32_t delay_ms = interval > 0 ? interval : 1000;
                vTaskDelay(pdMS_TO_TICKS(delay_ms));
                break;
            }

            default:
                vTaskDelay(pdMS_TO_TICKS(100));
                break;
        }

        step_count++;
    }
}

void ambient_anim_init(void) {
    if (s_anim_task_handle == nullptr) {
        BaseType_t anim_ok = pdFAIL;
#if CONFIG_SPIRAM
        anim_ok = xTaskCreateWithCaps(ambient_anim_task, "AMBIENT_ANIM", 3072, nullptr, 4, &s_anim_task_handle, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
#endif
        if (anim_ok != pdPASS) {
            xTaskCreate(ambient_anim_task, "AMBIENT_ANIM", 3072, nullptr, 4, &s_anim_task_handle);
        }
        ESP_LOGI(TAG, "Ambient lighting animation subsystem initialized");
    }
}

void ambient_anim_start(AmbientEffect effect, uint32_t step_interval_ms) {
    if (effect == AmbientEffect::NONE) {
        ambient_anim_stop();
        return;
    }
    s_current_effect.store(effect);
    s_step_interval_ms.store(step_interval_ms);
    s_running.store(true);
    if (s_anim_task_handle != nullptr) {
        xTaskNotifyGive(s_anim_task_handle);
    }
    ESP_LOGI(TAG, "Started ambient animation effect %d (interval=%lu ms)", (int)effect, (unsigned long)step_interval_ms);
}

bool ambient_anim_start_by_name(const std::string& name) {
    std::string lower = name;
    std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);

    if (lower.rfind("color ", 0) == 0) {
        return false;
    }

    if (lower.find("rainbow") != std::string::npos) {
        ambient_anim_start(AmbientEffect::RAINBOW_WAVE, 600);
        return true;
    }
    if (lower.find("4th") != std::string::npos || lower.find("fourth") != std::string::npos || lower.find("patriotic") != std::string::npos) {
        ambient_anim_start(AmbientEffect::FOURTH_JULY_WAVE, 1200);
        return true;
    }
    if (lower.find("police") != std::string::npos || lower.find("strobe") != std::string::npos) {
        ambient_anim_start(AmbientEffect::POLICE_STROBE, 350);
        return true;
    }
    if (lower.find("ocean") != std::string::npos) {
        ambient_anim_start(AmbientEffect::OCEAN_TIDE, 1800);
        return true;
    }
    if (lower.find("sunset glow") != std::string::npos || lower == "sunset") {
        ambient_anim_start(AmbientEffect::SUNSET_GLOW, 2000);
        return true;
    }
    if (lower.find("aurora") != std::string::npos || lower.find("northern") != std::string::npos) {
        ambient_anim_start(AmbientEffect::AURORA_BOREALIS, 1800);
        return true;
    }
    if (lower.find("breathe") != std::string::npos || lower.find("pulse") != std::string::npos) {
        ambient_anim_start(AmbientEffect::BREATHE, 1000);
        return true;
    }

    return false;
}

void ambient_anim_stop(void) {
    if (s_running.load()) {
        s_running.store(false);
        s_current_effect.store(AmbientEffect::NONE);
        ESP_LOGI(TAG, "Stopped ambient animation task");
    }
}

bool ambient_anim_is_active(void) {
    return s_running.load();
}

std::string ambient_anim_get_effect_name(void) {
    if (!s_running.load()) return "off";
    switch (s_current_effect.load()) {
        case AmbientEffect::RAINBOW_WAVE: return "Rainbow Spectrum Wave";
        case AmbientEffect::FOURTH_JULY_WAVE: return "4th of July Patriotic Wave";
        case AmbientEffect::POLICE_STROBE: return "Police Strobe";
        case AmbientEffect::OCEAN_TIDE: return "Ocean Tide";
        case AmbientEffect::SUNSET_GLOW: return "Sunset Glow";
        case AmbientEffect::AURORA_BOREALIS: return "Northern Lights Aurora";
        case AmbientEffect::BREATHE: return "Ambient Breathe";
        default: return "custom_effect";
    }
}

