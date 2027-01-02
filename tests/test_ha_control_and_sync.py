"""Regression tests for Home Assistant coordinator telemetry sync and entity command dispatch."""

import asyncio
import importlib.machinery
import importlib.util
import json
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, call, patch


def _ensure_mod(name: str) -> types.ModuleType:
    mod = sys.modules.get(name)
    if mod is None:
        mod = types.ModuleType(name)
        mod.__path__ = []
        sys.modules[name] = mod
    return mod


can_do_dir = Path(__file__).resolve().parent.parent / "custom_components" / "can_do"
_ensure_mod("custom_components")
if "custom_components.can_do" not in sys.modules:
    pkg = types.ModuleType("custom_components.can_do")
    pkg.__path__ = [str(can_do_dir)]
    pkg.__file__ = str(can_do_dir / "__init__.py")
    sys.modules["custom_components.can_do"] = pkg

_ensure_mod("homeassistant")
ha_core = _ensure_mod("homeassistant.core")
if not hasattr(ha_core, "HomeAssistant"):
    ha_core.HomeAssistant = MagicMock
if not hasattr(ha_core, "callback"):
    ha_core.callback = lambda f: f

_ensure_mod("homeassistant.components")
ha_mqtt = _ensure_mod("homeassistant.components.mqtt")
if not hasattr(ha_mqtt, "ReceiveMessage"):
    ha_mqtt.ReceiveMessage = MagicMock
if not hasattr(ha_mqtt, "async_publish"):
    ha_mqtt.async_publish = AsyncMock()
if not hasattr(ha_mqtt, "async_subscribe"):
    ha_mqtt.async_subscribe = AsyncMock(return_value=lambda: None)

ha_const = _ensure_mod("homeassistant.const")
if not hasattr(ha_const, "PERCENTAGE"):
    ha_const.PERCENTAGE = "%"
if not hasattr(ha_const, "UnitOfElectricCurrent"):
    ha_const.UnitOfElectricCurrent = MagicMock()
    ha_const.UnitOfElectricCurrent.AMPERE = "A"
if not hasattr(ha_const, "UnitOfElectricPotential"):
    ha_const.UnitOfElectricPotential = MagicMock()
    ha_const.UnitOfElectricPotential.VOLT = "V"
    ha_const.UnitOfElectricPotential.MILLIVOLT = "mV"
if not hasattr(ha_const, "UnitOfLength"):
    ha_const.UnitOfLength = MagicMock()
    ha_const.UnitOfLength.KILOMETERS = "km"
    ha_const.UnitOfLength.MILES = "mi"
if not hasattr(ha_const, "UnitOfPower"):
    ha_const.UnitOfPower = MagicMock()
    ha_const.UnitOfPower.KILO_WATT = "kW"
    ha_const.UnitOfPower.WATT = "W"
if not hasattr(ha_const, "UnitOfSpeed"):
    ha_const.UnitOfSpeed = MagicMock()
    ha_const.UnitOfSpeed.KILOMETERS_PER_HOUR = "km/h"
    ha_const.UnitOfSpeed.MILES_PER_HOUR = "mph"
if not hasattr(ha_const, "UnitOfTemperature"):
    ha_const.UnitOfTemperature = MagicMock()
    ha_const.UnitOfTemperature.CELSIUS = "°C"
    ha_const.UnitOfTemperature.FAHRENHEIT = "°F"

ha_cfg = _ensure_mod("homeassistant.config_entries")
if not hasattr(ha_cfg, "ConfigEntry"):
    ha_cfg.ConfigEntry = MagicMock

_ensure_mod("homeassistant.helpers")
ha_entity = _ensure_mod("homeassistant.helpers.entity")
if not hasattr(ha_entity, "Entity"):
    class Entity:
        def __init__(self, *args, **kwargs):
            pass

        async def async_added_to_hass(self):
            pass

        async def async_will_remove_from_hass(self):
            pass

        def async_write_ha_state(self):
            pass

    ha_entity.Entity = Entity

ha_device = _ensure_mod("homeassistant.helpers.device_registry")
if not hasattr(ha_device, "DeviceInfo"):
    ha_device.DeviceInfo = MagicMock
if not hasattr(ha_device, "async_get"):
    ha_device.async_get = MagicMock(return_value=MagicMock())

ha_plat = _ensure_mod("homeassistant.helpers.entity_platform")
if not hasattr(ha_plat, "AddEntitiesCallback"):
    ha_plat.AddEntitiesCallback = MagicMock

# Platform-specific stubs
ha_climate = _ensure_mod("homeassistant.components.climate")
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

ha_light = _ensure_mod("homeassistant.components.light")
if not hasattr(ha_light, "LightEntity"):
    class LightEntity:
        pass

    class ColorMode:
        RGB = "rgb"

    class LightEntityFeature:
        EFFECT = 4

    ha_light.ATTR_BRIGHTNESS = "brightness"
    ha_light.ATTR_EFFECT = "effect"
    ha_light.ATTR_RGB_COLOR = "rgb_color"
    ha_light.ColorMode = ColorMode
    ha_light.LightEntity = LightEntity
    ha_light.LightEntityFeature = LightEntityFeature

ha_select = _ensure_mod("homeassistant.components.select")
if not hasattr(ha_select, "SelectEntity"):
    class SelectEntity:
        @property
        def name(self):
            return getattr(self, "_attr_name", "")

        @property
        def options(self):
            return getattr(self, "_attr_options", [])

    ha_select.SelectEntity = SelectEntity

ha_lock = _ensure_mod("homeassistant.components.lock")
if not hasattr(ha_lock, "LockEntity"):
    class LockEntity:
        pass

    ha_lock.LockEntity = LockEntity

ha_cover = _ensure_mod("homeassistant.components.cover")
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
        OPEN_TILT = 16

    ha_cover.CoverDeviceClass = CoverDeviceClass
    ha_cover.CoverEntity = CoverEntity
    ha_cover.CoverEntityFeature = CoverEntityFeature

ha_button = _ensure_mod("homeassistant.components.button")
if not hasattr(ha_button, "ButtonEntity"):
    class ButtonEntity(ha_entity.Entity):
        @property
        def name(self):
            return getattr(self, "_attr_name", "")

    ha_button.ButtonEntity = ButtonEntity

ha_switch = _ensure_mod("homeassistant.components.switch")
if not hasattr(ha_switch, "SwitchEntity"):
    class SwitchEntity(ha_entity.Entity):
        pass

    ha_switch.SwitchEntity = SwitchEntity

ha_bs = _ensure_mod("homeassistant.components.binary_sensor")
if not hasattr(ha_bs, "BinarySensorEntity"):
    class BinarySensorEntity:
        pass

    class BinarySensorDeviceClass:
        DOOR = "door"
        OPENING = "opening"
        OCCUPANCY = "occupancy"
        LOCK = "lock"
        WINDOW = "window"
        PRESENCE = "presence"
        CONNECTIVITY = "connectivity"

    ha_bs.BinarySensorDeviceClass = BinarySensorDeviceClass
    ha_bs.BinarySensorEntity = BinarySensorEntity

ha_sensor = _ensure_mod("homeassistant.components.sensor")
if not hasattr(ha_sensor, "SensorEntity"):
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
        ENUM = "enum"

    class SensorStateClass:
        MEASUREMENT = "measurement"
        TOTAL = "total"
        TOTAL_INCREASING = "total_increasing"

    ha_sensor.SensorEntity = SensorEntity
    ha_sensor.SensorDeviceClass = SensorDeviceClass
    ha_sensor.SensorStateClass = SensorStateClass

ha_event = _ensure_mod("homeassistant.components.event")
if not hasattr(ha_event, "EventEntity"):
    class EventEntity:
        def _trigger_event(self, event_type, event_data=None):
            if not hasattr(self, "triggered_events"):
                self.triggered_events = []
            self.triggered_events.append((event_type, event_data))

    ha_event.EventEntity = EventEntity

ha_notify = _ensure_mod("homeassistant.components.notify")
if not hasattr(ha_notify, "NotifyEntity"):
    class NotifyEntity:
        pass

    ha_notify.NotifyEntity = NotifyEntity

ha_number = _ensure_mod("homeassistant.components.number")
if not hasattr(ha_number, "NumberEntity"):
    class NumberEntity:
        pass

    ha_number.NumberEntity = NumberEntity

ha_dt = _ensure_mod("homeassistant.components.device_tracker")
if not hasattr(ha_dt, "TrackerEntity"):
    class SourceType:
        GPS = "gps"
        BLUETOOTH = "bluetooth"
        BLUETOOTH_LE = "bluetooth_le"
        ROUTER = "router"

    class TrackerEntity:
        async def async_added_to_hass(self):
            return None

        async def async_will_remove_from_hass(self):
            return None

        def async_write_ha_state(self):
            return None

    ha_dt.SourceType = SourceType
    ha_dt.TrackerEntity = TrackerEntity

ha_dt_ce = _ensure_mod("homeassistant.components.device_tracker.config_entry")
if not hasattr(ha_dt_ce, "TrackerEntity"):
    ha_dt_ce.TrackerEntity = ha_dt.TrackerEntity

try:
    import yaml
except ImportError:
    yaml = None
import custom_components.can_do.catalog_loader as catalog_loader_mod
import custom_components.can_do.const as const_mod
from custom_components.can_do.binary_sensor import (
    CanDoBinarySensorEntity,
    CanDoBleBeaconPresenceSensor,
    CanDoBleDeviceConnectedSensor,
)
from custom_components.can_do.button import (
    CanDoAutomationButtonEntity,
    CanDoButtonEntity,
    async_setup_entry as button_async_setup_entry,
)
from custom_components.can_do.catalog_loader import get_vehicle_commands
from custom_components.can_do.climate import CanDoClimateEntity
from custom_components.can_do.coordinator import CanDoDataCoordinator
from custom_components.can_do.cover import CanDoCoverEntity
from custom_components.can_do.device_tracker import (
    CanDoDeviceTrackerEntity,
    async_setup_entry as device_tracker_async_setup_entry,
)
from custom_components.can_do.event import CanDoBleButtonEventEntity
from custom_components.can_do.light import CanDoLightEntity
from custom_components.can_do.lock import CanDoLockEntity
from custom_components.can_do.notify import (
    CanDoClusterMasterNotifyEntity,
    CanDoNotifyEntity,
    async_setup_entry as notify_async_setup_entry,
)
from custom_components.can_do.number import CanDoNumberEntity
from custom_components.can_do.select import CanDoSelectEntity
from custom_components.can_do.sensor import (
    CanDoBleBeaconRssiSensor,
    CanDoBleDeviceRssiSensor,
    CanDoBleLastButtonSensor,
    CanDoSensorEntity,
)
from custom_components.can_do.switch import (
    CanDoAutomationSwitchEntity,
    CanDoSwitchEntity,
    async_setup_entry as switch_async_setup_entry,
)


def _run(coro):
    return asyncio.run(coro)


