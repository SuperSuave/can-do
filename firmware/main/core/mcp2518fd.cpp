#include "mcp2518fd.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "board_pins.h"
#include "power_mgr.h"
#include <atomic>
#include <cstring>
#include <mutex>

static const char* TAG = "MCP2518FD";

static constexpr uint32_t MCP2518FD_CICON_WAKE_FLAGS = (3U << 9) | (1U << 8) | (1U << 6) | (1U << 5); // WFT=3, WAKFIL, PXEDIS, ISOCRCEN
static constexpr uint32_t MCP2518FD_CIINT_NORMAL_IE  = (1U << 17) | (1U << 27); // RXIE | RXOVIE
static constexpr uint32_t MCP2518FD_CIINT_SLEEP_IE   = (1U << 30);              // WAKIE only

static constexpr uint32_t MCP2518FD_OSC_READY_MASK = (1U << 2) | (1U << 10) | (1U << 12); // OSCDIS | OSCRDY | SCLKRDY
static constexpr uint32_t MCP2518FD_OSC_READY_VAL  = (1U << 10) | (1U << 12);             // OSCDIS=0, OSCRDY=1, SCLKRDY=1

static std::mutex s_stb_mutex;
static std::atomic<bool> s_can_transceiver_standby{false};
static std::mutex s_standby_op_mutex;
static std::atomic<uint32_t> s_wake_epoch{0};
static std::atomic<bool> s_standby_in_progress{false};
static std::atomic<bool> s_standby_active{false};
static std::atomic<bool> s_rx_task_uses_notify{false};

static inline bool board_has_can_stb_pins(void) {
#if CONFIG_IDF_TARGET_ESP32S3 && !defined(CAN_DO_BOARD_DEVKIT)
    return (CAN_STB_PIN >= 0) || (CAN1_STB_PIN >= 0);
#else
    return false;
#endif
}

extern "C" void board_can_set_standby(bool standby) {
    if (!board_has_can_stb_pins()) {
        return;
    }
    if (s_can_transceiver_standby.load(std::memory_order_acquire) == standby) {
        return;
    }
    std::lock_guard<std::mutex> lock(s_stb_mutex);
    if (s_can_transceiver_standby.load(std::memory_order_relaxed) == standby) {
        return;
    }
#if CONFIG_IDF_TARGET_ESP32S3 && !defined(CAN_DO_BOARD_DEVKIT)
    if (standby) {
        if (CAN_STB_PIN >= 0) {
            gpio_set_level(CAN_STB_PIN, 1);
        }
        if (CAN1_STB_PIN >= 0) {
            gpio_set_level(CAN1_STB_PIN, 1);
        }
        esp_rom_delay_us(50); // Allow transceiver RXD to settle before arming MCP2518FD WAKIE
    } else {
        if (CAN_STB_PIN >= 0) {
            gpio_set_level(CAN_STB_PIN, 0);
        }
        if (CAN1_STB_PIN >= 0) {
            gpio_set_level(CAN1_STB_PIN, 0);
        }
        esp_rom_delay_us(30); // TCAN3413: up to 30 us from standby to normal
    }
#endif
    s_can_transceiver_standby.store(standby, std::memory_order_release);
}

extern "C" bool board_can_is_standby(void) {
    return s_can_transceiver_standby.load(std::memory_order_acquire);
}

static esp_err_t mcp2518fd_wake_locked(mcp2518fd_t *dev, bool force_restore = false);

static inline bool dev_is_sleeping_atomic(const mcp2518fd_t *dev) {
    return dev && __atomic_load_n(&dev->sleeping, __ATOMIC_ACQUIRE);
}

static inline void dev_set_sleeping_atomic(mcp2518fd_t *dev, bool sleeping) {
    if (dev) {
        __atomic_store_n(&dev->sleeping, sleeping, __ATOMIC_RELEASE);
    }
}

// Map data length code (DLC) to actual byte count
static inline uint8_t dlc_to_bytes(uint8_t dlc) {
    static const uint8_t dlc_table[16] = {
        0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64
    };
    return dlc_table[dlc & 0x0F];
}

// Map actual byte count to DLC
static inline uint8_t bytes_to_dlc(uint8_t bytes) {
    if (bytes <= 8)  return bytes;
    if (bytes <= 12) return 9;
    if (bytes <= 16) return 10;
    if (bytes <= 20) return 11;
    if (bytes <= 24) return 12;
    if (bytes <= 32) return 13;
    if (bytes <= 48) return 14;
    return 15;
}

static esp_err_t mcp2518fd_cmd_reset(mcp2518fd_t *dev) {
    uint8_t tx[2] = {0x00, 0x00};
    spi_transaction_t t = {};
    t.length = 16;
    t.tx_buffer = tx;
    return spi_device_polling_transmit(dev->spi, &t);
}

static esp_err_t mcp2518fd_read_32(mcp2518fd_t *dev, uint16_t reg, uint32_t *val) {
    uint8_t tx[6] = {0};
    uint8_t rx[6] = {0};
    tx[0] = (MCP2518FD_CMD_READ << 4) | ((reg >> 8) & 0x0F);
    tx[1] = reg & 0xFF;
    spi_transaction_t t = {};
    t.length = 48; // 2 cmd bytes + 4 data bytes
    t.tx_buffer = tx;
    t.rx_buffer = rx;
    esp_err_t ret = spi_device_polling_transmit(dev->spi, &t);
    if (ret == ESP_OK && val) {
        *val = (uint32_t)rx[2] | ((uint32_t)rx[3] << 8) | ((uint32_t)rx[4] << 16) | ((uint32_t)rx[5] << 24);
    }
    return ret;
}

static esp_err_t mcp2518fd_write_32(mcp2518fd_t *dev, uint16_t reg, uint32_t val) {
    uint8_t tx[6] = {0};
    tx[0] = (MCP2518FD_CMD_WRITE << 4) | ((reg >> 8) & 0x0F);
    tx[1] = reg & 0xFF;
    tx[2] = (uint8_t)(val & 0xFF);
    tx[3] = (uint8_t)((val >> 8) & 0xFF);
    tx[4] = (uint8_t)((val >> 16) & 0xFF);
    tx[5] = (uint8_t)((val >> 24) & 0xFF);
    spi_transaction_t t = {};
    t.length = 48;
    t.tx_buffer = tx;
    return spi_device_polling_transmit(dev->spi, &t);
}

static esp_err_t mcp2518fd_write_byte(mcp2518fd_t *dev, uint16_t addr, uint8_t val) {
    uint8_t tx[3] = {
        (uint8_t)((MCP2518FD_CMD_WRITE << 4) | ((addr >> 8) & 0x0F)),
        (uint8_t)(addr & 0xFF),
        val
    };
    spi_transaction_t t = {};
    t.length = 24;
    t.tx_buffer = tx;
    return spi_device_polling_transmit(dev->spi, &t);
}

static esp_err_t mcp2518fd_read_bytes(mcp2518fd_t *dev, uint16_t reg, uint8_t *data, size_t len) {
    if (len == 0 || !data) return ESP_ERR_INVALID_ARG;
    uint8_t tx[80] = {0};
    uint8_t rx[80] = {0};
    tx[0] = (MCP2518FD_CMD_READ << 4) | ((reg >> 8) & 0x0F);
    tx[1] = reg & 0xFF;
    spi_transaction_t t = {};
    t.length = (2 + len) * 8;
    t.tx_buffer = tx;
    t.rx_buffer = rx;
    esp_err_t ret = spi_device_polling_transmit(dev->spi, &t);
    if (ret == ESP_OK) {
        memcpy(data, &rx[2], len);
    }
    return ret;
}

static esp_err_t mcp2518fd_write_bytes(mcp2518fd_t *dev, uint16_t reg, const uint8_t *data, size_t len) {
    if (len == 0 || !data) return ESP_ERR_INVALID_ARG;
    uint8_t tx[80] = {0};
    tx[0] = (MCP2518FD_CMD_WRITE << 4) | ((reg >> 8) & 0x0F);
    tx[1] = reg & 0xFF;
    memcpy(&tx[2], data, len);
    spi_transaction_t t = {};
    t.length = (2 + len) * 8;
    t.tx_buffer = tx;
    return spi_device_polling_transmit(dev->spi, &t);
}

esp_err_t mcp2518fd_set_mode(mcp2518fd_t *dev, mcp2518fd_mode_t mode) {
    if (!dev || !dev->spi) return ESP_ERR_INVALID_ARG;

    bool locked = false;
    if (dev->initialized && dev->mutex) {
        if (xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(50)) != pdTRUE) {
            return ESP_ERR_TIMEOUT;
        }
        locked = true;
    }

    if (dev_is_sleeping_atomic(dev) && mode != MCP2518FD_MODE_SLEEP) {
        esp_err_t wake_ret = mcp2518fd_wake_locked(dev);
        if (wake_ret != ESP_OK) {
            if (locked) xSemaphoreGive(dev->mutex);
            return wake_ret;
        }
    }

    uint32_t cicon = 0;
    esp_err_t ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon);
    if (ret != ESP_OK) {
        if (locked) xSemaphoreGive(dev->mutex);
        return ret;
    }

    // Clear ABAT (27), REQOP (26:24), SERR2LOM (18), and RTXAT (16); enable ISOCRCEN (5)
    // RTXAT must stay 0 so arbitration losses during bus bursts never abort bridged frames.
    cicon &= ~((1U << 27) | (0x7U << 24) | (1U << 18) | (1U << 16));
    cicon |= (((uint32_t)mode & 0x7U) << 24) | (1U << 5);

    ret = mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, cicon);
    if (ret != ESP_OK) {
        if (locked) xSemaphoreGive(dev->mutex);
        return ret;
    }

    // Wait for OPMOD (bits 23:21) to reflect requested mode
    uint32_t start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    while ((uint32_t)(esp_timer_get_time() / 1000ULL) - start_ms < 100) {
        ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon);
        if (ret == ESP_OK) {
            uint8_t opmod = (cicon >> 21) & 0x7;
            if (opmod == (uint8_t)mode) {
                if (locked) xSemaphoreGive(dev->mutex);
                return ESP_OK;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(2));
    }

    if (locked) xSemaphoreGive(dev->mutex);
    ESP_LOGW(TAG, "CS=%d: Mode change timeout (requested=%d, opmod=%lu)",
             (int)dev->config.cs_pin, (int)mode, (unsigned long)((cicon >> 21) & 0x7));
    return ESP_ERR_TIMEOUT;
}

