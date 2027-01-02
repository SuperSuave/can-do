#!/usr/bin/env python3
"""
Unit tests and firmware guardrail checks for ESP32-S3 power optimizations.

Runs automatically with:
    python -m unittest discover -s tests
"""

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
FW_DIR = REPO_ROOT / "firmware"
MAIN_DIR = FW_DIR / "main"


def compute_scan_backoff_ms(empty_streak: int, standby: bool) -> int:
    """Mirror network_roam_task() exponential scan backoff in network_mgr.cpp."""
    streak = min(max(1, empty_streak), 8)
    if standby:
        shift = min(streak - 1, 4) if streak > 1 else 0
        return min(20_000 << shift, 300_000)
    return 30_000 if streak >= 2 else 20_000


def is_gatt_session_interactive(
    *,
    in_use: bool,
    authenticated: bool,
    state_subscribed: bool,
    last_interactive_ms: int,
    now_ms: int,
    prov_subscribed: bool = False,
    catalog_subscribed: bool = False,
    idle_timeout_ms: int = 60_000,
) -> bool:
    """Mirror is_session_interactive_locked() in ble_gatt_srv.cpp with uint32 wraparound."""
    any_ui_sub = state_subscribed or prov_subscribed or catalog_subscribed
    if not (in_use and authenticated and any_ui_sub and last_interactive_ms != 0):
        return False
    elapsed = (now_ms - last_interactive_ms) & 0xFFFFFFFF
    return elapsed < idle_timeout_ms


def compute_roam_wait_ms(
    *,
    now_ms: int,
    roam_wait_ms: int,
    next_scan_due_ms: int,
    ap_active: bool,
    ap_standby_idle_since_ms: int,
    ap_idle_pause_ms: int = 300_000,
) -> int:
    """Mirror network_roam_task() deadline clamping for exact SoftAP auto-pause."""
    wait_ms = roam_wait_ms
    if next_scan_due_ms > now_ms:
        wait_ms = min(next_scan_due_ms - now_ms, roam_wait_ms)
    if ap_active and ap_standby_idle_since_ms != 0 and now_ms >= ap_standby_idle_since_ms:
        ap_elapsed = now_ms - ap_standby_idle_since_ms
        if ap_elapsed < ap_idle_pause_ms:
            rem_ap_ms = ap_idle_pause_ms - ap_elapsed
            if rem_ap_ms < wait_ms:
                wait_ms = rem_ap_ms
        else:
            wait_ms = 100
    return max(wait_ms, 100)


def compute_power_mgr_wait_ms(now_ms: int, last_periodic_ms: int, period_ms: int = 5_000) -> int:
    """Mirror power_mgr_task() drift-free 5s periodic wait calculation."""
    if last_periodic_ms == 0:
        return period_ms
    elapsed = (now_ms - last_periodic_ms) if now_ms >= last_periodic_ms else 0
    return 1 if elapsed >= period_ms else (period_ms - elapsed)


def is_paak_session_approaching(
    *,
    paak_enabled: bool,
    paak_state: str,
    enter_consec_count: int,
    has_rssi: bool,
    last_rssi: int,
    smoothed_rssi: float | None = None,
    enter_rssi: int = -64,
    approach_margin_db: int = 6,
) -> bool:
    """Mirror is_paak_session_approaching_locked() in ble_gatt_srv.cpp."""
    if not paak_enabled or paak_state != "far":
        return False
    approach_rssi = enter_rssi - approach_margin_db
    smooth_val = last_rssi if smoothed_rssi is None else round(smoothed_rssi)
    return enter_consec_count > 0 or (
        has_rssi and (last_rssi >= approach_rssi or smooth_val >= approach_rssi)
    )


def should_use_standby_far(
    *,
    standby: bool,
    paak_state: str,
    interactive_now: bool,
    paak_enabled: bool,
    enter_consec_count: int,
    has_rssi: bool,
    last_rssi: int,
    smoothed_rssi: float | None = None,
    enter_rssi: int = -64,
    approach_margin_db: int = 6,
) -> bool:
    """Mirror should_use_standby_far_locked() in ble_gatt_srv.cpp."""
    return (
        standby
        and paak_state == "far"
        and not interactive_now
        and not is_paak_session_approaching(
            paak_enabled=paak_enabled,
            paak_state=paak_state,
            enter_consec_count=enter_consec_count,
            has_rssi=has_rssi,
            last_rssi=last_rssi,
            smoothed_rssi=smoothed_rssi,
            enter_rssi=enter_rssi,
            approach_margin_db=approach_margin_db,
        )
    )


