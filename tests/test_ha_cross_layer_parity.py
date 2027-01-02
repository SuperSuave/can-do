"""Cross-layer parity guardrails across catalog, firmware MQTT, frontend, and Home Assistant."""

import json
import re
import unittest
from pathlib import Path
from unittest.mock import MagicMock

# Ensure Home Assistant test stubs are registered via the main HA test harness
import tests.test_ha_control_and_sync as ha_harness  # noqa: F401
from custom_components.can_do.binary_sensor import CanDoBinarySensorEntity
from custom_components.can_do.button import CanDoButtonEntity
from custom_components.can_do.catalog_loader import (
    get_monitored_can_ids,
    get_vehicle_commands,
    normalize_can_id,
)
from custom_components.can_do.climate import CanDoClimateEntity
from custom_components.can_do.const import PLATFORMS, VERSION as HA_CONST_VERSION
from custom_components.can_do.coordinator import CanDoDataCoordinator
from custom_components.can_do.cover import CanDoCoverEntity
from custom_components.can_do.event import CanDoEventEntity
from custom_components.can_do.light import CanDoLightEntity
from custom_components.can_do.lock import CanDoLockEntity
from custom_components.can_do.notify import CanDoNotifyEntity
from custom_components.can_do.number import CanDoNumberEntity
from custom_components.can_do.select import CanDoSelectEntity
from custom_components.can_do.sensor import CanDoSensorEntity
from custom_components.can_do.switch import CanDoSwitchEntity

REPO_ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = REPO_ROOT / "catalog" / "can_do_catalog.json"
HA_DIR = REPO_ROOT / "custom_components" / "can_do"
FIRMWARE_MAIN_DIR = REPO_ROOT / "firmware" / "main"