esp_err_t mcp2518fd_init(mcp2518fd_t *dev, const mcp2518fd_config_t *config) {
    if (!dev || !config) return ESP_ERR_INVALID_ARG;
    spi_device_handle_t existing_spi = dev->spi;
    SemaphoreHandle_t existing_mutex = dev->mutex;
    memset(dev, 0, sizeof(mcp2518fd_t));
    dev_set_sleeping_atomic(dev, false);
    dev->config = *config;
    dev->spi = existing_spi;
    dev->mutex = existing_mutex ? existing_mutex : xSemaphoreCreateMutex();
    dev->last_rx_empty = false;

    // Configure INT GPIO (Active LOW) only on initial bring-up so recovery/re-init never clears GPIO_INTR_NEGEDGE
    if (!existing_spi && config->int_pin >= 0) {
        gpio_config_t int_cfg = {};
        int_cfg.pin_bit_mask = (1ULL << config->int_pin);
        int_cfg.mode = GPIO_MODE_INPUT;
        int_cfg.pull_up_en = GPIO_PULLUP_ENABLE;
        gpio_config(&int_cfg);
    }

    // Add device to SPI bus (configured clock or 10MHz default)
    if (!dev->spi) {
        spi_device_interface_config_t dev_cfg = {};
        dev_cfg.clock_speed_hz = config->spi_clock_hz ? (int)config->spi_clock_hz : (10 * 1000 * 1000);
        dev_cfg.mode = 0; // SPI Mode 0,0
        dev_cfg.spics_io_num = config->cs_pin;
        dev_cfg.queue_size = 8;

        esp_err_t ret = spi_bus_add_device(config->spi_host, &dev_cfg, &dev->spi);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed adding SPI device on CS=%d (%s)", config->cs_pin, esp_err_to_name(ret));
            return ret;
        }
    }

    // 1. Hardware Reset (MCP2518FD datasheet Section 4.1: SPI Reset only executes in CONFIG mode)
    // Wake oscillator first in case the controller was left in SLEEP/LISTEN_ONLY across deep sleep.
    mcp2518fd_write_32(dev, MCP2518FD_REG_OSC, 0x00000000);
    vTaskDelay(pdMS_TO_TICKS(3));

    esp_err_t ret = ESP_OK;
    uint32_t cicon = 0;
    bool in_config = false;
    for (int attempt = 0; attempt < 3; ++attempt) {
        ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon);
        if (ret == ESP_OK && ((cicon >> 21) & 0x7U) != MCP2518FD_MODE_CONFIG) {
            uint32_t req_cfg = (cicon & ~(0x7U << 24)) | (1U << 27) | ((uint32_t)MCP2518FD_MODE_CONFIG << 24);
            mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, req_cfg);
            uint32_t cfg_start = (uint32_t)(esp_timer_get_time() / 1000ULL);
            while ((uint32_t)(esp_timer_get_time() / 1000ULL) - cfg_start < 50) {
                if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon) == ESP_OK &&
                    ((cicon >> 21) & 0x7U) == MCP2518FD_MODE_CONFIG) {
                    break;
                }
                vTaskDelay(pdMS_TO_TICKS(2));
            }
        }

        ret = mcp2518fd_cmd_reset(dev);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "SPI Reset command failed on CS=%d", config->cs_pin);
            return ret;
        }
        vTaskDelay(pdMS_TO_TICKS(10));

        ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon);
        if (ret == ESP_OK && ((cicon >> 21) & 0x7U) == MCP2518FD_MODE_CONFIG) {
            in_config = true;
            break;
        }
    }

    uint8_t opmod = (cicon >> 21) & 0x7U;
    uint8_t reqop = (cicon >> 24) & 0x7U;
    if (ret != ESP_OK || !in_config) {
        ESP_LOGE(TAG, "Device not detected or failed to enter CONFIG on CS=%d: ret=%d, val=0x%08lX (opmod=%u, reqop=%u)",
                 config->cs_pin, ret, (unsigned long)cicon, opmod, reqop);
        return ESP_ERR_NOT_FOUND;
    }

    // 2. Configure Oscillator (40MHz crystal on Waveshare board: PLL disabled, divide-by-1)
    uint32_t osc_val = 0;
    if (config->osc_freq == MCP2518FD_OSC_40MHZ) {
        osc_val = 0x00000000; // SCLKDIV=0, CLKODIV=0, PLLEN=0
    } else {
        osc_val = 0x00000000; // 20MHz crystal
    }
    mcp2518fd_write_32(dev, MCP2518FD_REG_OSC, osc_val);

    // Wait for Oscillator Ready (OSCRDY bit 10)
    uint32_t start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    bool osc_ready = false;
    while ((uint32_t)(esp_timer_get_time() / 1000ULL) - start_ms < 100) {
        uint32_t osc_status = 0;
        if (mcp2518fd_read_32(dev, MCP2518FD_REG_OSC, &osc_status) == ESP_OK) {
            if (osc_status & (1 << 10)) {
                osc_ready = true;
                break;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(2));
    }
    if (!osc_ready) {
        ESP_LOGW(TAG, "CS=%d: Oscillator stabilization timeout, continuing...", config->cs_pin);
    }

    // 3. Disable ECC during init to prevent uninitialized RAM trips
    mcp2518fd_write_32(dev, MCP2518FD_REG_ECCCON, 0x00000000);

    // Clear RAM (2048 bytes)
    uint8_t zeros[32] = {0};
    for (uint16_t addr = MCP2518FD_RAM_START; addr < MCP2518FD_RAM_START + MCP2518FD_RAM_SIZE; addr += 32) {
        mcp2518fd_write_bytes(dev, addr, zeros, 32);
    }

    // Configure CiCON in CONFIG mode: disable TXQ (TXQEN=0) and TEF (STEF=0) so all 2048B RAM
    // is available for FIFO 1 & FIFO 2, disable SERR2LOM and RTXAT, enable WFT=3, WAKFIL, PXEDIS, ISOCRCEN.
    uint32_t cicon_cfg = ((uint32_t)MCP2518FD_MODE_CONFIG << 24) | (3U << 9) | (1U << 8) | (1U << 6) | (1U << 5);
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, cicon_cfg);

    // 4. Configure Nominal Bit Rate (500 kbps for E-GMP vehicle bus)
    // Total bit time = 1 (Sync) + (TSEG1 + 1) + (TSEG2 + 1) TQ
    // 40 MHz oscillator: 80 TQ (80% sample point), BRP=0, TSEG1=62 (63 TQ), TSEG2=15 (16 TQ), SJW=15
    uint32_t nbtcfg = 0;
    if (config->osc_freq == MCP2518FD_OSC_40MHZ) {
        nbtcfg = (0 << 24) | (62 << 16) | (15 << 8) | 15;
    } else {
        // 20 MHz oscillator: 40 TQ (80% sample point), BRP=0, TSEG1=30 (31 TQ), TSEG2=7 (8 TQ), SJW=7
        nbtcfg = (0 << 24) | (30 << 16) | (7 << 8) | 7;
    }
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiNBTCFG, nbtcfg);

    // 5. Configure Data Bit Rate & TDC (if CAN FD enabled: 2 Mbps fast data phase)
    if (config->can_fd_enabled) {
        uint32_t dbtcfg = 0;
        uint32_t tdc = 0;
        if (config->osc_freq == MCP2518FD_OSC_40MHZ) {
            // 2 Mbps data phase: 20 TQ, BRP=0, TSEG1=14 (15 TQ), TSEG2=3 (4 TQ), SJW=3
            dbtcfg = (0 << 24) | (14 << 16) | (3 << 8) | 3;
            tdc = (2 << 16) | (15 << 8); // TDC Auto, offset = 15
        } else {
            // 20 MHz oscillator: 10 TQ, BRP=0, TSEG1=6 (7 TQ), TSEG2=1 (2 TQ), SJW=1
            dbtcfg = (0 << 24) | (6 << 16) | (1 << 8) | 1;
            tdc = (2 << 16) | (7 << 8);
        }
        mcp2518fd_write_32(dev, MCP2518FD_REG_CiDBTCFG, dbtcfg);
        mcp2518fd_write_32(dev, MCP2518FD_REG_CiTDC, tdc);
    }

    // 6. Configure FIFOs in RAM (2048 bytes max; TXQ & TEF disabled):
    // Classic CAN uses PLSIZE=0 (8B payload = 16B/obj): 32 TX (512B) + 32 RX (512B) = 1024B
    // CAN FD uses PLSIZE=7 (64B payload = 72B/obj): 12 TX (864B) + 16 RX (1152B) = 2016B
    uint32_t plsize = config->can_fd_enabled ? 7U : 0U;
    uint32_t tx_fsize = config->can_fd_enabled ? 11U : 31U;
    uint32_t rx_fsize = config->can_fd_enabled ? 15U : 31U;

    // FIFO 1: TX FIFO, TXAT=3 (unlimited retries), TXEN=1, FRESET=1
    uint32_t fifocon1 = (plsize << 29) | (tx_fsize << 24) | (3U << 21) | (1U << 7);
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiFIFOCON(1), fifocon1 | (1U << 10));
    dev->tx_fifocon_cached = fifocon1;

    // FIFO 2: RX FIFO, RX Overflow IRQ (RXOVIE=1) + RX Not Empty IRQ enable (TFNRFNIE=1), FRESET=1
    uint32_t fifocon2 = (plsize << 29) | (rx_fsize << 24) | (1U << 3) | (1U << 0);
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiFIFOCON(2), fifocon2 | (1U << 10));
    dev->rx_fifocon_cached = fifocon2;

    // 7. Configure Filter 0: Accept All frames (standard + extended) and route to FIFO 2
    // FLTEN=1, F0BP=2 (FIFO 2)
    uint32_t fltcon0 = (1 << 7) | 2;
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiFLTCON(0), fltcon0);
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiFLTOBJ(0), 0x00000000);
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiMASK(0), 0x00000000); // 0 mask (MIDE=0) matches all std & ext

    // 8. Configure IOCON so nINT, INT0, INT1 operate as active-low push-pull interrupt outputs,
    // then enable RX FIFO Interrupt (RXIE = BIT(17)) and Overflow Interrupt (RXOVIE = BIT(27)).
    uint32_t iocon = 0;
    if (mcp2518fd_read_32(dev, MCP2518FD_REG_IOCON, &iocon) == ESP_OK) {
        iocon &= ~((1U << 24) | (1U << 25) | (1U << 30));
        mcp2518fd_write_32(dev, MCP2518FD_REG_IOCON, iocon);
    }
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiINT, (1U << 17) | (1U << 27));

    // 9. Transition to Operational Mode
    mcp2518fd_mode_t target_mode;
    if (config->listen_only) {
        target_mode = MCP2518FD_MODE_LISTEN_ONLY;
    } else if (config->can_fd_enabled) {
        target_mode = MCP2518FD_MODE_NORMAL;
    } else {
        target_mode = MCP2518FD_MODE_CLASSIC;
    }

    ret = mcp2518fd_set_mode(dev, target_mode);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed setting operational mode %d on CS=%d", (int)target_mode, config->cs_pin);
        return ret;
    }

    dev->initialized = true;
    ESP_LOGI(TAG, "MCP2518FD on CS=%d initialized successfully (Mode: %s, %s, 500k%s)",
             config->cs_pin,
             config->listen_only ? "LISTEN_ONLY" : (config->can_fd_enabled ? "CAN_FD" : "CLASSIC_CAN"),
             config->osc_freq == MCP2518FD_OSC_40MHZ ? "40MHz" : "20MHz",
             config->can_fd_enabled ? "/2M" : "");

    return ESP_OK;
}