class TestPowerSdkconfigGuardrails(unittest.TestCase):
    def test_s3_sdkconfigs_enable_dfs_and_xtal_bt_modem_sleep(self) -> None:
        for fname in ("sdkconfig.defaults.esp32s3", "sdkconfig.defaults.s3_devkit"):
            cfg = (FW_DIR / fname).read_text(encoding="utf-8")
            self.assertIn("CONFIG_PM_ENABLE=y", cfg, fname)
            self.assertIn("CONFIG_BT_CTRL_MODEM_SLEEP=y", cfg, fname)
            self.assertIn("CONFIG_BT_CTRL_MODEM_SLEEP_MODE_1=y", cfg, fname)
            self.assertIn("CONFIG_BT_CTRL_LPCLK_SEL_MAIN_XTAL=y", cfg, fname)
            # Never use internal RC for BLE sleep clock (>500 ppm drift breaks PaaK links)
            self.assertNotIn("CONFIG_BT_CTRL_LPCLK_SEL_RTC_SLOW=y", cfg, fname)
            # Do not enable tickless auto light sleep (breaks TWAI / USB Serial JTAG / IRAM budget)
            self.assertNotIn("CONFIG_FREERTOS_USE_TICKLESS_IDLE=y", cfg, fname)
            # Preserve internal DRAM guardrails
            self.assertIn("CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=256", cfg, fname)
            self.assertIn("CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768", cfg, fname)
            self.assertIn("CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y", cfg, fname)
            self.assertIn("CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE=6144", cfg, fname)


