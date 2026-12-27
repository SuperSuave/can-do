#include "relay_can_hal.h"
#include "relay_board.h"

#include "driver/twai.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"

#if CONFIG_IDF_TARGET_ESP32S3
#include "mcp2518fd.h"
#endif

#include <atomic>
#include <cstring>
#include <mutex>

static const char* TAG = "RELAY_CAN";

static constexpr uint32_t TX_POST_SETTLE_MS       = 250U;  // Keep transceiver active after TX so hardware retries finish
static constexpr uint32_t MCP_SLEEP_RETRY_BACKOFF = 2000U; // Avoid thrashing SPI/XTAL if bus nINT blocks MCP SLEEP

struct PortConfigState {
    uint8_t        logical_bus = 0;
    RelayPhyMode   phy_mode    = RelayPhyMode::CLASSIC_500K;
    bool           listen_only = false;
    bool           hw_online   = false;
    uint16_t       tx_ok_delta = 0;
    uint16_t       tx_fail_delta = 0;
    RelayPortState last_reported_state = RelayPortState::OFF;
};

static std::mutex s_can_mutex;
static PortConfigState s_ports[RELAY_MAX_PORTS];
static bool s_twai_installed = false;
static bool s_twai_running = false;
static bool s_twai_listen_only = false;
#if CONFIG_IDF_TARGET_ESP32S3
static uint32_t s_last_mcp_sleep_fail_ms = 0;
#endif
static std::atomic<bool> s_plan_active{false};
static std::atomic<bool> s_rx_active{false};
static std::atomic<bool> s_standby_hint{false};
static std::atomic<uint32_t> s_transceiver_hold_until_ms{0};

static inline uint32_t now_ms(void) {
    return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
}

// On ESP32-C3, mcp2518fd.cpp is not linked, so provide board_can_set_standby() for GPIO 6 STB.
#if !CONFIG_IDF_TARGET_ESP32S3
static std::atomic<bool> s_c3_stb_standby{false};

extern "C" void board_can_set_standby(bool standby) {
    if (CAN_STB_PIN < 0) return;
    if (s_c3_stb_standby.exchange(standby, std::memory_order_acq_rel) == standby) {
        return;
    }
    gpio_set_level(CAN_STB_PIN, standby ? 1 : 0);
    esp_rom_delay_us(standby ? 50 : 30);
}

extern "C" bool board_can_is_standby(void) {
    return s_c3_stb_standby.load(std::memory_order_acquire);
}
#endif

static void wake_transceivers_now(uint32_t hold_ms) {
    const uint32_t ts = now_ms();
    const uint32_t until = ts + hold_ms;
    const uint32_t cur = s_transceiver_hold_until_ms.load(std::memory_order_acquire);
    if (cur == 0 || static_cast<int32_t>(until - cur) > 0) {
        s_transceiver_hold_until_ms.store(until ? until : 1U, std::memory_order_release);
    }
#if CONFIG_IDF_TARGET_ESP32S3
    dual_can_wake_from_sleep();
#endif
    board_can_set_standby(false);
}

static void enter_transceivers_standby_locked(uint32_t ts) {
#if CONFIG_IDF_TARGET_ESP32S3
    if (s_standby_hint.load(std::memory_order_acquire)) {
        const bool has_mcp = dual_can_is_available(CAN_BUS_0) || dual_can_is_available(CAN_BUS_1);
        const bool all_mcp_sleeping =
            (!dual_can_is_available(CAN_BUS_0) || dual_can_is_sleeping(CAN_BUS_0)) &&
            (!dual_can_is_available(CAN_BUS_1) || dual_can_is_sleeping(CAN_BUS_1));
        if (has_mcp && !all_mcp_sleeping) {
            if (s_last_mcp_sleep_fail_ms == 0 || (ts - s_last_mcp_sleep_fail_ms) >= MCP_SLEEP_RETRY_BACKOFF) {
                esp_err_t err = dual_can_enter_standby_sleep();
                if (err == ESP_OK) {
                    s_last_mcp_sleep_fail_ms = 0;
                    return;
                }
                s_last_mcp_sleep_fail_ms = ts ? ts : 1U;
            }
        } else if (has_mcp && all_mcp_sleeping) {
            // Already in MCP SLEEP + STB=1; do not re-enter or flood logs
            board_can_set_standby(true);
            return;
        }
    }
    board_can_set_standby(true);
#else
    (void)ts;
    board_can_set_standby(true);
#endif
}

