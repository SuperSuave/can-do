"""Device tracker platform for CAN Do integration (companion app GPS location)."""

from typing import Any

try:
    from homeassistant.components.device_tracker.config_entry import TrackerEntity
except ImportError:  # pragma: no cover - older/newer HA export fallback
    from homeassistant.components.device_tracker import TrackerEntity

try:
    from homeassistant.components.device_tracker import SourceType

    _SOURCE_TYPE_GPS: Any = SourceType.GPS
except ImportError:  # pragma: no cover - fallback when SourceType enum is unavailable
    _SOURCE_TYPE_GPS = "gps"

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN, VERSION
from .coordinator import CanDoDataCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do GPS device tracker entity from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    async_add_entities([CanDoDeviceTrackerEntity(coordinator)])


class CanDoDeviceTrackerEntity(TrackerEntity):
    """GPS device tracker populated by companion app coordinates via CAN Do."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_name = "Location"
    _attr_icon = "mdi:car"

    def __init__(self, coordinator: CanDoDataCoordinator) -> None:
        """Initialize CAN Do GPS device tracker."""
        self.coordinator = coordinator
        self._attr_unique_id = f"{coordinator.device_id}_location"
        self._unsub = None
        self._last_snapshot: Any = object()

    @property
    def source_type(self) -> Any:
        """Return GPS source type so Home Assistant computes zones from coordinates."""
        return _SOURCE_TYPE_GPS

    @property
    def latitude(self) -> float | None:
        """Return last known latitude from the companion app."""
        loc = self.coordinator.phone_location
        if isinstance(loc, dict):
            lat = loc.get("latitude")
            if isinstance(lat, (int, float)) and not isinstance(lat, bool):
                return float(lat)
        return None

    @property
    def longitude(self) -> float | None:
        """Return last known longitude from the companion app."""
        loc = self.coordinator.phone_location
        if isinstance(loc, dict):
            lon = loc.get("longitude")
            if isinstance(lon, (int, float)) and not isinstance(lon, bool):
                return float(lon)
        return None

    @property
    def location_accuracy(self) -> int:
        """Return GPS accuracy in meters (0 if unknown)."""
        loc = self.coordinator.phone_location
        if isinstance(loc, dict):
            acc = loc.get("accuracy")
            if isinstance(acc, (int, float)) and not isinstance(acc, bool) and acc >= 0:
                return int(round(acc))
        return 0

    @property
    def available(self) -> bool:
        """Keep the last known parked GPS fix visible even while the bridge sleeps."""
        if self.latitude is not None and self.longitude is not None:
            return True
        return self.coordinator.available

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return companion location metadata attributes."""
        attrs: dict[str, Any] = {
            "source": "companion_app",
        }
        lat = self.latitude
        lon = self.longitude
        if lat is not None and lon is not None:
            attrs["coordinates"] = f"{lat:.5f},{lon:.5f}"
        loc = self.coordinator.phone_location
        if isinstance(loc, dict) and loc.get("timestamp_ms") is not None:
            attrs["timestamp_ms"] = loc["timestamp_ms"]
        return attrs

    @property
    def device_info(self) -> DeviceInfo:
        """Link to parent CAN Do Bridge device."""
        return DeviceInfo(
            identifiers={(DOMAIN, self.coordinator.effective_device_id)},
            name=f"CAN Do Bridge ({self.coordinator.effective_device_id})",
            manufacturer="CAN Do",
            model="ESP32 Bridge",
            sw_version=VERSION,
        )

    def _handle_location_update(self) -> None:
        """Write state to Home Assistant when location or availability changes."""
        snapshot = (
            self.available,
            self.latitude,
            self.longitude,
            self.location_accuracy,
            self.extra_state_attributes.get("timestamp_ms"),
        )
        if snapshot != self._last_snapshot:
            self._last_snapshot = snapshot
            self.async_write_ha_state()

    async def async_added_to_hass(self) -> None:
        """Register location listener when added to hass."""
        await super().async_added_to_hass()
        self._unsub = self.coordinator.register_location_listener(self._handle_location_update)
        self._handle_location_update()

    async def async_will_remove_from_hass(self) -> None:
        """Unsubscribe listener on remove."""
        if self._unsub:
            self._unsub()
            self._unsub = None
        await super().async_will_remove_from_hass()
