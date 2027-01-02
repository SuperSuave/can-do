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

        av = by_id["hud_av_info_status"]
        self.assertEqual(av["ha_metadata"]["domain"], "switch")
        self.assertEqual(av["network"]["state_can_id"], "0x660")
        self.assertEqual(av["network"]["action_can_id"], "0x4AA")
        av_opts = {o["label"]: o["steps"][0]["payload"]["D7"] for o in av["options"]}
        self.assertEqual(av_opts, {"AV Info On": "0x08", "AV Info Off": "0x04"})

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


if __name__ == "__main__":
    unittest.main()
