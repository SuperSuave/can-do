"""Unit tests verifying 1:1 upstream alignment of E-GMP battery preconditioning."""

import asyncio
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import tests.test_ha_control_and_sync as ha_harness  # noqa: F401
from custom_components.can_do.catalog_loader import get_vehicle_commands
from custom_components.can_do.coordinator import CanDoDataCoordinator
from custom_components.can_do.select import CanDoSelectEntity


REPO_ROOT = Path(__file__).resolve().parent.parent
PRECON_C = REPO_ROOT / "firmware" / "main" / "subsystems" / "precondition.c"
PRECON_H = REPO_ROOT / "firmware" / "main" / "subsystems" / "precondition.h"
TRACK_POPUP_C = REPO_ROOT / "firmware" / "main" / "subsystems" / "track_popup.c"
TRACK_POPUP_H = REPO_ROOT / "firmware" / "main" / "subsystems" / "track_popup.h"
BEEP_C = REPO_ROOT / "firmware" / "main" / "subsystems" / "beep.c"
CAN_ENGINE_CPP = REPO_ROOT / "firmware" / "main" / "core" / "can_engine.cpp"


class TestPreconditioningUpstreamParity(unittest.TestCase):
    """Verify upstream L1Z3/wicant-i-precondition parity across firmware and HA."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.precon_c = PRECON_C.read_text(encoding="utf-8")
        cls.precon_h = PRECON_H.read_text(encoding="utf-8")
        cls.track_popup_c = TRACK_POPUP_C.read_text(encoding="utf-8")
        cls.track_popup_h = TRACK_POPUP_H.read_text(encoding="utf-8")
        cls.beep_c = BEEP_C.read_text(encoding="utf-8")
        cls.can_engine_cpp = CAN_ENGINE_CPP.read_text(encoding="utf-8")

    def test_conditioning_mode_check_forcing_and_settle(self) -> None:
        """0x25D / 0x09425A03 check, F0 07 -> E0 07 enable burst, 2 s confirm + 3 s settle."""
        self.assertIn("#define CONDITIONING_MODE_FRAME_ID 0x25DU", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_FRAME_ID_IONIQ6 0x09425A03U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_INDEX 5U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_ENABLED_MASK 0x80U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_CONFIRM_TIMEOUT_US 2000000U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_SETTLE_US 3000000LL", self.precon_c)
        self.assertIn("static void send_conditioning_mode_enable_msg(uint32_t burst_tick)", self.precon_c)
        self.assertIn("packet.data[3] = 0xF0U;", self.precon_c)
        self.assertIn("packet.data[3] = 0xE0U;", self.precon_c)
        self.assertIn("packet.data[4] = 0x07U;", self.precon_c)
        self.assertIn("S_WAIT_CONDITIONING_MODE", self.precon_c)
        self.assertIn("wait_conditioning_mode_tick", self.precon_c)
        self.assertIn("PRECONDITION_BLOCK_ABORTS", self.precon_c)
        self.assertIn("STOP_REASON_CONDITIONING_MODE_OFF", self.precon_c)
        self.assertIn("Once: start failed (cond. mode off)", self.precon_c)

        # Simulate conditioning mode OFF -> enable burst (3x F0 07 + 3x E0 07) -> confirm -> 3 s settle -> start burst
        frames: list[tuple[int, int, int]] = []
        mode_enabled = False
        mode_enable_already_sent = False
        conditioning_mode_first = True
        mode_confirmed_us = None
        state = "START_BURST"
        tick_in_state = 0
        now_us = 0

        for _ in range(120):
            if state == "START_BURST":
                if conditioning_mode_first:
                    b3 = 0xF0 if tick_in_state < 3 else 0xE0
                    frames.append((now_us, b3, 0x07))
                    tick_in_state += 1
                    if tick_in_state >= 6:
                        state = "WAIT_CONDITIONING_MODE"
                        tick_in_state = 0
                        wait_enter_us = now_us
                else:
                    b3, b4 = (0x40, 0x03) if tick_in_state < 3 else (0xE0, 0x07)
                    frames.append((now_us, b3, b4))
                    tick_in_state += 1
                    if tick_in_state >= 6:
                        state = "WAIT_STARTING"
                        break
            elif state == "WAIT_CONDITIONING_MODE":
                # Car reports 0x25D D6=0x80 200 ms after enable burst finishes
                if not mode_enabled and (now_us - wait_enter_us) >= 200_000:
                    mode_enabled = True
                if mode_enabled:
                    if mode_confirmed_us is None:
                        mode_confirmed_us = now_us
                    if (now_us - mode_confirmed_us) >= 3_000_000:
                        conditioning_mode_first = not mode_enable_already_sent and not mode_enabled
                        state = "START_BURST"
                        tick_in_state = 0
            now_us += 40_000

        self.assertEqual(state, "WAIT_STARTING")
        self.assertEqual(len(frames), 12)
        self.assertEqual([(b3, b4) for _, b3, b4 in frames[:3]], [(0xF0, 0x07)] * 3)
        self.assertEqual([(b3, b4) for _, b3, b4 in frames[3:6]], [(0xE0, 0x07)] * 3)
        self.assertEqual([(b3, b4) for _, b3, b4 in frames[6:9]], [(0x40, 0x03)] * 3)
        self.assertEqual([(b3, b4) for _, b3, b4 in frames[9:12]], [(0xE0, 0x07)] * 3)
        # Start burst must wait at least 3.0 s past mode confirmation
        self.assertGreaterEqual(frames[6][0] - mode_confirmed_us, 3_000_000)

    def test_ioniq6_timeout_and_popup_fallback(self) -> None:
        """Ioniq 6 uses 90 s start timeout and 0x02 popup fallback media type."""
        self.assertIn("#define PRECONDITION_STARTED_TIMEOUT_IONIQ6_US 90000000U", self.precon_c)
        self.assertIn("static int64_t started_timeout_us(void)", self.precon_c)
        self.assertIn("track_popup_set_fallback_media_type(0x02U)", self.precon_c)
        self.assertIn("bool track_popup_set_fallback_media_type(uint8_t media_type);", self.track_popup_h)
        self.assertIn("bool track_popup_set_fallback_media_type(uint8_t media_type)", self.track_popup_c)
        self.assertIn("service->owned_media_type", self.track_popup_c)
        # MITM mode defers 0x4CE pulsing to trigger_fwd() instead of colliding with synthetic frames
        self.assertIn("if (!can_is_mitm_bridge_active())", self.track_popup_c)

    def test_beep_routes_to_head_unit_in_mitm_mode(self) -> None:
        """beep.c sends 0x465 to the MITM module bus (Head Unit) in bridge mode."""
        self.assertIn("can_is_mitm_bridge_active()", self.beep_c)
        self.assertIn("can_get_mitm_module_bus()", self.beep_c)
        self.assertIn("#define BEEP_TASK_STACK_SIZE (3U * 1024U)", self.beep_c)

    def test_can_engine_mitm_and_state_sync(self) -> None:
        """can_engine.cpp lets precondition_fwd_hook own 0x0C7 MITM and publishes live state."""
        self.assertNotIn('mitm_arm_entity("battery_preconditioning")', self.can_engine_cpp)
        self.assertIn("precondition_get_active_option_label()", self.can_engine_cpp)
        self.assertIn('emit_live_entity_state_throttled("battery_preconditioning"', self.can_engine_cpp)
        self.assertIn("0x0A82AA03U", self.can_engine_cpp)
        self.assertIn('emit_live_entity_state_throttled("battery_preconditioning_state"', self.can_engine_cpp)
        # Queue length must be 1 for FreeRTOS xQueueOverwrite
        self.assertIn("precondition_toggle_queue = xQueueCreate(1, sizeof(precon_req_t));", self.precon_c)
        # Switching out of PERSISTENT clears NVS latch; manual start from MANAGED re-enters S_REQUESTED
        self.assertIn("persistent_settings_set_precon_enabled(false);", self.precon_c)
        self.assertNotIn("sm_transition(&precon_sm, &S_START_BURST);", self.precon_c)

    def test_ha_select_defaults_to_cancel_off_and_tracks_live_state(self) -> None:
        """HA battery_preconditioning select entity defaults to Cancel / Off and syncs live state."""
        hass = MagicMock()
        hass.config.units.temperature_unit = "°F"
        hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
        coord = CanDoDataCoordinator(
            hass,
            {"device_id": "ev6", "vehicle_id": "ev6_gtline", "base_topic": "cando"},
        )
        coord.async_send_entity_command = AsyncMock()
        cmds = {c["id"]: c for c in get_vehicle_commands("ev6_gtline")}
        ent = CanDoSelectEntity(coord, cmds["battery_preconditioning"])
        ent.async_write_ha_state = MagicMock()

        self.assertEqual(ent.current_option, "Cancel / Off")

        asyncio.run(ent.async_select_option("Persistent"))
        coord.async_send_entity_command.assert_awaited_once_with("battery_preconditioning", "Persistent")
        self.assertEqual(ent.current_option, "Persistent")

        # Live firmware state returning to Cancel / Off overrides optimistic state
        msg = MagicMock()
        msg.topic = "cando/ev6/state/battery_preconditioning"
        msg.payload = "Cancel / Off"
        coord._handle_can_state_message(msg)
        self.assertEqual(ent.current_option, "Cancel / Off")


if __name__ == "__main__":
    unittest.main()
