"""Light platform for CAN Do integration (Ambient Mood Lighting)."""

import json
import logging
import math
import re
from typing import Any

from homeassistant.components.light import (
    ATTR_BRIGHTNESS,
    ATTR_EFFECT,
    ATTR_RGB_COLOR,
    ColorMode,
    LightEntity,
    LightEntityFeature,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import CanDoDataCoordinator
from .entity import CanDoEntity

_LOGGER = logging.getLogger(__name__)

# Ground-truth 64 vehicle palette colors + 7 OEM factory themes (decoded from ambient.csv 0x4AD)
PALETTE_64_RGB_MAP: dict[str, tuple[int, int, int]] = {
    # 64-Step Continuous Vehicle Spectrum
    "Color 1: Mint Whisper": (246, 255, 246),
    "Color 2: Soft Mint": (233, 255, 221),
    "Color 3: Lime / Mint Glow": (220, 255, 188),
    "Color 4: Pastel Lime": (202, 252, 147),
    "Color 5: Yellow Lime": (166, 226, 91),
    "Color 6: Spring Lime": (168, 243, 98),
    "Color 7: Chartreuse Green": (149, 235, 98),
    "Color 8: Fresh Grass": (132, 229, 98),
    "Color 9: Meadow Green": (117, 223, 98),
    "Color 10: Leaf Green": (104, 221, 98),
    "Color 11: Emerald Green": (93, 222, 105),
    "Color 12: Bright Emerald": (81, 225, 118),
    "Color 13: Mint Green": (71, 231, 133),
    "Color 14: Seafoam Green": (62, 238, 152),
    "Color 15: Pastel Mint": (53, 245, 169),
    "Color 16: Light Aqua": (44, 250, 189),
    "Color 17: Bright Turquoise": (37, 250, 207),
    "Color 18: Deep Turquoise": (30, 250, 225),
    "Color 19: Aqua Wave": (25, 250, 237),
    "Color 20: Pure Cyan": (20, 250, 249),
    "Color 21: Electric Cyan": (16, 244, 252),
    "Color 22: Sky Blue Light": (16, 230, 252),
    "Color 23: Sky Blue": (16, 210, 252),
    "Color 24: Glacier Blue": (16, 187, 252),
    "Color 25: Cerulean": (16, 163, 252),
    "Color 26: Cobalt Light": (16, 138, 252),
    "Color 27: Pacific Blue": (16, 111, 252),
    "Color 28: Electric Blue": (16, 89, 248),
    "Color 29: Royal Blue": (16, 67, 244),
    "Color 30: Sapphire Blue": (16, 46, 242),
    "Color 31: Deep Blue": (16, 32, 239),
    "Color 32: Cobalt Indigo": (33, 28, 239),
    "Color 33: Indigo Blue": (47, 28, 239),
    "Color 34: Blue Violet": (64, 28, 239),
    "Color 35: Electric Indigo": (82, 28, 239),
    "Color 36: Lavender Violet": (100, 28, 239),
    "Color 37: Grape Purple": (120, 28, 239),
    "Color 38: Electric Purple": (136, 29, 239),
    "Color 39: Bright Violet": (155, 33, 239),
    "Color 40: Deep Purple / Violet": (169, 35, 239),
    "Color 41: Amethyst": (183, 35, 234),
    "Color 42: Royal Purple": (193, 33, 224),
    "Color 43: Purple Orchid": (204, 31, 210),
    "Color 44: Purple Magenta": (213, 27, 192),
    "Color 45: Bright Magenta": (221, 23, 174),
    "Color 46: Deep Fuchsia": (228, 19, 153),
    "Color 47: Hot Fuchsia": (235, 14, 153),
    "Color 48: Neon Pink": (239, 10, 116),
    "Color 49: Deep Rose Pink": (246, 6, 96),
    "Color 50: Crimson Pink": (250, 4, 81),
    "Color 51: Crimson Red": (254, 1, 69),
    "Color 52: Scarlet Red": (255, 50, 29),
    "Color 53: Vermilion Red-Orange": (255, 68, 35),
    "Color 54: Deep Orange": (255, 80, 39),
    "Color 55: Bright Orange": (255, 105, 48),
    "Color 56: Tangerine": (255, 120, 53),
    "Color 57: Warm Sunset / Amber": (255, 143, 62),
    "Color 58: Golden Orange": (255, 166, 70),
    "Color 59: Amber Gold": (255, 195, 88),
    "Color 60: Champagne Gold": (255, 205, 118),
    "Color 61: Peach Cream": (255, 218, 158),
    "Color 62: Warm Ivory": (255, 232, 200),
    "Color 63: Warm White": (254, 243, 230),
    "Color 64: Pure White": (255, 255, 255),
    # 7 Verified OEM Factory Themes
    "Blue Flight": (79, 138, 195),
    "Peaceful Forest": (127, 154, 122),
    "Dreamy Purple": (107, 90, 149),
    "Violet Cloud": (167, 98, 127),
    "Orange Delight": (208, 112, 87),
    "Golden Insight": (217, 174, 95),
    "Refreshing Sea": (50, 154, 158),
}

DYNAMIC_ANIMATIONS: list[str] = [
    "Rainbow Spectrum Wave",
    "4th of July Patriotic Wave",
    "Police Strobe",
    "Ocean Tide",
    "Sunset Glow",
    "Northern Lights Aurora",
    "Ambient Breathe",
]


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Set up CAN Do light entities from config entry."""
    coordinator: CanDoDataCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[LightEntity] = []

    for cmd in coordinator.commands:
        if cmd.get("ha_metadata", {}).get("domain") == "light":
            entities.append(CanDoLightEntity(coordinator, cmd))

    async_add_entities(entities)


class CanDoLightEntity(CanDoEntity, LightEntity):
    """Light entity controlling vehicle ambient mood lighting."""

    _attr_color_mode = ColorMode.RGB
    _attr_supported_color_modes = {ColorMode.RGB}
    _attr_supported_features = LightEntityFeature.EFFECT

    def __init__(self, coordinator: CanDoDataCoordinator, command: dict[str, Any]) -> None:
        """Initialize light entity."""
        super().__init__(coordinator, command)
        self._attr_color_mode = ColorMode.RGB
        self._attr_supported_color_modes = {ColorMode.RGB}
        self._is_on: bool = False
        self._rgb_color: tuple[int, int, int] = (180, 0, 255)  # Default Deep Purple
        self._brightness: int = 255
        self._effect: str | None = "Color 24: Deep Purple / Violet"

        # Build effect list & fast O(1) 4-byte color match map from catalog options
        raw_options = self.command.get("options", [])
        raw_effects = self.command.get("effects", [])
        catalog_effect_labels = [
            e["label"]
            for e in raw_effects
            if isinstance(e, dict) and isinstance(e.get("label"), str) and e.get("label")
        ]
        dynamic_effect_labels = catalog_effect_labels if catalog_effect_labels else list(DYNAMIC_ANIMATIONS)
        self._dynamic_effects: set[str] = set(dynamic_effect_labels)
        self._options_by_label: dict[str, dict[str, Any]] = {}
        self._color_bytes_to_label: dict[tuple[int, int, int, int], str] = {}
        effects: list[str] = []

        # Add dynamic edge animation presets first for convenient access
        for anim in dynamic_effect_labels:
            if anim not in effects:
                effects.append(anim)

        for opt in raw_options:
            label = opt.get("label", "")
            if label and "changed" not in label.lower() and "off" not in label.lower():
                self._options_by_label[label] = opt
                if label not in effects:
                    effects.append(label)

                # Precompute 4-byte match signature from command payload: (D3, D4, D5, D6)
                steps = opt.get("steps") or []
                if steps and "payload" in steps[0]:
                    p = steps[0]["payload"]
                    if isinstance(p, str) and len(p) >= 8:
                        try:
                            b1 = int(p[0:2], 16)
                            b2 = int(p[2:4], 16)
                            b3 = int(p[4:6], 16)
                            b4 = int(p[6:8], 16) | 0x40  # 0x40 bit is asserted on 0x455 Byte D6
                            self._color_bytes_to_label[(b1, b2, b3, b4)] = label
                        except ValueError:
                            pass

        self._attr_effect_list = effects if effects else list(PALETTE_64_RGB_MAP.keys())

    async def async_added_to_hass(self) -> None:
        """Register CAN state listeners for 0x455 (infotainment), 0x2DB (MLU hardware), and direct ambient entity states."""
        await super().async_added_to_hass()
        for can_id in ("0x455", "0x2db", "ambient_light_colors", "ambient_light_brightness"):
            if can_id != (self.state_can_id or "").lower():
                unsub = self.coordinator.register_listener(can_id, self._handle_can_update)
                self._unsub_listeners.append(unsub)

    @staticmethod
    def _decode_direct_brightness_on(bright_direct: Any) -> bool | None:
        """Decode direct ambient_light_brightness state into an on/off boolean."""
        if isinstance(bright_direct, bool):
            return bright_direct
        if isinstance(bright_direct, (int, float)):
            return bright_direct > 0
        if isinstance(bright_direct, str):
            bs = bright_direct.strip().lower()
            if bs in ("off", "0", "false"):
                return False
            if "brightness" in bs or bs in ("on", "true"):
                return True
        return None

    def _decode_direct_brightness_val(self, bright_direct: Any) -> int | None:
        """Decode direct ambient_light_brightness state into HA 0-255 brightness."""
        if isinstance(bright_direct, (int, float)) and not isinstance(bright_direct, bool) and bright_direct > 0:
            lvl = max(1, min(10, round(bright_direct)))
            val = int(round((lvl / 10.0) * 255))
            self._brightness = val
            return val
        if isinstance(bright_direct, str):
            m = re.search(r"level\s*(\d+)", bright_direct, re.IGNORECASE)
            if m:
                lvl = max(1, min(10, int(m.group(1))))
                val = int(round((lvl / 10.0) * 255))
                self._brightness = val
                return val
        return None

    def _decode_direct_effect(self) -> str | None:
        """Resolve direct ambient light effect/color state from coordinator."""
        for state_key in (self.entity_id_str, "ambient_light_colors"):
            direct = self.coordinator.get_can_state(state_key)
            if isinstance(direct, str) and direct and "off" not in direct.lower():
                if (
                    direct in self._options_by_label
                    or direct in self._dynamic_effects
                    or direct in DYNAMIC_ANIMATIONS
                    or direct in PALETTE_64_RGB_MAP
                ):
                    self._effect = direct
                    if direct in PALETTE_64_RGB_MAP:
                        self._rgb_color = PALETTE_64_RGB_MAP[direct]
                    return direct
        return None

    @property
    def is_on(self) -> bool:
        """Return True if light is on."""
        # 0. Prefer direct entity state when newer than raw CAN (e.g. optimistic command or edge publish)
        if self.coordinator.prefer_direct_state("ambient_light_brightness", ("0x455", "0x2db")):
            direct_on = self._decode_direct_brightness_on(
                self.coordinator.get_can_state("ambient_light_brightness")
            )
            if direct_on is not None:
                return direct_on

        # 1. Check live infotainment status frame 0x455 (Byte D1: 0x41 = off, 0x42-0x4B = on)
        # Checked before 0x2DB because 0x2DB PWM is 0x00 during daytime (headlights off) even when enabled.
        raw_455 = self.coordinator.get_can_payload("0x455")
        if raw_455 and len(raw_455) >= 1:
            if (raw_455[0] & 0x0F) > 1:
                return True
            raw_2db = self.coordinator.get_can_payload("0x2DB")
            if raw_2db and len(raw_2db) >= 4 and raw_2db[3] > 0:
                return True
            return False

        # 2. Check live MLU hardware power frame 0x2DB (Byte D4: 0xFA = active, 0x00 = off)
        raw_2db = self.coordinator.get_can_payload("0x2DB")
        if raw_2db and len(raw_2db) >= 4:
            return raw_2db[3] > 0

        # 3. Check live entity state for ambient_light_brightness if emitted as scalar/label
        direct_on = self._decode_direct_brightness_on(
            self.coordinator.get_can_state("ambient_light_brightness")
        )
        if direct_on is not None:
            return direct_on

        # 4. Fall back to optimistic state
        return self._is_on

    @property
    def rgb_color(self) -> tuple[int, int, int] | None:
        """Return the current RGB color value."""
        # Synchronize from live 0x455 if available
        _ = self.effect
        return self._rgb_color

    @property
    def effect(self) -> str | None:
        """Return current effect preset decoded from live 0x455 telemetry or entity state."""
        if self.coordinator.prefer_direct_state(self.entity_id_str, "0x455") or (
            self.entity_id_str != "ambient_light_colors"
            and self.coordinator.prefer_direct_state("ambient_light_colors", "0x455")
        ):
            direct_eff = self._decode_direct_effect()
            if direct_eff is not None:
                return direct_eff

        raw_455 = self.coordinator.get_can_payload("0x455")
        if raw_455 and len(raw_455) >= 6:
            color_sig = (raw_455[2], raw_455[3], raw_455[4], raw_455[5])
            if color_sig in self._color_bytes_to_label:
                matched_label = self._color_bytes_to_label[color_sig]
                self._effect = matched_label
                if matched_label in PALETTE_64_RGB_MAP:
                    self._rgb_color = PALETTE_64_RGB_MAP[matched_label]
                return matched_label

        # Fallback to direct entity state published by ESP32 (e.g. animations or preset sync)
        direct_eff = self._decode_direct_effect()
        if direct_eff is not None:
            return direct_eff

        return self._effect

    @property
    def brightness(self) -> int | None:
        """Return current brightness (0-255)."""
        if self.coordinator.prefer_direct_state("ambient_light_brightness", "0x455"):
            direct_val = self._decode_direct_brightness_val(
                self.coordinator.get_can_state("ambient_light_brightness")
            )
            if direct_val is not None:
                return direct_val

        raw_455 = self.coordinator.get_can_payload("0x455")
        if raw_455 and len(raw_455) >= 1:
            lvl = (raw_455[0] & 0x0F) - 1
            if lvl > 0:
                val = int(round((lvl / 10.0) * 255))
                self._brightness = val
                return val
            # When light is off, preserve last non-zero brightness so HA doesn't wipe slider
            return self._brightness

        direct_val = self._decode_direct_brightness_val(
            self.coordinator.get_can_state("ambient_light_brightness")
        )
        if direct_val is not None:
            return direct_val

        return self._brightness

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return diagnostic attributes including hardware MLU and infotainment telemetry."""
        attrs = super().extra_state_attributes
        attrs["active_preset"] = self.effect
        raw_455 = self.coordinator.get_can_payload("0x455")
        if raw_455 and len(raw_455) >= 6:
            lvl = (raw_455[0] & 0x0F) - 1
            attrs["brightness_level"] = max(0, lvl)
            attrs["infotainment_color_hex"] = "".join(f"{b:02X}" for b in raw_455[2:6])
        raw_2db = self.coordinator.get_can_payload("0x2DB")
        if raw_2db and len(raw_2db) >= 4:
            attrs["mlu_pwm_duty"] = raw_2db[3]
            attrs["mlu_cie_xy"] = f"{raw_2db[0]:02X} {raw_2db[1]:02X}"
        return attrs

    def _find_closest_preset(self, r: int, g: int, b: int) -> dict[str, Any] | None:
        """Find the closest verified palette option using Euclidean RGB distance."""
        best_label = None
        min_dist = float("inf")

        for label, (pr, pg, pb) in PALETTE_64_RGB_MAP.items():
            dist = math.sqrt((r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2)
            if dist < min_dist:
                min_dist = dist
                best_label = label

        if best_label and best_label in self._options_by_label:
            return self._options_by_label[best_label]

        # Fallback to first available option
        if self._options_by_label:
            return next(iter(self._options_by_label.values()))
        return None

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn the ambient lighting on, set color, effect, or brightness."""
        entity_cmd_id = self.entity_id_str or "ambient_light_colors"
        optimistic_effect: str | None = None
        optimistic_brightness_cmd: str | None = None

        if ATTR_RGB_COLOR in kwargs:
            r, g, b = kwargs[ATTR_RGB_COLOR]
            self._rgb_color = (r, g, b)
            target_opt = self._find_closest_preset(r, g, b)
            target_label = target_opt.get("label") if target_opt else None
            if target_label:
                self._effect = target_label
                optimistic_effect = target_label
                _LOGGER.info("Sending Ambient Light preset '%s' for RGB (%d, %d, %d)", target_label, r, g, b)
                await self.coordinator.async_send_entity_command(entity_cmd_id, target_label)
            else:
                # Fallback: firmware queue_entity_command handles RGB -> closest 64-palette color + 2-stage 0x4AD TX + MQTT/WS sync
                rgb_payload = json.dumps({"r": r, "g": g, "b": b, "mode": 1})
                _LOGGER.info("Sending Ambient Light RGB (%d, %d, %d) to coordinator", r, g, b)
                await self.coordinator.async_send_entity_command(entity_cmd_id, rgb_payload)

        elif ATTR_EFFECT in kwargs:
            effect_name = kwargs[ATTR_EFFECT]
            self._effect = effect_name
            optimistic_effect = effect_name
            if effect_name in PALETTE_64_RGB_MAP:
                self._rgb_color = PALETTE_64_RGB_MAP[effect_name]

            _LOGGER.info("Selecting Ambient Light effect preset '%s'", effect_name)
            await self.coordinator.async_send_entity_command(entity_cmd_id, effect_name)

        elif ATTR_BRIGHTNESS not in kwargs:
            # Simple turn on: use current effect / RGB preset
            if not (self._effect and self._effect in self._options_by_label) and self._options_by_label:
                self._effect = next(iter(self._options_by_label.values())).get("label")

            cmd_name = self._effect or "Color 8: Pure Cyan / Aqua Wave"
            optimistic_effect = cmd_name
            _LOGGER.info("Turning on Ambient Light with default preset '%s'", cmd_name)
            await self.coordinator.async_send_entity_command(entity_cmd_id, cmd_name)

        # Dispatch 2-stage brightness command via entity command for strict FIFO ordering and optimistic sync
        if ATTR_BRIGHTNESS in kwargs:
            brightness = kwargs[ATTR_BRIGHTNESS]
            self._brightness = brightness
            if brightness <= 0:
                await self.async_turn_off()
                return

            level = max(1, min(10, round((brightness / 255.0) * 10)))
            brightness_cmd = "Brightness Level 10 (Max)" if level == 10 else f"Brightness Level {level}"
            optimistic_brightness_cmd = brightness_cmd
            _LOGGER.info("Setting ambient light brightness to '%s' (HA %d)", brightness_cmd, brightness)
            await self.coordinator.async_send_entity_command("ambient_light_brightness", brightness_cmd)
        elif not self.is_on:
            # If turning on from OFF without explicit brightness, restore last known brightness level (default 10)
            level = max(1, min(10, round((self._brightness / 255.0) * 10))) if self._brightness > 0 else 10
            brightness_cmd = "Brightness Level 10 (Max)" if level == 10 else f"Brightness Level {level}"
            optimistic_brightness_cmd = brightness_cmd
            _LOGGER.info("Activating ambient light at '%s'", brightness_cmd)
            await self.coordinator.async_send_entity_command("ambient_light_brightness", brightness_cmd)

        self._is_on = True
        if optimistic_effect is not None:
            self.coordinator.set_optimistic_state(entity_cmd_id, optimistic_effect)
        if optimistic_brightness_cmd is not None:
            self.coordinator.set_optimistic_state("ambient_light_brightness", optimistic_brightness_cmd)
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Turn the ambient lighting off."""
        entity_cmd_id = self.entity_id_str or "ambient_light_colors"

        _LOGGER.info("Turning off ambient mood lighting")
        # 1. Stop any running animation & publish off state in edge engine
        await self.coordinator.async_send_entity_command(entity_cmd_id, "off")

        # 2. Transmit 2-stage CAN burst to set brightness to Off (0x41 on 0x455) via entity command
        await self.coordinator.async_send_entity_command("ambient_light_brightness", "Off")

        self._is_on = False
        self.coordinator.set_optimistic_state("ambient_light_brightness", "Off")
        self.async_write_ha_state()
