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


if __name__ == "__main__":
    unittest.main()