static esp_err_t setup_twai_port0(bool enable, bool listen_only) {
    if (!enable) {
        if (s_twai_installed) {
            twai_status_info_t st = {};
            if (twai_get_status_info(&st) == ESP_OK && st.state == TWAI_STATE_RUNNING) {
                twai_stop();
            }
            s_twai_running = false;
        }
        return ESP_OK;
    }

    if (s_twai_installed && s_twai_listen_only != listen_only) {
        twai_status_info_t st = {};
        if (twai_get_status_info(&st) == ESP_OK && st.state == TWAI_STATE_RUNNING) {
            twai_stop();
        }
        s_twai_running = false;
        esp_err_t uerr = twai_driver_uninstall();
        if (uerr != ESP_OK) {
            ESP_LOGE(TAG, "TWAI uninstall failed: %s", esp_err_to_name(uerr));
            return uerr;
        }
        s_twai_installed = false;
    }

    if (!s_twai_installed) {
        twai_mode_t mode = listen_only ? TWAI_MODE_LISTEN_ONLY : TWAI_MODE_NORMAL;
        twai_general_config_t g_cfg = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX_PIN, CAN_RX_PIN, mode);
        g_cfg.rx_queue_len = 32;
        g_cfg.tx_queue_len = 32;
        g_cfg.alerts_enabled = TWAI_ALERT_BUS_OFF | TWAI_ALERT_BUS_RECOVERED | TWAI_ALERT_TX_FAILED;
        twai_timing_config_t t_cfg = TWAI_TIMING_CONFIG_500KBITS();
        twai_filter_config_t f_cfg = TWAI_FILTER_CONFIG_ACCEPT_ALL();

        esp_err_t err = twai_driver_install(&g_cfg, &t_cfg, &f_cfg);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "TWAI install failed: %s", esp_err_to_name(err));
            return err;
        }
        s_twai_installed = true;
        s_twai_listen_only = listen_only;
    }

    if (!s_twai_running) {
        esp_err_t err = twai_start();
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "TWAI start failed: %s", esp_err_to_name(err));
            return err;
        }
        s_twai_running = true;
    }
    return ESP_OK;
}

esp_err_t relay_can_hal_init(void) {
    std::lock_guard<std::mutex> lock(s_can_mutex);

    for (uint8_t i = 0; i < RELAY_MAX_PORTS; ++i) {
        s_ports[i] = {};
        s_ports[i].phy_mode = RelayPhyMode::CLASSIC_500K;
    }

#if CONFIG_IDF_TARGET_ESP32S3
    // Reuse primary S3 MCP2518FD driver:
    //   - WiCAN-EB-S3: initializes Port 1 (Bus 1) MCP2518FD; Port 0 uses on-chip TWAI.
    //   - DevKit HAT : initializes both Port 0 (Bus 0) & Port 1 (Bus 1) MCP2518FD.
    esp_err_t mcp_err = dual_can_init_with_phy(false, false, false, false);
    if (mcp_err != ESP_OK) {
        ESP_LOGW(TAG, "MCP2518FD init returned %s (hardware absent or bench mode)", esp_err_to_name(mcp_err));
    }

    if constexpr (RELAY_PORT0_IS_TWAI) {
        esp_err_t tw_err = setup_twai_port0(true, false);
        s_ports[0].hw_online = (tw_err == ESP_OK);
    } else {
        s_ports[0].hw_online = dual_can_is_available(CAN_BUS_0);
    }
    s_ports[1].hw_online = dual_can_is_available(CAN_BUS_1);
    ESP_LOGI(TAG, "%s CAN HAL ready: port0=%s (%s), port1=%s (%s)",
             RELAY_BOARD_NAME,
             s_ports[0].hw_online ? "ONLINE" : "OFFLINE",
             RELAY_PORT0_IS_TWAI ? "TWAI" : "MCP2518FD",
             s_ports[1].hw_online ? "ONLINE" : "OFFLINE",
             "MCP2518FD");
#else
    // ESP32-C3 (WiCAN-OBD-C3): Single-port on-chip TWAI Classic 500 kbps
    esp_err_t tw_err = setup_twai_port0(true, false);
    s_ports[0].hw_online = (tw_err == ESP_OK);
    ESP_LOGI(TAG, "%s CAN HAL ready: port0=%s (TWAI 500k)",
             RELAY_BOARD_NAME, s_ports[0].hw_online ? "ONLINE" : "OFFLINE");
#endif

    // Per §8.1: place transceivers in standby immediately until TX or plan executes
    board_can_set_standby(true);
    return ESP_OK;
}