bool mcp2518fd_rx_available(mcp2518fd_t *dev) {
    if (!dev || !dev->initialized) return false;

    if (dev_is_sleeping_atomic(dev)) {
        return (dev->config.int_pin >= 0) && (gpio_get_level(dev->config.int_pin) == 0);
    }

    // Fast path via active-LOW nINT pin; also fallback-poll SPI periodically in case INT line isn't seated
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    if (dev->config.int_pin >= 0) {
        if (gpio_get_level(dev->config.int_pin) != 0 && (now_ms - dev->last_rx_poll_ms) < 20) {
            return false;
        }
    }
    dev->last_rx_poll_ms = now_ms;

    if (dev->mutex && xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(5)) != pdTRUE) {
        return false;
    }

    if (dev_is_sleeping_atomic(dev)) {
        bool woke = (dev->config.int_pin >= 0) && (gpio_get_level(dev->config.int_pin) == 0);
        if (dev->mutex) xSemaphoreGive(dev->mutex);
        return woke;
    }

    // Verify RX FIFO 2 Not Empty status (TFNRFNIF = BIT(0))
    uint32_t fifosta = 0;
    esp_err_t ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiFIFOSTA(2), &fifosta);

    if (dev->mutex) {
        xSemaphoreGive(dev->mutex);
    }
    return (ret == ESP_OK) && ((fifosta & 0x01) != 0);
}

esp_err_t mcp2518fd_transmit(mcp2518fd_t *dev, const can_fd_frame_t *frame, TickType_t wait_ticks) {
    if (!dev || !dev->initialized || !frame) return ESP_ERR_INVALID_ARG;
    if (dev->config.listen_only) return ESP_ERR_INVALID_STATE;

    if (xSemaphoreTake(dev->mutex, wait_ticks) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    if (dev_is_sleeping_atomic(dev)) {
        esp_err_t wake_ret = mcp2518fd_wake_locked(dev);
        if (wake_ret != ESP_OK) {
            dev->tx_fail_count++;
            xSemaphoreGive(dev->mutex);
            return wake_ret;
        }
    }

    // 1. Sequentially read CiFIFOSTA(1) + CiFIFOUA(1) in one 8-byte SPI transfer
    uint8_t sta_ua[8] = {0};
    esp_err_t ret = mcp2518fd_read_bytes(dev, MCP2518FD_REG_CiFIFOSTA(1), sta_ua, sizeof(sta_ua));
    uint32_t fifosta = (uint32_t)sta_ua[0] | ((uint32_t)sta_ua[1] << 8) | ((uint32_t)sta_ua[2] << 16) | ((uint32_t)sta_ua[3] << 24);
    if (ret == ESP_OK && !(fifosta & 0x01U) && wait_ticks > 0) {
        TickType_t start_ticks = xTaskGetTickCount();
        for (int spin = 0; spin < 2 && !(fifosta & 0x01U); ++spin) {
            esp_rom_delay_us(150);
            ret = mcp2518fd_read_bytes(dev, MCP2518FD_REG_CiFIFOSTA(1), sta_ua, sizeof(sta_ua));
            if (ret != ESP_OK) break;
            fifosta = (uint32_t)sta_ua[0] | ((uint32_t)sta_ua[1] << 8) | ((uint32_t)sta_ua[2] << 16) | ((uint32_t)sta_ua[3] << 24);
        }
        while (ret == ESP_OK && !(fifosta & 0x01U)) {
            TickType_t elapsed = xTaskGetTickCount() - start_ticks;
            if (elapsed >= wait_ticks) break;
            xSemaphoreGive(dev->mutex);
            vTaskDelay(1);
            elapsed = xTaskGetTickCount() - start_ticks;
            TickType_t rem = (wait_ticks > elapsed) ? (wait_ticks - elapsed) : 0;
            if (xSemaphoreTake(dev->mutex, rem) != pdTRUE) {
                return ESP_ERR_TIMEOUT;
            }
            ret = mcp2518fd_read_bytes(dev, MCP2518FD_REG_CiFIFOSTA(1), sta_ua, sizeof(sta_ua));
            if (ret == ESP_OK) {
                fifosta = (uint32_t)sta_ua[0] | ((uint32_t)sta_ua[1] << 8) | ((uint32_t)sta_ua[2] << 16) | ((uint32_t)sta_ua[3] << 24);
            }
        }
    }
    if (ret != ESP_OK || !(fifosta & 0x01U)) {
        dev->tx_fail_count++;
        xSemaphoreGive(dev->mutex);
        return ESP_ERR_NO_MEM; // TX FIFO full
    }

    // 2. Decode User Address for message staging in RAM
    uint32_t fifoua = (uint32_t)sta_ua[4] | ((uint32_t)sta_ua[5] << 8) | ((uint32_t)sta_ua[6] << 16) | ((uint32_t)sta_ua[7] << 24);
    uint16_t ram_off = (uint16_t)(fifoua & 0x0FFFU);
    if (ram_off + 16U > MCP2518FD_RAM_SIZE) {
        dev->tx_fail_count++;
        xSemaphoreGive(dev->mutex);
        return ESP_ERR_INVALID_RESPONSE;
    }
    uint16_t ram_addr = ram_off + MCP2518FD_RAM_START;

    // 3. Assemble Message Object Header
    uint32_t word0 = 0;
    if (frame->flags.extd) {
        // Extended ID: ID[17:0] in EID (bits 28:11), ID[28:18] in SID (bits 10:0)
        word0 = ((frame->identifier & 0x3FFFF) << 11) | ((frame->identifier >> 18) & 0x7FF);
    } else {
        // Standard ID: bits 10:0
        word0 = frame->identifier & 0x7FF;
    }

    uint8_t max_bytes = dev->config.can_fd_enabled ? 64 : 8;
    uint8_t clamped_len = frame->len > max_bytes ? max_bytes : frame->len;
    uint8_t dlc = bytes_to_dlc(clamped_len);
    uint32_t word1 = dlc & 0x0F;
    if (frame->flags.extd) word1 |= (1 << 4); // IDE
    if (frame->flags.rtr)  word1 |= (1 << 5); // RTR
    if (frame->flags.brs && dev->config.can_fd_enabled)  word1 |= (1 << 6); // BRS
    if (frame->flags.fdf && dev->config.can_fd_enabled)  word1 |= (1 << 7); // FDF

    // 4. Write Header and Payload to RAM
    uint8_t tx_buf[8 + 64] = {0};
    tx_buf[0] = (uint8_t)(word0 & 0xFF);
    tx_buf[1] = (uint8_t)((word0 >> 8) & 0xFF);
    tx_buf[2] = (uint8_t)((word0 >> 16) & 0xFF);
    tx_buf[3] = (uint8_t)((word0 >> 24) & 0xFF);
    tx_buf[4] = (uint8_t)(word1 & 0xFF);
    tx_buf[5] = (uint8_t)((word1 >> 8) & 0xFF);
    tx_buf[6] = (uint8_t)((word1 >> 16) & 0xFF);
    tx_buf[7] = (uint8_t)((word1 >> 24) & 0xFF);

    uint8_t dlc_bytes = dlc_to_bytes(dlc);
    if (clamped_len > 0) {
        memcpy(&tx_buf[8], frame->data, clamped_len > dlc_bytes ? dlc_bytes : clamped_len);
    }

    // MCP2518FD RAM writes must be 4-byte aligned
    size_t write_len = (8 + dlc_bytes + 3U) & ~3U;
    ret = mcp2518fd_write_bytes(dev, ram_addr, tx_buf, write_len);
    if (ret != ESP_OK) {
        xSemaphoreGive(dev->mutex);
        return ret;
    }

    // 5. Request Transmission & Increment FIFO Pointer (UINC = BIT(0), TXREQ = BIT(1) of byte 1)
    ret = mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOCON(1) + 1, 0x03);

    xSemaphoreGive(dev->mutex);
    return ret;
}

