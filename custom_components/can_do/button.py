"""Button platform for CAN Do integration."""

import logging
from typing import Any

from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .can_utils import build_action_steps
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
    """Set up CAN Do button entities from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[ButtonEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "button":
            entities.append(CanDoButtonEntity(coordinator, cmd))

    async_add_entities(entities)

    auto_buttons: dict[str, CanDoAutomationButtonEntity] = {}
    unique_id_prefix = f"{coordinator.device_id}_automation_"
    unique_id_suffix = "_run"

    def _sync_automations() -> None:
        exposed = coordinator.exposed_automations
        new_entities: list[ButtonEntity] = []
        for rule_id, rule in exposed.items():
            existing = auto_buttons.get(rule_id)
            if existing is None:
                ent = CanDoAutomationButtonEntity(coordinator, rule)
                auto_buttons[rule_id] = ent
                new_entities.append(ent)
            else:
                existing.update_rule(rule)

        for removed_id in list(auto_buttons):
            if removed_id not in exposed:
                removed_ent = auto_buttons.pop(removed_id)
                remove_dynamic_entity(hass, removed_ent)

        if new_entities:
            async_add_entities(new_entities)

        if coordinator.has_automations_snapshot:
            valid_uids = {f"{unique_id_prefix}{rid}{unique_id_suffix}" for rid in exposed}
            prune_stale_automation_entities(
                hass,
                entry.entry_id,
                "button",
                unique_id_prefix,
                valid_uids,
                unique_id_suffix=unique_id_suffix,
            )

    _sync_automations()
    unsub = coordinator.register_automation_listener(_sync_automations)
    if hasattr(entry, "async_on_unload"):
        entry.async_on_unload(unsub)


class CanDoButtonEntity(CanDoEntity, ButtonEntity):
    """Button entity executing momentary CAN pulses or commands."""

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize button entity."""
        super().__init__(coordinator, command)

    async def async_press(self) -> None:
        """Handle button press by dispatching CAN action burst."""
        net = self.command.get("network", {})
        action_can_id = net.get("action_can_id", "0x000")
        delay_ms = net.get("delay_ms", 20)
        bus = net.get("bus")

        # Use default option if present, else first option
        default_opt = None
        for opt in self.command.get("options", []):
            if opt.get("default"):
                default_opt = opt
                break
        if not default_opt and self.command.get("options"):
            default_opt = self.command["options"][0]

        steps = build_action_steps(self.command, default_opt)
        if steps and action_can_id != "0x000":
            _LOGGER.info("Pressing button '%s' (ID %s, %d steps)", self.name, action_can_id, len(steps))
            await self.coordinator.async_send_action(action_can_id, delay_ms, steps, bus=bus)
        else:
            _LOGGER.info("Pressing button '%s' via entity command fallback", self.name)
            await self.coordinator.async_send_entity_command(self.entity_id_str, "press")


class CanDoAutomationButtonEntity(ButtonEntity):
    """Button entity manually triggering an ESP32 edge automation rule."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_icon = "mdi:play"

    def __init__(self, coordinator: CanDoDataCoordinator, rule: dict[str, Any]) -> None:
        """Initialize edge automation manual-run button."""
        self.coordinator = coordinator
        self.rule_id: str = rule["id"]
        self._rule: dict[str, Any] = dict(rule)
        self._attr_unique_id = f"{coordinator.device_id}_automation_{self.rule_id}_run"
        self._attr_name = f"Run {self._rule['name']}"
        self._unsub = None
        self._added: bool = False
        self._last_snapshot: Any = object()

    @property
    def available(self) -> bool:
        """Return True when the ESP32 bridge is online."""
        return self.coordinator.available

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return diagnostic metadata for the automation rule."""
        attrs: dict[str, Any] = {
            "rule_id": self.rule_id,
            "source": "edge_automation",
            "automation_name": self._rule["name"],
        }
        for key in ("description", "category"):
            if key in self._rule:
                attrs[key] = self._rule[key]
        return attrs

    @property
    def device_info(self) -> DeviceInfo:
        """Attach automation run button to the CAN Do bridge device."""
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
            self._attr_name,
            self.extra_state_attributes,
        )

    def update_rule(self, rule: dict[str, Any]) -> None:
        """Apply updated metadata from automations.json."""
        self._rule = dict(rule)
        self._attr_name = f"Run {self._rule['name']}"
        self._handle_update()

    def _handle_update(self) -> None:
        snapshot = self._snapshot()
        if snapshot != self._last_snapshot:
            self._last_snapshot = snapshot
            if self._added:
                self.async_write_ha_state()

    async def async_added_to_hass(self) -> None:
        """Register availability listener when added to HA."""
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

    async def async_press(self) -> None:
        """Manually trigger the edge automation rule on the ESP32."""
        _LOGGER.info("Triggering edge automation '%s' (%s)", self._rule["name"], self.rule_id)
        await self.coordinator.async_send_entity_command(self.rule_id, "trigger")