esp_err_t relay_can_hal_configure_port(uint8_t port,
                                       uint8_t logical_bus,
                                       RelayPhyMode phy_mode,
                                       bool listen_only) {
    if (port >= RELAY_BOARD_PORTS) {
        return ESP_ERR_INVALID_ARG;
    }
    if (phy_mode == RelayPhyMode::FD_500K_2M &&
        (RELAY_BOARD_FD_MASK & static_cast<uint8_t>(1U << port)) == 0) {
        ESP_LOGW(TAG, "Port %u rejected FD_500K_2M (fd_mask=0x%X)",
                 (unsigned)port, (unsigned)RELAY_BOARD_FD_MASK);
        return ESP_ERR_NOT_SUPPORTED;
    }

    std::lock_guard<std::mutex> lock(s_can_mutex);
    PortConfigState& ps = s_ports[port];
    ps.logical_bus = logical_bus;
    ps.phy_mode = phy_mode;
    ps.listen_only = listen_only;

    esp_err_t ret = ESP_OK;
    if (port == 0 && RELAY_PORT0_IS_TWAI) {
        ret = setup_twai_port0(phy_mode != RelayPhyMode::OFF, listen_only);
        ps.hw_online = (ret == ESP_OK && phy_mode != RelayPhyMode::OFF);
    } else {
#if CONFIG_IDF_TARGET_ESP32S3
        const can_bus_t bus = (port == 0) ? CAN_BUS_0 : CAN_BUS_1;
        if (!dual_can_is_available(bus)) {
            ps.hw_online = false;
            return ESP_ERR_INVALID_STATE;
        }
        if (phy_mode == RelayPhyMode::OFF) {
            ret = dual_can_configure_bus_phy(bus, false, true);
            ps.hw_online = false;
        } else {
            const bool is_fd = (phy_mode == RelayPhyMode::FD_500K_2M);
            ret = dual_can_configure_bus_phy(bus, is_fd, listen_only);
            ps.hw_online = (ret == ESP_OK);
        }
#else
        ret = ESP_ERR_NOT_SUPPORTED;
#endif
    }

    ESP_LOGI(TAG, "BUS_CONFIG port=%u logical_bus=%u phy=%u listen_only=%u -> %s",
             (unsigned)port, (unsigned)logical_bus, (unsigned)phy_mode,
             listen_only ? 1U : 0U, esp_err_to_name(ret));
    return ret;
}