esp_err_t mcp2518fd_receive(mcp2518fd_t *dev, can_fd_frame_t *frame, TickType_t wait_ticks) {
    if (!dev || !dev->initialized || !frame) return ESP_ERR_INVALID_ARG;

    if (xSemaphoreTake(dev->mutex, wait_ticks) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    if (dev_is_sleeping_atomic(dev)) {
        if (dev->config.int_pin >= 0 && gpio_get_level(dev->config.int_pin) != 0) {
            xSemaphoreGive(dev->mutex);
            return ESP_ERR_NOT_FOUND;
        }
        esp_err_t wake_ret = mcp2518fd_wake_locked(dev);
        if (wake_ret != ESP_OK) {
            xSemaphoreGive(dev->mutex);
            return wake_ret;
        }
    }

    // 1. Sequentially read CiFIFOSTA(2) (0x06C) + CiFIFOUA(2) (0x070) in one SPI transfer
    uint8_t sta_ua[8] = {0};
    esp_err_t ret = mcp2518fd_read_bytes(dev, MCP2518FD_REG_CiFIFOSTA(2), sta_ua, sizeof(sta_ua));
    if (ret != ESP_OK) {
        xSemaphoreGive(dev->mutex);
        return ret;
    }

    uint32_t fifosta = (uint32_t)sta_ua[0] | ((uint32_t)sta_ua[1] << 8) | ((uint32_t)sta_ua[2] << 16) | ((uint32_t)sta_ua[3] << 24);
    if (!(fifosta & 0x01)) {
        if (fifosta & (1 << 3)) {
            mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOSTA(2), 0x00);
        }
        dev->last_rx_empty = true;
        xSemaphoreGive(dev->mutex);
        return ESP_ERR_NOT_FOUND;
    }

    uint32_t fifoua = (uint32_t)sta_ua[4] | ((uint32_t)sta_ua[5] << 8) | ((uint32_t)sta_ua[6] << 16) | ((uint32_t)sta_ua[7] << 24);
    uint16_t ram_off = (uint16_t)(fifoua & 0x0FFFU);
    if (ram_off + 16U > MCP2518FD_RAM_SIZE) {
        xSemaphoreGive(dev->mutex);
        return ESP_ERR_INVALID_RESPONSE;
    }
    uint16_t ram_addr = ram_off + MCP2518FD_RAM_START;

    // 2. Read Header (8B) + first 8B payload; fetch extended CAN FD tail only when len > 8
    uint8_t rx_buf[8 + 64] = {0};
    size_t max_payload = dev->config.can_fd_enabled ? 64 : 8;
    ret = mcp2518fd_read_bytes(dev, ram_addr, rx_buf, 16);
    if (ret != ESP_OK) {
        xSemaphoreGive(dev->mutex);
        return ret;
    }

    uint32_t word0 = (uint32_t)rx_buf[0] | ((uint32_t)rx_buf[1] << 8) | ((uint32_t)rx_buf[2] << 16) | ((uint32_t)rx_buf[3] << 24);
    uint32_t word1 = (uint32_t)rx_buf[4] | ((uint32_t)rx_buf[5] << 8) | ((uint32_t)rx_buf[6] << 16) | ((uint32_t)rx_buf[7] << 24);

    uint8_t dlc = word1 & 0x0F;
    uint8_t num_bytes = dlc_to_bytes(dlc);
    if (!(word1 & (1U << 7)) && num_bytes > 8) {
        num_bytes = 8;
    }
    if (num_bytes > max_payload) {
        num_bytes = (uint8_t)max_payload;
    }

    if (num_bytes > 8) {
        size_t rem_len = ((size_t)(num_bytes - 8) + 3U) & ~3U;
        if (ram_off + 16U + rem_len <= MCP2518FD_RAM_SIZE) {
            ret = mcp2518fd_read_bytes(dev, ram_addr + 16, &rx_buf[16], rem_len);
            if (ret != ESP_OK) {
                xSemaphoreGive(dev->mutex);
                return ret;
            }
        } else {
            num_bytes = 8;
        }
    }

    // 3. Increment RX FIFO Pointer (UINC = BIT(0) of byte 1 in CiFIFOCON(2)) via single-byte SPI write
    mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOCON(2) + 1, 0x01);

    // 4. Clear overflow flag (RXOVIF = BIT(3)) after UINC has freed a slot
    if (fifosta & (1 << 3)) {
        dev->rx_overflow_count++;
        mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOSTA(2), 0x00);
    }
    dev->last_rx_empty = false;

    xSemaphoreGive(dev->mutex);

    // 5. Decode Header & Payload
    memset(frame, 0, sizeof(can_fd_frame_t));
    bool is_ext = (word1 & (1 << 4)) != 0;
    if (is_ext) {
        frame->identifier = ((word0 >> 11) & 0x3FFFF) | ((word0 & 0x7FF) << 18);
        frame->flags.extd = 1;
    } else {
        frame->identifier = word0 & 0x7FF;
        frame->flags.extd = 0;
    }

    frame->flags.rtr = (word1 >> 5) & 1;
    frame->flags.brs = (word1 >> 6) & 1;
    frame->flags.fdf = (word1 >> 7) & 1;
    frame->flags.esi = (word1 >> 8) & 1;

    frame->len = num_bytes;
    if (num_bytes > 0) {
        memcpy(frame->data, &rx_buf[8], num_bytes);
    }

    return ESP_OK;
}

esp_err_t mcp2518fd_get_error_counts(mcp2518fd_t *dev, uint8_t *tec, uint8_t *rec, bool *bus_off) {
    if (!dev || !dev->initialized) return ESP_ERR_INVALID_ARG;
    if (dev->mutex && xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(10)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    if (dev_is_sleeping_atomic(dev)) {
        if (rec) *rec = 0;
        if (tec) *tec = 0;
        if (bus_off) *bus_off = false;
        if (dev->mutex) xSemaphoreGive(dev->mutex);
        return ESP_OK;
    }
    uint32_t trec = 0;
    esp_err_t ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiTREC, &trec);
    if (dev->mutex) {
        xSemaphoreGive(dev->mutex);
    }
    if (ret == ESP_OK) {
        if (rec) *rec = trec & 0xFF;         // REC is bits 7:0
        if (tec) *tec = (trec >> 8) & 0xFF;  // TEC is bits 15:8
        if (bus_off) *bus_off = (trec & (1 << 21)) != 0; // TXBO bit 21
    }
    return ret;
}

esp_err_t mcp2518fd_get_status_snapshot(mcp2518fd_t *dev, mcp2518fd_status_snapshot_t *out) {
    if (!out) return ESP_ERR_INVALID_ARG;
    memset(out, 0, sizeof(*out));
    if (!dev) return ESP_ERR_INVALID_ARG;

    SemaphoreHandle_t mtx = dev->mutex;
    if (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(20)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    out->initialized = dev->initialized;
    out->can_fd_enabled = dev->initialized ? dev->config.can_fd_enabled : false;
    out->listen_only = dev->initialized ? dev->config.listen_only : false;
    out->tx_fail_count = dev->initialized ? dev->tx_fail_count : 0;
    out->rx_overflow_count = dev->initialized ? dev->rx_overflow_count : 0;

    esp_err_t ret = ESP_OK;
    if (dev->initialized && dev->spi && !dev_is_sleeping_atomic(dev)) {
        uint32_t trec = 0;
        ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiTREC, &trec);
        if (ret == ESP_OK) {
            out->rec = trec & 0xFF;
            out->tec = (trec >> 8) & 0xFF;
            out->bus_off = (trec & (1U << 21)) != 0;
            out->error_passive = (trec & ((1U << 19) | (1U << 20))) != 0;
        }
        uint32_t fifosta1 = 0;
        if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiFIFOSTA(1), &fifosta1) == ESP_OK) {
            out->tx_fifo_full = (fifosta1 & 0x01U) == 0;
        }
    }

    if (mtx) {
        xSemaphoreGive(mtx);
    }
    return ret;
}

esp_err_t mcp2518fd_abort_tx_fifo(mcp2518fd_t *dev) {
    if (!dev || !dev->initialized || !dev->spi) return ESP_ERR_INVALID_ARG;
    SemaphoreHandle_t mtx = dev->mutex;
    if (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(50)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    if (dev_is_sleeping_atomic(dev)) {
        if (mtx) xSemaphoreGive(mtx);
        return ESP_OK;
    }

    uint32_t cicon = 0;
    esp_err_t ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon);
    if (ret == ESP_OK) {
        mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, cicon | (1U << 27)); // ABAT
        uint32_t start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
        while ((uint32_t)(esp_timer_get_time() / 1000ULL) - start_ms < 10) {
            uint32_t cur = 0;
            if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cur) == ESP_OK && !(cur & (1U << 27))) {
                break;
            }
            vTaskDelay(1);
        }
        mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, cicon & ~(1U << 27));
        ret = mcp2518fd_write_32(dev, MCP2518FD_REG_CiFIFOCON(1), dev->tx_fifocon_cached | (1U << 10));
    }

    if (mtx) {
        xSemaphoreGive(mtx);
    }
    return ret;
}

