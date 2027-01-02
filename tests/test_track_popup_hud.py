"""Contract tests for track_popup 2-line HUD (0x684) and media-off Apps fallback."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
C_SRC = (ROOT / "firmware/main/subsystems/track_popup.c").read_text(encoding="utf-8")
H_SRC = (ROOT / "firmware/main/subsystems/track_popup.h").read_text(encoding="utf-8")


class TestTrackPopupHud(unittest.TestCase):
    def test_fallback_is_apps_not_sounds_of_nature(self):
        self.assertRegex(C_SRC, r"#define TRACK_POPUP_FALLBACK_MEDIA_TYPE 0x02U")
        self.assertIn("TRACK_POPUP_MEDIA_POWEROFF_TYPE 0x16U", C_SRC)

    def test_hud_channels_and_telemetry(self):
        for token in ("0x684U", "0x685U", "0x660U", "0x661U", "0x677U", "0x6A7U",
                      "0x66AU", "0x69AU", "0x66BU", "0x69BU", "0x66CU", "0x69CU", "0x668U", "0x698U"):
            self.assertIn(token, C_SRC)
        self.assertIn("TRACK_POPUP_HUD_2LINE_PAYLOAD_BYTES 128U", C_SRC)
        self.assertIn("payload[0] = (uint8_t)(service->active_media_type >> 1U)", C_SRC)
        self.assertIn("memcpy(&payload[64]", C_SRC)

    def test_two_line_api(self):
        for fn in ("show_2line", "show_info_2line", "show_warning_2line", "show_error_2line"):
            self.assertIn(f"track_popup_{fn}", H_SRC)
            self.assertIn(f"track_popup_{fn}", C_SRC)
        self.assertEqual(len(re.findall(r"TITLE_MAX_CODE_UNITS\s+31U", H_SRC)), 1)
        self.assertIn("SUBTITLE_MAX_CODE_UNITS 32U", H_SRC)

    def test_mitm_blocks_hud_channels(self):
        self.assertIn("is_owned_tx_id", C_SRC)
        self.assertIn("TRACK_POPUP_HUD_2LINE_TX_ID", C_SRC)

    def test_hud_mode_aware_line1_wrap_limits(self):
        self.assertIn("TRACK_POPUP_HUD_STD_LINE1_WRAP_UNITS    13U", H_SRC)
        self.assertIn("TRACK_POPUP_HUD_AR_LINE1_WRAP_UNITS     20U", H_SRC)
        self.assertIn("hud_single_line_wrap_limit(void)", C_SRC)
        self.assertIn("split_single_line_for_hud(full_u16, full_len, prefix_u16_len,", C_SRC)
        self.assertIn("hud_single_line_wrap_limit(), out);", C_SRC)

    def test_none_alert_level_wired_across_firmware_and_ha(self):
        for rel in (
            "firmware/main/core/can_engine.cpp",
            "firmware/main/net/api.cpp",
            "firmware/main/net/mqtt_mgr.cpp",
            "firmware/main/net/ble_gatt_srv.cpp",
        ):
            src = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn('"none"', src, f'Expected "none" popup level support in {rel}')
        ha_services = (ROOT / "custom_components/can_do/services.yaml").read_text(encoding="utf-8")
        self.assertIn("value: none", ha_services)

    def test_hud_0x4aa_controls_and_api_subtitle_serializer(self):
        import json

        catalog = json.loads((ROOT / "catalog/can_do_catalog.json").read_text(encoding="utf-8"))
        by_id = {c["id"]: c for c in catalog["commands"]}

        mode = by_id["hud_display_mode"]
        self.assertEqual(mode["ha_metadata"]["domain"], "select")
        self.assertEqual(mode["network"]["state_can_id"], "0x661")
        self.assertEqual(mode["network"]["action_can_id"], "0x4AA")
        mode_opts = {o["label"]: o["steps"][0]["payload"]["D8"] for o in mode["options"]}
        self.assertEqual(mode_opts, {"Disabled": "0x01", "Standard": "0x02", "Augmented Reality": "0x03"})
        # Preserve 0x4AA ROM idle (D5=0x3E, D6=0xFF, D7=0x03) so Display Mode never zeroes sliders
        for opt in mode["options"]:
            self.assertEqual(opt["steps"][0]["payload"]["D5"], "0x3E")
            self.assertEqual(opt["steps"][0]["payload"]["D6"], "0xFF")
            self.assertEqual(opt["steps"][0]["payload"]["D7"], "0x03")

        av = by_id["hud_av_info_status"]
        self.assertEqual(av["ha_metadata"]["domain"], "switch")
        self.assertEqual(av["network"]["state_can_id"], "0x660")
        self.assertEqual(av["network"]["action_can_id"], "0x4AA")
        av_opts = {o["label"]: o["steps"][0]["payload"]["D7"] for o in av["options"]}
        self.assertEqual(av_opts, {"AV Info On": "0x0B", "AV Info Off": "0x07"})
        self.assertEqual(av["options"][0]["steps"][1]["payload"]["D7"], "0x03")

        # Complete 0x4AA HUD control map (all 11 EV6 FUN_000696d6 signals)
        expected_hud_switches = {
            "hud_enable": ("D1", "0x80", "0x40", "D4", "0x03", "0x01"),
            "hud_turn_by_turn_info": ("D2", "0x02", "0x01", "D5", "0xC0", "0x40"),
            "hud_traffic_info": ("D3", "0x80", "0x40", "D5", "0x30", "0x10"),
            "hud_driving_assist_info": ("D3", "0x08", "0x04", "D5", "0x0C", "0x04"),
            "hud_lane_safety_info": ("D3", "0x20", "0x10", None, None, None),
            "hud_blind_spot_safety_info": ("D4", "0x80", "0x40", "D6", "0x30", "0x10"),
        }
        for eid, (tx_b, tx_on, tx_off, rx_b, rx_m, rx_on) in expected_hud_switches.items():
            ent = by_id[eid]
            self.assertEqual(ent["ha_metadata"]["domain"], "switch", eid)
            self.assertEqual(ent["network"]["action_can_id"], "0x4AA", eid)
            opts = {o["label"]: o for o in ent["options"]}
            self.assertEqual(opts["On"]["steps"][0]["payload"][tx_b], tx_on, eid)
            self.assertEqual(opts["Off"]["steps"][0]["payload"][tx_b], tx_off, eid)
            # Release frame matches 0x4AA ROM idle 00 00 00 00 3E FF 03 07
            self.assertEqual(
                opts["On"]["steps"][1]["payload"],
                {"D1": "0x00", "D2": "0x00", "D3": "0x00", "D4": "0x00", "D5": "0x3E", "D6": "0xFF", "D7": "0x03", "D8": "0x07"},
                eid,
            )
            if rx_b is not None:
                self.assertEqual(ent["network"]["state_can_id"], "0x660", eid)
                self.assertEqual(ent["network"]["state_byte"], rx_b, eid)
                self.assertEqual(ent["network"]["state_mask"], rx_m, eid)
                self.assertEqual(opts["On"]["match"], {rx_b: rx_on}, eid)
                self.assertEqual(opts["Off"]["match"], {rx_b: "0x00"}, eid)
            else:
                self.assertEqual(ent["network"]["type"], "can_tx", eid)

        # 5-bit HUD sliders with live 0x660 RX feedback
        ht = by_id["hud_height"]
        self.assertEqual(ht["network"]["state_can_id"], "0x660")
        self.assertEqual(ht["network"]["state_byte"], "D1")
        self.assertEqual(ht["network"]["state_mask"], "0xF8")

        br = by_id["hud_brightness"]
        self.assertEqual(br["network"]["state_can_id"], "0x660")
        self.assertEqual(br["network"]["state_byte"], "D2")
        self.assertEqual(br["network"]["state_mask"], "0xF8")

        rot = by_id["hud_rotation"]
        self.assertEqual(rot["ha_metadata"]["domain"], "select")
        self.assertEqual(rot["network"]["state_can_id"], "0x660")
        self.assertEqual(rot["network"]["state_byte"], "D3")
        self.assertEqual(rot["network"]["state_mask"], "0xF8")
        rot_opts = {o["label"]: o for o in rot["options"]}
        self.assertEqual(len(rot_opts), 11)
        self.assertEqual(rot_opts["CCW 5 (-5)"]["match"], {"D3": "0x28"})
        self.assertEqual(rot_opts["CCW 5 (-5)"]["steps"][0]["payload"]["D6"], "0xBF")
        self.assertEqual(rot_opts["CCW 5 (-5)"]["steps"][0]["payload"]["D7"], "0x00")
        self.assertEqual(rot_opts["Center (0)"]["match"], {"D3": "0x00"})
        self.assertEqual(rot_opts["Center (0)"]["steps"][0]["payload"]["D6"], "0x1F")
        self.assertEqual(rot_opts["Center (0)"]["steps"][0]["payload"]["D7"], "0x00")
        self.assertEqual(rot_opts["CW 5 (+5)"]["match"], {"D3": "0xA8"})
        self.assertEqual(rot_opts["CW 5 (+5)"]["steps"][0]["payload"]["D6"], "0xBF")
        self.assertEqual(rot_opts["CW 5 (+5)"]["steps"][0]["payload"]["D7"], "0x02")

        api_src = (ROOT / "firmware/main/net/api.cpp").read_text(encoding="utf-8")
        self.assertIn('cJSON_AddStringToObject(a_obj, "subtitle", act.popup_subtitle.c_str())', api_src)

    def test_popup_ack_status_wired_to_bus_probe_and_notify(self):
        self.assertIn("track_popup_get_status", H_SRC)
        self.assertIn("track_popup_get_last_queued_seq", H_SRC)
        self.assertIn("TRACK_POPUP_OUTCOME_ACK", H_SRC)
        self.assertIn("TRACK_POPUP_OUTCOME_TRIGGER_TIMEOUT", H_SRC)
        self.assertIn("TRACK_POPUP_OUTCOME_ISOTP_FAILED", H_SRC)
        self.assertIn("record_popup_outcome", C_SRC)

        api_src = (ROOT / "firmware/main/net/api.cpp").read_text(encoding="utf-8")
        self.assertIn('"popup_status"', api_src)
        self.assertIn('"cluster_ack"', api_src)
        self.assertIn("track_popup_get_last_queued_seq()", api_src)

    def test_call_popup_protocol_and_cross_layer_wiring(self):
        # 1. Firmware constants, opstates, and 4 Handsfree ISO-TP channels
        for token in (
            "TRACK_POPUP_CALL_MAX_CODE_UNITS",
            "TRACK_POPUP_STYLE_CALL_INCOMING",
            "TRACK_POPUP_STYLE_CALL_ACTIVE",
            "TRACK_POPUP_STYLE_CALL_OUTGOING",
            "track_popup_parse_style",
            "track_popup_show_styled",
        ):
            self.assertIn(token, H_SRC)

        for token in (
            "0xE2U", "0xE4U", "0xE6U", "0xE8U",
            "0x6DDU", "0x6BCU", "0x6DEU", "0x6BDU",
            "0x66EU", "0x69EU", "0x66DU", "0x69DU",
            "TRACK_POPUP_CALL_TRIGGER_SETTLE_US 100000LL",
            "TRACK_POPUP_CALL_DISMISS_HOLD_US   300000LL",
            "SEND_STAGE_CALL_CLU_NAME",
            "SEND_STAGE_CALL_CLU_NUM",
            "SEND_STAGE_CALL_HUD_NAME",
            "SEND_STAGE_CALL_HUD_NUM",
            "S_DISMISS",
        ):
            self.assertIn(token, C_SRC)

        # 2. Wired across firmware API, MQTT, BLE, parser, and automation engine
        for rel in (
            "firmware/main/core/parser.cpp",
            "firmware/main/core/can_engine.cpp",
            "firmware/main/net/api.cpp",
            "firmware/main/net/mqtt_mgr.cpp",
            "firmware/main/net/ble_gatt_srv.cpp",
        ):
            src = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn("popup_style", src, f"Expected popup_style handling in {rel}")

        # 3. Wired across Home Assistant services & coordinator
        ha_services = (ROOT / "custom_components/can_do/services.yaml").read_text(encoding="utf-8")
        for opt in ("value: call_incoming", "value: call_active", "value: call_outgoing"):
            self.assertIn(opt, ha_services)
        ha_coord = (ROOT / "custom_components/can_do/coordinator.py").read_text(encoding="utf-8")
        self.assertIn('payload_obj["style"]', ha_coord)

        # 4. Wired across frontend Automation Builder & converters
        fe_editor = (ROOT / "frontend/src/components/automation/ActionNodeEditor.tsx").read_text(encoding="utf-8")
        for opt in ('value="call_incoming"', 'value="call_active"', 'value="call_outgoing"'):
            self.assertIn(opt, fe_editor)


if __name__ == "__main__":
    unittest.main()