esp_err_t relay_can_hal_transmit(uint8_t port,
                                 uint8_t frame_flags,
                                 uint32_t can_id,
                                 const uint8_t* data,
                                 uint8_t len) {
    if (port >= RELAY_BOARD_PORTS || !relay_frame_flags_valid(frame_flags) || (len > 0 && !data)) {
        return ESP_ERR_INVALID_ARG;
    }
    const bool is_fd = (frame_flags & RELAY_FRAME_FLAG_FDF) != 0;
    if (is_fd) {
        if ((RELAY_BOARD_FD_MASK & static_cast<uint8_t>(1U << port)) == 0) {
            return ESP_ERR_NOT_SUPPORTED;
        }
        if (len > RELAY_FD_MAX_DLC) {
            return ESP_ERR_INVALID_ARG;
        }
    } else if (len > RELAY_CLASSIC_MAX_DLC) {
        return ESP_ERR_INVALID_ARG;
    }

    std::lock_guard<std::mutex> lock(s_can_mutex);
    PortConfigState& ps = s_ports[port];
    if (!ps.hw_online || ps.phy_mode == RelayPhyMode::OFF || ps.listen_only) {
        if (ps.tx_fail_delta < UINT16_MAX) ++ps.tx_fail_delta;
        return ESP_ERR_INVALID_STATE;
    }
    if (is_fd && ps.phy_mode != RelayPhyMode::FD_500K_2M) {
        if (ps.tx_fail_delta < UINT16_MAX) ++ps.tx_fail_delta;
        return ESP_ERR_NOT_SUPPORTED;
    }

    // Wake transceiver (STB=0 + 30 us settle) and hold active for post-TX window
    wake_transceivers_now(TX_POST_SETTLE_MS);

    esp_err_t ret = ESP_FAIL;
    if (port == 0 && RELAY_PORT0_IS_TWAI) {
        twai_message_t msg = {};
        msg.identifier = can_id;
        msg.extd = (frame_flags & RELAY_FRAME_FLAG_EXTD) ? 1 : 0;
        msg.rtr  = (frame_flags & RELAY_FRAME_FLAG_RTR) ? 1 : 0;
        msg.ss   = (frame_flags & RELAY_FRAME_FLAG_SS) ? 1 : 0;
        msg.data_length_code = len;
        if (len > 0 && data) {
            memcpy(msg.data, data, len);
        }
        ret = twai_transmit(&msg, pdMS_TO_TICKS(10));
    } else {
#if CONFIG_IDF_TARGET_ESP32S3
        const can_bus_t bus = (port == 0) ? CAN_BUS_0 : CAN_BUS_1;
        can_fd_frame_t frame = {};
        frame.identifier = can_id;
        frame.bus = static_cast<uint8_t>(bus);
        frame.len = len;
        frame.flags.extd = (frame_flags & RELAY_FRAME_FLAG_EXTD) ? 1 : 0;
        frame.flags.fdf  = (frame_flags & RELAY_FRAME_FLAG_FDF) ? 1 : 0;
        frame.flags.brs  = (frame_flags & RELAY_FRAME_FLAG_BRS) ? 1 : 0;
        frame.flags.rtr  = (frame_flags & RELAY_FRAME_FLAG_RTR) ? 1 : 0;
        frame.flags.ss   = (frame_flags & RELAY_FRAME_FLAG_SS) ? 1 : 0;
        if (len > 0 && data) {
            memcpy(frame.data, data, len);
        }
        ret = dual_can_send(bus, &frame, pdMS_TO_TICKS(10));
#else
        ret = ESP_ERR_NOT_SUPPORTED;
#endif
    }

    if (ret == ESP_OK) {
        if (ps.tx_ok_delta < UINT16_MAX) ++ps.tx_ok_delta;
        board_led_can_activity();
    } else {
        if (ps.tx_fail_delta < UINT16_MAX) ++ps.tx_fail_delta;
    }
    return ret;
}

bool relay_can_hal_receive(uint8_t port, RelayCanRxFrame* out) {
    if (port >= RELAY_BOARD_PORTS || !out) {
        return false;
    }
    std::lock_guard<std::mutex> lock(s_can_mutex);
    const PortConfigState& ps = s_ports[port];
    if (!ps.hw_online || ps.phy_mode == RelayPhyMode::OFF) {
        return false;
    }

    if (port == 0 && RELAY_PORT0_IS_TWAI) {
        if (!s_twai_installed || !s_twai_running) {
            return false;
        }
        twai_message_t msg = {};
        if (twai_receive(&msg, 0) != ESP_OK) {
            return false;
        }
        out->can_id = msg.identifier;
        out->len = (msg.data_length_code > RELAY_CLASSIC_MAX_DLC)
            ? RELAY_CLASSIC_MAX_DLC
            : msg.data_length_code;
        out->flags = 0;
        if (msg.extd) out->flags |= RELAY_FRAME_FLAG_EXTD;
        if (msg.rtr)  out->flags |= RELAY_FRAME_FLAG_RTR;
        if (out->len > 0) {
            memcpy(out->data, msg.data, out->len);
        }
        board_led_can_activity();
        return true;
    }

#if CONFIG_IDF_TARGET_ESP32S3
    const can_bus_t bus = (port == 0) ? CAN_BUS_0 : CAN_BUS_1;
    if (!dual_can_is_available(bus) || dual_can_is_sleeping(bus)) {
        return false;
    }
    can_fd_frame_t frame = {};
    if (dual_can_poll_receive(bus, &frame) != ESP_OK) {
        return false;
    }
    out->can_id = frame.identifier;
    out->len = (frame.len > RELAY_FD_MAX_DLC) ? RELAY_FD_MAX_DLC : frame.len;
    out->flags = 0;
    if (frame.flags.extd) out->flags |= RELAY_FRAME_FLAG_EXTD;
    if (frame.flags.fdf)  out->flags |= RELAY_FRAME_FLAG_FDF;
    if (frame.flags.brs)  out->flags |= RELAY_FRAME_FLAG_BRS;
    if (frame.flags.rtr)  out->flags |= RELAY_FRAME_FLAG_RTR;
    if (out->len > 0) {
        memcpy(out->data, frame.data, out->len);
    }
    board_led_can_activity();
    return true;
#else
    return false;
#endif
}