esp_err_t mcp2518fd_recover(mcp2518fd_t *dev) {
    if (!dev || !dev->initialized) return ESP_ERR_INVALID_ARG;
    ESP_LOGW(TAG, "CS=%d: Re-initializing MCP2518FD controller after fault...", dev->config.cs_pin);
    SemaphoreHandle_t mtx = dev->mutex;
    if (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(50)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    board_can_set_standby(false);
    mcp2518fd_config_t cfg = dev->config;
    esp_err_t ret = mcp2518fd_init(dev, &cfg);
    if (mtx) {
        xSemaphoreGive(mtx);
    }
    return ret;
}

static esp_err_t mcp2518fd_prepare_config_for_sleep_locked(mcp2518fd_t *dev) {
    if (!dev || !dev->initialized || !dev->spi) return ESP_ERR_INVALID_STATE;
    if (dev_is_sleeping_atomic(dev)) return ESP_OK;

    // Abort pending TX (ABAT = BIT(27)) and transition to CONFIG mode so no new RX arrives while draining
    uint32_t cicon = 0;
    esp_err_t ret = mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon);
    if (ret != ESP_OK) return ret;

    uint32_t req_cfg = (cicon & ~((0x7U << 24) | (1U << 18) | (1U << 16))) |
                       ((uint32_t)MCP2518FD_MODE_CONFIG << 24) | (1U << 27) | MCP2518FD_CICON_WAKE_FLAGS;
    ret = mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, req_cfg);
    if (ret != ESP_OK) return ret;

    uint32_t start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    bool in_cfg = false;
    while ((uint32_t)(esp_timer_get_time() / 1000ULL) - start_ms < 50) {
        if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon) == ESP_OK &&
            ((cicon >> 21) & 0x7U) == (uint32_t)MCP2518FD_MODE_CONFIG) {
            in_cfg = true;
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
    if (!in_cfg) {
        return ESP_ERR_TIMEOUT;
    }

    // Ensure WFT=3, WAKFIL=1, PXEDIS=1, ISOCRCEN=1 are latched in CONFIG mode and clear ABAT
    uint32_t clean_cfg = ((uint32_t)MCP2518FD_MODE_CONFIG << 24) | MCP2518FD_CICON_WAKE_FLAGS;
    mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, clean_cfg);

    // Drain any pending RX FIFO 2 frames so RXIF does not linger
    for (int n = 0; n < 32; ++n) {
        uint32_t fifosta = 0;
        if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiFIFOSTA(2), &fifosta) != ESP_OK) break;
        if ((fifosta & 0x01U) == 0) break;
        mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOCON(2) + 1, 0x01);
    }
    mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOSTA(2), 0x00);
    return ESP_OK;
}

static esp_err_t mcp2518fd_commit_sleep_locked(mcp2518fd_t *dev, bool for_deep_sleep) {
    if (!dev || !dev->initialized || !dev->spi) return ESP_ERR_INVALID_STATE;
    if (dev_is_sleeping_atomic(dev)) return ESP_OK;

    // Clear all interrupt flags (lower 16 bits = 0, clearing WAKIF) and enable WAKIE (BIT(30)) ONLY
    esp_err_t ret = mcp2518fd_write_32(dev, MCP2518FD_REG_CiINT, MCP2518FD_CIINT_SLEEP_IE);
    if (ret != ESP_OK) return ret;

    if (!for_deep_sleep && dev->config.int_pin >= 0 && gpio_get_level(dev->config.int_pin) == 0) {
        return ESP_ERR_INVALID_STATE; // nINT is already low (active bus or fault)
    }

    // Request SLEEP mode (LPMEN=0 retains all registers, filters & 2KB RAM while stopping 40MHz XTAL)
    uint32_t req_sleep = ((uint32_t)MCP2518FD_MODE_SLEEP << 24) | MCP2518FD_CICON_WAKE_FLAGS;
    ret = mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, req_sleep);
    if (ret != ESP_OK) return ret;

    // OSC register is clocked by SPI SCLK and remains readable in SLEEP; wait for OSCDIS=1 or OSCRDY=0
    uint32_t start_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    bool osc_stopped = false;
    while ((uint32_t)(esp_timer_get_time() / 1000ULL) - start_ms < 20) {
        uint32_t osc = 0;
        if (mcp2518fd_read_32(dev, MCP2518FD_REG_OSC, &osc) == ESP_OK) {
            if ((osc & (1U << 2)) != 0 || (osc & (1U << 10)) == 0) {
                osc_stopped = true;
                break;
            }
        }
        esp_rom_delay_us(250);
    }

    if (!osc_stopped) {
        ESP_LOGW(TAG, "CS=%d: MCP2518FD oscillator did not report stopped on SLEEP entry", (int)dev->config.cs_pin);
    }

    dev_set_sleeping_atomic(dev, true);
    dev->last_rx_empty = true;

    // If a bus wake pulse arrived right during SLEEP transition, abort standby sleep immediately
    if (!for_deep_sleep && dev->config.int_pin >= 0 && gpio_get_level(dev->config.int_pin) == 0) {
        return ESP_ERR_INVALID_STATE;
    }
    return ESP_OK;
}

static esp_err_t mcp2518fd_wake_locked(mcp2518fd_t *dev, bool force_restore) {
    if (!dev || !dev->initialized || !dev->spi) return ESP_ERR_INVALID_STATE;

    board_can_set_standby(false);
    if (!dev_is_sleeping_atomic(dev) && !force_restore) return ESP_OK;

    // On hybrid TWAI + MCP2518FD boards, disable GPIO nINT edge IRQ while awake so driving
    // does not fire thousands of unused GPIO interrupts/sec.
    if (!s_rx_task_uses_notify.load(std::memory_order_acquire) && dev->config.int_pin >= 0) {
        gpio_intr_disable(dev->config.int_pin);
    }

    // 1. Clear OSCDIS (0xE00 = 0) to start the 40MHz crystal if not already started by bus WAKIF.
    //    Per Microchip DS20006027/DS20005678, require two consecutive OSCRDY=1 & SCLKRDY=1 & OSCDIS=0
    //    confirmations before touching CAN SFRs (CiINT / CiCON).
    esp_err_t ret = mcp2518fd_write_32(dev, MCP2518FD_REG_OSC, 0x00000000);
    bool osc_ready = false;
    int consec_ready = 0;
    if (ret == ESP_OK) {
        const int64_t start_us = esp_timer_get_time();
        while ((esp_timer_get_time() - start_us) < 50000LL) {
            uint32_t osc = 0;
            if (mcp2518fd_read_32(dev, MCP2518FD_REG_OSC, &osc) == ESP_OK &&
                (osc & MCP2518FD_OSC_READY_MASK) == MCP2518FD_OSC_READY_VAL) {
                if (++consec_ready >= 2) {
                    osc_ready = true;
                    break;
                }
                esp_rom_delay_us(100);
                continue;
            }
            consec_ready = 0;
            if ((esp_timer_get_time() - start_us) < 4000LL) {
                esp_rom_delay_us(200);
            } else {
                vTaskDelay(1);
            }
        }
    }

    // 2. Clear WAKIF and restore operational RXIE | RXOVIE interrupts
    bool mode_ok = false;
    if (osc_ready) {
        mcp2518fd_write_32(dev, MCP2518FD_REG_CiINT, MCP2518FD_CIINT_NORMAL_IE);

        const mcp2518fd_mode_t target_mode = dev->config.listen_only
            ? MCP2518FD_MODE_LISTEN_ONLY
            : (dev->config.can_fd_enabled ? MCP2518FD_MODE_NORMAL : MCP2518FD_MODE_CLASSIC);
        uint32_t cicon = 0;
        if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon) == ESP_OK) {
            cicon &= ~((1U << 27) | (0x7U << 24) | (1U << 18) | (1U << 16));
            cicon |= (((uint32_t)target_mode & 0x7U) << 24) | MCP2518FD_CICON_WAKE_FLAGS;
            if (mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, cicon) == ESP_OK) {
                const int64_t mode_start_us = esp_timer_get_time();
                while ((esp_timer_get_time() - mode_start_us) < 50000LL) {
                    if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon) == ESP_OK &&
                        ((cicon >> 21) & 0x7U) == (uint32_t)target_mode) {
                        mode_ok = true;
                        break;
                    }
                    if ((esp_timer_get_time() - mode_start_us) < 2000LL) {
                        esp_rom_delay_us(150);
                    } else {
                        vTaskDelay(1);
                    }
                }
            }
        }
    }

    if (!osc_ready || !mode_ok) {
        ESP_LOGW(TAG, "CS=%d: Fast wake from SLEEP failed (osc_ready=%d, mode_ok=%d); re-initializing",
                 (int)dev->config.cs_pin, osc_ready ? 1 : 0, mode_ok ? 1 : 0);
        mcp2518fd_config_t cfg = dev->config;
        return mcp2518fd_init(dev, &cfg);
    }

    dev_set_sleeping_atomic(dev, false);
    dev->last_rx_empty = false;
    return ESP_OK;
}

