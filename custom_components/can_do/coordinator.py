"""Coordinator for CAN Do integration communicating purely over MQTT."""

import asyncio
import json
import logging
import math
import re
from collections.abc import Callable
from typing import Any

from homeassistant.components import mqtt
from homeassistant.core import HomeAssistant, callback

from .catalog_loader import get_monitored_can_ids, get_vehicle_commands, normalize_can_id
from .const import (
    CONF_BASE_TOPIC,
    CONF_DEVICE_ID,
    CONF_ENABLED_CATEGORIES,
    CONF_FILTER_ACTIVE_IDS,
    CONF_VEHICLE_ID,
    DEFAULT_BASE_TOPIC,
    DEFAULT_FILTER_ACTIVE_IDS,
    DEFAULT_VEHICLE_ID,
)

_LOGGER = logging.getLogger(__name__)

_BMS_ALIASES: dict[str, list[str]] = {
    "bms_hv_v": ["bms_hv_voltage"],
    "bms_hv_voltage": ["bms_hv_v"],
    "bms_hv_a": ["bms_hv_current"],
    "bms_hv_current": ["bms_hv_a"],
    "bms_hv_kw": ["bms_hv_power_kw"],
    "bms_hv_power_kw": ["bms_hv_kw"],
}

_CRC_CAN_IDS: set[str] = {
    "0x0a2", "0x130", "0x152", "0x1ac", "0x226", "0x2ad", "0x30e", "0x31b", "0x39b", "0x476", "0x448", "0x4ce"
}

# E-GMP AUTOSAR frames carrying CRC16 + alive counter in Bytes 0-2 (D1-D3)
_AUTOSAR_HEAD_CRC_CAN_IDS: set[str] = {
    "0x151", "0x2ab", "0x2fb", "0x2ff", "0x30b", "0x321", "0x326", "0x380"
}

# E-GMP Head-Unit clock frames carrying a 1 Hz seconds counter in Byte 3 (D4)
_CLOCK_SECONDS_CAN_IDS: set[str] = {
    "0x4eb", "0x4f0"
}

_NUMERIC_SCALAR_RE = re.compile(
    r"^\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(?:%|km/h|kph|mph|°c|°f|kw|w|mv|v|a|km|mi|bar|psi|kpa|min)?\s*$",
    re.IGNORECASE,
)