class TestHaControlAndSync(unittest.TestCase):
    """Verify HA telemetry parsing, attribute updates, and command dispatch."""

    def setUp(self):
        self.hass = MagicMock()
        self.hass.config.units.temperature_unit = ha_const.UnitOfTemperature.CELSIUS
        self.coordinator = CanDoDataCoordinator(
            self.hass,
            {"device_id": "test_device", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        self.commands = {cmd["id"]: cmd for cmd in get_vehicle_commands("kia_ev6")}

    def test_coordinator_parses_non_hex_scalars_and_1char_labels(self):
        """Non-0x integer scalars and 1-char gear strings must never be dropped or turned into hex bytes."""
        # Two-digit decimal scalar on non-0x topic should become float 10.0, NOT [0x10]
        msg_bright = MagicMock()
        msg_bright.topic = "cando/test_device/state/ambient_light_brightness"
        msg_bright.payload = "10"
        self.coordinator._handle_can_state_message(msg_bright)
        self.assertEqual(self.coordinator.get_can_state("ambient_light_brightness"), 10.0)
        self.assertIsNone(self.coordinator.get_can_payload("ambient_light_brightness"))

        # Single-digit scalar "1" / "0" must not be dropped by len < 2 check
        msg_one = MagicMock()
        msg_one.topic = "cando/test_device/state/climate_driver_only_toggle"
        msg_one.payload = "1"
        self.coordinator._handle_can_state_message(msg_one)
        self.assertEqual(self.coordinator.get_can_state("climate_driver_only_toggle"), 1.0)

        # Single-char non-numeric gear string "P" / "D" must be preserved as str
        msg_gear = MagicMock()
        msg_gear.topic = "cando/test_device/state/gear_state"
        msg_gear.payload = "P"
        self.coordinator._handle_can_state_message(msg_gear)
        self.assertEqual(self.coordinator.get_can_state("gear_state"), "P")

        # Raw 0x CAN topic still parses hex byte array
        msg_can = MagicMock()
        msg_can.topic = "cando/test_device/state/0x418"
        msg_can.payload = "0000010000000000"
        self.coordinator._handle_can_state_message(msg_can)
        self.assertEqual(self.coordinator.get_can_payload("0x418"), [0, 0, 1, 0, 0, 0, 0, 0])

    def test_switch_and_binary_sensor_handle_numeric_scalars(self):
        """Switch and BinarySensor entities accept 1.0 / 0.0 scalars from coordinator."""
        sw = CanDoSwitchEntity(self.coordinator, self.commands["climate_driver_only_toggle"])
        self.coordinator.can_states["climate_driver_only_toggle"] = 1.0
        self.assertTrue(sw.is_on)
        self.coordinator.can_states["climate_driver_only_toggle"] = 0.0
        self.assertFalse(sw.is_on)

        bs_cmd = {
            "id": "test_bs",
            "category": "Body",
            "network": {"state_can_id": "0x411"},
            "ha_metadata": {"domain": "binary_sensor", "name": "Test BS"},
        }
        bs = CanDoBinarySensorEntity(self.coordinator, bs_cmd)
        self.coordinator.can_states["test_bs"] = 1.0
        self.assertTrue(bs.is_on)
        self.coordinator.can_states["test_bs"] = 0.0
        self.assertFalse(bs.is_on)

    def test_climate_attributes_snapshot_updates_and_0x4a0_release(self):
        """Climate decodes D5 0x541, D2 0x418, 0x49C, 0x465 D7, triggers write on attr changes, and sends 0xFF release."""
        climate_cmd = self.commands["climate_driver_temp"]
        ent = CanDoClimateEntity(self.coordinator, climate_cmd, self.hass)
        ent.async_write_ha_state = MagicMock()

        # Populate telemetry frames
        self.coordinator.can_states["0x414"] = [0x6D, 0xB0, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x01]  # D8[1:0] rear defrost on
        self.coordinator.can_states["0x418"] = [0x7E, 0x24, 0x00, 0x00, 0x14, 0x0C, 0x00, 0x00]  # D2[3:2] (0x04) heated wheel on (counter 0x20)
        self.coordinator.can_states["0x465"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00]  # D7 0x04 driver only on
        self.coordinator.can_states["0x49c"] = [0x4E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]  # Passenger Medium Heat
        self.coordinator.can_states["0x384"] = [0x00, 0x00, 0x00, 0x0A, 0x00, 0x00, 0x00, 0x00]  # DATC active flag

        attrs = ent.extra_state_attributes
        self.assertTrue(attrs["rear_defrost"])
        self.assertEqual(attrs["heated_steering_wheel"], "On")
        self.assertTrue(attrs["driver_only"])
        self.assertEqual(attrs["passenger_seat_comfort"], "Medium Heat")
        self.assertTrue(ent._is_hvac_active())

        # Snapshot comparison must detect attribute-only change (e.g. passenger seat changes while target_temp unchanged)
        ent._handle_can_update()
        self.assertEqual(ent.async_write_ha_state.call_count, 1)
        ent._handle_can_update()  # identical state+attrs -> no duplicate write
        self.assertEqual(ent.async_write_ha_state.call_count, 1)
        self.coordinator.can_states["0x49c"] = [0x46, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]  # High Heat
        ent._handle_can_update()
        self.assertEqual(ent.async_write_ha_state.call_count, 2)

        # async_set_temperature sends temp step + 0xFF release step with bus
        self.coordinator.async_send_action = AsyncMock()
        self.coordinator.async_send_remote_climate = AsyncMock()
        _run(ent.async_set_temperature(temperature=22.0))
        self.coordinator.async_send_action.assert_awaited_once()
        args, kwargs = self.coordinator.async_send_action.await_args
        self.assertEqual(args[0].lower(), "0x4a0")
        steps = args[2]
        self.assertEqual(len(steps), 2)
        self.assertEqual(steps[1]["payload"], "00FF000000000000")
        self.assertEqual(kwargs.get("bus"), 0)

    def test_live_verified_hvac_decoders_0x380_0x382_0x383_0x384(self):
        """Climate & switches decode live EV6 0x380 D4/D5 & D6/D7, 0x382, 0x383 (incl. inverted Auto Defrost), 0x384, 0x3B0, 0x3B1."""
        self.hass.config.units.temperature_unit = ha_const.UnitOfTemperature.FAHRENHEIT
        drv = CanDoClimateEntity(self.coordinator, self.commands["climate_driver_temp"], self.hass)
        pas = CanDoClimateEntity(self.coordinator, self.commands["climate_passenger_temp"], self.hass)

        # 0x380: D1-D3 CRC+counter, D4/D5 Driver (71F = 0x0F), D6/D7 Passenger (74F = 0x12)
        self.coordinator.can_states["0x380"] = [0xAB, 0xCD, 0x03, 0x0F, 0x0F, 0x12, 0x12, 0x00]
        self.assertEqual(drv.native_target_temperature, 71.0)
        self.assertEqual(pas.native_target_temperature, 74.0)

        # 0x382: D4=0x05 Defrost, D7=0x01 A/C On
        self.coordinator.can_states["0x382"] = [0x11, 0x22, 0x00, 0x05, 0x00, 0x04, 0x01, 0x00]
        # 0x383: D4=0x10 Sync On, D5=0x09 (Climate On 0x01 | Front Defrost 0x08), D6=0x00 (Auto Defrost On - inverted!)
        self.coordinator.can_states["0x383"] = [0x33, 0x44, 0x00, 0x10, 0x09, 0x00, 0x00, 0x00]
        # 0x384: D4=0x0A Auto, D5=0x11 (Driver Only 0x10 | Heat 0x01), D8=0x12 (Recirc 0x10 | Auto Low 0x02)
        self.coordinator.can_states["0x384"] = [0x55, 0x66, 0x00, 0x0A, 0x11, 0x00, 0x00, 0x12]
        # 0x3B0: D4=0x04 Smart Vent On; 0x3B1: D7=0x20 After-Blow On
        self.coordinator.can_states["0x3b0"] = [0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00]
        self.coordinator.can_states["0x3b1"] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20, 0x00]

        attrs = drv.extra_state_attributes
        self.assertEqual(attrs["airflow_direction"], "Windshield Defrost")
        self.assertTrue(attrs["air_recirculation"])
        self.assertTrue(attrs["ac_on"])
        self.assertTrue(attrs["heat_on"])
        self.assertTrue(attrs["sync_on"])
        self.assertTrue(attrs["front_defrost"])
        self.assertTrue(attrs["driver_only"])
        self.assertEqual(attrs["auto_mode"], "Auto Low")

        # Verify switches decode live RX properly (including inverted climate_auto_defrost)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_ac_toggle"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_heat_toggle"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_sync_toggle"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_recirc_on"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_front_defrost"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_power"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_smart_ventilation"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_auto_defrost"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_driver_only_toggle"]).is_on)
        self.assertTrue(CanDoSwitchEntity(self.coordinator, self.commands["climate_after_blow"]).is_on)

        # Flip inverted Auto Defrost to OFF (0x383 D6 & 0x0C == 0x04) & Recirc to Fresh (0x384 D8 & 0x30 == 0x20)
        self.coordinator.can_states["0x383"] = [0x33, 0x44, 0x00, 0x00, 0x02, 0x04, 0x00, 0x00]
        self.coordinator.can_states["0x384"] = [0x55, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21]
        self.assertFalse(CanDoSwitchEntity(self.coordinator, self.commands["climate_auto_defrost"]).is_on)
        self.assertFalse(CanDoSwitchEntity(self.coordinator, self.commands["climate_recirc_on"]).is_on)
        self.assertFalse(CanDoSwitchEntity(self.coordinator, self.commands["climate_power"]).is_on)
        self.assertFalse(CanDoSwitchEntity(self.coordinator, self.commands["climate_front_defrost"]).is_on)
        self.assertFalse(CanDoSwitchEntity(self.coordinator, self.commands["climate_driver_only_toggle"]).is_on)

    def test_light_single_color_dispatch_and_fallbacks(self):
        """Light entity must not double-blast raw 0x4AD when using async_send_entity_command, and reads direct entity fallbacks."""
        light_cmd = self.commands["ambient_light_colors"]
        ent = CanDoLightEntity(self.coordinator, light_cmd)
        ent.async_write_ha_state = MagicMock()

        # Direct entity fallbacks when 0x455 is unavailable
        self.coordinator.can_states["ambient_light_brightness"] = 7.0
        self.coordinator.can_states["ambient_light_colors"] = "Color 20: Pure Cyan"
        self.assertTrue(ent.is_on)
        self.assertEqual(ent.effect, "Color 20: Pure Cyan")
        self.assertEqual(ent.brightness, round((7 / 10.0) * 255))

        # Selecting color while ON dispatches only async_send_entity_command with resolved preset label
        self.coordinator.async_send_entity_command = AsyncMock()
        self.coordinator.async_send_action = AsyncMock()
        _run(ent.async_turn_on(rgb_color=(20, 250, 249)))
        self.coordinator.async_send_entity_command.assert_awaited_once_with(
            "ambient_light_colors", "Color 20: Pure Cyan"
        )
        self.coordinator.async_send_action.assert_not_awaited()

        # Bug 5: Picking Dreamy Purple RGB (107, 90, 149) resolves OEM theme label instead of raw RGB JSON
        self.coordinator.async_send_entity_command.reset_mock()
        _run(ent.async_turn_on(rgb_color=(107, 90, 149)))
        self.coordinator.async_send_entity_command.assert_awaited_once_with(
            "ambient_light_colors", "Dreamy Purple"
        )
        self.coordinator.async_send_action.assert_not_awaited()

        # Turning off stops animations + sets brightness to Off strictly via /set entity commands (never raw /tx)
        self.coordinator.async_send_entity_command.reset_mock()
        _run(ent.async_turn_off())
        self.assertEqual(
            self.coordinator.async_send_entity_command.await_args_list,
            [
                call("ambient_light_colors", "off"),
                call("ambient_light_brightness", "Off"),
            ],
        )
        self.coordinator.async_send_action.assert_not_awaited()

        # Bug 3: Turning on from OFF with effect dispatches color then restored brightness via entity commands
        self.coordinator.can_states["ambient_light_brightness"] = "Off"
        self.assertFalse(ent.is_on)
        self.coordinator.async_send_entity_command.reset_mock()
        _run(ent.async_turn_on(effect="Dreamy Purple"))
        self.assertEqual(
            self.coordinator.async_send_entity_command.await_args_list,
            [
                call("ambient_light_colors", "Dreamy Purple"),
                call("ambient_light_brightness", "Brightness Level 7"),
            ],
        )
        self.coordinator.async_send_action.assert_not_awaited()

        # Fresh light entity starting OFF with default brightness=255 restores Brightness Level 10 (Max)
        self.coordinator.set_optimistic_state("ambient_light_brightness", "Off")
        fresh_ent = CanDoLightEntity(self.coordinator, light_cmd)
        fresh_ent.async_write_ha_state = MagicMock()
        self.assertFalse(fresh_ent.is_on)
        self.coordinator.async_send_entity_command.reset_mock()
        _run(fresh_ent.async_turn_on(effect="Dreamy Purple"))
        self.assertEqual(
            self.coordinator.async_send_entity_command.await_args_list,
            [
                call("ambient_light_colors", "Dreamy Purple"),
                call("ambient_light_brightness", "Brightness Level 10 (Max)"),
            ],
        )
        self.coordinator.async_send_action.assert_not_awaited()

        # Explicit HA brightness=178 maps to Brightness Level 7 via entity command
        self.coordinator.async_send_entity_command.reset_mock()
        _run(ent.async_turn_on(brightness=178))
        self.coordinator.async_send_entity_command.assert_awaited_once_with(
            "ambient_light_brightness", "Brightness Level 7"
        )
        self.coordinator.async_send_action.assert_not_awaited()

    def test_optimistic_state_no_snapback_and_daytime_ambient_light(self):
        """Light, select, switch, and cover must not snap back to stale cached CAN frames on command."""
        # 1. Ambient light: stale 0x455=0x41 (Off) + 0x2DB D4=0x00 (Off)
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x455", payload="41006B6955590000", retain=False)
        )
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x2DB", payload="301A00000A0A0200", retain=False)
        )
        light_ent = CanDoLightEntity(self.coordinator, self.commands["ambient_light_colors"])
        light_ent.async_write_ha_state = MagicMock()
        self.assertFalse(light_ent.is_on)

        self.coordinator.async_send_entity_command = AsyncMock()
        _run(light_ent.async_turn_on())
        self.assertTrue(light_ent.is_on)

        # Duplicate identical 0x455 Off frame must NOT override newer optimistic ON
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x455", payload="41006B6955590000", retain=False)
        )
        self.assertTrue(light_ent.is_on)

        # Daytime driving: live 0x455 ON (0x4B) with 0x2DB D4=0x00 (headlights off) must still report ON
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x455", payload="4B006B6955590000", retain=False)
        )
        self.assertTrue(light_ent.is_on)

        # Live 0x455 transitioning back to OFF (0x41) overrides back to OFF
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x455", payload="41006B6955590000", retain=False)
        )
        self.assertFalse(light_ent.is_on)

        # 2. Select (Driver Seat Comfort): stale 0x496=0x16 (Off)
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x496", payload="1600000000000000", retain=False)
        )
        seat_ent = CanDoSelectEntity(self.coordinator, self.commands["drivers_seat_comfort"])
        seat_ent.async_write_ha_state = MagicMock()
        self.assertEqual(seat_ent.current_option, "Off")

        self.coordinator.async_send_action = AsyncMock()
        _run(seat_ent.async_select_option("Low Heat"))
        self.assertEqual(seat_ent.current_option, "Low Heat")

        # Newer live 0x496 frame (Medium Heat = 0x4E) takes precedence as ground truth
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x496", payload="4E00000000000000", retain=False)
        )
        self.assertEqual(seat_ent.current_option, "Medium Heat")

        # 3. Switch (Heated Steering Wheel): stale 0x418 Off
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x418", payload="17200000140C0000", retain=False)
        )
        wheel_ent = CanDoSwitchEntity(self.coordinator, self.commands["heated_steering_wheel_toggle"])
        wheel_ent.async_write_ha_state = MagicMock()
        self.assertFalse(wheel_ent.is_on)

        _run(wheel_ent.async_turn_on())
        self.assertTrue(wheel_ent.is_on)

        # Newer live 0x418 frame confirming ON (D2 & 0x04) keeps ON, then OFF reverts to OFF
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x418", payload="17240000140C0000", retain=False)
        )
        self.assertTrue(wheel_ent.is_on)
        self.coordinator._handle_can_state_message(
            MagicMock(topic="cando/test_device/state/0x418", payload="17200000140C0000", retain=False)
        )
        self.assertFalse(wheel_ent.is_on)

    def test_light_single_zone_effects_and_factory_themes(self):
        """Ambient light exposes 64 palette colors + 7 single-color factory themes + 7 single-zone animations (no dual-tone)."""
        light_cmd = self.commands["ambient_light_colors"]
        ent = CanDoLightEntity(self.coordinator, light_cmd)
        effects = getattr(ent, "effect_list", None) or ent._attr_effect_list

        self.assertEqual(len(effects), 78)
        for effect in effects:
            lower = effect.lower()
            self.assertNotIn("dual-tone", lower)
            self.assertNotIn("dual tone", lower)

        factory_themes = (
            "Blue Flight",
            "Peaceful Forest",
            "Dreamy Purple",
            "Violet Cloud",
            "Orange Delight",
            "Golden Insight",
            "Refreshing Sea",
        )
        for theme in factory_themes:
            self.assertIn(theme, effects)

        catalog_effects = light_cmd.get("effects", [])
        self.assertEqual(len(catalog_effects), 7)
        for eff in catalog_effects:
            self.assertIn(eff["label"], effects)

        # Verify 0x455 Dreamy Purple telemetry decodes accurately
        self.coordinator.can_states["0x455"] = [0x4B, 0x00, 0x6B, 0x69, 0x55, 0x59, 0x00, 0x00]
        self.assertEqual(ent.effect, "Dreamy Purple")
        self.assertEqual(ent.rgb_color, (107, 90, 149))

    def test_select_lock_cover_button_bus_and_fallbacks(self):
        """Verify 0x475 (M-CAN) passenger seat select + 0x78 mask, scalar match, bus forwarding, and button fallback."""
        pass_seat = CanDoSelectEntity(self.coordinator, self.commands["passengers_seat_comfort"])
        self.coordinator.can_states["0x475"] = [0x4E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(pass_seat.current_option, "Medium Heat")
        # Non-ventilated heated-only trim (option bits 0x01 instead of 0x06) also decodes via D1 & 0x78
        self.coordinator.can_states["0x475"] = [0x49]
        self.assertEqual(pass_seat.current_option, "Medium Heat")

        # Scalar match on select (e.g. "80" or 80.0 matching "80%")
        ac_limit_cmd = {
            "id": "ac_charge_limit",
            "category": "EV Charging",
            "network": {"state_can_id": "0x1F9", "action_can_id": "0x1F9"},
            "options": [{"label": "80%"}, {"label": "90%"}],
            "ha_metadata": {"domain": "select", "name": "AC Charge Limit"},
        }
        sel_limit = CanDoSelectEntity(self.coordinator, ac_limit_cmd)
        self.coordinator.can_states["ac_charge_limit"] = 80.0
        self.assertEqual(sel_limit.current_option, "80%")

        # Lock passes bus
        lock_cmd = next(c for c in self.commands.values() if c.get("ha_metadata", {}).get("domain") == "lock")
        lock_ent = CanDoLockEntity(self.coordinator, lock_cmd)
        self.coordinator.async_send_action = AsyncMock()
        _run(lock_ent.async_lock())
        self.coordinator.async_send_action.assert_awaited_once()
        self.assertEqual(self.coordinator.async_send_action.await_args.kwargs.get("bus"), lock_cmd["network"].get("bus"))

        # Cover passes bus
        cover_cmd = next(c for c in self.commands.values() if c.get("ha_metadata", {}).get("domain") == "cover")
        cover_ent = CanDoCoverEntity(self.coordinator, cover_cmd)
        self.coordinator.async_send_action.reset_mock()
        _run(cover_ent.async_open_cover())
        if self.coordinator.async_send_action.await_count:
            self.assertEqual(self.coordinator.async_send_action.await_args.kwargs.get("bus"), cover_cmd["network"].get("bus"))

        # Button fallback when steps are missing
        btn_cmd = {
            "id": "custom_edge_btn",
            "category": "Custom",
            "network": {"bus": 1, "action_can_id": "0x000"},
            "options": [{"label": "Trigger"}],
            "ha_metadata": {"domain": "button", "name": "Custom Btn"},
        }
        btn_ent = CanDoButtonEntity(self.coordinator, btn_cmd)
        self.coordinator.async_send_entity_command = AsyncMock()
        _run(btn_ent.async_press())
        self.coordinator.async_send_entity_command.assert_awaited_once_with("custom_edge_btn", "press")


def _load_init_module():
    """Load custom_components/can_do/__init__.py for service lifecycle tests."""
    name = "custom_components.can_do._init_under_test"
    loader = importlib.machinery.SourceFileLoader(name, str(can_do_dir / "__init__.py"))
    spec = importlib.machinery.ModuleSpec(name, loader)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestMultiDeviceIsolationAndLifecycle(unittest.TestCase):
    """Regression tests for multi-device isolation, LWT availability, and lifecycle cleanup."""

    def _make_hass(self):
        hass = MagicMock()
        hass.data = {}
        hass.bus = MagicMock()
        hass.async_create_task = asyncio.create_task
        hass.async_add_executor_job = AsyncMock(side_effect=lambda fn, *args: fn(*args))
        hass.config_entries = MagicMock()
        hass.config_entries.async_forward_entry_setups = AsyncMock()
        hass.config_entries.async_unload_platforms = AsyncMock(return_value=True)

        services_reg = {}

        def _reg(domain, name, handler, *args, **kwargs):
            services_reg[(domain, name)] = handler

        def _rem(domain, name):
            services_reg.pop((domain, name), None)

        hass.services = MagicMock()
        hass.services.async_register = MagicMock(side_effect=_reg)
        hass.services.async_remove = MagicMock(side_effect=_rem)
        hass._services_reg = services_reg
        return hass

    def test_base_topic_normalization_and_scoped_subscriptions(self):
        """Multi-segment base_topic normalizes, 'can-do' is concrete, and 'auto' defers subscribe_ids."""
        async def _scenario():
            hass = self._make_hass()
            coord_auto = CanDoDataCoordinator(
                hass,
                {"device_id": "auto", "vehicle_id": "kia_ev6", "base_topic": " /fleet/garages/cando/ "},
            )
            self.assertEqual(coord_auto.base_topic, "fleet/garages/cando")
            self.assertIsNone(coord_auto.active_device_id)

            coord_cando = CanDoDataCoordinator(
                hass,
                {"device_id": "can-do", "vehicle_id": "kia_ev6", "base_topic": "/fleet/garages/cando/"},
            )
            self.assertEqual(coord_cando.active_device_id, "can-do")

            with (
                patch("custom_components.can_do.coordinator.mqtt.async_subscribe", new_callable=AsyncMock) as mock_sub,
                patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock) as mock_pub,
            ):
                mock_sub.return_value = MagicMock()
                await coord_auto.async_start()
                auto_topics = [c.args[1] for c in mock_sub.await_args_list]
                self.assertEqual(
                    auto_topics,
                    [
                        "fleet/garages/cando/+/status",
                        "fleet/garages/cando/+/state/+",
                        "fleet/garages/cando/+/ble_button",
                        "fleet/garages/cando/+/ble_beacon",
                        "fleet/garages/cando/+/ble_device",
                        "fleet/garages/cando/+/active_ids",
                        "fleet/garages/cando/+/config/automations/state",
                    ],
                )
                mock_pub.assert_not_awaited()

                mock_sub.reset_mock()
                mock_pub.reset_mock()
                await coord_cando.async_start()
                cando_topics = [c.args[1] for c in mock_sub.await_args_list]
                self.assertEqual(
                    cando_topics,
                    [
                        "fleet/garages/cando/can-do/status",
                        "fleet/garages/cando/can-do/state/+",
                        "fleet/garages/cando/can-do/ble_button",
                        "fleet/garages/cando/can-do/ble_beacon",
                        "fleet/garages/cando/can-do/ble_device",
                        "fleet/garages/cando/can-do/active_ids",
                        "fleet/garages/cando/can-do/config/automations/state",
                    ],
                )
                mock_pub.assert_awaited_once()
                self.assertEqual(mock_pub.await_args.args[1], "fleet/garages/cando/can-do/subscribe_ids")

        _run(_scenario())

    def test_ble_device_isolation_and_multi_segment_topic_parsing(self):
        """BLE handlers bind on first seen device_id, reject cross-device messages, and publish subscribe_ids."""
        async def _scenario():
            hass = self._make_hass()
            coord = CanDoDataCoordinator(
                hass,
                {"device_id": "auto", "vehicle_id": "kia_ev6", "base_topic": "site/a/cando"},
            )
            with patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock) as mock_pub:
                # 1. Bare topic without payload device_id must not bind or process
                bare_no_id = MagicMock()
                bare_no_id.topic = "site/a/cando/ble_button"
                bare_no_id.payload = json.dumps({"button": "A", "action": "press"})
                coord._handle_ble_button_message(bare_no_id)
                self.assertIsNone(coord.active_device_id)
                self.assertIsNone(coord.last_ble_button)

                # 2. First scoped BLE button binds to dev1 and schedules subscribe_ids publish
                btn_dev1 = MagicMock()
                btn_dev1.topic = "site/a/cando/dev1/ble_button"
                btn_dev1.payload = json.dumps({"button": "1", "action": "press"})
                coord._handle_ble_button_message(btn_dev1)
                self.assertEqual(coord.active_device_id, "dev1")
                self.assertEqual(coord.last_ble_button["button"], "1")
                await asyncio.sleep(0)
                mock_pub.assert_awaited_once()
                self.assertEqual(mock_pub.await_args.args[1], "site/a/cando/dev1/subscribe_ids")

                # 3. Messages from dev2 (BLE, state, active_ids, status) are ignored
                bcn_dev2 = MagicMock()
                bcn_dev2.topic = "site/a/cando/dev2/ble_beacon"
                bcn_dev2.payload = json.dumps({"uuid": "u2", "rssi": -60})
                coord._handle_ble_beacon_message(bcn_dev2)
                self.assertIsNone(coord.last_ble_beacon)

                dev_dev2 = MagicMock()
                dev_dev2.topic = "site/a/cando/dev2/ble_device"
                dev_dev2.payload = json.dumps({"address": "AA:BB", "rssi": -55})
                coord._handle_ble_device_message(dev_dev2)
                self.assertIsNone(coord.last_ble_device)

                st_dev2 = MagicMock()
                st_dev2.topic = "site/a/cando/dev2/state/0x418"
                st_dev2.payload = "0102030405060708"
                st_dev2.retain = False
                coord._handle_can_state_message(st_dev2)
                self.assertIsNone(coord.get_can_payload("0x418"))

                act_dev2 = MagicMock()
                act_dev2.topic = "site/a/cando/dev2/active_ids"
                act_dev2.payload = '["0x123"]'
                coord._handle_active_ids_message(act_dev2)
                self.assertEqual(coord.active_can_ids, set())

                # 4. Mismatched topic vs payload device_id is ignored
                mismatch = MagicMock()
                mismatch.topic = "site/a/cando/dev1/ble_beacon"
                mismatch.payload = json.dumps({"device_id": "dev2", "uuid": "u-bad", "rssi": -70})
                coord._handle_ble_beacon_message(mismatch)
                self.assertIsNone(coord.last_ble_beacon)

                # 5. Matching dev1 BLE beacon & device & state work
                bcn_dev1 = MagicMock()
                bcn_dev1.topic = "site/a/cando/dev1/ble_beacon"
                bcn_dev1.payload = json.dumps({"uuid": "u1", "rssi": -50})
                coord._handle_ble_beacon_message(bcn_dev1)
                self.assertEqual(coord.last_ble_beacon["uuid"], "u1")

                dev_dev1 = MagicMock()
                dev_dev1.topic = "site/a/cando/dev1/ble_device"
                dev_dev1.payload = json.dumps({"address": "11:22", "rssi": -48})
                coord._handle_ble_device_message(dev_dev1)
                self.assertEqual(coord.last_ble_device["address"], "11:22")

        _run(_scenario())

    def test_retained_state_respects_offline_lwt_and_ble_availability(self):
        """Retained state/* frames do not override LWT offline, and all 6 BLE entities track coordinator.available."""
        hass = self._make_hass()
        coord = CanDoDataCoordinator(
            hass,
            {"device_id": "ev6", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        ble_entities = [
            CanDoBleButtonEventEntity(coord),
            CanDoBleLastButtonSensor(coord),
            CanDoBleBeaconRssiSensor(coord),
            CanDoBleDeviceRssiSensor(coord),
            CanDoBleBeaconPresenceSensor(coord),
            CanDoBleDeviceConnectedSensor(coord),
        ]
        self.assertTrue(all(ent.available for ent in ble_entities))

        offline_msg = MagicMock()
        offline_msg.topic = "cando/ev6/status"
        offline_msg.payload = "offline"
        coord._handle_status_message(offline_msg)
        self.assertFalse(coord.available)
        self.assertTrue(all(not ent.available for ent in ble_entities))

        retained_state = MagicMock()
        retained_state.topic = "cando/ev6/state/0x418"
        retained_state.payload = "0000010000000000"
        retained_state.retain = True
        coord._handle_can_state_message(retained_state)
        self.assertEqual(coord.get_can_payload("0x418"), [0, 0, 1, 0, 0, 0, 0, 0])
        self.assertFalse(coord.available)
        self.assertTrue(all(not ent.available for ent in ble_entities))

        live_state = MagicMock()
        live_state.topic = "cando/ev6/state/0x418"
        live_state.payload = "0000020000000000"
        live_state.retain = False
        coord._handle_can_state_message(live_state)
        self.assertTrue(coord.available)
        self.assertTrue(all(ent.available for ent in ble_entities))

    def test_status_republish_dedup_task_cancel_and_start_rollback(self):
        """Only offline->online republishes subscribe_ids, async_stop cancels in-flight task, and start cleans up on error."""
        async def _scenario():
            hass = self._make_hass()
            coord = CanDoDataCoordinator(
                hass,
                {"device_id": "ev6", "vehicle_id": "kia_ev6", "base_topic": "cando"},
            )
            unsubs = [MagicMock(), MagicMock()]

            async def _sub_fail_on_third(*args, **kwargs):
                if len(coord._unsub_list) >= 2:
                    raise RuntimeError("broker disconnected")
                return unsubs[len(coord._unsub_list)]

            with patch("custom_components.can_do.coordinator.mqtt.async_subscribe", side_effect=_sub_fail_on_third):
                with self.assertRaises(RuntimeError):
                    await coord.async_start()
            self.assertEqual(coord._unsub_list, [])
            unsubs[0].assert_called_once()
            unsubs[1].assert_called_once()

            publish_gate = asyncio.Event()

            async def _slow_publish(*args, **kwargs):
                await publish_gate.wait()

            with (
                patch("custom_components.can_do.coordinator.mqtt.async_subscribe", new_callable=AsyncMock) as mock_sub,
                patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock) as mock_pub,
            ):
                mock_sub.return_value = MagicMock()
                await coord.async_start()
                self.assertEqual(mock_pub.await_count, 1)

                # Retained/initial online while already available does not republish
                online_msg = MagicMock()
                online_msg.topic = "cando/ev6/status"
                online_msg.payload = "online"
                coord._handle_status_message(online_msg)
                await asyncio.sleep(0)
                self.assertEqual(mock_pub.await_count, 1)

                # offline -> online transition republishes once via tracked task
                offline_msg = MagicMock()
                offline_msg.topic = "cando/ev6/status"
                offline_msg.payload = "offline"
                coord._handle_status_message(offline_msg)
                coord._handle_status_message(online_msg)
                self.assertIsNotNone(coord._pub_ids_task)
                await asyncio.sleep(0)
                self.assertEqual(mock_pub.await_count, 2)

            # In-flight publish task is cancelled cleanly on async_stop()
            with patch("custom_components.can_do.coordinator.mqtt.async_publish", side_effect=_slow_publish):
                coord._handle_status_message(offline_msg)
                coord._handle_status_message(online_msg)
                task = coord._pub_ids_task
                self.assertIsNotNone(task)
                self.assertFalse(task.done())
                await coord.async_stop()
                self.assertIsNone(coord._pub_ids_task)
                await asyncio.sleep(0)
                self.assertTrue(task.cancelled())

        _run(_scenario())

    def test_multi_entry_service_targeting_notify_and_unload_cleanup(self):
        """Domain services target by device_id, notify entity avoids hardcoded entity_id, and unload cleans up."""
        async def _scenario():
            init_mod = _load_init_module()
            hass = self._make_hass()

            entry1 = MagicMock()
            entry1.entry_id = "entry_1"
            entry1.data = {"device_id": "ev6_a", "vehicle_id": "kia_ev6", "base_topic": "cando"}
            entry1.options = {}

            entry2 = MagicMock()
            entry2.entry_id = "entry_2"
            entry2.data = {"device_id": "ev6_b", "vehicle_id": "kia_ev6", "base_topic": "cando"}
            entry2.options = {}

            with (
                patch("custom_components.can_do.coordinator.mqtt.async_subscribe", new_callable=AsyncMock) as mock_sub,
                patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock),
            ):
                mock_sub.return_value = MagicMock()
                self.assertTrue(await init_mod.async_setup_entry(hass, entry1))
                self.assertTrue(await init_mod.async_setup_entry(hass, entry2))

            coord1 = hass.data["can_do"]["entry_1"]
            coord2 = hass.data["can_do"]["entry_2"]

            # Master notify entity does not force notify.can_do, and notify.async_setup_entry registers no services
            master_ent = CanDoClusterMasterNotifyEntity(coord2)
            self.assertIsNone(getattr(master_ent, "entity_id", None))
            notify_hass = self._make_hass()
            notify_hass.data["can_do"] = {"entry_2": coord2}
            await notify_async_setup_entry(notify_hass, entry2, MagicMock())
            self.assertEqual(notify_hass._services_reg, {})

            # Domain services registered in __init__
            for svc in ("set_hud_nav", "clear_hud_nav", "set_audio_dsp", "start_remote_climate", "stop_remote_climate", "notify"):
                self.assertIn(("can_do", svc), hass._services_reg)

            coord1.async_send_notification = AsyncMock()
            coord2.async_send_notification = AsyncMock()
            coord1.async_send_hud_nav = AsyncMock()
            coord2.async_send_hud_nav = AsyncMock()

            # Targeted can_do.notify hits only ev6_b
            call_b = MagicMock()
            call_b.data = {"device_id": "ev6_b", "message": "Gate Open", "title": "Home", "level": "warning"}
            await hass._services_reg[("can_do", "notify")](call_b)
            coord1.async_send_notification.assert_not_awaited()
            coord2.async_send_notification.assert_awaited_once_with(
                "Home: Gate Open", level="warning", hold_ms=None, subtitle=None, style=None
            )

            # Untargeted can_do.notify broadcasts to both
            coord2.async_send_notification.reset_mock()
            call_all = MagicMock()
            call_all.data = {"message": "Hello"}
            await hass._services_reg[("can_do", "notify")](call_all)
            coord1.async_send_notification.assert_awaited_once()
            coord2.async_send_notification.assert_awaited_once()

            coord1.async_send_remote_climate = AsyncMock()
            coord2.async_send_remote_climate = AsyncMock()

            # Imperial Fahrenheit start_remote_climate converts °F -> °C and forwards rear_defrost + steering_heat
            call_rc_f = MagicMock()
            call_rc_f.data = {
                "device_id": "ev6_a",
                "temperature": 72,
                "defrost": True,
                "rear_defrost": True,
                "steering_heat": True,
                "duration_minutes": 20,
            }
            await hass._services_reg[("can_do", "start_remote_climate")](call_rc_f)
            coord1.async_send_remote_climate.assert_awaited_once_with(
                action="start",
                target_temp=22.2,
                defrost=True,
                rear_defrost=True,
                steering_heat=True,
                duration_sec=1200,
            )
            coord2.async_send_remote_climate.assert_not_awaited()

            # Metric Celsius and omitted temperature default cleanly
            coord1.async_send_remote_climate.reset_mock()
            call_rc_c = MagicMock()
            call_rc_c.data = {"device_id": "ev6_a", "temperature": 22.0}
            await hass._services_reg[("can_do", "start_remote_climate")](call_rc_c)
            coord1.async_send_remote_climate.assert_awaited_once_with(
                action="start",
                target_temp=22.0,
                defrost=False,
                rear_defrost=False,
                steering_heat=False,
                duration_sec=900,
            )

            coord1.async_send_remote_climate.reset_mock()
            call_rc_default = MagicMock()
            call_rc_default.data = {"device_id": "ev6_a"}
            await hass._services_reg[("can_do", "start_remote_climate")](call_rc_default)
            coord1.async_send_remote_climate.assert_awaited_once_with(
                action="start",
                target_temp=22.0,
                defrost=False,
                rear_defrost=False,
                steering_heat=False,
                duration_sec=900,
            )

            # Targeted set_hud_nav hits only ev6_a and forwards optional fields
            call_hud = MagicMock()
            call_hud.data = {
                "device_id": "ev6_a",
                "icon": 3,
                "distance": 200,
                "direction": 90,
                "lanes": 2,
                "lane_directions": [1, 3],
                "lane_recommended": [0, 1],
                "platform": "egmp",
                "ar_horizon": "auto",
                "unit": "imperial",
            }
            await hass._services_reg[("can_do", "set_hud_nav")](call_hud)
            coord1.async_send_hud_nav.assert_awaited_once_with(
                icon=3,
                distance_meters=200,
                bars=0,
                street=None,
                speed_limit_kph=0,
                camera_alert=False,
                camera_alert_type=None,
                overspeed_alarm=None,
                warning_zone=None,
                curve_warning=None,
                warn_distance=None,
                isla_flash_mode=None,
                direction=90,
                lanes=2,
                lane_directions=[1, 3],
                lane_recommended=[0, 1],
                platform="egmp",
                ar_horizon="auto",
                unit="imperial",
            )
            coord2.async_send_hud_nav.assert_not_awaited()

            # Unloading first entry preserves services; unloading last removes all domain services
            self.assertTrue(await init_mod.async_unload_entry(hass, entry1))
            self.assertIn(("can_do", "notify"), hass._services_reg)
            self.assertTrue(await init_mod.async_unload_entry(hass, entry2))
            self.assertEqual(hass._services_reg, {})

        _run(_scenario())

    def test_ble_contracts_multi_beacon_presence_and_json_errors(self):
        """Verify hold_Ns/hold_seconds, multi-beacon/device presence, rotating MACs, RSSI guards, and JSON error handling."""
        hass = self._make_hass()
        coord = CanDoDataCoordinator(
            hass,
            {"device_id": "ev6", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        btn_event_ent = CanDoBleButtonEventEntity(coord)
        btn_event_ent.async_write_ha_state = MagicMock()
        last_btn_ent = CanDoBleLastButtonSensor(coord)
        bcn_presence_ent = CanDoBleBeaconPresenceSensor(coord)
        bcn_rssi_ent = CanDoBleBeaconRssiSensor(coord)
        dev_conn_ent = CanDoBleDeviceConnectedSensor(coord)
        dev_rssi_ent = CanDoBleDeviceRssiSensor(coord)

        # 1. hold_Ns extraction, explicit hold_seconds precedence, and chord hold/release classification
        def _send_btn(payload_str: str):
            m = MagicMock()
            m.topic = "cando/ev6/ble_button"
            m.payload = payload_str
            coord._handle_ble_button_message(m)
            btn_event_ent._handle_ble_button()

        _send_btn(json.dumps({"button": "BTN_1", "action": "hold_3s", "address": "AA:11"}))
        self.assertEqual(coord.last_ble_button["hold_seconds"], 3)
        self.assertEqual(hass.bus.async_fire.call_args.args[0], "cando_ble_button_event")
        self.assertEqual(hass.bus.async_fire.call_args.args[1]["hold_seconds"], 3)
        self.assertEqual(btn_event_ent.triggered_events[-1][0], "hold")
        self.assertEqual(btn_event_ent.triggered_events[-1][1]["hold_seconds"], 3)
        self.assertEqual(last_btn_ent.extra_state_attributes["hold_seconds"], 3)

        # Chord hold_5s with explicit hold_seconds=7 must classify as "hold" (not "combo")
        _send_btn(json.dumps({"button": "BTN_1", "combo": "BTN_1+BTN_2", "action": "hold_5s", "hold_seconds": 7}))
        self.assertEqual(btn_event_ent.triggered_events[-1][0], "hold")
        self.assertEqual(btn_event_ent.triggered_events[-1][1]["hold_seconds"], 7)

        # Chord release must classify as "release" (not "combo")
        _send_btn(json.dumps({"button": "BTN_1", "combo": "BTN_1+BTN_2", "action": "release"}))
        self.assertEqual(btn_event_ent.triggered_events[-1][0], "release")
        self.assertEqual(btn_event_ent.triggered_events[-1][1]["hold_seconds"], 0)

        # Normal chord press classifies as "combo"
        _send_btn(json.dumps({"button": "BTN_1", "combo": "BTN_1+BTN_2", "action": "press"}))
        self.assertEqual(btn_event_ent.triggered_events[-1][0], "combo")

        # 2. Malformed JSON payloads starting with '{' or '[' are rejected, while plain strings still work
        prev_btn = coord.last_ble_button
        for bad_payload in ("{broken json", "[1, 2, 3"):
            bad_msg = MagicMock()
            bad_msg.topic = "cando/ev6/ble_button"
            bad_msg.payload = bad_payload
            coord._handle_ble_button_message(bad_msg)
            self.assertIs(coord.last_ble_button, prev_btn)

        _send_btn("PLAIN_BTN")
        self.assertEqual(coord.last_ble_button["button"], "PLAIN_BTN")
        self.assertEqual(coord.last_ble_button["action"], "press")
        self.assertEqual(coord.last_ble_button["hold_seconds"], 0)

        # Narrowed JSON except handling on active_ids, ble_beacon, ble_device, and ble_button
        for handler, topic, invalid_payloads in (
            (coord._handle_active_ids_message, "cando/ev6/active_ids", ("{not valid json", b"\xff")),
            (coord._handle_ble_beacon_message, "cando/ev6/ble_beacon", ("{not valid json", None, b"\xff")),
            (coord._handle_ble_device_message, "cando/ev6/ble_device", ("{not valid json", None, b"\xff")),
            (coord._handle_ble_button_message, "cando/ev6/ble_button", (None, b"\xff")),
        ):
            for bad_payload in invalid_payloads:
                bad = MagicMock()
                bad.topic = topic
                bad.payload = bad_payload
                handler(bad)
        self.assertEqual(coord.active_can_ids, set())
        self.assertIsNone(coord.last_ble_beacon)
        self.assertIsNone(coord.last_ble_device)
        self.assertEqual(coord.last_ble_button["button"], "PLAIN_BTN")

        # 3. Beacon is_present -> present, rotating MAC deduplication, multi-beacon presence, and exit RSSI
        def _send_bcn(payload_obj: dict):
            m = MagicMock()
            m.topic = "cando/ev6/ble_beacon"
            m.payload = json.dumps(payload_obj)
            coord._handle_ble_beacon_message(m)

        _send_bcn({
            "uuid": "UUID-A",
            "mac": "AA:BB:CC:00:00:01",
            "name": "Phone A",
            "event": "enter",
            "is_present": True,
            "rssi": -62,
            "major": 10,
            "minor": 20,
        })
        self.assertEqual(list(coord.ble_beacons.keys()), ["UUID-A"])
        self.assertTrue(coord.ble_beacons["UUID-A"]["present"])
        self.assertTrue(bcn_presence_ent.is_on)
        self.assertEqual(bcn_rssi_ent.native_value, -62)
        self.assertEqual(
            bcn_rssi_ent.extra_state_attributes,
            {"uuid": "UUID-A", "mac": "AA:BB:CC:00:00:01", "name": "Phone A", "major": 10, "minor": 20, "event": "enter", "present": True},
        )

        # Rotating MAC under same UUID does not grow ble_beacons dict
        _send_bcn({
            "uuid": "UUID-A",
            "mac": "AA:BB:CC:00:00:02",
            "name": "Phone A",
            "event": "proximity",
            "is_present": True,
            "rssi": -58,
            "major": 10,
            "minor": 20,
        })
        self.assertEqual(list(coord.ble_beacons.keys()), ["UUID-A"])

        # Second beacon enters then exits: presence stays True, exit RSSI becomes None
        _send_bcn({"uuid": "UUID-B", "mac": "BB:01", "event": "enter", "present": True, "rssi": -65})
        _send_bcn({"uuid": "UUID-B", "mac": "BB:01", "event": "exit", "is_present": False, "rssi": -95, "major": 1, "minor": 2})
        self.assertTrue(bcn_presence_ent.is_on)
        self.assertIsNone(bcn_rssi_ent.native_value)
        self.assertEqual(bcn_rssi_ent.extra_state_attributes["event"], "exit")
        self.assertFalse(bcn_rssi_ent.extra_state_attributes["present"])

        # Remaining beacon exits: presence becomes False
        _send_bcn({"uuid": "UUID-A", "mac": "AA:BB:CC:00:00:02", "event": "exit", "present": False, "rssi": -99})
        self.assertFalse(bcn_presence_ent.is_on)

        # Non-numeric RSSI is safely handled as None
        _send_bcn({"uuid": "UUID-A", "event": "proximity", "present": True, "rssi": "bad"})
        self.assertIsNone(bcn_rssi_ent.native_value)

        # 4. Multi-device connectivity & RSSI guard
        def _send_dev(payload_obj: dict):
            m = MagicMock()
            m.topic = "cando/ev6/ble_device"
            m.payload = json.dumps(payload_obj)
            coord._handle_ble_device_message(m)

        _send_dev({"address": "D1", "event": "connected", "connected": True, "rssi": -50})
        _send_dev({"address": "D2", "event": "connected", "connected": True, "rssi": -55})
        _send_dev({"address": "D2", "event": "disconnected", "connected": False, "rssi": "bad"})
        self.assertTrue(dev_conn_ent.is_on)
        self.assertIsNone(dev_rssi_ent.native_value)
        _send_dev({"address": "D1", "event": "disconnected", "connected": False, "rssi": 0})
        self.assertFalse(dev_conn_ent.is_on)
        self.assertIsNone(dev_rssi_ent.native_value)


class TestStateParsingAliasingAndCommands(unittest.TestCase):
    """Regression tests for BMS aliasing, CAN ID normalization, scalar/sensor guards, and outbound commands."""

    def setUp(self):
        self.hass = MagicMock()
        self.hass.config.units.temperature_unit = ha_const.UnitOfTemperature.CELSIUS
        self.coordinator = CanDoDataCoordinator(
            self.hass,
            {"device_id": "ev6", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        self.commands = {cmd["id"]: cmd for cmd in get_vehicle_commands("kia_ev6")}

    def test_bms_aliases_no_oscillation_no_dup_notify_and_norm_keys(self):
        """bms_display_soc does not touch cond_hv_battery_soc, aliases don't double-notify, and IDs normalize."""
        def _send_state(topic_id: str, payload: str):
            msg = MagicMock()
            msg.topic = f"cando/ev6/state/{topic_id}"
            msg.payload = payload
            msg.retain = False
            self.coordinator._handle_can_state_message(msg)

        # 1. bms_display_soc must not overwrite cond_hv_battery_soc
        _send_state("bms_display_soc", "78.5%")
        self.assertEqual(self.coordinator.get_can_state("bms_display_soc"), 78.5)
        self.assertIsNone(self.coordinator.get_can_state("cond_hv_battery_soc"))

        # 2. vbat & bms_hv_v update alias once without double-notifying self
        cb_vbat = MagicMock()
        cb_aux = MagicMock()
        cb_hv_v = MagicMock()
        cb_hv_voltage = MagicMock()
        self.coordinator.register_listener("vbat", cb_vbat)
        self.coordinator.register_listener("cond_aux_12v_battery", cb_aux)
        self.coordinator.register_listener("bms_hv_v", cb_hv_v)
        self.coordinator.register_listener("bms_hv_voltage", cb_hv_voltage)

        _send_state("vbat", "13.4 V")
        _send_state("bms_hv_v", "742.6 V")
        _send_state("bms_cell_delta_mv", "20 mV")
        self.assertEqual(cb_vbat.call_count, 1)
        self.assertEqual(cb_aux.call_count, 1)
        self.assertEqual(cb_hv_v.call_count, 1)
        self.assertEqual(cb_hv_voltage.call_count, 1)

        # 3. Canonical CAN ID keying in can_states & _listeners + CRC filtering on unpadded 0xA2
        cb_a2 = MagicMock()
        self.coordinator.register_listener("0xA2", cb_a2)
        self.assertEqual(list(k for k in self.coordinator._listeners if "a2" in k), ["0x0a2"])

        _send_state("0xA2", "0102030405060700")
        self.assertIn("0x0a2", self.coordinator.can_states)
        self.assertNotIn("0xa2", self.coordinator.can_states)
        self.assertEqual(cb_a2.call_count, 1)

        # Only Byte 7 (D8 alive/CRC) changed -> filtered
        _send_state("0xa2", "010203040506070F")
        self.assertEqual(cb_a2.call_count, 1)

    def test_upstream_scalar_and_downstream_sensor_number_guards(self):
        """Strict scalar parsing rejects multi-number/NaN strings; sensor/number guards block invalid returns."""
        def _send_state(topic_id: str, payload: str):
            msg = MagicMock()
            msg.topic = f"cando/ev6/state/{topic_id}"
            msg.payload = payload
            msg.retain = False
            self.coordinator._handle_can_state_message(msg)

        _send_state("vbat", "13.4 V")
        _send_state("bms_display_soc", "50%")
        _send_state("rcca_rear_radar_warning_left", "Warning Stage 1")
        _send_state("doors_status", "2 Doors Open")
        _send_state("outdoor_temperature", "nan")
        self.assertEqual(self.coordinator.get_can_state("vbat"), 13.4)
        self.assertEqual(self.coordinator.get_can_state("bms_display_soc"), 50.0)
        self.assertEqual(self.coordinator.get_can_state("rcca_rear_radar_warning_left"), "Warning Stage 1")
        self.assertEqual(self.coordinator.get_can_state("doors_status"), "2 Doors Open")
        self.assertEqual(self.coordinator.get_can_state("outdoor_temperature"), "nan")

        # Discrete text sensor must not regex-extract numbers from strings
        rcca_ent = CanDoSensorEntity(self.coordinator, self.commands["rcca_rear_radar_warning_left"])
        self.assertEqual(rcca_ent.native_value, "Warning Stage 1")
        _send_state("rcca_rear_radar_warning_left", "Zone 99 Custom")
        self.assertEqual(rcca_ent.native_value, "Zone 99 Custom")

        # Numeric sensor returns cached/None (never raw string or "Active"/"Inactive"), even with state_can_id=None
        num_cmd = {
            "id": "custom_num_sensor",
            "category": "High Voltage & Charging",
            "network": {},
            "match": {"D1": "0x01"},
            "ha_metadata": {"domain": "sensor", "name": "Custom Num", "unit_of_measurement": "V", "state_class": "measurement"},
        }
        num_ent = CanDoSensorEntity(self.coordinator, num_cmd)
        self.coordinator.can_states["custom_num_sensor"] = "12.5 V"
        num_ent._handle_can_update()
        self.assertEqual(num_ent.native_value, 12.5)
        self.coordinator.can_states["custom_num_sensor"] = "Offline"
        self.assertEqual(num_ent.native_value, 12.5)
        # Numeric sensor with CAN list payload and match must not return "Active"
        num_cmd_can = {
            "id": "custom_num_can",
            "category": "High Voltage & Charging",
            "network": {"state_can_id": "0x111"},
            "match": {"D1": "0x01"},
            "ha_metadata": {"domain": "sensor", "name": "Custom Num CAN", "unit_of_measurement": "V", "state_class": "measurement"},
        }
        num_can_ent = CanDoSensorEntity(self.coordinator, num_cmd_can)
        self.coordinator.can_states["0x111"] = [0x01, 0, 0, 0, 0, 0, 0, 0]
        self.assertIsNone(num_can_ent.native_value)

        # NumberEntity coerces offset=None and ignores bool/NaN
        num_entity = CanDoNumberEntity(
            self.coordinator,
            {
                "id": "dsp_test",
                "category": "Audio",
                "network": {"state_can_id": "0x520", "offset": None, "min": 0, "max": 75},
                "ha_metadata": {"domain": "number", "name": "DSP Test"},
            },
        )
        self.assertEqual(num_entity.offset, 0.0)
        self.coordinator.can_states["dsp_test"] = 42.0
        self.assertEqual(num_entity.native_value, 42.0)
        self.coordinator.can_states["dsp_test"] = True
        self.assertEqual(num_entity.native_value, 42.0)
        self.coordinator.can_states["dsp_test"] = float("nan")
        self.assertEqual(num_entity.native_value, 42.0)

    def test_outbound_commands_services_switch_climate_and_cleanup(self):
        """Verify notify guard, extended hud_nav params, switch/climate remote_climate labels, and cleanups."""
        async def _scenario():
            with patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock) as mock_pub:
                await self.coordinator.async_send_notification("   ")
                mock_pub.assert_not_awaited()

                await self.coordinator.async_send_hud_nav(
                    icon=3,
                    distance_meters=150,
                    bars=5,
                    direction=90,
                    lanes=4,
                    lane_directions=[1, 1, 3, 4],
                    lane_recommended=[0, 1, 1, 0],
                    platform="egmp",
                    ar_horizon="auto",
                )
                mock_pub.assert_awaited_once()
                sent_payload = json.loads(mock_pub.await_args.args[2])
                self.assertEqual(sent_payload["direction"], 90)
                self.assertEqual(sent_payload["lanes"], 4)
                self.assertEqual(sent_payload["lane_directions"], [1, 1, 3, 4])
                self.assertEqual(sent_payload["lane_recommended"], [0, 1, 1, 0])
                self.assertEqual(sent_payload["platform"], "egmp")
                self.assertEqual(sent_payload["ar_horizon"], "auto")

        _run(_scenario())

        # services.yaml valid and includes critical level & set_hud_nav fields (including encoded 0x4A3/0x4E7/0x641 fields)
        svc_path = can_do_dir / "services.yaml"
        if yaml is not None:
            svc_data = yaml.safe_load(svc_path.read_text(encoding="utf-8"))
            level_opts = svc_data["notify"]["fields"]["level"]["selector"]["select"]["options"]
            self.assertIn("critical", [o["value"] for o in level_opts])
            for field in (
                "direction", "lanes", "lane_directions", "lane_recommended", "platform", "ar_horizon",
                "speed_limit", "camera_alert", "warning_zone", "curve_warning", "warn_distance", "isla_flash_mode",
            ):
                self.assertIn(field, svc_data["set_hud_nav"]["fields"])
        else:
            svc_text = svc_path.read_text(encoding="utf-8")
            self.assertIn("critical", svc_text)
            for field in (
                "direction", "lanes", "lane_directions", "lane_recommended", "platform", "ar_horizon",
                "speed_limit", "camera_alert", "warning_zone", "curve_warning", "warn_distance", "isla_flash_mode",
            ):
                self.assertIn(f"{field}:", svc_text)

        # Switch uses is_on_option_label / is_off_option_label for "Remote Climate On"/"Off"
        sw = CanDoSwitchEntity(self.coordinator, self.commands["remote_climate_tmu"])
        self.coordinator.can_states["remote_climate_tmu"] = "Remote Climate On"
        self.assertTrue(sw.is_on)
        self.coordinator.can_states["remote_climate_tmu"] = "Remote Climate Off"
        self.assertFalse(sw.is_on)

        # Climate checks remote_climate and remote_climate_tmu
        clim = CanDoClimateEntity(self.coordinator, self.commands["climate_driver_temp"], self.hass)
        self.assertFalse(clim._is_hvac_active())
        self.coordinator.can_states["remote_climate_tmu"] = "Remote Climate On"
        self.assertTrue(clim._is_hvac_active())
        self.coordinator.can_states.pop("remote_climate_tmu")
        self.coordinator.can_states["remote_climate"] = "ON"
        self.assertTrue(clim._is_hvac_active())

        # Unused constants and dead helper removed
        for sym in ("ATTR_CAN_ID", "ATTR_PAYLOAD", "ATTR_LEVEL"):
            self.assertFalse(hasattr(const_mod, sym))
        self.assertFalse(hasattr(catalog_loader_mod, "decode_network_state_value"))

    def test_manifest_notify_cover_tilt_and_climate_wake_guard(self):
        """Verify manifest discovery topics, notify filtering, cover steps tilt, and climate wake guard."""
        # 1. manifest.json keeps only cando/+/status (no dead ble_* discovery topics)
        manifest = json.loads((can_do_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest.get("mqtt"), ["cando/+/status"])

        # 2. notify.py creates CanDoNotifyEntity only for track_popup commands + master entity
        async def _check_notify():
            notify_hass = MagicMock()
            fake_coord = MagicMock()
            fake_coord.device_id = "ev6"
            fake_coord.effective_device_id = "ev6"
            fake_coord.vehicle_id = "kia_ev6"
            fake_coord.commands = [
                self.commands["cluster_track_popup_message"],
                {
                    "id": "cluster_nav_osd_countdown",
                    "category": "Cockpit & Controls",
                    "network": {"bus": 0, "type": "can_tx", "action_can_id": "0x4E8"},
                    "ha_metadata": {"domain": "notify", "name": "Fake Countdown"},
                },
            ]
            entry = MagicMock()
            entry.entry_id = "e_notify"
            notify_hass.data = {"can_do": {"e_notify": fake_coord}}
            added = []
            await notify_async_setup_entry(notify_hass, entry, added.extend)

            notify_ents = [e for e in added if isinstance(e, CanDoNotifyEntity)]
            master_ents = [e for e in added if isinstance(e, CanDoClusterMasterNotifyEntity)]
            self.assertEqual([e.entity_id_str for e in notify_ents], ["cluster_track_popup_message"])
            self.assertEqual(len(master_ents), 1)

            # Live catalog routes cluster_nav_osd_countdown (0x4E8) as select, not notify
            sel_ent = CanDoSelectEntity(self.coordinator, self.commands["cluster_nav_osd_countdown"])
            sel_ent.async_write_ha_state = MagicMock()
            self.coordinator.async_send_action = AsyncMock()
            await sel_ent.async_select_option(sel_ent.options[0])
            self.coordinator.async_send_action.assert_awaited_once()
            self.assertEqual(self.coordinator.async_send_action.await_args.args[0], "0x4E8")

        _run(_check_notify())

        # 3. cover.py enables OPEN_TILT for steps-only vent/tilt options and dispatches steps
        cover_steps_cmd = {
            "id": "test_sunroof_steps",
            "category": "Doors, Access & Security",
            "network": {"bus": 0, "state_can_id": "0x541", "action_can_id": "0x4A2", "delay_ms": 20},
            "ha_metadata": {"domain": "cover", "name": "Test Sunroof"},
            "options": [
                {"label": "Open", "payload": {"D1": "0x01"}},
                {"label": "Close", "payload": {"D1": "0x02"}},
                {"label": "Vent / Tilt", "steps": [{"payload": {"D1": "0x04"}, "repeat": 2, "delay_ms": 25}]},
            ],
        }
        cover_ent = CanDoCoverEntity(self.coordinator, cover_steps_cmd)
        features = getattr(cover_ent, "supported_features", None) or cover_ent._attr_supported_features
        self.assertTrue(features & ha_cover.CoverEntityFeature.OPEN_TILT)
        self.coordinator.async_send_action = AsyncMock()
        _run(cover_ent.async_open_cover_tilt())
        self.coordinator.async_send_action.assert_awaited_once_with(
            "0x4A2",
            20,
            [{"payload": "0400000000000000", "repeat": 2, "delay_ms": 25}],
            bus=0,
        )

        # 4. climate.py removes legacy climate_dual_cabin_temp and guards raw 0x4A0 burst when asleep
        climate_src = (can_do_dir / "climate.py").read_text(encoding="utf-8")
        self.assertNotIn("climate_dual_cabin_temp", climate_src)

        async def _check_climate():
            clim = CanDoClimateEntity(self.coordinator, self.commands["climate_driver_temp"], self.hass)
            clim.async_write_ha_state = MagicMock()
            self.coordinator.async_send_remote_climate = AsyncMock()
            self.coordinator.async_send_action = AsyncMock()

            # Asleep with stale 0x380 and explicit off 0x435 (D8=0xFF): start sends remote_climate only
            self.coordinator.can_states["0x380"] = [0x00, 0x0E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
            self.coordinator.can_states["0x435"] = [0x00] * 7 + [0xFF]

            await clim.async_set_hvac_mode(ha_climate.HVACMode.HEAT_COOL)
            self.coordinator.async_send_remote_climate.assert_awaited_once_with(action="start", target_temp=21.0)
            self.coordinator.async_send_action.assert_not_awaited()
            self.assertEqual(clim._hvac_mode, ha_climate.HVACMode.HEAT_COOL)

            self.coordinator.async_send_remote_climate.reset_mock()
            await clim.async_set_hvac_mode(ha_climate.HVACMode.AUTO)
            self.coordinator.async_send_remote_climate.assert_awaited_once_with(action="start", target_temp=21.0)
            self.coordinator.async_send_action.assert_not_awaited()

            # Awake via ignition 0x435 (D8=0x00): start sends remote_climate once AND 0x4A0 + 0xFF release burst
            self.coordinator.async_send_remote_climate.reset_mock()
            self.coordinator.async_send_action.reset_mock()
            self.coordinator.can_states["0x435"] = [0x00] * 8
            await clim.async_set_hvac_mode(ha_climate.HVACMode.AUTO)
            self.coordinator.async_send_remote_climate.assert_awaited_once_with(action="start", target_temp=21.0)
            self.coordinator.async_send_action.assert_awaited_once()
            self.assertEqual(self.coordinator.async_send_action.await_args.args[0].lower(), "0x4a0")
            self.assertEqual(self.coordinator.async_send_action.await_args.args[2][1]["payload"], "00FF000000000000")

            # Awake via HVAC 0x384: start also dispatches both remote_climate and 0x4A0 burst once
            self.coordinator.can_states.pop("0x435")
            self.coordinator.can_states["0x384"] = [0x00, 0x00, 0x00, 0x0A, 0x00, 0x00, 0x00, 0x00]
            self.coordinator.async_send_remote_climate.reset_mock()
            self.coordinator.async_send_action.reset_mock()
            await clim.async_set_hvac_mode(ha_climate.HVACMode.AUTO)
            self.coordinator.async_send_remote_climate.assert_awaited_once_with(action="start", target_temp=21.0)
            self.coordinator.async_send_action.assert_awaited_once()

        _run(_check_climate())

    def test_remote_climate_imperial_mqtt_payload_and_services_yaml(self) -> None:
        """Verify coordinator normalizes °F, includes rear_defrost/steering_heat, and services.yaml is unit-agnostic."""
        async def _check() -> None:
            with patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock) as mock_pub:
                await self.coordinator.async_send_remote_climate(
                    action="start",
                    target_temp=72.0,
                    defrost=True,
                    rear_defrost=True,
                    steering_heat=True,
                    duration_sec=1200,
                )
                mock_pub.assert_awaited_once()
                _, topic, payload_str = mock_pub.await_args.args[:3]
                self.assertEqual(topic, self.coordinator.climate_topic)
                payload = json.loads(payload_str)
                self.assertEqual(payload, {
                    "action": "start",
                    "temp": 22.2,
                    "defrost": True,
                    "rear_defrost": True,
                    "steering_heat": True,
                    "duration": 1200,
                })

        _run(_check())

        services_yaml = (
            Path(__file__).resolve().parent.parent
            / "custom_components"
            / "can_do"
            / "services.yaml"
        ).read_text(encoding="utf-8")
        rc_section = services_yaml.split("start_remote_climate:", 1)[1].split("stop_remote_climate:", 1)[0]
        self.assertNotIn('unit_of_measurement: "°C"', rc_section)
        self.assertNotIn("max: 27.5", rc_section)
        self.assertIn("max: 90.0", rc_section)
        self.assertIn("rear_defrost:", rc_section)
        self.assertIn("steering_heat:", rc_section)

    def test_companion_gps_device_tracker_and_ble_beacon_not_home_presence(self) -> None:
        """HA tracks vehicle location from companion GPS coordinates, not BLE phone connectivity/presence."""
        # 1. BLE Beacon Presence uses OCCUPANCY (Detected/Clear), never PRESENCE (Home/Away)
        bcn_presence = CanDoBleBeaconPresenceSensor(self.coordinator)
        self.assertEqual(bcn_presence._attr_device_class, ha_bs.BinarySensorDeviceClass.OCCUPANCY)
        self.assertNotEqual(bcn_presence._attr_device_class, ha_bs.BinarySensorDeviceClass.PRESENCE)

        # 2. Platform setup registers CanDoDeviceTrackerEntity
        async def _check_setup_and_lifecycle():
            setup_hass = MagicMock()
            entry = MagicMock()
            entry.entry_id = "e_loc"
            setup_hass.data = {"can_do": {"e_loc": self.coordinator}}
            added = []
            await device_tracker_async_setup_entry(setup_hass, entry, added.extend)
            self.assertEqual(len(added), 1)
            tracker = added[0]
            self.assertIsInstance(tracker, CanDoDeviceTrackerEntity)
            self.assertEqual(tracker.source_type, "gps")
            self.assertEqual(tracker._attr_unique_id, "ev6_location")
            self.assertIsNone(tracker.latitude)
            self.assertIsNone(tracker.longitude)
            self.assertEqual(tracker.location_accuracy, 0)

            tracker.async_write_ha_state = MagicMock()
            await tracker.async_added_to_hass()
            self.assertEqual(tracker.async_write_ha_state.call_count, 1)

            # 3. BLE phone connection/beacon presence must NOT set GPS coordinates or Home state
            ble_dev_msg = MagicMock()
            ble_dev_msg.topic = "cando/ev6/ble_device"
            ble_dev_msg.payload = json.dumps({"address": "AA:BB", "event": "connected", "connected": True, "rssi": -50})
            self.coordinator._handle_ble_device_message(ble_dev_msg)

            ble_bcn_msg = MagicMock()
            ble_bcn_msg.topic = "cando/ev6/ble_beacon"
            ble_bcn_msg.payload = json.dumps({"uuid": "U1", "event": "enter", "is_present": True, "rssi": -52})
            self.coordinator._handle_ble_beacon_message(ble_bcn_msg)

            self.assertIsNone(tracker.latitude)
            self.assertIsNone(tracker.longitude)
            self.assertEqual(tracker.async_write_ha_state.call_count, 1)

            # Offline before any GPS fix -> unavailable
            offline_msg = MagicMock()
            offline_msg.topic = "cando/ev6/status"
            offline_msg.payload = "offline"
            self.coordinator._handle_status_message(offline_msg)
            self.assertFalse(tracker.available)
            self.assertEqual(tracker.async_write_ha_state.call_count, 2)

            self.hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
            online_msg = MagicMock()
            online_msg.topic = "cando/ev6/status"
            online_msg.payload = "online"
            self.coordinator._handle_status_message(online_msg)
            self.assertTrue(tracker.available)
            self.assertEqual(tracker.async_write_ha_state.call_count, 3)

            def _rx_state(suffix: str, payload: str, retain: bool = False):
                m = MagicMock()
                m.topic = f"cando/ev6/state/{suffix}"
                m.payload = payload
                m.retain = retain
                self.coordinator._handle_can_state_message(m)

            # 4. Companion app legacy/live state/phone_location + accuracy updates tracker
            _rx_state("phone_location", "37.77490,-122.41940")
            _rx_state("phone_location_accuracy", "15")
            self.assertAlmostEqual(tracker.latitude, 37.77490, places=5)
            self.assertAlmostEqual(tracker.longitude, -122.41940, places=5)
            self.assertEqual(tracker.location_accuracy, 15)
            self.assertEqual(tracker.extra_state_attributes["source"], "companion_app")
            self.assertEqual(tracker.extra_state_attributes["coordinates"], "37.77490,-122.41940")
            calls_after_first_fix = tracker.async_write_ha_state.call_count
            self.assertGreaterEqual(calls_after_first_fix, 5)

            # 5. Small coordinate move (< 0.05 deg deadband!) updates tracker cleanly
            _rx_state("phone_location", "37.77540,-122.41890")
            self.assertAlmostEqual(tracker.latitude, 37.77540, places=5)
            self.assertAlmostEqual(tracker.longitude, -122.41890, places=5)
            self.assertEqual(tracker.async_write_ha_state.call_count, calls_after_first_fix + 1)

            # 6. Atomic JSON state/phone_location_attrs updates lat/lon/accuracy/timestamp_ms together
            calls_before_attrs = tracker.async_write_ha_state.call_count
            _rx_state(
                "phone_location_attrs",
                json.dumps({
                    "latitude": 37.77600,
                    "longitude": -122.41810,
                    "gps_accuracy": 8.4,
                    "timestamp_ms": 1735000000123,
                }),
            )
            self.assertAlmostEqual(tracker.latitude, 37.77600, places=5)
            self.assertAlmostEqual(tracker.longitude, -122.41810, places=5)
            self.assertEqual(tracker.location_accuracy, 8)
            self.assertEqual(tracker.extra_state_attributes["timestamp_ms"], 1735000000123)
            self.assertEqual(tracker.async_write_ha_state.call_count, calls_before_attrs + 1)

            # 7. Invalid / out-of-range coordinates are ignored without clobbering last valid fix
            calls_before_bad = tracker.async_write_ha_state.call_count
            _rx_state("phone_location", "95.00000,-122.41810")
            _rx_state("phone_location", "37.77600,200.00000")
            _rx_state("phone_location", "not-a-coord")
            _rx_state("phone_location_attrs", json.dumps({"latitude": 999, "longitude": 0}))
            self.assertAlmostEqual(tracker.latitude, 37.77600, places=5)
            self.assertAlmostEqual(tracker.longitude, -122.41810, places=5)
            self.assertEqual(tracker.async_write_ha_state.call_count, calls_before_bad)

            # 8. Bridge going offline/sleeping preserves last known parked GPS fix as available
            self.coordinator._handle_status_message(offline_msg)
            self.assertFalse(self.coordinator.available)
            self.assertTrue(tracker.available)
            self.assertAlmostEqual(tracker.latitude, 37.77600, places=5)
            self.assertAlmostEqual(tracker.longitude, -122.41810, places=5)

            await tracker.async_will_remove_from_hass()
            self.assertEqual(self.coordinator._location_listeners, [])

        _run(_check_setup_and_lifecycle())

        # 9. Fallback scalar phone_latitude / phone_longitude (fresh coordinator, small delta < 0.05)
        coord_scalar = CanDoDataCoordinator(
            self.hass,
            {"device_id": "ev6_scalar", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        tracker_scalar = CanDoDeviceTrackerEntity(coord_scalar)
        loc_cb = MagicMock()
        coord_scalar.register_location_listener(loc_cb)

        def _rx_scalar(suffix: str, payload: str):
            m = MagicMock()
            m.topic = f"cando/ev6_scalar/state/{suffix}"
            m.payload = payload
            m.retain = False
            coord_scalar._handle_can_state_message(m)

        _rx_scalar("phone_latitude", "34.05220")
        self.assertIsNone(tracker_scalar.latitude)  # Need both lat & lon before exposing fix
        _rx_scalar("phone_longitude", "-118.24370")
        self.assertAlmostEqual(tracker_scalar.latitude, 34.05220, places=5)
        self.assertAlmostEqual(tracker_scalar.longitude, -118.24370, places=5)
        calls_scalar = loc_cb.call_count
        self.assertGreaterEqual(calls_scalar, 1)

        # Small 0.0005 deg shift (~55 m) must NOT be swallowed by 0.05 numeric deadband
        _rx_scalar("phone_latitude", "34.05270")
        self.assertAlmostEqual(tracker_scalar.latitude, 34.05270, places=5)
        self.assertEqual(loc_cb.call_count, calls_scalar + 1)

    def test_edge_automations_dynamic_switches_and_run_buttons(self) -> None:
        """Exposed ESP32 edge automations dynamically sync switch + run-button entities in native HA."""
        async def _scenario():
            setup_hass = MagicMock()
            setup_hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
            entry = MagicMock()
            entry.entry_id = "e_auto"
            unsub_callbacks = []
            entry.async_on_unload = unsub_callbacks.append
            setup_hass.data = {"can_do": {"e_auto": self.coordinator}}

            added_switches: list = []
            added_buttons: list = []
            await switch_async_setup_entry(setup_hass, entry, added_switches.extend)
            await button_async_setup_entry(setup_hass, entry, added_buttons.extend)
            self.assertEqual(len(unsub_callbacks), 2)

            base_switch_count = len(added_switches)
            base_button_count = len(added_buttons)

            # Fake entity registry containing an orphaned automation switch/button and an unrelated catalog switch
            class _FakeRegEntry:
                def __init__(self, entity_id: str, domain: str, unique_id: str):
                    self.entity_id = entity_id
                    self.domain = domain
                    self.unique_id = unique_id

            reg_entries: dict[str, _FakeRegEntry] = {
                "switch.can_do_orphan": _FakeRegEntry("switch.can_do_orphan", "switch", "ev6_automation_deleted_rule"),
                "button.can_do_orphan_run": _FakeRegEntry("button.can_do_orphan_run", "button", "ev6_automation_deleted_rule_run"),
                "switch.can_do_catalog": _FakeRegEntry("switch.can_do_catalog", "switch", "ev6_remote_climate"),
            }

            class _FakeEntityRegistry:
                def async_get(self, eid: str):
                    return reg_entries.get(eid)

                def async_remove(self, eid: str):
                    reg_entries.pop(eid, None)

            fake_reg = _FakeEntityRegistry()
            fake_er = types.ModuleType("homeassistant.helpers.entity_registry")
            fake_er.async_get = lambda _hass: fake_reg
            fake_er.async_entries_for_config_entry = lambda _reg, _eid: list(reg_entries.values())

            def _rx_autos(payload: str, retain: bool = True, dev_id: str = "ev6"):
                m = MagicMock()
                m.topic = f"cando/{dev_id}/config/automations/state"
                m.payload = payload
                m.retain = retain
                self.coordinator._handle_automations_message(m)

            with patch.dict(sys.modules, {"homeassistant.helpers.entity_registry": fake_er}):
                # 1. Retained snapshot creates switch + run button only for ha_expose != false, and prunes orphans
                _rx_autos(
                    json.dumps({
                        "settings": {},
                        "rules": [
                            {
                                "id": "Rule_WalkAway",
                                "name": "Walk Away Lock",
                                "enabled": True,
                                "ha_expose": True,
                                "ha_icon": "mdi:car-lock",
                                "description": "Lock when key leaves",
                                "category": "Security",
                                "exec_mode": "one_shot",
                            },
                            {
                                "id": "rule_hidden",
                                "name": "Hidden Internal Rule",
                                "enabled": True,
                                "ha_expose": False,
                            },
                            {
                                "id": "rule_default_expose",
                                "name": "Default Exposed",
                                "enabled": False,
                            },
                        ],
                    }),
                    retain=True,
                )

                auto_switches = [e for e in added_switches[base_switch_count:] if isinstance(e, CanDoAutomationSwitchEntity)]
                auto_buttons = [e for e in added_buttons[base_button_count:] if isinstance(e, CanDoAutomationButtonEntity)]
                self.assertEqual([e.rule_id for e in auto_switches], ["Rule_WalkAway", "rule_default_expose"])
                self.assertEqual([e.rule_id for e in auto_buttons], ["Rule_WalkAway", "rule_default_expose"])

                # Orphan automation entries pruned; catalog switch untouched
                self.assertNotIn("switch.can_do_orphan", reg_entries)
                self.assertNotIn("button.can_do_orphan_run", reg_entries)
                self.assertIn("switch.can_do_catalog", reg_entries)

                sw_walk, sw_def = auto_switches
                btn_walk, _ = auto_buttons
                self.assertEqual(sw_walk._attr_unique_id, "ev6_automation_Rule_WalkAway")
                self.assertEqual(sw_walk._attr_name, "Walk Away Lock")
                self.assertEqual(sw_walk._attr_icon, "mdi:car-lock")
                self.assertTrue(sw_walk.is_on)
                self.assertEqual(sw_walk.extra_state_attributes["rule_id"], "Rule_WalkAway")
                self.assertEqual(sw_walk.extra_state_attributes["description"], "Lock when key leaves")
                self.assertFalse(sw_def.is_on)
                self.assertEqual(sw_def._attr_icon, "mdi:car-cog")

                self.assertEqual(btn_walk._attr_unique_id, "ev6_automation_Rule_WalkAway_run")
                self.assertEqual(btn_walk._attr_name, "Run Walk Away Lock")
                self.assertEqual(btn_walk._attr_icon, "mdi:play")

                # Register dynamic entities in fake registry + attach to hass
                sw_walk.entity_id = "switch.can_do_walk_away_lock"
                sw_def.entity_id = "switch.can_do_default_exposed"
                btn_walk.entity_id = "button.can_do_run_walk_away_lock"
                reg_entries[sw_walk.entity_id] = _FakeRegEntry(sw_walk.entity_id, "switch", sw_walk._attr_unique_id)
                reg_entries[sw_def.entity_id] = _FakeRegEntry(sw_def.entity_id, "switch", sw_def._attr_unique_id)
                reg_entries[btn_walk.entity_id] = _FakeRegEntry(btn_walk.entity_id, "button", btn_walk._attr_unique_id)
                sw_walk.async_write_ha_state = MagicMock()
                btn_walk.async_write_ha_state = MagicMock()
                await sw_walk.async_added_to_hass()
                await btn_walk.async_added_to_hass()

                # 2. Toggling switch & pressing run button publish to cando/ev6/set/<exact rule_id>
                with patch("custom_components.can_do.coordinator.mqtt.async_publish", new_callable=AsyncMock) as mock_pub:
                    await sw_walk.async_turn_off()
                    self.assertFalse(sw_walk.is_on)
                    mock_pub.assert_awaited_once_with(self.hass, "cando/ev6/set/Rule_WalkAway", "OFF", qos=1)

                    mock_pub.reset_mock()
                    await sw_walk.async_turn_on()
                    self.assertTrue(sw_walk.is_on)
                    mock_pub.assert_awaited_once_with(self.hass, "cando/ev6/set/Rule_WalkAway", "ON", qos=1)

                    mock_pub.reset_mock()
                    await btn_walk.async_press()
                    mock_pub.assert_awaited_once_with(self.hass, "cando/ev6/set/Rule_WalkAway", "trigger", qos=1)

                # 3. Live state/<rule_id> message updates switch state without waiting for full automations.json
                state_msg = MagicMock()
                state_msg.topic = "cando/ev6/state/Rule_WalkAway"
                state_msg.payload = "OFF"
                state_msg.retain = False
                self.coordinator._handle_can_state_message(state_msg)
                self.assertFalse(sw_walk.is_on)

                # 4. Malformed JSON does not wipe exposed automations
                _rx_autos("{not-json", retain=False)
                self.assertIn("Rule_WalkAway", self.coordinator.exposed_automations)

                # 5. Live save updates name/icon/enabled in place and unexposes removed rule
                _rx_autos(
                    json.dumps([
                        {
                            "id": "Rule_WalkAway",
                            "name": "Auto Lock Walk Away",
                            "enabled": True,
                            "ha_expose": True,
                            "ha_icon": "mdi:lock-check",
                        },
                        {
                            "id": "rule_default_expose",
                            "name": "Default Exposed",
                            "enabled": False,
                            "ha_expose": False,
                        },
                    ]),
                    retain=False,
                )
                self.assertEqual(len(added_switches) - base_switch_count, 2)  # No duplicates
                self.assertEqual(sw_walk._attr_name, "Auto Lock Walk Away")
                self.assertEqual(sw_walk._attr_icon, "mdi:lock-check")
                self.assertTrue(sw_walk.is_on)
                self.assertEqual(btn_walk._attr_name, "Run Auto Lock Walk Away")
                self.assertNotIn(sw_def.entity_id, reg_entries)
                self.assertIn(sw_walk.entity_id, reg_entries)

                await sw_walk.async_will_remove_from_hass()
                await btn_walk.async_will_remove_from_hass()

            for unsub in unsub_callbacks:
                unsub()

        _run(_scenario())

        # 6. Auto device_id ignores retained automations from offline ghost device and replays bound device
        coord_auto = CanDoDataCoordinator(
            self.hass,
            {"device_id": "auto", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        coord_auto.hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())

        ghost_auto = MagicMock()
        ghost_auto.topic = "cando/ghost-old/config/automations/state"
        ghost_auto.payload = json.dumps({"rules": [{"id": "ghost_rule", "name": "Ghost", "ha_expose": True}]})
        ghost_auto.retain = True
        coord_auto._handle_automations_message(ghost_auto)
        self.assertIsNone(coord_auto.active_device_id)
        self.assertEqual(coord_auto.exposed_automations, {})

        live_auto = MagicMock()
        live_auto.topic = "cando/real-ev6/config/automations/state"
        live_auto.payload = json.dumps({"automations": [{"id": "real_rule", "name": "Real", "ha_expose": True}]})
        live_auto.retain = True
        coord_auto._handle_automations_message(live_auto)
        self.assertIsNone(coord_auto.active_device_id)

        online_msg = MagicMock()
        online_msg.topic = "cando/real-ev6/status"
        online_msg.payload = "online"
        coord_auto._handle_status_message(online_msg)
        self.assertEqual(coord_auto.active_device_id, "real-ev6")
        self.assertEqual(list(coord_auto.exposed_automations.keys()), ["real_rule"])

    def test_remote_charging_tmu_switch_tracks_charging_state(self):
        """Charging switch derives live state from 0x326 / cond_charging with optimistic toggle feedback."""
        cmd = next(
            c for c in self.coordinator.commands
            if c.get("id") == "remote_charging_tmu"
        )
        self.assertEqual(cmd["ha_metadata"]["name"], "Charging")

        ent = CanDoSwitchEntity(self.coordinator, cmd)
        ent.async_write_ha_state = MagicMock()

        async def _scenario():
            await ent.async_added_to_hass()

            # Availability stays True when filter_active_ids=True and only 0x326 is active
            self.coordinator.filter_active_ids = True
            self.coordinator.active_can_ids = {"0x326"}
            self.assertTrue(ent.available)
            self.coordinator.active_can_ids = set()
            self.assertFalse(ent.available)
            self.coordinator.filter_active_ids = False

            # 1. Raw 0x326 (D5 & 0x03 == 0x01 -> Charging)
            msg_326_on = MagicMock()
            msg_326_on.topic = "cando/ev6/state/0x326"
            msg_326_on.payload = "0000000001000000"
            msg_326_on.retain = False
            self.coordinator._handle_can_state_message(msg_326_on)
            self.assertTrue(ent.is_on)

            msg_326_off = MagicMock()
            msg_326_off.topic = "cando/ev6/state/0x326"
            msg_326_off.payload = "0000000000000000"
            msg_326_off.retain = False
            self.coordinator._handle_can_state_message(msg_326_off)
            self.assertFalse(ent.is_on)

            # 2. Direct cond_charging state supersedes older 0x326 frame
            msg_chg_on = MagicMock()
            msg_chg_on.topic = "cando/ev6/state/cond_charging"
            msg_chg_on.payload = "Charging In Progress"
            msg_chg_on.retain = False
            self.coordinator._handle_can_state_message(msg_chg_on)
            self.assertTrue(ent.is_on)

            msg_chg_off = MagicMock()
            msg_chg_off.topic = "cando/ev6/state/cond_charging"
            msg_chg_off.payload = "Not Charging / Disconnected"
            msg_chg_off.retain = False
            self.coordinator._handle_can_state_message(msg_chg_off)
            self.assertFalse(ent.is_on)

            # 3. Optimistic toggle updates is_on immediately and yields to newer 0x326 or cond_charging update
            with patch.object(self.coordinator, "async_send_action", new_callable=AsyncMock) as mock_send:
                await ent.async_turn_on()
                self.assertTrue(ent.is_on)
                mock_send.assert_awaited_once()
                self.assertEqual(mock_send.await_args.args[0], "0x39B")
                self.assertGreater(len(mock_send.await_args.args[2]), 0)

                # Newer cond_charging update (without raw 0x326) clears optimistic ON state
                self.coordinator._handle_can_state_message(msg_chg_off)
                self.assertFalse(ent.is_on)

                mock_send.reset_mock()
                # Start from charging via 0x326, then toggle off optimistically, then yield to newer 0x326 ON
                self.coordinator._handle_can_state_message(msg_326_on)
                self.assertTrue(ent.is_on)
                await ent.async_turn_off()
                self.assertFalse(ent.is_on)
                mock_send.assert_awaited_once()
                self.assertEqual(mock_send.await_args.args[0], "0x39B")

                self.coordinator._handle_can_state_message(msg_326_off)
                self.coordinator._handle_can_state_message(msg_326_on)
                self.assertTrue(ent.is_on)

            await ent.async_will_remove_from_hass()

        _run(_scenario())


if __name__ == "__main__":
    unittest.main()
