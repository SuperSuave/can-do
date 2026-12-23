"""Unit tests for empirically verified E-GMP M-CAN windshield HUD / Cluster TBT protocol."""

import json
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def scale_egmp_distance(distance_meters: int) -> tuple[int, int, int]:
    """Scale meters into (distance_int, distance_tenths, scale_unit) for E-GMP 0x4CC/0x4E8/0x63E."""
    if distance_meters == 0xFFFF:
        return (0xFFFF, 0x0F, 0x0F)
    if distance_meters >= 1000:
        return (distance_meters // 1000, (distance_meters % 1000) // 100, 0x01)  # km
    return (distance_meters, 0, 0x00)  # meters


def encode_egmp_tbt_0x4cc(
    icon: int,
    direction_deg: int,
    distance_meters: int,
    active: bool = True,
    combi_side_street: int = 0,
) -> bytes:
    """Encode verified E-GMP M-CAN TBT_INFO frame (0x4CC, 8B classic CAN)."""
    data = bytearray(8)
    if active:
        dist_int, tenths, unit = scale_egmp_distance(distance_meters)
        data[0] = icon & 0xFF
        data[1] = 0x00  # Side street LE low
        data[2] = 0x00  # Side street LE high
        data[3] = int((direction_deg % 360) / 7.5) & 0xFF
        data[4] = dist_int & 0xFF
        data[5] = (dist_int >> 8) & 0xFF
        data[6] = ((combi_side_street & 0x0F) << 4) | (unit & 0x0F)
        data[7] = (tenths & 0x0F) << 4
    else:
        data[:] = bytes([0x00, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0x0F, 0xF0])
    return bytes(data)


def encode_egmp_tbt_sub_0x4e8(
    direction_deg: int,
    distance_meters: int,
    active: bool = True,
) -> bytes:
    """Encode verified E-GMP M-CAN TBT_SUB_INFO frame (0x4E8)."""
    if not active:
        return bytes([0xFF, 0xFF, 0xFF, 0x3F, 0xFF, 0xFF, 0xFF, 0x00])
    dist_int, tenths, unit = scale_egmp_distance(distance_meters)
    dir_raw = int((direction_deg % 360) / 7.5) & 0xFF
    return bytes([
        0xFF if dist_int == 0xFFFF else ((tenths & 0x0F) << 4) | (unit & 0x0F),
        0xFF,
        0xFF,
        dir_raw,
        dist_int & 0xFF,
        (dist_int >> 8) & 0xFF,
        0xFF if dist_int == 0xFFFF else 0x50,
        0x00,
    ])


def encode_egmp_tbt_sub2_0x63e(distance_meters: int, active: bool = True) -> bytes:
    """Encode verified E-GMP M-CAN TBT_SUB_INFO2_C frame (0x63E)."""
    if not active:
        return bytes([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00])
    dist_int, tenths, unit = scale_egmp_distance(distance_meters)
    return bytes([
        0xFF if dist_int == 0xFFFF else ((tenths & 0x0F) << 4) | (unit & 0x0F),
        0xFF,
        dist_int & 0xFF,
        (dist_int >> 8) & 0xFF,
        0xFF,
        0xFF,
        0x00,
        0x00,
    ])


def encode_egmp_street_isotp(street_name: str) -> bytes:
    """Encode E-GMP crossroad/street ISO-TP payload (0x6E7 / 0x6DF, opcode 0xF0 + UTF-16LE)."""
    if not street_name:
        return bytes([0xF0, 0x00, 0x00])
    return bytes([0xF0]) + street_name.encode("utf-16le")


def encode_egmp_lane_guidance_isotp(
    num_lanes: int,
    lane_directions: list[int] | None = None,
    lane_recommended: list[int] | None = None,
) -> bytes:
    """Encode 81-byte E-GMP multi-lane guidance ISO-TP payload (0x680 / 0x681, opcode 0xF1)."""
    clamped = min(max(num_lanes, 0), 8)
    payload = bytearray(81)
    payload[0] = 0xF1
    payload[1] = clamped
    payload[2] = 0x00
    dirs = lane_directions or []
    recs = lane_recommended or []
    for i in range(clamped):
        payload[3 + i] = 0x01 if (i < len(recs) and recs[i]) else 0x03
        d = dirs[i] if i < len(dirs) and dirs[i] != 0 else 0x01
        payload[19 + i * 3] = d & 0xFF
    return bytes(payload)


class TestHudNavProtocol(unittest.TestCase):
    """Test suite for empirically verified E-GMP HUD / Cluster TBT protocol."""

    def test_0x4cc_meters_encoding(self) -> None:
        """Under 1000m encodes little-endian meters with unit=0 and tenths=0."""
        # Turn (0x0D), 90 deg right (0x0C), 250 m (0x00FA LE -> FA 00)
        frame = encode_egmp_tbt_0x4cc(icon=0x0D, direction_deg=90, distance_meters=250, active=True)
        self.assertEqual(frame, bytes([0x0D, 0x00, 0x00, 0x0C, 0xFA, 0x00, 0x00, 0x00]))

    def test_0x4cc_km_auto_scaling_and_tenths(self) -> None:
        """Distances >= 1000m scale to km (unit=1) with tenths in D7 high nibble."""
        # Follow street (0x0B), 0 deg, 1900 m -> 1.9 km (LE 01 00, D6=0x01, D7=0x90)
        frame = encode_egmp_tbt_0x4cc(icon=0x0B, direction_deg=0, distance_meters=1900, active=True)
        self.assertEqual(frame, bytes([0x0B, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x90]))

    def test_0x4cc_turn_angles(self) -> None:
        """Verify quantization of turn angles in 7.5-degree steps (0-47)."""
        for deg, expected_raw in [
            (0, 0),
            (45, 6),
            (90, 12),   # 0x0C = Right turn (verified in ev6-7-7-26_logs_2.csv)
            (180, 24),
            (270, 36),  # 0x24 = Left turn (verified in ev6-7-7-26_logs_2.csv)
            (359, 47),
            (360, 0),
            (450, 12),
        ]:
            frame = encode_egmp_tbt_0x4cc(0x0D, deg, 150, active=True)
            self.assertEqual(frame[3], expected_raw, f"Failed for angle {deg}")

    def test_0x4cc_inactive_and_invalid_distance(self) -> None:
        """Verify clear and invalid-distance defaults match live EV6 idle frames."""
        clear_frame = encode_egmp_tbt_0x4cc(0, 0, 0, active=False)
        self.assertEqual(clear_frame, bytes([0x00, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0x0F, 0xF0]))

        invalid_dist = encode_egmp_tbt_0x4cc(0x09, 0, 0xFFFF, active=True)
        self.assertEqual(invalid_dist[4:8], bytes([0xFF, 0xFF, 0x0F, 0xF0]))

    def test_companion_0x4e8_and_0x63e_frames(self) -> None:
        """Verify TBT_SUB_INFO (0x4E8) and TBT_SUB_INFO2_C (0x63E) active and idle layouts."""
        sub_active = encode_egmp_tbt_sub_0x4e8(direction_deg=90, distance_meters=1900, active=True)
        self.assertEqual(sub_active, bytes([0x91, 0xFF, 0xFF, 0x0C, 0x01, 0x00, 0x50, 0x00]))
        self.assertEqual(
            encode_egmp_tbt_sub_0x4e8(0, 0, active=False),
            bytes([0xFF, 0xFF, 0xFF, 0x3F, 0xFF, 0xFF, 0xFF, 0x00]),
        )

        sub2_active = encode_egmp_tbt_sub2_0x63e(distance_meters=1900, active=True)
        self.assertEqual(sub2_active, bytes([0x91, 0xFF, 0x01, 0x00, 0xFF, 0xFF, 0x00, 0x00]))
        self.assertEqual(
            encode_egmp_tbt_sub2_0x63e(0, active=False),
            bytes([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00]),
        )

    def test_egmp_street_isotp_0xf0(self) -> None:
        """Verify 0xF0 + UTF-16LE crossroad text matches live EV6 0x6E7/0x6DF captures."""
        payload = encode_egmp_street_isotp("Via Alcorisa")
        self.assertEqual(
            payload,
            bytes.fromhex("f0560069006100200041006c0063006f007200690073006100"),
        )
        self.assertEqual(encode_egmp_street_isotp(""), bytes([0xF0, 0x00, 0x00]))

    def test_egmp_lane_guidance_81b_isotp(self) -> None:
        """Verify 81-byte 0xF1 multi-lane guidance matches live EV6 0x680/0x681 layout."""
        payload = encode_egmp_lane_guidance_isotp(
            num_lanes=3,
            lane_directions=[7, 1, 16],
            lane_recommended=[0, 1, 0],
        )
        self.assertEqual(len(payload), 81)
        self.assertEqual(payload[0:3], bytes([0xF1, 0x03, 0x00]))
        self.assertEqual(payload[3:6], bytes([0x03, 0x01, 0x03]))
        self.assertEqual(payload[19:28], bytes([7, 0, 0, 1, 0, 0, 16, 0, 0]))

        # 0-lane clear matches live EV6 `f1 00 00 ...`
        cleared = encode_egmp_lane_guidance_isotp(0)
        self.assertEqual(len(cleared), 81)
        self.assertEqual(cleared[0], 0xF1)
        self.assertEqual(cleared[1:], bytes(80))

        # Clamp > 8 lanes to 8
        clamped = encode_egmp_lane_guidance_isotp(12)
        self.assertEqual(clamped[1], 8)

    def test_catalog_and_firmware_use_verified_egmp_ids(self) -> None:
        """Verify catalog and firmware migrated off legacy 0x29B/0x29C/0x6E2 to verified E-GMP IDs."""
        catalog = json.loads((REPO_ROOT / "catalog" / "can_do_catalog.json").read_text(encoding="utf-8"))
        by_id = {c["id"]: c for c in catalog["commands"]}

        self.assertNotIn("hud_display_settings", by_id)
        hud = by_id["hud_turn_by_turn_maneuver"]
        self.assertEqual(hud["network"]["state_can_id"], "0x4CC")
        self.assertEqual(hud["network"]["action_can_id"], "0x4CC")
        self.assertEqual(hud["network"]["street_isotp_can_id"], "0x6E7")
        self.assertEqual(hud["network"]["street_fc_can_id"], "0x6C5")
        self.assertEqual(
            hud["network"]["mitm"]["block_can_ids"],
            ["0x4CC", "0x4E8", "0x63E", "0x6E7", "0x6DF", "0x680", "0x681"],
        )
        self.assertEqual(
            hud["network"]["mitm"]["reverse_block_can_ids"],
            ["0x6C5", "0x6F4", "0x6D0", "0x6AA"],
        )

        hud_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.c").read_text(encoding="utf-8")
        self.assertIn("0x4CCU", hud_c)
        self.assertIn("0x4E8U", hud_c)
        self.assertIn("0x63EU", hud_c)
        self.assertIn("0x6E7U", hud_c)
        self.assertIn("0x6DFU", hud_c)
        self.assertIn("0x680U", hud_c)
        self.assertIn("0x681U", hud_c)
        self.assertNotIn("0x29BU", hud_c)
        self.assertNotIn("0x29CU", hud_c)


if __name__ == "__main__":
    unittest.main()