esp_err_t mcp2518fd_enter_sleep(mcp2518fd_t *dev, bool for_deep_sleep) {
    if (!dev || !dev->initialized || !dev->spi) return ESP_ERR_INVALID_ARG;
    if (!for_deep_sleep && dev->config.int_pin < 0) return ESP_ERR_NOT_SUPPORTED;
    SemaphoreHandle_t mtx = dev->mutex;
    if (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(100)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    esp_err_t ret = mcp2518fd_prepare_config_for_sleep_locked(dev);
    if (ret == ESP_OK) {
        ret = mcp2518fd_commit_sleep_locked(dev, for_deep_sleep);
    }
    if (ret != ESP_OK && !for_deep_sleep) {
        // Always force_restore so rollback exits CONFIG mode even if dev->sleeping was not yet set
        mcp2518fd_wake_locked(dev, true);
    }
    if (mtx) xSemaphoreGive(mtx);
    return ret;
}

esp_err_t mcp2518fd_wake(mcp2518fd_t *dev) {
    if (!dev || !dev->initialized || !dev->spi) return ESP_ERR_INVALID_ARG;
    if (!dev_is_sleeping_atomic(dev)) {
        board_can_set_standby(false);
        return ESP_OK;
    }
    SemaphoreHandle_t mtx = dev->mutex;
    if (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(100)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    esp_err_t ret = mcp2518fd_wake_locked(dev);
    if (mtx) xSemaphoreGive(mtx);
    return ret;
}

bool mcp2518fd_is_sleeping(const mcp2518fd_t *dev) {
    return dev && dev->initialized && dev_is_sleeping_atomic(dev);
}

// =========================================================================
// Dual-CAN Subsystem Manager
// =========================================================================

static mcp2518fd_t s_can_bus[CAN_BUS_COUNT];
static bool s_dual_can_initialized = false;
static std::atomic<TaskHandle_t> s_rx_task_handle{nullptr};
static std::atomic<bool> s_mcp_int_pending[CAN_BUS_COUNT];
static bool s_mcp_isr_attached[CAN_BUS_COUNT] = {false, false};

static void IRAM_ATTR mcp2518fd_int_isr_handler(void *arg) {
    const uintptr_t bus_idx = reinterpret_cast<uintptr_t>(arg);
    if (bus_idx < CAN_BUS_COUNT) {
        s_mcp_int_pending[bus_idx].store(true, std::memory_order_release);
    }
    if (!s_rx_task_uses_notify.load(std::memory_order_acquire)) {
        return;
    }
    TaskHandle_t task = s_rx_task_handle.load(std::memory_order_acquire);
    if (task != nullptr) {
        BaseType_t hpw = pdFALSE;
        vTaskNotifyGiveFromISR(task, &hpw);
        if (hpw == pdTRUE) {
            portYIELD_FROM_ISR();
        }
    }
}

void dual_can_register_rx_task(TaskHandle_t task_handle, bool use_task_notify) {
    s_rx_task_handle.store(task_handle, std::memory_order_release);
    s_rx_task_uses_notify.store(use_task_notify, std::memory_order_release);
#if CONFIG_IDF_TARGET_ESP32S3
    if (!task_handle || !s_dual_can_initialized) return;

    esp_err_t isr_err = gpio_install_isr_service(0);
    if (isr_err != ESP_OK && isr_err != ESP_ERR_INVALID_STATE) {
        ESP_LOGW(TAG, "gpio_install_isr_service failed (%s); falling back to polling", esp_err_to_name(isr_err));
        return;
    }

    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        mcp2518fd_t *dev = &s_can_bus[i];
        if (!dev->initialized || dev->config.int_pin < 0 || s_mcp_isr_attached[i]) continue;
        s_mcp_int_pending[i].store(false, std::memory_order_relaxed);
        gpio_set_intr_type(dev->config.int_pin, GPIO_INTR_NEGEDGE);
        if (gpio_isr_handler_add(dev->config.int_pin, mcp2518fd_int_isr_handler,
                                 reinterpret_cast<void*>(static_cast<uintptr_t>(i))) == ESP_OK) {
            s_mcp_isr_attached[i] = true;
            if (!use_task_notify && !dev_is_sleeping_atomic(dev)) {
                // On hybrid TWAI + MCP2518FD boards, keep nINT IRQ disabled during Active driving
                // (can_rx_task polls GPIO level directly) and enable it only during SLEEP for WUP latching.
                gpio_intr_disable(dev->config.int_pin);
            }
            ESP_LOGI(TAG, "Attached nINT %s ISR on CAN%d (GPIO %d)",
                     use_task_notify ? "wake/RX" : "standby-wake", i, (int)dev->config.int_pin);
        }
    }
#endif
}

esp_err_t dual_can_init(void) {
    return dual_can_init_with_phy(false, false, false, false);
}

esp_err_t dual_can_init_with_phy(bool can0_fd, bool can1_fd, bool can0_listen_only, bool can1_listen_only) {
    if (s_dual_can_initialized) {
        dual_can_configure_bus_phy(CAN_BUS_0, can0_fd, can0_listen_only);
        dual_can_configure_bus_phy(CAN_BUS_1, can1_fd, can1_listen_only);
        return ESP_OK;
    }

#if CONFIG_IDF_TARGET_ESP32S3
    ESP_LOGI(TAG, "Initializing MCP2518FD CAN subsystem on ESP32-S3 (CAN0=%s, CAN1=%s)...",
             can0_fd ? "CAN_FD" : "CLASSIC", can1_fd ? "CAN_FD" : "CLASSIC");

    esp_err_t ret = ESP_OK;
    esp_err_t ret0 = ESP_ERR_NOT_SUPPORTED;
    esp_err_t ret1 = ESP_ERR_NOT_SUPPORTED;

#if defined(CAN0_SPI_HOST)
    // 1. Initialize Channel 0 SPI master bus
    spi_bus_config_t bus0_cfg = {};
    bus0_cfg.mosi_io_num = CAN0_SPI_MOSI_PIN;
    bus0_cfg.miso_io_num = CAN0_SPI_MISO_PIN;
    bus0_cfg.sclk_io_num = CAN0_SPI_SCK_PIN;
    bus0_cfg.quadwp_io_num = -1;
    bus0_cfg.quadhd_io_num = -1;
    bus0_cfg.max_transfer_sz = 128;

    ret = spi_bus_initialize(CAN0_SPI_HOST, &bus0_cfg, SPI_DMA_CH_AUTO);
    if (ret != ESP_OK && ret != ESP_ERR_INVALID_STATE) {
        ESP_LOGE(TAG, "Failed initializing SPI bus for Channel 0 (%s)", esp_err_to_name(ret));
    }
    gpio_pullup_en(CAN0_SPI_MISO_PIN);
#endif

    // 2. Initialize Channel 1 SPI master bus
#if defined(CAN1_SPI_HOST)
#if defined(CAN0_SPI_HOST)
    if (CAN1_SPI_HOST != CAN0_SPI_HOST)
#endif
    {
        spi_bus_config_t bus1_cfg = {};
        bus1_cfg.mosi_io_num = CAN1_SPI_MOSI_PIN;
        bus1_cfg.miso_io_num = CAN1_SPI_MISO_PIN;
        bus1_cfg.sclk_io_num = CAN1_SPI_SCK_PIN;
        bus1_cfg.quadwp_io_num = -1;
        bus1_cfg.quadhd_io_num = -1;
        bus1_cfg.max_transfer_sz = 128;

        ret = spi_bus_initialize(CAN1_SPI_HOST, &bus1_cfg, SPI_DMA_CH_AUTO);
        if (ret != ESP_OK && ret != ESP_ERR_INVALID_STATE) {
            ESP_LOGE(TAG, "Failed initializing SPI bus for Channel 1 (%s)", esp_err_to_name(ret));
        }
        gpio_pullup_en(CAN1_SPI_MISO_PIN);
    }
#endif

#if defined(CAN0_SPI_HOST)
    // 3. Initialize Channel 0 per configured PHY
    mcp2518fd_config_t cfg0 = {};
    cfg0.spi_host = CAN0_SPI_HOST;
    cfg0.cs_pin = CAN0_CS_PIN;
    cfg0.int_pin = CAN0_INT_PIN;
    cfg0.osc_freq = MCP2518FD_OSC_40MHZ;
#ifdef CAN0_SPI_CLOCK_HZ
    cfg0.spi_clock_hz = CAN0_SPI_CLOCK_HZ;
#endif
    cfg0.nominal_kbps = 500;
    cfg0.data_kbps = can0_fd ? 2000 : 0;
    cfg0.can_fd_enabled = can0_fd;
    cfg0.listen_only = can0_listen_only;

    ret0 = mcp2518fd_init(&s_can_bus[CAN_BUS_0], &cfg0);
    if (ret0 != ESP_OK) {
        ESP_LOGW(TAG, "Channel 0 (MCP2518FD) failed to init (%s)", esp_err_to_name(ret0));
    }
#endif

#if defined(CAN1_SPI_HOST)
    // 4. Initialize Channel 1 per configured PHY
    mcp2518fd_config_t cfg1 = {};
    cfg1.spi_host = CAN1_SPI_HOST;
    cfg1.cs_pin = CAN1_CS_PIN;
    cfg1.int_pin = CAN1_INT_PIN;
    cfg1.osc_freq = MCP2518FD_OSC_40MHZ;
#ifdef CAN1_SPI_CLOCK_HZ
    cfg1.spi_clock_hz = CAN1_SPI_CLOCK_HZ;
#endif
    cfg1.nominal_kbps = 500;
    cfg1.data_kbps = can1_fd ? 2000 : 0;
    cfg1.can_fd_enabled = can1_fd;
    cfg1.listen_only = can1_listen_only;

    ret1 = mcp2518fd_init(&s_can_bus[CAN_BUS_1], &cfg1);
    if (ret1 != ESP_OK) {
        ESP_LOGW(TAG, "Channel 1 (MCP2518FD) failed to init (%s)", esp_err_to_name(ret1));
    }
#endif

    if (ret0 == ESP_OK || ret1 == ESP_OK) {
        s_dual_can_initialized = true;
        ESP_LOGI(TAG, "MCP2518FD status: Bus 0 (%s), Bus 1 (%s)",
                 ret0 == ESP_OK ? "READY" : (ret0 == ESP_ERR_NOT_SUPPORTED ? "ONCHIP_TWAI" : "OFFLINE"),
                 ret1 == ESP_OK ? "READY" : "OFFLINE");
        return ESP_OK;
    }

    return ESP_FAIL;
#else
    (void)can0_fd;
    (void)can1_fd;
    (void)can0_listen_only;
    (void)can1_listen_only;
    ESP_LOGI(TAG, "Single-CAN platform (ESP32-C3 TWAI on-chip)");
    return ESP_OK;
#endif
}

esp_err_t dual_can_configure_bus_phy(can_bus_t bus, bool can_fd_enabled, bool listen_only) {
    if (bus >= CAN_BUS_COUNT) return ESP_ERR_INVALID_ARG;
    if (dual_can_is_standby_active()) {
        dual_can_wake_from_sleep();
    }
    mcp2518fd_t *dev = &s_can_bus[bus];
    SemaphoreHandle_t mtx = dev->mutex;
    if (mtx && xSemaphoreTake(mtx, pdMS_TO_TICKS(100)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    if (!dev->initialized) {
        if (mtx) xSemaphoreGive(mtx);
        return ESP_ERR_INVALID_STATE;
    }

    bool fd_changed = (dev->config.can_fd_enabled != can_fd_enabled);
    bool lo_changed = (dev->config.listen_only != listen_only);
    if (!fd_changed && !lo_changed) {
        if (mtx) xSemaphoreGive(mtx);
        return ESP_OK;
    }

    if (fd_changed) {
        board_can_set_standby(false);
        mcp2518fd_config_t cfg = dev->config;
        cfg.can_fd_enabled = can_fd_enabled;
        cfg.data_kbps = can_fd_enabled ? 2000 : 0;
        cfg.listen_only = listen_only;
        esp_err_t ret = mcp2518fd_init(dev, &cfg);
        if (mtx) xSemaphoreGive(mtx);
        if (ret == ESP_OK) {
            ESP_LOGI(TAG, "Reconfigured MCP2518FD bus %d PHY -> %s (listen_only=%d)",
                     (int)bus, can_fd_enabled ? "CAN_FD 500k/2M" : "CLASSIC 500k", listen_only ? 1 : 0);
        }
        return ret;
    }

    dev->config.listen_only = listen_only;
    if (mtx) xSemaphoreGive(mtx);

    mcp2518fd_mode_t mode = listen_only
        ? MCP2518FD_MODE_LISTEN_ONLY
        : (can_fd_enabled ? MCP2518FD_MODE_NORMAL : MCP2518FD_MODE_CLASSIC);
    esp_err_t ret = mcp2518fd_set_mode(dev, mode);
    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "Dual-CAN bus %d switched to %s", (int)bus, listen_only ? "LISTEN_ONLY" : "ACTIVE");
    }
    return ret;
}

bool dual_can_is_available(can_bus_t bus) {
    if (bus >= CAN_BUS_COUNT) return false;
    return s_can_bus[bus].initialized;
}

mcp2518fd_t* dual_can_get_device(can_bus_t bus) {
    if (bus >= CAN_BUS_COUNT) return nullptr;
    return &s_can_bus[bus];
}

esp_err_t dual_can_get_status_snapshot(can_bus_t bus, mcp2518fd_status_snapshot_t *out) {
    if (!out) return ESP_ERR_INVALID_ARG;
    memset(out, 0, sizeof(*out));
    if (bus >= CAN_BUS_COUNT) return ESP_ERR_INVALID_ARG;
    return mcp2518fd_get_status_snapshot(&s_can_bus[bus], out);
}

esp_err_t dual_can_send(can_bus_t bus, const can_fd_frame_t *frame, TickType_t wait_ticks) {
    if (bus >= CAN_BUS_COUNT || !s_can_bus[bus].initialized) return ESP_ERR_INVALID_STATE;
    return mcp2518fd_transmit(&s_can_bus[bus], frame, wait_ticks);
}

esp_err_t dual_can_send_twai(can_bus_t bus, const twai_message_t *msg, TickType_t wait_ticks) {
    if (!msg) return ESP_ERR_INVALID_ARG;
    can_fd_frame_t frame;
    can_twai_to_fd(msg, bus, &frame);
    return dual_can_send(bus, &frame, wait_ticks);
}

esp_err_t dual_can_receive(can_bus_t bus, can_fd_frame_t *frame, TickType_t wait_ticks) {
    if (bus >= CAN_BUS_COUNT || !s_can_bus[bus].initialized) return ESP_ERR_INVALID_STATE;
    esp_err_t ret = mcp2518fd_receive(&s_can_bus[bus], frame, wait_ticks);
    if (ret == ESP_OK && frame) {
        frame->bus = static_cast<uint8_t>(bus);
    }
    return ret;
}

esp_err_t dual_can_poll_receive(can_bus_t bus, can_fd_frame_t *frame) {
    if (bus >= CAN_BUS_COUNT || !frame) return ESP_ERR_INVALID_ARG;
    mcp2518fd_t *dev = &s_can_bus[bus];
    if (!dev->initialized) return ESP_ERR_INVALID_STATE;

    const bool irq_fired = s_mcp_int_pending[bus].exchange(false, std::memory_order_acq_rel);
    if (dev_is_sleeping_atomic(dev)) {
        const bool int_low = (dev->config.int_pin >= 0 && gpio_get_level(dev->config.int_pin) == 0);
        if (!irq_fired && !int_low) {
            return ESP_ERR_NOT_FOUND;
        }
        dual_can_wake_from_sleep();
    }

    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000ULL);
    if (!irq_fired && dev->last_rx_empty && dev->config.int_pin >= 0) {
        const uint32_t fallback_ms = (power_mgr_get_tier() == POWER_TIER_STANDBY) ? 250U : 2U;
        if (gpio_get_level(dev->config.int_pin) != 0 && (now_ms - dev->last_rx_poll_ms) < fallback_ms) {
            return ESP_ERR_NOT_FOUND;
        }
    }
    esp_err_t ret = mcp2518fd_receive(dev, frame, pdMS_TO_TICKS(5));
    if (ret == ESP_OK) {
        frame->bus = static_cast<uint8_t>(bus);
    } else if (ret == ESP_ERR_NOT_FOUND) {
        dev->last_rx_poll_ms = now_ms;
    }
    return ret;
}

