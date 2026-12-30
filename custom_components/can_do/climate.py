"""Climate platform for CAN Do integration (Cabin Target Temperatures & HVAC telemetry)."""

import logging
from collections.abc import Callable
from typing import Any

from homeassistant.components.climate import (
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import UnitOfTemperature
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .can_utils import build_action_steps, decode_outdoor_temperature_c
from .catalog_loader import get_d_index
from .const import DOMAIN
from .coordinator import CanDoDataCoordinator
from .entity import CanDoEntity

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do climate entities from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[ClimateEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "climate":
            entities.append(CanDoClimateEntity(coordinator, cmd, hass))

    async_add_entities(entities)


class CanDoClimateEntity(CanDoEntity, ClimateEntity):
    """Climate entity controlling vehicle cabin set temperatures and reporting HVAC telemetry."""

    _attr_supported_features = ClimateEntityFeature.TARGET_TEMPERATURE
    _attr_hvac_modes = [HVACMode.AUTO, HVACMode.HEAT_COOL, HVACMode.OFF]

    def __init__(
        self, coordinator: CanDoDataCoordinator, command: dict[str, Any], hass: HomeAssistant
    ) -> None:
        """Initialize climate entity."""
        super().__init__(coordinator, command)
        self.hass = hass
        self._hvac_mode: HVACMode = HVACMode.OFF
        self._aux_unsubs: list[Callable[[], None]] = []

        net = command.get("network", {})
        self.action_can_id = net.get("action_can_id", "0x4A0")
        self.action_byte = net.get("action_byte", "D2")
        self.state_byte = net.get("state_byte", "D2")

        # Dynamically adapt to Home Assistant's configured temperature unit
        is_fahrenheit = hass.config.units.temperature_unit == UnitOfTemperature.FAHRENHEIT
        if is_fahrenheit:
            self._attr_native_temperature_unit = UnitOfTemperature.FAHRENHEIT
            self._attr_temperature_unit = UnitOfTemperature.FAHRENHEIT
            self._attr_min_temp = 62.0
            self._attr_max_temp = 82.0
            self._attr_target_temperature_step = 1.0
            self._target_temp: float = 70.0
        else:
            self._attr_native_temperature_unit = UnitOfTemperature.CELSIUS
            self._attr_temperature_unit = UnitOfTemperature.CELSIUS
            self._attr_min_temp = 17.0
            self._attr_max_temp = 27.5
            self._attr_target_temperature_step = 0.5
            self._target_temp: float = 21.0

    async def async_added_to_hass(self) -> None:
        """Register CAN state listener and auxiliary telemetry listeners."""
        await super().async_added_to_hass()
        # Listen to ambient temp (0x31C, 0x227, 0x226, outdoor_temperature), climate telemetry (0x382, 0x383, 0x384, 0x3B0, 0x3B1, 0x31B, 0x414, 0x541, 0x418, 0x465, 0x496, 0x49C, 0x475, 0x438, 0x453, 0x587),
        # VCU HVAC/contactor status (0x2AD, 0x2AE), TMU (0x39B), and direct entity state keys.
        aux_ids = (
            "0x31c", "0x227", "0x226", "outdoor_temperature",
            "0x382", "0x383", "0x384", "0x3b0", "0x3b1",
            "0x31b", "0x414", "0x541", "0x418", "0x465", "0x496", "0x475", "0x49c",
            "0x438", "0x453", "0x444", "0x036", "0x587", "0x2ad", "0x2ae", "0x39b",
            "drivers_seat_comfort", "passengers_seat_comfort",
            "rear_left_seat_comfort", "rear_right_seat_comfort",
            "climate_driver_only_toggle", "heated_steering_wheel_toggle",
            "climate_rear_defrost", "climate_front_defrost", "climate_ac_toggle",
            "climate_heat_toggle", "climate_sync_toggle", "climate_recirc_on",
            "climate_power", "climate_auto_mode", "climate_airflow_direction",
            "remote_climate_state", "remote_climate", "remote_climate_tmu",
            "vcu_ev_ready_status",
        )
        for aux_id in aux_ids:
            if not self.state_can_id or aux_id != self.state_can_id.lower():
                unsub = self.coordinator.register_listener(aux_id, self._handle_can_update)
                self._aux_unsubs.append(unsub)

    async def async_will_remove_from_hass(self) -> None:
        """Unregister auxiliary telemetry listeners."""
        for unsub in self._aux_unsubs:
            unsub()
        self._aux_unsubs.clear()
        await super().async_will_remove_from_hass()

    def _is_hvac_active(self) -> bool:
        """Determine if the vehicle HVAC system or remote climate is actively running."""
        # 0. Check direct remote climate entity state in recency order (newest explicit OFF overrides older stale ON)
        remote_keys = sorted(
            ("remote_climate", "remote_climate_state", "remote_climate_tmu"),
            key=lambda k: self.coordinator._state_seq.get(k, -1),
            reverse=True,
        )
        for remote_key in remote_keys:
            remote_state = self.coordinator.get_can_state(remote_key)
            if remote_state is None:
                continue
            if isinstance(remote_state, bool):
                if remote_state:
                    return True
                break
            elif isinstance(remote_state, (int, float)):
                if remote_state != 0:
                    return True
                break
            elif isinstance(remote_state, str):
                rs = remote_state.strip().lower()
                if not rs:
                    continue
                if any(tok in rs for tok in ("off", "stop", "idle", "0", "false")):
                    break
                if any(tok in rs for tok in ("on", "start", "active", "run", "heat", "cool", "1", "true")):
                    return True

        # 1. Check Blower Fan Speed from 0x31B Byte D4 low nibble
        p_31b = self.coordinator.get_can_payload("0x31b")
        if p_31b and len(p_31b) >= 4:
            fan_raw = p_31b[3] & 0x0F
            if fan_raw > 0:
                return True

        # 2. Check DATC Blower Fan Speed & active flag (0x384 / DATC_07_200ms Byte D4[3:0])
        # Note: D1 is CRC; D4[3:0] is 0x00=Off, 0x02..0x09=Speeds 1–8, 0x0A=Auto
        p_384 = self.coordinator.get_can_payload("0x384")
        if p_384 and len(p_384) >= 4:
            if (p_384[3] & 0x0F) > 0:
                return True

        # 2b. Check DATC Climate Power (0x383 Byte D5[2:0]: 0x01=On, 0x02=Off)
        p_383 = self.coordinator.get_can_payload("0x383")
        if p_383 and len(p_383) >= 5:
            if (p_383[4] & 0x07) == 0x01:
                return True

        # 3. Check VCU Aircon Controller Status (0x02AD / VCU_04_100ms_3 Byte D1 bits 2-3)
        p_2ad = self.coordinator.get_can_payload("0x2ad")
        if p_2ad and len(p_2ad) >= 1:
            if ((p_2ad[0] >> 2) & 0x03) != 0:
                return True

        # 4. Check VCU High-Voltage Contactors Closed (0x02AE / VCU_04_100ms_4 Byte D5 bits 6-7)
        p_2ae = self.coordinator.get_can_payload("0x2ae")
        if p_2ae and len(p_2ae) >= 5:
            if ((p_2ae[4] >> 6) & 0x03) != 0:
                return True

        # 5. Check Remote Climate TMU active frame (0x39B / TMU_01_200ms Byte D1 bit 4)
        p_39b = self.coordinator.get_can_payload("0x39b")
        if p_39b and len(p_39b) >= 1:
            if (p_39b[0] & 0x10) != 0:
                return True

        # 5b. Check M-CAN Remote Engine / Climate Running flag (0x444 Byte D8[1:0] C_SMKTeleEngineRunning)
        p_444 = self.coordinator.get_can_payload("0x444")
        if p_444 and len(p_444) >= 8:
            if (p_444[7] & 0x03) == 0x01:
                return True

        # 6. Check Remote Climate Telematics frame (0x587)
        p_587 = self.coordinator.get_can_payload("0x587")
        if p_587 and len(p_587) >= 2:
            if (p_587[0] & 0x03) > 0 or (p_587[1] & 0x03) > 0:
                return True

        return False

    @property
    def hvac_mode(self) -> HVACMode:
        """Return current HVAC mode (reports OFF when vehicle climate is inactive)."""
        if not self._is_hvac_active():
            return HVACMode.OFF
        return self._hvac_mode if self._hvac_mode != HVACMode.OFF else HVACMode.AUTO

    @property
    def hvac_action(self) -> HVACAction | None:
        """Return the running HVAC action (heating, cooling, fan, off)."""
        if self.hvac_mode == HVACMode.OFF:
            return HVACAction.OFF

        # Check blower fan speed from 0x31B Byte D4 low nibble
        p_31b = self.coordinator.get_can_payload("0x31b")
        if p_31b and len(p_31b) >= 4:
            fan_raw = p_31b[3] & 0x0F
            if fan_raw == 0:
                return HVACAction.OFF

        curr = self.native_current_temperature
        targ = self.native_target_temperature
        if curr is not None and targ is not None:
            diff = targ - curr
            threshold = 2.0 if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT else 1.0
            if diff > threshold:
                return HVACAction.HEATING
            elif diff < -threshold:
                return HVACAction.COOLING

        return HVACAction.HEATING if self.hvac_mode == HVACMode.HEAT_COOL else HVACAction.IDLE

    @property
    def native_current_temperature(self) -> float | None:
        """Return current outdoor ambient temperature from 0x31C (primary) or 0x227/0x226 fallbacks."""
        temp_c = decode_outdoor_temperature_c(
            self.coordinator.get_can_payload("0x31c"),
            self.coordinator.get_can_payload("0x227"),
            self.coordinator.get_can_payload("0x226"),
        )
        if temp_c is None:
            direct = self.coordinator.get_can_state("outdoor_temperature")
            if isinstance(direct, (int, float)) and not isinstance(direct, bool):
                val = float(direct)
                if -40.0 <= val <= 60.0:
                    temp_c = val
        if temp_c is not None:
            if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT:
                return round(temp_c * 1.8 + 32.0, 1)
            return round(temp_c, 1)
        return None

    @property
    def native_target_temperature(self) -> float | None:
        """Return the target temperature."""
        if not self.state_can_id:
            return self._target_temp

        payload = self.coordinator.get_can_payload(self.state_can_id)
        if not payload:
            return self._target_temp

        idx = get_d_index(self.state_byte)
        if str(self.state_can_id).lower() == "0x380":
            # Live EV6: D1-D3 CRC16 + counter, D4/D5=Driver (°C/°F), D6/D7=Passenger (°C/°F).
            # Legacy test frames have D1==0 and D4..D7==0 with D2/D3 holding setpoints.
            is_legacy = (
                len(payload) >= 4
                and payload[0] == 0
                and all(payload[i] == 0 for i in range(3, min(7, len(payload))))
            )
            if is_legacy:
                candidate_idxs = [1] if idx in (1, 3, 4) else [2]
            else:
                # Prefer °F byte (D5/D7) or °C byte (D4/D6) matching HA unit, with cross-fallback
                if idx in (1, 3, 4):
                    candidate_idxs = (
                        [4, 3]
                        if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT
                        else [3, 4]
                    )
                else:
                    candidate_idxs = (
                        [6, 5]
                        if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT
                        else [5, 6]
                    )
            for cand in candidate_idxs:
                if 0 <= cand < len(payload) and 0x06 <= payload[cand] <= 0x1A:
                    idx = cand
                    break
        if 0 <= idx < len(payload):
            raw = payload[idx]
            if 0x06 <= raw <= 0x1A:
                if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT:
                    self._target_temp = float(62 + (raw - 0x06))
                else:
                    self._target_temp = 27.5 if raw == 0x1A else round(17.0 + (raw - 0x06) * 0.5, 1)

        return self._target_temp

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return rich climate telemetry attributes."""
        attrs: dict[str, Any] = {}

        # 1. HVAC Blower Fan Speed (0x384 D4[3:0] primary, 0x31B D4[3:0] fallback)
        p_384 = self.coordinator.get_can_payload("0x384")
        p_382 = self.coordinator.get_can_payload("0x382")
        p_383 = self.coordinator.get_can_payload("0x383")
        p_31b = self.coordinator.get_can_payload("0x31b")

        fan_src = p_384 if (p_384 and len(p_384) >= 4) else p_31b
        if fan_src and len(fan_src) >= 4:
            fan_raw = fan_src[3] & 0x0F
            if fan_raw == 0:
                attrs["fan_speed"] = "Off"
                attrs["fan_speed_level"] = 0
            elif 2 <= fan_raw <= 9:
                level = fan_raw - 1
                attrs["fan_speed"] = f"Speed {level}"
                attrs["fan_speed_level"] = level
            elif fan_raw == 0x0A:
                attrs["fan_speed"] = "Auto"

        # 1b. Airflow Direction (live-verified 0x382 D4[3:0] primary, legacy 0x31B D4[7:4] fallback)
        if p_382 and len(p_382) >= 4:
            af_382 = p_382[3] & 0x0F
            airflow_382_names = {
                0x00: "Off",
                0x01: "Body / Face Vents",
                0x02: "Body & Legs",
                0x03: "Legs / Floor Vents",
                0x04: "Legs & Windshield Defrost",
                0x05: "Windshield Defrost",
                0x08: "Auto",
            }
            if af_382 in airflow_382_names:
                attrs["airflow_direction"] = airflow_382_names[af_382]
        elif p_31b and len(p_31b) >= 4:
            airflow_raw = p_31b[3] & 0xF0
            airflow_names = {
                0x00: "Auto",
                0x10: "Body / Face Vents",
                0x20: "Body & Legs",
                0x30: "Legs / Floor Vents",
                0x40: "Legs & Defog",
            }
            attrs["airflow_direction"] = airflow_names.get(airflow_raw, f"0x{airflow_raw:02X}")

        # 1c. Air Recirculation (live-verified 0x384 D8 & 0x30 primary, 0x382 D7 & 0x0C secondary, legacy 0x31B fallback)
        if p_384 and len(p_384) >= 8 and (p_384[7] & 0x30) in (0x10, 0x20):
            attrs["air_recirculation"] = (p_384[7] & 0x30) == 0x10
        elif p_382 and len(p_382) >= 7 and (p_382[6] & 0x0C) in (0x04, 0x08):
            attrs["air_recirculation"] = (p_382[6] & 0x0C) == 0x04
        elif p_31b and len(p_31b) >= 5:
            attrs["air_recirculation"] = bool(p_31b[4] & 0x40)

        # 1d. Live-verified DATC mode flags (A/C, Heat, Sync, Front Defrost, Auto Level)
        if p_382 and len(p_382) >= 7:
            attrs["ac_on"] = (p_382[6] & 0x03) == 0x01
        if p_384 and len(p_384) >= 5:
            attrs["heat_on"] = (p_384[4] & 0x03) == 0x01
        if p_384 and len(p_384) >= 8:
            auto_lvl = {0x01: "Off", 0x02: "Auto Low", 0x03: "Auto Medium", 0x04: "Auto High"}.get(p_384[7] & 0x0F)
            if auto_lvl is not None:
                attrs["auto_mode"] = auto_lvl
        if p_383 and len(p_383) >= 4:
            attrs["sync_on"] = (p_383[3] & 0x30) == 0x10
        if p_383 and len(p_383) >= 5:
            attrs["front_defrost"] = (p_383[4] & 0x18) == 0x08

        # 2. Rear Defroster (raw 0x414 D8[1:0] mask 0x03 ground truth, fallback 0x541, unless direct state is newer)
        defrost_direct = (
            self.coordinator.get_can_state("climate_rear_defrost")
            if (
                self.coordinator.prefer_direct_state("climate_rear_defrost", "0x414")
                and self.coordinator.prefer_direct_state("climate_rear_defrost", "0x541")
            )
            else None
        )
        if isinstance(defrost_direct, bool):
            attrs["rear_defrost"] = defrost_direct
        elif isinstance(defrost_direct, (int, float)):
            attrs["rear_defrost"] = bool(defrost_direct != 0)
        elif isinstance(defrost_direct, str):
            ds = defrost_direct.lower()
            if "off" in ds:
                attrs["rear_defrost"] = False
            elif "on" in ds or "defrost" in ds:
                attrs["rear_defrost"] = True
        else:
            p_414 = self.coordinator.get_can_payload("0x414")
            if p_414 and len(p_414) >= 8:
                attrs["rear_defrost"] = (p_414[7] & 0x03) == 0x01
            else:
                p_541 = self.coordinator.get_can_payload("0x541")
                if p_541 and len(p_541) >= 5:
                    attrs["rear_defrost"] = bool(p_541[4] & 0x10)

        # 3. Heated Steering Wheel (raw 0x418 D2[3:2] mask 0x0C ground truth unless direct state is newer)
        wheel_direct = (
            self.coordinator.get_can_state("heated_steering_wheel_toggle")
            if self.coordinator.prefer_direct_state("heated_steering_wheel_toggle", "0x418")
            else None
        )
        if isinstance(wheel_direct, bool):
            attrs["heated_steering_wheel"] = "On" if wheel_direct else "Off"
        elif isinstance(wheel_direct, (int, float)):
            attrs["heated_steering_wheel"] = "On" if wheel_direct != 0 else "Off"
        elif isinstance(wheel_direct, str):
            attrs["heated_steering_wheel"] = wheel_direct
        else:
            p_418 = self.coordinator.get_can_payload("0x418")
            if p_418 and len(p_418) >= 2:
                attrs["heated_steering_wheel"] = "On" if ((p_418[1] & 0x0C) == 0x04) else "Off"

        # 3b. Driver Only Climate Zone (live-verified 0x384 D5 & 0x30 primary, legacy 0x465 D7 fallback)
        driver_only_direct = (
            self.coordinator.get_can_state("climate_driver_only_toggle")
            if (
                self.coordinator.prefer_direct_state("climate_driver_only_toggle", "0x384")
                and self.coordinator.prefer_direct_state("climate_driver_only_toggle", "0x465")
            )
            else None
        )
        if isinstance(driver_only_direct, bool):
            attrs["driver_only"] = driver_only_direct
        elif isinstance(driver_only_direct, (int, float)):
            attrs["driver_only"] = bool(driver_only_direct != 0)
        elif isinstance(driver_only_direct, str):
            ds = driver_only_direct.lower()
            if "off" in ds:
                attrs["driver_only"] = False
            elif "on" in ds:
                attrs["driver_only"] = True
        else:
            p_465 = self.coordinator.get_can_payload("0x465")
            if p_384 and len(p_384) >= 5 and (p_384[4] & 0x30) == 0x10:
                attrs["driver_only"] = True
            elif p_465 and len(p_465) >= 7:
                attrs["driver_only"] = (p_465[6] & 0x0C) == 0x04
            elif p_384 and len(p_384) >= 5:
                attrs["driver_only"] = False

        # 4. Seat Comfort (0x496 Driver, 0x475 M-CAN / 0x49C I-CAN Passenger, 0x438 RL, 0x453 RR; mask D1 & 0x78)
        legacy_front_seat_map = {
            0x02: "High Heat",
            0x0A: "Medium Heat",
            0x0E: "Low Heat",
            0x10: "High Cool",
            0x12: "Medium Cool",
            0x14: "Low Cool",
        }
        masked_front_seat_map = {
            0x10: "Off",
            0x18: "Low Cool",
            0x20: "Medium Cool",
            0x28: "High Cool",
            0x30: "Low Heat",
            0x40: "High Heat",
            0x48: "Medium Heat",
        }
        masked_rear_seat_map = {
            0x10: "Off",
            0x30: "Low Heat",
            0x40: "High Heat",
        }

        def _decode_front_seat(b0: int) -> str | None:
            if b0 in legacy_front_seat_map:
                return legacy_front_seat_map[b0]
            return masked_front_seat_map.get(b0 & 0x78)

        drv_direct = (
            self.coordinator.get_can_state("drivers_seat_comfort")
            if self.coordinator.prefer_direct_state("drivers_seat_comfort", "0x496")
            else None
        )
        if isinstance(drv_direct, str):
            attrs["driver_seat_comfort"] = drv_direct
        else:
            p_496 = self.coordinator.get_can_payload("0x496")
            if p_496 and len(p_496) >= 1:
                decoded = _decode_front_seat(p_496[0])
                if decoded is not None:
                    attrs["driver_seat_comfort"] = decoded

        pass_direct = (
            self.coordinator.get_can_state("passengers_seat_comfort")
            if self.coordinator.prefer_direct_state("passengers_seat_comfort", ("0x475", "0x49c"))
            else None
        )
        if isinstance(pass_direct, str):
            attrs["passenger_seat_comfort"] = pass_direct
        else:
            p_pass = self.coordinator.get_can_payload("0x475") or self.coordinator.get_can_payload("0x49c")
            if p_pass and len(p_pass) >= 1:
                decoded = _decode_front_seat(p_pass[0])
                if decoded is not None:
                    attrs["passenger_seat_comfort"] = decoded

        p_438 = self.coordinator.get_can_payload("0x438")
        if p_438 and len(p_438) >= 1:
            decoded_rl = masked_rear_seat_map.get(p_438[0] & 0x78)
            if decoded_rl is not None:
                attrs["rear_left_seat_comfort"] = decoded_rl

        p_453 = self.coordinator.get_can_payload("0x453")
        if p_453 and len(p_453) >= 1:
            decoded_rr = masked_rear_seat_map.get(p_453[0] & 0x78)
            if decoded_rr is not None:
                attrs["rear_right_seat_comfort"] = decoded_rr

        return attrs

    def _is_climate_bus_awake(self) -> bool:
        """Return True if vehicle HVAC, ignition, or EV system is currently awake."""
        if self._is_hvac_active():
            return True

        checks = (
            ("power_state", ("on", "ready"), ("off", "asleep"), "0x435", lambda p: len(p) >= 8 and p[7] == 0x00),
            ("vcu_ev_ready_status", ("ready",), ("not ready", "off"), "0x036", lambda p: len(p) >= 4 and (p[3] & 0x30) == 0x10),
            ("ev_system_ready", ("ready",), ("not ready", "off"), "0x038", lambda p: len(p) >= 1 and (p[0] & 0x04) == 0x04),
            ("car_ready_state", ("ready", "awake"), ("off", "asleep"), "0x038", lambda p: len(p) >= 1 and p[0] in (0x01, 0x02, 0x04)),
        )
        for key, pos_tokens, neg_tokens, can_id, payload_awake in checks:
            val = self.coordinator.get_can_state(key)
            if isinstance(val, bool):
                if val:
                    return True
            elif isinstance(val, (int, float)):
                if val != 0:
                    return True
            elif isinstance(val, str):
                s = val.strip().lower()
                if any(tok in s for tok in pos_tokens) and not any(tok in s for tok in neg_tokens):
                    return True
            else:
                payload = self.coordinator.get_can_payload(can_id)
                if payload and payload_awake(payload):
                    return True

        return False

    async def _async_send_cabin_temp_action(self, temp: float) -> None:
        """Send direct touchscreen CAN temperature burst when vehicle bus is awake."""
        if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT:
            raw_val = 0x06 + round(temp - 62.0)
        else:
            raw_val = 0x1A if temp >= 27.5 else 0x06 + round((temp - 17.0) * 2.0)

        raw_val = max(0x06, min(0x1A, raw_val))

        net = self.command.get("network", {})
        bus = net.get("bus")

        data = [0] * 8
        release_data = [0] * 8
        idx = get_d_index(self.action_byte)
        if 0 <= idx < 8:
            data[idx] = raw_val
            release_data[idx] = 0xFF

        hex_payload = "".join(f"{b:02X}" for b in data)
        steps = [{"payload": hex_payload, "repeat": 2, "delay_ms": 20}]
        if (self.action_can_id or "").lower() == "0x4a0":
            release_hex = "".join(f"{b:02X}" for b in release_data)
            steps.append({"payload": release_hex, "repeat": 2, "delay_ms": 20})

        _LOGGER.info(
            "Setting %s target temp to %.1f %s (raw 0x%02X on %s)",
            self.name,
            temp,
            self.native_temperature_unit,
            raw_val,
            self.action_can_id,
        )
        await self.coordinator.async_send_action(self.action_can_id, 20, steps, bus=bus)

    async def async_set_temperature(self, **kwargs: Any) -> None:
        """Set new target temperature on vehicle CAN bus."""
        temp = kwargs.get("temperature")
        if temp is None:
            return

        temp = max(self._attr_min_temp, min(self._attr_max_temp, float(temp)))
        self._target_temp = temp

        bus_awake = self._is_climate_bus_awake()
        # Calculate Celsius target for E-GMP TMU frame
        temp_c = temp
        if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT:
            temp_c = round((temp - 32.0) / 1.8, 1)

        # 1. Update/trigger the background remote climate task
        if self._is_hvac_active() or self._hvac_mode != HVACMode.OFF or not bus_awake:
            await self.coordinator.async_send_remote_climate(action="start", target_temp=temp_c)

        # 2. Also send direct touchscreen CAN action only when vehicle bus is awake
        if bus_awake:
            await self._async_send_cabin_temp_action(temp)

        if self._hvac_mode == HVACMode.OFF:
            self._hvac_mode = HVACMode.AUTO
        self.async_write_ha_state()

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Set new HVAC mode."""
        bus_awake = self._is_climate_bus_awake()
        self._hvac_mode = hvac_mode
        net = self.command.get("network", {})
        bus = net.get("bus")
        if hvac_mode == HVACMode.OFF:
            # Stop the remote climate background loop on ESP32
            await self.coordinator.async_send_remote_climate(action="stop")

            if bus_awake:
                # Find option with label containing "off"
                target_opt = None
                for opt in self.command.get("options", []):
                    if "off" in opt.get("label", "").lower():
                        target_opt = opt
                        break
                if target_opt:
                    steps = build_action_steps(self.command, target_opt)
                    if steps:
                        await self.coordinator.async_send_action(self.action_can_id, 20, steps, bus=bus)
        elif hvac_mode in (HVACMode.AUTO, HVACMode.HEAT_COOL):
            temp_c = self._target_temp
            if self.native_temperature_unit == UnitOfTemperature.FAHRENHEIT:
                temp_c = round((self._target_temp - 32.0) / 1.8, 1)
            await self.coordinator.async_send_remote_climate(action="start", target_temp=temp_c)
            if bus_awake:
                await self._async_send_cabin_temp_action(self._target_temp)

        self.async_write_ha_state()
