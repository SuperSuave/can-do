"""Sensor platform for CAN Do integration with linear scaling & counter filtering."""

from datetime import date
import logging
import math
import re
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import (
    PERCENTAGE,
    UnitOfElectricCurrent,
    UnitOfElectricPotential,
    UnitOfLength,
    UnitOfPower,
    UnitOfSpeed,
    UnitOfTemperature,
)

try:
    from homeassistant.const import UnitOfEnergy
except ImportError:  # pragma: no cover - minimal unit-test stubs
    UnitOfEnergy = None  # type: ignore[assignment]

try:
    from homeassistant.const import UnitOfPressure
except ImportError:  # pragma: no cover - minimal unit-test stubs
    UnitOfPressure = None  # type: ignore[assignment]

try:
    from homeassistant.const import UnitOfTime
except ImportError:  # pragma: no cover - minimal unit-test stubs
    UnitOfTime = None  # type: ignore[assignment]

from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .can_utils import (
    convert_ev_efficiency,
    decode_charging_power_kw,
    decode_departure_schedule,
    decode_ev_efficiency,
    decode_off_peak_window,
    decode_outdoor_temperature_c,
    decode_scheduled_climate_temp,
    option_matches,
    resolve_effective_mask,
)
from .catalog_loader import (
    DEFAULT_ENDIANNESS,
    check_match,
    decode_can_uint,
    get_d_index,
    parse_hex_val,
    parse_state_byte_spec,
)
from .const import DOMAIN, VERSION
from .coordinator import CanDoDataCoordinator
from .entity import CanDoEntity

_LOGGER = logging.getLogger(__name__)

_UNIT_MINUTES = getattr(UnitOfTime, "MINUTES", "min") if UnitOfTime is not None else "min"
_UNIT_SECONDS = getattr(UnitOfTime, "SECONDS", "s") if UnitOfTime is not None else "s"
_UNIT_HOURS = getattr(UnitOfTime, "HOURS", "h") if UnitOfTime is not None else "h"
_UNIT_BAR = getattr(UnitOfPressure, "BAR", "bar") if UnitOfPressure is not None else "bar"
_UNIT_PSI = getattr(UnitOfPressure, "PSI", "psi") if UnitOfPressure is not None else "psi"
_UNIT_KPA = getattr(UnitOfPressure, "KPA", "kPa") if UnitOfPressure is not None else "kPa"
_UNIT_WATT = getattr(UnitOfPower, "WATT", "W")
_UNIT_KWH = getattr(UnitOfEnergy, "KILO_WATT_HOUR", "kWh") if UnitOfEnergy is not None else "kWh"

_DEVICE_CLASS_MAP: dict[str, Any] = {
    "speed": getattr(SensorDeviceClass, "SPEED", "speed"),
    "temperature": getattr(SensorDeviceClass, "TEMPERATURE", "temperature"),
    "distance": getattr(SensorDeviceClass, "DISTANCE", "distance"),
    "duration": getattr(SensorDeviceClass, "DURATION", "duration"),
    "pressure": getattr(SensorDeviceClass, "PRESSURE", "pressure"),
    "power": getattr(SensorDeviceClass, "POWER", "power"),
    "current": getattr(SensorDeviceClass, "CURRENT", "current"),
    "voltage": getattr(SensorDeviceClass, "VOLTAGE", "voltage"),
    "battery": getattr(SensorDeviceClass, "BATTERY", "battery"),
    "signal_strength": getattr(SensorDeviceClass, "SIGNAL_STRENGTH", "signal_strength"),
    "energy": getattr(SensorDeviceClass, "ENERGY", "energy"),
    "frequency": getattr(SensorDeviceClass, "FREQUENCY", "frequency"),
    "enum": getattr(SensorDeviceClass, "ENUM", "enum"),
}

_STATE_CLASS_MAP: dict[str, Any] = {
    "measurement": getattr(SensorStateClass, "MEASUREMENT", "measurement"),
    "total": getattr(SensorStateClass, "TOTAL", "total"),
    "total_increasing": getattr(SensorStateClass, "TOTAL_INCREASING", "total_increasing"),
}


def _resolve_unit_and_device_class(unit_str: str) -> tuple[Any, Any]:
    """Map a unit string from ha_metadata or network.unit to (HA unit, inferred device_class)."""
    u = unit_str.strip()
    ul = u.lower()
    if ul in ("km/h", "kph"):
        return UnitOfSpeed.KILOMETERS_PER_HOUR, _DEVICE_CLASS_MAP["speed"]
    if ul == "mph":
        return UnitOfSpeed.MILES_PER_HOUR, _DEVICE_CLASS_MAP["speed"]
    if ul in ("°c", "c"):
        return UnitOfTemperature.CELSIUS, _DEVICE_CLASS_MAP["temperature"]
    if ul in ("°f", "f"):
        return UnitOfTemperature.FAHRENHEIT, _DEVICE_CLASS_MAP["temperature"]
    if ul == "km":
        return UnitOfLength.KILOMETERS, _DEVICE_CLASS_MAP["distance"]
    if ul == "mi":
        return UnitOfLength.MILES, _DEVICE_CLASS_MAP["distance"]
    if ul in ("min", "mins", "minute", "minutes"):
        return _UNIT_MINUTES, _DEVICE_CLASS_MAP["duration"]
    if ul in ("s", "sec", "second", "seconds"):
        return _UNIT_SECONDS, _DEVICE_CLASS_MAP["duration"]
    if ul in ("h", "hr", "hour", "hours"):
        return _UNIT_HOURS, _DEVICE_CLASS_MAP["duration"]
    if ul == "bar":
        return _UNIT_BAR, _DEVICE_CLASS_MAP["pressure"]
    if ul == "psi":
        return _UNIT_PSI, _DEVICE_CLASS_MAP["pressure"]
    if ul == "kpa":
        return _UNIT_KPA, _DEVICE_CLASS_MAP["pressure"]
    if ul == "kwh":
        return _UNIT_KWH, _DEVICE_CLASS_MAP["energy"]
    if ul == "kw":
        return UnitOfPower.KILO_WATT, _DEVICE_CLASS_MAP["power"]
    if ul == "w":
        return _UNIT_WATT, _DEVICE_CLASS_MAP["power"]
    if ul == "a":
        return UnitOfElectricCurrent.AMPERE, _DEVICE_CLASS_MAP["current"]
    if ul == "mv":
        return UnitOfElectricPotential.MILLIVOLT, _DEVICE_CLASS_MAP["voltage"]
    if ul == "v":
        return UnitOfElectricPotential.VOLT, _DEVICE_CLASS_MAP["voltage"]
    if ul == "%":
        return PERCENTAGE, _DEVICE_CLASS_MAP["battery"]
    return u, None


_RETIRED_CLOCK_ENTITY_SUFFIXES: tuple[str, ...] = (
    "_vehicle_day_of_week",
    "_vehicle_clock_hour",
    "_vehicle_clock_minute",
    "_vehicle_gps_time_sync",
    "_vehicle_gps_clock_status",
    "_vehicle_clock_time_format",
    "_vehicle_calendar_year",
    "_vehicle_calendar_month",
    "_vehicle_calendar_day",
    "_vehicle_clock_am_pm",
)

_WEEKDAY_4EB_MASK_MAP: dict[int, str] = {
    0x01: "Sunday",
    0x40: "Monday",
    0x20: "Tuesday",
    0x10: "Wednesday",
    0x08: "Thursday",
    0x04: "Friday",
    0x02: "Saturday",
}

_MONTH_NAMES: tuple[str, ...] = (
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)

_HU_TIME_SETTING_LABELS: dict[int, str] = {
    0: "Not Set",
    1: "Manual / User Time",
    2: "GPS Auto-Time",
}

_HU_CLOCK_STATUS_LABELS: dict[int, str] = {
    1: "Booting Head Unit",
    2: "GPS Available",
    3: "Setting Mode",
    4: "GPS Unavailable",
}

_HU_TIME_FORMAT_LABELS: dict[int, str] = {
    1: "12-Hour",
    2: "24-Hour",
}

_HU_AM_PM_LABELS: dict[int, str] = {
    0: "24h / N/A",
    1: "AM",
    2: "PM",
}

