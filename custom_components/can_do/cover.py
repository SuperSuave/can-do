"""Cover platform for CAN Do integration."""

import logging
from typing import Any

from homeassistant.components.cover import (
    CoverDeviceClass,
    CoverEntity,
    CoverEntityFeature,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .can_utils import build_action_steps, option_matches
from .const import DOMAIN
from .coordinator import CanDoDataCoordinator
from .entity import CanDoEntity

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do cover entities from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[CoverEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "cover":
            entities.append(CanDoCoverEntity(coordinator, cmd))

    async_add_entities(entities)


class CanDoCoverEntity(CanDoEntity, CoverEntity):
    """Cover entity representing power windows, tailgate, and doors."""

    _attr_device_class = CoverDeviceClass.DOOR
    _attr_supported_features = (
        CoverEntityFeature.OPEN | CoverEntityFeature.CLOSE
    )

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize cover entity."""
        super().__init__(coordinator, command)
        cid = self.entity_id_str.lower()
        dev_class = command.get("device_class")
        if dev_class == "window" or "window" in cid:
            self._attr_device_class = CoverDeviceClass.WINDOW
        elif dev_class == "shade" or "blind" in cid or "shade" in cid:
            self._attr_device_class = getattr(CoverDeviceClass, "SHADE", CoverDeviceClass.WINDOW)
        elif dev_class == "door" or "tailgate" in cid or "trunk" in cid or "door" in cid:
            self._attr_device_class = CoverDeviceClass.DOOR
        elif dev_class == "garage" or "garage" in cid:
            self._attr_device_class = CoverDeviceClass.GARAGE
        elif dev_class == "gate" or "gate" in cid:
            self._attr_device_class = CoverDeviceClass.GATE

        has_vent = any(
            ("vent" in opt.get("label", "").lower() or "tilt" in opt.get("label", "").lower())
            and (opt.get("payload") or opt.get("steps"))
            for opt in self.command.get("options", [])
        )
        if has_vent:
            self._attr_supported_features = (
                CoverEntityFeature.OPEN | CoverEntityFeature.CLOSE | CoverEntityFeature.OPEN_TILT
            )

    @property
    def is_closed(self) -> bool | None:
        """Return True if the cover is closed."""
        # 0. Check direct entity state (only when newer than raw CAN or no raw frame cached)
        direct_state = (
            self.coordinator.get_can_state(self.entity_id_str)
            if self.coordinator.prefer_direct_state(self.entity_id_str, self.state_can_id)
            else None
        )
        if isinstance(direct_state, bool):
            return direct_state
        if isinstance(direct_state, str):
            ds = direct_state.lower()
            if "closed" in ds or "close" in ds:
                return True
            if "open" in ds or "opening" in ds:
                return False

        if not self.state_can_id:
            return None

        payload = self.coordinator.get_can_payload(self.state_can_id)
        if not payload:
            return None

        for opt in self.command.get("options", []):
            label = opt.get("label", "").lower()
            if "closed" in label and option_matches(payload, opt, self.command, fallback_to_payload=True):
                return True
            elif ("open" in label or "opening" in label) and option_matches(payload, opt, self.command, fallback_to_payload=True):
                return False

        return None

    @property
    def is_opening(self) -> bool | None:
        """Return True if cover is opening."""
        if not self.state_can_id:
            return None
        payload = self.coordinator.get_can_payload(self.state_can_id)
        if not payload:
            return None
        for opt in self.command.get("options", []):
            label = opt.get("label", "").lower()
            if "opening" in label and option_matches(payload, opt, self.command, fallback_to_payload=True):
                return True
        return False

    @property
    def is_closing(self) -> bool | None:
        """Return True if cover is closing."""
        if not self.state_can_id:
            return None
        payload = self.coordinator.get_can_payload(self.state_can_id)
        if not payload:
            return None
        for opt in self.command.get("options", []):
            label = opt.get("label", "").lower()
            if "closing" in label and option_matches(payload, opt, self.command, fallback_to_payload=True):
                return True
        return False

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return diagnostic attributes for cover entity."""
        attrs = super().extra_state_attributes
        if self.device_class:
            attrs["device_class"] = str(self.device_class)
        return attrs

    async def async_open_cover(self, **kwargs: Any) -> None:
        """Open the tailgate / cover."""
        target_opt = None
        for opt in self.command.get("options", []):
            label = opt.get("label", "").lower()
            if "open" in label and "opening" not in label and (opt.get("payload") or opt.get("steps")):
                target_opt = opt
                break
            elif "open" in label and (opt.get("payload") or opt.get("steps")):
                target_opt = opt

        if not target_opt:
            _LOGGER.warning("No open action payload found for %s", self.entity_id)
            return

        net = self.command.get("network", {})
        action_can_id = self.action_can_id or net.get("action_can_id", self.state_can_id or "0x000")
        delay_ms = net.get("delay_ms", 20)
        bus = net.get("bus")
        steps = build_action_steps(self.command, target_opt)
        if steps and action_can_id != "0x000":
            await self.coordinator.async_send_action(action_can_id, delay_ms, steps, bus=bus)
        self.coordinator.set_optimistic_state(self.entity_id_str, "Open")
        self.async_write_ha_state()

    async def async_close_cover(self, **kwargs: Any) -> None:
        """Close the tailgate / cover."""
        target_opt = None
        for opt in self.command.get("options", []):
            label = opt.get("label", "").lower()
            if "close" in label and "closing" not in label and (opt.get("payload") or opt.get("steps")):
                target_opt = opt
                break
            elif "close" in label and (opt.get("payload") or opt.get("steps")):
                target_opt = opt

        if not target_opt:
            _LOGGER.warning("No close action payload found for %s", self.entity_id)
            return

        net = self.command.get("network", {})
        action_can_id = self.action_can_id or net.get("action_can_id", self.state_can_id or "0x000")
        delay_ms = net.get("delay_ms", 20)
        bus = net.get("bus")
        steps = build_action_steps(self.command, target_opt)
        if steps and action_can_id != "0x000":
            await self.coordinator.async_send_action(action_can_id, delay_ms, steps, bus=bus)
        self.coordinator.set_optimistic_state(self.entity_id_str, "Closed")
        self.async_write_ha_state()

    async def async_open_cover_tilt(self, **kwargs: Any) -> None:
        """Vent / crack the window or cover."""
        target_opt = None
        for opt in self.command.get("options", []):
            label = opt.get("label", "").lower()
            if ("vent" in label or "tilt" in label) and (opt.get("payload") or opt.get("steps")):
                target_opt = opt
                break

        if not target_opt:
            _LOGGER.warning("No vent action payload found for %s", self.entity_id)
            return

        net = self.command.get("network", {})
        action_can_id = self.action_can_id or net.get("action_can_id", self.state_can_id or "0x000")
        delay_ms = net.get("delay_ms", 20)
        bus = net.get("bus")
        steps = build_action_steps(self.command, target_opt)
        if steps and action_can_id != "0x000":
            await self.coordinator.async_send_action(action_can_id, delay_ms, steps, bus=bus)
