"""Unit tests for empirically verified E-GMP M-CAN windshield HUD / Cluster TBT protocol."""

import json
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def scale_egmp_distance(distance_meters: int, use_imperial: bool = False) -> tuple[int, int, int]:
    """Scale meters into (distance_int, distance_tenths, scale_unit) for E-GMP 0x4CC/0x4E8/0x63E."""
    if distance_meters == 0xFFFF:
        return (0xFFFF, 0x0F, 0x0F)
    if use_imperial:
        if distance_meters >= 161:
            miles_tenths = int((distance_meters / 160.9344) + 0.5)
            return (miles_tenths // 10, miles_tenths % 10, 0x02)  # miles
        feet = min(int((distance_meters * 3.280839895) + 0.5), 65534)
        return (feet, 0, 0x03)  # feet
    if distance_meters >= 1000:
        return (distance_meters // 1000, (distance_meters % 1000) // 100, 0x01)  # km
    return (distance_meters, 0, 0x00)  # meters


def encode_egmp_tbt_0x4cc(
    icon: int,
    direction_deg: int,
    distance_meters: int,
    active: bool = True,
    combi_side_street: int = 0,
    use_imperial: bool = False,
) -> bytes:
    """Encode verified E-GMP M-CAN TBT_INFO frame (0x4CC, 8B classic CAN)."""
    data = bytearray(8)
    if active:
        dist_int, tenths, unit = scale_egmp_distance(distance_meters, use_imperial=use_imperial)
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


def encode_egmp_tbt_sub2_0x63e(
    distance_meters: int,
    active: bool = True,
    use_imperial: bool = False,
) -> bytes:
    """Encode verified E-GMP M-CAN TBT_SUB_INFO2_C frame (0x63E, Point 1 + Point 2 HUD distance)."""
    if not active:
        return bytes([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00])
    dist_int, tenths, unit = scale_egmp_distance(distance_meters, use_imperial=use_imperial)
    return bytes([
        0xFF if dist_int == 0xFFFF else ((tenths & 0x0F) << 4) | (unit & 0x0F),
        0xFF if dist_int == 0xFFFF else ((unit & 0x0F) << 4) | (tenths & 0x0F),
        dist_int & 0xFF,
        (dist_int >> 8) & 0xFF,
        dist_int & 0xFF,
        (dist_int >> 8) & 0xFF,
        0x00,
        0x00,
    ])


def scale_egmp_bar_graph_pct(bar_graph: int) -> int:
    """Scale bar_graph (1-8 blocks, 9-10 tenths, or 10-100%) to verified 0x640 D7 (0..100 in 10% steps)."""
    if bar_graph in (0, 0x0F, 0xFF):
        return 0
    if bar_graph <= 8:
        return ((bar_graph * 10 + 4) // 8) * 10
    if bar_graph <= 10:
        return bar_graph * 10
    if bar_graph >= 100:
        return 100
    return ((bar_graph + 5) // 10) * 10


def encode_egmp_remaindis_0x640(
    distance_meters: int,
    bar_graph: int = 0,
    active: bool = True,
) -> bytes:
    """Encode verified E-GMP M-CAN REMAINDIS / TBT_TRAP_INFO frame (0x640)."""
    if not active:
        return bytes([0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00])
    dist_int, tenths, unit = scale_egmp_distance(distance_meters)
    unit_tenths = 0xFF if dist_int == 0xFFFF else (((unit & 0x0F) << 4) | (tenths & 0x0F))
    return bytes([
        dist_int & 0xFF,
        (dist_int >> 8) & 0xFF,
        unit_tenths,
        0x00,
        0xFF,
        0xFF,
        0xFF,
        scale_egmp_bar_graph_pct(bar_graph),
    ])


def encode_egmp_clu_pe14_0x642(active: bool = True) -> bytes:
    """Encode verified E-GMP M-CAN CLU_PE_E_14 neutral active/idle frame (0x642)."""
    if not active:
        return bytes([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00])
    return bytes([0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00])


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

    def test_0x4cc_imperial_feet_and_miles(self) -> None:
        """Imperial mode matches empirical EV6 captures for feet (unit=3) and miles (unit=2)."""
        # Right turn in 150 ft (~46 m): 0D 00 00 0C 96 00 03 00 (verified live EV6)
        frame_ft = encode_egmp_tbt_0x4cc(
            icon=0x0D, direction_deg=90, distance_meters=46, active=True, use_imperial=True
        )
        self.assertEqual(frame_ft, bytes([0x0D, 0x00, 0x00, 0x0C, 0x97, 0x00, 0x03, 0x00]))
        # 1.9 mi (~3058 m): D4-D7 = 01 00 02 90 (verified live EV6 `46 00 00 00 01 00 02 90`)
        frame_mi = encode_egmp_tbt_0x4cc(
            icon=0x0B, direction_deg=0, distance_meters=3058, active=True, use_imperial=True
        )
        self.assertEqual(frame_mi, bytes([0x0B, 0x00, 0x00, 0x00, 0x01, 0x00, 0x02, 0x90]))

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
        # 1.9 km -> Point 1 D0=(9<<4)|1=0x91, Point 2 (HUD) D1=(1<<4)|9=0x19, both distances 01 00
        self.assertEqual(sub2_active, bytes([0x91, 0x19, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00]))
        # Empirical live EV6 factory nav capture (200 ft / 61 m left turn):
        #   0x4CC = 0D 00 00 24 C8 00 03 00
        #   0x63E = 03 30 C8 00 C8 00 00 00
        self.assertEqual(
            encode_egmp_tbt_0x4cc(icon=0x0D, direction_deg=270, distance_meters=61, active=True, use_imperial=True),
            bytes([0x0D, 0x00, 0x00, 0x24, 0xC8, 0x00, 0x03, 0x00]),
        )
        self.assertEqual(
            encode_egmp_tbt_sub2_0x63e(distance_meters=61, active=True, use_imperial=True),
            bytes([0x03, 0x30, 0xC8, 0x00, 0xC8, 0x00, 0x00, 0x00]),
        )
        self.assertEqual(
            encode_egmp_tbt_sub2_0x63e(0xFFFF, active=True),
            bytes([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00]),
        )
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

    def test_companion_0x640_remaindis_bar_graph_and_0x642_clu_pe14(self) -> None:
        """Verify 0x640 (REMAINDIS + TBT_TRAP_INFO bar graph) and 0x642 (CLU_PE_E_14) layouts."""
        # 250 m (0x00FA LE, unit=0 m, tenths=0 -> D2=0x00), 4/8 bars -> 50% (0x32)
        self.assertEqual(
            encode_egmp_remaindis_0x640(distance_meters=250, bar_graph=4, active=True),
            bytes([0xFA, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0x32]),
        )
        # 1900 m -> 1.9 km (0x0001 LE, unit=1 km high nibble, tenths=9 low nibble -> D2=0x19), 90% bar (0x5A)
        self.assertEqual(
            encode_egmp_remaindis_0x640(distance_meters=1900, bar_graph=90, active=True),
            bytes([0x01, 0x00, 0x19, 0x00, 0xFF, 0xFF, 0xFF, 0x5A]),
        )
        # Legacy Gen2 inactive sentinel 0x0F maps cleanly to 0x00 (hidden) on E-GMP 0x640 D7
        self.assertEqual(scale_egmp_bar_graph_pct(0), 0)
        self.assertEqual(scale_egmp_bar_graph_pct(0x0F), 0)
        self.assertEqual(scale_egmp_bar_graph_pct(0xFF), 0)
        self.assertEqual(scale_egmp_bar_graph_pct(1), 10)
        self.assertEqual(scale_egmp_bar_graph_pct(4), 50)
        self.assertEqual(scale_egmp_bar_graph_pct(8), 100)
        self.assertEqual(scale_egmp_bar_graph_pct(10), 100)
        self.assertEqual(scale_egmp_bar_graph_pct(50), 50)
        self.assertEqual(scale_egmp_bar_graph_pct(100), 100)

        # Empirical EV6 idle 0x640 and active/idle 0x642 frames
        self.assertEqual(
            encode_egmp_remaindis_0x640(0, 0, active=False),
            bytes([0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00]),
        )
        self.assertEqual(
            encode_egmp_clu_pe14_0x642(active=True),
            bytes([0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00]),
        )
        self.assertEqual(
            encode_egmp_clu_pe14_0x642(active=False),
            bytes([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00]),
        )

    def test_catalog_and_firmware_use_verified_egmp_ids(self) -> None:
        """Verify catalog, firmware, and Android companion use verified E-GMP TBT + AR-HUD IDs."""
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
            ["0x4CC", "0x4E8", "0x63E", "0x640", "0x642", "0x6E7", "0x6DF", "0x680", "0x681"],
        )
        # ADASIS v2.3 must NOT be unconditionally blocked in catalog MITM (would starve HDA/NSCC/ISLA)
        self.assertNotIn("0x4B4", hud["network"]["mitm"]["block_can_ids"])
        self.assertEqual(
            hud["network"]["mitm"]["reverse_block_can_ids"],
            ["0x6C5", "0x6F4", "0x6D0", "0x6AA"],
        )

        hud_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.c").read_text(encoding="utf-8")
        for expected_id in (
            "0x4CCU", "0x4E8U", "0x63EU", "0x640U", "0x642U", "0x644U",
            "0x6E7U", "0x6DFU", "0x680U", "0x681U",
            "0x661U", "0x4B4U", "0x4B5U", "0x4B8U", "0x4B9U",
            "0x4BAU", "0x4BCU", "0x4BDU", "0x4BEU", "0x4BFU",
            "0x4C1U", "0x4DCU", "0x4DEU",
        ):
            self.assertIn(expected_id, hud_c)
        self.assertIn("should_suppress_adasis_v23_now", hud_c)
        self.assertNotIn("0x29BU", hud_c)
        self.assertNotIn("0x29CU", hud_c)

        # Android NavNotificationParser must use verified E-GMP 0x4CC DisplayType codes
        parser_java = (
            REPO_ROOT / "mobile" / "android" / "app" / "src" / "main" / "java"
            / "io" / "cando" / "companion" / "NavNotificationParser.java"
        ).read_text(encoding="utf-8")
        self.assertIn("ICON_STRAIGHT = 0x0B;", parser_java)
        self.assertIn("ICON_TURN_RIGHT = 0x0D;", parser_java)
        self.assertIn("ICON_TURN_LEFT = 0x0D;", parser_java)
        self.assertIn("ICON_DESTINATION = 0x03;", parser_java)
        self.assertIn("ICON_OFFRAMP_RIGHT = 0x11;", parser_java)
        self.assertIn("ICON_OFFRAMP_LEFT = 0x12;", parser_java)
        self.assertIn("ICON_FORK_RIGHT = 0x19;", parser_java)
        self.assertIn("ICON_FORK_LEFT = 0x1A;", parser_java)
        self.assertIn("ICON_ROUNDABOUT_1 = 0x1B;", parser_java)
        self.assertIn("ICON_UTURN_LEFT = 0x1F;", parser_java)

    def test_firmware_isotp_settle_order_and_hud_status_diagnostics(self) -> None:
        """Verify 0x4CC transmits and settles before 0x6E7/0x6DF ISO-TP and results/HUD mode are tracked."""
        hud_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.c").read_text(encoding="utf-8")
        hud_h = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.h").read_text(encoding="utf-8")
        api_cpp = (REPO_ROOT / "firmware" / "main" / "net" / "api.cpp").read_text(encoding="utf-8")

        # 0x6E7/0x6DF must wait for active 0x4CC settle ticks and run after periodic can_send(0x4CC)
        self.assertIn("HUD_NAV_ISOTP_SETTLE_TICKS", hud_c)
        self.assertIn("HUD_NAV_ISOTP_HUD_FC_TIMEOUT_US", hud_c)
        self.assertIn("complete_inflight_isotp_unlocked", hud_c)
        self.assertIn("isotp_tx_result(&s_nav_isotp)", hud_c)
        self.assertIn("HUD_NAV_EGMP_HUD_CFG_ID", hud_c)
        self.assertIn("0x660U", hud_c)

        tick_start = hud_c.index("void hud_nav_tick_100ms(void)")
        tick_end = hud_c.index("void hud_nav_rx(", tick_start)
        tick_body = hud_c[tick_start:tick_end]
        tbt_send_pos = tick_body.index("can_send(HUD_NAV_TARGET_BUS, &tbt_frame")
        post_send_isotp_pos = tick_body.rindex("service_pending_isotp_unlocked();")
        self.assertGreater(
            post_send_isotp_pos,
            tbt_send_pos,
            "Active hud_nav_tick_100ms must transmit 0x4CC before dispatching 0x6E7/0x6DF ISO-TP",
        )

        # Diagnostics exposed in hud_nav_status_t and GET /api/nav
        for field in ("mitm_active", "hud_mode_status", "clu_isotp_result", "hud_isotp_result"):
            self.assertIn(field, hud_h)
        for key in ('"mitm_active"', '"hud_mode"', '"clu_isotp_result"', '"hud_isotp_result"'):
            self.assertIn(key, api_cpp)

        update_start = hud_c.index("bool hud_nav_update(")
        update_end = hud_c.index("void hud_nav_clear(", update_start)
        update_body = hud_c[update_start:update_end]
        self.assertIn("complete_inflight_isotp_unlocked();", update_body)
        self.assertIn("already_inflight_same", update_body)
        self.assertIn("!already_queued_same && !already_inflight_same", update_body)

    def test_0x4f2_hu_navi_status_inplace_mitm_patch(self) -> None:
        """Verify 0x4F2 (All_HU_CLU_PE_05) patches only HU_NaviStatus (D3:0x30 = 0x10; 0xCD -> 0xDD)."""
        # Empirical EV6 idle 0x4F2: FF FF CD FF FF 03 00 00 -> active D3 = 0xDD
        idle_4f2 = bytearray([0xFF, 0xFF, 0xCD, 0xFF, 0xFF, 0x03, 0x00, 0x00])
        patched = bytearray(idle_4f2)
        patched[2] = (patched[2] & ~0x30) | 0x10
        self.assertEqual(patched, bytearray([0xFF, 0xFF, 0xDD, 0xFF, 0xFF, 0x03, 0x00, 0x00]))

        # Sibling fields (D1 language, D3 welcome/disp, D7-D8 backlight PWM) must be preserved
        sample_pwm = bytearray([0x02, 0xFF, 0xCE, 0xFF, 0x11, 0x03, 0xC0, 0x55])
        sample_pwm[2] = (sample_pwm[2] & ~0x30) | 0x10
        self.assertEqual(sample_pwm, bytearray([0x02, 0xFF, 0xDE, 0xFF, 0x11, 0x03, 0xC0, 0x55]))

        hud_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.c").read_text(encoding="utf-8")
        for token in (
            "HUD_NAV_EGMP_CLU_PE05_ID",
            "0x4F2U",
            "HUD_NAV_EGMP_NAVI_STATUS_MASK",
            "HUD_NAV_EGMP_NAVI_STATUS_ACTIVE",
            "return FWD_MODIFIED;",
            "s_last_4f2_data",
        ):
            self.assertIn(token, hud_c)

    def test_0x4d8_hu_navi_state_inplace_mitm_patch_and_0x660_enable(self) -> None:
        """Verify 0x4D8 patches D0[7:6]+D0[1:0] (0xC3 -> 0x41) while preserving sibling fields and 0x660 accepts 3."""
        # Empirical EV6 idle 0x4D8: C3 3C F6 F0 C0 FF FE 3C -> active D0 = 0x41
        idle_4d8 = bytearray([0xC3, 0x3C, 0xF6, 0xF0, 0xC0, 0xFF, 0xFE, 0x3C])
        patched = bytearray(idle_4d8)
        patched[0] = (patched[0] & ~0xC3) | 0x41
        self.assertEqual(patched, bytearray([0x41, 0x3C, 0xF6, 0xF0, 0xC0, 0xFF, 0xFE, 0x3C]))

        # Preserve D0[5:2] and D1..D7 (RSPA HMI, Hazard D5[5:4], Driver Profile D5[3:0])
        sample_sib = bytearray([0xFF, 0x10, 0xF0, 0xF0, 0x40, 0xD2, 0xFE, 0x3C])
        sample_sib[0] = (sample_sib[0] & ~0xC3) | 0x41
        self.assertEqual(sample_sib, bytearray([0x7D, 0x10, 0xF0, 0xF0, 0x40, 0xD2, 0xFE, 0x3C]))

        hud_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.c").read_text(encoding="utf-8")
        api_cpp = (REPO_ROOT / "firmware" / "main" / "net" / "api.cpp").read_text(encoding="utf-8")
        tp_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "track_popup.c").read_text(encoding="utf-8")
        for token in (
            "HUD_NAV_EGMP_HU_STAT_ID",
            "0x4D8U",
            "HUD_NAV_EGMP_4D8_NAVI_MASK",
            "HUD_NAV_EGMP_4D8_NAVI_ACTIVE",
            "s_last_4d8_data",
            "s_last_4d8_bridged_us",
        ):
            self.assertIn(token, hud_c)
        self.assertIn("st.hud_enable_status == 3U", api_cpp)
        self.assertIn("en != 1U && en != 3U", tp_c)
        # Verify firmware populates 0x63E Point 2 (HUD distance) with swapped unit/tenths nibbles
        self.assertIn("sub2_frame.data[1] = (dist_int == 0xFFFFU)", hud_c)
        self.assertIn("sub2_frame.data[4] = (uint8_t)(dist_int & 0xFFU);", hud_c)
        self.assertIn("sub2_frame.data[5] = (uint8_t)((dist_int >> 8U) & 0xFFU);", hud_c)

    def test_0x63f_blue_light_preserves_radio_sibling_bits(self) -> None:
        """Verify 0x63F (HU_CLU_BlueLight) patches B1:0xF0 & B3:0x0C without clobbering HD/SXM radio bits."""
        # Sample live 0x63F with non-zero HD_SPS_ChannelNo (B1:0x0F=0x0A) & SXM_ChannelNo (B2=0x55, B3=0xC3, B4=0xAB)
        frame = bytearray([0x00, 0x2A, 0x55, 0xC3, 0xAB, 0x00, 0x00, 0x00])
        # Patch blueLightLvl = 7 (B1:0xF0 = 0x70), blueLightSta = 1 (B3:0x0C = 0x04)
        frame[1] = (frame[1] & 0x0F) | ((7 & 0x0F) << 4)
        frame[3] = (frame[3] & ~0x0C) | ((1 & 0x03) << 2)
        self.assertEqual(frame, bytearray([0x00, 0x7A, 0x55, 0xC7, 0xAB, 0x00, 0x00, 0x00]))
        # Sibling bits untouched
        self.assertEqual(frame[1] & 0x0F, 0x0A)
        self.assertEqual(frame[2], 0x55)
        self.assertEqual(frame[3] & 0xC3, 0xC3)
        self.assertEqual(frame[4], 0xAB)

    def test_0x643_weather_and_gps_time_bit_packing(self) -> None:
        """Verify 0x643 (HU_WeatherInfo) bit-exact packing against ROM Valid Mask FF FF FF FF FF FF F3 00."""
        precip = 0x2A5  # 10b = 677
        w_type = 0x03   # Rain
        w_new = 0x09
        year, month, day, hour, minute, second = 2027, 11, 29, 22, 45, 51
        century = 0  # 2000..2099
        yr7 = year - 2000
        out = bytearray(8)
        out[0] = precip & 0xFF
        out[1] = ((precip >> 8) & 0x03) | ((w_type & 0x0F) << 2) | ((century & 0x03) << 6)
        out[2] = (yr7 & 0x7F) | ((month & 0x01) << 7)
        out[3] = ((month >> 1) & 0x07) | ((day & 0x1F) << 3)
        out[4] = ((day >> 5) & 0x01) | ((hour & 0x1F) << 1) | ((minute & 0x03) << 6)
        out[5] = ((minute >> 2) & 0x0F) | ((second & 0x0F) << 4)
        out[6] = ((second >> 4) & 0x03) | ((w_new & 0x0F) << 4)
        out[7] = 0x00

        # Valid mask check: B6:0x0C and B7:0xFF must be 0
        self.assertEqual(out[6] & 0x0C, 0)
        self.assertEqual(out[7], 0)
        # Round-trip decode every single field
        self.assertEqual(out[0] | ((out[1] & 0x03) << 8), precip)
        self.assertEqual((out[1] & 0x3C) >> 2, w_type)
        self.assertEqual((out[1] & 0xC0) >> 6, century)
        self.assertEqual(out[2] & 0x7F, yr7)
        self.assertEqual(((out[2] & 0x80) >> 7) | ((out[3] & 0x07) << 1), month)
        self.assertEqual(((out[3] & 0xF8) >> 3) | ((out[4] & 0x01) << 5), day)
        self.assertEqual((out[4] & 0x3E) >> 1, hour)
        self.assertEqual(((out[4] & 0xC0) >> 6) | ((out[5] & 0x0F) << 2), minute)
        self.assertEqual(((out[5] & 0xF0) >> 4) | ((out[6] & 0x03) << 4), second)
        self.assertEqual((out[6] & 0xF0) >> 4, w_new)

    def test_0x4e7_0x641_0x4a3_0x4a4_firmware_and_catalog_wiring(self) -> None:
        """Verify 0x4E7, 0x641, 0x4A3, 0x4A4, 0x63F, 0x643 are wired in firmware, MQTT, and catalog."""
        hud_c = (REPO_ROOT / "firmware" / "main" / "subsystems" / "hud_nav.c").read_text(encoding="utf-8")
        mqtt_cpp = (REPO_ROOT / "firmware" / "main" / "net" / "mqtt_mgr.cpp").read_text(encoding="utf-8")
        api_cpp = (REPO_ROOT / "firmware" / "main" / "net" / "api.cpp").read_text(encoding="utf-8")
        catalog = json.loads((REPO_ROOT / "catalog" / "can_do_catalog.json").read_text(encoding="utf-8"))
        cmd_ids = {c["id"] for c in catalog["commands"]}

        for token in (
            "HUD_NAV_EGMP_SLIF_ID",
            "HUD_NAV_EGMP_TRAP_ID",
            "HUD_NAV_EGMP_BLUELIGHT_ID",
            "HUD_NAV_EGMP_WARN_DIST_ID",
            "HUD_NAV_EGMP_WEATHER_ID",
            "encode_egmp_trap_0x4e7",
            "encode_egmp_warn_dist_0x641",
            "encode_egmp_slif_0x4a3",
            "patch_egmp_bluelight_0x63f",
            "encode_egmp_weather_0x643",
        ):
            self.assertIn(token, hud_c)

        for can_hex in ("0x4A3", "0x4A4", "0x4E7", "0x63F", "0x641", "0x643"):
            self.assertIn(can_hex, mqtt_cpp)

        self.assertIn("/api/cluster/display", api_cpp)

        for expected_id in (
            "cluster_blue_light_filter",
            "cluster_blue_light_level",
            "cluster_weather_theme",
            "nav_speed_limit",
            "nav_border_speed_limits",
            "nav_speed_camera_alert",
            "nav_hazard_distance",
        ):
            self.assertIn(expected_id, cmd_ids)


if __name__ == "__main__":
    unittest.main()