class TestHaCrossLayerParity(unittest.TestCase):
    """Prevent drift between catalog, firmware MQTT, frontend version, and Home Assistant."""

    @classmethod
    def setUpClass(cls):
        cls.catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        cls.catalog_ids = {cmd["id"] for cmd in cls.catalog.get("commands", [])}
        cls.mqtt_mgr_src = (FIRMWARE_MAIN_DIR / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")
        cls.firmware_sources = "\n".join(
            p.read_text(encoding="utf-8", errors="ignore")
            for p in FIRMWARE_MAIN_DIR.rglob("*")
            if p.suffix in (".c", ".cpp", ".h")
        )

    def _make_coordinator(self, device_id: str = "ev6", vehicle_id: str = "ev6_gtline") -> CanDoDataCoordinator:
        hass = MagicMock()
        hass.config.units.temperature_unit = "°F"
        hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
        return CanDoDataCoordinator(
            hass,
            {"device_id": device_id, "vehicle_id": vehicle_id, "base_topic": "cando"},
        )

    def test_synchronized_versions_and_local_catalog_cache(self):
        """All 5 versioned files must match, and any local HA catalog cache must match root."""
        fw_ver = (REPO_ROOT / "firmware" / "version.txt").read_text(encoding="utf-8").strip()
        cat_ver = self.catalog.get("can_do_version", "").strip()
        fe_ver = json.loads((REPO_ROOT / "frontend" / "package.json").read_text(encoding="utf-8")).get("version", "").strip()
        ha_manifest_ver = json.loads((HA_DIR / "manifest.json").read_text(encoding="utf-8")).get("version", "").strip()

        self.assertEqual(cat_ver, fw_ver)
        self.assertEqual(fe_ver, fw_ver)
        self.assertEqual(ha_manifest_ver, fw_ver)
        self.assertEqual(HA_CONST_VERSION, fw_ver)

        local_cache = HA_DIR / "can_do_catalog.json"
        if local_cache.exists():
            cached = json.loads(local_cache.read_text(encoding="utf-8"))
            self.assertEqual(
                cached,
                self.catalog,
                "custom_components/can_do/can_do_catalog.json is out of sync with catalog/can_do_catalog.json",
            )

    def test_all_catalog_commands_instantiate_and_are_monitored(self):
        """Every catalog command must map to a valid HA platform, instantiate cleanly, and have monitored state_can_id."""
        coord = self._make_coordinator(vehicle_id="ev6_gtline")
        monitored = set(get_monitored_can_ids("ev6_gtline"))

        platform_cls = {
            "sensor": lambda c: CanDoSensorEntity(coord, c),
            "binary_sensor": lambda c: CanDoBinarySensorEntity(coord, c),
            "switch": lambda c: CanDoSwitchEntity(coord, c),
            "select": lambda c: CanDoSelectEntity(coord, c),
            "climate": lambda c: CanDoClimateEntity(coord, c, coord.hass),
            "lock": lambda c: CanDoLockEntity(coord, c),
            "cover": lambda c: CanDoCoverEntity(coord, c),
            "light": lambda c: CanDoLightEntity(coord, c),
            "number": lambda c: CanDoNumberEntity(coord, c),
            "button": lambda c: CanDoButtonEntity(coord, c),
            "event": lambda c: CanDoEventEntity(coord, c),
            "notify": lambda c: CanDoNotifyEntity(coord, c),
        }

        for cmd in get_vehicle_commands("ev6_gtline"):
            domain = cmd.get("ha_metadata", {}).get("domain")
            if domain is not None:
                self.assertIn(domain, PLATFORMS, f"Command {cmd['id']} has unsupported HA domain {domain!r}")
                self.assertIn(domain, platform_cls)
                ent = platform_cls[domain](cmd)
                self.assertTrue(getattr(ent, "_attr_unique_id", None))

            scid = cmd.get("network", {}).get("state_can_id") or cmd.get("state_can_id")
            if scid and str(scid).lower().startswith("0x"):
                self.assertIn(
                    normalize_can_id(scid),
                    monitored,
                    f"Command {cmd['id']} state_can_id {scid} missing from get_monitored_can_ids()",
                )

    def test_firmware_mqtt_subscribes_to_all_ha_outbound_and_birth_topics(self):
        """Firmware mqtt_mgr.cpp must subscribe to every outbound control topic HA publishes and homeassistant/status."""
        required_filters = (
            "/+/tx",
            "/+/notify",
            "/+/nav/set",
            "/+/subscribe_ids",
            "/+/set/#",
            "homeassistant/status",
        )
        for filt in required_filters:
            self.assertIn(filt, self.mqtt_mgr_src, f"Firmware mqtt_mgr.cpp missing subscription filter {filt}")

        # Verify homeassistant/status is subscribed unconditionally (not gated on ha_discovery_enabled)
        self.assertNotIn(
            "- (ha_disco_en ? 0 : 1)",
            self.mqtt_mgr_src,
            "homeassistant/status must be subscribed even when ha_discovery_enabled is false",
        )

    def test_ha_hardcoded_entity_keys_exist_in_catalog_or_firmware(self):
        """Non-0x entity keys queried via get_can_state() in HA must exist in catalog or firmware publishers."""
        known_virtual_keys = {
            "vbat",
            "bms_hv_v",
            "bms_hv_a",
            "bms_hv_kw",
            "remote_climate",
            "remote_climate_state",
            "remote_climate_tmu",
            "battery_preconditioning",
        }
        pattern = re.compile(r'get_can_state\(\s*"([a-z0-9_]+)"\s*\)')
        for py_file in HA_DIR.glob("*.py"):
            src = py_file.read_text(encoding="utf-8")
            for key in pattern.findall(src):
                if key.startswith("0x"):
                    continue
                in_catalog = key in self.catalog_ids
                in_firmware = f'"{key}"' in self.firmware_sources
                self.assertTrue(
                    in_catalog or in_firmware or key in known_virtual_keys,
                    f"{py_file.name} references unknown entity key '{key}' (not in catalog or firmware)",
                )

    def test_availability_transition_triggers_ha_state_write(self):
        """Entity snapshot must include self.available so LWT online/offline transitions notify HA."""
        coord = self._make_coordinator(device_id="ev6")
        cmds = {c["id"]: c for c in get_vehicle_commands("ev6_gtline")}
        ent = CanDoBinarySensorEntity(coord, cmds["doors_status"])
        ent.async_write_ha_state = MagicMock()

        coord.can_states["0x411"] = [0x13, 0x11, 0x10, 0x00, 0x10, 0x04, 0x44, 0x04]
        ent._handle_can_update()
        self.assertEqual(ent.async_write_ha_state.call_count, 1)

        # Availability flips offline -> must call async_write_ha_state even though CAN bytes are unchanged
        coord.available = False
        ent._handle_can_update()
        self.assertEqual(ent.async_write_ha_state.call_count, 2)

        # Availability flips online -> must call async_write_ha_state again
        coord.available = True
        ent._handle_can_update()
        self.assertEqual(ent.async_write_ha_state.call_count, 3)

    def test_stale_retained_entity_state_does_not_override_raw_can_frames(self):
        """Stale retained state/<entity_id> must not override raw state/0x... frames across HA platforms."""
        coord = self._make_coordinator(device_id="can-do-9560")
        cmds = {c["id"]: c for c in get_vehicle_commands("ev6_gtline")}

        def _rx(topic_suffix: str, payload: str, retain: bool = True):
            m = MagicMock()
            m.topic = f"cando/can-do-9560/state/{topic_suffix}"
            m.payload = payload
            m.retain = retain
            coord._handle_can_state_message(m)

        # 1. Outdoor temperature: stale retained 23.0 C vs raw 0x31C = 16.5 C (0x73 -> 61.7 F)
        _rx("outdoor_temperature", "23.0 °C", retain=True)
        _rx("0x31C", "737FFF00007B1B00", retain=True)
        temp_ent = CanDoSensorEntity(coord, cmds["outdoor_temperature"])
        self.assertEqual(temp_ent.native_value, 16.5)

        # 2. Turn signal: stale retained "Left Signal Active / On" vs raw 0x413 off (1880000000000000)
        _rx("turn_signal_left", "Left Signal Active / On", retain=True)
        _rx("0x413", "1880000000000000", retain=True)
        blinker = CanDoBinarySensorEntity(coord, cmds["turn_signal_left"])
        self.assertFalse(blinker.is_on)

        # 3. Cabin Audio Mode (Quiet / Family / Kids) select: stale retained "Quiet Mode" vs raw 0x60E centered (D3=0x0A -> "Family Mode")
        _rx("audio_quiet_mode", "Quiet Mode", retain=True)
        _rx("0x60E", "190A0A0A0A0A0000", retain=True)
        quiet_sel = CanDoSelectEntity(coord, cmds["audio_quiet_mode"])
        self.assertEqual(quiet_sel.current_option, "Family Mode")
        self.assertNotIn("audio_kids_music_mode", cmds)

        # 4. Climate: live remote_climate = "OFF" overrides older retained remote_climate_tmu = "Remote Climate On"
        _rx("remote_climate_tmu", "Remote Climate On", retain=True)
        _rx("remote_climate", "OFF", retain=False)
        clim = CanDoClimateEntity(coord, cmds["climate_driver_temp"], coord.hass)
        self.assertFalse(clim._is_hvac_active())
        self.assertEqual(clim.native_temperature_unit, "°F")
        self.assertEqual(clim.native_current_temperature, 61.7)

    def test_auto_device_id_ignores_retained_offline_ghost_device(self):
        """Coordinator with device_id='auto' must skip retained offline ghost devices and bind to online device."""
        coord = self._make_coordinator(device_id="auto")

        ghost = MagicMock()
        ghost.topic = "cando/can-do-202C/status"
        ghost.payload = "offline"
        coord._handle_status_message(ghost)
        self.assertIsNone(coord.active_device_id)

        live = MagicMock()
        live.topic = "cando/can-do-9560/status"
        live.payload = "online"
        coord._handle_status_message(live)
        self.assertEqual(coord.active_device_id, "can-do-9560")
        self.assertTrue(coord.available)

    def test_mqtt_pub_worker_uses_direct_publish_not_enqueue(self):
        """Guard against regressing mqtt_pub_worker_task to esp_mqtt_client_enqueue (1 msg/sec esp-mqtt outbox stall)."""
        mqtt_mgr_src = (REPO_ROOT / "firmware" / "main" / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")
        m = re.search(
            r"static\s+void\s+mqtt_pub_worker_task\s*\([^)]*\)\s*\{(.*?)\n\}",
            mqtt_mgr_src,
            re.DOTALL,
        )
        self.assertIsNotNone(m, "mqtt_pub_worker_task definition not found in firmware/main/net/mqtt_mgr.cpp")
        # Strip C/C++ comments so explanatory comments mentioning esp_mqtt_client_enqueue don't trip the check
        body = re.sub(r"//.*?$|/\*.*?\*/", "", m.group(1), flags=re.MULTILINE | re.DOTALL)
        self.assertIn(
            "esp_mqtt_client_publish(",
            body,
            "mqtt_pub_worker_task must call esp_mqtt_client_publish() directly for immediate socket TX",
        )
        self.assertNotIn(
            "esp_mqtt_client_enqueue(",
            body,
            "Do not use esp_mqtt_client_enqueue() in mqtt_pub_worker_task: esp-mqtt only drains 1 outbox "
            "item per 1000ms MQTT_POLL_READ_TIMEOUT_MS, throttling telemetry to ~1 msg/sec",
        )

    def test_companion_location_device_tracker_cross_layer_parity(self):
        """HA device_tracker platform and firmware GPS MQTT publishing/discovery stay aligned."""
        self.assertIn("device_tracker", PLATFORMS)

        can_engine_src = (FIRMWARE_MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        # Both live updates and reconnect cached republishing must emit phone_location_attrs
        self.assertGreaterEqual(
            can_engine_src.count('mqtt_mgr_publish_entity_state("phone_location_attrs"'),
            2,
            "can_engine.cpp must publish phone_location_attrs on both live updates and cached MQTT reconnect",
        )
        self.assertIn("can_engine_get_phone_location_snapshot(&loc_snap)", can_engine_src)

        # Firmware HA MQTT discovery must expose GPS device_tracker with json_attributes_topic only
        self.assertIn('"homeassistant/device_tracker/" + DEVICE_ID + "/location/config"', self.mqtt_mgr_src)
        self.assertIn('"source_type", "gps"', self.mqtt_mgr_src)
        self.assertIn("state/phone_location_attrs", self.mqtt_mgr_src)
        self.assertIn("publish_ha_device_tracker_discovery(global_mqtt_client);", self.mqtt_mgr_src)
        self.assertIn("clear_ha_device_tracker_discovery(global_mqtt_client);", self.mqtt_mgr_src)
        dt_fn = re.search(
            r"static\s+void\s+publish_ha_device_tracker_discovery\s*\([^)]*\)\s*\{(.*?)\n\}",
            self.mqtt_mgr_src,
            re.DOTALL,
        )
        self.assertIsNotNone(dt_fn)
        self.assertNotIn('"state_topic"', dt_fn.group(1))

    def test_edge_automation_ha_exposure_cross_layer_parity(self):
        """Native HA automation exposure stays aligned with firmware MQTT state sync and flash persistence."""
        can_engine_src = (FIRMWARE_MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        # Toggling an automation via MQTT/entity command must persist enabled state asynchronously
        self.assertIn("mqtt_mgr_on_automation_enabled_changed();", can_engine_src)
        self.assertIn("void mqtt_mgr_on_automation_enabled_changed(void)", self.mqtt_mgr_src)
        self.assertIn("persist_automation_enabled_to_fs()", self.mqtt_mgr_src)
        self.assertIn("publish_exposed_automation_states();", self.mqtt_mgr_src)

        # Post-connect sync must publish both automations.json and exposed rule states unconditionally
        sync_fn = re.search(
            r"static\s+void\s+run_post_connect_sync_pass\s*\([^)]*\)\s*\{(.*?)\n\}",
            self.mqtt_mgr_src,
            re.DOTALL,
        )
        self.assertIsNotNone(sync_fn)
        self.assertIn("publish_automations_json_state();", sync_fn.group(1))
        self.assertIn("publish_exposed_automation_states();", sync_fn.group(1))

        # Native HA coordinator must subscribe to config/automations/state
        coord_src = (HA_DIR / "coordinator.py").read_text(encoding="utf-8")
        self.assertIn('self._sub_topic("config/automations/state")', coord_src)


if __name__ == "__main__":
    unittest.main()


class TestLiveEv6SignalRegressions(unittest.TestCase):
    """Ground truth from live running EV6: 0x200/0x380 D1-D3 are CRC/counter, not signals."""

    @classmethod
    def setUpClass(cls):
        data = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        cls.by_id = {c["id"]: c for c in data["commands"]}

    def _opts(self, cid):
        return {o["label"]: o["match"] for o in self.by_id[cid]["options"]}

    def test_ev_system_ready_uses_0x038_d1(self):
        cmd = self.by_id["ev_system_ready"]
        self.assertEqual(cmd["state_can_id"].lower(), "0x038")
        self.assertEqual(self._opts("ev_system_ready")["EV Ready (Drive Mode)"], {"D1": "0x04"})

    def test_car_ready_state_accepts_running_d1_0x02(self):
        self.assertIn({"D1": "0x02"}, self._opts("car_ready_state").values())

    def test_climate_recirc_has_options(self):
        self.assertEqual(len(self.by_id["climate_recirc_on"]["options"]), 2)

    def test_tpms_live_pressures_cross_layer_parity(self):
        """TPMS 0x3A1 D5-D8 live PSI entities stay aligned across catalog, firmware, and mobile."""
        self.assertNotIn("tpms_front_tires", self.by_id)
        self.assertNotIn("tpms_rear_tires", self.by_id)
        for cid, byte_key in (
            ("tpms_pressure_fl", "D5"),
            ("tpms_pressure_fr", "D6"),
            ("tpms_pressure_rl", "D7"),
            ("tpms_pressure_rr", "D8"),
        ):
            cmd = self.by_id[cid]
            self.assertEqual(cmd["state_can_id"].lower(), "0x3a1")
            self.assertEqual(cmd["network"]["state_byte"], byte_key)
            self.assertEqual(cmd["ha_metadata"]["unit_of_measurement"], "psi")

        can_engine_src = (FIRMWARE_MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        self.assertIn("case 0x3A1:", can_engine_src)
        for cid in ("tpms_pressure_fl", "tpms_pressure_fr", "tpms_pressure_rl", "tpms_pressure_rr"):
            self.assertIn(f'"{cid}"', can_engine_src)

    def test_vehicle_clock_0x4f0_and_0x4eb_cross_layer_parity(self):
        """Grouped vehicle_time & vehicle_date entities, monitored IDs, and firmware GPS clock sync stay aligned."""
        retired_ids = (
            "vehicle_day_of_week",
            "vehicle_clock_hour",
            "vehicle_clock_minute",
            "vehicle_gps_time_sync",
            "vehicle_gps_clock_status",
            "vehicle_clock_time_format",
            "vehicle_calendar_year",
            "vehicle_calendar_month",
            "vehicle_calendar_day",
            "vehicle_clock_am_pm",
        )
        for old_id in retired_ids:
            self.assertNotIn(old_id, self.by_id)

        for cid in ("vehicle_time", "vehicle_date"):
            self.assertIn(cid, self.by_id)
            cmd = self.by_id[cid]
            self.assertEqual(cmd["state_can_id"].lower(), "0x4f0")
            self.assertEqual(cmd["network"]["rx_buses"], ["m_can"])
            self.assertEqual(cmd["ha_metadata"]["domain"], "sensor")
            self.assertNotIn("action", cmd.get("roles", []))

        monitored = set(get_monitored_can_ids("ev6_gtline"))
        self.assertIn("0x4f0", monitored)
        self.assertIn("0x4eb", monitored)

        can_engine_src = (FIRMWARE_MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        api_src = (FIRMWARE_MAIN_DIR / "net" / "api.cpp").read_text(encoding="utf-8")
        mqtt_src = (FIRMWARE_MAIN_DIR / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")
        self.assertIn("case 0x4EB:", can_engine_src)
        self.assertIn("case 0x4F0:", can_engine_src)
        self.assertIn("decode_vehicle_clock_4f0", can_engine_src)
        self.assertIn("process_vehicle_clock_4f0", can_engine_src)
        self.assertIn("TimeSyncSource::CAN_GPS", can_engine_src)
        self.assertIn('"vehicle_time"', can_engine_src)
        self.assertIn('"vehicle_date"', can_engine_src)
        self.assertIn('"time_source"', api_src)
        self.assertIn("0x4EB", mqtt_src)
        self.assertIn("0x4F0", mqtt_src)

    def test_ev_efficiency_0x2ff_and_0x226_cross_layer_parity(self):
        """EV trip & accumulated efficiency (0x2FF) + CLU_AVGFCU unit (0x226 D8:0x03) stay aligned across layers."""
        for cid in ("ev_trip_efficiency", "ev_accumulated_efficiency"):
            self.assertIn(cid, self.by_id)
            cmd = self.by_id[cid]
            self.assertEqual(cmd["state_can_id"].lower(), "0x2ff")
            self.assertEqual(cmd["ha_metadata"]["domain"], "sensor")

        self.assertIn("ev_efficiency_unit", self.by_id)
        unit_cmd = self.by_id["ev_efficiency_unit"]
        self.assertEqual(unit_cmd["state_can_id"].lower(), "0x226")
        self.assertEqual(unit_cmd["network"]["state_byte"], "D8")
        self.assertEqual(unit_cmd["network"]["state_mask"], "0x03")

        monitored = set(get_monitored_can_ids("ev6_gtline"))
        self.assertIn("0x2ff", monitored)
        self.assertIn("0x226", monitored)

        can_engine_src = (FIRMWARE_MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        mqtt_src = (FIRMWARE_MAIN_DIR / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")
        self.assertIn("case 0x2FF:", can_engine_src)
        self.assertIn('"ev_trip_efficiency"', can_engine_src)
        self.assertIn('"ev_accumulated_efficiency"', can_engine_src)
        self.assertIn("0x2FF", mqtt_src)

        # Verify HA sensor decoding for 0x2FF + 0x226 (imperial mi/kWh coordinator)
        hass = MagicMock()
        hass.config.units.temperature_unit = "°F"
        hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
        coord = CanDoDataCoordinator(
            hass,
            {"device_id": "ev6", "vehicle_id": "ev6_gtline", "base_topic": "cando"},
        )
        trip_ent = CanDoSensorEntity(coord, self.by_id["ev_trip_efficiency"])
        acc_ent = CanDoSensorEntity(coord, self.by_id["ev_accumulated_efficiency"])
        self.assertEqual(trip_ent._attr_native_unit_of_measurement, "mi/kWh")
        self.assertEqual(acc_ent._attr_native_unit_of_measurement, "mi/kWh")

        # Trip raw = 38 (digit=0 -> 3.8 mi/kWh), Acc raw = 41 (digit=0 -> 4.1 mi/kWh), CLU_AVGFCU = 2 (mi/kWh)
        # B3 = (38 & 0x0F) << 4 = 0x60, B4 = (38 >> 4) = 0x02
        # B5 = ((41 & 0x3F) << 2) | 0 = 0xA4, B6 = (41 >> 6) = 0x00
        coord.can_states["0x226"] = [0, 0, 0, 0, 0, 0, 0, 0x02]
        coord.can_states["0x2ff"] = [0, 0, 0, 0x60, 0x02, 0xA4, 0x00, 0x00]
        self.assertEqual(trip_ent.native_value, 3.8)
        self.assertEqual(acc_ent.native_value, 4.1)

        # CLU_AVGFCU = 1 (kWh/100km), raw = 164 (digit=0 -> 16.4 kWh/100km -> ~3.8 mi/kWh)
        # B3 = (164 & 0x0F) << 4 = 0x40, B4 = (164 >> 4) = 0x0A
        coord.can_states["0x226"] = [0, 0, 0, 0, 0, 0, 0, 0x01]
        coord.can_states["0x2ff"] = [0, 0, 0, 0x40, 0x0A, 0xA4, 0x00, 0x00]
        self.assertEqual(trip_ent.native_value, 3.8)

        # Invalid sentinel 1023 (0x3FF) -> retains last value (or None on fresh entity)
        fresh_trip = CanDoSensorEntity(coord, self.by_id["ev_trip_efficiency"])
        coord.can_states["0x2ff"] = [0, 0, 0, 0xF0, 0x3F, 0xFC, 0x0F, 0x00]
        self.assertIsNone(fresh_trip.native_value)

        # Direct firmware string state fallback ("4.3 mi/kWh")
        coord.can_states.pop("0x2ff", None)
        coord.can_states["ev_trip_efficiency"] = "4.3 mi/kWh"
        self.assertEqual(fresh_trip.native_value, 4.3)

    def test_vcu_04_schedules_0x2ab_and_0x2ac_cross_layer_parity(self):
        """VCU_04_100ms_1/2 (0x2AB / 0x2AC) scheduled departure, off-peak & climate stay aligned across layers."""
        self.assertEqual(self.by_id["scheduled_charging_departure"]["state_can_id"].lower(), "0x2ac")
        self.assertEqual(self.by_id["scheduled_charging_departure"]["action_can_id"].lower(), "0x4ee")
        self.assertEqual(self.by_id["ev_scheduled_cabin_climate"]["state_can_id"].lower(), "0x2ac")
        self.assertEqual(self.by_id["ev_scheduled_cabin_climate"]["action_can_id"].lower(), "0x4ef")
        self.assertEqual(self.by_id["ev_departure_schedule_1"]["state_can_id"].lower(), "0x2ab")
        self.assertEqual(self.by_id["ev_departure_schedule_2"]["state_can_id"].lower(), "0x2ac")
        self.assertEqual(self.by_id["ev_off_peak_window"]["state_can_id"].lower(), "0x2ac")
        self.assertEqual(self.by_id["ev_scheduled_climate_target_temp"]["state_can_id"].lower(), "0x2ac")

        monitored = set(get_monitored_can_ids("ev6_gtline"))
        self.assertTrue({"0x2ab", "0x2ac", "0x2ad"}.issubset(monitored))

        can_engine_src = (FIRMWARE_MAIN_DIR / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        mqtt_src = (FIRMWARE_MAIN_DIR / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")
        self.assertIn("case 0x2AB:", can_engine_src)
        self.assertIn("0x2AB", mqtt_src)
        self.assertIn("0x2AC", mqtt_src)

        hass = MagicMock()
        hass.config.units.temperature_unit = "°F"
        hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
        coord = CanDoDataCoordinator(
            hass,
            {"device_id": "ev6", "vehicle_id": "ev6_gtline", "base_topic": "cando"},
        )
        dep1 = CanDoSensorEntity(coord, self.by_id["ev_departure_schedule_1"])
        dep2 = CanDoSensorEntity(coord, self.by_id["ev_departure_schedule_2"])
        off_peak = CanDoSensorEntity(coord, self.by_id["ev_off_peak_window"])
        sched_temp = CanDoSensorEntity(coord, self.by_id["ev_scheduled_climate_target_temp"])
        self.assertEqual(sched_temp._attr_native_unit_of_measurement, "°F")

        # Live EV6 ambient.csv sample:
        # 0x2AB: A8 0F E3 0C 0C 00 00 00 (Dep1=12:00 Off, Dep2=12:00 Off)
        # 0x2AC: 00 15 10 00 00 40 00 50 (Dep2 Off, Off-Peak 21:00-16:00 Off, Climate Off, Temp=0x14 -> 76°F)
        # 0x2AD: 00 01 00 40 FF FF FF 0F (TempUnitTyp=1 -> °F)
        coord.can_states["0x2ab"] = [0xA8, 0x0F, 0xE3, 0x0C, 0x0C, 0x00, 0x00, 0x00]
        coord.can_states["0x2ac"] = [0x00, 0x15, 0x10, 0x00, 0x00, 0x40, 0x00, 0x50]
        coord.can_states["0x2ad"] = [0x00, 0x01, 0x00, 0x40, 0xFF, 0xFF, 0xFF, 0x0F]
        self.assertEqual(dep1.native_value, "Off (12:00)")
        self.assertEqual(dep2.native_value, "Off (12:00)")
        self.assertEqual(off_peak.native_value, "21:00–16:00 (Off)")
        self.assertEqual(sched_temp.native_value, 76.0)

        # Active schedule test:
        # Dep1: 07:30 (hr=7, min10=3 -> 0x67), Mon-Fri (B5=0x55, B6=0x05 -> EnSta=1, Fri=1)
        # Dep2: 18:20 (hr=18, min10=2 -> 0x52), Sat+Sun (B7=0x00, 0x2AC B0=0x51 -> EnSta=1, Sat=1, Sun=1)
        # Off-Peak: 00:00-07:00 Priority (B1=0x00, B2=0x07, B5=0x01)
        # Sched Climate: On, raw=0x10 (72°F) -> B7 = (0x10 << 2) | 0x01 = 0x41
        coord.can_states["0x2ab"] = [0x00, 0x00, 0x01, 0x67, 0x52, 0x55, 0x05, 0x00]
        coord.can_states["0x2ac"] = [0x51, 0x00, 0x07, 0x00, 0x00, 0x01, 0x00, 0x41]
        self.assertEqual(dep1.native_value, "07:30 (Mon, Tue, Wed, Thu, Fri)")
        self.assertEqual(dep2.native_value, "18:20 (Sat, Sun)")
        self.assertEqual(off_peak.native_value, "00:00–07:00 (Off-Peak Priority)")
        self.assertEqual(sched_temp.native_value, 72.0)

        # Invalid temperature sentinel 0x3F -> None on fresh entity
        fresh_temp = CanDoSensorEntity(coord, self.by_id["ev_scheduled_climate_target_temp"])
        coord.can_states["0x2ac"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFC]
        self.assertIsNone(fresh_temp.native_value)


