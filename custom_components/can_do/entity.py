import re
from collections.abc import Callable
from typing import Any

from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity import Entity

from .catalog_loader import get_vehicle_definition
from .const import DOMAIN, VERSION
from .coordinator import CanDoDataCoordinator


class CanDoEntity(Entity):
    """Base entity for CAN Do integration."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize base CAN Do entity."""
        self.coordinator = coordinator
        self.command = command
        self.entity_id_str: str = command["id"]

        meta = command.get("ha_metadata", {})
        self._attr_name = meta.get("name", self.entity_id_str)
        self._attr_icon = meta.get("icon")
        self._attr_unique_id = f"{coordinator.device_id}_{self.entity_id_str}"

        net = command.get("network", {})
        self.state_can_id: str | None = net.get("state_can_id") or command.get("state_can_id") or command.get("can_id")
        self.action_can_id: str | None = net.get("action_can_id") or command.get("action_can_id")
        self._unsub_listeners: list[Callable[[], None]] = []
        self._last_state_snapshot: Any = object()

        # Adhere to Home Assistant standard: enable core entities by default, leave debug/auxiliary disabled
        if "enabled_default" in meta:
            self._attr_entity_registry_enabled_default = bool(meta["enabled_default"])
        else:
            self._attr_entity_registry_enabled_default = self._infer_default_enabled()

    def _infer_default_enabled(self) -> bool:
        """Infer default enabled state based on entity category and role."""
        eid = self.entity_id_str.lower()
        if any(k in eid for k in ("hud_nav", "audio_dsp", "wheel_speed", "cell_delta", "raw_", "diag_")):
            return False
        return True

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return base diagnostic attributes including state and action CAN IDs."""
        attrs: dict[str, Any] = {
            "entity_id": self.entity_id_str,
            "category": self.command.get("category", ""),
        }
        if self.state_can_id:
            attrs["state_can_id"] = self.state_can_id
        if self.action_can_id:
            attrs["action_can_id"] = self.action_can_id
        return attrs

    @property
    def available(self) -> bool:
        """Return True if coordinator is available and CAN ID is active (if active filtering is enabled)."""
        if not self.coordinator.available:
            return False
        cid = self.entity_id_str.lower()
        if cid in ("outdoor_temperature", "cond_ambient_temperature", "ambient_temperature") or "ambient_temp" in cid:
            return any(self.coordinator.is_can_id_active(x) for x in ("0x31c", "0x227", "0x226"))
        if "charging_power" in cid:
            return any(self.coordinator.is_can_id_active(x) for x in ("0x258", "0x259", "0x30e"))
        if ("12v" in cid or "aux" in cid) and "soc" not in cid:
            return any(self.coordinator.is_can_id_active(x) for x in ("0x1cf", "0x2fc"))
        if cid == "bms_hv_voltage":
            return any(self.coordinator.is_can_id_active(x) for x in ("0x7ec", "0x237", "0x258"))
        if cid in ("bms_hv_current", "bms_hv_power_kw"):
            return any(self.coordinator.is_can_id_active(x) for x in ("0x7ec", "0x258", "0x259", "0x30e", "0x2fc", "0x237"))
        if cid == "bms_display_soc":
            return any(self.coordinator.is_can_id_active(x) for x in ("0x7ec", "0x2fc"))
        if cid in ("bms_temp_min_c", "bms_temp_max_c", "bms_module_extremes_temp"):
            return any(self.coordinator.is_can_id_active(x) for x in ("0x7ec", "0x5d7", "0x152"))
        if cid in ("bms_cell_extremes_voltage", "bms_cell_delta_mv"):
            return any(self.coordinator.is_can_id_active(x) for x in ("0x7ec", "0x5d6", "0x2fb"))
        if cid == "ev_distance_to_empty":
            return any(self.coordinator.is_can_id_active(x) for x in ("0x2b7", "0x200"))
        if cid == "vehicle_date":
            return any(self.coordinator.is_can_id_active(x) for x in ("0x4f0", "0x4eb"))
        if cid == "remote_charging_tmu":
            return any(self.coordinator.is_can_id_active(x) for x in ("0x326", "0x39b"))
        if self.state_can_id and not self.coordinator.is_can_id_active(self.state_can_id):
            return False
        return True

    @property
    def device_info(self) -> DeviceInfo:
        """Return device information attaching entity to the vehicle / bridge device."""
        parent_id = self.coordinator.effective_device_id
        category = self.command.get("category", "")

        # If entity belongs to Bridge/Gateway or has no category, attach to parent Bridge device
        if not category or category in ("Bridge & Automations", "Bridge", "Gateway"):
            return DeviceInfo(
                identifiers={(DOMAIN, parent_id)},
                name=f"CAN Do Bridge ({parent_id})",
                manufacturer="CAN Do",
                model="ESP32 Bridge",
                sw_version=VERSION,
            )

        # Vehicle Subsystem Device
        v_def = get_vehicle_definition(self.coordinator.vehicle_id)
        if v_def:
            make = v_def.get("make", "")
            model = v_def.get("model", "")
            vehicle_name = f"{make} {model}".strip() or self.coordinator.vehicle_id.upper()
        else:
            vehicle_name = self.coordinator.vehicle_id.upper()

        return DeviceInfo(
            identifiers={(DOMAIN, parent_id)},
            name=f"CAN Do {vehicle_name} ({parent_id})",
            manufacturer="CAN Do",
            model=vehicle_name,
            sw_version=VERSION,
        )

    async def async_added_to_hass(self) -> None:
        """Register CAN state listener when entity is added to Home Assistant."""
        await super().async_added_to_hass()
        listen_ids = set()
        if self.state_can_id:
            listen_ids.add(self.state_can_id.lower())
        listen_ids.add(self.entity_id_str.lower())

        cid = self.entity_id_str.lower()
        if cid in ("outdoor_temperature", "cond_ambient_temperature", "ambient_temperature") or "ambient_temp" in cid:
            listen_ids.update(["0x31c", "0x227", "0x226", "outdoor_temperature"])
        if "charging_power" in cid:
            listen_ids.update(["0x258", "0x259", "0x30e", "ev_charging_power"])
        if "remaining_charge_time" in cid:
            listen_ids.update(["0x326", "0x30b", "0x258", "0x259"])
        if ("12v" in cid or "aux" in cid) and "soc" not in cid:
            listen_ids.update(["vbat", "cond_aux_12v_battery", "0x1cf", "0x2fc"])
        if cid == "ev_distance_to_empty":
            listen_ids.update(["0x2b7", "0x200"])
        if cid in ("ev_trip_efficiency", "ev_accumulated_efficiency"):
            listen_ids.update(["0x2ff", "0x226"])
        if cid == "vehicle_date":
            listen_ids.update(["0x4f0", "0x4eb", "vehicle_date"])
        if cid == "remote_charging_tmu":
            listen_ids.update(["0x326", "cond_charging"])
        if cid == "ev_departure_schedule_2":
            listen_ids.update(["0x2ab", "0x2ac"])
        if cid == "ev_scheduled_climate_target_temp":
            listen_ids.update(["0x2ac", "0x2ad"])

        if "bms" in cid:
            bms_alias_map = {
                "bms_display_soc": ["0x7ec", "0x2fc"],
                "bms_hv_voltage": ["bms_hv_v", "0x7ec", "0x237", "0x258"],
                "bms_hv_v": ["bms_hv_voltage", "0x7ec", "0x237", "0x258"],
                "bms_hv_current": ["bms_hv_a", "0x7ec", "0x258", "0x259", "0x2fc"],
                "bms_hv_a": ["bms_hv_current", "0x7ec", "0x258", "0x259", "0x2fc"],
                "bms_hv_power_kw": ["bms_hv_kw", "0x7ec", "0x258", "0x259", "0x30e", "0x237", "0x2fc"],
                "bms_hv_kw": ["bms_hv_power_kw", "0x7ec", "0x258", "0x259", "0x30e", "0x237", "0x2fc"],
                "bms_cell_delta_mv": ["0x7ec", "0x2fb"],
                "bms_cell_extremes_voltage": ["0x5d6", "0x2fb"],
                "bms_temp_min_c": ["0x7ec", "0x152"],
                "bms_temp_max_c": ["0x7ec", "0x152"],
                "bms_module_extremes_temp": ["0x5d7", "0x152"],
            }
            if cid in bms_alias_map:
                listen_ids.update(bms_alias_map[cid])

        for target_id in listen_ids:
            unsub = self.coordinator.register_listener(target_id, self._handle_can_update)
            self._unsub_listeners.append(unsub)

        # Perform initial update from cache
        self._handle_can_update()

    async def async_will_remove_from_hass(self) -> None:
        """Unregister CAN state listener when entity is removed."""
        for unsub in self._unsub_listeners:
            unsub()
        self._unsub_listeners.clear()
        await super().async_will_remove_from_hass()

    def _handle_can_update(self) -> None:
        """Handle updated CAN state from coordinator with intelligent change gating."""
        current_state = self._get_state_snapshot()
        
        # Only notify Home Assistant if the actual computed state changed
        if current_state != self._last_state_snapshot:
            self._last_state_snapshot = current_state
            self.async_write_ha_state()

    def _get_state_snapshot(self) -> Any:
        """Capture the current state of this entity to detect real changes."""
        state_val = None
        # 1. Light entity (capture on/off, brightness, color, and effect)
        if hasattr(self, "rgb_color") or hasattr(self, "brightness"):
            try:
                state_val = (
                    getattr(self, "is_on", None),
                    getattr(self, "brightness", None),
                    getattr(self, "rgb_color", None),
                    getattr(self, "effect", None),
                )
            except Exception:
                pass
        # 2. Binary sensor
        elif hasattr(self, "is_on"):
            try:
                state_val = self.is_on
            except Exception:
                pass
        # 2. Lock entity
        elif hasattr(self, "is_locked"):
            try:
                state_val = self.is_locked
            except Exception:
                pass
        # 3. Cover entity
        elif hasattr(self, "is_closed"):
            try:
                state_val = self.is_closed
            except Exception:
                pass
        # 4. Select entity
        elif hasattr(self, "current_option"):
            try:
                state_val = self.current_option
            except Exception:
                pass
        # 5. Numeric / text sensor
        elif hasattr(self, "native_value"):
            try:
                state_val = self.native_value
            except Exception:
                pass
        # 6. Climate entity
        elif hasattr(self, "native_target_temperature") or hasattr(self, "target_temperature"):
            try:
                targ_temp = (
                    getattr(self, "native_target_temperature", None)
                    if hasattr(self, "native_target_temperature")
                    else getattr(self, "target_temperature", None)
                )
                curr_temp = (
                    getattr(self, "native_current_temperature", None)
                    if hasattr(self, "native_current_temperature")
                    else getattr(self, "current_temperature", None)
                )
                state_val = (
                    targ_temp,
                    curr_temp,
                    getattr(self, "hvac_action", None),
                    getattr(self, "hvac_mode", None),
                )
            except Exception:
                pass
        # 7. Switch entity
        elif hasattr(self, "_is_on"):
            state_val = getattr(self, "_is_on", None)

        # Fallback to general entity state if still None
        if state_val is None and hasattr(self, "state"):
            try:
                state_val = self.state
            except Exception:
                pass

        attrs = None
        if hasattr(self, "extra_state_attributes"):
            try:
                attrs = dict(self.extra_state_attributes)
            except Exception:
                attrs = None

        return (self.available, state_val, attrs)


def remove_dynamic_entity(hass: Any, entity: Any) -> None:
    """Remove a dynamic entity from Home Assistant and its entity registry."""
    entity_id = getattr(entity, "entity_id", None)
    removed_via_registry = False
    if entity_id:
        try:
            from homeassistant.helpers import entity_registry as er

            ent_reg = er.async_get(hass)
            if ent_reg is not None and ent_reg.async_get(entity_id) is not None:
                ent_reg.async_remove(entity_id)
                removed_via_registry = True
        except Exception:
            pass
    if not removed_via_registry and hasattr(entity, "async_remove"):
        coro = entity.async_remove(force_remove=True)
        if hasattr(hass, "async_create_task"):
            hass.async_create_task(coro)
        elif hasattr(coro, "close"):
            coro.close()


def prune_stale_automation_entities(
    hass: Any,
    entry_id: str,
    entity_domain: str,
    unique_id_prefix: str,
    valid_unique_ids: set[str],
    unique_id_suffix: str = "",
) -> None:
    """Remove orphaned dynamic automation entities from HA's entity registry."""
    try:
        from homeassistant.helpers import entity_registry as er

        ent_reg = er.async_get(hass)
        if ent_reg is None:
            return
        entries = er.async_entries_for_config_entry(ent_reg, entry_id)
    except Exception:
        return

    for reg_entry in list(entries):
        if getattr(reg_entry, "domain", None) != entity_domain:
            continue
        uid = getattr(reg_entry, "unique_id", None) or ""
        if not uid.startswith(unique_id_prefix):
            continue
        if unique_id_suffix and not uid.endswith(unique_id_suffix):
            continue
        if uid not in valid_unique_ids:
            ent_reg.async_remove(reg_entry.entity_id)