bool relay_can_hal_is_port_ready(uint8_t port) {
    if (port >= RELAY_BOARD_PORTS) return false;
    std::lock_guard<std::mutex> lock(s_can_mutex);
    return s_ports[port].hw_online &&
           s_ports[port].phy_mode != RelayPhyMode::OFF &&
           !s_ports[port].listen_only;
}

bool relay_can_hal_is_port_rx_ready(uint8_t port) {
    if (port >= RELAY_BOARD_PORTS) return false;
    std::lock_guard<std::mutex> lock(s_can_mutex);
    return s_ports[port].hw_online &&
           s_ports[port].phy_mode != RelayPhyMode::OFF;
}

bool relay_can_hal_is_port_fd_enabled(uint8_t port) {
    if (port >= RELAY_BOARD_PORTS) return false;
    if ((RELAY_BOARD_FD_MASK & static_cast<uint8_t>(1U << port)) == 0) return false;
    std::lock_guard<std::mutex> lock(s_can_mutex);
    return s_ports[port].hw_online &&
           s_ports[port].phy_mode == RelayPhyMode::FD_500K_2M &&
           !s_ports[port].listen_only;
}

bool relay_can_hal_is_port_bus_off(uint8_t port) {
    if (port >= RELAY_BOARD_PORTS) return true;
    std::lock_guard<std::mutex> lock(s_can_mutex);
    if (port == 0 && RELAY_PORT0_IS_TWAI) {
        if (!s_twai_installed) return false;
        twai_status_info_t st = {};
        if (twai_get_status_info(&st) == ESP_OK) {
            return st.state == TWAI_STATE_BUS_OFF;
        }
        return false;
    }
#if CONFIG_IDF_TARGET_ESP32S3
    const can_bus_t bus = (port == 0) ? CAN_BUS_0 : CAN_BUS_1;
    mcp2518fd_status_snapshot_t snap = {};
    if (dual_can_get_status_snapshot(bus, &snap) == ESP_OK) {
        return snap.bus_off;
    }
#endif
    return false;
}

void relay_can_hal_set_plan_active(bool active) {
    s_plan_active.store(active, std::memory_order_release);
    if (active) {
        std::lock_guard<std::mutex> lock(s_can_mutex);
        wake_transceivers_now(TX_POST_SETTLE_MS);
    } else {
        // Keep transceiver active briefly so the final plan frame finishes transmitting cleanly
        const uint32_t until = now_ms() + TX_POST_SETTLE_MS;
        s_transceiver_hold_until_ms.store(until ? until : 1U, std::memory_order_release);
    }
}

void relay_can_hal_set_rx_active(bool active) {
    s_rx_active.store(active, std::memory_order_release);
    if (active && !s_standby_hint.load(std::memory_order_acquire)) {
        std::lock_guard<std::mutex> lock(s_can_mutex);
        wake_transceivers_now(TX_POST_SETTLE_MS);
    }
}

void relay_can_hal_hold_active(uint32_t hold_ms) {
    std::lock_guard<std::mutex> lock(s_can_mutex);
    wake_transceivers_now(hold_ms);
}

void relay_can_hal_set_standby_hint(bool standby) {
    s_standby_hint.store(standby, std::memory_order_release);
}

void relay_can_hal_tick(void) {
    std::lock_guard<std::mutex> lock(s_can_mutex);

    // 1. Auto-recover TWAI if bus-off occurred
    if (RELAY_PORT0_IS_TWAI && s_twai_installed) {
        twai_status_info_t st = {};
        if (twai_get_status_info(&st) == ESP_OK) {
            if (st.state == TWAI_STATE_BUS_OFF) {
                ESP_LOGW(TAG, "TWAI port 0 BUS_OFF detected; initiating recovery");
                twai_initiate_recovery();
            } else if (st.state == TWAI_STATE_STOPPED && s_ports[0].phy_mode != RelayPhyMode::OFF) {
                if (twai_start() == ESP_OK) {
                    s_twai_running = true;
                }
            }
        }
    }

    // 2. Keep transceivers awake while an RX filter is active and car is not in standby;
    //    otherwise drive transceivers to Standby whenever idle (synchronized under s_can_mutex
    //    so relay_can_hal_transmit() on esp_timer can never be raced into STB=1 mid-TX).
    const bool rx_awake = s_rx_active.load(std::memory_order_acquire) &&
                          !s_standby_hint.load(std::memory_order_acquire);
    if (rx_awake) {
#if CONFIG_IDF_TARGET_ESP32S3
        dual_can_wake_from_sleep();
#endif
        board_can_set_standby(false);
    } else if (!s_plan_active.load(std::memory_order_acquire)) {
        const uint32_t hold_until = s_transceiver_hold_until_ms.load(std::memory_order_acquire);
        const uint32_t ts = now_ms();
        if (hold_until == 0 || static_cast<int32_t>(ts - hold_until) >= 0) {
            enter_transceivers_standby_locked(ts);
        }
    }
}

