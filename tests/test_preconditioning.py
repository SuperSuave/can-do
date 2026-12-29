"""Unit tests verifying native CAN Do E-GMP battery preconditioning & 0x4ED route decoding."""

import asyncio
import re
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import tests.test_ha_control_and_sync as ha_harness  # noqa: F401
from custom_components.can_do.can_utils import option_matches
from custom_components.can_do.catalog_loader import get_vehicle_commands
from custom_components.can_do.coordinator import CanDoDataCoordinator
from custom_components.can_do.select import CanDoSelectEntity
from custom_components.can_do.sensor import CanDoSensorEntity


REPO_ROOT = Path(__file__).resolve().parent.parent
PRECON_C = REPO_ROOT / "firmware" / "main" / "subsystems" / "precondition.c"
PRECON_H = REPO_ROOT / "firmware" / "main" / "subsystems" / "precondition.h"
CONFIG_SRV_C = REPO_ROOT / "firmware" / "main" / "net" / "config_server.c"
CONFIG_SRV_H = REPO_ROOT / "firmware" / "main" / "net" / "config_server.h"
TRACK_POPUP_C = REPO_ROOT / "firmware" / "main" / "subsystems" / "track_popup.c"
TRACK_POPUP_H = REPO_ROOT / "firmware" / "main" / "subsystems" / "track_popup.h"
BEEP_C = REPO_ROOT / "firmware" / "main" / "subsystems" / "beep.c"
CAN_ENGINE_CPP = REPO_ROOT / "firmware" / "main" / "core" / "can_engine.cpp"


