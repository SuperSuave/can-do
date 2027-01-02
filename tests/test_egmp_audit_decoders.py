"""Unit tests for E-GMP native vs legacy Gen 2 CAN ID audit, catalog variants, and decoders."""

import sys
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock

# Setup package mock for custom_components.can_do if not already registered
can_do_dir = Path(__file__).resolve().parent.parent / "custom_components" / "can_do"
if "custom_components" not in sys.modules:
    sys.modules["custom_components"] = types.ModuleType("custom_components")
if "custom_components.can_do" not in sys.modules:
    pkg = types.ModuleType("custom_components.can_do")
    pkg.__path__ = [str(can_do_dir)]
    pkg.__file__ = str(can_do_dir / "__init__.py")
    sys.modules["custom_components.can_do"] = pkg


def _reg_mod(name: str):
    if name in sys.modules:
        return sys.modules[name]
    m = types.ModuleType(name)
    m.__path__ = []
    sys.modules[name] = m
    return m


ha = _reg_mod("homeassistant")
ha_core = _reg_mod("homeassistant.core")
ha_core.HomeAssistant = MagicMock
ha_core.callback = lambda f: f

ha_comp = _reg_mod("homeassistant.components")
ha_mqtt = _reg_mod("homeassistant.components.mqtt")
ha_mqtt.ReceiveMessage = MagicMock
ha_mqtt.async_publish = MagicMock
ha_mqtt.async_subscribe = MagicMock

ha_sensor = _reg_mod("homeassistant.components.sensor")


class SensorEntity:
    pass


class SensorDeviceClass:
    POWER = "power"
    VOLTAGE = "voltage"
    BATTERY = "battery"
    CURRENT = "current"
    SPEED = "speed"
    TEMPERATURE = "temperature"
    DISTANCE = "distance"
    DURATION = "duration"
    SIGNAL_STRENGTH = "signal_strength"


class SensorStateClass:
    MEASUREMENT = "measurement"
    TOTAL_INCREASING = "total_increasing"


ha_sensor.SensorEntity = SensorEntity
ha_sensor.SensorDeviceClass = SensorDeviceClass
ha_sensor.SensorStateClass = SensorStateClass

ha_bs = _reg_mod("homeassistant.components.binary_sensor")


class BinarySensorEntity:
    pass


class BinarySensorDeviceClass:
    PRESENCE = "presence"
    PROBLEM = "problem"
    SAFETY = "safety"
    CONNECTIVITY = "connectivity"
    DOOR = "door"
    LOCK = "lock"
    GARAGE_DOOR = "garage_door"
    BATTERY_CHARGING = "battery_charging"
    OPENING = "opening"
    OCCUPANCY = "occupancy"
    WINDOW = "window"


ha_bs.BinarySensorEntity = BinarySensorEntity
ha_bs.BinarySensorDeviceClass = BinarySensorDeviceClass

ha_event = _reg_mod("homeassistant.components.event")


class EventEntity:
    def _trigger_event(self, event_type, event_data=None):
        if not hasattr(self, "triggered_events"):
            self.triggered_events = []
        self.triggered_events.append((event_type, event_data))


ha_event.EventEntity = EventEntity

ha_climate = _reg_mod("homeassistant.components.climate")
if not hasattr(ha_climate, "ClimateEntity"):
    class ClimateEntity:
        @property
        def name(self):
            return getattr(self, "_attr_name", "")

        @property
        def native_temperature_unit(self):
            return getattr(self, "_attr_native_temperature_unit", getattr(self, "_attr_temperature_unit", "°F"))

        @property
        def temperature_unit(self):
            return self.native_temperature_unit

        @property
        def current_temperature(self):
            return getattr(self, "native_current_temperature", None)

        @property
        def target_temperature(self):
            return getattr(self, "native_target_temperature", None)

    class ClimateEntityFeature:
        TARGET_TEMPERATURE = 1

    class HVACAction:
        OFF = "off"
        HEATING = "heating"
        COOLING = "cooling"
        IDLE = "idle"

    class HVACMode:
        AUTO = "auto"
        HEAT_COOL = "heat_cool"
        OFF = "off"

    ha_climate.ClimateEntity = ClimateEntity
    ha_climate.ClimateEntityFeature = ClimateEntityFeature
    ha_climate.HVACAction = HVACAction
    ha_climate.HVACMode = HVACMode

ha_cover = _reg_mod("homeassistant.components.cover")
if not hasattr(ha_cover, "CoverEntity"):
    class CoverEntity:
        pass

    class CoverDeviceClass:
        DOOR = "door"
        WINDOW = "window"
        GARAGE = "garage"
        GATE = "gate"

    class CoverEntityFeature:
        OPEN = 1
        CLOSE = 2
        OPEN_TILT = 128

    ha_cover.CoverEntity = CoverEntity
    ha_cover.CoverDeviceClass = CoverDeviceClass
    ha_cover.CoverEntityFeature = CoverEntityFeature

ha_const = _reg_mod("homeassistant.const")
ha_const.PERCENTAGE = "%"
ha_const.UnitOfElectricCurrent = MagicMock()
ha_const.UnitOfElectricCurrent.AMPERE = "A"
ha_const.UnitOfElectricPotential = MagicMock()
ha_const.UnitOfElectricPotential.VOLT = "V"
ha_const.UnitOfElectricPotential.MILLIVOLT = "mV"
ha_const.UnitOfLength = MagicMock()
ha_const.UnitOfLength.KILOMETERS = "km"
ha_const.UnitOfLength.MILES = "mi"
ha_const.UnitOfPower = MagicMock()
ha_const.UnitOfPower.KILO_WATT = "kW"
ha_const.UnitOfSpeed = MagicMock()
ha_const.UnitOfSpeed.KILOMETERS_PER_HOUR = "km/h"
ha_const.UnitOfSpeed.MILES_PER_HOUR = "mph"
ha_const.UnitOfTemperature = MagicMock()
ha_const.UnitOfTemperature.CELSIUS = "°C"
ha_const.UnitOfTemperature.FAHRENHEIT = "°F"

ha_exc = _reg_mod("homeassistant.exceptions")
ha_exc.HomeAssistantError = Exception

ha_cfg = _reg_mod("homeassistant.config_entries")
ha_cfg.ConfigEntry = MagicMock

ha_helpers = _reg_mod("homeassistant.helpers")
ha_update = _reg_mod("homeassistant.helpers.update_coordinator")


class DataUpdateCoordinator:
    def __init__(self, *args, **kwargs):
        pass


ha_update.DataUpdateCoordinator = DataUpdateCoordinator

ha_entity = _reg_mod("homeassistant.helpers.entity")


class Entity:
    def __init__(self, *args, **kwargs):
        pass

    @property
    def name(self):
        return getattr(self, "_attr_name", None)

    async def async_added_to_hass(self):
        pass

    async def async_will_remove_from_hass(self):
        pass

    def async_write_ha_state(self):
        pass


ha_entity.Entity = Entity
ha_entity.DeviceInfo = MagicMock

ha_device = _reg_mod("homeassistant.helpers.device_registry")
ha_device.DeviceEntryType = MagicMock()
ha_device.DeviceInfo = MagicMock()

ha_plat = _reg_mod("homeassistant.helpers.entity_platform")
ha_plat.AddEntitiesCallback = MagicMock

from custom_components.can_do.binary_sensor import CanDoBinarySensorEntity
from custom_components.can_do.catalog_loader import (
    check_match,
    get_monitored_can_ids,
    get_vehicle_commands,
    load_catalog,
    resolve_variant,
)
from custom_components.can_do.climate import CanDoClimateEntity
from custom_components.can_do.coordinator import CanDoDataCoordinator
from custom_components.can_do.cover import CanDoCoverEntity
from custom_components.can_do.event import CanDoEventEntity
from custom_components.can_do.sensor import CanDoSensorEntity