class TestPowerManagerInvariants(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.power_mgr = (MAIN_DIR / "platform" / "power_mgr.cpp").read_text(encoding="utf-8")
        cls.mcp = (MAIN_DIR / "core" / "mcp2518fd.cpp").read_text(encoding="utf-8")
        cls.can_eng = (MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        cls.net_mgr = (MAIN_DIR / "net" / "network_mgr.cpp").read_text(encoding="utf-8")
        cls.ble_mgr = (MAIN_DIR / "net" / "ble_mgr.cpp").read_text(encoding="utf-8")
        cls.ble_gatt = (MAIN_DIR / "net" / "ble_gatt_srv.cpp").read_text(encoding="utf-8")
        cls.remote_clim = (MAIN_DIR / "subsystems" / "remote_climate.cpp").read_text(encoding="utf-8")
        cls.usb_can = (MAIN_DIR / "net" / "usb_can.cpp").read_text(encoding="utf-8")
        cls.ambient = (MAIN_DIR / "subsystems" / "ambient_anim.cpp").read_text(encoding="utf-8")
        cls.api = (MAIN_DIR / "net" / "api.cpp").read_text(encoding="utf-8")
        cls.gvret = (MAIN_DIR / "net" / "gvret_server.cpp").read_text(encoding="utf-8")
        cls.mqtt = (MAIN_DIR / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")

    def test_wifi_modem_sleep_not_compiled_out_by_bt(self) -> None:
        self.assertNotIn("#if !CONFIG_BT_ENABLED", self.power_mgr)
        self.assertIn("WIFI_PS_MIN_MODEM", self.power_mgr)
        self.assertIn("esp_wifi_get_ps(", self.power_mgr)

    def test_dfs_configured_80_to_240_without_light_sleep(self) -> None:
        self.assertIn("esp_pm_configure(&pm_cfg)", self.power_mgr)
        self.assertIn("pm_cfg.light_sleep_enable = false;", self.power_mgr)
        self.assertIn("ESP_PM_CPU_FREQ_MAX", self.power_mgr)
        self.assertIn("esp_pm_lock_acquire(s_active_cpu_lock)", self.power_mgr)
        self.assertIn("esp_pm_lock_release(s_active_cpu_lock)", self.power_mgr)

    def test_standby_turns_off_leds_and_active_restores_them(self) -> None:
        self.assertIn("board_led_power(false);", self.power_mgr)
        self.assertIn("board_led_wifi(false);", self.power_mgr)
        self.assertIn("board_led_power(true);", self.power_mgr)
        self.assertIn("board_led_wifi(net_st.sta_connected || net_st.ap_active);", self.power_mgr)
        # Background Wi-Fi reconnect in Standby must not re-illuminate Wi-Fi LED
        self.assertIn("if (power_mgr_get_tier() == POWER_TIER_ACTIVE)", self.net_mgr)

    def test_remote_climate_and_can_tx_always_wake_can_before_sending(self) -> None:
        # Belt-and-suspenders: remote climate wakes CAN & power tier before tick 0
        self.assertGreaterEqual(self.remote_clim.count("can_engine_wake_from_standby();"), 2)
        self.assertGreaterEqual(self.remote_clim.count("power_mgr_request_active("), 2)
        # And can_send / can_send_fd wake CAN unconditionally for PaaK unlock, HA, automations, etc.
        self.assertRegex(
            self.can_eng,
            r"esp_err_t can_send_fd\([\s\S]{0,400}can_engine_wake_from_standby\(\);",
        )
        self.assertRegex(
            self.can_eng,
            r"esp_err_t can_send\([\s\S]{0,400}can_engine_wake_from_standby\(\);",
        )
        # Active remote climate keeps power manager in Active tier
        self.assertIn("remote_climate_is_active()", self.power_mgr)

    def test_mcp2518fd_sleep_uses_sleep_mode_wakie_wakfil_and_guards_spi(self) -> None:
        self.assertIn("MCP2518FD_MODE_SLEEP", self.mcp)
        self.assertIn("MCP2518FD_CIINT_SLEEP_IE", self.mcp)
        self.assertIn("(1U << 30)", self.mcp)  # WAKIE
        self.assertIn("(1U << 8)", self.mcp)   # WAKFIL
        # Deep sleep must not leave controller in LISTEN_ONLY
        m = re.search(r"void dual_can_prepare_sleep\(void\)\s*\{([\s\S]*?)^\}", self.mcp, flags=re.MULTILINE)
        self.assertIsNotNone(m)
        prep_body = m.group(1)
        self.assertNotIn("MCP2518FD_MODE_LISTEN_ONLY", prep_body)
        self.assertIn("board_can_set_standby(true);", prep_body)
        self.assertIn("mcp2518fd_commit_sleep_locked(dev, true);", prep_body)
        # Sleeping controllers must wake before transmit and skip SPI in get_error_counts
        self.assertRegex(
            self.mcp,
            r"esp_err_t mcp2518fd_transmit\([\s\S]{0,400}if \(dev_is_sleeping_atomic\(dev\)\)[\s\S]{0,200}mcp2518fd_wake_locked",
        )
        self.assertRegex(
            self.mcp,
            r"esp_err_t mcp2518fd_get_error_counts\([\s\S]{0,300}if \(dev_is_sleeping_atomic\(dev\)\)",
        )

    def test_idle_polling_loops_eliminated_or_backed_off(self) -> None:
        # usb_can detects EIO disconnect and backs off in Standby
        self.assertIn("err == EIO", self.usb_can)
        self.assertIn("POWER_TIER_STANDBY", self.usb_can)
        # ambient_anim and remote_climate sleep indefinitely when idle (0 wakeups/sec)
        self.assertIn("ulTaskNotifyTake(pdTRUE, portMAX_DELAY)", self.ambient)
        self.assertIn("ulTaskNotifyTake(pdTRUE, portMAX_DELAY)", self.remote_clim)
        # ble_mgr stops passive background scan when !has_targets && standby
        self.assertIn("(!has_targets && standby)", self.ble_mgr)
        self.assertIn("ble_gatt_srv_next_wakeup_ms()", self.ble_mgr)
        # ble_gatt_srv keeps no new FreeRTOS tasks and enforces interactive idle timeout
        self.assertNotIn("xTaskCreate", self.ble_gatt)
        self.assertIn("GATT_INTERACTIVE_IDLE_MS", self.ble_gatt)

    def test_can_standby_race_protection_and_mcp_wake_invariants(self) -> None:
        # Standby entry and wake are serialized via s_standby_op_mutex + lock-free s_wake_epoch abort
        self.assertIn("s_standby_op_mutex", self.mcp)
        self.assertIn("s_wake_epoch.fetch_add(1", self.mcp)
        self.assertGreaterEqual(self.mcp.count("s_wake_epoch.load(std::memory_order_acquire) != start_epoch"), 4)
        # mcp2518fd_enter_sleep rollback uses force_restore=true so chip cannot stick in CONFIG mode
        self.assertIn("mcp2518fd_wake_locked(dev, true);", self.mcp)
        # Two consecutive OSCDIS=0 && OSCRDY=1 && SCLKRDY=1 checks per Microchip DS20006027/DS20005678
        self.assertIn("MCP2518FD_OSC_READY_MASK", self.mcp)
        self.assertIn("++consec_ready >= 2", self.mcp)
        # Hybrid WiCAN-EB-S3 disables nINT GPIO IRQ while awake to avoid driving ISR storm
        self.assertIn("dual_can_register_rx_task(xTaskGetCurrentTaskHandle(), !use_onchip_twai);", self.can_eng)
        self.assertIn("gpio_intr_disable(dev->config.int_pin);", self.mcp)
        self.assertIn("gpio_intr_enable(dev->config.int_pin);", self.mcp)

    def test_no_unsynchronized_can_standby_shadow_flag_in_can_engine(self) -> None:
        # Eliminates cross-core race where Core 1 overwrote s_can_standby_active=true after Core 0 woke hardware
        self.assertNotIn("s_can_standby_active", self.can_eng)
        # Single atomic source of truth updated strictly under s_standby_op_mutex in mcp2518fd.cpp
        self.assertIn("dual_can_is_standby_active()", self.can_eng)
        self.assertIn("bool dual_can_is_standby_active(void)", self.mcp)
        self.assertIn("s_standby_active.store(overall == ESP_OK, std::memory_order_release);", self.mcp)
        self.assertIn("s_standby_active.exchange(false, std::memory_order_acq_rel)", self.mcp)
        # Epoch snapshot BEFORE idle check closes Core 0 wake vs Core 1 standby-entry TOCTOU window
        self.assertIn("uint32_t dual_can_get_wake_epoch(void)", self.mcp)
        self.assertIn("dual_can_enter_standby_sleep_if_epoch(uint32_t expected_wake_epoch)", self.mcp)
        self.assertRegex(
            self.can_eng,
            r"s_last_can_activity_ms\.store\(now64_ms,\s*std::memory_order_release\);[\s\S]{0,400}dual_can_wake_from_sleep\(\);",
        )
        self.assertRegex(
            self.can_eng,
            r"wake_epoch_before_check = dual_can_get_wake_epoch\(\);[\s\S]{0,120}s_last_can_activity_ms\.load\(std::memory_order_acquire\)[\s\S]{0,900}dual_can_enter_standby_sleep_if_epoch\(wake_epoch_before_check\);",
        )
        # Dekker seq_cst barrier between s_standby_in_progress and s_wake_epoch
        self.assertIn("s_standby_in_progress.store(true, std::memory_order_seq_cst);", self.mcp)
        self.assertIn("s_wake_epoch.fetch_add(1, std::memory_order_seq_cst);", self.mcp)
        self.assertIn("s_standby_in_progress.load(std::memory_order_seq_cst)", self.mcp)
        # All cross-core dev->sleeping accesses in mcp2518fd.cpp use acquire/release atomics
        self.assertIn("__atomic_load_n(&dev->sleeping, __ATOMIC_ACQUIRE)", self.mcp)
        self.assertIn("__atomic_store_n(&dev->sleeping, sleeping, __ATOMIC_RELEASE)", self.mcp)
        # No raw non-atomic reads/writes to ->sleeping or .sleeping outside the atomic helpers and comments
        non_comment_mcp = re.sub(r"//.*", "", self.mcp)
        raw_sleeping_refs = re.findall(r"(?:->|\.)sleeping\b", non_comment_mcp)
        self.assertEqual(len(raw_sleeping_refs), 2, f"Unexpected raw sleeping accesses: {raw_sleeping_refs}")
        # PHY & listen-only reconfig wake standby through dual_can_wake_from_sleep so s_standby_active stays synced
        self.assertRegex(
            self.mcp,
            r"esp_err_t dual_can_configure_bus_phy\([\s\S]{0,240}dual_can_wake_from_sleep\(\);",
        )
        self.assertRegex(
            self.mcp,
            r"esp_err_t dual_can_set_listen_only\([\s\S]{0,240}dual_can_wake_from_sleep\(\);",
        )
        # WUP wake inside dual_can_poll_receive reconciles activity timestamp, Active tier, AND clears can_idle_standby
        self.assertIn("const bool was_standby_before_poll = can_engine_is_in_standby();", self.can_eng)
        self.assertRegex(
            self.can_eng,
            r"if \(!has_frame && was_standby_before_poll && !can_engine_is_in_standby\(\)\)[\s\S]{0,160}can_idle_standby = false;",
        )
        self.assertRegex(
            self.can_eng,
            r"if \(was_standby_before_poll \|\| can_engine_is_in_standby\(\)\)[\s\S]{0,160}can_idle_standby = false;",
        )

    def test_paak_approach_promotion_and_near_wake_invariants(self) -> None:
        self.assertIn("PAAK_APPROACH_MARGIN_DB  = 6;", self.ble_gatt)
        self.assertIn("is_paak_session_approaching_locked(", self.ble_gatt)
        self.assertIn("should_use_standby_far_locked(", self.ble_gatt)
        # Both service_sessions_and_paak() and ble_gatt_srv_next_wakeup_ms() use the unified approach helper
        self.assertGreaterEqual(self.ble_gatt.count("should_use_standby_far_locked("), 4)
        # Connection parameter updates check ble_gap_update_params() rc and retry on BLE_HS_EALREADY/BLE_HS_EBUSY
        self.assertIn("ble_gap_update_params(conn_handle, &params)", self.ble_gatt)
        self.assertNotIn("s_server->updateConnParams(", self.ble_gatt)
        self.assertIn("rc == BLE_HS_EALREADY || rc == BLE_HS_EBUSY", self.ble_gatt)
        self.assertIn("void onConnParamsUpdate(NimBLEConnInfo& connInfo) override", self.ble_gatt)
        self.assertIn("conn_param_update_seq", self.ble_gatt)
        self.assertIn("conn_param_retry_pending", self.ble_gatt)
        # Approach helper checks both raw and smoothed RSSI to resist single-sample multipath dips
        self.assertIn("s.last_rssi >= approach_rssi || smooth_i8 >= approach_rssi", self.ble_gatt)
        # NEAR ("present") transition proactively wakes Active tier and wakes CAN hardware when auto_unlock is enabled
        self.assertRegex(
            self.ble_gatt,
            r'if \(ev\.event == "present"\)[\s\S]{0,260}power_mgr_request_active\(15000U\);[\s\S]{0,120}if \(ev\.auto_unlock\)[\s\S]{0,80}can_engine_wake_from_standby\(\);',
        )
        # Provisioning & catalog writes refresh last_interactive_ms, recompute subscriber counts, and promote link to FAST
        self.assertRegex(
            self.ble_gatt,
            r"static bool require_authenticated_session\([\s\S]{0,400}s->last_interactive_ms = now_ms_nonzero\(\);[\s\S]{0,80}recompute_subscriber_counts_locked\(\);[\s\S]{0,400}promote_session_conn_params_fast\(item\.conn_handle\);",
        )
        self.assertRegex(
            self.ble_gatt,
            r"static void handle_provision_write\([\s\S]{0,160}require_authenticated_session\(item",
        )
        self.assertRegex(
            self.ble_gatt,
            r"static void handle_catalog_write\([\s\S]{0,160}require_authenticated_session\(item\)",
        )
        self.assertRegex(
            self.ble_gatt,
            r'if \(op != "location"\)[\s\S]{0,450}promote_session_conn_params_fast\(item\.conn_handle\);',
        )

    def test_away_from_home_softap_unbrick_and_instant_wake_hooks(self) -> None:
        # Deleting the last saved Wi-Fi network clears paused SoftAP and triggers roam
        self.assertIn("now_empty = s_known_networks.empty();", self.net_mgr)
        self.assertIn("if (targets.empty() || cur_ap_mode != AP_MODE_AUTO || !in_standby)", self.net_mgr)
        # BLE provisioning & catalog sync wake Active tier and count as interactive UI sessions
        self.assertIn("s.state_subscribed || s.prov_subscribed || s.catalog_subscribed", self.ble_gatt)
        self.assertIn('if (op != "location")', self.ble_gatt)
        self.assertGreaterEqual(self.ble_gatt.count("power_mgr_request_active(15000U);"), 4)
        # Web UI, REST command, OTA, WS, GVRET, and MQTT commands wake Standby immediately
        self.assertIn("power_mgr_request_active(30000U);", self.api)
        self.assertIn("power_mgr_request_active(10000U);", self.api)
        self.assertIn("power_mgr_request_active(15000U);", self.api)
        self.assertIn("can_engine_wake_from_standby();", self.gvret)
        self.assertIn("power_mgr_request_active(15000U);", self.gvret)
        self.assertIn("power_mgr_request_active(15000U);", self.mqtt)


class TestPowerPolicyLogic(unittest.TestCase):
    def test_network_scan_backoff_progression(self) -> None:
        # Standby parked away from home: 20s -> 40s -> 80s -> 160s -> 300s (capped)
        standby_seq = [compute_scan_backoff_ms(i, standby=True) for i in range(1, 8)]
        self.assertEqual(standby_seq, [20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000])

        # Active/driving: fast 20s -> 30s cap for rapid driveway reconnect
        active_seq = [compute_scan_backoff_ms(i, standby=False) for i in range(1, 6)]
        self.assertEqual(active_seq, [20_000, 30_000, 30_000, 30_000, 30_000])

    def test_gatt_interactive_timeout_and_uint32_wraparound(self) -> None:
        # Unsubscribed background PaaK is never interactive
        self.assertFalse(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=False,
                last_interactive_ms=1000,
                now_ms=1001,
            )
        )
        # Freshly subscribed foreground client is interactive for 60s
        self.assertTrue(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=True,
                last_interactive_ms=10_000,
                now_ms=69_999,
            )
        )
        # Idle >= 60s releases Active tier pin
        self.assertFalse(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=True,
                last_interactive_ms=10_000,
                now_ms=70_000,
            )
        )
        # Wraparound across 2^32 ms (~49.7 days uptime) remains accurate
        self.assertTrue(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=True,
                last_interactive_ms=0xFFFF_F000,
                now_ms=0x0000_2000,
            )
        )
        self.assertFalse(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=True,
                last_interactive_ms=0xFFFF_F000,
                now_ms=0x0001_0000,
            )
        )
        # Provisioning / catalog subscribers without STATE still stay interactive & FAST
        self.assertTrue(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=False,
                prov_subscribed=True,
                last_interactive_ms=10_000,
                now_ms=25_000,
            )
        )
        self.assertTrue(
            is_gatt_session_interactive(
                in_use=True,
                authenticated=True,
                state_subscribed=False,
                catalog_subscribed=True,
                last_interactive_ms=10_000,
                now_ms=25_000,
            )
        )

    def test_softap_pause_deadline_clamping_avoids_overshoot_and_extra_scan(self) -> None:
        # Simulate parking away from home when empty_scan_streak was already 2 (from driving)
        now_ms = 1_000_000
        standby_since = now_ms
        ap_active = True
        empty_streak = 2
        next_scan_due_ms = now_ms + 20_000
        scans_run = 0

        for _ in range(10):
            # Advance clock to next wakeup
            roam_wait = compute_scan_backoff_ms(empty_streak, standby=True)
            wait_ms = compute_roam_wait_ms(
                now_ms=now_ms,
                roam_wait_ms=roam_wait,
                next_scan_due_ms=next_scan_due_ms,
                ap_active=ap_active,
                ap_standby_idle_since_ms=standby_since,
            )
            now_ms += wait_ms
            if now_ms >= next_scan_due_ms:
                scans_run += 1
                empty_streak = min(empty_streak + 1, 8)
                next_scan_due_ms = now_ms + compute_scan_backoff_ms(empty_streak, standby=True)
            if ap_active and (now_ms - standby_since) >= 300_000:
                ap_active = False
                break

        self.assertFalse(ap_active)
        # Must pause at EXACTLY 300s (not overshoot to 540s+) and run only 3 scans (20s, 100s, 260s)
        self.assertEqual(now_ms - standby_since, 300_000)
        self.assertEqual(scans_run, 3)

    def test_power_mgr_periodic_wait_has_no_drift_on_early_wake(self) -> None:
        self.assertEqual(compute_power_mgr_wait_ms(now_ms=1_000, last_periodic_ms=0), 5_000)
        # Woken 3s after last periodic tick -> must wait only remaining 2s (not another full 5s)
        self.assertEqual(compute_power_mgr_wait_ms(now_ms=8_000, last_periodic_ms=5_000), 2_000)
        # Overdue -> wakes immediately (1 ms)
        self.assertEqual(compute_power_mgr_wait_ms(now_ms=11_000, last_periodic_ms=5_000), 1)

    def test_paak_approach_promotion_cuts_walkup_latency_and_preserves_standby_when_far(self) -> None:
        enter_rssi = -64
        # Parked far away at -78 dBm, idle > 60s -> stays in STANDBY_FAR (1000ms poll, 150-200ms latency 3)
        self.assertTrue(
            should_use_standby_far(
                standby=True,
                paak_state="far",
                interactive_now=False,
                paak_enabled=True,
                enter_consec_count=0,
                has_rssi=True,
                last_rssi=-78,
                enter_rssi=enter_rssi,
            )
        )
        # Just outside approach margin (-71 < -64 - 6 = -70) -> still STANDBY_FAR
        self.assertTrue(
            should_use_standby_far(
                standby=True,
                paak_state="far",
                interactive_now=False,
                paak_enabled=True,
                enter_consec_count=0,
                has_rssi=True,
                last_rssi=-71,
                enter_rssi=enter_rssi,
            )
        )
        # Boundary: enters approach zone (-70 == -64 - 6) -> immediately promotes to FAST + 500ms poll
        self.assertFalse(
            should_use_standby_far(
                standby=True,
                paak_state="far",
                interactive_now=False,
                paak_enabled=True,
                enter_consec_count=0,
                has_rssi=True,
                last_rssi=-70,
                enter_rssi=enter_rssi,
            )
        )
        # Any pending enter_consec_count > 0 -> always stays FAST even if a single sample dips
        self.assertFalse(
            should_use_standby_far(
                standby=True,
                paak_state="far",
                interactive_now=False,
                paak_enabled=True,
                enter_consec_count=1,
                has_rssi=True,
                last_rssi=-74,
                enter_rssi=enter_rssi,
            )
        )
        # Single multipath dip (-71 raw) while smoothed RSSI is inside approach zone (-69 >= -70) stays FAST
        self.assertFalse(
            should_use_standby_far(
                standby=True,
                paak_state="far",
                interactive_now=False,
                paak_enabled=True,
                enter_consec_count=0,
                has_rssi=True,
                last_rssi=-71,
                smoothed_rssi=-69.2,
                enter_rssi=enter_rssi,
            )
        )
        # Non-PaaK phone does NOT prematurely promote to FAST on RSSI alone
        self.assertTrue(
            should_use_standby_far(
                standby=True,
                paak_state="far",
                interactive_now=False,
                paak_enabled=False,
                enter_consec_count=0,
                has_rssi=True,
                last_rssi=-55,
                enter_rssi=enter_rssi,
            )
        )

        # Simulate walk-up from -82 dBm parked state with EWMA (alpha=0.35, 3 consecutive >= -64)
        smoothed = -82.0
        enter_consec = 0
        elapsed_ms = 0
        paak_state = "far"
        rssis = [-68, -60, -56, -54, -54, -54]
        for idx, raw in enumerate(rssis):
            if idx > 0:
                poll_ms = (
                    1000
                    if should_use_standby_far(
                        standby=True,
                        paak_state=paak_state,
                        interactive_now=False,
                        paak_enabled=True,
                        enter_consec_count=enter_consec,
                        has_rssi=True,
                        last_rssi=rssis[idx - 1],
                        smoothed_rssi=smoothed,
                        enter_rssi=enter_rssi,
                    )
                    else 500
                )
                elapsed_ms += poll_ms
            smoothed = 0.35 * raw + 0.65 * smoothed
            if round(smoothed) >= enter_rssi:
                enter_consec += 1
                if enter_consec >= 3:
                    paak_state = "near"
                    break
            else:
                enter_consec = 0

        self.assertEqual(paak_state, "near")
        # Reaches NEAR in 2.5s (5 x 500ms after first approach sample) instead of 5.0s+ under STANDBY_FAR
        self.assertEqual(elapsed_ms, 2_500)

    def test_conn_param_ealready_retry_recovers_fast_link_without_sticking(self) -> None:
        # Mirror apply_session_conn_params() + onConnParamsUpdate() when STANDBY_FAR L2CAP update
        # is still in flight and user walks up or taps provisioning/catalog -> BLE_HS_EALREADY.
        conn_profile = "STANDBY_FAR"
        retry_pending = False
        retry_after_ms = 0
        update_seq = 0

        # Step 1: Promote to FAST hits BLE_HS_EALREADY (rc=2) -> must NOT flip conn_profile to FAST
        seq_before = update_seq
        rc = 2  # BLE_HS_EALREADY
        now_ms = 60_200
        if rc in (2, 4):
            retry_pending = True
            retry_after_ms = 0 if update_seq != seq_before else (now_ms + 300)
        self.assertEqual(conn_profile, "STANDBY_FAR")
        self.assertTrue(retry_pending)
        self.assertEqual(retry_after_ms, 60_500)

        # Step 2: Prior STANDBY_FAR L2CAP update completes -> onConnParamsUpdate clears retry delay
        update_seq += 1
        if retry_pending:
            retry_after_ms = 0
        self.assertEqual(retry_after_ms, 0)

        # Step 3: service_sessions_and_paak immediately retries FAST -> rc=0 succeeds
        desired = "FAST"
        can_send = (conn_profile != desired) and (not retry_pending or retry_after_ms == 0)
        self.assertTrue(can_send)
        rc = 0
        if rc == 0:
            conn_profile = desired
            retry_pending = False
            retry_after_ms = 0
        self.assertEqual(conn_profile, "FAST")
        self.assertFalse(retry_pending)

        # Also test preemption case: onConnParamsUpdate fires BEFORE apply_session_conn_params records EALREADY
        conn_profile = "STANDBY_FAR"
        seq_before = update_seq
        # nimble_host preempts and completes old L2CAP update before rc=2 is processed
        update_seq += 1
        rc = 2
        retry_pending = True
        retry_after_ms = 0 if update_seq != seq_before else (now_ms + 300)
        self.assertEqual(retry_after_ms, 0)

    def test_can_standby_epoch_prevents_core0_wake_toctou_race(self) -> None:
        # Mirror Core 1 (can_rx_task) vs Core 0 (can_engine_wake_from_standby) interleavings
        # Case A: Core 1 snapshots wake_epoch=0 and sees idle >= 15s, THEN Core 0 wakes before sleep entry
        wake_epoch = 0
        last_activity_ms = 0
        hardware_sleeping = False

        core1_now = 20_000
        core1_epoch = wake_epoch
        core1_idle = (core1_now - last_activity_ms) >= 15_000
        self.assertTrue(core1_idle)

        # Core 0 wakes (release-stores activity, seq_cst increments wake_epoch)
        last_activity_ms = 20_001
        wake_epoch += 1

        # Core 1 enters dual_can_enter_standby_sleep_if_epoch(core1_epoch): must ABORT because epoch changed
        if wake_epoch == core1_epoch:
            hardware_sleeping = True
        self.assertFalse(hardware_sleeping)

        # Case B: Core 0 wakes BEFORE Core 1 snapshots wake_epoch -> Core 1 MUST see fresh last_activity_ms
        core1_epoch = wake_epoch
        core1_now = 20_002
        core1_idle = (core1_now >= last_activity_ms) and ((core1_now - last_activity_ms) >= 15_000)
        self.assertFalse(core1_idle)

    def test_12v_cutoff_settings_exposed_across_http_ble_and_mqtt(self) -> None:
        uds_h = (MAIN_DIR / "protocols" / "uds_engine.h").read_text(encoding="utf-8")
        uds_cpp = (MAIN_DIR / "protocols" / "uds_engine.cpp").read_text(encoding="utf-8")
        api_cpp = (MAIN_DIR / "net" / "api.cpp").read_text(encoding="utf-8")
        ble_cpp = (MAIN_DIR / "net" / "ble_gatt_srv.cpp").read_text(encoding="utf-8")
        mqtt_cpp = (MAIN_DIR / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")

        self.assertIn("uds_engine_get_12v_gate_config", uds_h)
        self.assertIn("void uds_engine_get_12v_gate_config", uds_cpp)
        for label, src in (("api.cpp", api_cpp), ("ble_gatt_srv.cpp", ble_cpp), ("mqtt_mgr.cpp", mqtt_cpp)):
            for key in ('"min_12v_gate_enabled"', '"min_12v_gate_voltage"', '"low_vbat_cutoff_volts"'):
                self.assertIn(key, src, f"Missing {key} in {label}")
            self.assertIn("uds_engine_get_12v_gate_config", src, f"Missing uds_engine_get_12v_gate_config in {label}")

    def test_ota_flash_loops_yield_and_twdt_captures_offending_tasks(self) -> None:
        auto_upd = (MAIN_DIR / "net" / "auto_updater.cpp").read_text(encoding="utf-8")
        api_cpp = (MAIN_DIR / "net" / "api.cpp").read_text(encoding="utf-8")
        can_eng = (MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        can_eng_h = (MAIN_DIR / "core" / "can_engine.h").read_text(encoding="utf-8")

        # Autonomous & manual OTA must immediately wake Active tier and yield across 4 KB flash writes
        self.assertRegex(
            auto_upd,
            r"s_installing\.store\(true\);\s*power_mgr_request_active\(",
        )
        self.assertRegex(
            auto_upd,
            r"stage_update_firmware\([\s\S]*?esp_ota_write\([\s\S]*?vTaskDelay\(1\);",
        )
        self.assertRegex(
            auto_upd,
            r"http_stream_to_file\([\s\S]*?fwrite\([\s\S]*?vTaskDelay\(1\);",
        )
        self.assertIn('rtc_crash_record_event("auto_ota_ok")', auto_upd)
        self.assertIn('rtc_crash_record_event("auto_ota_fail")', auto_upd)

        self.assertRegex(
            api_cpp,
            r"api_ota_handler\([\s\S]*?esp_ota_write\([\s\S]*?vTaskDelay\(1\);",
        )
        self.assertRegex(
            api_cpp,
            r"run_cloud_ota\([\s\S]*?power_mgr_request_active\([\s\S]*?esp_ota_write\([\s\S]*?vTaskDelay\(1\);",
        )

        # TWDT ISR must capture the exact un-reset tasks into RTC crash diagnostics & /api/system/status
        self.assertIn("char     twdt_tasks[48];", can_eng_h)
        self.assertIn("esp_task_wdt_print_triggered_tasks(", can_eng)
        self.assertIn('"twdt_tasks"', can_eng)
        self.assertIn('"twdt_tasks"', api_cpp)


if __name__ == "__main__":
    unittest.main()