void relay_can_hal_prepare_deep_sleep(void) {
    std::lock_guard<std::mutex> lock(s_can_mutex);
#if CONFIG_IDF_TARGET_ESP32S3
    dual_can_prepare_sleep();
#endif
    if (CAN_STB_PIN >= 0) {
        gpio_set_level(CAN_STB_PIN, 1);
    }
#if defined(CAN1_STB_PIN)
    if (CAN1_STB_PIN >= 0) {
        gpio_set_level(CAN1_STB_PIN, 1);
    }
#endif
}

bool relay_can_hal_sample_status(RelayPortStatusSample out_ports[RELAY_MAX_PORTS],
                                 uint8_t* out_port_count,
                                 bool clear_deltas) {
    if (out_port_count) *out_port_count = RELAY_BOARD_PORTS;
    bool state_changed = false;

    std::lock_guard<std::mutex> lock(s_can_mutex);
    const bool in_standby = board_can_is_standby();

    for (uint8_t i = 0; i < RELAY_BOARD_PORTS && i < RELAY_MAX_PORTS; ++i) {
        PortConfigState& ps = s_ports[i];
        RelayPortStatusSample sample = {};
        sample.tx_ok_delta = ps.tx_ok_delta;
        sample.tx_fail_delta = ps.tx_fail_delta;
        if (clear_deltas) {
            ps.tx_ok_delta = 0;
            ps.tx_fail_delta = 0;
        }

        if (!ps.hw_online || ps.phy_mode == RelayPhyMode::OFF) {
            sample.state = RelayPortState::OFF;
        } else if (i == 0 && RELAY_PORT0_IS_TWAI) {
            twai_status_info_t st = {};
            if (s_twai_installed && twai_get_status_info(&st) == ESP_OK) {
                sample.tec = static_cast<uint8_t>(st.tx_error_counter > 255 ? 255 : st.tx_error_counter);
                sample.rec = static_cast<uint8_t>(st.rx_error_counter > 255 ? 255 : st.rx_error_counter);
                if (st.state == TWAI_STATE_BUS_OFF) {
                    sample.state = RelayPortState::BUS_OFF;
                } else if (sample.tec >= 128 || sample.rec >= 128) {
                    sample.state = RelayPortState::ERROR_PASSIVE;
                } else if (in_standby) {
                    sample.state = RelayPortState::STANDBY;
                } else {
                    sample.state = RelayPortState::RUNNING;
                }
            } else {
                sample.state = RelayPortState::OFF;
            }
        } else {
#if CONFIG_IDF_TARGET_ESP32S3
            const can_bus_t bus = (i == 0) ? CAN_BUS_0 : CAN_BUS_1;
            if (dual_can_is_sleeping(bus)) {
                sample.state = RelayPortState::STANDBY;
            } else {
                mcp2518fd_status_snapshot_t snap = {};
                if (dual_can_get_status_snapshot(bus, &snap) == ESP_OK && snap.initialized) {
                    sample.tec = snap.tec;
                    sample.rec = snap.rec;
                    if (snap.bus_off) {
                        sample.state = RelayPortState::BUS_OFF;
                    } else if (snap.error_passive) {
                        sample.state = RelayPortState::ERROR_PASSIVE;
                    } else if (in_standby) {
                        sample.state = RelayPortState::STANDBY;
                    } else {
                        sample.state = RelayPortState::RUNNING;
                    }
                } else {
                    sample.state = RelayPortState::OFF;
                }
            }
#else
            sample.state = RelayPortState::OFF;
#endif
        }

        if (sample.state != ps.last_reported_state) {
            ps.last_reported_state = sample.state;
            state_changed = true;
        }
        out_ports[i] = sample;
    }
    return state_changed;
}