class TestPreconditioningNativeEngine(unittest.TestCase):
    """Verify native CAN Do E-GMP battery preconditioning across firmware, catalog, and HA."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.precon_c = PRECON_C.read_text(encoding="utf-8")
        cls.precon_h = PRECON_H.read_text(encoding="utf-8")
        cls.config_srv_c = CONFIG_SRV_C.read_text(encoding="utf-8")
        cls.config_srv_h = CONFIG_SRV_H.read_text(encoding="utf-8")
        cls.track_popup_c = TRACK_POPUP_C.read_text(encoding="utf-8")
        cls.track_popup_h = TRACK_POPUP_H.read_text(encoding="utf-8")
        cls.beep_c = BEEP_C.read_text(encoding="utf-8")
        cls.can_engine_cpp = CAN_ENGINE_CPP.read_text(encoding="utf-8")

    def test_conditioning_mode_check_forcing_and_settle(self) -> None:
        """0x25D / 0x09425A03 check, unified send_0c7_burst F0 07 -> E0 07, 2 s confirm + 3 s settle."""
        self.assertIn("#define CONDITIONING_MODE_FRAME_ID 0x25DU", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_FRAME_ID_IONIQ6 0x09425A03U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_INDEX 5U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_ENABLED_MASK 0x80U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_CONFIRM_TIMEOUT_US 2000000U", self.precon_c)
        self.assertIn("#define CONDITIONING_MODE_SETTLE_US 3000000LL", self.precon_c)
        self.assertIn(
            "static void send_0c7_burst(uint8_t d4, uint8_t d5, uint32_t phase1_ticks, uint32_t burst_tick)",
            self.precon_c,
        )
        self.assertIn("send_0c7_burst(0xF0U, 0x07U, CONDITIONING_MODE_PHASE1_TICKS, t);", self.precon_c)
        self.assertIn("send_0c7_burst(0x40U, 0x03U, PRECONDITION_START_PHASE1_TICKS, t);", self.precon_c)
        self.assertIn("send_0c7_burst(0x00U, 0x00U, PRECONDITION_STOP_PHASE1_TICKS, t);", self.precon_c)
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
        self.assertGreaterEqual(frames[6][0] - mode_confirmed_us, 3_000_000)

    def test_0c7_mitm_masks_preconditioning_bits_and_preserves_ev_settings(self) -> None:
        """requested_fwd masks only 0x0C7 precon bits in-place (preserving sibling EV Settings + releases)."""
        self.assertIn("to_send->data[3] = (to_send->data[3] & 0x07U) | 0xE0U;", self.precon_c)
        self.assertIn("to_send->data[4] = (to_send->data[4] & 0xF8U) | 0x07U;", self.precon_c)
        self.assertNotIn("return FWD_BLOCK;", self.precon_c)
        self.assertIn("(frame->data[2] & 0xC0U) == 0x80U;", self.precon_c)
        self.assertIn("to_send->data[5] = 0x10U;", self.precon_c)
        self.assertIn("to_send->data[6] = 0xA0U;", self.precon_c)
        self.assertIn("to_send->data[7] = 0x00U;", self.precon_c)

        def mask_0c7(frame: list[int]) -> list[int]:
            out = list(frame)
            out[3] = (out[3] & 0x07) | 0xE0
            out[4] = (out[4] & 0xF8) | 0x07
            return out

        # 1. Head-unit preconditioning cancel (00 00 00 00 00 00 00 00) -> neutralized to E0 07 release
        self.assertEqual(mask_0c7([0, 0, 0, 0, 0, 0, 0, 0]), [0, 0, 0, 0xE0, 0x07, 0, 0, 0])
        # 2. Head-unit conditioning-mode disable (D4=0xE8) -> D4[4:3] forced to 0 (E0 07)
        self.assertEqual(mask_0c7([0, 0, 0, 0xE8, 0x07, 0, 0, 0]), [0, 0, 0, 0xE0, 0x07, 0, 0, 0])
        # 3. AC charging current limit 60% (D4=0x03) and release (D4=0x00) preserve D4[2:0]
        self.assertEqual(mask_0c7([0, 0, 0, 0x03, 0x00, 0, 0, 0]), [0, 0, 0, 0xE3, 0x07, 0, 0, 0])
        self.assertEqual(mask_0c7([0, 0, 0, 0x00, 0x00, 0, 0, 0]), [0, 0, 0, 0xE0, 0x07, 0, 0, 0])
        # 4. V2L min SOC (D2=0x50) and release (D2=0xFF) preserve D2
        self.assertEqual(mask_0c7([0, 0x50, 0, 0, 0, 0, 0, 0]), [0, 0x50, 0, 0xE0, 0x07, 0, 0, 0])
        self.assertEqual(mask_0c7([0, 0xFF, 0, 0, 0, 0, 0, 0]), [0, 0xFF, 0, 0xE0, 0x07, 0, 0, 0])
        # 5. Utility mode (D3=0x80) and Max Power (D5[4:3]=0x10) and Quick Charge Custom (D6=0x15) survive intact
        self.assertEqual(mask_0c7([0x05, 0x3C, 0x81, 0x42, 0x13, 0x15, 0, 0]), [0x05, 0x3C, 0x81, 0xE2, 0x17, 0x15, 0, 0])

    def test_native_streamlined_api_and_memory_footprint(self) -> None:
        """precondition.h exports only the 6 CAN Do hooks, and precondition.c uses only 1 FreeRTOS queue."""
        exported = re.findall(
            r"^(?:void|bool|int|const char \*|fwd_result_t)\s*(\w+)\s*\(",
            self.precon_h,
            re.M,
        )
        self.assertEqual(
            exported,
            [
                "precondition_init",
                "precondition_can_rx_hook",
                "precondition_fwd_hook",
                "precondition_tick",
                "precondition_execute_action",
                "precondition_get_active_option_label",
            ],
        )
        # Only precondition_toggle_queue remains (8 dead/internal queues reclaimed from internal DRAM)
        queue_creates = re.findall(r"xQueueCreate\(", self.precon_c)
        self.assertEqual(len(queue_creates), 1)
        self.assertIn("precondition_toggle_queue = xQueueCreate(1, sizeof(precon_req_t));", self.precon_c)

        # Dead WiCAN-T scaffolding, 0x4E8 cluster countdown hijack, and EV6 bit heuristic are removed
        for removed in (
            "activation_messages",
            "STATUS_EV6_BIT",
            "starting_display_fwd",
            "stopping_display_fwd",
            "set_0x4e8_distance_flag",
            "egmp_car_model_t",
            "egmp_car_power_state",
            "track_popup_set_fallback_media_type",
        ):
            self.assertNotIn(removed, self.precon_c)
        self.assertNotIn("config_server_precon_button", self.config_srv_c)
        self.assertNotIn("precon_button_t", self.config_srv_h)

    def test_ioniq6_timeout_and_track_popup_default(self) -> None:
        """Ioniq 6 uses 90 s start timeout via 0x0A82AA03; track_popup defaults to Apps (0x02) for all E-GMP."""
        self.assertIn("#define PRECONDITION_STARTED_TIMEOUT_IONIQ6_US 90000000U", self.precon_c)
        self.assertIn("static int64_t started_timeout_us(void)", self.precon_c)
        self.assertIn("s_is_ioniq6 = true;", self.precon_c)
        self.assertIn("#define TRACK_POPUP_FALLBACK_MEDIA_TYPE 0x02U", self.track_popup_c)
        self.assertNotIn("track_popup_set_fallback_media_type", self.track_popup_h)
        self.assertIn("service->owned_media_type = TRACK_POPUP_FALLBACK_MEDIA_TYPE;", self.track_popup_c)
        # MITM mode defers 0x4CE pulsing to trigger_fwd() instead of colliding with synthetic frames
        self.assertIn("if (!can_is_mitm_bridge_active())", self.track_popup_c)

    def test_beep_routes_to_head_unit_in_mitm_mode(self) -> None:
        """beep.c sends 0x465 to the MITM module bus (Head Unit) in bridge mode."""
        self.assertIn("can_is_mitm_bridge_active()", self.beep_c)
        self.assertIn("can_get_mitm_module_bus()", self.beep_c)
        self.assertIn("#define BEEP_TASK_STACK_SIZE (3U * 1024U)", self.beep_c)

    def test_can_engine_mitm_and_state_sync(self) -> None:
        """can_engine.cpp lets precondition_fwd_hook own 0x0C7/0x4ED MITM and decodes 0x4ED + live state."""
        self.assertNotIn('mitm_arm_entity("battery_preconditioning")', self.can_engine_cpp)
        self.assertIn("precondition_get_active_option_label()", self.can_engine_cpp)
        self.assertIn('emit_live_entity_state_throttled("battery_preconditioning"', self.can_engine_cpp)
        self.assertIn("0x0A82AA03U", self.can_engine_cpp)
        self.assertIn('emit_live_entity_state_throttled("battery_preconditioning_state"', self.can_engine_cpp)
        self.assertIn('emit_live_entity_state_throttled(\n                "navigation_precond_status"', self.can_engine_cpp)
        # Switching out of PERSISTENT clears NVS latch; manual start from MANAGED re-enters S_REQUESTED
        self.assertIn("persistent_settings_set_precon_enabled(false);", self.precon_c)
        self.assertNotIn("sm_transition(&precon_sm, &S_START_BURST);", self.precon_c)

    def test_navigation_precond_status_0x4ed_decoding(self) -> None:
        """0x4ED decodes 11-bit routeDis (D6+D7[2:0]) and 10-bit remainMin (D7[7:3]+D8[4:0]) accurately."""
        hass = MagicMock()
        hass.config.units.temperature_unit = "°F"
        hass.async_create_task = MagicMock(side_effect=lambda coro: coro.close())
        coord = CanDoDataCoordinator(
            hass,
            {"device_id": "ev6", "vehicle_id": "kia_ev6", "base_topic": "cando"},
        )
        cmds = {c["id"]: c for c in get_vehicle_commands("kia_ev6")}
        nav_cmd = cmds["navigation_precond_status"]
        sensor = CanDoSensorEntity(coord, nav_cmd)

        def pack_4ed(route_dis: int, remain_min: int) -> list[int]:
            d6 = route_dis & 0xFF
            d7 = ((route_dis >> 8) & 0x07) | ((remain_min & 0x1F) << 3)
            d8 = (remain_min >> 5) & 0x1F
            return [0x00, 0x00, 0x00, 0x00, 0x00, d6, d7, d8]

        # 1. Idle / no-route payload (verified live EV6 + ROM 0x1079FA: 00 00 00 00 00 FF FF 1F)
        idle_payload = [0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0x1F]
        self.assertEqual(pack_4ed(0x7FF, 0x3FF), idle_payload)
        coord.can_states["0x4ed"] = idle_payload
        self.assertEqual(sensor.native_value, "No Charger Route")
        self.assertNotIn("route_distance", sensor.extra_state_attributes)
        self.assertNotIn("remaining_minutes", sensor.extra_state_attributes)

        # 2. precondition.c MITM spoof (10 A0 00 -> routeDis=16, remainMin=20 min, D8=0x00!)
        spoof_payload = [0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0xA0, 0x00]
        self.assertEqual(pack_4ed(16, 20), spoof_payload)
        coord.can_states["0x4ed"] = spoof_payload
        self.assertEqual(sensor.native_value, "Charger Route Active")
        self.assertEqual(sensor.extra_state_attributes.get("route_distance"), 16)
        self.assertEqual(sensor.extra_state_attributes.get("remaining_minutes"), 20)

        # 3. Real route 32..63 min (D8=0x01)
        route_45m = pack_4ed(350, 45)
        self.assertEqual(route_45m[7], 0x01)
        coord.can_states["0x4ed"] = route_45m
        self.assertEqual(sensor.native_value, "Charger Route Active")
        self.assertEqual(sensor.extra_state_attributes.get("route_distance"), 350)
        self.assertEqual(sensor.extra_state_attributes.get("remaining_minutes"), 45)

        # 4. Very long route > 991 min (D8 & 0x1F == 0x1F, D6..D7 != FF FF)
        route_1000m = pack_4ed(1200, 1000)
        self.assertEqual(route_1000m[7], 0x1F)
        coord.can_states["0x4ed"] = route_1000m
        self.assertEqual(sensor.native_value, "Charger Route Active")
        self.assertEqual(sensor.extra_state_attributes.get("route_distance"), 1200)
        self.assertEqual(sensor.extra_state_attributes.get("remaining_minutes"), 1000)

        # 5. Catalog option matchers agree on idle and active routes
        opts = {o["label"]: o for o in nav_cmd["options"]}
        self.assertTrue(option_matches(idle_payload, opts["No Charger Route"], nav_cmd))
        self.assertFalse(option_matches(idle_payload, opts["Charger Route Active"], nav_cmd))
        self.assertTrue(option_matches(spoof_payload, opts["Charger Route Active"], nav_cmd))
        self.assertFalse(option_matches(spoof_payload, opts["No Charger Route"], nav_cmd))
        self.assertTrue(option_matches(route_45m, opts["Charger Route Active"], nav_cmd))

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
