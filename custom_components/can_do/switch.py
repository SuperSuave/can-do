"""Switch platform for CAN Do integration."""

import logging
from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .can_utils import (
    build_action_steps,
    find_switch_option,
    is_off_option_label,
    is_on_option_label,
    option_matches,
    resolve_base_payload,
    resolve_effective_mask,
)
from .catalog_loader import check_match
from .const import DOMAIN, VERSION
from .coordinator import CanDoDataCoordinator
from .entity import (
    CanDoEntity,
    prune_stale_automation_entities,
    remove_dynamic_entity,
)

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do switch entities from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[SwitchEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "switch":
            entities.append(CanDoSwitchEntity(coordinator, cmd))

    async_add_entities(entities)

    auto_switches: dict[str, CanDoAutomationSwitchEntity] = {}
    unique_id_prefix = f"{coordinator.device_id}_automation_"

    def _sync_automations() -> None:
        exposed = coordinator.exposed_automations
        new_entities: list[SwitchEntity] = []
        for rule_id, rule in exposed.items():
            existing = auto_switches.get(rule_id)
            if existing is None:
                ent = CanDoAutomationSwitchEntity(coordinator, rule)
                auto_switches[rule_id] = ent
                new_entities.append(ent)
            else:
                existing.update_rule(rule)

        for removed_id in list(auto_switches):
            if removed_id not in exposed:
                removed_ent = auto_switches.pop(removed_id)
                remove_dynamic_entity(hass, removed_ent)

        if new_entities:
            async_add_entities(new_entities)

        if coordinator.has_automations_snapshot:
            valid_uids = {f"{unique_id_prefix}{rid}" for rid in exposed}
            prune_stale_automation_entities(
                hass, entry.entry_id, "switch", unique_id_prefix, valid_uids
            )

    _sync_automations()
    unsub = coordinator.register_automation_listener(_sync_automations)
    if hasattr(entry, "async_on_unload"):
        entry.async_on_unload(unsub)


class CanDoSwitchEntity(CanDoEntity, SwitchEntity):
    """Switch entity representing toggleable CAN functions."""

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize switch entity."""
        super().__init__(coordinator, command)
        self._is_on: bool = False

    @property
    def is_on(self) -> bool:
        """Return True if switch is on."""
        # Charging control switch: derive live state from cond_charging / 0x326 (BMS_06_100ms_1)
        # rather than transient 0x39B command bursts, while preserving optimistic HA toggle feedback.
        if self.entity_id_str == "remote_charging_tmu":
            if self.coordinator.prefer_direct_state(
                self.entity_id_str, ("0x326", "cond_charging")
            ):
                opt_val = self.coordinator.get_can_state(self.entity_id_str)
                if isinstance(opt_val, bool):
                    return opt_val
                if isinstance(opt_val, (int, float)):
                    return bool(opt_val != 0)
                if isinstance(opt_val, str):
                    ds = opt_val.strip().upper()
                    if is_off_option_label(opt_val) or ds in ("FALSE", "0"):
                        return False
                    if is_on_option_label(opt_val) or ds in ("TRUE", "1"):
                        return True

            if self.coordinator.prefer_direct_state("cond_charging", "0x326"):
                chg_state = self.coordinator.get_can_state("cond_charging")
                if isinstance(chg_state, bool):
                    return chg_state
                if isinstance(chg_state, (int, float)):
                    return bool(chg_state != 0)
                if isinstance(chg_state, str):
                    cs = chg_state.strip().lower()
                    if "not charging" in cs or "disconnected" in cs or is_off_option_label(chg_state):
                        return False
                    if "charging" in cs or is_on_option_label(chg_state):
                        return True

            p_326 = self.coordinator.get_can_payload("0x326")
            if p_326 and len(p_326) >= 5:
                return (p_326[4] & 0x03) == 0x01

            return self._is_on

        # 1. Direct entity string/boolean/numeric state from coordinator (only when newer than raw CAN or no raw frame cached)
        direct_str = (
            self.coordinator.get_can_state(self.entity_id_str)
            if self.coordinator.prefer_direct_state(self.entity_id_str, self.state_can_id)
            else None
        )
        if isinstance(direct_str, bool):
            return direct_str
        if isinstance(direct_str, (int, float)):
            return bool(direct_str != 0)
        if isinstance(direct_str, str):
            ds = direct_str.strip().upper()
            if is_off_option_label(direct_str) or ds in ("FALSE", "0"):
                return False
            if is_on_option_label(direct_str) or ds in ("TRUE", "1", "HEAT"):
                return True

        if not self.state_can_id:
            return self._is_on

        payload = self.coordinator.get_can_payload(self.state_can_id)
        if not payload:
            return self._is_on

        # Check options using word-boundary ON/OFF detection
        on_opt = find_switch_option(self.command, True)
        for opt in self.command.get("options", []):
            label = opt.get("label", "")
            match_spec = opt.get("match") or opt.get("payload")
            is_off = is_off_option_label(label)
            is_on = is_on_option_label(label) or (on_opt is opt and not is_off)
            if option_matches(payload, opt, self.command, fallback_to_payload=True):
                if is_off:
                    return False
                if is_on:
                    return True
            elif not match_spec and is_on and opt.get("default") and self._is_on:
                return True

        # Check command-level match
        if "match" in self.command:
            return check_match(payload, self.command["match"], resolve_effective_mask(self.command))

        return self._is_on

    async def _async_set_switch_state(self, turn_on: bool) -> None:
        """Turn the switch on or off."""
        if "remote_climate" in self.entity_id_str:
            await self.coordinator.async_send_remote_climate(
                action="start" if turn_on else "stop"
            )
            self._is_on = turn_on
            self.coordinator.set_optimistic_state(self.entity_id_str, "ON" if turn_on else "OFF")
            self.async_write_ha_state()
            return

        net = self.command.get("network", {})
        action_can_id = net.get("action_can_id", self.state_can_id or "0x000")
        delay_ms = net.get("delay_ms", 20)
        bus = net.get("bus")

        target_opt = find_switch_option(self.command, turn_on)
        base_payload = resolve_base_payload(
            self.coordinator, self.command, action_can_id, self.state_can_id
        )

        steps = build_action_steps(self.command, target_opt, base_payload)
        if steps:
            await self.coordinator.async_send_action(action_can_id, delay_ms, steps, bus=bus)

        self._is_on = turn_on
        self.coordinator.set_optimistic_state(self.entity_id_str, "ON" if turn_on else "OFF")
        self.async_write_ha_state()

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn the switch on."""
        await self._async_set_switch_state(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Turn the switch off."""
        await self._async_set_switch_state(False)


class CanDoAutomationSwitchEntity(SwitchEntity):
    """Switch entity enabling or disabling an ESP32 edge automation rule."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, coordinator: CanDoDataCoordinator, rule: dict[str, Any]) -> None:
        """Initialize edge automation toggle switch."""
        self.coordinator = coordinator
        self.rule_id: str = rule["id"]
        self._rule: dict[str, Any] = dict(rule)
        self._attr_unique_id = f"{coordinator.device_id}_automation_{self.rule_id}"
        self._attr_name = self._rule["name"]
        self._attr_icon = self._rule.get("ha_icon") or "mdi:car-cog"
        self._unsub = None
        self._added: bool = False
        self._last_snapshot: Any = object()

    @property
    def available(self) -> bool:
        """Return True when the ESP32 bridge is online."""
        return self.coordinator.available

    @property
    def is_on(self) -> bool:
        """Return True if the edge automation rule is currently enabled."""
        direct = self.coordinator.get_can_state(self.rule_id)
        if isinstance(direct, bool):
            return direct
        if isinstance(direct, (int, float)):
            return bool(direct != 0)
        if isinstance(direct, str):
            ds = direct.strip().upper()
            if ds in ("OFF", "FALSE", "0", "DISABLED", "DISABLE"):
                return False
            if ds in ("ON", "TRUE", "1", "ENABLED", "ENABLE"):
                return True
        return bool(self._rule.get("enabled", True))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return diagnostic metadata for the automation rule."""
        attrs: dict[str, Any] = {
            "rule_id": self.rule_id,
            "source": "edge_automation",
        }
        for key in ("description", "category", "exec_mode"):
            if key in self._rule:
                attrs[key] = self._rule[key]
        return attrs

    @property
    def device_info(self) -> DeviceInfo:
        """Attach automation switch to the CAN Do bridge device."""
        parent_id = self.coordinator.effective_device_id
        return DeviceInfo(
            identifiers={(DOMAIN, parent_id)},
            name=f"CAN Do Bridge ({parent_id})",
            manufacturer="CAN Do",
            model="ESP32 Bridge",
            sw_version=VERSION,
        )

    def _snapshot(self) -> Any:
        return (
            self.available,
            self.is_on,
            self._attr_name,
            self._attr_icon,
            self.extra_state_attributes,
        )

    def update_rule(self, rule: dict[str, Any]) -> None:
        """Apply updated metadata from automations.json."""
        self._rule = dict(rule)
        self._attr_name = self._rule["name"]
        self._attr_icon = self._rule.get("ha_icon") or "mdi:car-cog"
        self._handle_update()

    def _handle_update(self) -> None:
        snapshot = self._snapshot()
        if snapshot != self._last_snapshot:
            self._last_snapshot = snapshot
            if self._added:
                self.async_write_ha_state()

    async def async_added_to_hass(self) -> None:
        """Register state and availability listener when added to HA."""
        await super().async_added_to_hass()
        self._added = True
        self._unsub = self.coordinator.register_listener(self.rule_id, self._handle_update)
        self._handle_update()

    async def async_will_remove_from_hass(self) -> None:
        """Clean up listener on removal."""
        self._added = False
        if self._unsub:
            self._unsub()
            self._unsub = None
        await super().async_will_remove_from_hass()

    async def _async_set_enabled(self, enabled: bool) -> None:
        payload = "ON" if enabled else "OFF"
        await self.coordinator.async_send_entity_command(self.rule_id, payload)
        self._rule["enabled"] = enabled
        self.coordinator.set_optimistic_state(self.rule_id, payload)
        self._last_snapshot = self._snapshot()
        self.async_write_ha_state()

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Enable the edge automation rule."""
        await self._async_set_enabled(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Disable the edge automation rule."""
        await self._async_set_enabled(False)