_VALID_TIME_STR_RE = re.compile(r"^\d{1,2}:\d{2}(?:\s*[AP]M)?$", re.IGNORECASE)
_VALID_DATE_STR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _prune_retired_clock_entities(hass: HomeAssistant, entry_id: str) -> None:
    """Remove legacy split 0x4F0/0x4EB clock sensor entries replaced by vehicle_time & vehicle_date."""
    try:
        from homeassistant.helpers import entity_registry as er

        ent_reg = er.async_get(hass)
        if ent_reg is None:
            return
        entries = er.async_entries_for_config_entry(ent_reg, entry_id)
    except Exception:
        return

    for reg_entry in list(entries):
        if getattr(reg_entry, "domain", None) != "sensor":
            continue
        uid = getattr(reg_entry, "unique_id", None) or ""
        if any(uid.endswith(suffix) for suffix in _RETIRED_CLOCK_ENTITY_SUFFIXES):
            ent_reg.async_remove(reg_entry.entity_id)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do sensor entities from config entry."""
    _prune_retired_clock_entities(hass, entry.entry_id)
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[SensorEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "sensor":
            entities.append(CanDoSensorEntity(coordinator, cmd))

    # Add BLE Last Button and RSSI Sensors
    entities.append(CanDoBleLastButtonSensor(coordinator))
    entities.append(CanDoBleBeaconRssiSensor(coordinator))
    entities.append(CanDoBleDeviceRssiSensor(coordinator))

    async_add_entities(entities)


class CanDoBleLastButtonSensor(SensorEntity):
    """Sensor displaying last Bluetooth remote button or chord pressed."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_name = "Last Bluetooth Button Pressed"
    _attr_icon = "mdi:gesture-tap-button"

    def __init__(self, coordinator: CanDoDataCoordinator) -> None:
        """Initialize last button sensor."""
        self.coordinator = coordinator
        self._attr_unique_id = f"{coordinator.device_id}_ble_last_button"
        self._unsub = None

    @property
    def available(self) -> bool:
        """Return True when coordinator bridge is online."""
        return self.coordinator.available

    @property
    def device_info(self):
        """Link to parent CAN Do Bridge device."""
        return DeviceInfo(
            identifiers={(DOMAIN, self.coordinator.effective_device_id)},
            name=f"CAN Do Bridge ({self.coordinator.effective_device_id})",
            manufacturer="CAN Do",
            model="ESP32 Bridge",
            sw_version=VERSION,
        )

    @property
    def native_value(self) -> str | None:
        """Return formatted button / combo state."""
        last = self.coordinator.last_ble_button
        if not last:
            return "None"
        btn = last.get("combo") or last.get("button") or "Unknown"
        action = last.get("action", "press")
        return f"{btn} ({action})"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return button details."""
        last = self.coordinator.last_ble_button or {}
        return {
            "button": last.get("button", ""),
            "combo": last.get("combo", ""),
            "action": last.get("action", ""),
            "address": last.get("address", ""),
            "hold_seconds": last.get("hold_seconds", 0),
        }

    async def async_added_to_hass(self) -> None:
        """Register listener when added to hass."""
        await super().async_added_to_hass()
        self._unsub = self.coordinator.register_ble_button_listener(self.async_write_ha_state)

    async def async_will_remove_from_hass(self) -> None:
        """Unsubscribe listener on remove."""
        if self._unsub:
            self._unsub()
        await super().async_will_remove_from_hass()


class CanDoBleBeaconRssiSensor(SensorEntity):
    """Sensor reporting active BLE beacon signal strength."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_name = "BLE Beacon RSSI"
    _attr_icon = "mdi:signal-distance-variant"
    _attr_device_class = SensorDeviceClass.SIGNAL_STRENGTH
    _attr_native_unit_of_measurement = "dBm"
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, coordinator: CanDoDataCoordinator) -> None:
        """Initialize BLE beacon RSSI sensor."""
        self.coordinator = coordinator
        self._attr_unique_id = f"{coordinator.device_id}_ble_beacon_rssi"
        self._unsub = None

    @property
    def available(self) -> bool:
        """Return True when coordinator bridge is online."""
        return self.coordinator.available

    @property
    def device_info(self):
        """Link to parent CAN Do Bridge device."""
        return DeviceInfo(
            identifiers={(DOMAIN, self.coordinator.effective_device_id)},
            name=f"CAN Do Bridge ({self.coordinator.effective_device_id})",
            manufacturer="CAN Do",
            model="ESP32 Bridge",
            sw_version=VERSION,
        )

    @property
    def native_value(self) -> int | None:
        """Return RSSI integer value."""
        last = self.coordinator.last_ble_beacon
        if not last or not last.get("present", True) or "rssi" not in last:
            return None
        try:
            rssi = int(last["rssi"])
        except (ValueError, TypeError):
            return None
        return None if rssi == 0 else rssi

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return beacon details."""
        last = self.coordinator.last_ble_beacon or {}
        return {
            "uuid": last.get("uuid", ""),
            "mac": last.get("mac", ""),
            "name": last.get("name", ""),
            "major": last.get("major", 0),
            "minor": last.get("minor", 0),
            "event": last.get("event", ""),
            "present": bool(last.get("present", False)),
        }

    async def async_added_to_hass(self) -> None:
        """Register listener when added to hass."""
        await super().async_added_to_hass()
        self._unsub = self.coordinator.register_ble_beacon_listener(self.async_write_ha_state)

    async def async_will_remove_from_hass(self) -> None:
        """Unsubscribe listener on remove."""
        if self._unsub:
            self._unsub()
        await super().async_will_remove_from_hass()


class CanDoBleDeviceRssiSensor(SensorEntity):
    """Sensor reporting active BLE device signal strength."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_name = "BLE Device RSSI"
    _attr_icon = "mdi:signal-distance-variant"
    _attr_device_class = SensorDeviceClass.SIGNAL_STRENGTH
    _attr_native_unit_of_measurement = "dBm"
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, coordinator: CanDoDataCoordinator) -> None:
        """Initialize BLE device RSSI sensor."""
        self.coordinator = coordinator
        self._attr_unique_id = f"{coordinator.device_id}_ble_device_rssi"
        self._unsub = None

    @property
    def available(self) -> bool:
        """Return True when coordinator bridge is online."""
        return self.coordinator.available

    @property
    def device_info(self):
        """Link to parent CAN Do Bridge device."""
        return DeviceInfo(
            identifiers={(DOMAIN, self.coordinator.effective_device_id)},
            name=f"CAN Do Bridge ({self.coordinator.effective_device_id})",
            manufacturer="CAN Do",
            model="ESP32 Bridge",
            sw_version=VERSION,
        )

    @property
    def native_value(self) -> int | None:
        """Return RSSI integer value."""
        last = self.coordinator.last_ble_device
        if not last or "rssi" not in last:
            return None
        try:
            rssi = int(last["rssi"])
        except (ValueError, TypeError):
            return None
        return None if rssi == 0 else rssi

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return device details."""
        last = self.coordinator.last_ble_device or {}
        return {
            "address": last.get("address", ""),
            "name": last.get("name", ""),
        }

    async def async_added_to_hass(self) -> None:
        """Register listener when added to hass."""
        await super().async_added_to_hass()
        self._unsub = self.coordinator.register_ble_device_listener(self.async_write_ha_state)

    async def async_will_remove_from_hass(self) -> None:
        """Unsubscribe listener on remove."""
        if self._unsub:
            self._unsub()
        await super().async_will_remove_from_hass()



class CanDoSensorEntity(CanDoEntity, SensorEntity):
    """Sensor entity decoding vehicle telemetry and status from CAN."""

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize sensor entity."""
        super().__init__(coordinator, command)
        self._last_native_val: Any = None
        self._last_clock_attrs: dict[str, Any] = {}
        self._last_date_attrs: dict[str, Any] = {}

        ha_meta = command.get("ha_metadata") or {}
        net = command.get("network") or {}
        options = command.get("options") or []
        cid = self.entity_id_str.lower()

        meta_dc_raw = ha_meta.get("device_class")
        meta_sc_raw = ha_meta.get("state_class")
        meta_unit_raw = ha_meta.get("unit_of_measurement")
        net_unit_raw = net.get("unit")

        meta_dc = str(meta_dc_raw).strip().lower() if meta_dc_raw not in (None, "") else ""
        meta_sc = str(meta_sc_raw).strip().lower() if meta_sc_raw not in (None, "") else ""
        raw_unit = (
            str(meta_unit_raw).strip()
            if meta_unit_raw not in (None, "")
            else (str(net_unit_raw).strip() if net_unit_raw not in (None, "") else "")
        )

        # Entities with discrete text options and no declared numeric metadata/unit
        # (or explicit enum device_class) must never receive numeric state_class or units.
        has_text_options = any(
            isinstance(opt, dict) and bool(opt.get("label")) for opt in options
        )
        has_declared_numeric_meta = bool(
            raw_unit or (meta_dc and meta_dc != "enum") or meta_sc
        )
        is_discrete_text_sensor = meta_dc == "enum" or (
            has_text_options and not has_declared_numeric_meta
        )
        self._is_discrete_text_sensor: bool = is_discrete_text_sensor

        if meta_dc == "enum":
            self._attr_device_class = _DEVICE_CLASS_MAP["enum"]
        elif not is_discrete_text_sensor:
            resolved_unit: Any = None
            inferred_dc: Any = None
            if raw_unit:
                resolved_unit, inferred_dc = _resolve_unit_and_device_class(raw_unit)

            resolved_dc: Any = (
                _DEVICE_CLASS_MAP.get(meta_dc, meta_dc) if meta_dc else inferred_dc
            )
            resolved_sc: Any = (
                _STATE_CLASS_MAP.get(meta_sc, meta_sc) if meta_sc else None
            )

            # Only fall back to ID heuristics when neither ha_metadata nor network.unit declared anything
            if resolved_dc is None and resolved_unit is None and resolved_sc is None:
                if "cluster_vehicle_speed" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["speed"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = UnitOfSpeed.KILOMETERS_PER_HOUR
                elif "temp" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["temperature"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = UnitOfTemperature.CELSIUS
                elif "odometer" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["distance"]
                    resolved_sc = SensorStateClass.TOTAL_INCREASING
                    resolved_unit = UnitOfLength.KILOMETERS
                elif "power" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["power"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = UnitOfPower.KILO_WATT
                elif "current" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["current"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = UnitOfElectricCurrent.AMPERE
                elif "delta" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["voltage"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = UnitOfElectricPotential.MILLIVOLT
                elif "soc" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["battery"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = PERCENTAGE
                elif "voltage" in cid:
                    resolved_dc = _DEVICE_CLASS_MAP["voltage"]
                    resolved_sc = SensorStateClass.MEASUREMENT
                    resolved_unit = UnitOfElectricPotential.VOLT

            if resolved_sc is None and (resolved_unit is not None or resolved_dc is not None):
                if resolved_dc == _DEVICE_CLASS_MAP["distance"] and "odometer" in cid:
                    resolved_sc = SensorStateClass.TOTAL_INCREASING
                else:
                    resolved_sc = SensorStateClass.MEASUREMENT

            if resolved_dc is not None:
                self._attr_device_class = resolved_dc
            if resolved_sc is not None:
                self._attr_state_class = resolved_sc
            if resolved_unit is not None:
                self._attr_native_unit_of_measurement = resolved_unit

            if cid in ("ev_trip_efficiency", "ev_accumulated_efficiency"):
                units = getattr(getattr(coordinator.hass, "config", None), "units", None)
                is_imperial = (
                    getattr(units, "length_unit", None) == UnitOfLength.MILES
                    or getattr(units, "temperature_unit", None) == UnitOfTemperature.FAHRENHEIT
                )
                self._attr_native_unit_of_measurement = "mi/kWh" if is_imperial else "km/kWh"
                self._attr_state_class = SensorStateClass.MEASUREMENT

            if cid == "ev_scheduled_climate_target_temp":
                units = getattr(getattr(coordinator.hass, "config", None), "units", None)
                is_f = getattr(units, "temperature_unit", None) == UnitOfTemperature.FAHRENHEIT
                self._attr_native_unit_of_measurement = UnitOfTemperature.FAHRENHEIT if is_f else UnitOfTemperature.CELSIUS
                self._attr_device_class = SensorDeviceClass.TEMPERATURE

    def _match_discrete_options(self, payload: list[int]) -> str | None:
        """Match raw CAN payload against catalog option conditions or evaluate rules."""
        for opt in self.command.get("options", []):
            if option_matches(payload, opt, self.command):
                return opt.get("label")

            evaluate = opt.get("evaluate")
            if evaluate:
                byte_str = evaluate.get("byte", "")
                op = str(evaluate.get("operator", "")).strip().lower()
                val, _ = parse_hex_val(evaluate.get("value", 0))
                eval_len = evaluate.get("byte_length", 1)
                eval_endian = evaluate.get("endianness", DEFAULT_ENDIANNESS)
                idx = get_d_index(byte_str)
                actual = decode_can_uint(
                    payload,
                    idx,
                    eval_len,
                    eval_endian,
                    mask=evaluate.get("mask"),
                )
                if actual is not None:
                    if (
                        (op in ("greater_than", ">") and actual > val)
                        or (op in ("less_than", "<") and actual < val)
                        or (op in ("greater_than_or_equal", ">=") and actual >= val)
                        or (op in ("less_than_or_equal", "<=") and actual <= val)
                        or (op in ("equal", "eq", "==", "=") and actual == val)
                        or (op in ("not_equal", "!=") and actual != val)
                    ):
                        return opt.get("label")
        return None

    @property
    def native_value(self) -> Any:
        """Return the current sensor state with human-interpreted values."""
        direct_entity_val = self.coordinator.get_can_state(self.entity_id_str)
        cid = self.entity_id_str.lower()
        is_outdoor_temp = (
            cid in ("outdoor_temperature", "cond_ambient_temperature", "ambient_temperature")
            or "ambient_temp" in cid
            or (bool(self.state_can_id) and self.state_can_id.lower() in ("0x31c", "0x226") and "temp" in cid)
        )
        if is_outdoor_temp:
            temp_c: float | None = None
            prefer_direct_temp = self.coordinator.prefer_direct_state(
                self.entity_id_str, ("0x31c", "0x227", "0x226")
            )
            if prefer_direct_temp:
                if isinstance(direct_entity_val, (int, float)) and not isinstance(direct_entity_val, bool):
                    val = float(direct_entity_val)
                    if -40.0 <= val <= 60.0:
                        temp_c = val
                elif isinstance(direct_entity_val, str):
                    m = re.search(r"[-+]?\d*\.?\d+", direct_entity_val)
                    if m:
                        try:
                            val = float(m.group(0))
                            if -40.0 <= val <= 60.0:
                                temp_c = val
                        except ValueError:
                            pass
            if temp_c is None:
                temp_c = decode_outdoor_temperature_c(
                    self.coordinator.get_can_payload("0x31c"),
                    self.coordinator.get_can_payload("0x227"),
                    self.coordinator.get_can_payload("0x226"),
                )
            if temp_c is not None:
                if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                    return round(temp_c * 1.8 + 32.0, 1)
                return round(temp_c, 1)
            return self._last_native_val

        is_charging_power = (
            ("charging_power" in cid and (not self.state_can_id or self.state_can_id.lower() in ("0x30e", "0x258", "0x259")))
            or (bool(self.state_can_id) and self.state_can_id.lower() in ("0x30e", "0x258", "0x259"))
        )
        if is_charging_power:
            prefer_direct_power = self.coordinator.prefer_direct_state(
                self.entity_id_str, ("0x258", "0x259", "0x30e")
            )
            if prefer_direct_power:
                if isinstance(direct_entity_val, (int, float)) and not isinstance(direct_entity_val, bool) and math.isfinite(direct_entity_val):
                    return round(float(direct_entity_val), 2)
                if isinstance(direct_entity_val, str):
                    m = re.search(r"[-+]?\d*\.?\d+", direct_entity_val)
                    if m:
                        try:
                            num_val = float(m.group(0))
                            if math.isfinite(num_val):
                                return int(num_val) if num_val.is_integer() else round(num_val, 2)
                        except ValueError:
                            pass
            vcms_byte = (self.command.get("network") or {}).get("state_byte", "D7")
            decoded_kw = decode_charging_power_kw(
                self.coordinator.get_can_payload("0x258"),
                self.coordinator.get_can_payload("0x259"),
                self.coordinator.get_can_payload("0x30e"),
                vcms_byte,
            )
            if decoded_kw is not None:
                return decoded_kw
            return self._last_native_val

        # E-GMP TPMS Live Tire Pressures (0x3A1 D5-D8: 1 PSI/bit, 0xFF = parked/unavailable)
        if cid.startswith("tpms_pressure_") or (
            bool(self.state_can_id)
            and self.state_can_id.lower() == "0x3a1"
            and getattr(self, "_attr_device_class", None) == _DEVICE_CLASS_MAP["pressure"]
        ):
            def _parse_direct_psi(raw_val: Any) -> int | None:
                if isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool) and math.isfinite(raw_val):
                    v = round(float(raw_val))
                    return int(v) if 0 < v < 255 else None
                if isinstance(raw_val, str):
                    m = re.search(r"\d+(?:\.\d+)?", raw_val)
                    if m:
                        try:
                            v = round(float(m.group(0)))
                            return int(v) if 0 < v < 255 else None
                        except ValueError:
                            return None
                return None

            direct_psi = _parse_direct_psi(direct_entity_val)
            if direct_psi is not None and self.coordinator.prefer_direct_state(
                self.entity_id_str, self.state_can_id or "0x3a1"
            ):
                return direct_psi

            p_3a1 = self.coordinator.get_can_payload(self.state_can_id or "0x3a1")
            if isinstance(p_3a1, list):
                state_byte = (self.command.get("network") or {}).get("state_byte", "")
                idx = get_d_index(state_byte) if state_byte else -1
                if idx < 0:
                    idx = {"tpms_pressure_fl": 4, "tpms_pressure_fr": 5, "tpms_pressure_rl": 6, "tpms_pressure_rr": 7}.get(cid, -1)
                if 0 <= idx < len(p_3a1):
                    raw_psi = p_3a1[idx]
                    if 0 < raw_psi < 0xFF:
                        return int(raw_psi)

            # When 0x3A1 reports 0xFF (parked), keep last in-memory value or fall back to firmware-retained PSI
            if self._last_native_val is not None:
                return self._last_native_val
            if direct_psi is not None:
                return direct_psi
            return None

        # E-GMP Grouped Vehicle Time sensor (0x4F0 HU_CLOCK_PE_02: local time + format + GPS sync/status attributes)
        if cid == "vehicle_time":
            def _parse_direct_time(raw_val: Any) -> str | None:
                if isinstance(raw_val, str):
                    s = raw_val.strip()
                    if _VALID_TIME_STR_RE.fullmatch(s):
                        return s
                return None

            direct_time = _parse_direct_time(direct_entity_val)
            if direct_time is not None and self.coordinator.prefer_direct_state(
                self.entity_id_str, self.state_can_id or "0x4f0"
            ):
                return direct_time

            p_4f0 = self.coordinator.get_can_payload(self.state_can_id or "0x4f0")
            if isinstance(p_4f0, list) and len(p_4f0) >= 3:
                hour = p_4f0[1]
                minute = p_4f0[2]
                if hour <= 23 and minute <= 59:
                    time_format = (p_4f0[0] >> 6) & 0x03
                    am_pm_code = (p_4f0[7] & 0x03) if len(p_4f0) >= 8 else 0
                    if time_format == 1:
                        h12 = 12 if (hour % 12) == 0 else (hour % 12)
                        am_pm_str = (
                            "AM" if am_pm_code == 1
                            else ("PM" if am_pm_code == 2 else ("PM" if hour >= 12 else "AM"))
                        )
                        return f"{h12}:{minute:02d} {am_pm_str}"
                    return f"{hour:02d}:{minute:02d}"

            # Ignore 0xFF / standby invalid sentinels: keep last valid time or fall back to retained direct state
            if self._last_native_val is not None:
                return self._last_native_val
            if direct_time is not None:
                return direct_time
            return None

        # E-GMP Grouped Vehicle Date sensor (0x4F0 HU_CLOCK_PE_02 calendar + 0x4EB day-of-week attributes)
        if cid == "vehicle_date":
            def _parse_direct_date(raw_val: Any) -> str | None:
                if isinstance(raw_val, str):
                    s = raw_val.strip()
                    if _VALID_DATE_STR_RE.fullmatch(s):
                        try:
                            y_s, m_s, d_s = s.split("-")
                            date(int(y_s), int(m_s), int(d_s))
                            return s
                        except ValueError:
                            return None
                return None

            direct_date = _parse_direct_date(direct_entity_val)
            if direct_date is not None and self.coordinator.prefer_direct_state(
                self.entity_id_str, self.state_can_id or "0x4f0"
            ):
                return direct_date

            p_4f0 = self.coordinator.get_can_payload(self.state_can_id or "0x4f0")
            if isinstance(p_4f0, list) and len(p_4f0) >= 7:
                century = (p_4f0[4] >> 6) & 0x03
                month = (p_4f0[4] >> 2) & 0x0F
                year_mod = p_4f0[5]
                day = p_4f0[6]
                if century <= 2 and year_mod <= 99 and 1 <= month <= 12 and 1 <= day <= 31:
                    full_year = 1900 + century * 100 + year_mod
                    try:
                        date(full_year, month, day)
                        return f"{full_year:04d}-{month:02d}-{day:02d}"
                    except ValueError:
                        pass

            # Ignore 0xFF / standby invalid sentinels: keep last valid date or fall back to retained direct state
            if self._last_native_val is not None:
                return self._last_native_val
            if direct_date is not None:
                return direct_date
            return None

        if (
            self.coordinator.prefer_direct_state(self.entity_id_str, self.state_can_id)
            and isinstance(direct_entity_val, (int, float))
            and not isinstance(direct_entity_val, bool)
            and math.isfinite(direct_entity_val)
        ):
            return round(float(direct_entity_val), 2)

        if "bms" in cid:
            bms_aliases = {
                "bms_hv_voltage": "bms_hv_v",
                "bms_hv_v": "bms_hv_voltage",
                "bms_hv_current": "bms_hv_a",
                "bms_hv_a": "bms_hv_current",
                "bms_hv_power_kw": "bms_hv_kw",
                "bms_hv_kw": "bms_hv_power_kw",
            }
            alias = bms_aliases.get(cid)
            if alias:
                alias_val = self.coordinator.get_can_state(alias)
                if isinstance(alias_val, (int, float)) and not isinstance(alias_val, bool):
                    return round(float(alias_val), 2)
                if direct_entity_val is None:
                    direct_entity_val = alias_val

            # Passive E-GMP CAN fallbacks when UDS 0x7EC direct float telemetry is absent
            if direct_entity_val is None:
                if cid == "bms_display_soc":
                    p_2fc = self.coordinator.get_can_payload("0x2fc")
                    if isinstance(p_2fc, list) and len(p_2fc) >= 8 and p_2fc[7] <= 200:
                        return round(p_2fc[7] * 0.5, 1)
                elif cid in ("bms_hv_voltage", "bms_hv_v"):
                    p_237 = self.coordinator.get_can_payload("0x237")
                    if isinstance(p_237, list) and len(p_237) >= 7:
                        raw_v = p_237[5] | (p_237[6] << 8)
                        if 1000 <= raw_v <= 9500:
                            return round(raw_v * 0.1, 1)
                    p_258 = self.coordinator.get_can_payload("0x258")
                    if isinstance(p_258, list) and len(p_258) >= 3:
                        raw_v = p_258[1] | (p_258[2] << 8)
                        if 1000 <= raw_v <= 9500:
                            return round(raw_v * 0.1, 1)
                elif cid in ("bms_hv_current", "bms_hv_a"):
                    p_258 = self.coordinator.get_can_payload("0x258")
                    p_259 = self.coordinator.get_can_payload("0x259")
                    if (
                        isinstance(p_258, list)
                        and len(p_258) >= 3
                        and isinstance(p_259, list)
                        and len(p_259) >= 2
                    ):
                        raw_v = p_258[1] | (p_258[2] << 8)
                        raw_a = p_259[0] | (p_259[1] << 8)
                        if 1000 <= raw_v <= 9500 and 0 < raw_a <= 50000:
                            return round(-raw_a * 0.01, 2)
                    # Passive I-CAN BMS_02_100ms_2 HV current: 0x2FC D1-D2 signed int16 LE * 0.1 A (CR_Bms_BatI_A)
                    p_2fc = self.coordinator.get_can_payload("0x2fc")
                    if isinstance(p_2fc, list) and len(p_2fc) >= 2:
                        raw_u = p_2fc[0] | (p_2fc[1] << 8)
                        raw_i = raw_u - 65536 if raw_u >= 32768 else raw_u
                        if raw_i != 0 and -12000 <= raw_i <= 12000:
                            return round(raw_i * 0.1, 1)
                elif cid in ("bms_hv_power_kw", "bms_hv_kw"):
                    chg_kw = decode_charging_power_kw(
                        self.coordinator.get_can_payload("0x258"),
                        self.coordinator.get_can_payload("0x259"),
                        self.coordinator.get_can_payload("0x30e"),
                    )
                    if chg_kw is not None and chg_kw > 0:
                        return round(-float(chg_kw), 2)
                    # Passive I-CAN HV Power: 0x237 D6-D7 (0.1 V) * 0x2FC D1-D2 (0.1 A) / 1000
                    p_237 = self.coordinator.get_can_payload("0x237")
                    p_2fc = self.coordinator.get_can_payload("0x2fc")
                    if isinstance(p_237, list) and len(p_237) >= 7 and isinstance(p_2fc, list) and len(p_2fc) >= 2:
                        raw_v = p_237[5] | (p_237[6] << 8)
                        raw_u = p_2fc[0] | (p_2fc[1] << 8)
                        raw_i = raw_u - 65536 if raw_u >= 32768 else raw_u
                        if 1000 <= raw_v <= 9500 and raw_i != 0 and -12000 <= raw_i <= 12000:
                            return round((raw_v * 0.1) * (raw_i * 0.1) / 1000.0, 2)
                elif cid in ("bms_temp_min_c", "bms_temp_max_c"):
                    p_152 = self.coordinator.get_can_payload("0x152")
                    if isinstance(p_152, list) and len(p_152) >= 2:
                        raw_t = p_152[0] if cid == "bms_temp_min_c" else p_152[1]
                        temp_c = float(raw_t if raw_t < 128 else raw_t - 256)
                        if -40.0 <= temp_c <= 100.0:
                            if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                                return round(temp_c * 1.8 + 32.0, 1)
                            return temp_c
                elif cid == "bms_cell_delta_mv":
                    p_2fb = self.coordinator.get_can_payload("0x2fb")
                    if isinstance(p_2fb, list) and len(p_2fb) >= 8:
                        min_r, max_r = p_2fb[6], p_2fb[7]
                        if 125 <= min_r <= max_r <= 225:
                            return (max_r - min_r) * 20

        if ("12v" in cid or "aux" in cid) and "soc" not in cid:
            for aux_key in ("cond_aux_12v_battery", "vbat"):
                aux_val = self.coordinator.get_can_state(aux_key)
                if isinstance(aux_val, (int, float)) and not isinstance(aux_val, bool):
                    val = round(float(aux_val), 1)
                    if 8.0 <= val <= 16.5:
                        return val

        payload = None
        if self.state_can_id and self.state_can_id.lower() == "0x7ec" and cid.startswith("bms_"):
            payload = direct_entity_val
        else:
            if self.state_can_id:
                payload = self.coordinator.get_can_payload(self.state_can_id)
            if payload is None:
                payload = direct_entity_val

        if payload is None and ("12v" in cid or "aux" in cid) and "soc" not in cid:
            payload = self.coordinator.get_can_payload("0x1cf")
            if payload is None:
                p_2fc = self.coordinator.get_can_payload("0x2fc")
                if isinstance(p_2fc, list) and len(p_2fc) >= 7:
                    val_2fc = round(p_2fc[6] * 0.1, 1)
                    if 8.0 <= val_2fc <= 16.5:
                        return val_2fc

        if payload is None and cid == "bms_cell_extremes_voltage":
            p_2fb = self.coordinator.get_can_payload("0x2fb")
            if isinstance(p_2fb, list) and len(p_2fb) >= 8 and 125 <= p_2fb[6] <= p_2fb[7] <= 225:
                return round(p_2fb[7] * 0.02, 2)
            p_5d6 = self.coordinator.get_can_payload("0x5d6")
            if isinstance(p_5d6, list) and len(p_5d6) >= 1 and p_5d6[0] > 0:
                return round(p_5d6[0] * 0.02, 2)

        if payload is None and cid == "bms_module_extremes_temp":
            p_152 = self.coordinator.get_can_payload("0x152")
            if isinstance(p_152, list) and len(p_152) >= 2:
                raw_max = p_152[1]
                temp_c = float(raw_max if raw_max < 128 else raw_max - 256)
                if -40.0 <= temp_c <= 100.0:
                    if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                        return round(temp_c * 1.8 + 32.0, 1)
                    return temp_c
            p_5d7 = self.coordinator.get_can_payload("0x5d7")
            if isinstance(p_5d7, list) and len(p_5d7) >= 1 and 0 < p_5d7[0] < 255:
                temp_c = float(p_5d7[0] - 40)
                if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                    return round(temp_c * 1.8 + 32.0, 1)
                return temp_c

        if cid == "ev_distance_to_empty":
            p_2b7 = self.coordinator.get_can_payload("0x2b7")
            if isinstance(p_2b7, list) and len(p_2b7) >= 2:
                dte_km = p_2b7[0] | (p_2b7[1] << 8)
                if 1 <= dte_km <= 999:
                    if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfLength.MILES:
                        return round(dte_km * 0.621371192, 1)
                    return dte_km
            if isinstance(payload, list) and len(payload) >= 6:
                dte_km = payload[4] | (payload[5] << 8)
                if 1 <= dte_km <= 999:
                    if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfLength.MILES:
                        return round(dte_km * 0.621371192, 1)
                    return dte_km

        if cid in ("ev_trip_efficiency", "ev_accumulated_efficiency"):
            target_unit = str(getattr(self, "_attr_native_unit_of_measurement", None) or "km/kWh")
            kind = "accumulated" if cid == "ev_accumulated_efficiency" else "trip"
            p_2ff = self.coordinator.get_can_payload("0x2ff")
            p_226 = self.coordinator.get_can_payload("0x226")
            decoded_eff, _, _ = decode_ev_efficiency(p_2ff, p_226, kind=kind, target_unit=target_unit)
            if decoded_eff is not None:
                return decoded_eff
            if isinstance(payload, str):
                m = re.match(
                    r"^\s*(\d+(?:\.\d+)?)\s*(mi/kwh|km/kwh|kwh/100km)\s*$",
                    payload.strip(),
                    re.IGNORECASE,
                )
                if m:
                    converted = convert_ev_efficiency(float(m.group(1)), m.group(2), target_unit)
                    if converted is not None:
                        return converted
            return self._last_native_val

        if cid == "ev_departure_schedule_1":
            decoded = decode_departure_schedule(self.coordinator.get_can_payload("0x2ab"), slot=1)
            return decoded if decoded is not None else self._last_native_val

        if cid == "ev_departure_schedule_2":
            decoded = decode_departure_schedule(
                self.coordinator.get_can_payload("0x2ab"),
                self.coordinator.get_can_payload("0x2ac"),
                slot=2,
            )
            return decoded if decoded is not None else self._last_native_val

        if cid == "ev_off_peak_window":
            decoded = decode_off_peak_window(self.coordinator.get_can_payload("0x2ac"))
            return decoded if decoded is not None else self._last_native_val

        if cid == "ev_scheduled_climate_target_temp":
            target_unit = str(getattr(self, "_attr_native_unit_of_measurement", None) or "°C")
            decoded = decode_scheduled_climate_temp(
                self.coordinator.get_can_payload("0x2ac"),
                self.coordinator.get_can_payload("0x2ad"),
                target_unit=target_unit,
            )
            return decoded if decoded is not None else self._last_native_val

        if not payload and payload != 0:
            return self._last_native_val

        net = self.command.get("network", {})
        is_numeric_sensor = (
            getattr(self, "_attr_state_class", None) is not None
            or getattr(self, "_attr_native_unit_of_measurement", None) is not None
        )

        # 0. Direct numeric float or int payload (UDS telemetry or hardware ADC)
        if isinstance(payload, (int, float)) and not isinstance(payload, bool) and math.isfinite(payload):
            return round(float(payload), 2)

        # 0A. Direct decoded string telemetry from WiCAN (e.g. "13.4 V", "50%", "88735", "0 km/h")
        if isinstance(payload, str):
            p_lower = payload.strip().lower()
            if not is_numeric_sensor:
                if cid == "cond_charging":
                    if p_lower in ("charging", "active"):
                        return "Charging In Progress"
                    if p_lower in ("inactive", "not charging", "disconnected"):
                        return "Not Charging / Disconnected"

                for opt in self.command.get("options", []):
                    opt_label = opt.get("label", "")
                    ol_lower = opt_label.lower()
                    if ol_lower == p_lower or (p_lower in ol_lower and len(p_lower) >= 4):
                        return opt_label

            if not self._is_discrete_text_sensor:
                m = re.search(r"[-+]?\d*\.?\d+", payload)
                if m:
                    try:
                        num_val = float(m.group(0))
                        if math.isfinite(num_val):
                            return int(num_val) if num_val.is_integer() else round(num_val, 2)
                    except ValueError:
                        pass

            if is_numeric_sensor:
                return self._last_native_val
            return payload

        if not isinstance(payload, list):
            return self._last_native_val

        # 1. Specialized Decoders
        # 1.0 Navigation Charger Preconditioning Route Status (0x4ED, 200 ms cyclic from HU):
        # D6[7:0]+D7[2:0] = 11-bit routeDis (0x7FF=no route), D7[7:3]+D8[4:0] = 10-bit remainMin (0x3FF=no route)
        if cid == "navigation_precond_status" or (self.state_can_id and self.state_can_id.lower() == "0x4ed"):
            if len(payload) >= 8:
                route_dis = payload[5] | ((payload[6] & 0x07) << 8)
                remain_min = ((payload[6] >> 3) & 0x1F) | ((payload[7] & 0x1F) << 5)
                if route_dis != 0x7FF or remain_min != 0x3FF:
                    return "Charger Route Active"
                return "No Charger Route"
            return self._last_native_val

        # 1A. V2L Minimum Discharge Limit (0x151 Byte D7: factor 0.5 %)
        if cid == "v2l_minimum_charge_limit" or ("v2l" in cid and "limit" in cid) or (self.state_can_id and self.state_can_id.lower() == "0x151"):
            if isinstance(payload, list):
                for idx in (6, 7):
                    if idx < len(payload):
                        raw = payload[idx]
                        if 0x20 <= raw <= 0xB0:
                            return round(raw * 0.5)

        # 1B. Cluster Vehicle Road Speed (0x1AC Byte D1 = kph)
        if "cluster_vehicle_speed" in cid or (self.state_can_id and self.state_can_id.lower() == "0x1ac" and "speed" in cid):
            if len(payload) >= 1:
                return int(payload[0])

        # 1C. Climate Target Temperatures (0x380: D1-D3 CRC16 + counter, D4/D5=Driver °C/°F, D6/D7=Passenger °C/°F)
        if "temp" in cid and self.state_can_id and self.state_can_id.lower() == "0x380":
            state_byte = net.get("state_byte", "D5")
            idx = get_d_index(state_byte)
            is_f = getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT
            # Legacy D2/D3 layout only when no CRC/counter is present (D1 == 0 and D4..D7 == 0).
            is_legacy = (
                len(payload) >= 4
                and payload[0] == 0
                and all(payload[i] == 0 for i in range(3, min(7, len(payload))))
            )
            if is_legacy:
                candidate_idxs = [1] if idx in (1, 3, 4) else [2]
            elif idx in (1, 3, 4):
                candidate_idxs = [4, 3] if is_f else [3, 4]
            else:
                candidate_idxs = [6, 5] if is_f else [5, 6]
            for cand in candidate_idxs:
                if 0 <= cand < len(payload) and 0x06 <= payload[cand] <= 0x1A:
                    idx = cand
                    break
            if 0 <= idx < len(payload):
                raw = payload[idx]
                if 0x06 <= raw <= 0x1A:
                    # 0x06 = 17.0°C / 62°F, each step is 0.5°C / 1°F
                    if is_f:
                        return 62 + (raw - 0x06)
                    return round(17.0 + (raw - 0x06) * 0.5, 1)

        # 1D. 12V IBS SoC (0x410 Byte D3 = 0..100%) & Live Cluster Illumination Level (0x1AB Byte D6[7:3] = 1..21)
        if cid == "aux_12v_battery_soc" or (self.state_can_id and self.state_can_id.lower() == "0x410" and "soc" in cid):
            if len(payload) >= 3 and payload[2] <= 100:
                return int(payload[2])
            return self._last_native_val

        if cid == "cluster_brightness_level" or (self.state_can_id and self.state_can_id.lower() == "0x1ab"):
            if len(payload) >= 6:
                lvl = (payload[5] >> 3) & 0x1F
                if 1 <= lvl <= 21:
                    return int(lvl)
            return self._last_native_val

        # 1D2. Navigation Speed Limit (0x4A3 SLIF_INFO: B1=speedLimit, B0:0xC0=spdUnit)
        if cid == "nav_speed_limit" or (self.state_can_id and self.state_can_id.lower() == "0x4a3"):
            if len(payload) >= 2:
                spd = payload[1]
                if spd == 0xFF or spd == 0:
                    return "None"
                unit_bits = (payload[0] >> 6) & 0x03
                unit_str = "mph" if unit_bits == 1 else "km/h"
                return f"{spd} {unit_str}"
            return self._last_native_val

        # 1D3. Default Border Speed Limits (0x4A4 ISLW_INFO: B0=motorway, B1=country, B2=town)
        if cid == "nav_border_speed_limits" or (self.state_can_id and self.state_can_id.lower() == "0x4a4"):
            if len(payload) >= 3:
                parts = []
                if payload[0] != 0xFF:
                    parts.append(f"Motorway {payload[0]}")
                if payload[1] != 0xFF:
                    parts.append(f"Rural {payload[1]}")
                if payload[2] != 0xFF:
                    parts.append(f"Town {payload[2]}")
                return " / ".join(parts) if parts else "None"
            return self._last_native_val

        # 1D4. Speed Camera & Hazard Alert (0x4E7 TBT_TRAP_INFO + ISLA_ADD_C)
        if cid == "nav_speed_camera_alert" or (self.state_can_id and self.state_can_id.lower() == "0x4e7"):
            if len(payload) >= 8:
                cam = ((payload[0] >> 4) & 0x0F) | ((payload[1] & 0x0F) << 4)
                wz = (payload[3] >> 4) & 0x0F
                cw = payload[4] & 0x0F
                spd = payload[7]
                alerts = []
                if cam != 0xFF and cam != 0:
                    alerts.append(f"Camera #{cam} ({spd})" if spd else f"Camera #{cam}")
                if wz != 0x0F and wz != 0:
                    wz_names = {1: "Black Spot", 4: "Falling Rocks"}
                    alerts.append(wz_names.get(wz, f"Hazard #{wz}"))
                if cw in (1, 2, 3, 4):
                    cw_names = {1: "Right Curve", 2: "Left Curve", 3: "Right Cont Curve", 4: "Left Cont Curve"}
                    alerts.append(cw_names[cw])
                return " · ".join(alerts) if alerts else "None"
            return self._last_native_val

        # 1D5. Speed Camera / Hazard Countdown Distance (0x641 WARN_DIST)
        if cid == "nav_hazard_distance" or (self.state_can_id and self.state_can_id.lower() == "0x641"):
            if len(payload) >= 3:
                dist_int = payload[0] | (payload[1] << 8)
                if dist_int == 0xFFFF:
                    return "Hidden"
                unit = payload[2] & 0x0F
                tenths = (payload[2] >> 4) & 0x0F
                unit_map = {0: "m", 1: "km", 2: "mi", 3: "ft"}
                unit_str = unit_map.get(unit, "m")
                if unit in (1, 2) and tenths <= 9:
                    return f"{dist_int}.{tenths} {unit_str}"
                return f"{dist_int} {unit_str}"
            return self._last_native_val

        # 1E2. BMS Cell Extremes Voltage (0x2FB primary: D7=Min, D8=Max * 0.02V; legacy fallback 0x5D6 D1=Max)
        if cid == "bms_cell_extremes_voltage" or (self.state_can_id and self.state_can_id.lower() in ("0x2fb", "0x5d6")):
            if self.state_can_id and self.state_can_id.lower() == "0x5d6":
                if len(payload) >= 1 and payload[0] > 0:
                    return round(payload[0] * 0.02, 2)
            elif len(payload) >= 8 and 125 <= payload[6] <= payload[7] <= 225:
                return round(payload[7] * 0.02, 2)
            elif len(payload) >= 1 and payload[0] > 0:
                return round(payload[0] * 0.02, 2)

        # 1E3. BMS Module Extremes Temperature (0x152 primary: D1=Min, D2=Max signed °C; legacy fallback 0x5D7 D1-40)
        if cid == "bms_module_extremes_temp" or (self.state_can_id and self.state_can_id.lower() == "0x5d7"):
            if self.state_can_id and self.state_can_id.lower() == "0x5d7":
                if len(payload) >= 1 and 0 < payload[0] < 255:
                    temp_c = float(payload[0] - 40)
                    if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                        return round(temp_c * 1.8 + 32, 1)
                    return temp_c
            elif len(payload) >= 2:
                raw_max = payload[1]
                temp_c = float(raw_max if raw_max < 128 else raw_max - 256)
                if -40.0 <= temp_c <= 100.0:
                    if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                        return round(temp_c * 1.8 + 32, 1)
                    return temp_c

        # 1E. HV Battery Module Temperatures (0x152: Byte D1=Min, D2=Max signed deg C)
        if "battery_temp" in cid or cid == "hv_battery_temperatures" or (self.state_can_id and self.state_can_id.lower() == "0x152" and "temp" in cid):
            if len(payload) >= 1:
                raw = payload[0]
                temp_c = float(raw if raw < 128 else raw - 256)
                if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfTemperature.FAHRENHEIT:
                    return round(temp_c * 1.8 + 32, 1)
                return temp_c

        # 1F. High Voltage Battery SOC (0x2FC: Byte D8 = factor 0.5 %, [B7])
        if ("soc" in cid and cid != "aux_12v_battery_soc") or cid == "cond_hv_battery_soc" or (self.state_can_id and self.state_can_id.lower() == "0x2fc" and "soc" in cid):
            if len(payload) >= 8:
                raw = payload[7]
                return round(raw * 0.5, 1)

        # 1G. Vehicle Odometer (0x227: 24-bit Little Endian across D2-D4 in 0.1 km units)
        if "odometer" in cid or cid == "vehicle_odometer" or (self.state_can_id and self.state_can_id.lower() == "0x227"):
            # In E-GMP 0x227: D1 is counter/sub-status (0x9F).
            # Cumulative odometer is 24-bit Little Endian across D2-D4 (payload[1..3]) in tenths of a kilometer (0.1 km).
            # Example: raw 871417 = 87,141.7 km = 54,147.3 miles.
            if len(payload) >= 4:
                raw_val = payload[1] | (payload[2] << 8) | (payload[3] << 16)
            elif len(payload) >= 3:
                raw_val = payload[1] | (payload[2] << 8)
            else:
                raw_val = 0

            if raw_val > 0:
                km_val = raw_val * 0.1
                if getattr(self, "_attr_native_unit_of_measurement", None) == UnitOfLength.MILES:
                    return round(km_val * 0.621371192, 1)
                return round(km_val, 1)

        # 1H. 12V Auxiliary Battery Voltage (MeatPi WiCAN Hardware ADC float or CAN frame fallback)
        if (("12v" in cid or "aux" in cid) and "soc" not in cid) or cid == "cond_aux_12v_battery" or (self.state_can_id and self.state_can_id.lower() in ("vbat", "0x1cf")):
            if isinstance(payload, (int, float)):
                val = round(float(payload), 1)
                if 8.0 <= val <= 16.5:
                    return val
            state_byte = net.get("state_byte", "D6")
            idx = get_d_index(state_byte)
            factor = float(net.get("factor", 0.1))
            if isinstance(payload, list) and 0 <= idx < len(payload):
                val = round(payload[idx] * factor, 1)
                if 8.0 <= val <= 16.5:
                    return val
            if isinstance(payload, list):
                for alt_idx in (5, 4):
                    if alt_idx < len(payload):
                        val = round(payload[alt_idx] * 0.1, 1)
                        if 8.0 <= val <= 16.5:
                            return val
            p_2fc = self.coordinator.get_can_payload("0x2fc")
            if isinstance(p_2fc, list) and len(p_2fc) >= 7:
                val = round(p_2fc[6] * 0.1, 1)
                if 8.0 <= val <= 16.5:
                    return val
        # 1I. Live EV Charging Power handled in multi-frame decoder above (0x258 * 0x259 / 1000, fallback 0x30E D7)

        # 1J. Charge & Discharge Remaining Times (Minutes, 16-bit unsigned, 0xFFFF = inactive)
        is_remaining_time_ac = "remaining_charge_time_ac" in cid or (
            self.state_can_id and self.state_can_id.lower() == "0x327"
        )
        is_remaining_time_dc = "remaining_charge_time_dc" in cid or (
            self.state_can_id and self.state_can_id.lower() == "0x25c"
        )
        is_remaining_time_120v = "remaining_charge_time_120v" in cid or (
            self.state_can_id and self.state_can_id.lower() in ("0x328", "0x4e2")
        )
        is_v2l_remaining_time = "v2l_discharge_remaining_time" in cid or (
            self.state_can_id and self.state_can_id.lower() == "0x324"
        )
        if (
            is_remaining_time_ac
            or is_remaining_time_dc
            or is_remaining_time_120v
            or is_v2l_remaining_time
        ):
            if isinstance(payload, list):
                start_idx, byte_len, endianness = parse_state_byte_spec(net)
                raw = None
                if start_idx >= 0 and byte_len == 2:
                    raw = decode_can_uint(payload, start_idx, byte_len, endianness)
                else:
                    # Legacy fallback when catalog still uses "D1-D2" range syntax
                    scid_l = self.state_can_id.lower() if self.state_can_id else ""
                    fallback_idx = -1
                    if is_remaining_time_ac:
                        fallback_idx = 1 if scid_l == "0x597" else 0
                    elif is_remaining_time_dc:
                        fallback_idx = 3 if scid_l == "0x597" else 2
                    elif is_remaining_time_120v:
                        fallback_idx = 2 if scid_l == "0x4e2" else 0
                    elif is_v2l_remaining_time:
                        fallback_idx = 6
                    raw = decode_can_uint(payload, fallback_idx, 2, DEFAULT_ENDIANNESS)

                if raw is None:
                    return self._last_native_val
                minutes = 0 if raw == 0xFFFF else raw

                # Gate AC/DC/120V remaining times against active E-GMP charging status (0x326) & type (0x30B),
                # since E-GMP BMS continuously broadcasts hypothetical estimates on all three IDs simultaneously.
                if not is_v2l_remaining_time:
                    p_326 = self.coordinator.get_can_payload("0x326")
                    p_30b = self.coordinator.get_can_payload("0x30b")
                    has_326 = isinstance(p_326, list) and len(p_326) >= 5
                    has_30b = isinstance(p_30b, list) and len(p_30b) >= 7
                    if has_326 or has_30b:
                        is_ac = has_30b and ((p_30b[6] & 0x30) == 0x10)
                        is_dc = has_30b and ((p_30b[6] & 0x0C) == 0x04)
                        chg_active = (has_326 and ((p_326[4] & 0x03) == 0x01)) or is_ac or is_dc
                        if not chg_active:
                            return 0
                        if is_remaining_time_ac and has_30b and not is_ac:
                            return 0
                        if is_remaining_time_dc and has_30b and not is_dc:
                            return 0
                        if is_remaining_time_120v:
                            if has_30b and not is_ac:
                                return 0
                            obc_kw = decode_charging_power_kw(
                                self.coordinator.get_can_payload("0x258"),
                                self.coordinator.get_can_payload("0x259"),
                            )
                            if obc_kw is not None and obc_kw > 2.0:
                                return 0

                return minutes

        # 1K. Discrete Options (prioritized when numeric unit/multi-byte spec is absent) vs Generic Numeric/Linear Scale
        start_idx, byte_len, endianness = parse_state_byte_spec(net)
        has_numeric_unit = bool(
            net.get("unit") or (self.command.get("ha_metadata") or {}).get("unit_of_measurement")
        )
        if self.command.get("options") and not has_numeric_unit and byte_len < 2:
            opt_label = self._match_discrete_options(payload)
            if opt_label is not None:
                return opt_label

        if (
            self.command.get("type") == "linear_scale"
            or "min" in net
            or "factor" in net
            or "offset" in net
            or (byte_len == 2 and "state_byte" in net)
        ):
            raw = decode_can_uint(
                payload,
                start_idx,
                byte_len,
                endianness,
                mask=net.get("state_mask"),
            )
            if raw is not None:
                bit_shift = net.get("bit_shift")
                if isinstance(bit_shift, int) and bit_shift > 0:
                    raw >>= bit_shift
                if net.get("signed"):
                    bit_width = 16 if byte_len == 2 else 8
                    sign_bit = 1 << (bit_width - 1)
                    if raw >= sign_bit:
                        raw -= 1 << bit_width
                max_valid = net.get("max_valid")
                if max_valid is not None and raw > max_valid:
                    return self._last_native_val
                if "factor" in net or "offset" in net:
                    factor = float(net.get("factor", 1))
                    offset = float(net.get("offset", 0))
                    val = raw * factor + offset
                    if factor == 1.0 and offset == 0.0:
                        return int(raw)
                    precision = 3 if (factor != 0.0 and abs(factor) < 0.01) else 2
                    return round(val, precision)
                if self.command.get("type") == "linear_scale" or "min" in net:
                    default_max = 65535 if byte_len == 2 else 255
                    min_val = net.get("min", 0)
                    max_val = net.get("max", default_max)
                    raw_min = parse_hex_val(net.get("raw_min", 0))[0]
                    raw_max = parse_hex_val(net.get("raw_max", default_max))[0]
                    if raw_max > raw_min:
                        scaled = min_val + ((raw - raw_min) / (raw_max - raw_min)) * (max_val - min_val)
                        return round(scaled, 1)
                return raw
            if byte_len == 2:
                return self._last_native_val

        # 2. Discrete Options Match
        if not is_numeric_sensor:
            opt_label = self._match_discrete_options(payload)
            if opt_label is not None:
                return opt_label

            # 3. Command-Level Binary Match
            if "match" in self.command:
                if check_match(payload, self.command["match"], resolve_effective_mask(self.command)):
                    return "Active"
                return "Inactive"

        # 4. Fallback: Return last known value or None (NEVER raw hex string)
        return self._last_native_val

    def _handle_can_update(self) -> None:
        """Handle updated CAN state only when the decoded value changes."""
        new_val = self.native_value
        if new_val is not None:
            self._last_native_val = new_val
        super()._handle_can_update()

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return raw CAN telemetry bytes and decoded thresholds as state attributes."""
        attrs: dict[str, Any] = {}
        cid = self.entity_id_str.lower()
        is_outdoor_temp = (
            cid in ("outdoor_temperature", "cond_ambient_temperature", "ambient_temperature")
            or "ambient_temp" in cid
            or (bool(self.state_can_id) and self.state_can_id.lower() in ("0x31c", "0x226") and "temp" in cid)
        )
        if is_outdoor_temp:
            temp_c = decode_outdoor_temperature_c(
                self.coordinator.get_can_payload("0x31c"),
                self.coordinator.get_can_payload("0x227"),
                self.coordinator.get_can_payload("0x226"),
            )
            if temp_c is not None:
                if temp_c <= 0.0:
                    attrs["threshold"] = "Freezing (<= 0°C / 32°F)"
                elif temp_c < 15.0:
                    attrs["threshold"] = "Cold (< 15°C / 59°F)"
                elif temp_c > 25.0:
                    attrs["threshold"] = "Warm (> 25°C / 77°F)"
                else:
                    attrs["threshold"] = "Comfortable (15-25°C / 59-77°F)"

        if self.state_can_id:
            payload = self.coordinator.get_can_payload(self.state_can_id)
            if isinstance(payload, list):
                attrs["raw_hex"] = "".join(f"{b:02X}" for b in payload)
                for i, b in enumerate(payload):
                    attrs[f"D{i+1}"] = f"0x{b:02X}"

                if self.state_can_id.lower() == "0x2fb" and len(payload) >= 8:
                    if 125 <= payload[6] <= payload[7] <= 225:
                        attrs["min_cell_voltage_v"] = round(payload[6] * 0.02, 2)
                        attrs["max_cell_voltage_v"] = round(payload[7] * 0.02, 2)
                elif self.state_can_id.lower() == "0x5d6" and len(payload) >= 3:
                    if payload[0] > 0:
                        attrs["max_cell_voltage_v"] = round(payload[0] * 0.02, 2)
                    if payload[2] > 0:
                        attrs["min_cell_voltage_v"] = round(payload[2] * 0.02, 2)
                elif self.state_can_id.lower() == "0x5d7" and len(payload) >= 2:
                    if 0 < payload[0] < 255:
                        attrs["max_module_temp_c"] = payload[0] - 40
                    if 0 < payload[1] < 255:
                        attrs["min_module_temp_c"] = payload[1] - 40
                elif self.state_can_id.lower() == "0x152" and len(payload) >= 2:
                    t_min = payload[0] if payload[0] < 128 else payload[0] - 256
                    t_max = payload[1] if payload[1] < 128 else payload[1] - 256
                    attrs["min_temp_c"] = t_min
                    attrs["max_temp_c"] = t_max
                    attrs["min_module_temp_c"] = t_min
                    attrs["max_module_temp_c"] = t_max
                elif self.state_can_id.lower() == "0x4ed" and len(payload) >= 8:
                    route_dis = payload[5] | ((payload[6] & 0x07) << 8)
                    remain_min = ((payload[6] >> 3) & 0x1F) | ((payload[7] & 0x1F) << 5)
                    if route_dis != 0x7FF:
                        attrs["route_distance"] = route_dis
                    if remain_min != 0x3FF:
                        attrs["remaining_minutes"] = remain_min
                elif self.state_can_id.lower() == "0x4f0" and len(payload) >= 7:
                    if cid == "vehicle_time":
                        time_setting = payload[0] & 0x03
                        hu_status = (payload[0] >> 2) & 0x0F
                        time_format = (payload[0] >> 6) & 0x03
                        hour = payload[1]
                        minute = payload[2]
                        am_pm_code = (payload[7] & 0x03) if len(payload) >= 8 else None

                        live_time_valid = (hour <= 23 and minute <= 59)
                        if live_time_valid:
                            h12 = 12 if (hour % 12) == 0 else (hour % 12)
                            am_pm_disp = (
                                "AM" if am_pm_code == 1
                                else ("PM" if am_pm_code == 2 else ("PM" if hour >= 12 else "AM"))
                            )
                            self._last_clock_attrs["hour"] = int(hour)
                            self._last_clock_attrs["minute"] = int(minute)
                            self._last_clock_attrs["time_24h"] = f"{hour:02d}:{minute:02d}"
                            self._last_clock_attrs["time_12h"] = f"{h12}:{minute:02d} {am_pm_disp}"

                        if time_setting in _HU_TIME_SETTING_LABELS:
                            self._last_clock_attrs["gps_time_sync"] = _HU_TIME_SETTING_LABELS[time_setting]
                        if hu_status in _HU_CLOCK_STATUS_LABELS:
                            self._last_clock_attrs["gps_clock_status"] = _HU_CLOCK_STATUS_LABELS[hu_status]
                            self._last_clock_attrs["gps_available"] = (hu_status == 2)
                        if time_format in _HU_TIME_FORMAT_LABELS:
                            self._last_clock_attrs["time_format"] = _HU_TIME_FORMAT_LABELS[time_format]
                        if am_pm_code is not None and am_pm_code in _HU_AM_PM_LABELS:
                            self._last_clock_attrs["am_pm"] = _HU_AM_PM_LABELS[am_pm_code]

                        attrs.update(self._last_clock_attrs)
                        attrs["clock_signal_valid"] = live_time_valid
                    elif cid == "vehicle_date":
                        century = (payload[4] >> 6) & 0x03
                        month = (payload[4] >> 2) & 0x0F
                        year_mod = payload[5]
                        day = payload[6]
                        live_date_valid = False
                        cal_obj: date | None = None
                        if century <= 2 and year_mod <= 99 and 1 <= month <= 12 and 1 <= day <= 31:
                            full_year = 1900 + century * 100 + year_mod
                            try:
                                cal_obj = date(full_year, month, day)
                                live_date_valid = True
                                self._last_date_attrs["year"] = full_year
                                self._last_date_attrs["month"] = int(month)
                                self._last_date_attrs["month_name"] = _MONTH_NAMES[month]
                                self._last_date_attrs["day"] = int(day)
                            except ValueError:
                                pass

                        p_4eb = self.coordinator.get_can_payload("0x4eb")
                        dow_from_4eb: str | None = None
                        if isinstance(p_4eb, list) and len(p_4eb) >= 5:
                            dow_from_4eb = _WEEKDAY_4EB_MASK_MAP.get(p_4eb[0] & 0x7F)
                            self._last_date_attrs["ev_schedule_time_valid"] = bool(p_4eb[4] & 0x80)
                            ev_hour = p_4eb[1] >> 3
                            ev_min = p_4eb[2]
                            if ev_hour <= 23 and ev_min <= 59:
                                self._last_date_attrs["ev_schedule_time"] = f"{ev_hour:02d}:{ev_min:02d}"

                        if dow_from_4eb is not None:
                            self._last_date_attrs["day_of_week"] = dow_from_4eb
                        elif cal_obj is not None:
                            self._last_date_attrs["day_of_week"] = cal_obj.strftime("%A")

                        attrs.update(self._last_date_attrs)
                        attrs["date_signal_valid"] = live_date_valid
                elif self.state_can_id.lower() == "0x4eb" and len(payload) >= 5:
                    attrs["time_valid"] = bool(payload[4] & 0x80)
                    ev_hour = payload[1] >> 3
                    ev_min = payload[2]
                    if ev_hour <= 23 and ev_min <= 59:
                        attrs["ev_schedule_time"] = f"{ev_hour:02d}:{ev_min:02d}"

        if cid == "vehicle_date" and "day_of_week" not in attrs:
            p_4eb = self.coordinator.get_can_payload("0x4eb")
            if isinstance(p_4eb, list) and len(p_4eb) >= 5:
                dow_from_4eb = _WEEKDAY_4EB_MASK_MAP.get(p_4eb[0] & 0x7F)
                if dow_from_4eb is not None:
                    self._last_date_attrs["day_of_week"] = dow_from_4eb
                self._last_date_attrs["ev_schedule_time_valid"] = bool(p_4eb[4] & 0x80)
                ev_hour = p_4eb[1] >> 3
                ev_min = p_4eb[2]
                if ev_hour <= 23 and ev_min <= 59:
                    self._last_date_attrs["ev_schedule_time"] = f"{ev_hour:02d}:{ev_min:02d}"
                attrs.update(self._last_date_attrs)

        if cid == "bms_cell_extremes_voltage" and "max_cell_voltage_v" not in attrs:
            p_2fb = self.coordinator.get_can_payload("0x2fb")
            if isinstance(p_2fb, list) and len(p_2fb) >= 8 and 125 <= p_2fb[6] <= p_2fb[7] <= 225:
                attrs["min_cell_voltage_v"] = round(p_2fb[6] * 0.02, 2)
                attrs["max_cell_voltage_v"] = round(p_2fb[7] * 0.02, 2)

        if cid == "bms_module_extremes_temp" and "max_module_temp_c" not in attrs:
            p_152 = self.coordinator.get_can_payload("0x152")
            if isinstance(p_152, list) and len(p_152) >= 2:
                attrs["min_module_temp_c"] = p_152[0] if p_152[0] < 128 else p_152[0] - 256
                attrs["max_module_temp_c"] = p_152[1] if p_152[1] < 128 else p_152[1] - 256

        if cid in ("remaining_charge_time_ac", "remaining_charge_time_dc", "remaining_charge_time_120v"):
            net = self.command.get("network", {})
            p_rem = self.coordinator.get_can_payload(self.state_can_id) if self.state_can_id else None
            if isinstance(p_rem, list):
                s_idx, b_len, end_str = parse_state_byte_spec(net)
                if s_idx >= 0 and b_len == 2:
                    raw_est = decode_can_uint(p_rem, s_idx, b_len, end_str)
                    if raw_est is not None and 0 < raw_est < 0xFFFF:
                        attrs["estimated_minutes"] = raw_est

        if (
            ("charging_power" in cid and (not self.state_can_id or self.state_can_id.lower() in ("0x30e", "0x258", "0x259")))
            or (self.state_can_id and self.state_can_id.lower() in ("0x30e", "0x258", "0x259"))
        ):
            p_258 = self.coordinator.get_can_payload("0x258")
            p_259 = self.coordinator.get_can_payload("0x259")
            if isinstance(p_258, list) and len(p_258) >= 3:
                raw_v = p_258[1] | (p_258[2] << 8)
                if raw_v <= 10000:
                    attrs["obc_hv_voltage_v"] = round(raw_v * 0.1, 1)
            if isinstance(p_259, list) and len(p_259) >= 2:
                raw_a = p_259[0] | (p_259[1] << 8)
                if raw_a <= 50000:
                    attrs["obc_hv_current_a"] = round(raw_a * 0.01, 2)
        return attrs