bool dual_can_is_sleeping(can_bus_t bus) {
    if (bus >= CAN_BUS_COUNT) return false;
    return s_can_bus[bus].initialized && dev_is_sleeping_atomic(&s_can_bus[bus]);
}

bool dual_can_any_sleeping(void) {
    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        if (s_can_bus[i].initialized && dev_is_sleeping_atomic(&s_can_bus[i])) return true;
    }
    return false;
}

bool dual_can_is_standby_active(void) {
    return s_standby_active.load(std::memory_order_acquire) ||
           board_can_is_standby() ||
           dual_can_any_sleeping();
}

bool dual_can_check_wake_interrupt(void) {
    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        mcp2518fd_t *dev = &s_can_bus[i];
        if (!dev->initialized || !dev_is_sleeping_atomic(dev)) continue;
        if (s_mcp_int_pending[i].load(std::memory_order_acquire) ||
            (dev->config.int_pin >= 0 && gpio_get_level(dev->config.int_pin) == 0)) {
            return true;
        }
    }
    return false;
}

uint32_t dual_can_get_wake_epoch(void) {
    return s_wake_epoch.load(std::memory_order_seq_cst);
}

esp_err_t dual_can_enter_standby_sleep(void) {
    return dual_can_enter_standby_sleep_if_epoch(dual_can_get_wake_epoch());
}

esp_err_t dual_can_enter_standby_sleep_if_epoch(uint32_t expected_wake_epoch) {
#if CONFIG_IDF_TARGET_ESP32S3
    const uint32_t start_epoch = expected_wake_epoch;
    std::lock_guard<std::mutex> op_lock(s_standby_op_mutex);
    s_standby_in_progress.store(true, std::memory_order_seq_cst);
    struct StandbyProgressGuard {
        ~StandbyProgressGuard() { s_standby_in_progress.store(false, std::memory_order_release); }
    } progress_guard;

    if (s_wake_epoch.load(std::memory_order_seq_cst) != start_epoch) {
        return ESP_ERR_INVALID_STATE;
    }

    // Phase 1: Transition initialized MCP2518FD controller(s) to CONFIG mode and drain RX FIFO 2
    bool bus_locked[CAN_BUS_COUNT] = {false, false};
    bool bus_active[CAN_BUS_COUNT] = {false, false};
    bool any_mcp_active = false;
    esp_err_t overall = ESP_OK;

    if (s_dual_can_initialized) {
        for (int i = 0; i < CAN_BUS_COUNT; ++i) {
            mcp2518fd_t *dev = &s_can_bus[i];
            if (!dev->initialized || !dev->spi) continue;
            if (dev->config.int_pin < 0) {
                // Without nINT we cannot detect WAKIF without SPI polling
                overall = ESP_ERR_NOT_SUPPORTED;
                break;
            }
            if (dev->mutex && xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(100)) != pdTRUE) {
                overall = ESP_ERR_TIMEOUT;
                break;
            }
            bus_locked[i] = (dev->mutex != nullptr);
            bus_active[i] = true;
            any_mcp_active = true;
            if (s_wake_epoch.load(std::memory_order_acquire) != start_epoch) {
                overall = ESP_ERR_INVALID_STATE;
                break;
            }
            if (!dev_is_sleeping_atomic(dev)) {
                esp_err_t ret = mcp2518fd_prepare_config_for_sleep_locked(dev);
                if (ret != ESP_OK) {
                    overall = ret;
                    break;
                }
            }
        }
    }

    if (overall == ESP_OK && !any_mcp_active && !board_has_can_stb_pins()) {
        overall = ESP_ERR_NOT_SUPPORTED;
    }

    // Abort cleanly before touching transceivers if a concurrent TX/wake arrived during Phase 1
    if (overall == ESP_OK && s_wake_epoch.load(std::memory_order_acquire) != start_epoch) {
        overall = ESP_ERR_INVALID_STATE;
    }

    // Phase 2: Place CAN transceivers into Standby BEFORE clearing WAKIF and entering MCP2518FD SLEEP
    // so any STB 0->1 RXD transition settles cleanly before WAKIE is armed.
    if (overall == ESP_OK) {
        board_can_set_standby(true);
    }

    // Phase 3: Arm WAKIE only and commit MCP2518FD_MODE_SLEEP (stops 40MHz XTAL, retains RAM/config)
    if (overall == ESP_OK && s_dual_can_initialized) {
        for (int i = 0; i < CAN_BUS_COUNT; ++i) {
            if (!bus_active[i]) continue;
            if (s_wake_epoch.load(std::memory_order_acquire) != start_epoch) {
                overall = ESP_ERR_INVALID_STATE;
                break;
            }
            mcp2518fd_t *dev = &s_can_bus[i];
            s_mcp_int_pending[i].store(false, std::memory_order_relaxed);
            if (!dev_is_sleeping_atomic(dev)) {
                if (s_mcp_isr_attached[i] && !s_rx_task_uses_notify.load(std::memory_order_acquire) &&
                    dev->config.int_pin >= 0) {
                    gpio_intr_enable(dev->config.int_pin);
                }
                esp_err_t ret = mcp2518fd_commit_sleep_locked(dev, false);
                if (ret != ESP_OK) {
                    overall = ret;
                    break;
                }
            }
        }
    }

    if (overall == ESP_OK && s_wake_epoch.load(std::memory_order_acquire) != start_epoch) {
        overall = ESP_ERR_INVALID_STATE;
    }

    // Roll back cleanly if any bus failed or a concurrent wake/TX arrived during sleep entry
    if (overall != ESP_OK) {
        board_can_set_standby(false);
        for (int i = 0; i < CAN_BUS_COUNT; ++i) {
            if (!bus_active[i]) continue;
            mcp2518fd_t *dev = &s_can_bus[i];
            mcp2518fd_wake_locked(dev, true);
        }
    }

    // Publish standby state strictly under s_standby_op_mutex (before progress_guard clears)
    // so concurrent Core 0 wakes cannot be overwritten by a stale shadow flag.
    s_standby_active.store(overall == ESP_OK, std::memory_order_release);

    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        if (bus_locked[i]) {
            xSemaphoreGive(s_can_bus[i].mutex);
        }
    }

    if (overall == ESP_OK) {
        ESP_LOGI(TAG, "CAN Standby Sleep active (%s%s%s)",
                 any_mcp_active ? "MCP2518FD SLEEP + WAKIE/WAKFIL" : "",
                 (any_mcp_active && board_has_can_stb_pins()) ? ", " : "",
                 board_has_can_stb_pins() ? "transceivers STB=1" : "");
    }
    return overall;
