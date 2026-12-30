"""Select platform for CAN Do integration."""

import logging
from typing import Any

from homeassistant.components.select import SelectEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .can_utils import build_action_steps, option_matches, resolve_base_payload
from .const import DOMAIN
from .coordinator import CanDoDataCoordinator
from .entity import CanDoEntity

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do select entities from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[SelectEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "select":
            entities.append(CanDoSelectEntity(coordinator, cmd))

    async_add_entities(entities)


class CanDoSelectEntity(CanDoEntity, SelectEntity):
    """Select entity representing multi-state CAN options (modes, comfort levels)."""

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize select entity."""
        super().__init__(coordinator, command)
        self._attr_options = [
            opt["label"] for opt in self.command.get("options", []) if "label" in opt
        ]
        if (
            self.entity_id_str == "battery_preconditioning"
            and "Cancel / Off" in self._attr_options
        ):
            self._current_option: str | None = "Cancel / Off"
        else:
            self._current_option = (
                self._attr_options[0] if self._attr_options else None
            )

    def _match_direct_option(self, entity_val: Any) -> str | None:
        """Resolve a direct entity state value into a valid select option."""
        if entity_val is None:
            return None
        if isinstance(entity_val, str) and entity_val in self.options:
            return entity_val
        if isinstance(entity_val, (int, float)) and not isinstance(entity_val, bool):
            candidates = [str(int(entity_val)) if float(entity_val).is_integer() else str(entity_val)]
            candidates.append(f"{candidates[0]}%")
            for cand in candidates:
                if cand in self.options:
                    return cand
        return None

    @property
    def current_option(self) -> str | None:
        """Return the selected entity option."""
        # 0. Direct entity state (only when newer than raw CAN or no raw frame cached, e.g. optimistic or edge-decoded)
        if self.coordinator.prefer_direct_state(self.entity_id_str, self.state_can_id):
            matched_direct = self._match_direct_option(self.coordinator.get_can_state(self.entity_id_str))
            if matched_direct is not None:
                return matched_direct

        # 1. Raw CAN payload matching from vehicle bus (Ground Truth)
        if self.state_can_id:
            payload = self.coordinator.get_can_payload(self.state_can_id)
            if isinstance(payload, list):
                for opt in self.command.get("options", []):
                    if option_matches(payload, opt, self.command, fallback_to_payload=True):
                        return opt.get("label")

                # Fallback for E-GMP charging limits (0x1F9: Byte 2 = AC limit, Byte 3 = DC limit)
                if self.state_can_id.lower() == "0x1f9" and len(payload) >= 4:
                    idx = 2 if "ac" in self.entity_id_str.lower() else 3
                    raw = payload[idx]
                    val_pct = round(raw * 0.5)
                    lbl = f"{val_pct}%"
                    if lbl in self.options:
                        return lbl

                # Fallback for E-GMP seat comfort (0x496 Driver, 0x475/0x49C Passenger, 0x438 RL, 0x453 RR; mask D1 & 0x78)
                if self.state_can_id.lower() in ("0x496", "0x475", "0x49c", "0x438", "0x453") and len(payload) >= 1:
                    b = payload[0]
                    if b == 0x02:
                        return "High Heat"
                    if b == 0x0A:
                        return "Medium Heat"
                    if b == 0x0E:
                        return "Low Heat"
                    if b == 0x10:
                        return "High Cool"
                    if b == 0x12:
                        return "Medium Cool"
                    if b == 0x14:
                        return "Low Cool"
                    masked = b & 0x78
                    if masked == 0x40:
                        return "High Heat"
                    if masked == 0x48:
                        return "Medium Heat"
                    if masked == 0x30:
                        return "Low Heat"
                    if masked == 0x28:
                        return "High Cool"
                    if masked == 0x20:
                        return "Medium Cool"
                    if masked == 0x18:
                        return "Low Cool"
                    return "Off"

            # Direct string payload on state_can_id
            if isinstance(payload, str) and payload in self.options:
                return payload

        # 2. Direct decoded entity state fallback when raw CAN didn't match
        matched_direct = self._match_direct_option(self.coordinator.get_can_state(self.entity_id_str))
        if matched_direct is not None:
            return matched_direct

        return self._current_option

    async def async_select_option(self, option: str) -> None:
        """Change the selected option."""
        if option not in self.options:
            _LOGGER.warning("Option '%s' not in valid options: %s", option, self.options)
            return

        net = self.command.get("network", {})
        action_can_id = net.get("action_can_id", self.state_can_id or "0x000")
        delay_ms = net.get("delay_ms", 20)
        bus = net.get("bus")

        if (
            self.entity_id_str == "battery_preconditioning"
            or self.command.get("type") == "precondition"
            or net.get("type") == "precondition"
        ):
            _LOGGER.info("Sending preconditioning entity command '%s' for '%s'", option, self.name)
            await self.coordinator.async_send_entity_command(self.entity_id_str, option)
            self._current_option = option
            self.coordinator.set_optimistic_state(self.entity_id_str, option)
            self.async_write_ha_state()
            return

        target_opt = None
        for opt in self.command.get("options", []):
            if opt.get("label") == option:
                target_opt = opt
                break

        base_payload = resolve_base_payload(
            self.coordinator, self.command, action_can_id, self.state_can_id
        )
        steps = build_action_steps(self.command, target_opt, base_payload)
        if net.get("type") == "isotp":
            _LOGGER.info("Sending ISO-TP entity command '%s' for '%s'", option, self.name)
            await self.coordinator.async_send_entity_command(self.entity_id_str, option)
        elif steps:
            _LOGGER.info("Selecting option '%s' for '%s'", option, self.name)
            await self.coordinator.async_send_action(action_can_id, delay_ms, steps, bus=bus)

        self._current_option = option
        self.coordinator.set_optimistic_state(self.entity_id_str, option)
        self.async_write_ha_state()