class TestEgmpAuditDecoders(unittest.TestCase):
    """Test suite verifying E-GMP native vs legacy Gen 2 CAN IDs and decoding."""

    def setUp(self):
        self.catalog = load_catalog()
        self.commands_by_id = {c["id"]: c for c in self.catalog.get("commands", [])}

        self.hass = MagicMock()
        self.entry_data = {
            "device_id": "test_device",
            "vehicle_id": "kia_ev6",
            "base_topic": "cando",
        }
        self.coordinator = CanDoDataCoordinator(self.hass, self.entry_data)

    def test_cond_charging_catalog_variants(self):
        """Verify cond_charging resolves to 0x326 on E-GMP."""
        cmd = self.commands_by_id.get("cond_charging")
        self.assertIsNotNone(cmd, "cond_charging must exist in catalog")
        self.assertEqual(cmd.get("state_can_id"), "0x326")

        # Resolve for E-GMP
        resolved_egmp = resolve_variant(cmd, "kia_ev6")
        self.assertEqual(resolved_egmp["network"]["state_can_id"], "0x326")
        self.assertEqual(resolved_egmp.get("state_can_id"), "0x326")

    def test_ev_charge_type_active_catalog_variants(self):
        """Verify ev_charge_type_active resolves to 0x30B on E-GMP."""
        cmd = self.commands_by_id.get("ev_charge_type_active")
        self.assertIsNotNone(cmd, "ev_charge_type_active must exist in catalog")
        self.assertEqual(cmd.get("state_can_id"), "0x30B")

        # Resolve for E-GMP
        resolved_egmp = resolve_variant(cmd, "all_egmp")
        self.assertEqual(resolved_egmp["network"]["state_can_id"], "0x30B")
        self.assertEqual(resolved_egmp.get("state_can_id"), "0x30B")

    def test_tpms_catalog_variants(self):
        """Verify TPMS entities resolve to 0x3A1/0x3A2 on E-GMP."""
        for wheel in ("fl", "fr", "rl", "rr"):
            cid = f"tpms_low_pressure_{wheel}"
            cmd = self.commands_by_id.get(cid)
            self.assertIsNotNone(cmd, f"{cid} must exist")
            self.assertEqual(cmd.get("state_can_id"), "0x3A1")

            resolved_egmp = resolve_variant(cmd, "kia_ev6")
            self.assertEqual(resolved_egmp["network"]["state_can_id"], "0x3A1")

        warn_lamp = self.commands_by_id.get("tpms_warning_lamp")
        self.assertIsNotNone(warn_lamp)
        self.assertEqual(warn_lamp.get("state_can_id"), "0x3A2")
        self.assertEqual(resolve_variant(warn_lamp, "kia_ev6")["network"]["state_can_id"], "0x3A2")

    def test_epb_and_climate_variants(self):
        """Verify EPB resolves to 0x1F1 and Climate Blower Direct to 0x384 on E-GMP."""
        epb = self.commands_by_id.get("electric_parking_brake_status")
        self.assertIsNotNone(epb)
        self.assertEqual(resolve_variant(epb, "kia_ev6")["network"]["state_can_id"], "0x1F1")

        fan = self.commands_by_id.get("climate_blower_speed_direct")
        self.assertIsNotNone(fan)
        self.assertEqual(resolve_variant(fan, "kia_ev6")["network"]["state_can_id"], "0x384")

    def test_monitored_can_ids_egmp_vs_gen2(self):
        """Verify monitored CAN IDs reflect native Gen 3 on E-GMP."""
        egmp_ids = get_monitored_can_ids("kia_ev6")
        self.assertIn("0x326", egmp_ids)
        self.assertIn("0x30b", egmp_ids)
        self.assertIn("0x3a1", egmp_ids)
        self.assertIn("0x3a2", egmp_ids)
        self.assertIn("0x1f1", egmp_ids)
        self.assertIn("0x380", egmp_ids)
        self.assertIn("0x384", egmp_ids)
        self.assertIn("0x327", egmp_ids)
        self.assertIn("0x25c", egmp_ids)
        self.assertIn("0x328", egmp_ids)
        self.assertIn("0x324", egmp_ids)

    def test_cond_charging_decoding(self):
        """Test CanDoSensorEntity decoding for cond_charging from 0x326 (E-GMP)."""
        # E-GMP (0x326)
        cmd_egmp = resolve_variant(self.commands_by_id["cond_charging"], "kia_ev6")
        sensor_egmp = CanDoSensorEntity(self.coordinator, cmd_egmp)

        # 0x326 D5 bit 0:1 == 1 -> Active charging
        self.coordinator.can_states["0x326"] = [0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00]
        self.assertEqual(sensor_egmp.native_value, "Charging In Progress")

        # 0x326 D5 bit 0:1 == 0 -> Inactive / Disconnected
        self.coordinator.can_states["0x326"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(sensor_egmp.native_value, "Not Charging / Disconnected")

        # Direct string telemetry
        self.coordinator.can_states.pop("0x326", None)
        self.coordinator.can_states["cond_charging"] = "Charging"
        self.assertEqual(sensor_egmp.native_value, "Charging In Progress")
        self.coordinator.can_states["cond_charging"] = "Inactive"
        self.assertEqual(sensor_egmp.native_value, "Not Charging / Disconnected")

    def test_ev_charge_type_active_decoding(self):
        """Test CanDoSensorEntity decoding for ev_charge_type_active from 0x30B (E-GMP)."""
        # E-GMP (0x30B)
        cmd_egmp = resolve_variant(self.commands_by_id["ev_charge_type_active"], "kia_ev6")
        sensor_egmp = CanDoSensorEntity(self.coordinator, cmd_egmp)

        # D7 & 0x30 == 0x10 -> Level 2 AC
        self.coordinator.can_states["0x30b"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00]
        self.assertEqual(sensor_egmp.native_value, "Standard AC Charging (Level 2)")

        # D7 & 0x0C == 0x04 -> DC Fast Charging
        self.coordinator.can_states["0x30b"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00]
        self.assertEqual(sensor_egmp.native_value, "DC Fast Charging (CCS / 800V)")

        # D7 & 0x3C == 0x00 -> Not Charging / Disconnected
        self.coordinator.can_states["0x30b"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(sensor_egmp.native_value, "Not Charging / Disconnected")

    def test_ev_charge_cable_connected_decoding(self):
        """Test CanDoBinarySensorEntity decoding for 0x30B D4 CF_OBC_PD_Stat plug state."""
        cmd = self.commands_by_id.get("ev_charge_cable_connected")
        self.assertIsNotNone(cmd, "ev_charge_cable_connected must exist in catalog")
        resolved = resolve_variant(cmd, "kia_ev6")
        sensor = CanDoBinarySensorEntity(self.coordinator, resolved)

        # D4 bits 2:3 == 2 -> plugged in (0x08 or 0x18)
        self.coordinator.can_states["0x30b"] = [0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(sensor.is_on)
        self.coordinator.can_states["0x30b"] = [0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(sensor.is_on)

        # Any other D4 bits 2:3 value (0, 1, 3) -> unplugged via inverted match
        for byte_d4 in (0x00, 0x04, 0x0C):
            self.coordinator.can_states["0x30b"] = [0x00, 0x00, 0x00, byte_d4, 0x00, 0x00, 0x00, 0x00]
            self.assertFalse(sensor.is_on)

        # Direct string telemetry
        self.coordinator.can_states.pop("0x30b", None)
        self.coordinator.can_states["ev_charge_cable_connected"] = "Plugged In"
        self.assertTrue(sensor.is_on)
        self.coordinator.can_states["ev_charge_cable_connected"] = "Unplugged"
        self.assertFalse(sensor.is_on)

    def test_tpms_binary_sensor_decoding(self):
        """Test CanDoBinarySensorEntity decoding for 0x3A1 low pressure/fault and 0x3A2 warning."""
        # FL Wheel Low Pressure on 0x3A1 (E-GMP)
        fl_cmd = resolve_variant(self.commands_by_id["tpms_low_pressure_fl"], "kia_ev6")
        fl_sensor = CanDoBinarySensorEntity(self.coordinator, fl_cmd)

        # Low Pressure: D4 = 0x01
        self.coordinator.can_states["0x3a1"] = [0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(fl_sensor.is_on)

        # Severe Low Pressure: D4 = 0x02
        self.coordinator.can_states["0x3a1"] = [0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(fl_sensor.is_on)

        # Sensor Fault: D4 = 0x03
        self.coordinator.can_states["0x3a1"] = [0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(fl_sensor.is_on)

        # Normal: D4 = 0x00
        self.coordinator.can_states["0x3a1"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertFalse(fl_sensor.is_on)

        # Master TPMS Warning Lamp on 0x3A2 (D1 bits 3:4)
        warn_cmd = resolve_variant(self.commands_by_id["tpms_warning_lamp"], "kia_ev6")
        warn_sensor = CanDoBinarySensorEntity(self.coordinator, warn_cmd)

        # 0x08 = Low Pressure Warning
        self.coordinator.can_states["0x3a2"] = [0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(warn_sensor.is_on)

        # 0x10 = Sensor Fault
        self.coordinator.can_states["0x3a2"] = [0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(warn_sensor.is_on)

        # 0x00 = Normal
        self.coordinator.can_states["0x3a2"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertFalse(warn_sensor.is_on)

    def test_tpms_live_pressure_sensor_decoding(self):
        """Verify live 4-wheel PSI sensors on 0x3A1 D5-D8 replace broken front/rear placeholders."""
        self.assertNotIn("tpms_front_tires", self.commands_by_id)
        self.assertNotIn("tpms_rear_tires", self.commands_by_id)

        wheels = [
            ("tpms_pressure_fl", "D5", 35, 42),
            ("tpms_pressure_fr", "D6", 34, 43),
            ("tpms_pressure_rl", "D7", 34, 40),
            ("tpms_pressure_rr", "D8", 35, 40),
        ]
        sensors = {}
        for cid, expected_byte, _, _ in wheels:
            cmd = self.commands_by_id.get(cid)
            self.assertIsNotNone(cmd, f"{cid} must exist in catalog")
            self.assertEqual(cmd["network"]["state_can_id"], "0x3A1")
            self.assertEqual(cmd["network"]["state_byte"], expected_byte)
            self.assertEqual(cmd["ha_metadata"]["device_class"], "pressure")
            self.assertEqual(cmd["ha_metadata"]["unit_of_measurement"], "psi")
            sensors[cid] = CanDoSensorEntity(self.coordinator, resolve_variant(cmd, "kia_ev6"))

        # Parked frame from ev6-7-7-26.csv (D5..D8 = FF) must NOT decode as 255 PSI
        self.coordinator.can_states["0x3a1"] = [0xA5, 0xED, 0x70, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]
        for cid, _, _, _ in wheels:
            self.assertIsNone(sensors[cid].native_value)

        # Driving frame from ev6-7-7-26.csv: 23 22 22 23 -> 35/34/34/35 PSI
        self.coordinator.can_states["0x3a1"] = [0xAD, 0x3E, 0x4B, 0x00, 0x23, 0x22, 0x22, 0x23]
        for cid, _, expected_psi, _ in wheels:
            sensors[cid]._handle_can_update()
            self.assertEqual(sensors[cid].native_value, expected_psi)

        # Returning to parked (FF) preserves last valid driving PSI instead of 255, None, or stale retained state
        self.coordinator.can_states["tpms_pressure_fl"] = "31"
        self.coordinator.can_states["0x3a1"] = [0x24, 0xE0, 0x47, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]
        for cid, _, expected_psi, _ in wheels:
            sensors[cid]._handle_can_update()
            self.assertEqual(sensors[cid].native_value, expected_psi)
        self.coordinator.can_states.pop("tpms_pressure_fl", None)

        # Highway frame from ev6-7-7-26_logs_2.csv: 2A 2B 28 28 -> 42/43/40/40 PSI
        self.coordinator.can_states["0x3a1"] = [0xCF, 0x58, 0x66, 0x00, 0x2A, 0x2B, 0x28, 0x28]
        for cid, _, _, expected_psi2 in wheels:
            sensors[cid]._handle_can_update()
            self.assertEqual(sensors[cid].native_value, expected_psi2)

        # Fresh sensor instance after HA restart while parked (0x3A1=FF) uses firmware-retained direct PSI
        fresh_fl = CanDoSensorEntity(
            self.coordinator, resolve_variant(self.commands_by_id["tpms_pressure_fl"], "kia_ev6")
        )
        self.coordinator.can_states["0x3a1"] = [0xA5, 0xED, 0x70, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]
        self.coordinator.can_states["tpms_pressure_fl"] = "38"
        self.assertEqual(fresh_fl.native_value, 38)
        # Invalid retained sentinel (255) is rejected
        self.coordinator.can_states["tpms_pressure_fl"] = "255"
        self.assertIsNone(fresh_fl.native_value)

    def test_epb_binary_sensor_decoding(self):
        """Test EPB 0x1F1 mechanical state sensor and BRAKE indicator lamp decoding (E-GMP)."""
        epb_cmd = resolve_variant(self.commands_by_id["electric_parking_brake_status"], "kia_ev6")
        epb_sensor = CanDoSensorEntity(self.coordinator, epb_cmd)
        lamp_cmd = resolve_variant(self.commands_by_id["epb_indicator_lamp"], "kia_ev6")
        lamp_sensor = CanDoBinarySensorEntity(self.coordinator, lamp_cmd)

        # Real E-GMP vehicle log clamped frame from Logs/charging.csv: D7 & 0x1C = 0x08 (Applied), D4 & 0x0F = 0x01 (lamp On)
        self.coordinator.can_states["0x1f1"] = [0xFD, 0xEF, 0x6B, 0x01, 0x00, 0x00, 0x28, 0x00]
        self.assertEqual(epb_sensor.native_value, "Applied / Clamped")
        self.assertTrue(lamp_sensor.is_on)

        # Released: D7 & 0x1C = 0x04, lamp Off
        self.coordinator.can_states["0x1f1"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x24, 0x00]
        self.assertEqual(epb_sensor.native_value, "Released")
        self.assertFalse(lamp_sensor.is_on)

        # Applying: D7 & 0x1C = 0x0C
        self.coordinator.can_states["0x1f1"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x2C, 0x00]
        self.assertEqual(epb_sensor.native_value, "Applying")

        # Releasing: D7 & 0x1C = 0x10
        self.coordinator.can_states["0x1f1"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x30, 0x00]
        self.assertEqual(epb_sensor.native_value, "Releasing")

    def test_remaining_charge_time_catalog_variants_and_decoding(self):
        """Verify remaining charge times resolve to 0x327/0x25C/0x328 on E-GMP."""
        # AC Remaining Time
        ac_egmp = resolve_variant(self.commands_by_id["remaining_charge_time_ac"], "kia_ev6")
        self.assertEqual(ac_egmp["network"]["state_can_id"], "0x327")

        # DC Remaining Time
        dc_egmp = resolve_variant(self.commands_by_id["remaining_charge_time_dc"], "kia_ev6")
        self.assertEqual(dc_egmp["network"]["state_can_id"], "0x25C")

        # 120V Level 1 Remaining Time
        l1_egmp = resolve_variant(self.commands_by_id["remaining_charge_time_120v"], "kia_ev6")
        self.assertEqual(l1_egmp["network"]["state_can_id"], "0x328")

    def test_wican_direct_entity_state_and_can_id_normalization(self):
        """Verify coordinator normalizes CAN IDs (0x45 vs 0x045) and entity platforms ingest WiCAN live states."""
        # 1. CAN ID Normalization in Coordinator
        self.coordinator.can_states["0x045"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x50, 0x00, 0x00]
        # Querying with non-padded 0x45 should successfully retrieve 0x045 payload
        p = self.coordinator.get_can_payload("0x45")
        self.assertEqual(p, [0x00, 0x00, 0x00, 0x00, 0x00, 0x50, 0x00, 0x00])

        # 2. Direct string state handling in binary sensor (doors_status)
        cmd_doors = self.commands_by_id["doors_status"]
        bs = CanDoBinarySensorEntity(self.coordinator, cmd_doors)
        self.coordinator.can_states["doors_status"] = "All Doors Closed"
        self.assertFalse(bs.is_on)
        self.coordinator.can_states["doors_status"] = "Driver Door Open"
        self.assertTrue(bs.is_on)

    def test_direct_bms_and_12v_float_priority_over_raw_frames(self):
        """Direct BMS (0x7EC) and 12V (vbat/0x1CF) float telemetry must not be shadowed by raw frames."""
        soc_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["bms_display_soc"])
        hv_v_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["bms_hv_voltage"])
        v12_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["cond_aux_12v_battery"])

        # Raw 0x7EC ISO-TP frame and 0x1CF regen paddle frame present on bus
        self.coordinator.can_states["0x7ec"] = [0x03, 0x7F, 0x22, 0x12, 0x00, 0x00, 0x00, 0xC8]
        self.coordinator.can_states["0x1cf"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]

        # Even before direct float arrives, bms_display_soc must not misread 0x7EC D8 (0xC8 -> 100%)
        self.assertIsNone(soc_sensor.native_value)

        # Once direct float telemetry arrives (via aliases or entity_id), it takes precedence
        self.coordinator.can_states["bms_display_soc"] = 78.4
        self.coordinator.can_states["bms_hv_v"] = 742.6
        self.coordinator.can_states["vbat"] = 13.8

        self.assertEqual(soc_sensor.native_value, 78.4)
        self.assertEqual(hv_v_sensor.native_value, 742.6)
        self.assertEqual(v12_sensor.native_value, 13.8)

    def test_fan_speed_speed_limit_and_bms_extremes_sensors(self):
        """Verify 0x31B fan speed, 0x1E6 RCCA discrete sensor, 0x2FB/0x152 BMS extremes, 0x410 12V SoC, 0x1AB brightness, and passive 0x2FC/0x237 HV power."""
        # 1. climate_fan_speed_level (0x31B D4 low nibble with high-nibble airflow bits 0x20 set)
        fan_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["climate_fan_speed_level"])
        self.coordinator.can_states["0x31b"] = [0x00, 0x00, 0x00, 0x24, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(fan_sensor.native_value, "Speed 3")

        # 2. rcca_rear_radar_warning_left (0x1E6 D5:0x0C) returns string and must not set MEASUREMENT state_class
        rcca_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["rcca_rear_radar_warning_left"])
        self.assertFalse(hasattr(rcca_sensor, "_attr_state_class"))
        self.coordinator.can_states["0x1e6"] = [0x00, 0x00, 0x00, 0x00, 0xC4, 0x00, 0x00, 0x00]
        self.assertEqual(rcca_sensor.native_value, "Warning Stage 1")

        # 3. bms_cell_extremes_voltage (0x2FB primary): D7=0xBC (3.76V min), D8=0xC0 (3.84V max)
        cell_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["bms_cell_extremes_voltage"])
        self.coordinator.can_states["0x2fb"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xBC, 0xC0]
        self.assertEqual(cell_sensor.native_value, 3.84)
        cell_attrs = cell_sensor.extra_state_attributes
        self.assertEqual(cell_attrs["max_cell_voltage_v"], 3.84)
        self.assertEqual(cell_attrs["min_cell_voltage_v"], 3.76)

        # 4. bms_module_extremes_temp (0x152 primary): D1=21C min, D2=23C max (signed °C)
        mod_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["bms_module_extremes_temp"])
        self.coordinator.can_states["0x152"] = [21, 23, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(mod_sensor.native_value, 23.0)
        mod_attrs = mod_sensor.extra_state_attributes
        self.assertEqual(mod_attrs["max_module_temp_c"], 23)
        self.assertEqual(mod_attrs["min_module_temp_c"], 21)

        # 5. aux_12v_battery_soc (0x410 D3) & cluster_brightness_level (0x1AB D6:0xF8 >> 3)
        soc12_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["aux_12v_battery_soc"])
        self.coordinator.can_states["0x410"] = [0x00, 0x00, 88, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(soc12_sensor.native_value, 88)

        bri_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["cluster_brightness_level"])
        self.coordinator.can_states["0x1ab"] = [0x00, 0x00, 0x00, 0x00, 0x00, (14 << 3) | 0x05, 0x00, 0x00]
        self.assertEqual(bri_sensor.native_value, 14)

        # 6. Passive I-CAN HV Current (0x2FC D1-D2 int16 LE * 0.1 A) & HV Power (0x237 V * 0x2FC A / 1000)
        hv_a = CanDoSensorEntity(self.coordinator, self.commands_by_id["bms_hv_current"])
        hv_kw = CanDoSensorEntity(self.coordinator, self.commands_by_id["bms_hv_power_kw"])
        # -150.0 A (raw -1500 = 0xFA24 LE -> 0x24, 0xFA) @ 700.0 V (raw 7000 = 0x1B58 LE -> 0x58, 0x1B) = -105.0 kW
        self.coordinator.can_states["0x2fc"] = [0x24, 0xFA, 0x00, 0x00, 0x00, 0x00, 0x86, 0xA0]
        self.coordinator.can_states["0x237"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x58, 0x1B, 0x00]
        self.assertEqual(hv_a.native_value, -150.0)
        self.assertEqual(hv_kw.native_value, -105.0)

    def test_multi_door_and_word_boundary_binary_sensors(self):
        """Any open door on 0x411 must keep doors_status ON, and ready/unbuckled/illuminated labels work."""
        doors_bs = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["doors_status"])

        # Driver door closed (D4=0x00), Passenger door open (D5=0x04)
        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]
        self.assertTrue(doors_bs.is_on)

        # Driver door closed (D4=0x00), Rear Left door open (D7=0x10)
        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00]
        self.assertTrue(doors_bs.is_on)

        # All doors closed
        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertFalse(doors_bs.is_on)

        # Ready / Unbuckled / Illuminated direct & CAN option matching
        car_ready = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["car_ready_state"])
        self.coordinator.can_states["car_ready_state"] = "Vehicle Ready"
        self.assertTrue(car_ready.is_on)
        self.coordinator.can_states["car_ready_state"] = "Vehicle Awake Not Ready"
        self.assertFalse(car_ready.is_on)

        ev_ready = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["ev_system_ready"])
        self.coordinator.can_states["ev_system_ready"] = "EV Ready (Drive Mode)"
        self.assertTrue(ev_ready.is_on)
        self.coordinator.can_states["ev_system_ready"] = "EV Not Ready (Standby/Off)"
        self.assertFalse(ev_ready.is_on)

        self.coordinator.can_states.pop("0x411", None)
        seatbelts = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["seatbelts_status"])
        self.coordinator.can_states["seatbelts_status"] = "Driver Unbuckled"
        self.assertTrue(seatbelts.is_on)
        self.coordinator.can_states["seatbelts_status"] = "Driver Buckled"
        self.assertFalse(seatbelts.is_on)

        mlu_status = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["mlu_ambient_light_status"])
        self.coordinator.can_states["mlu_ambient_light_status"] = "Illuminated"
        self.assertTrue(mlu_status.is_on)
        self.coordinator.can_states["mlu_ambient_light_status"] = "Off"
        self.assertFalse(mlu_status.is_on)

    def test_event_entity_fires_all_non_idle_options(self):
        """Multi-option event entities must fire rising-edge events for all options and ignore Idle."""
        # 1. sw_volume (Volume Up = opt 0, Volume Down = opt 1)
        vol_cmd = self.commands_by_id["sw_volume"]
        vol_ev = CanDoEventEntity(self.coordinator, vol_cmd)
        vol_down_opt = next(o for o in vol_cmd["options"] if "down" in o["label"].lower())
        vol_down_match = vol_down_opt["match"]
        # Build matching 8-byte payload for Volume Down on 0x448
        frame = [0] * 8
        for k, v in vol_down_match.items():
            frame[int(k[1:]) - 1] = int(v, 16)
        self.coordinator.can_states["0x448"] = frame
        vol_ev._handle_can_update()
        self.assertEqual(len(getattr(vol_ev, "triggered_events", [])), 1)
        self.assertEqual(vol_ev.triggered_events[0], ("press", {"option": vol_down_opt["label"]}))

        # Repeated identical frame must not re-fire
        vol_ev._handle_can_update()
        self.assertEqual(len(vol_ev.triggered_events), 1)

        # 2. sw_seek (Seek / Skip Up on 0x448 D5:0x03, Seek / Skip Down on D4:0x0C)
        seek_cmd = self.commands_by_id["sw_seek"]
        seek_ev = CanDoEventEntity(self.coordinator, seek_cmd)
        up_seek_opt = next(o for o in seek_cmd["options"] if "up" in o["label"].lower())
        s_frame = [0] * 8
        for k, v in up_seek_opt["match"].items():
            s_frame[int(k[1:]) - 1] = int(v, 16)
        self.coordinator.can_states["0x448"] = s_frame
        seek_ev._handle_can_update()
        self.assertEqual(seek_ev.triggered_events, [("press", {"option": up_seek_opt["label"]})])

        # 3. cluster_brightness (Idle = opt 0, Brightness Up (+) = opt 1)
        bri_cmd = self.commands_by_id["cluster_brightness"]
        bri_ev = CanDoEventEntity(self.coordinator, bri_cmd)
        idle_opt = next(o for o in bri_cmd["options"] if o["label"] == "Idle")
        up_opt = next(o for o in bri_cmd["options"] if "up" in o["label"].lower())

        idle_frame = [0] * 8
        for k, v in idle_opt["match"].items():
            idle_frame[int(k[1:]) - 1] = int(v, 16)
        self.coordinator.can_states["0x474"] = idle_frame
        bri_ev._handle_can_update()
        self.assertEqual(getattr(bri_ev, "triggered_events", []), [])

        up_frame = [0] * 8
        for k, v in up_opt["match"].items():
            up_frame[int(k[1:]) - 1] = int(v, 16)
        self.coordinator.can_states["0x474"] = up_frame
        bri_ev._handle_can_update()
        self.assertEqual(bri_ev.triggered_events, [("press", {"option": up_opt["label"]})])

    def test_outdoor_temperature_0x31c_and_fallbacks(self):
        """Verify 0x31C primary outdoor temp, 0x227/0x226 fallbacks, and 0xFF 419°F suppression."""
        out_cmd = resolve_variant(self.commands_by_id["outdoor_temperature"], "kia_ev6")
        self.assertEqual(out_cmd["network"]["state_can_id"], "0x31C")
        self.assertIn("0x31c", get_monitored_can_ids("kia_ev6"))

        # 1. Real US EV6 0x226 (D4=0xFF) must return None (NOT 215°C / 419°F) and no Warm threshold
        sensor = CanDoSensorEntity(self.coordinator, out_cmd)
        self.coordinator.can_states["0x226"] = [0x06, 0xDD, 0x71, 0xFF, 0x62, 0x20, 0x08, 0x42]
        self.assertIsNone(sensor.native_value)
        self.assertNotIn("threshold", sensor.extra_state_attributes)

        # 2. Real EV6 0x31C (D1=0x79 -> 19.5°C) + F-mode climate entity (67.1°F)
        self.hass.config.units.temperature_unit = ha_const.UnitOfTemperature.FAHRENHEIT
        climate_ent = CanDoClimateEntity(
            self.coordinator, resolve_variant(self.commands_by_id["climate_driver_temp"], "kia_ev6"), self.hass
        )
        self.coordinator.can_states["0x31c"] = [0x79, 0x7A, 0xFF, 0x00, 0x00, 0x5C, 0x09, 0x00]
        sensor._handle_can_update()
        self.assertEqual(sensor.native_value, 19.5)
        self.assertEqual(sensor.extra_state_attributes.get("threshold"), "Comfortable (15-25°C / 59-77°F)")
        self.assertEqual(climate_ent.current_temperature, 67.1)

        # Invalid sentinel 0x00 / 0xFF on 0x31C preserves last valid value on cached sensor, None on fresh sensor
        self.coordinator.can_states["0x31c"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(sensor.native_value, 19.5)
        fresh_sensor = CanDoSensorEntity(self.coordinator, out_cmd)
        self.assertIsNone(fresh_sensor.native_value)
        self.coordinator.can_states["0x31c"] = [0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertIsNone(fresh_sensor.native_value)

        # 3. 0x227 US °F fallback when 0x31C absent (67°F = 19.44°C), IGN-OFF 0xFF rejected
        self.coordinator.can_states.pop("0x31c", None)
        self.coordinator.can_states["0x227"] = [0x02, 0x4A, 0xE0, 0x0C, 0x00, 0xF1, 0x5F, 0x03]
        self.assertEqual(fresh_sensor.native_value, 19.4)
        self.assertEqual(climate_ent.current_temperature, 67.0)

        self.coordinator.can_states["0x227"] = [0x02, 0xA9, 0x79, 0x0D, 0x00, 0xF0, 0xFF, 0x07]
        self.assertIsNone(fresh_sensor.native_value)

        # 4. 0x226 Metric fallback when 0x31C and 0x227 are absent/invalid (0x3C -> 20.0°C)
        self.coordinator.can_states.pop("0x227", None)
        self.coordinator.can_states["0x226"] = [0x00, 0x00, 0x00, 0x3C, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(fresh_sensor.native_value, 20.0)

        # 5. 0x31C takes precedence over both 0x227 and 0x226
        self.coordinator.can_states["0x227"] = [0x02, 0x4A, 0xE0, 0x0C, 0x00, 0xF1, 0x5F, 0x03]
        self.coordinator.can_states["0x31c"] = [0x8A, 0x84, 0xFF, 0x01, 0x02, 0x60, 0x32, 0x00]
        self.assertEqual(fresh_sensor.native_value, 28.0)

        # 6. 0x31C is in firmware s_default_monitored_ids
        mqtt_mgr_path = Path(__file__).resolve().parent.parent / "firmware" / "main" / "net" / "mqtt_mgr.cpp"
        mqtt_mgr_src = mqtt_mgr_path.read_text(encoding="utf-8")
        self.assertIn("0x31C", mqtt_mgr_src)

    def test_sensor_ha_metadata_and_discrete_options(self):
        """Verify sensor.py honors ha_metadata, supports min/bar, and omits numeric metadata on discrete text options."""
        # 1. vehicle_odometer: honors ha_metadata (distance / total_increasing / mi) and converts 0x227 km -> mi
        odo_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["vehicle_odometer"])
        self.assertEqual(odo_sensor._attr_device_class, SensorDeviceClass.DISTANCE)
        self.assertEqual(odo_sensor._attr_state_class, SensorStateClass.TOTAL_INCREASING)
        self.assertEqual(odo_sensor._attr_native_unit_of_measurement, ha_const.UnitOfLength.MILES)
        # Raw 871417 (0x0D4BF9) = 87141.7 km = 54147.3 mi
        self.coordinator.can_states["0x227"] = [0x9F, 0xF9, 0x4B, 0x0D, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(odo_sensor.native_value, 54147.3)

        # 2. v2l_discharge_remaining_time & remaining_charge_time_ac: DURATION + min (NOT BATTERY / %)
        v2l_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["v2l_discharge_remaining_time"])
        self.assertEqual(v2l_sensor._attr_device_class, SensorDeviceClass.DURATION)
        self.assertEqual(v2l_sensor._attr_state_class, SensorStateClass.MEASUREMENT)
        self.assertEqual(v2l_sensor._attr_native_unit_of_measurement, "min")

        ac_time_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["remaining_charge_time_ac"])
        self.assertEqual(ac_time_sensor._attr_device_class, SensorDeviceClass.DURATION)
        self.assertEqual(ac_time_sensor._attr_native_unit_of_measurement, "min")

        # 3. aux_12v_battery_soc: ha_metadata device_class == battery + % (NOT overwritten by 12V voltage)
        soc12_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["aux_12v_battery_soc"])
        self.assertEqual(soc12_sensor._attr_device_class, SensorDeviceClass.BATTERY)
        self.assertEqual(soc12_sensor._attr_state_class, SensorStateClass.MEASUREMENT)
        self.assertEqual(soc12_sensor._attr_native_unit_of_measurement, "%")

        # 4. hv_battery_temperatures: discrete text options -> NO numeric device_class/state_class/unit
        hv_temp_sensor = CanDoSensorEntity(self.coordinator, self.commands_by_id["hv_battery_temperatures"])
        self.assertFalse(hasattr(hv_temp_sensor, "_attr_device_class"))
        self.assertFalse(hasattr(hv_temp_sensor, "_attr_state_class"))
        self.assertFalse(hasattr(hv_temp_sensor, "_attr_native_unit_of_measurement"))
        self.coordinator.can_states["hv_battery_temperatures"] = "Cold Battery (Min Temp < 15C / 59F)"
        self.assertEqual(hv_temp_sensor.native_value, "Cold Battery (Min Temp < 15C / 59F)")

        # 5. battery_preconditioning_state, climate_fan_speed_level & rcca_rear_radar_warning_left: discrete text options
        for discrete_id in ("battery_preconditioning_state", "climate_fan_speed_level", "rcca_rear_radar_warning_left"):
            ent = CanDoSensorEntity(self.coordinator, self.commands_by_id[discrete_id])
            self.assertFalse(hasattr(ent, "_attr_state_class"), f"{discrete_id} must not set state_class")
            self.assertFalse(hasattr(ent, "_attr_native_unit_of_measurement"), f"{discrete_id} must not set unit")

    def test_network_state_mask_fallback_entities(self):
        """Verify HA sensor and binary_sensor entities honor network.state_mask fallback when option.mask is absent."""
        # PDW front_left (D6 & 0x07) and front_center (D6 & 0x38) sharing byte D6 with upper noise bits
        front_left = CanDoSensorEntity(self.coordinator, self.commands_by_id["pdw_sensor_front_left"])
        front_center = CanDoSensorEntity(self.coordinator, self.commands_by_id["pdw_sensor_front_center"])
        rear_center = CanDoSensorEntity(self.coordinator, self.commands_by_id["pdw_sensor_rear_center"])
        # D6 = 0xDA: 0xC0 noise | 0x18 front_center Zone 3 | 0x02 front_left Zone 2; D8 = 0x0B: rear_center Zone 3 | rear_right Zone 1
        self.coordinator.can_states["0x166"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0xDA, 0x00, 0x0B]
        self.assertEqual(front_left.native_value, "Zone 2 (Medium / Yellow)")
        self.assertEqual(front_center.native_value, "Zone 3 (Close / Red)")
        self.assertEqual(rear_center.native_value, "Zone 3 (Close / Red)")

        # Trunk / Tailgate cover (0x3A6 D5 PTGM closed / opening / open / closing)
        trunk = CanDoCoverEntity(self.coordinator, self.commands_by_id["trunk"])
        self.coordinator.can_states["0x3a6"] = [0x93, 0xC1, 0x42, 0x10, 0x0C, 0x10, 0x00, 0x06]
        self.assertTrue(trunk.is_closed)
        self.assertFalse(trunk.is_opening)
        self.coordinator.can_states["0x3a6"] = [0xDD, 0x21, 0x41, 0x10, 0x4C, 0x10, 0x00, 0x06]
        self.assertFalse(trunk.is_closed)
        self.assertTrue(trunk.is_opening)
        self.coordinator.can_states["0x3a6"] = [0x78, 0x51, 0x42, 0x10, 0x34, 0x10, 0x00, 0x06]
        self.assertFalse(trunk.is_closed)
        self.assertFalse(trunk.is_opening)
        self.coordinator.can_states["0x3a6"] = [0x70, 0x91, 0x40, 0x10, 0x44, 0x10, 0x00, 0x06]
        self.assertTrue(trunk.is_closing)

        # RCCA Rear Corner Radar warnings left/right (0x1E6 D5 & 0x0C / 0x30) with noisy bits
        rcca_l = CanDoSensorEntity(self.coordinator, self.commands_by_id["rcca_rear_radar_warning_left"])
        rcca_r = CanDoSensorEntity(self.coordinator, self.commands_by_id["rcca_rear_radar_warning_right"])
        self.coordinator.can_states["0x1e6"] = [0x00, 0x00, 0x00, 0x00, 0xD3, 0x00, 0x00, 0x00]
        self.assertEqual(rcca_l.native_value, "Clear")
        self.assertEqual(rcca_r.native_value, "Warning Stage 1")

        # Smart Key FOB Battery Low binary_sensor (0x445 D4 & 0x03) with upper bits set
        fob_bat = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["smart_key_fob_battery"])
        self.coordinator.can_states["0x445"] = [0x00, 0x00, 0x00, 0xFD, 0x00, 0x00, 0x00, 0x00]
        self.assertFalse(fob_bat.is_on)
        self.coordinator.can_states["0x445"] = [0x00, 0x00, 0x00, 0xFE, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(fob_bat.is_on)

        # VCU EV System Ready (0x036 D4:0x30) & Remote Climate Running (0x444 D8:0x03)
        vcu_rdy = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["vcu_ev_ready_status"])
        self.coordinator.can_states["0x036"] = [0x00, 0x00, 0x00, 0xCF, 0x05, 0x00, 0x00, 0x00]
        self.assertFalse(vcu_rdy.is_on)
        self.coordinator.can_states["0x036"] = [0x00, 0x00, 0x00, 0xDF, 0x05, 0x00, 0x00, 0x00]
        self.assertTrue(vcu_rdy.is_on)

        rem_clim = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["remote_climate_state"])
        self.coordinator.can_states["0x444"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFC]
        self.assertFalse(rem_clim.is_on)
        self.coordinator.can_states["0x444"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFD]
        self.assertTrue(rem_clim.is_on)

    def test_seatbelt_occupancy_and_roa_entities(self):
        """Verify all 5 0x411 seatbelts, 0x48B/0x411/0x412/0x418 occupancy sensors, 0x20B ACU, and 0x4F1 ROA."""
        from custom_components.can_do.can_utils import build_action_steps

        # 1. All 5 seatbelts on 0x411 (ICU_02_200ms) — M-CAN & I-CAN, 2-bit masks
        belt_ids = (
            "seatbelts_status",
            "passenger_seatbelt_status",
            "rear_left_seatbelt_status",
            "rear_center_seatbelt_status",
            "rear_right_seatbelt_status",
        )
        belts = {cid: CanDoBinarySensorEntity(self.coordinator, self.commands_by_id[cid]) for cid in belt_ids}
        for cid in belt_ids:
            self.assertEqual(self.commands_by_id[cid]["network"]["rx_buses"], ["m_can", "i_can"])

        # Real US EV6 driving start frame: both front unbuckled (D5=0x00, D6=0x00), rear default buckled (D7=0x44, D8=0x04)
        self.coordinator.can_states["0x411"] = [0xCF, 0x51, 0x50, 0x50, 0x00, 0x00, 0x44, 0x04]
        self.assertTrue(belts["seatbelts_status"].is_on)            # Driver Unbuckled
        self.assertTrue(belts["passenger_seatbelt_status"].is_on)   # Passenger Unbuckled
        self.assertFalse(belts["rear_left_seatbelt_status"].is_on)  # Rear Left Buckled
        self.assertFalse(belts["rear_center_seatbelt_status"].is_on)
        self.assertFalse(belts["rear_right_seatbelt_status"].is_on)

        # Real US EV6 driving frame after driver buckles (D6=0x04)
        self.coordinator.can_states["0x411"] = [0x1F, 0x61, 0x50, 0x50, 0x00, 0x04, 0x44, 0x04]
        self.assertFalse(belts["seatbelts_status"].is_on)           # Driver Buckled
        self.assertTrue(belts["passenger_seatbelt_status"].is_on)   # Passenger Unbuckled

        # Rear seatbelts unbuckling individually (D7[7:6]=0, D7[3:2]=0, D8[3:2]=0)
        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x10, 0x04, 0x04, 0x04]
        self.assertTrue(belts["rear_left_seatbelt_status"].is_on)
        self.assertFalse(belts["rear_center_seatbelt_status"].is_on)
        self.assertFalse(belts["rear_right_seatbelt_status"].is_on)

        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x10, 0x04, 0x40, 0x00]
        self.assertFalse(belts["rear_left_seatbelt_status"].is_on)
        self.assertTrue(belts["rear_center_seatbelt_status"].is_on)
        self.assertTrue(belts["rear_right_seatbelt_status"].is_on)

        # 2-bit masks reject Error/Invalid (raw 3: D6=0x0C, D5=0x30) rather than matching Buckled
        drv_buckled_opt = self.commands_by_id["seatbelts_status"]["options"][0]
        pas_buckled_opt = self.commands_by_id["passenger_seatbelt_status"]["options"][0]
        from custom_components.can_do.can_utils import option_matches
        err_frame = [0x00, 0x00, 0x00, 0x00, 0x30, 0x0C, 0xCC, 0x0C]
        self.assertFalse(option_matches(err_frame, drv_buckled_opt, self.commands_by_id["seatbelts_status"]))
        self.assertFalse(option_matches(err_frame, pas_buckled_opt, self.commands_by_id["passenger_seatbelt_status"]))

        # 2. All 5 seat occupancy binary_sensors get OCCUPANCY device_class and Occupied/Unoccupied polarity
        self.coordinator.can_states.pop("0x411", None)
        occ_ids = (
            "passenger_ods_occupancy",
            "passenger_seat_occupancy",
            "driver_seat_occupancy",
            "rear_left_seat_occupancy",
            "rear_right_seat_occupancy",
        )
        occs = {cid: CanDoBinarySensorEntity(self.coordinator, self.commands_by_id[cid]) for cid in occ_ids}
        for cid, ent in occs.items():
            self.assertEqual(ent._attr_device_class, BinarySensorDeviceClass.OCCUPANCY, f"{cid} device_class")
            self.coordinator.can_states[cid] = "Occupied"
            self.assertTrue(ent.is_on, f"{cid} direct Occupied")
            self.coordinator.can_states[cid] = "Unoccupied"
            self.assertFalse(ent.is_on, f"{cid} direct Unoccupied")
            self.coordinator.can_states.pop(cid, None)

        # Real EV6 0x48B ODS payloads (D5=0x04 init, D5=0x01 empty, D5=0x02 occupied)
        self.coordinator.can_states["0x48b"] = [0x27, 0xB1, 0x00, 0xA5, 0x04, 0x00, 0x00, 0x00]
        self.assertFalse(occs["passenger_ods_occupancy"].is_on)
        self.coordinator.can_states["0x48b"] = [0xFD, 0x78, 0xD3, 0xA5, 0x01, 0x00, 0x00, 0x00]
        self.assertFalse(occs["passenger_ods_occupancy"].is_on)
        self.coordinator.can_states["0x48b"] = [0xF5, 0x6F, 0xCA, 0xA5, 0x02, 0x00, 0x00, 0x00]
        self.assertTrue(occs["passenger_ods_occupancy"].is_on)

        # 0x411 D6[7:6] Passenger Seat Occupancy (0x40 Occupied, 0x00 Unoccupied)
        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x44, 0x44, 0x04]
        self.assertTrue(occs["passenger_seat_occupancy"].is_on)
        self.coordinator.can_states["0x411"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x44, 0x04]
        self.assertFalse(occs["passenger_seat_occupancy"].is_on)

        # 0x412 D3[4:2] Driver Seat Occupancy (0x04 Occupied, 0x00 Unoccupied)
        self.coordinator.can_states["0x412"] = [0x0F, 0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]
        self.assertFalse(occs["driver_seat_occupancy"].is_on)
        self.coordinator.can_states["0x412"] = [0x0F, 0x10, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(occs["driver_seat_occupancy"].is_on)

        # 0x418 D3[3:2] & D3[5:4] Rear SBR Mats (also valid with 5-byte DLC)
        self.coordinator.can_states["0x418"] = [0x8F, 0x10, 0x04, 0x00, 0x10]
        self.assertTrue(occs["rear_left_seat_occupancy"].is_on)
        self.assertFalse(occs["rear_right_seat_occupancy"].is_on)
        self.coordinator.can_states["0x418"] = [0x8F, 0x10, 0x10, 0x00, 0x10]
        self.assertFalse(occs["rear_left_seat_occupancy"].is_on)
        self.assertTrue(occs["rear_right_seat_occupancy"].is_on)

        # 3. Direct ACU front buckles on 0x20B (I-CAN only)
        acu_drv_cmd = self.commands_by_id["acu_driver_seatbelt_status"]
        acu_pas_cmd = self.commands_by_id["acu_passenger_seatbelt_status"]
        self.assertEqual(acu_drv_cmd["network"]["rx_buses"], ["i_can"])
        self.assertEqual(acu_pas_cmd["network"]["rx_buses"], ["i_can"])
        acu_drv = CanDoBinarySensorEntity(self.coordinator, acu_drv_cmd)
        acu_pas = CanDoBinarySensorEntity(self.coordinator, acu_pas_cmd)
        # Real EV6 0x20B unbuckled frame
        self.coordinator.can_states["0x20b"] = [0xB1, 0xBF, 0xF4, 0x48, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(acu_drv.is_on)
        self.assertTrue(acu_pas.is_on)
        self.coordinator.can_states["0x20b"] = [0xB1, 0xBF, 0xF4, 0x48, 0x50, 0x00, 0x00, 0x00]
        self.assertFalse(acu_drv.is_on)
        self.assertFalse(acu_pas.is_on)

        # 4. Rear Occupant Alert Dismiss TX button on 0x4F1 (M-CAN)
        roa_cmd = self.commands_by_id["rear_occupant_alert_dismiss"]
        self.assertEqual(roa_cmd["ha_metadata"]["domain"], "button")
        self.assertEqual(roa_cmd["network"]["tx_buses"], ["m_can"])
        self.assertEqual(roa_cmd["network"]["action_can_id"], "0x4F1")
        steps = build_action_steps(roa_cmd, roa_cmd["options"][0])
        self.assertEqual(len(steps), 2)
        self.assertEqual(steps[0], {"payload": "00C8000000000000", "repeat": 5, "delay_ms": 100})
        self.assertEqual(steps[1], {"payload": "00C0000000000000", "repeat": 3, "delay_ms": 40})

    def test_vehicle_clock_0x4f0_and_day_of_week_0x4eb_decoders(self):
        """Verify grouped vehicle_time & vehicle_date sensors against live EV6 0x4F0/0x4EB captures and 0xFF sentinels."""
        time_ent = CanDoSensorEntity(self.coordinator, self.commands_by_id["vehicle_time"])
        date_ent = CanDoSensorEntity(self.coordinator, self.commands_by_id["vehicle_date"])

        # 1. Cold boot with MICOM standby/shutdown invalid 0xFF frame must NOT display "Invalid"
        self.coordinator.can_states["0x4f0"] = [0xFF, 0xFF, 0xFF, 0xFF, 0xFC, 0xFF, 0xFF, 0x03]
        self.assertIsNone(time_ent.native_value)
        self.assertIsNone(date_ent.native_value)
        cold_time_attrs = time_ent.extra_state_attributes
        cold_date_attrs = date_ent.extra_state_attributes
        self.assertFalse(cold_time_attrs["clock_signal_valid"])
        self.assertFalse(cold_date_attrs["date_signal_valid"])
        self.assertNotIn("Invalid", cold_time_attrs.values())
        self.assertNotIn("Invalid", cold_date_attrs.values())

        # 2. Live EV6 capture #1: 4A 0B 21 0F 70 1A 12 01 -> 2026-12-18 11:33:15 AM (GPS Auto-Time, GPS Available, 12h)
        #    Paired 0x4EB capture: 04 58 21 0F 80 00 00 00 -> Friday, 11:33:15, Ready/Valid
        self.coordinator.can_states["0x4f0"] = [0x4A, 0x0B, 0x21, 0x0F, 0x70, 0x1A, 0x12, 0x01]
        self.coordinator.can_states["0x4eb"] = [0x04, 0x58, 0x21, 0x0F, 0x80, 0x00, 0x00, 0x00]
        self.assertEqual(time_ent.native_value, "11:33 AM")
        self.assertEqual(date_ent.native_value, "2026-12-18")
        t_attrs = time_ent.extra_state_attributes
        self.assertEqual(t_attrs["hour"], 11)
        self.assertEqual(t_attrs["minute"], 33)
        self.assertEqual(t_attrs["time_24h"], "11:33")
        self.assertEqual(t_attrs["time_12h"], "11:33 AM")
        self.assertEqual(t_attrs["time_format"], "12-Hour")
        self.assertEqual(t_attrs["am_pm"], "AM")
        self.assertEqual(t_attrs["gps_time_sync"], "GPS Auto-Time")
        self.assertEqual(t_attrs["gps_clock_status"], "GPS Available")
        self.assertTrue(t_attrs["gps_available"])
        self.assertTrue(t_attrs["clock_signal_valid"])

        d_attrs = date_ent.extra_state_attributes
        self.assertEqual(d_attrs["year"], 2026)
        self.assertEqual(d_attrs["month"], 12)
        self.assertEqual(d_attrs["month_name"], "December")
        self.assertEqual(d_attrs["day"], 18)
        self.assertEqual(d_attrs["day_of_week"], "Friday")
        self.assertTrue(d_attrs["ev_schedule_time_valid"])
        self.assertEqual(d_attrs["ev_schedule_time"], "11:33")
        self.assertTrue(d_attrs["date_signal_valid"])
        time_ent._handle_can_update()
        date_ent._handle_can_update()

        # 3. Live EV6 capture #2: 4A 0F 24 01 70 1A 13 02 -> 2026-12-19 3:36 PM (calendar fallback -> Saturday without 0x4EB)
        self.coordinator.can_states.pop("0x4eb", None)
        self.coordinator.can_states["0x4f0"] = [0x4A, 0x0F, 0x24, 0x01, 0x70, 0x1A, 0x13, 0x02]
        self.assertEqual(time_ent.native_value, "3:36 PM")
        self.assertEqual(date_ent.native_value, "2026-12-19")
        t_attrs2 = time_ent.extra_state_attributes
        self.assertEqual(t_attrs2["hour"], 15)
        self.assertEqual(t_attrs2["minute"], 36)
        self.assertEqual(t_attrs2["time_24h"], "15:36")
        self.assertEqual(t_attrs2["am_pm"], "PM")
        d_attrs2 = date_ent.extra_state_attributes
        self.assertEqual(d_attrs2["day_of_week"], "Saturday")
        time_ent._handle_can_update()
        date_ent._handle_can_update()

        # 4. Parked / Head-Unit shutdown 0xFF frame must preserve last valid time, date, and GPS attributes (never "Invalid")
        self.coordinator.can_states["0x4f0"] = [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
        self.assertEqual(time_ent.native_value, "3:36 PM")
        self.assertEqual(date_ent.native_value, "2026-12-19")
        parked_t_attrs = time_ent.extra_state_attributes
        self.assertFalse(parked_t_attrs["clock_signal_valid"])
        self.assertEqual(parked_t_attrs["gps_time_sync"], "GPS Auto-Time")
        self.assertEqual(parked_t_attrs["gps_clock_status"], "GPS Available")
        self.assertEqual(parked_t_attrs["time_format"], "12-Hour")
        self.assertEqual(parked_t_attrs["am_pm"], "PM")
        self.assertNotIn("Invalid", parked_t_attrs.values())
        parked_d_attrs = date_ent.extra_state_attributes
        self.assertFalse(parked_d_attrs["date_signal_valid"])
        self.assertEqual(parked_d_attrs["day_of_week"], "Saturday")

        # 5. 24-Hour mode (0x80), GPS Unavailable (0x10), Manual (0x01) -> D1=0x91, Jan 1 2105 00:05
        self.coordinator.can_states["0x4f0"] = [0x91, 0x00, 0x05, 0x00, 0x84, 0x05, 0x01, 0x00]
        self.assertEqual(time_ent.native_value, "00:05")
        self.assertEqual(date_ent.native_value, "2105-01-01")
        t_24 = time_ent.extra_state_attributes
        self.assertEqual(t_24["time_format"], "24-Hour")
        self.assertEqual(t_24["gps_time_sync"], "Manual / User Time")
        self.assertEqual(t_24["gps_clock_status"], "GPS Unavailable")
        self.assertFalse(t_24["gps_available"])
        self.assertEqual(t_24["am_pm"], "24h / N/A")

        # 6. Verify all 7 non-sequential one-hot Day-of-Week bits on 0x4EB D1[6:0]
        expected_days = (
            (0x01, "Sunday"),
            (0x40, "Monday"),
            (0x20, "Tuesday"),
            (0x10, "Wednesday"),
            (0x08, "Thursday"),
            (0x04, "Friday"),
            (0x02, "Saturday"),
        )
        for bit_val, day_name in expected_days:
            self.coordinator.can_states["0x4eb"] = [bit_val | 0x80, 0x58, 0x21, 0x0F, 0x80, 0x00, 0x00, 0x00]
            self.assertEqual(date_ent.extra_state_attributes["day_of_week"], day_name)

        # 7. Fresh HA restart while parked (raw 0x4F0 is 0xFF, retained firmware direct state is valid)
        fresh_time = CanDoSensorEntity(self.coordinator, self.commands_by_id["vehicle_time"])
        fresh_date = CanDoSensorEntity(self.coordinator, self.commands_by_id["vehicle_date"])
        self.coordinator.can_states["0x4f0"] = [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
        self.coordinator.can_states["vehicle_time"] = "3:36 PM"
        self.coordinator.can_states["vehicle_date"] = "2026-12-19"
        self.assertEqual(fresh_time.native_value, "3:36 PM")
        self.assertEqual(fresh_date.native_value, "2026-12-19")

    def test_gen3_ev_telematics_ican_and_dual_bus_decoders(self):
        """Verify C-verified Gen3 EV Telematics I-CAN & dual-bus sensors, faults, and rx_buses."""
        # 1. Existing 0x167 / 0x382 / 0x383 entities must declare both m_can and i_can
        for eid in (
            "adas_prk_option_info",
            "climate_airflow_direction",
            "climate_ac_toggle",
            "climate_sync_toggle",
            "climate_auto_defrost",
            "climate_front_defrost",
            "climate_power",
        ):
            rx_buses = self.commands_by_id[eid]["network"]["rx_buses"]
            self.assertEqual(rx_buses, ["m_can", "i_can"], f"{eid} should have dual m_can/i_can rx_buses")

        # 2. Passive HV Battery SOH (0x057 D8, I-CAN only, max_valid=100)
        soh = CanDoSensorEntity(self.coordinator, self.commands_by_id["hv_battery_soh_passive"])
        self.assertEqual(self.commands_by_id["hv_battery_soh_passive"]["network"]["rx_buses"], ["i_can"])
        self.coordinator.can_states["0x057"] = [0, 0, 0, 0, 0, 0, 0, 98]
        self.assertEqual(soh.native_value, 98)
        soh._handle_can_update()
        # 0xFF invalid sentinel must preserve last valid value (98)
        self.coordinator.can_states["0x057"] = [0, 0, 0, 0, 0, 0, 0, 0xFF]
        self.assertEqual(soh.native_value, 98)

        # 3. HV Battery Energy Sum (0x25E D7..D8 LE * 0.1 kWh)
        energy = CanDoSensorEntity(self.coordinator, self.commands_by_id["hv_battery_energy_sum"])
        # 745 -> 74.5 kWh (0x02E9 -> D7=0xE9, D8=0x02)
        self.coordinator.can_states["0x25e"] = [0, 0, 0, 0, 0, 0, 0xE9, 0x02]
        self.assertEqual(energy.native_value, 74.5)

        # 4. OBC AC Charging Power (0x3B7 D4 * 0.1 kW)
        obc_pwr = CanDoSensorEntity(self.coordinator, self.commands_by_id["obc_ac_charging_power"])
        self.coordinator.can_states["0x3b7"] = [0, 0, 0, 108, 0, 0, 0, 0]
        self.assertEqual(obc_pwr.native_value, 10.8)

        # 5. EVSE Mains Power (0x33D 9-bit: (D7 << 1) | ((D6 >> 7) & 1), 511=invalid)
        evse_pwr = CanDoSensorEntity(self.coordinator, self.commands_by_id["evse_mains_power"])
        # Value = 351 = (175 << 1) | 1 -> D6=0x80, D7=175 (0xAF)
        self.coordinator.can_states["0x33d"] = [0, 0, 0, 0, 0, 0x80, 0xAF, 0]
        self.assertEqual(evse_pwr.native_value, 351)
        evse_pwr._handle_can_update()
        # Sentinel 511 (D6=0x80, D7=0xFF) preserves last valid value
        self.coordinator.can_states["0x33d"] = [0, 0, 0, 0, 0, 0x80, 0xFF, 0]
        self.assertEqual(evse_pwr.native_value, 351)

        # 6. Steering Wheel Angle (0x126 D4..D5 signed 16-bit LE * 0.1 deg) & Speed (D6 * 4 deg/s)
        sas_angle = CanDoSensorEntity(self.coordinator, self.commands_by_id["steering_wheel_angle"])
        sas_speed = CanDoSensorEntity(self.coordinator, self.commands_by_id["steering_wheel_speed"])
        # -125 raw -> -12.5 deg (0xFF83 LE -> D4=0x83, D5=0xFF), speed raw 10 -> 40 deg/s
        self.coordinator.can_states["0x126"] = [0, 0, 0, 0x83, 0xFF, 10, 0, 0]
        self.assertEqual(sas_angle.native_value, -12.5)
        self.assertEqual(sas_speed.native_value, 40)

        # 7. Longitudinal Acceleration (0x04C D5..D6 LE * 0.000127465 - 4.17677312 g)
        long_acc = CanDoSensorEntity(self.coordinator, self.commands_by_id["longitudinal_acceleration"])
        # Zero-g raw ~= 32768 (0x8000 -> D5=0x00, D6=0x80)
        self.coordinator.can_states["0x04c"] = [0, 0, 0, 0, 0x00, 0x80, 0, 0]
        self.assertAlmostEqual(long_acc.native_value, 0.0, places=2)

        # 8. VCMS Charging Alarm & Subcode (0x30D D8:0x0F / D8:0xF0 >> 4)
        vcms_alarm = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["vcms_charging_alarm"])
        vcms_sub = CanDoSensorEntity(self.coordinator, self.commands_by_id["vcms_charging_alarm_subcode"])
        self.coordinator.can_states["0x30d"] = [0, 0, 0, 0, 0, 0, 0, 0x00]
        self.assertFalse(vcms_alarm.is_on)
        self.assertEqual(vcms_sub.native_value, 0)
        self.coordinator.can_states["0x30d"] = [0, 0, 0, 0, 0, 0, 0, 0x52]
        self.assertTrue(vcms_alarm.is_on)
        self.assertEqual(vcms_sub.native_value, 5)

        # 9. Climate Temp Display Unit (0x382 D6:0x03 -> 0=C, 1=F)
        temp_unit = CanDoSensorEntity(self.coordinator, self.commands_by_id["climate_temp_display_unit"])
        self.coordinator.can_states["0x382"] = [0, 0, 0, 0, 0, 0x00, 0, 0]
        self.assertEqual(temp_unit.native_value, "Celsius (°C)")
        self.coordinator.can_states["0x382"] = [0, 0, 0, 0, 0, 0x01, 0, 0]
        self.assertEqual(temp_unit.native_value, "Fahrenheit (°F)")

        # 10. Representative I-CAN & dual-bus fault / status binary sensors
        mdps = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["mdps_warning_lamp"])
        self.coordinator.can_states["0x0eb"] = [0, 0, 0, 0x02, 0, 0, 0, 0]
        self.assertTrue(mdps.is_on)
        self.coordinator.can_states["0x0eb"] = [0, 0, 0, 0x00, 0, 0, 0, 0]
        self.assertFalse(mdps.is_on)

        spas = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["spas_parking_fault"])
        self.coordinator.can_states["0x167"] = [0, 0, 0, 0x18, 0, 0, 0, 0]
        self.assertTrue(spas.is_on)
        self.coordinator.can_states["0x167"] = [0, 0, 0, 0x04, 0, 0, 0, 0]
        self.assertFalse(spas.is_on)

        rspa = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["rspa_fault_status"])
        self.coordinator.can_states["0x16c"] = [0, 0, 0, 0, 0, 0, 0, 0x06]
        self.assertTrue(rspa.is_on)
        self.coordinator.can_states["0x16c"] = [0, 0, 0, 0, 0, 0, 0, 0x08]
        self.assertTrue(rspa.is_on)
        self.coordinator.can_states["0x16c"] = [0, 0, 0, 0, 0, 0, 0, 0x00]
        self.assertFalse(rspa.is_on)

        crash = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["airbag_crash_detected"])
        self.coordinator.can_states["0x010"] = [0, 0, 0, 0x01, 0, 0, 0, 0]
        self.assertTrue(crash.is_on)
        self.coordinator.can_states["0x010"] = [0, 0, 0, 0x00, 0, 0, 0, 0]
        self.assertFalse(crash.is_on)

        acu_dtc = CanDoBinarySensorEntity(self.coordinator, self.commands_by_id["acu_dtc_fault_status"])
        self.coordinator.can_states["0x20c"] = [0x01, 0, 0, 0, 0, 0, 0, 0]
        self.assertTrue(acu_dtc.is_on)
        self.coordinator.can_states["0x20c"] = [0x02, 0, 0, 0, 0, 0, 0, 0]
        self.assertFalse(acu_dtc.is_on)

    def test_svm_standby_sentinel_frames_do_not_spam_ha(self):
        """0x477 E0FFF00F0FFFFFFF and 0x476 0100000000000003 sleep pulses must be dropped."""
        svm_view = CanDoSensorEntity(self.coordinator, self.commands_by_id["svm_camera_view_status"])
        cam_btn = CanDoEventEntity(self.coordinator, self.commands_by_id["camera_btn"])

        view_writes = []
        svm_view.async_write_ha_state = lambda: view_writes.append(svm_view.native_value)
        btn_writes = []
        cam_btn.async_write_ha_state = lambda: btn_writes.append(True)

        self.coordinator.register_listener("0x477", svm_view._handle_can_update)
        self.coordinator.register_listener("0x476", cam_btn._handle_can_update)

        def _feed(cid: str, payload: str) -> None:
            msg = types.SimpleNamespace(
                topic=f"cando/{self.coordinator.device_id}/state/{cid}",
                payload=payload,
                retain=False,
            )
            self.coordinator._handle_can_state_message(msg)

        # Feed real awake frames first
        _feed("0x477", "4101200133110C04")
        _feed("0x476", "0100420000000003")
        self.assertEqual(len(view_writes), 1)
        self.assertEqual(len(btn_writes), 1)

        # Simulate repeated 1.6s standby sentinel cycles while charging/parked
        for _ in range(5):
            _feed("0x476", "0100000000000003")
            _feed("0x477", "E0FFF00F0FFFFFFF")
            _feed("0x476", "0100420000000003")
            _feed("0x477", "4101200133110C04")

        # Zero extra HA state writes or fake button presses
        self.assertEqual(len(view_writes), 1)
        self.assertEqual(len(btn_writes), 1)


if __name__ == "__main__":
    unittest.main()