#else
    (void)expected_wake_epoch;
    return ESP_ERR_NOT_SUPPORTED;
#endif
}

esp_err_t dual_can_wake_from_sleep(void) {
    // Advance wake epoch immediately (lock-free, seq_cst Dekker barrier with s_standby_in_progress)
    // so any in-progress dual_can_enter_standby_sleep() aborts cleanly.
    s_wake_epoch.fetch_add(1, std::memory_order_seq_cst);

    if (!s_standby_in_progress.load(std::memory_order_seq_cst) &&
        !dual_can_is_standby_active()) {
        return ESP_OK;
    }

    esp_err_t overall = ESP_OK;
    bool actually_woke = false;
    {
        std::lock_guard<std::mutex> op_lock(s_standby_op_mutex);
        actually_woke = s_standby_active.exchange(false, std::memory_order_acq_rel) ||
                        board_can_is_standby();
        board_can_set_standby(false);
#if CONFIG_IDF_TARGET_ESP32S3
        if (s_dual_can_initialized) {
            bool woke_any = false;
            for (int i = 0; i < CAN_BUS_COUNT; ++i) {
                mcp2518fd_t *dev = &s_can_bus[i];
                if (!dev->initialized || !dev->spi) continue;
                if (!dev_is_sleeping_atomic(dev)) {
                    if (s_mcp_isr_attached[i] && !s_rx_task_uses_notify.load(std::memory_order_acquire) &&
                        dev->config.int_pin >= 0) {
                        gpio_intr_disable(dev->config.int_pin);
                    }
                    continue;
                }
                s_mcp_int_pending[i].store(false, std::memory_order_relaxed);
                esp_err_t ret = mcp2518fd_wake(dev);
                if (ret != ESP_OK) {
                    overall = ret;
                } else {
                    woke_any = true;
                }
            }
            if (woke_any) {
                actually_woke = true;
                ESP_LOGI(TAG, "MCP2518FD controller(s) woken from SLEEP to operational mode");
            }
        }
#endif
    }

    if (actually_woke && s_rx_task_uses_notify.load(std::memory_order_acquire)) {
        TaskHandle_t rx_task = s_rx_task_handle.load(std::memory_order_acquire);
        if (rx_task != nullptr && rx_task != xTaskGetCurrentTaskHandle()) {
            xTaskNotifyGive(rx_task);
        }
    }
    return overall;
}

void dual_can_clear_boot_overflows(void) {
    for (int i = 0; i < CAN_BUS_COUNT; i++) {
        mcp2518fd_t *dev = &s_can_bus[i];
        if (!dev->initialized) continue;
        if (dev->mutex && xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
            mcp2518fd_write_byte(dev, MCP2518FD_REG_CiFIFOSTA(2), 0x00);
            dev->rx_overflow_count = 0;
            dev->last_rx_empty = false;
            xSemaphoreGive(dev->mutex);
        }
    }
}

esp_err_t dual_can_set_listen_only(bool listen_only) {
    if (dual_can_is_standby_active()) {
        dual_can_wake_from_sleep();
    }
    esp_err_t overall = ESP_OK;
    for (int i = 0; i < CAN_BUS_COUNT; i++) {
        mcp2518fd_t *dev = &s_can_bus[i];
        bool is_init = false;
        bool is_fd = false;
        if (dev->mutex && xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
            is_init = dev->initialized;
            if (is_init) {
                dev->config.listen_only = listen_only;
                is_fd = dev->config.can_fd_enabled;
            }
            xSemaphoreGive(dev->mutex);
        } else if (!dev->mutex) {
            is_init = dev->initialized;
            if (is_init) {
                dev->config.listen_only = listen_only;
                is_fd = dev->config.can_fd_enabled;
            }
        }
        if (!is_init) continue;
        mcp2518fd_mode_t mode = listen_only
            ? MCP2518FD_MODE_LISTEN_ONLY
            : (is_fd ? MCP2518FD_MODE_NORMAL : MCP2518FD_MODE_CLASSIC);
        esp_err_t ret = mcp2518fd_set_mode(dev, mode);
        if (ret != ESP_OK) {
            overall = ret;
        } else {
            ESP_LOGI(TAG, "Dual-CAN bus %d switched to %s", i, listen_only ? "LISTEN_ONLY" : "ACTIVE");
        }
    }
    return overall;
}

void dual_can_prepare_sleep(void) {
#if CONFIG_IDF_TARGET_ESP32S3
    std::lock_guard<std::mutex> op_lock(s_standby_op_mutex);
    if (!s_dual_can_initialized) {
        board_can_set_standby(true);
        if (board_can_is_standby()) {
            s_standby_active.store(true, std::memory_order_release);
        }
        return;
    }

    bool bus_locked[CAN_BUS_COUNT] = {false, false};
    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        mcp2518fd_t *dev = &s_can_bus[i];
        bus_locked[i] = (dev->mutex && xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(100)) == pdTRUE);
        if (!dev->initialized || !dev->spi) continue;
        dev->config.listen_only = true;
        // If already sleeping from Tier 2 Standby but nINT is LOW (stale WAKIF), wake and clear it
        // so EXT1 ANY_LOW does not immediately bounce the chip back out of Tier 3 Deep Sleep.
        if (dev_is_sleeping_atomic(dev) && dev->config.int_pin >= 0 && gpio_get_level(dev->config.int_pin) == 0) {
            mcp2518fd_wake_locked(dev, true);
        }
        if (!dev_is_sleeping_atomic(dev)) {
            mcp2518fd_prepare_config_for_sleep_locked(dev);
        }
    }

    // Put transceivers into Standby BEFORE clearing WAKIF & entering MCP2518FD SLEEP
    // so TCAN3413 WUP wake pulses pass cleanly to MCP2518FD WAKFIL -> WAKIF -> nINT EXT1 wake.
    board_can_set_standby(true);

    for (int i = 0; i < CAN_BUS_COUNT; ++i) {
        mcp2518fd_t *dev = &s_can_bus[i];
        if (dev->initialized && dev->spi && !dev_is_sleeping_atomic(dev)) {
            mcp2518fd_commit_sleep_locked(dev, true);
        }
        if (bus_locked[i]) {
            xSemaphoreGive(dev->mutex);
        }
    }
    s_standby_active.store(true, std::memory_order_release);
    ESP_LOGI(TAG, "Dual-CAN controllers placed in SLEEP mode (40MHz XTAL off) with WAKIE/WAKFIL armed for EXT1 wake");
#endif
}

void dual_can_shutdown(void) {
#if CONFIG_IDF_TARGET_ESP32S3
    s_standby_active.store(false, std::memory_order_release);
    if (!s_dual_can_initialized) return;
    s_dual_can_initialized = false;
    s_rx_task_handle.store(nullptr, std::memory_order_release);

    for (int i = 0; i < CAN_BUS_COUNT; i++) {
        mcp2518fd_t *dev = &s_can_bus[i];
        if (s_mcp_isr_attached[i] && dev->config.int_pin >= 0) {
            gpio_isr_handler_remove(dev->config.int_pin);
            gpio_set_intr_type(dev->config.int_pin, GPIO_INTR_DISABLE);
            s_mcp_isr_attached[i] = false;
        }
        if (dev->mutex) xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(50));
        bool was_init = dev->initialized;
        bool was_sleeping = dev_is_sleeping_atomic(dev);
        dev->initialized = false;
        dev_set_sleeping_atomic(dev, false);
        if (was_init && dev->spi && !was_sleeping) {
            mcp2518fd_write_32(dev, MCP2518FD_REG_CiINT, 0x00000000);
            uint32_t cicon = 0;
            if (mcp2518fd_read_32(dev, MCP2518FD_REG_CiCON, &cicon) == ESP_OK) {
                cicon &= ~(0x7 << 24);
                cicon |= ((uint32_t)MCP2518FD_MODE_CONFIG) << 24;
                mcp2518fd_write_32(dev, MCP2518FD_REG_CiCON, cicon);
            }
        }
        if (dev->spi) {
            spi_bus_remove_device(dev->spi);
            dev->spi = nullptr;
        }
        if (dev->mutex) xSemaphoreGive(dev->mutex);
    }

#if defined(CAN0_SPI_HOST)
    spi_bus_free(CAN0_SPI_HOST);
    // Restore SPI pins (including strapping pins GPIO3 / GPIO46 on DevKit CAN0) to clean defaults before reset
    gpio_reset_pin(CAN0_SPI_SCK_PIN);
    gpio_reset_pin(CAN0_SPI_MOSI_PIN);
    gpio_reset_pin(CAN0_SPI_MISO_PIN);
    gpio_reset_pin(CAN0_CS_PIN);
#endif
#if defined(CAN1_SPI_HOST)
#if defined(CAN0_SPI_HOST)
    if (CAN1_SPI_HOST != CAN0_SPI_HOST) {
        spi_bus_free(CAN1_SPI_HOST);
    }
#else
    spi_bus_free(CAN1_SPI_HOST);
#endif
    gpio_reset_pin(CAN1_SPI_SCK_PIN);
    gpio_reset_pin(CAN1_SPI_MOSI_PIN);
    gpio_reset_pin(CAN1_SPI_MISO_PIN);
    gpio_reset_pin(CAN1_CS_PIN);
#endif
    ESP_LOGI(TAG, "MCP2518FD SPI buses quiesced for restart");
#endif
}