class CanDoDataCoordinator:
    """Coordinates state updates and commands for CAN Do via Home Assistant MQTT."""

    def __init__(self, hass: HomeAssistant, entry_data: dict[str, Any]) -> None:
        """Initialize the CAN Do coordinator."""
        self.hass = hass
        self.device_id: str = entry_data.get(CONF_DEVICE_ID, "auto")
        self.vehicle_id: str = entry_data.get(CONF_VEHICLE_ID, DEFAULT_VEHICLE_ID)
        self.base_topic: str = (
            str(entry_data.get(CONF_BASE_TOPIC) or DEFAULT_BASE_TOPIC).strip(" /")
            or DEFAULT_BASE_TOPIC
        )
        self.active_device_id: str | None = (
            None if self.device_id in ("auto", "*", "") else self.device_id
        )

        self.available: bool = True
        self.can_states: dict[str, list[int] | float | str] = {}
        self._seq_counter: int = 0
        self._state_seq: dict[str, int] = {}
        self._listeners: dict[str, list[Callable[[], None]]] = {}
        self._unsub_list: list[Callable[[], None]] = []
        self._pub_ids_task: asyncio.Task[Any] | Any | None = None

        # BLE remote buttons, combos, and beacon presence state
        self.ble_beacons: dict[str, dict[str, Any]] = {}
        self.ble_devices: dict[str, dict[str, Any]] = {}
        self.last_ble_button: dict[str, Any] | None = None
        self.last_ble_beacon: dict[str, Any] | None = None
        self.last_ble_device: dict[str, Any] | None = None
        self._ble_button_listeners: list[Callable[[], None]] = []
        self._ble_beacon_listeners: list[Callable[[], None]] = []
        self._ble_device_listeners: list[Callable[[], None]] = []

        # Companion app GPS location state (used by device_tracker)
        self.phone_location: dict[str, Any] | None = None
        self._has_atomic_location: bool = False
        self._location_listeners: list[Callable[[], None]] = []

        # Exposed edge automations from ESP32 automations.json (config/automations/state)
        self.exposed_automations: dict[str, dict[str, Any]] = {}
        self.has_automations_snapshot: bool = False
        self._automation_listeners: list[Callable[[], None]] = []
        self._pending_automations_by_device: dict[str, tuple[list[Any], bool]] = {}

        self.enabled_categories: list[str] | None = entry_data.get(CONF_ENABLED_CATEGORIES)
        self.filter_active_ids: bool = entry_data.get(CONF_FILTER_ACTIVE_IDS, DEFAULT_FILTER_ACTIVE_IDS)
        self.active_can_ids: set[str] = set()

        self.commands = get_vehicle_commands(self.vehicle_id, enabled_categories=self.enabled_categories)
        self.monitored_can_ids = get_monitored_can_ids(self.vehicle_id, enabled_categories=self.enabled_categories)

    @property
    def effective_device_id(self) -> str:
        """Return the active or configured device ID."""
        return self.active_device_id or (self.device_id if self.device_id not in ("auto", "*", "") else "can-do")

    def _sub_topic(self, suffix: str) -> str:
        """Return device-scoped subscription topic when bound, else '+' wildcard."""
        dev = self.active_device_id or "+"
        return f"{self.base_topic}/{dev}/{suffix}"

    def _split_device_topic(self, topic: str) -> tuple[str, str] | None:
        """Strip base_topic prefix and split into (device_id, suffix)."""
        if not isinstance(topic, str):
            return None
        prefix = f"{self.base_topic}/"
        if not topic.startswith(prefix):
            return None
        rel = topic[len(prefix):]
        if "/" not in rel:
            return None
        dev_id, suffix = rel.split("/", 1)
        return (dev_id, suffix) if dev_id and suffix else None

    @property
    def status_topic(self) -> str:
        """Return MQTT LWT status topic."""
        return self._sub_topic("status")

    @property
    def state_wildcard_topic(self) -> str:
        """Return topic for CAN state reception."""
        return self._sub_topic("state/+")

    @property
    def ble_button_topic(self) -> str:
        """Return MQTT BLE button event topic."""
        return self._sub_topic("ble_button")

    @property
    def ble_beacon_topic(self) -> str:
        """Return MQTT BLE beacon proximity event topic."""
        return self._sub_topic("ble_beacon")

    @property
    def ble_device_topic(self) -> str:
        """Return MQTT BLE device connection event topic."""
        return self._sub_topic("ble_device")

    def _device_topic(self, suffix: str) -> str:
        """Return device-scoped MQTT topic when bound, else base topic."""
        if self.active_device_id:
            return f"{self.base_topic}/{self.active_device_id}/{suffix}"
        return f"{self.base_topic}/{suffix}"

    @property
    def tx_topic(self) -> str:
        """Return MQTT raw action burst topic."""
        return self._device_topic("tx")

    @property
    def notify_topic(self) -> str:
        """Return MQTT cluster notification topic."""
        return self._device_topic("notify")

    @property
    def sub_ids_topic(self) -> str:
        """Return MQTT dynamic monitored CAN IDs topic."""
        return self._device_topic("subscribe_ids")

    @property
    def active_ids_topic(self) -> str:
        """Return MQTT active CAN IDs topic."""
        return self._sub_topic("active_ids")

    @property
    def automations_state_topic(self) -> str:
        """Return MQTT retained automations.json state topic."""
        return self._sub_topic("config/automations/state")

    @property
    def climate_topic(self) -> str:
        """Return MQTT remote climate set topic."""
        return self._device_topic("set/remote_climate")

    @property
    def nav_topic(self) -> str:
        """Return MQTT HUD navigation set topic."""
        return self._device_topic("nav/set")

    async def async_start(self) -> None:
        """Subscribe to MQTT topics and request vehicle telemetry IDs."""
        _LOGGER.info(
            "Starting CAN Do coordinator for device '%s' (vehicle: %s)",
            self.effective_device_id,
            self.vehicle_id,
        )

        subscriptions = (
            (self.status_topic, self._handle_status_message),
            (self.state_wildcard_topic, self._handle_can_state_message),
            (self.ble_button_topic, self._handle_ble_button_message),
            (self.ble_beacon_topic, self._handle_ble_beacon_message),
            (self.ble_device_topic, self._handle_ble_device_message),
            (self.active_ids_topic, self._handle_active_ids_message),
            (self.automations_state_topic, self._handle_automations_message),
        )
        try:
            for topic, handler in subscriptions:
                unsub = await mqtt.async_subscribe(self.hass, topic, handler, qos=1)
                self._unsub_list.append(unsub)

            # Inform ESP32 edge device of the state CAN IDs once device ID is known
            if self.active_device_id and self.monitored_can_ids:
                await self.async_publish_monitored_ids()
        except Exception:
            await self.async_stop()
            raise

    async def async_stop(self) -> None:
        """Cancel pending background tasks and unsubscribe all MQTT handlers."""
        if self._pub_ids_task is not None:
            if not (hasattr(self._pub_ids_task, "done") and self._pub_ids_task.done() is True):
                self._pub_ids_task.cancel()
            self._pub_ids_task = None
        for unsub in self._unsub_list:
            unsub()
        self._unsub_list.clear()

    def _schedule_publish_monitored_ids(self) -> None:
        """Schedule background publish of monitored CAN IDs and track the task."""
        if not self.monitored_can_ids or not self.active_device_id:
            return
        if self._pub_ids_task is not None and not (
            hasattr(self._pub_ids_task, "done") and self._pub_ids_task.done() is True
        ):
            self._pub_ids_task.cancel()
        self._pub_ids_task = self.hass.async_create_task(
            self.async_publish_monitored_ids()
        )

    def _bind_device_id(self, dev_id: str | None) -> bool:
        """Bind coordinator to the first seen device ID; ignore messages from other devices."""
        if not dev_id or dev_id == "+":
            return False
        if self.active_device_id and dev_id != self.active_device_id:
            return False
        if not self.active_device_id:
            self.active_device_id = dev_id
            _LOGGER.info("CAN Do coordinator bound to active device ID '%s'", dev_id)
            self._schedule_publish_monitored_ids()
            pending_auto = self._pending_automations_by_device.pop(dev_id, None)
            self._pending_automations_by_device.clear()
            if pending_auto is not None:
                self._apply_automations_rules(pending_auto[0], is_retained=pending_auto[1])
        return True

    async def async_publish_monitored_ids(self) -> None:
        """Publish list of monitored CAN IDs to ESP32."""
        payload = json.dumps(self.monitored_can_ids)
        target_topic = self.sub_ids_topic
        _LOGGER.debug(
            "Publishing %d monitored CAN IDs to %s",
            len(self.monitored_can_ids),
            target_topic,
        )
        await mqtt.async_publish(self.hass, target_topic, payload, qos=1, retain=True)

    @callback
    def _handle_status_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle LWT online/offline transition."""
        parsed = self._split_device_topic(msg.topic)
        if not parsed or parsed[1] != "status":
            return

        status = msg.payload.strip().lower()
        if not self.active_device_id and self.device_id in ("auto", "*", "") and status != "online":
            return

        was_bound = self.active_device_id is not None
        if not self._bind_device_id(parsed[0]):
            return
        just_bound = not was_bound and self.active_device_id is not None

        was_avail = self.available
        new_avail = status == "online"
        if new_avail != was_avail:
            self.available = new_avail
            _LOGGER.info("CAN Do device '%s' status changed: %s", self.effective_device_id, status)
            self._notify_all_listeners()

        if new_avail and not was_avail and not just_bound and self.monitored_can_ids:
            self._schedule_publish_monitored_ids()

    @callback
    def _handle_active_ids_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle incoming active bus manifest from ESP32."""
        parsed = self._split_device_topic(msg.topic)
        if not parsed or parsed[1] != "active_ids" or not self._bind_device_id(parsed[0]):
            return

        payload = msg.payload.strip()
        if not payload:
            return
        try:
            raw_ids = json.loads(payload)
            if isinstance(raw_ids, list):
                new_active = {normalize_can_id(cid) for cid in raw_ids if cid}
                if new_active != self.active_can_ids:
                    self.active_can_ids = new_active
                    _LOGGER.debug(
                        "Updated active CAN IDs from %s: %d IDs detected",
                        msg.topic,
                        len(self.active_can_ids),
                    )
                    self._notify_all_listeners()
        except (json.JSONDecodeError, TypeError, ValueError) as ex:
            _LOGGER.debug("Failed parsing active_ids payload from %s: %s", msg.topic, ex)

    def is_can_id_active(self, can_id: str | None) -> bool:
        """Return True if CAN ID has been actively observed on the vehicle bus."""
        if not self.filter_active_ids or not can_id:
            return True
        norm = normalize_can_id(can_id)
        return norm in self.active_can_ids

    @staticmethod
    def _extract_automation_rules(data: Any) -> list[Any] | None:
        """Extract raw rule list from automations.json root array or wrapper object."""
        if isinstance(data, list):
            return data
        if isinstance(data, dict):
            rules = data.get("rules")
            if isinstance(rules, list):
                return rules
            autos = data.get("automations")
            if isinstance(autos, list):
                return autos
        return None

    @callback
    def _handle_automations_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle retained or live ESP32 automations.json snapshots."""
        parsed = self._split_device_topic(msg.topic)
        if not parsed or parsed[1] != "config/automations/state":
            return

        dev_id = parsed[0]
        raw_payload = msg.payload.strip() if isinstance(msg.payload, str) else ""
        if not raw_payload:
            return
        try:
            data = json.loads(raw_payload)
        except (json.JSONDecodeError, TypeError, ValueError) as ex:
            _LOGGER.debug("Failed parsing automations state from %s: %s", msg.topic, ex)
            return

        rules_list = self._extract_automation_rules(data)
        if rules_list is None:
            return

        raw_retain = getattr(msg, "retain", False)
        is_retained = raw_retain is True or (isinstance(raw_retain, int) and bool(raw_retain))

        # Avoid binding auto-discovery to an offline ghost device from its retained automations topic
        if not self.active_device_id and self.device_id in ("auto", "*", "") and is_retained:
            self._pending_automations_by_device[dev_id] = (rules_list, True)
            return

        if not self._bind_device_id(dev_id):
            return

        self._apply_automations_rules(rules_list, is_retained=is_retained)

    def _apply_automations_rules(self, rules_list: list[Any], *, is_retained: bool) -> None:
        """Update exposed automation rule snapshots and notify platform listeners."""
        next_exposed: dict[str, dict[str, Any]] = {}
        for item in rules_list:
            if not isinstance(item, dict):
                continue
            raw_id = item.get("id")
            if not isinstance(raw_id, str):
                continue
            rule_id = raw_id.strip()
            if not rule_id:
                continue

            ha_expose = item.get("ha_expose", True)
            if not isinstance(ha_expose, bool):
                ha_expose = bool(ha_expose)
            if not ha_expose:
                continue

            raw_name = item.get("name")
            name = raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else rule_id
            raw_enabled = item.get("enabled", True)
            enabled = bool(raw_enabled) if raw_enabled is not None else True
            raw_icon = item.get("ha_icon")
            ha_icon = raw_icon.strip() if isinstance(raw_icon, str) and raw_icon.strip() else "mdi:car-cog"

            entry: dict[str, Any] = {
                "id": rule_id,
                "name": name,
                "enabled": enabled,
                "ha_icon": ha_icon,
            }
            for opt_key in ("description", "category", "exec_mode"):
                opt_val = item.get(opt_key)
                if isinstance(opt_val, str) and opt_val.strip():
                    entry[opt_key] = opt_val.strip()
            next_exposed[rule_id] = entry

            norm_id = normalize_can_id(rule_id)
            state_str = "ON" if enabled else "OFF"
            if not is_retained:
                self.can_states[norm_id] = state_str
                self._record_state_seq(rule_id, False)
            elif norm_id not in self.can_states:
                self.can_states[norm_id] = state_str
                self._record_state_seq(rule_id, True)

        changed = (not self.has_automations_snapshot) or (next_exposed != self.exposed_automations)
        self.exposed_automations = next_exposed
        self.has_automations_snapshot = True
        if changed or not is_retained:
            self._notify_automation_listeners()

    def register_automation_listener(self, callback_fn: Callable[[], None]) -> Callable[[], None]:
        """Register callback invoked when exposed edge automations change."""
        if callback_fn not in self._automation_listeners:
            self._automation_listeners.append(callback_fn)

        def remove_listener() -> None:
            if callback_fn in self._automation_listeners:
                self._automation_listeners.remove(callback_fn)

        return remove_listener

    def _notify_automation_listeners(self) -> None:
        """Notify registered platforms of updated exposed automation definitions."""
        for listener in list(self._automation_listeners):
            try:
                listener()
            except Exception as err:
                _LOGGER.exception("Error in automation listener: %s", err)

    @callback
    def _handle_can_state_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle incoming raw CAN state frame."""
        # Topic format: {base_topic}/{device_id}/state/0x4CE
        parsed = self._split_device_topic(msg.topic)
        if not parsed or not parsed[1].startswith("state/"):
            return

        dev_id = parsed[0]
        can_id = normalize_can_id(parsed[1][len("state/"):])
        if not can_id or not self._bind_device_id(dev_id):
            return

        # Receiving live (non-retained) CAN states indicates the edge device is online
        raw_retain = getattr(msg, "retain", False)
        is_retained = raw_retain is True or (isinstance(raw_retain, int) and bool(raw_retain))
        if not self.available and not is_retained:
            self.available = True
            self._notify_all_listeners()

        hex_payload = msg.payload.strip()
        if not hex_payload:
            return

        # Handle direct decimal/numeric telemetry on non-0x entity topics (never overwrite raw 0x... CAN ID byte arrays!)
        if not can_id.startswith("0x"):
            num_match = _NUMERIC_SCALAR_RE.fullmatch(hex_payload)
            if num_match:
                clean_num = num_match.group(1)
                try:
                    val = float(clean_num)
                    if math.isfinite(val):
                        prev_val = self.can_states.get(can_id)
                        self.can_states[can_id] = val
                        self._record_state_seq(can_id, is_retained)
                        if can_id in ("phone_latitude", "phone_longitude"):
                            delta_thresh = 0.000001
                        elif can_id == "phone_location_accuracy":
                            delta_thresh = 0.5
                        elif "." in clean_num or can_id in ("vbat", "cond_aux_12v_battery") or can_id.startswith("bms_"):
                            delta_thresh = 0.05
                        else:
                            delta_thresh = 0.001
                        if (
                            not isinstance(prev_val, (int, float))
                            or isinstance(prev_val, bool)
                            or abs(prev_val - val) >= delta_thresh
                        ):
                            self._notify_can_listeners(can_id)
                            if can_id in ("phone_latitude", "phone_longitude", "phone_location_accuracy"):
                                self._handle_phone_location_scalar(can_id, val)
                            elif can_id in ("vbat", "cond_aux_12v_battery"):
                                for k in ("vbat", "cond_aux_12v_battery"):
                                    if k == can_id:
                                        continue
                                    self.can_states[k] = val
                                    self._record_state_seq(k, is_retained)
                                    self._notify_can_listeners(k)
                            elif can_id.startswith("bms_"):
                                for alias in _BMS_ALIASES.get(can_id, []):
                                    if alias == can_id:
                                        continue
                                    self.can_states[alias] = val
                                    self._record_state_seq(alias, is_retained)
                                    self._notify_can_listeners(alias)
                        return
                except ValueError:
                    pass

        # Raw CAN frames come on 0x... topics (2-16 even hex chars). Entity string labels (e.g. "P", "D", "Low Heat")
        # must never be truncated or parsed as hex byte arrays.
        if can_id.startswith("0x"):
            if len(hex_payload) < 2:
                return
            is_hex = (len(hex_payload) % 2 == 0) and len(hex_payload) <= 16 and all(c in "0123456789abcdefABCDEF" for c in hex_payload)
        else:
            is_hex = False
        if is_hex:
            try:
                byte_vals = [
                    int(hex_payload[i : i + 2], 16) for i in range(0, len(hex_payload), 2)
                ]
                # Drop SVM standby/init sentinel pulses broadcast every ~1.6s while ignition is off
                # (0x477: E0 FF F0 0F 0F FF FF FF; 0x476: 01 00 00 00 00 00 00 03) to prevent HA spam.
                if len(byte_vals) == 8:
                    if can_id == "0x477" and byte_vals == [0xE0, 0xFF, 0xF0, 0x0F, 0x0F, 0xFF, 0xFF, 0xFF]:
                        return
                    if can_id == "0x476" and byte_vals[:7] == [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]:
                        return

                prev_vals = self.can_states.get(can_id)
                self.can_states[can_id] = byte_vals

                # Skip duplicate identical frames without bumping recency sequence over newer optimistic state
                if isinstance(prev_vals, list) and prev_vals == byte_vals:
                    if can_id not in self._state_seq:
                        self._record_state_seq(can_id, is_retained)
                    return

                # Filter out alive counter / checksum changes (E-GMP Byte 7 / D8) on known telemetry IDs
                if can_id in _CRC_CAN_IDS and isinstance(prev_vals, list) and len(prev_vals) == len(byte_vals) == 8:
                    # 0x226 carries CLU_AVGFCU efficiency unit in D8 bits 0..1 (mask 0x03)
                    d8_same = True if can_id != "0x226" else ((prev_vals[7] & 0x03) == (byte_vals[7] & 0x03))
                    if prev_vals[:7] == byte_vals[:7] and d8_same:
                        if can_id not in self._state_seq:
                            self._record_state_seq(can_id, is_retained)
                        return

                # Filter out AUTOSAR CRC16 + alive counter changes (Bytes 0-2 / D1-D3) on E-GMP frames
                if can_id in _AUTOSAR_HEAD_CRC_CAN_IDS and isinstance(prev_vals, list) and len(prev_vals) == len(byte_vals) == 8:
                    if prev_vals[3:] == byte_vals[3:]:
                        if can_id not in self._state_seq:
                            self._record_state_seq(can_id, is_retained)
                        return

                # Filter out 1 Hz seconds-only ticks (Byte 3 / D4) on Head-Unit clock frames (0x4F0 / 0x4EB)
                if can_id in _CLOCK_SECONDS_CAN_IDS and isinstance(prev_vals, list) and len(prev_vals) == len(byte_vals) == 8:
                    if prev_vals[:3] == byte_vals[:3] and prev_vals[4:] == byte_vals[4:]:
                        if can_id not in self._state_seq:
                            self._record_state_seq(can_id, is_retained)
                        return

                self._record_state_seq(can_id, is_retained)
                self._notify_can_listeners(can_id)
            except ValueError:
                self.can_states[can_id] = hex_payload
                self._record_state_seq(can_id, is_retained)
                self._notify_can_listeners(can_id)
        else:
            # String or label state (e.g. "Locked / Lock", "Unlocked / Unlock", "All Doors Closed")
            prev_val = self.can_states.get(can_id)
            self.can_states[can_id] = hex_payload
            self._record_state_seq(can_id, is_retained)
            if can_id in ("phone_location", "phone_location_attrs"):
                self._handle_phone_location_payload(hex_payload)
            if prev_val != hex_payload:
                self._notify_can_listeners(can_id)

    def register_listener(self, can_id: str, callback_fn: Callable[[], None]) -> Callable[[], None]:
        """Register entity callback for a specific state CAN ID."""
        norm_id = normalize_can_id(can_id)
        if not norm_id:
            return lambda: None

        if norm_id not in self._listeners:
            self._listeners[norm_id] = []
        if callback_fn not in self._listeners[norm_id]:
            self._listeners[norm_id].append(callback_fn)

        def remove_listener() -> None:
            if norm_id in self._listeners and callback_fn in self._listeners[norm_id]:
                self._listeners[norm_id].remove(callback_fn)

        return remove_listener

    def _resolve_and_bind_ble_device(
        self, msg: mqtt.ReceiveMessage, expected_suffix: str, payload: dict[str, Any]
    ) -> bool:
        """Extract device_id from BLE topic/payload and bind or filter against active_device_id."""
        topic = getattr(msg, "topic", None)
        topic_dev_id: str | None = None
        if isinstance(topic, str):
            parsed = self._split_device_topic(topic)
            if parsed is not None:
                if parsed[1] != expected_suffix:
                    return False
                topic_dev_id = parsed[0]
            elif topic not in (f"{self.base_topic}/{expected_suffix}", expected_suffix):
                return False

        raw_payload_dev_id = payload.get("device_id") if isinstance(payload, dict) else None
        payload_dev_id = str(raw_payload_dev_id).strip() if raw_payload_dev_id else None
        if topic_dev_id and payload_dev_id and topic_dev_id != payload_dev_id:
            return False

        dev_id = topic_dev_id or payload_dev_id or ""
        return self._bind_device_id(dev_id)

    @callback
    def _handle_ble_button_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle incoming BLE remote button or combo chord event."""
        try:
            payload = json.loads(msg.payload)
            if not isinstance(payload, dict):
                return
        except (json.JSONDecodeError, TypeError, ValueError) as ex:
            raw = msg.payload.strip() if isinstance(msg.payload, str) else ""
            if not raw or raw.startswith(("{", "[")):
                _LOGGER.debug("Failed parsing ble_button payload from %s: %s", getattr(msg, "topic", ""), ex)
                return
            payload = {"button": raw, "action": "press"}

        if not self._resolve_and_bind_ble_device(msg, "ble_button", payload):
            return

        action_str = str(payload.get("action", "press"))
        raw_hold = payload.get("hold_seconds")
        hold_seconds = 0
        if raw_hold is not None:
            try:
                hold_seconds = max(0, int(raw_hold))
            except (TypeError, ValueError):
                hold_seconds = 0
        if not hold_seconds:
            m = re.match(r"^hold_(\d+)s$", action_str, re.IGNORECASE)
            if m:
                hold_seconds = int(m.group(1))
        payload["hold_seconds"] = hold_seconds

        self.last_ble_button = payload
        _LOGGER.debug("BLE button event received: %s", payload)

        event_data = {
            "device_id": self.effective_device_id,
            "address": payload.get("address", ""),
            "button": payload.get("button", ""),
            "action": payload.get("action", "press"),
            "combo": payload.get("combo", ""),
            "hold_seconds": hold_seconds,
        }
        self.hass.bus.async_fire("cando_ble_button_event", event_data)

        for listener in list(self._ble_button_listeners):
            try:
                listener()
            except Exception as err:
                _LOGGER.exception("Error in BLE button listener: %s", err)

    @callback
    def _handle_ble_beacon_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle incoming BLE beacon / iBeacon proximity event."""
        try:
            payload = json.loads(msg.payload)
            if not isinstance(payload, dict):
                return
        except (json.JSONDecodeError, TypeError, ValueError) as ex:
            _LOGGER.debug("Failed parsing ble_beacon payload from %s: %s", getattr(msg, "topic", ""), ex)
            return

        if not self._resolve_and_bind_ble_device(msg, "ble_beacon", payload):
            return

        key = payload.get("uuid") or payload.get("mac") or payload.get("name")
        if not key:
            return

        evt = payload.get("event", "proximity")
        is_pres = payload.get("present") if "present" in payload else payload.get("is_present")
        if is_pres is None:
            is_pres = evt in ("enter", "proximity", "present")
        is_pres = bool(is_pres)
        payload["present"] = is_pres

        self.ble_beacons[key] = payload
        self.last_ble_beacon = payload
        _LOGGER.debug("BLE beacon event received: %s", payload)

        event_data = {
            "device_id": self.effective_device_id,
            "uuid": payload.get("uuid", ""),
            "mac": payload.get("mac", ""),
            "name": payload.get("name", ""),
            "event": evt,
            "rssi": payload.get("rssi", 0),
            "major": payload.get("major", 0),
            "minor": payload.get("minor", 0),
            "present": is_pres,
        }
        self.hass.bus.async_fire("cando_ble_beacon_event", event_data)

        for listener in list(self._ble_beacon_listeners):
            try:
                listener()
            except Exception as err:
                _LOGGER.exception("Error in BLE beacon listener: %s", err)

    @callback
    def _handle_ble_device_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Handle incoming BLE device connection / presence event."""
        try:
            payload = json.loads(msg.payload)
            if not isinstance(payload, dict):
                return
        except (json.JSONDecodeError, TypeError, ValueError) as ex:
            _LOGGER.debug("Failed parsing ble_device payload from %s: %s", getattr(msg, "topic", ""), ex)
            return

        if not self._resolve_and_bind_ble_device(msg, "ble_device", payload):
            return

        address = payload.get("address")
        if not address:
            return

        is_conn = payload.get("connected") if "connected" in payload else (payload.get("event", "connected") == "connected")
        payload["connected"] = bool(is_conn)

        self.ble_devices[address] = payload
        self.last_ble_device = payload
        _LOGGER.debug("BLE device event received: %s", payload)

        event_data = {
            "device_id": self.effective_device_id,
            "address": address,
            "name": payload.get("name", ""),
            "event": payload.get("event", "connected"),
            "rssi": payload.get("rssi", 0),
            "connected": payload["connected"],
        }
        self.hass.bus.async_fire("cando_ble_device_event", event_data)

        for listener in list(self._ble_device_listeners):
            try:
                listener()
            except Exception as err:
                _LOGGER.exception("Error in BLE device listener: %s", err)

    def register_ble_button_listener(self, callback_fn: Callable[[], None]) -> Callable[[], None]:
        """Register entity callback for BLE remote button events."""
        self._ble_button_listeners.append(callback_fn)
        def remove_listener() -> None:
            if callback_fn in self._ble_button_listeners:
                self._ble_button_listeners.remove(callback_fn)
        return remove_listener

    def register_ble_beacon_listener(self, callback_fn: Callable[[], None]) -> Callable[[], None]:
        """Register entity callback for BLE beacon events."""
        self._ble_beacon_listeners.append(callback_fn)
        def remove_listener() -> None:
            if callback_fn in self._ble_beacon_listeners:
                self._ble_beacon_listeners.remove(callback_fn)
        return remove_listener

    def register_ble_device_listener(self, callback_fn: Callable[[], None]) -> Callable[[], None]:
        """Register entity callback for BLE device presence/connection events."""
        self._ble_device_listeners.append(callback_fn)
        def remove_listener() -> None:
            if callback_fn in self._ble_device_listeners:
                self._ble_device_listeners.remove(callback_fn)
        return remove_listener

    def register_location_listener(self, callback_fn: Callable[[], None]) -> Callable[[], None]:
        """Register entity callback for companion app GPS location updates."""
        if callback_fn not in self._location_listeners:
            self._location_listeners.append(callback_fn)
        def remove_listener() -> None:
            if callback_fn in self._location_listeners:
                self._location_listeners.remove(callback_fn)
        return remove_listener

    def _notify_location_listeners(self) -> None:
        """Notify registered location listeners (e.g. device_tracker)."""
        for listener in list(self._location_listeners):
            try:
                listener()
            except Exception as err:
                _LOGGER.exception("Error in location listener: %s", err)

    @staticmethod
    def _parse_valid_coord(raw: Any, limit: float) -> float | None:
        """Parse and range-check a latitude or longitude value."""
        if isinstance(raw, bool):
            return None
        try:
            val = float(raw)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(val) or val < -limit or val > limit:
            return None
        return val

    @staticmethod
    def _parse_valid_accuracy(raw: Any) -> int | None:
        """Parse and validate GPS accuracy in meters."""
        if isinstance(raw, bool) or raw is None:
            return None
        try:
            val = float(raw)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(val) or val < 0.0 or val > 100000.0:
            return None
        return int(round(val))

    def _set_phone_location(
        self,
        lat: float,
        lon: float,
        accuracy: int | None = None,
        timestamp_ms: int | None = None,
        *,
        atomic: bool = False,
    ) -> None:
        """Store validated GPS coordinates and notify device_tracker listeners on change."""
        if atomic:
            self._has_atomic_location = True
        prev = self.phone_location
        eff_acc = accuracy
        if eff_acc is None:
            cached_acc = self.can_states.get("phone_location_accuracy")
            eff_acc = self._parse_valid_accuracy(cached_acc)
        if eff_acc is None and isinstance(prev, dict):
            eff_acc = prev.get("accuracy")
        eff_ts = timestamp_ms
        if eff_ts is None and isinstance(prev, dict) and prev.get("latitude") == lat and prev.get("longitude") == lon:
            eff_ts = prev.get("timestamp_ms")

        next_loc: dict[str, Any] = {
            "latitude": lat,
            "longitude": lon,
        }
        if eff_acc is not None:
            next_loc["accuracy"] = eff_acc
        if eff_ts is not None:
            next_loc["timestamp_ms"] = eff_ts

        if next_loc != prev:
            self.phone_location = next_loc
            self._notify_location_listeners()

    def _handle_phone_location_payload(self, raw_payload: str) -> None:
        """Parse atomic 'lat,lon' or JSON GPS location payload."""
        text = raw_payload.strip()
        if not text:
            return

        if text.startswith("{"):
            try:
                data = json.loads(text)
            except (json.JSONDecodeError, TypeError, ValueError):
                return
            if not isinstance(data, dict):
                return
            lat = self._parse_valid_coord(data.get("latitude", data.get("lat")), 90.0)
            lon = self._parse_valid_coord(
                data.get("longitude", data.get("lon", data.get("lng"))), 180.0
            )
            if lat is None or lon is None:
                return
            acc = self._parse_valid_accuracy(
                data.get("gps_accuracy", data.get("accuracy", data.get("accuracy_m")))
            )
            ts_raw = data.get("timestamp_ms", data.get("timestamp"))
            ts_ms: int | None = None
            if isinstance(ts_raw, (int, float)) and not isinstance(ts_raw, bool) and math.isfinite(ts_raw) and ts_raw > 0:
                ts_ms = int(ts_raw * 1000) if ts_raw < 1e12 else int(ts_raw)
            self._set_phone_location(lat, lon, accuracy=acc, timestamp_ms=ts_ms, atomic=True)
            return

        parts = text.split(",")
        if len(parts) == 2:
            lat = self._parse_valid_coord(parts[0].strip(), 90.0)
            lon = self._parse_valid_coord(parts[1].strip(), 180.0)
            if lat is not None and lon is not None:
                self._set_phone_location(lat, lon, atomic=True)

    def _handle_phone_location_scalar(self, key: str, val: float) -> None:
        """Handle scalar phone_latitude, phone_longitude, or phone_location_accuracy state updates."""
        if key == "phone_location_accuracy":
            acc = self._parse_valid_accuracy(val)
            if acc is None or not isinstance(self.phone_location, dict):
                return
            if self.phone_location.get("accuracy") != acc:
                self.phone_location = {**self.phone_location, "accuracy": acc}
                self._notify_location_listeners()
            return

        # When atomic phone_location / phone_location_attrs is active, avoid tearing lat/lon across separate messages
        if self._has_atomic_location:
            return

        lat = self._parse_valid_coord(self.can_states.get("phone_latitude"), 90.0)
        lon = self._parse_valid_coord(self.can_states.get("phone_longitude"), 180.0)
        if lat is not None and lon is not None:
            self._set_phone_location(lat, lon, atomic=False)

    def _notify_can_listeners(self, can_id: str) -> None:
        """Notify listeners subscribed to a specific CAN ID."""
        can_id_norm = normalize_can_id(can_id)
        listeners = self._listeners.get(can_id_norm, [])
        for listener in list(listeners):
            try:
                listener()
            except Exception as err:
                _LOGGER.exception("Error in entity listener callback: %s", err)

    def _notify_all_listeners(self) -> None:
        """Notify all listeners across all CAN IDs."""
        seen = set()
        for listeners in self._listeners.values():
            for listener in listeners:
                if listener not in seen:
                    seen.add(listener)
                    try:
                        listener()
                    except Exception as err:
                        _LOGGER.exception("Error in availability listener: %s", err)
        for listener in list(self._location_listeners):
            if listener not in seen:
                seen.add(listener)
                try:
                    listener()
                except Exception as err:
                    _LOGGER.exception("Error in location availability listener: %s", err)

    def get_can_payload(self, can_id: str | None) -> list[int] | None:
        """Retrieve current cached 8-byte payload for a CAN ID."""
        if not can_id:
            return None
        norm = normalize_can_id(can_id)
        val = self.can_states.get(norm)
        if val is None:
            raw_lower = can_id.strip().lower()
            if raw_lower != norm:
                val = self.can_states.get(raw_lower)
        return val if isinstance(val, list) else None

    def _record_state_seq(self, key: str, is_retained: bool) -> None:
        """Track arrival recency; retained messages at boot stay at seq 0 so live updates win."""
        norm = normalize_can_id(key)
        if not norm:
            return
        if is_retained and norm not in self._state_seq:
            self._state_seq[norm] = 0
        else:
            self._seq_counter += 1
            self._state_seq[norm] = self._seq_counter

    def set_optimistic_state(self, key: str, value: Any) -> None:
        """Record an optimistic local entity state with the highest recency sequence."""
        norm = normalize_can_id(key)
        if not norm:
            return
        self.can_states[norm] = value
        self._seq_counter += 1
        self._state_seq[norm] = self._seq_counter

    def prefer_direct_state(
        self,
        entity_id: str,
        state_can_ids: str | tuple[str, ...] | list[str] | None = None,
    ) -> bool:
        """Return True when direct entity state should take precedence over raw CAN frames."""
        if not entity_id or self.get_can_state(entity_id) is None:
            return False
        ent_key = normalize_can_id(entity_id)
        if (
            ent_key in (
                "vbat",
                "cond_aux_12v_battery",
                "remote_climate",
                "remote_climate_state",
                "battery_preconditioning",
                "battery_preconditioning_state",
            )
            or ent_key.startswith("bms_")
        ):
            return True

        if not state_can_ids:
            return True
        raw_cids = (state_can_ids,) if isinstance(state_can_ids, str) else tuple(state_can_ids)
        active_cids: list[str] = []
        for cid in raw_cids:
            norm_cid = normalize_can_id(cid)
            if not norm_cid or norm_cid in ("0x7ec", "vbat"):
                continue
            has_state = (
                self.get_can_payload(norm_cid) is not None
                if norm_cid.startswith("0x")
                else self.get_can_state(norm_cid) is not None
            )
            if has_state:
                active_cids.append(norm_cid)

        if not active_cids:
            return True

        ent_seq = self._state_seq.get(ent_key, 0)
        can_seq = max(self._state_seq.get(cid, 0) for cid in active_cids)
        return ent_seq > can_seq

    def get_can_state(self, key: str | None) -> Any:
        """Retrieve any cached state (list, float, str) for an entity or CAN ID."""
        if not key:
            return None
        norm = normalize_can_id(key)
        val = self.can_states.get(norm)
        if val is None:
            raw_lower = key.strip().lower()
            if raw_lower != norm:
                val = self.can_states.get(raw_lower)
        return val

    async def async_send_action(
        self,
        can_id: str,
        delay_ms: int,
        steps: list[dict[str, Any]],
        bus: int | None = None,
    ) -> None:
        """Send raw action burst to ESP32 edge device over MQTT."""
        payload_obj: dict[str, Any] = {
            "can_id": can_id,
            "delay_ms": delay_ms,
            "steps": steps,
        }
        if bus is not None:
            payload_obj["bus"] = bus
        json_payload = json.dumps(payload_obj)
        _LOGGER.debug("Sending CAN burst to %s: %s", self.tx_topic, json_payload)
        await mqtt.async_publish(self.hass, self.tx_topic, json_payload, qos=1)

    async def async_send_entity_command(self, entity_id: str, command: str) -> None:
        """Send high-level entity command (e.g. lock/unlock) to ESP32 edge device over MQTT."""
        topic = self._device_topic(f"set/{entity_id}")
        await mqtt.async_publish(self.hass, topic, command, qos=1)

    async def async_send_remote_climate(
        self,
        action: str = "start",
        target_temp: float = 22.0,
        defrost: bool = False,
        duration_sec: int = 900,
        rear_defrost: bool = False,
        steering_heat: bool = False,
        driver_seat: str | int | None = None,
        passenger_seat: str | int | None = None,
        rear_left_seat: str | int | None = None,
        rear_right_seat: str | int | None = None,
    ) -> None:
        """Send remote climate command to ESP32 edge device over MQTT."""
        temp_c = float(target_temp)
        if temp_c > 40.0:
            temp_c = round((temp_c - 32.0) * 5.0 / 9.0, 1)
        temp_c = max(14.0, min(32.0, temp_c))
        payload_obj: dict[str, Any] = {
            "action": action,
            "temp": temp_c,
            "defrost": bool(defrost),
            "rear_defrost": bool(rear_defrost),
            "steering_heat": bool(steering_heat),
            "duration": duration_sec,
        }
        for key, val in (
            ("driver_seat", driver_seat),
            ("passenger_seat", passenger_seat),
            ("rear_left_seat", rear_left_seat),
            ("rear_right_seat", rear_right_seat),
        ):
            if val is not None and str(val).strip() not in ("", "none", "None"):
                payload_obj[key] = val
        json_payload = json.dumps(payload_obj)
        topic = self.climate_topic
        _LOGGER.debug("Sending remote climate command to %s: %s", topic, json_payload)
        await mqtt.async_publish(self.hass, topic, json_payload, qos=1)

    async def async_send_notification(
        self,
        message: str,
        level: str = "info",
        hold_ms: int | None = None,
        subtitle: str | None = None,
        style: str | None = None,
    ) -> None:
        """Send cluster notification (OSD track popup or Call modal) to ESP32 edge device over MQTT."""
        if not message or not str(message).strip():
            return
        payload_obj: dict[str, Any] = {
            "message": message,
            "level": level,
        }
        if subtitle and str(subtitle).strip():
            payload_obj["subtitle"] = str(subtitle).strip()
        if style and str(style).strip() and str(style).strip() != "media":
            payload_obj["style"] = str(style).strip()
        if hold_ms is not None:
            payload_obj["hold_ms"] = hold_ms
        json_payload = json.dumps(payload_obj)
        _LOGGER.debug("Sending cluster notification to %s: %s", self.notify_topic, json_payload)
        await mqtt.async_publish(self.hass, self.notify_topic, json_payload, qos=1)

    async def async_send_hud_nav(
        self,
        icon: int = 11,
        distance_meters: int = 0,
        bars: int = 0,
        street: str | None = None,
        speed_limit_kph: int = 0,
        camera_alert: bool = False,
        direction: int | None = None,
        lanes: int | None = None,
        lane_directions: list[int] | None = None,
        lane_recommended: list[int | bool] | None = None,
        platform: str | None = None,
        ar_horizon: str | None = None,
        unit: str | None = None,
        camera_alert_type: int | None = None,
        overspeed_alarm: int | None = None,
        warning_zone: int | None = None,
        curve_warning: int | None = None,
        warn_distance: int | None = None,
        isla_flash_mode: int | None = None,
    ) -> None:
        """Send HUD turn-by-turn navigation instruction to ESP32 edge device over MQTT."""
        payload_obj: dict[str, Any] = {
            "icon": icon,
            "distance": distance_meters,
            "bars": bars,
        }
        if street:
            payload_obj["street"] = street
        if speed_limit_kph:
            payload_obj["speed_limit"] = speed_limit_kph
        if camera_alert:
            payload_obj["camera_alert"] = camera_alert
        if camera_alert_type is not None:
            payload_obj["camera_alert_type"] = camera_alert_type
        if overspeed_alarm is not None:
            payload_obj["overspeed_alarm"] = overspeed_alarm
        if warning_zone is not None:
            payload_obj["warning_zone"] = warning_zone
        if curve_warning is not None:
            payload_obj["curve_warning"] = curve_warning
        if warn_distance is not None:
            payload_obj["warn_distance"] = warn_distance
        if isla_flash_mode is not None:
            payload_obj["isla_flash_mode"] = isla_flash_mode
        if direction is not None:
            payload_obj["direction"] = direction
        if lanes is not None:
            payload_obj["lanes"] = lanes
        if lane_directions is not None:
            payload_obj["lane_directions"] = lane_directions
        if lane_recommended is not None:
            payload_obj["lane_recommended"] = lane_recommended
        if platform:
            payload_obj["platform"] = platform
        if ar_horizon:
            payload_obj["ar_horizon"] = ar_horizon
        if unit:
            payload_obj["unit"] = unit

        json_payload = json.dumps(payload_obj)
        nav_topic = self.nav_topic
        _LOGGER.debug("Sending HUD navigation instruction to %s: %s", nav_topic, json_payload)
        await mqtt.async_publish(self.hass, nav_topic, json_payload, qos=1)

    async def async_clear_hud_nav(self) -> None:
        """Clear active HUD navigation guidance on ESP32 edge device."""
        payload_obj = {"action": "clear"}
        json_payload = json.dumps(payload_obj)
        nav_topic = self.nav_topic
        _LOGGER.debug("Clearing HUD navigation on %s", nav_topic)
        await mqtt.async_publish(self.hass, nav_topic, json_payload, qos=1)

    async def async_send_audio_dsp(
        self,
        volume: int | None = None,
        fader: int | None = None,
        balance: int | None = None,
        bass: int | None = None,
        midrange: int | None = None,
        treble: int | None = None,
        quiet_mode: bool | None = None,
        kids_mode: bool | None = None,
        master_mute: bool | None = None,
        surround: bool | None = None,
        sdvc: bool | None = None,
        can_id: str | None = None,
    ) -> None:
        """Send DSP external amplifier audio control command (E-GMP 0x637/0x631 or legacy 0x520/0x60C)."""
        vid = self.vehicle_id.lower()
        is_egmp = (
            "egmp" in vid
            or vid.startswith(("hi5", "hi6", "ev6", "gv60"))
            or vid in ("hyundai_ioniq5", "hyundai_ioniq6", "kia_ev6", "genesis_gv60")
        )

        # Native E-GMP Meridian/External AMP path: 0x637 (Vol/Bal/Fad/EQ), 0x631 (Mute/Horizon Surround), 0x630 (SDVC)
        if not can_id and is_egmp:
            data_637 = [0xFF] * 8
            has_637 = False
            if volume is not None:
                data_637[0] = max(0, min(75, int(volume)))
                has_637 = True
            if balance is not None:
                data_637[1] = max(0, min(20, int(balance + 10)))
                has_637 = True
            if fader is not None:
                data_637[2] = max(0, min(20, int(fader + 10)))
                has_637 = True
            elif quiet_mode is True:
                data_637[2] = 0x14  # Full Front (+10)
                has_637 = True
            elif kids_mode is True:
                data_637[2] = 0x00  # Full Rear (-10)
                has_637 = True
            elif quiet_mode is False or kids_mode is False:
                data_637[2] = 0x0A  # Family Mode / Centered (0)
                has_637 = True
            if bass is not None:
                data_637[3] = max(0, min(20, int(bass + 10)))
                has_637 = True
            if midrange is not None:
                data_637[4] = max(0, min(20, int(midrange + 10)))
                has_637 = True
            if treble is not None:
                data_637[5] = max(0, min(20, int(treble + 10)))
                has_637 = True
            if has_637:
                hex_637 = "".join(f"{b:02X}" for b in data_637)
                steps_637 = [
                    {"payload": hex_637, "repeat": 3, "delay_ms": 40},
                    {"payload": "FFFFFFFFFFFFFFFF", "repeat": 3, "delay_ms": 40},
                ]
                _LOGGER.debug("Sending Audio DSP 0x637 command: %s", hex_637)
                await self.async_send_action("0x637", 40, steps_637, bus=0)
            if master_mute is not None:
                mute_hex = "FFFFF7FFFFFFFFFF" if master_mute else "FFFFF3FFFFFFFFFF"
                steps_631 = [
                    {"payload": mute_hex, "repeat": 3, "delay_ms": 40},
                    {"payload": "FFFFFFFFFFFFFFFF", "repeat": 3, "delay_ms": 40},
                ]
                _LOGGER.debug("Sending Audio Master Mute 0x631 command: %s", mute_hex)
                await self.async_send_action("0x631", 40, steps_631, bus=0)
            if surround is not None:
                # Meridian Horizon Mode (0x631 D4:0x0C: 1=Surround/0x07, 0=Authentic/0x03; idle F8 FF FF 0F 00 07 FC 00)
                surr_hex = "F8FFFF070007FC00" if surround else "F8FFFF030007FC00"
                steps_surr = [
                    {"payload": surr_hex, "repeat": 3, "delay_ms": 40},
                    {"payload": "F8FFFF0F0007FC00", "repeat": 3, "delay_ms": 40},
                ]
                _LOGGER.debug("Sending Meridian Horizon Surround 0x631 command: %s", surr_hex)
                await self.async_send_action("0x631", 40, steps_surr, bus=0)
            if sdvc is not None:
                # 4-step SDVC (0x630 D2:0x0E: 2=Medium/0xF5 when On, 0=Off/0xF1 when Off; idle FF..FF)
                sdvc_hex = "FFF5FFFFFFFFFFFF" if sdvc else "FFF1FFFFFFFFFFFF"
                steps_sdvc = [
                    {"payload": sdvc_hex, "repeat": 3, "delay_ms": 40},
                    {"payload": "FFFFFFFFFFFFFFFF", "repeat": 3, "delay_ms": 40},
                ]
                _LOGGER.debug("Sending SDVC 0x630 command: %s", sdvc_hex)
                await self.async_send_action("0x630", 40, steps_sdvc, bus=0)
            return

        target_can_id = can_id or ("0x60C" if is_egmp else "0x520")

        cached = self.get_can_payload(target_can_id)
        if cached and len(cached) == 8:
            data = list(cached)
        else:
            data = [0x19, 0x00, 0x0A, 0x0A, 0x0A, 0x0A, 0x0A, 0x00]

        if volume is not None:
            data[0] = max(0, min(75, int(volume)))

        if fader is not None:
            data[2] = max(0, min(20, int(fader + 10)))

        if balance is not None:
            data[3] = max(0, min(20, int(balance + 10)))

        if bass is not None:
            data[4] = max(0, min(20, int(bass + 10)))

        if midrange is not None:
            data[5] = max(0, min(20, int(midrange + 10)))

        if treble is not None:
            data[6] = max(0, min(20, int(treble + 10)))

        if master_mute is not None:
            if master_mute:
                data[7] |= 0x01
            else:
                data[7] &= ~0x01

        if quiet_mode is not None:
            if quiet_mode:
                data[7] |= 0x02
                if data[0] > 25:
                    data[0] = 25
                data[2] = 0x00
            else:
                data[7] &= ~0x02

        if kids_mode is not None:
            if kids_mode:
                data[7] |= 0x04
                data[2] = 0x14
                if data[0] > 25:
                    data[0] = 25
            else:
                data[7] &= ~0x04

        if sdvc is not None:
            if sdvc:
                data[7] |= 0x08
            else:
                data[7] &= ~0x08

        if surround is not None:
            if surround:
                data[7] |= 0x10
            else:
                data[7] &= ~0x10

        hex_payload = "".join(f"{b:02X}" for b in data)
        steps = [{"payload": hex_payload, "repeat": 1, "delay_ms": 20}]
        _LOGGER.debug("Sending Audio DSP command to %s: %s", target_can_id, hex_payload)
        await self.async_send_action(target_can_id, 20, steps)


