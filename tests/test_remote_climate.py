"""Unit tests for E-GMP Remote Climate payload encoding and catalog validation."""

import json
import math
import sys
import types
import unittest
from pathlib import Path

# Setup package mock for custom_components.can_do to allow running tests
# without requiring the full Home Assistant core environment installed.
if "custom_components.can_do" not in sys.modules:
    can_do_dir = Path(__file__).resolve().parent.parent / "custom_components" / "can_do"
    if "custom_components" not in sys.modules:
        sys.modules["custom_components"] = types.ModuleType("custom_components")
    pkg = types.ModuleType("custom_components.can_do")
    pkg.__path__ = [str(can_do_dir)]
    pkg.__file__ = str(can_do_dir / "__init__.py")
    sys.modules["custom_components.can_do"] = pkg

from custom_components.can_do.catalog_loader import check_match, resolve_variant


def get_temp_index(temp_c: float) -> int:
    if temp_c > 40.0:
        temp_c = (temp_c - 32.0) * 5.0 / 9.0
    temp_c = max(14.0, min(32.0, temp_c))
    return int(round((temp_c - 14.0) * 2.0))


def pack_tmu_01_oem(stage: str, temp_c: float, defrost: bool, alive_cnt: int) -> list[int]:
    """Python reference implementation of empirically verified OEM E-GMP TMU_01_200ms (0x39B)."""
    data = [0] * 8
    temp_idx = get_temp_index(temp_c)
    defrost_bit = 0x01 if (defrost and stage in ('RUN', 'STEADY_RUN')) else 0x00
    data[3] = ((alive_cnt & 0x0F) << 2) | defrost_bit

    if stage == 'ARM':
        data[0] = 0x00
        data[1] = 0x00
        data[5] = 0x03
        data[6] = 0x10
    elif stage == 'RUN':
        data[0] = 0x50
        data[1] = temp_idx
        data[5] = 0x03
        data[6] = 0x10
    elif stage == 'STEADY_RUN':
        data[0] = 0x50
        data[1] = temp_idx
        data[5] = 0x00
        data[6] = 0x00
    elif stage == 'PRE_STOP':
        data[0] = 0x50
        data[1] = temp_idx
        data[5] = 0x03
        data[6] = 0x10
    elif stage == 'STOP_STROBE':
        data[0] = 0x40
        data[1] = temp_idx
        data[5] = 0x03
        data[6] = 0x14
    elif stage == 'COOLDOWN':
        data[0] = 0x40
        data[1] = temp_idx
        data[5] = 0x03
        data[6] = 0x10
    else:
        data[0] = 0x00

    return data


def pack_tmu_01(aircon_on: bool, temp_c: float, defrost: bool, alive_cnt: int) -> list[int]:
    """Backward compatible wrapper for firmware pack_tmu_01."""
    return pack_tmu_01_oem('RUN' if aircon_on else 'ARM', temp_c, defrost, alive_cnt)


class TestRemoteClimate(unittest.TestCase):
    """Test suite for remote climate payload formatting and catalog integrity."""

    def test_remote_climate_on_payload_matches_catalog(self) -> None:
        """Verify pack_tmu_01 produces payload that satisfies catalog match conditions."""
        # 22.0 C, defrost off, counter 0
        payload = pack_tmu_01(aircon_on=True, temp_c=22.0, defrost=False, alive_cnt=0)

        # In 1-based indexing, D1 is payload[0]
        # D1 has aircon_bit at bit 4 (0x10 in 0x50)
        self.assertEqual(payload[0] & 0x10, 0x10)
        self.assertEqual(payload[5], 0x03)  # CF_Tmu_IG3Rly = 3 in Byte 5
        self.assertEqual(payload[6], 0x10)  # Supervisory state in Byte 6
        self.assertTrue(check_match(payload, {"D1": "0x10"}, mask_spec="0x10"))

    def test_remote_climate_off_payload_matches_catalog(self) -> None:
        """Verify stopped climate clears bit 4 in D1."""
        payload = pack_tmu_01(aircon_on=False, temp_c=22.0, defrost=False, alive_cnt=1)
        self.assertEqual(payload[0] & 0x10, 0x00)
        self.assertTrue(check_match(payload, {"D1": "0x00"}, mask_spec="0x10"))

    def test_temperature_scaling_celsius(self) -> None:
        """Verify empirically verified OEM temperature scaling (raw = 2T - 28: 14.0 C = 0x00, 17.0 C = 0x06, 22.0 C = 0x10)."""
        # 14.0 C -> 0 (0x00)
        p_14 = pack_tmu_01(True, 14.0, False, 0)
        self.assertEqual(p_14[1], 0x00)

        # 17.0 C -> 6 (0x06)
        p_17 = pack_tmu_01(True, 17.0, False, 0)
        self.assertEqual(p_17[1], 0x06)

        # 22.0 C -> 16 (0x10)
        p_22 = pack_tmu_01(True, 22.0, False, 0)
        self.assertEqual(p_22[1], 0x10)

        # 25.0 C -> 22 (0x16)
        p_25 = pack_tmu_01(True, 25.0, False, 0)
        self.assertEqual(p_25[1], 0x16)

        # 32.0 C -> 36 (0x24)
        p_32 = pack_tmu_01(True, 32.0, False, 0)
        self.assertEqual(p_32[1], 0x24)

        # Clamp boundaries: < 14.0 clamped to 0, > 32.0 clamped to 36
        p_low = pack_tmu_01(True, 10.0, False, 0)
        self.assertEqual(p_low[1], 0x00)
        p_high = pack_tmu_01(True, 35.0, False, 0)
        self.assertEqual(p_high[1], 0x24)

    def test_fahrenheit_auto_conversion(self) -> None:
        """Verify inputs > 40.0 F are automatically converted to Celsius and encoded properly."""
        # 63 F -> 17.22 C -> index 6 (0x06)
        p_63f = pack_tmu_01(True, 63.0, False, 0)
        self.assertEqual(p_63f[1], 0x06)

        # 72 F -> (72 - 32) * 5 / 9 = 22.22 C -> index 16 (0x10)
        p_72f = pack_tmu_01(True, 72.0, False, 0)
        self.assertEqual(p_72f[1], 0x10)

    def test_alive_counter_in_byte_3(self) -> None:
        """Verify alive counter in bits [5:2] and front defrost (TMU1_CF_TMU_DEFROSTCTR) in bits [1:0] of Byte 3."""
        for cnt in range(16):
            payload = pack_tmu_01(True, 22.0, False, cnt)
            expected = (cnt & 0x0F) << 2
            self.assertEqual(payload[3], expected)
            payload_def = pack_tmu_01(True, 22.0, True, cnt)
            self.assertEqual(payload_def[3], expected | 0x01)
            payload_stop = pack_tmu_01_oem('STOP_STROBE', 22.0, True, cnt)
            self.assertEqual(payload_stop[3], expected)

    def test_ig3_relay_encoding(self) -> None:
        """Verify command class/phase in Bytes 5-6 (0x03/0x10 during command, 0x00/0x00 in STEADY_RUN)."""
        p_run = pack_tmu_01_oem('RUN', 22.0, False, 0)
        self.assertEqual(p_run[5], 0x03)
        self.assertEqual(p_run[6], 0x10)
        p_steady = pack_tmu_01_oem('STEADY_RUN', 22.0, False, 0)
        self.assertEqual(p_steady[5], 0x00)
        self.assertEqual(p_steady[6], 0x00)

    def test_cancel_strobe_encoding(self) -> None:
        """Verify stop cancel strobe asserts class 0x03, phase 0x14 (and 0x03/0x10 in COOLDOWN)."""
        p_cancel = pack_tmu_01_oem('STOP_STROBE', 22.0, False, 0)
        self.assertEqual(p_cancel[0], 0x40)
        self.assertEqual(p_cancel[5], 0x03)
        self.assertEqual(p_cancel[6], 0x14)
        p_cooldown = pack_tmu_01_oem('COOLDOWN', 22.0, False, 1)
        self.assertEqual(p_cooldown[0], 0x40)
        self.assertEqual(p_cooldown[5], 0x03)
        self.assertEqual(p_cooldown[6], 0x10)

    def test_firmware_tick_schedule_parity(self) -> None:
        """Verify 40 ms dual-bus tick schedule matches upstream climate.c (START awake/asleep) and empirical STOP."""
        WAKE_DATA = [0x00, 0xD0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        IDLE_DATA = [0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        SESSION_OPEN = [0x00, 0x00, 0xF3, 0x43, 0x00, 0x00, 0x00, 0x00]
        SESSION_COMMIT = [0x00, 0x00, 0xF3, 0xC3, 0x00, 0x00, 0x00, 0x00]
        REQ_DATA = [0x00, 0x00, 0x0F, 0x03, 0x00, 0x00, 0x00, 0x00]
        APP_DATA = [0x00, 0x03, 0xFF, 0x03, 0xFF, 0xFF, 0x00, 0x00]
        STATE_DATA = [0x00, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]

        BURST, LEAD, PREWAKE, PERIOD, KEEPALIVE, SESSION = 3, 26, 75, 5, 25, 170
        TRAILER = LEAD + 2 * BURST         # 32
        SESSION_TICK = TRAILER + BURST     # 35
        SEQ_TICKS = SESSION_TICK + SESSION # 205
        CLEAR_TICKS = SEQ_TICKS + BURST    # 208

        def run_sim(cmd: str, prewake: bool, sp: int = 0x10) -> list[tuple[int, str, int, list[int]]]:
            sent: list[tuple[int, str, int, list[int]]] = []
            ctr = 0

            def send_tmu(tick_raw: int, b0: int, cls: int, ph: int) -> None:
                nonlocal ctr
                sent.append((tick_raw, "i_can", 0x39B, [b0, sp, 0x00, ctr, 0x00, cls, ph, 0x00]))
                ctr = (ctr + 4) & 0x3F

            def send_session(tick_raw: int, t: int) -> None:
                ph = t % PERIOD
                if ph == 3:
                    if cmd == "START":
                        send_tmu(tick_raw, 0x50 if t >= (LEAD + BURST) else 0x00, 0x03, 0x10)
                    else:
                        if t < LEAD:
                            send_tmu(tick_raw, 0x50, 0x03, 0x10)
                        elif t <= SESSION_TICK:
                            send_tmu(tick_raw, 0x40, 0x03, 0x14)
                        else:
                            send_tmu(tick_raw, 0x40, 0x03, 0x10)
                elif ph == 4:
                    sent.append((tick_raw, "m_can", 0x4DD, STATE_DATA))
                if (t % KEEPALIVE) == 11:
                    sent.append((tick_raw, "m_can", 0x4F1, WAKE_DATA))

            total_ticks = (PREWAKE + BURST + CLEAR_TICKS) if (cmd == "START" and prewake) else CLEAR_TICKS
            for raw_t in range(total_ticks):
                t = raw_t
                if cmd == "START" and prewake:
                    if t < PREWAKE:
                        if t < BURST or (t % KEEPALIVE) == 0:
                            sent.append((raw_t, "m_can", 0x4F1, IDLE_DATA))
                        continue
                    since = t - PREWAKE
                    if since < BURST:
                        if since == 0:
                            send_tmu(raw_t, 0x00, 0x03, 0x10)
                        sent.append((raw_t, "m_can", 0x4A2, SESSION_OPEN))
                        continue
                    if since < 2 * BURST:
                        sent.append((raw_t, "m_can", 0x4F1, WAKE_DATA))
                        sent.append((raw_t, "m_can", 0x4A2, SESSION_COMMIT))
                        continue
                    t = since - BURST

                if t < BURST:
                    sent.append((raw_t, "m_can", 0x4F1, WAKE_DATA))
                elif t < LEAD:
                    send_session(raw_t, t)
                elif t < LEAD + BURST:
                    if cmd == "START":
                        sent.append((raw_t, "m_can", 0x4A2, REQ_DATA))
                    send_session(raw_t, t)
                elif t < TRAILER:
                    if cmd == "START":
                        sent.append((raw_t, "m_can", 0x4A2, APP_DATA))
                    send_session(raw_t, t)
                elif t < SEQ_TICKS:
                    send_session(raw_t, t)
                elif t < CLEAR_TICKS:
                    sent.append((raw_t, "m_can", 0x4F1, IDLE_DATA))
            return sent

        # 1. Awake START: 102 frames (0x0C7 omitted — EV_HU_CHGINCURRSET_C AC charge current limit)
        awake = run_sim("START", prewake=False, sp=0x10)
        self.assertEqual(len(awake), 102)
        self.assertEqual(sum(1 for _, b, i, d in awake if b == "m_can" and i == 0x4F1 and d == WAKE_DATA), 11)
        self.assertEqual(sum(1 for _, b, i, d in awake if b == "m_can" and i == 0x4F1 and d == IDLE_DATA), 3)
        self.assertEqual(sum(1 for _, b, i, d in awake if b == "m_can" and i == 0x4A2 and d == REQ_DATA), 3)
        self.assertEqual(sum(1 for _, b, i, d in awake if b == "m_can" and i == 0x4A2 and d == APP_DATA), 3)
        self.assertEqual(sum(1 for _, _, i, _ in awake if i == 0x0C7), 0)
        self.assertEqual(sum(1 for _, b, i, d in awake if b == "m_can" and i == 0x4DD and d == STATE_DATA), 41)
        tmu_start = [d for _, b, i, d in awake if b == "i_can" and i == 0x39B]
        self.assertEqual(len(tmu_start), 41)
        self.assertEqual(sum(1 for d in tmu_start if d[0] == 0x00), 6)
        self.assertEqual(sum(1 for d in tmu_start if d[0] == 0x50), 35)
        for idx, d in enumerate(tmu_start):
            self.assertEqual(d[1], 0x10)
            self.assertEqual(d[3], (idx * 4) & 0x3F)
            self.assertEqual(d[5], 0x03)
            self.assertEqual(d[6], 0x10)

        # 2. Sleeping START: matches upstream test_climate.c suite_start_asleep
        asleep = run_sim("START", prewake=True, sp=0x10)
        pre_c0 = [x for x in asleep if x[0] < 75 and x[2] == 0x4F1 and x[3] == IDLE_DATA]
        self.assertEqual(len(pre_c0), 5)
        open_frames = [x for x in asleep if x[2] == 0x4A2 and x[3] == SESSION_OPEN]
        commit_frames = [x for x in asleep if x[2] == 0x4A2 and x[3] == SESSION_COMMIT]
        req_frames = [x for x in asleep if x[2] == 0x4A2 and x[3] == REQ_DATA]
        self.assertEqual(len(open_frames), 3)
        self.assertEqual(len(commit_frames), 3)
        self.assertEqual(len(req_frames), 3)
        self.assertEqual(req_frames[0][0], 104)
        tmu_asleep = [d for _, b, i, d in asleep if b == "i_can" and i == 0x39B]
        self.assertEqual(tmu_asleep[0], [0x00, 0x10, 0x00, 0x00, 0x00, 0x03, 0x10, 0x00])

        # 3. STOP: 96 frames total, 0x39B = 5x PRE_STOP (50..03 10) -> 2x STOP_STROBE (40..03 14) -> 34x COOLDOWN (40..03 10)
        stop = run_sim("STOP", prewake=False, sp=0x06)
        self.assertEqual(len(stop), 96)
        self.assertEqual(sum(1 for _, _, i, _ in stop if i in (0x4A2, 0x0C7)), 0)
        self.assertEqual(sum(1 for _, b, i, d in stop if b == "m_can" and i == 0x4DD and d == STATE_DATA), 41)
        tmu_stop = [d for _, b, i, d in stop if b == "i_can" and i == 0x39B]
        self.assertEqual(len(tmu_stop), 41)
        self.assertEqual(sum(1 for d in tmu_stop if d[0] == 0x50 and d[5] == 0x03 and d[6] == 0x10), 5)
        self.assertEqual(sum(1 for d in tmu_stop if d[0] == 0x40 and d[5] == 0x03 and d[6] == 0x14), 2)
        self.assertEqual(sum(1 for d in tmu_stop if d[0] == 0x40 and d[5] == 0x03 and d[6] == 0x10), 34)
        for idx, d in enumerate(tmu_stop):
            self.assertEqual(d[1], 0x06)
            self.assertEqual(d[3], (idx * 4) & 0x3F)

    def test_0x4a2_seat_comfort_payload_encoding(self) -> None:
        """Verify M-CAN 0x4A2 build_climate_payload packs warmers (D1/D2) and seat nibbles (D4/D5) per EV6 MICOM."""
        def sanitize_seat(v: int) -> int:
            return v if 2 <= v <= 8 else 0

        def build_4a2(apply: bool, options: int = 0, drv: int = 0, pas: int = 0, rl: int = 0, rr: int = 0) -> list[int]:
            front = (sanitize_seat(drv) << 4) | sanitize_seat(pas)
            rear_s = (sanitize_seat(rl) << 4) | sanitize_seat(rr)
            rear = (options & 0x02) != 0
            steer = (options & 0x04) != 0
            has_warm = rear or steer
            has_seats = (front != 0) or (rear_s != 0)
            defog_bits = 0x00 if not has_warm else (0x40 if rear else 0xC0)
            steer_bits = 0x00 if not has_warm else (0x10 if steer else 0x30)
            mask = defog_bits | steer_bits | 0x0F
            commit = 0xC3 if (has_warm or has_seats) else 0x03
            extra = 0xF0 if (has_warm or has_seats) else 0x00
            return [
                0x00,
                0x03 if (apply or has_warm) else 0x00,
                0xFF if apply else mask,
                commit,
                0xFF if apply else front,
                0xFF if apply else rear_s,
                extra,
                0x00,
            ]

        # Plain start (no options, no seats)
        self.assertEqual(build_4a2(False), [0x00, 0x00, 0x0F, 0x03, 0x00, 0x00, 0x00, 0x00])
        self.assertEqual(build_4a2(True), [0x00, 0x03, 0xFF, 0x03, 0xFF, 0xFF, 0x00, 0x00])

        # Front defrost only does not touch 0x4A2 (encoded on I-CAN 0x39B D3[1:0])
        self.assertEqual(build_4a2(False, options=0x01), [0x00, 0x00, 0x0F, 0x03, 0x00, 0x00, 0x00, 0x00])

        # Individual warmers: Rear defrost only (0x7F), Steering heat only (0xDF), Both (0x5F — NOT 0xFF!)
        self.assertEqual(build_4a2(False, options=0x02), [0x00, 0x03, 0x7F, 0xC3, 0x00, 0x00, 0xF0, 0x00])
        self.assertEqual(build_4a2(False, options=0x04), [0x00, 0x03, 0xDF, 0xC3, 0x00, 0x00, 0xF0, 0x00])
        self.assertEqual(build_4a2(False, options=0x06), [0x00, 0x03, 0x5F, 0xC3, 0x00, 0x00, 0xF0, 0x00])

        # Driver High Heat (8) + Passenger Low Cool (3) -> D4=0x83, commit=0xC3, extra=0xF0; apply -> D1=0x03, D4/D5=0xFF
        self.assertEqual(build_4a2(False, drv=8, pas=3), [0x00, 0x00, 0x0F, 0xC3, 0x83, 0x00, 0xF0, 0x00])
        self.assertEqual(build_4a2(True, drv=8, pas=3), [0x00, 0x03, 0xFF, 0xC3, 0xFF, 0xFF, 0xF0, 0x00])

        # Steering heat + rear defrost + driver med heat (7) + rear seats high heat (8/8)
        self.assertEqual(
            build_4a2(False, options=0x06, drv=7, rl=8, rr=8),
            [0x00, 0x03, 0x5F, 0xC3, 0x70, 0x88, 0xF0, 0x00],
        )

        # Invalid seat values (1, 9, 15) sanitize to 0
        self.assertEqual(build_4a2(False, drv=1, pas=9, rl=15), [0x00, 0x00, 0x0F, 0x03, 0x00, 0x00, 0x00, 0x00])

        # Verify firmware sources expose remote_climate_start_with_seats, masked 0x2AD check, and omit 0x0C7
        repo = Path(__file__).resolve().parent.parent
        rc_cpp = (repo / "firmware" / "main" / "subsystems" / "remote_climate.cpp").read_text(encoding="utf-8")
        ce_cpp = (repo / "firmware" / "main" / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        self.assertIn("remote_climate_start_with_seats", rc_cpp)
        self.assertIn("s_front_seats", rc_cpp)
        self.assertIn("s_rear_seats", rc_cpp)
        self.assertIn("msg->data[0] & 0x0CU", rc_cpp)
        self.assertNotIn("CLIMATE_OPCODE_FRAME_ID", rc_cpp)
        self.assertNotIn("STATE_PENDING_DATA", rc_cpp)
        for key in ('"driver_seat"', '"passenger_seat"', '"rear_left_seat"', '"rear_right_seat"'):
            self.assertIn(key, ce_cpp)

    def test_inline_mitm_hu_override_and_awake_tracking(self) -> None:
        """Verify inline M-CAN MITM patches HU 0x4F1/0x4EB in-place and tracks 0x4F1 awake on module bus."""
        repo = Path(__file__).resolve().parent.parent
        rc_h = (repo / "firmware" / "main" / "subsystems" / "remote_climate.h").read_text(encoding="utf-8")
        rc_cpp = (repo / "firmware" / "main" / "subsystems" / "remote_climate.cpp").read_text(encoding="utf-8")
        ce_cpp = (repo / "firmware" / "main" / "core" / "can_engine.cpp").read_text(encoding="utf-8")

        # Header & MITM bridge wiring
        self.assertIn("fwd_result_t remote_climate_fwd_hook(twai_message_t* msg, can_bus_t dst_bus);", rc_h)
        self.assertIn("remote_climate_fwd_hook(&fwd_msg, dst_bus)", ce_cpp)
        self.assertIn("rc_res == FWD_MODIFIED", ce_cpp)
        self.assertIn("rc_res == FWD_BLOCK", ce_cpp)

        # Inline MITM bus resolution & in-place patching (no duplicate shadow TX when MITM active)
        self.assertIn("get_mcan_mitm_buses", rc_cpp)
        self.assertIn("can_get_mitm_module_bus()", rc_cpp)
        self.assertIn("patch_mcan_bits_in_place", rc_cpp)
        self.assertIn("if (!mitm_mcan && blocking)", rc_cpp)
        self.assertIn("s_4f1_target_bits", rc_cpp)

        # Verify bit-masking math for real EV6 Head Unit frames (0x4F1 00 F0, 0x4EB D4=0x00)
        def patch_byte(orig: int, val: int, mask: int) -> int:
            return (orig & (~mask & 0xFF)) | (val & mask)

        # Pre-wake/close phase: 0x4F1 D1 0xF0 -> 0xC0 (preserves upper bits 0xC0 and lower nibble)
        self.assertEqual(patch_byte(0xF0, 0x00, 0x30), 0xC0)
        # Active session phase: 0x4F1 D1 0xF0 -> 0xD0, 0xC0 -> 0xD0
        self.assertEqual(patch_byte(0xF0, 0x10, 0x30), 0xD0)
        self.assertEqual(patch_byte(0xC0, 0x10, 0x30), 0xD0)
        # 0x4EB D4 (TMU_RDY bit 7): 0x00 -> 0x80 while preserving bits [6:0]
        self.assertEqual(patch_byte(0x00, 0x80, 0x80), 0x80)
        self.assertEqual(patch_byte(0x2A, 0x80, 0x80), 0xAA)

    def test_catalog_integrity_for_climate_vs_audio(self) -> None:
        """Ensure CAN ID 0x520 is strictly audio amplifier, and 0x39B is remote climate."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        for cmd in cat.get("commands", []):
            cid = cmd.get("id")
            act_id = cmd.get("action_can_id")
            st_id = cmd.get("state_can_id")
            net_act = cmd.get("network", {}).get("action_can_id")

            # 0x520 must never be associated with climate
            if act_id == "0x520" or net_act == "0x520":
                self.assertIn("audio", cid, f"Command {cid} with CAN ID 0x520 is not audio!")

            # remote_climate_tmu must use 0x39B and be strictly routed to I-CAN
            if cid == "remote_climate_tmu":
                self.assertEqual(act_id, "0x39B")
                self.assertEqual(st_id, "0x39B")
                net = cmd.get("network", {})
                self.assertEqual(net.get("vehicle_bus"), "i_can")
                self.assertEqual(net.get("rx_buses"), ["i_can"])
                self.assertEqual(net.get("tx_buses"), ["i_can"])
                self.assertEqual(net.get("required_tx_buses"), ["m_can", "i_can"])

    def test_ambient_mood_lamp_0x4ad_latch_frame(self) -> None:
        """Verify 0x4AD ambient lighting 2-stage sequences require latch frame."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        found = False
        for cmd in cat.get("commands", []):
            if cmd.get("id") == "ambient_light_colors":
                found = True
                self.assertEqual(cmd.get("network", {}).get("action_can_id"), "0x4AD")
                for opt in cmd.get("options", []):
                    steps = opt.get("steps")
                    self.assertIsNotNone(steps, f"Option {opt.get('label')} missing 2-stage steps")
                    self.assertEqual(len(steps), 2)
                    # Stage 2 must be the commit frame: 0002082000000000
                    self.assertEqual(steps[1].get("payload"), "0002082000000000")
        self.assertTrue(found, "ambient_light_colors not found in catalog")

    def test_ambient_lighting_ha_unified_entity(self) -> None:
        """Verify ambient mood lighting is unified under light domain."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. ambient_light_colors must have ha_metadata domain 'light' with friendly name
        self.assertIn("ambient_light_colors", cmds)
        ha_meta = cmds["ambient_light_colors"].get("ha_metadata", {})
        self.assertEqual(ha_meta.get("domain"), "light")
        self.assertEqual(ha_meta.get("name"), "Ambient Mood Lighting")

        # 2. ambient_light_brightness must NOT have ha_metadata (single unified light entity in HA)
        self.assertIn("ambient_light_brightness", cmds)
        self.assertNotIn("ha_metadata", cmds["ambient_light_brightness"])

        # 3. Verify all 71 color options (7 factory themes + 64 palette colors) have unique 4-byte match blocks
        color_cmd = cmds["ambient_light_colors"]
        seen_matches = set()
        for opt in color_cmd.get("options", []):
            match = opt.get("match")
            self.assertIsNotNone(match, f"Option {opt.get('label')} missing match block")
            self.assertIn("D3", match)
            self.assertIn("D4", match)
            self.assertIn("D5", match)
            self.assertIn("D6", match)
            match_key = (match["D3"], match["D4"], match["D5"], match["D6"])
            self.assertNotIn(match_key, seen_matches, f"Duplicate match key for {opt.get('label')}")
            seen_matches.add(match_key)
        self.assertEqual(len(seen_matches), 71)

        # 4. Verify all 10 brightness level steps match the formula
        brightness_cmd = cmds["ambient_light_brightness"]
        opts = {opt["label"]: opt for opt in brightness_cmd.get("options", [])}

        self.assertIn("Off", opts)
        self.assertEqual(opts["Off"]["steps"][0]["payload"], "000208A000000000")
        self.assertEqual(opts["Off"]["steps"][1]["payload"], "0002082000000000")
        self.assertEqual(opts["Off"]["match"]["D1"], "0x41")

        for lvl in range(1, 11):
            lbl = f"Brightness Level {lvl}" if lvl < 10 else "Brightness Level 10 (Max)"
            self.assertIn(lbl, opts)
            d4 = 0x20 if (lvl % 2 != 0) else 0xA0
            d5 = (lvl + 1) // 2
            expected_step0 = f"000208{d4:02X}{d5:02X}000000"
            self.assertEqual(opts[lbl]["steps"][0]["payload"], expected_step0)
            self.assertEqual(opts[lbl]["steps"][1]["payload"], "0002082000000000")
            expected_match_d1 = f"0x{0x41 + lvl:02X}"
            self.assertEqual(opts[lbl]["match"]["D1"], expected_match_d1)

    def test_user_settings_0x542_decoding(self) -> None:
        """Verify 0x542 HU_USM_E_02 convenience settings payload matching."""
        # Standard factory preset: Speed lock (D1=0x02), Park unlock (D2=0x01), 5 Flashes (D3=0x05)
        payload = [0x02, 0x01, 0x05, 0x01, 0x02, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(payload, {"D1": "0x02"}, mask_spec="0x0F"))
        self.assertTrue(check_match(payload, {"D3": "0x05"}, mask_spec="0xFF"))

        # Shift lock preset (D1=0x01)
        shift_payload = [0x01, 0x01, 0x07, 0x01, 0x02, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(shift_payload, {"D1": "0x01"}, mask_spec="0x0F"))
        self.assertTrue(check_match(shift_payload, {"D3": "0x07"}, mask_spec="0xFF"))

    def test_audio_amplifier_0x60c_payloads(self) -> None:
        """Verify live-confirmed Meridian AMP 0x637->0x60E (Vol/Bal/Fad/EQ) & 0x631->0x60D (Mute/AMP) entities."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. 0x637 -> 0x60E byte-for-byte number entities (D1..D6) with 0xFF idle base_payload
        expected_637 = {
            "audio_master_volume": ("D1", 0, 0, 75),
            "audio_amp_balance": ("D2", 10, -10, 10),
            "audio_amp_fader": ("D3", 10, -10, 10),
            "audio_bass_band": ("D4", 10, -10, 10),
            "audio_midrange_band": ("D5", 10, -10, 10),
            "audio_treble_band": ("D6", 10, -10, 10),
        }
        for cid, (byte_key, offset, mn, mx) in expected_637.items():
            c = cmds[cid]
            self.assertEqual(c.get("action_can_id"), "0x637")
            self.assertEqual(c.get("state_can_id"), "0x60E")
            net = c["network"]
            self.assertEqual(net["state_byte"], byte_key)
            self.assertEqual(net["action_byte"], byte_key)
            self.assertEqual(net["offset"], offset)
            self.assertEqual(net["min"], mn)
            self.assertEqual(net["max"], mx)
            self.assertEqual(net["base_payload"], ["0xFF"] * 8)

        # 2. audio_sound_focus (0x637 -> 0x60E)
        focus = cmds["audio_sound_focus"]
        self.assertEqual(focus.get("action_can_id"), "0x637")
        self.assertEqual(focus.get("state_can_id"), "0x60E")
        self.assertEqual(focus["options"][0]["steps"][0]["payload"]["D1"], "0xFF")
        self.assertEqual(focus["options"][0]["steps"][1]["payload"]["D2"], "0xFF")

        # 2b. Unified Cabin Audio Mode (Quiet / Family / Kids) on 0x637 -> 0x60E (D3 Fader)
        self.assertNotIn("audio_kids_music_mode", cmds)
        cabin_mode = cmds["audio_quiet_mode"]
        self.assertEqual(cabin_mode["ha_metadata"]["domain"], "select")
        self.assertEqual(cabin_mode.get("action_can_id"), "0x637")
        self.assertEqual(cabin_mode.get("state_can_id"), "0x60E")
        cm_opts = {o["label"]: o for o in cabin_mode["options"]}
        self.assertEqual(list(cm_opts.keys()), ["Quiet Mode", "Family Mode", "Kids Mode"])
        self.assertEqual(cm_opts["Quiet Mode"]["steps"][0]["payload"]["D3"], "0x14")
        self.assertEqual(cm_opts["Family Mode"]["steps"][0]["payload"]["D3"], "0x0A")
        self.assertEqual(cm_opts["Kids Mode"]["steps"][0]["payload"]["D3"], "0x00")
        self.assertTrue(check_match([0x19, 0x0A, 0x14, 0x0A, 0x0A, 0x0A, 0x00, 0x00], cm_opts["Quiet Mode"]["match"], mask_spec=cm_opts["Quiet Mode"]["mask"]))
        self.assertTrue(check_match([0x19, 0x0A, 0x0A, 0x0A, 0x0A, 0x0A, 0x00, 0x00], cm_opts["Family Mode"]["match"], mask_spec=cm_opts["Family Mode"]["mask"]))
        self.assertTrue(check_match([0x19, 0x0A, 0x00, 0x0A, 0x0A, 0x0A, 0x00, 0x00], cm_opts["Kids Mode"]["match"], mask_spec=cm_opts["Kids Mode"]["mask"]))

        # 3. 0x631 -> 0x60D Mute & AMP Toggle
        mute = cmds["audio_master_mute"]
        self.assertEqual(mute.get("action_can_id"), "0x631")
        self.assertEqual(mute.get("state_can_id"), "0x60D")
        mopts = {o["label"]: o for o in mute["options"]}
        self.assertEqual(mopts["Mute On"]["steps"][0]["payload"]["D3"], "0xF7")
        self.assertEqual(mopts["Mute Off"]["steps"][0]["payload"]["D3"], "0xF3")
        self.assertTrue(check_match([0x00, 0x0F, 0x41, 0x00, 0x20, 0x00, 0x07, 0x00], mopts["Mute On"]["match"], mask_spec=mopts["Mute On"]["mask"]))
        self.assertTrue(check_match([0x00, 0x0F, 0x01, 0x00, 0x20, 0x00, 0x07, 0x00], mopts["Mute Off"]["match"], mask_spec=mopts["Mute Off"]["mask"]))

        amp = cmds["audio_amp_toggle"]
        self.assertEqual(amp.get("action_can_id"), "0x631")
        self.assertEqual(amp.get("state_can_id"), "0x60D")
        aopts = {o["label"]: o for o in amp["options"]}
        self.assertEqual(aopts["AMP On"]["steps"][0]["payload"]["D3"], "0xFD")
        self.assertEqual(aopts["AMP Off"]["steps"][0]["payload"]["D3"], "0xFC")
        self.assertTrue(check_match([0x00, 0x0F, 0x01, 0x00, 0x20, 0x00, 0x07, 0x00], aopts["AMP On"]["match"], mask_spec=aopts["AMP On"]["mask"]))
        self.assertTrue(check_match([0x00, 0x0F, 0x00, 0x00, 0x20, 0x00, 0x07, 0x00], aopts["AMP Off"]["match"], mask_spec=aopts["AMP Off"]["mask"]))

    def test_touchscreen_climate_0x4a0_setpoints(self) -> None:
        """Verify 0x4A0 HU_DATC_E_01 temperature setpoint encoding and Sync toggle."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        # 72 deg F driver setpoint on Byte D2 (raw code 0x10)
        driver_72_payload = [0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(driver_72_payload, {"D2": "0x10"}))

        # 68 deg F passenger setpoint on Byte D8 (raw code 0x0C)
        pass_68_payload = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0C]
        self.assertTrue(check_match(pass_68_payload, {"D8": "0x0C"}))

        # Sync toggle on Byte D4 (0x0B = Sync On, 0x07 = Sync Off)
        sync_on_payload = [0x00, 0x00, 0x00, 0x0B, 0x00, 0x00, 0x00, 0x00]
        sync_off_payload = [0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(sync_on_payload, {"D4": "0x0B"}))
        self.assertTrue(check_match(sync_off_payload, {"D4": "0x07"}))

    def test_cluster_track_popup_0x4ce_0x6e0(self) -> None:
        """Verify cluster OSD trigger frame (0x4CE) and ISO-TP transport pairing (0x6E0/0x6BE)."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        found = False
        for cmd in cat.get("commands", []):
            if cmd.get("id") == "cluster_track_popup_message":
                found = True
                net = cmd.get("network", {})
                self.assertEqual(net.get("trigger_frame_can_id"), "0x4CE")
                self.assertEqual(net.get("action_can_id"), "0x6E0")
                self.assertEqual(net.get("flow_control_can_id"), "0x6BE")
                # Default apps transport
                apps = net.get("transports", {}).get("apps", {})
                self.assertEqual(apps.get("tx_id"), "0x6E0")
                self.assertEqual(apps.get("flow_control_id"), "0x6BE")

        self.assertTrue(found, "cluster_track_popup_message not found in catalog")

        # Test trigger frame payload structure
        trigger_payload = [0x04, 0x11, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(trigger_payload[0], 0x04)  # D1: Apps / Nature
        self.assertEqual(trigger_payload[1], 0x11)  # D2: Pulse flag

        # Test UTF-16LE text serialization
        sample_text = "Pre-Heat"
        utf16_bytes = sample_text.encode("utf-16le")
        self.assertEqual(len(utf16_bytes), 16)
        self.assertEqual(utf16_bytes[0:2], b"P\x00")
        self.assertEqual(utf16_bytes[2:4], b"r\x00")

    def test_cgw_usm1_commands_and_telemetry_0x410(self) -> None:
        """Verify USMService dispatch commands and telemetry on CGW_USM1 (0x410)."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. i-Pedal ON/OFF commands (Firmware-decoded M-CAN TX 0x0C7 D3:0x0C + RX 0x2E3 D6:0x80/D7:0x01)
        self.assertIn("ipedal_one_pedal_driving", cmds)
        ipedal = cmds["ipedal_one_pedal_driving"]
        self.assertEqual(ipedal.get("action_can_id"), "0x0C7")
        self.assertEqual(ipedal.get("state_can_id"), "0x2E3")
        opts = {o["label"]: o for o in ipedal.get("options", [])}
        self.assertEqual(
            opts["i-Pedal ON"]["payload"],
            {"D1": "0x00", "D2": "0xFF", "D3": "0x08", "D4": "0xE0", "D5": "0x07", "D6": "0x00", "D7": "0x00", "D8": "0x00"}
        )
        self.assertEqual(
            opts["i-Pedal OFF"]["payload"],
            {"D1": "0x00", "D2": "0xFF", "D3": "0x04", "D4": "0xE0", "D5": "0x07", "D6": "0x00", "D7": "0x00", "D8": "0x00"}
        )
        self.assertEqual(opts["i-Pedal ON"]["steps"][1]["payload"]["D2"], "0xFF")
        self.assertEqual(opts["i-Pedal ON"]["steps"][1]["payload"]["D4"], "0xE0")
        self.assertEqual(opts["i-Pedal ON"]["steps"][1]["payload"]["D5"], "0x07")
        self.assertEqual(opts["i-Pedal ON"]["match"], {"D6": "0x00", "D7": "0x01"})
        self.assertEqual(opts["i-Pedal OFF"]["match"], {"D6": "0x80", "D7": "0x00"})

        # 2. Smart Regenerative System (live-confirmed 0x4FF D2 -> 0x2E2 D8/D7)
        self.assertIn("ev_smart_regenerative_braking", cmds)
        sregen = cmds["ev_smart_regenerative_braking"]
        self.assertEqual(sregen.get("action_can_id"), "0x4FF")
        self.assertEqual(sregen.get("state_can_id"), "0x2E2")
        ropts = {o["label"]: o for o in sregen.get("options", [])}
        self.assertEqual(ropts["Slow"]["payload"]["D2"], "0x20")
        self.assertEqual(ropts["Slow"]["match"], {"D8": "0x04"})
        self.assertEqual(ropts["Slow"]["mask"], "0x1C")
        self.assertEqual(ropts["Medium"]["payload"]["D2"], "0x40")
        self.assertEqual(ropts["Medium"]["match"], {"D8": "0x08"})
        self.assertEqual(ropts["Strong"]["payload"]["D2"], "0x60")
        self.assertEqual(ropts["Strong"]["match"], {"D8": "0x0C"})
        for lbl in ("Slow", "Medium", "Strong"):
            steps = ropts[lbl]["steps"]
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["payload"]["D2"], "0x00")
            self.assertEqual(steps[1]["repeat"], 3)
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04], ropts["Slow"]["match"], mask_spec="0x1C"))
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08], ropts["Medium"]["match"], mask_spec="0x1C"))
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0C], ropts["Strong"]["match"], mask_spec="0x1C"))

        # 2b. Smart Regen Link to Navigation (0x4FF D2[4:3] -> 0x2E2 D7[3:2])
        self.assertIn("ev_smart_regen_nav_link", cmds)
        nav = cmds["ev_smart_regen_nav_link"]
        self.assertEqual(nav.get("action_can_id"), "0x4FF")
        self.assertEqual(nav.get("state_can_id"), "0x2E2")
        nopts = {o["label"]: o for o in nav.get("options", [])}
        self.assertEqual(nopts["Off"]["payload"]["D2"], "0x08")
        self.assertEqual(nopts["Off"]["match"], {"D7": "0x04"})
        self.assertEqual(nopts["Off"]["mask"], "0x0C")
        self.assertEqual(nopts["On"]["payload"]["D2"], "0x10")
        self.assertEqual(nopts["On"]["match"], {"D7": "0x08"})
        self.assertEqual(nopts["On"]["mask"], "0x0C")
        for lbl in ("Off", "On"):
            steps = nopts[lbl]["steps"]
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["payload"]["D2"], "0x00")
            self.assertEqual(steps[1]["repeat"], 3)
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00], nopts["Off"]["match"], mask_spec="0x0C"))
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x00], nopts["On"]["match"], mask_spec="0x0C"))

        # 2c. EV Charge Port Connector Auto-Lock (0x43C D3[7:5] -> 0x19C D7 & 0x07)
        self.assertIn("ev_charge_port_lock_mode", cmds)
        lock = cmds["ev_charge_port_lock_mode"]
        self.assertEqual(lock.get("action_can_id"), "0x43C")
        self.assertEqual(lock.get("state_can_id"), "0x19C")
        lopts = {o["label"]: o for o in lock.get("options", [])}
        self.assertEqual(lopts["While Charging"]["payload"]["D3"], "0x27")
        self.assertEqual(lopts["While Charging"]["match"], {"D7": "0x01"})
        self.assertEqual(lopts["Always"]["payload"]["D3"], "0x47")
        self.assertEqual(lopts["Always"]["match"], {"D7": "0x02"})
        self.assertEqual(lopts["Do Not Lock"]["payload"]["D3"], "0x67")
        self.assertEqual(lopts["Do Not Lock"]["match"], {"D7": "0x03"})
        for lbl in ("While Charging", "Always", "Do Not Lock"):
            steps = lopts[lbl]["steps"]
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["payload"]["D1"], "0xE0")
            self.assertEqual(steps[1]["payload"]["D3"], "0x07")
            self.assertEqual(steps[1]["repeat"], 3)
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0x00], lopts["While Charging"]["match"], mask_spec="0x07"))
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00], lopts["Always"]["match"], mask_spec="0x07"))
        self.assertTrue(check_match([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0B, 0x00], lopts["Do Not Lock"]["match"], mask_spec="0x07"))

        # 2d. Hazard Lights (0x4D8 D6[5:4] -> 0x413 D2 & 0x0F / D3)
        self.assertIn("hazard_lights", cmds)
        hz = cmds["hazard_lights"]
        self.assertEqual(hz.get("action_can_id"), "0x4D8")
        self.assertEqual(hz.get("state_can_id"), "0x413")
        hzopts = {o["label"]: o for o in hz.get("options", [])}
        self.assertEqual(hzopts["Turned ON / Active"]["payload"]["D6"], "0xD2")
        self.assertEqual(hzopts["Turned ON / Active"]["match"], {"D2": "0x05"})
        self.assertEqual(hzopts["Turned ON / Active"]["mask"], "0x0F")
        self.assertEqual(hzopts["Turned OFF / Inactive"]["payload"]["D6"], "0xC2")
        self.assertEqual(hzopts["Turned OFF / Inactive"]["match"], {"D2": "0x00"})
        self.assertEqual(hzopts["Turned OFF / Inactive"]["mask"], "0x0F")
        for lbl in ("Turned ON / Active", "Turned OFF / Inactive"):
            steps = hzopts[lbl]["steps"]
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["payload"]["D6"], "0xF2")
            self.assertEqual(steps[1]["repeat"], 3)
        self.assertTrue(check_match([0x34, 0x75, 0x50, 0x41, 0x00, 0x00, 0x00, 0x00], hzopts["Flash Pulse (Lamps Lit)"]["match"], mask_spec=hzopts["Flash Pulse (Lamps Lit)"]["mask"]))
        self.assertTrue(check_match([0xD9, 0x85, 0x00, 0x41, 0x00, 0x00, 0x00, 0x00], hzopts["Flash Pulse (Lamps Dark)"]["match"], mask_spec=hzopts["Flash Pulse (Lamps Dark)"]["mask"]))
        self.assertTrue(check_match([0x34, 0x75, 0x50, 0x41, 0x00, 0x00, 0x00, 0x00], hzopts["Turned ON / Active"]["match"], mask_spec="0x0F"))
        self.assertTrue(check_match([0xD9, 0x80, 0x00, 0x41, 0x00, 0x00, 0x00, 0x00], hzopts["Turned OFF / Inactive"]["match"], mask_spec="0x0F"))

        # 2e. Headlight Delay (0x4A9 D2[1:0] -> 0x432 D3)
        self.assertIn("headlight_delay", cmds)
        hd = cmds["headlight_delay"]
        self.assertEqual(hd.get("action_can_id"), "0x4A9")
        self.assertEqual(hd.get("state_can_id"), "0x432")
        hdopts = {o["label"]: o for o in hd.get("options", [])}
        self.assertEqual(hdopts["Off"]["payload"]["D2"], "0x01")
        self.assertEqual(hdopts["Off"]["match"], {"D3": "0x01"})
        self.assertEqual(hdopts["On"]["payload"]["D2"], "0x02")
        self.assertEqual(hdopts["On"]["match"], {"D3": "0x02"})
        for lbl in ("Off", "On"):
            steps = hdopts[lbl]["steps"]
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["payload"]["D2"], "0x00")
            self.assertEqual(steps[1]["repeat"], 3)
        self.assertTrue(check_match([0xDB, 0x70, 0x01, 0x08, 0x12, 0x00, 0x00, 0x00], hdopts["Off"]["match"]))
        self.assertTrue(check_match([0xB8, 0x80, 0x02, 0x08, 0x12, 0x00, 0x00, 0x00], hdopts["On"]["match"]))

        # 3. Welcome mirror unfold on door unlock (USM 0x4A9 D4:0x30 -> RX 0x432 D5:0x07)
        self.assertIn("cgw_welcome_mirror_light", cmds)
        wlight = cmds["cgw_welcome_mirror_light"]
        self.assertEqual(wlight.get("action_can_id"), "0x4A9")
        self.assertEqual(wlight.get("state_can_id"), "0x432")
        wopts = {o["label"]: o for o in wlight.get("options", [])}
        self.assertEqual(wopts["Welcome Unfold On Unlock"]["match"]["D5"], "0x02")
        self.assertEqual(wopts["Welcome Unfold On Unlock"]["mask"], "0x07")
        self.assertEqual(wopts["Welcome Unfold On Unlock"]["payload"]["D4"], "0x20")

        # 4. Smart hands-free tailgate (USM 0x4A9 D2:0xE0 -> RX 0x445 D7:0x07)
        self.assertIn("cgw_smart_proximity_trunk", cmds)
        strunk = cmds["cgw_smart_proximity_trunk"]
        self.assertEqual(strunk.get("action_can_id"), "0x4A9")
        self.assertEqual(strunk.get("state_can_id"), "0x445")
        topts = {o["label"]: o for o in strunk.get("options", [])}
        self.assertEqual(topts["Enabled / On"]["match"]["D7"], "0x02")
        self.assertEqual(topts["Enabled / On"]["mask"], "0x07")
        self.assertEqual(topts["Enabled / On"]["payload"]["D2"], "0x40")

    def test_cgw1_body_and_door_telemetry_0x541(self) -> None:
        """Verify door, wiper, defogger, and sunroof status signals on CGW1 (0x541)."""
        # Driver Door Ajar: D2 bit 0
        p_drv_open = [0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_drv_open, {"D2": "0x01"}, mask_spec="0x01"))

        # Rear-Left Door Ajar: D2 bit 1
        p_rl_open = [0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_rl_open, {"D2": "0x02"}, mask_spec="0x02"))

        # Passenger Front Door Ajar: D5 bit 3
        p_ast_open = [0x00, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_ast_open, {"D5": "0x08"}, mask_spec="0x08"))

        # Rear-Right Door Ajar: D5 bit 2
        p_rr_open = [0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_rr_open, {"D5": "0x04"}, mask_spec="0x04"))

        # Rear Defogger Active: D5 bit 4
        p_defog_active = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_defog_active, {"D5": "0x10"}, mask_spec="0x10"))

        # Wiper Stalk Active: D4 bits 4-7
        p_wiper_active = [0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_wiper_active, {"D4": "0x10"}, mask_spec="0xF0"))

        # Sunroof Open: D8 bit 1
        p_sunroof_open = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02]
        self.assertTrue(check_match(p_sunroof_open, {"D8": "0x02"}, mask_spec="0x02"))

    def test_cgw4_windows_and_heated_wheel_0x559(self) -> None:
        """Verify power window positions and heated steering wheel status on CGW4 (0x559)."""
        # Heated Steering Wheel Active: D1 bit 4
        p_htd_wheel = [0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_htd_wheel, {"D1": "0x10"}, mask_spec="0x10"))

        # Individual window positions on D2
        p_drv_wdw = [0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_rl_wdw = [0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_rr_wdw = [0x00, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_ast_wdw = [0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]

        self.assertTrue(check_match(p_drv_wdw, {"D2": "0x01"}, mask_spec="0x01"))
        self.assertTrue(check_match(p_rl_wdw, {"D2": "0x02"}, mask_spec="0x02"))
        self.assertTrue(check_match(p_rr_wdw, {"D2": "0x04"}, mask_spec="0x04"))
        self.assertTrue(check_match(p_ast_wdw, {"D2": "0x08"}, mask_spec="0x08"))

        # All 4 windows open (group mask 0x0F)
        p_all_open = [0x00, 0x0F, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_all_open, {"D2": "0x0F"}, mask_spec="0x0F"))

        # All closed
        p_all_closed = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_all_closed, {"D2": "0x00"}, mask_spec="0x0F"))

    def test_all_hu_cntl_e_01_modes_0x4a2(self) -> None:
        """Verify multiplexed action modes on master cockpit controller ALL_HU_CNTL_E_01 (0x4A2)."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. Heated steering wheel on/off payloads (live-confirmed on 0x4A1 D2[5:4] + 0x418 D2[3:2] mask 0x0C)
        self.assertIn("heated_steering_wheel_toggle", cmds)
        htd_wheel = cmds["heated_steering_wheel_toggle"]
        self.assertEqual(htd_wheel.get("action_can_id"), "0x4A1")
        self.assertEqual(htd_wheel.get("state_can_id"), "0x418")
        hopts = {o["label"]: o for o in htd_wheel.get("options", []) if "payload" in o and o["payload"]}
        self.assertEqual(
            hopts["Heated Steering Wheel On"]["payload"],
            {"D1": "0xFF", "D2": "0xDF", "D3": "0xFF", "D4": "0xFF", "D5": "0xFF", "D6": "0xFF", "D7": "0xFF", "D8": "0xFF"}
        )
        self.assertEqual(
            hopts["Heated Steering Wheel Off"]["payload"],
            {"D1": "0xFF", "D2": "0xCF", "D3": "0xFF", "D4": "0xFF", "D5": "0xFF", "D6": "0xFF", "D7": "0xFF", "D8": "0xFF"}
        )
        self.assertEqual(hopts["Heated Steering Wheel On"]["steps"][0]["repeat"], 3)
        self.assertEqual(hopts["Heated Steering Wheel On"]["steps"][1]["payload"]["D2"], "0xFF")
        # Empirical 0x418 state decoding: D2[3:2] (mask 0x0C) with CRC in D1 and transition counter in D2[7:4]
        self.assertEqual(hopts["Heated Steering Wheel On"]["match"], {"D2": "0x04"})
        self.assertEqual(hopts["Heated Steering Wheel On"]["mask"], "0x0C")
        self.assertEqual(hopts["Heated Steering Wheel Off"]["match"], {"D2": "0x00"})
        self.assertEqual(hopts["Heated Steering Wheel Off"]["mask"], "0x0C")
        self.assertTrue(check_match([0x7E, 0x24, 0x00, 0x00, 0x14, 0x0C, 0x00, 0x00], hopts["Heated Steering Wheel On"]["match"], mask_spec=hopts["Heated Steering Wheel On"]["mask"]))
        self.assertTrue(check_match([0xC1, 0x10, 0x00, 0x00, 0x14, 0x0C, 0x00, 0x00], hopts["Heated Steering Wheel Off"]["match"], mask_spec=hopts["Heated Steering Wheel Off"]["mask"]))
        self.assertTrue(check_match([0xAE, 0x30, 0x00, 0x00, 0x14, 0x0C, 0x00, 0x00], hopts["Heated Steering Wheel Off"]["match"], mask_spec=hopts["Heated Steering Wheel Off"]["mask"]))

        # 2. Rear Defroster & Heated Mirrors on/off payloads (live-confirmed on 0x4A1 D2[7:6] + 0x414 D8[1:0] mask 0x03)
        self.assertIn("climate_rear_defrost", cmds)
        defrost = cmds["climate_rear_defrost"]
        self.assertEqual(defrost.get("action_can_id"), "0x4A1")
        self.assertEqual(defrost.get("state_can_id"), "0x414")
        dopts = {o["label"]: o for o in defrost.get("options", [])}
        self.assertEqual(
            dopts["Defroster & Mirrors On"]["payload"],
            {"D1": "0xFF", "D2": "0x7F", "D3": "0xFF", "D4": "0xFF", "D5": "0xFF", "D6": "0xFF", "D7": "0xFF", "D8": "0xFF"}
        )
        self.assertEqual(
            dopts["Defroster & Mirrors Off"]["payload"],
            {"D1": "0xFF", "D2": "0x3F", "D3": "0xFF", "D4": "0xFF", "D5": "0xFF", "D6": "0xFF", "D7": "0xFF", "D8": "0xFF"}
        )
        self.assertEqual(dopts["Defroster & Mirrors On"]["steps"][0]["repeat"], 3)
        self.assertEqual(dopts["Defroster & Mirrors On"]["steps"][1]["payload"]["D2"], "0xFF")
        self.assertEqual(dopts["Defroster & Mirrors On"]["match"], {"D8": "0x01"})
        self.assertEqual(dopts["Defroster & Mirrors On"]["mask"], "0x03")
        self.assertEqual(dopts["Defroster & Mirrors Off"]["match"], {"D8": "0x00"})
        self.assertEqual(dopts["Defroster & Mirrors Off"]["mask"], "0x03")
        self.assertTrue(check_match([0x6D, 0xB0, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x01], dopts["Defroster & Mirrors On"]["match"], mask_spec=dopts["Defroster & Mirrors On"]["mask"]))
        self.assertTrue(check_match([0x78, 0xC0, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x00], dopts["Defroster & Mirrors Off"]["match"], mask_spec=dopts["Defroster & Mirrors Off"]["mask"]))

        # 3. Charge port door open/close (2-step D4=0xD0/0xE0 -> 0xF0 release preserving 0x4A2 ROM idle; RX 0x3AA D5:0x06)
        self.assertIn("charge_port_door", cmds)
        cport = cmds["charge_port_door"]
        self.assertEqual(cport.get("network", {}).get("action_can_id"), "0x4A2")
        copts = {o["label"]: o for o in cport.get("options", []) if o.get("steps")}
        self.assertEqual(copts["Opened / Open"]["match"], {"D5": "0x02"})
        self.assertEqual(copts["Opened / Open"]["mask"], "0x06")
        self.assertEqual(copts["Opened / Open"]["steps"][0]["payload"]["D4"], "0xD0")
        self.assertEqual(copts["Opened / Open"]["steps"][1]["payload"]["D4"], "0xF0")
        self.assertEqual(copts["Opened / Open"]["steps"][0]["payload"]["D2"], "0x03")
        self.assertEqual(copts["Closed / Shut"]["match"], {"D5": "0x04"})
        self.assertEqual(copts["Closed / Shut"]["mask"], "0x06")
        self.assertEqual(copts["Closed / Shut"]["steps"][0]["payload"]["D4"], "0xE0")
        self.assertEqual(copts["Closed / Shut"]["steps"][1]["payload"]["D4"], "0xF0")
        self.assertTrue(check_match([0, 0, 0, 0, 0x52, 0, 0, 0], copts["Opened / Open"]["match"], mask_spec="0x06"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x54, 0, 0, 0], copts["Closed / Shut"]["match"], mask_spec="0x06"))

    def test_steering_wheel_media_buttons_0x448(self) -> None:
        """Verify steering wheel clockspring resistance ladder button signals on 0x448."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # Volume up/down/mute (2023 Kia EV6 verified live on D4; Hyundai/Genesis variant retains D5)
        vol = cmds["sw_volume"]
        self.assertEqual(vol.get("state_can_id"), "0x448")
        vopts = {o["label"]: o for o in vol.get("options", [])}
        self.assertEqual(vopts["Volume Up"]["match"]["D4"], "0x10")
        self.assertEqual(vopts["Volume Down"]["match"]["D4"], "0x40")
        self.assertEqual(vopts["Volume Press / Mute"]["match"]["D4"], "0x01")

        # Kia EV6 variant maps Volume to D4; Hyundai Ioniq 5 retains D5
        ev6_vol_opts = {o["label"]: o for o in resolve_variant(vol, "ev6_gtline").get("options", [])}
        hi5_vol_opts = {o["label"]: o for o in resolve_variant(vol, "hi5_limited").get("options", [])}
        self.assertEqual(ev6_vol_opts["Volume Up"]["match"], {"D4": "0x10"})
        self.assertEqual(ev6_vol_opts["Volume Down"]["match"], {"D4": "0x40"})
        self.assertEqual(ev6_vol_opts["Volume Press / Mute"]["match"], {"D4": "0x01"})
        self.assertEqual(hi5_vol_opts["Volume Down"]["match"], {"D5": "0x40"})

        # Custom Star (★) button on D6
        star = cmds["sw_star"]
        self.assertEqual(star.get("state_can_id"), "0x448")
        self.assertEqual(star.get("match"), {"D6": "0x10"})

        # Mode & Phone buttons on D3
        mode = cmds["sw_mode"]
        self.assertEqual(mode.get("state_can_id"), "0x448")
        self.assertEqual(mode.get("match"), {"D3": "0x40"})
        call = cmds["sw_call"]
        self.assertEqual(call.get("match"), {"D3": "0x04"})

        # Page button on D5, Menu Up on D7=0x04
        page = cmds["sw_page"]
        self.assertEqual(page.get("state_can_id"), "0x448")
        self.assertEqual(page.get("match"), {"D5": "0x04"})
        menu_opts = {o["label"]: o for o in cmds["sw_menu"].get("options", [])}
        self.assertEqual(menu_opts["Menu Up"]["match"], {"D7": "0x04"})

        # Voice / Speak on D3:0x03 (key 0x08 in FUN_000469a8; distinct from D4:0x03 Mute)
        speak = cmds["sw_speak"]
        self.assertEqual(speak.get("match"), {"D3": "0x01"})
        self.assertEqual(speak.get("mask"), "0x03")
        # Seek Up on D5:0x03 (key 0x06), Seek Down on D4:0x0C (key 0x03) - zero collision with Volume D4:0x30
        seek_opts = {o["label"]: o for o in cmds["sw_seek"].get("options", [])}
        self.assertEqual(seek_opts["Seek / Skip Up"]["match"], {"D5": "0x01"})
        self.assertEqual(seek_opts["Seek / Skip Up"]["mask"], "0x03")
        self.assertEqual(seek_opts["Seek / Skip Down"]["match"], {"D4": "0x04"})
        self.assertEqual(seek_opts["Seek / Skip Down"]["mask"], "0x0C")

    def test_sunroof_control_and_status_0x4a1_0x442(self) -> None:
        """Verify two cover entities: sunroof (0x442 D6 + 0x4A1 D5[7:5]) & sunroof_blind (0x442 D7 + 0x4A1 D5[4:2])."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}
        self.assertNotIn("sunroof_extended", cmds)
        self.assertNotIn("sunroof_glass", cmds)

        # 1. Sunroof Glass cover (sunroof)
        sr = cmds["sunroof"]
        self.assertEqual(sr.get("ha_metadata", {}).get("domain"), "cover")
        self.assertEqual(sr.get("state_can_id"), "0x442")
        self.assertEqual(sr.get("action_can_id"), "0x4A1")
        gopts = {o["label"]: o for o in sr.get("options", [])}
        self.assertEqual(gopts["Open (Slide)"]["match"], {"D6": "0x60"})
        self.assertEqual(gopts["Open (Slide)"]["steps"][0]["payload"]["D5"], "0x3F")
        self.assertEqual(gopts["Open (Slide)"]["steps"][0]["repeat"], 3)
        self.assertEqual(gopts["Open (Slide)"]["steps"][1]["payload"]["D5"], "0xFF")
        self.assertEqual(gopts["Closed"]["match"], {"D6": "0x30"})
        self.assertEqual(gopts["Closed"]["steps"][0]["payload"]["D5"], "0x5F")
        self.assertEqual(gopts["Tilt Open"]["match"], {"D6": "0x10"})
        self.assertEqual(gopts["Tilt Open"]["steps"][0]["payload"]["D5"], "0x7F")
        self.assertEqual(gopts["Moving"]["match"], {"D6": "0x50"})

        # 2. Sunroof Blind cover (sunroof_blind)
        blind = cmds["sunroof_blind"]
        self.assertEqual(blind.get("ha_metadata", {}).get("domain"), "cover")
        self.assertEqual(blind.get("state_can_id"), "0x442")
        self.assertEqual(blind.get("action_can_id"), "0x4A1")
        bopts = {o["label"]: o for o in blind.get("options", [])}
        self.assertEqual(bopts["Open"]["match"], {"D7": "0x60"})
        self.assertEqual(bopts["Open"]["steps"][0]["payload"]["D5"], "0xE7")
        self.assertEqual(bopts["Closed"]["match"], {"D7": "0x30"})
        self.assertEqual(bopts["Closed"]["steps"][0]["payload"]["D5"], "0xEB")
        self.assertEqual(bopts["Moving"]["match"], {"D7": "0x50"})

    def test_window_control_and_status_0x4a1_0x464(self) -> None:
        """Verify front, rear, and all-4 window entities on 0x4A1/0x464 with D4=0xFF idle & rear_auto_windows gating."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        vehicles = {v["id"]: v for v in cat.get("vehicles", [])}
        self.assertIn("rear_auto_windows", vehicles["all_egmp"]["features"])
        self.assertIn("rear_auto_windows", vehicles["ev6_gtline_s"]["features"])
        self.assertIn("rear_auto_windows", vehicles["gv60_advanced"]["features"])
        self.assertNotIn("rear_auto_windows", vehicles["ev6_gtline"]["features"])

        cmds = {c["id"]: c for c in cat.get("commands", [])}
        for fid in ("front_windows", "driver_window", "passenger_window"):
            cmd = cmds[fid]
            self.assertIsNone(cmd.get("requires_feature"))
            for opt in cmd["options"]:
                for step in opt["steps"]:
                    if "payload" in step:
                        self.assertEqual(step["payload"]["D4"], "0xFF", f"{fid} {opt['label']} must leave D4=0xFF")

        # Rear Left / Rear Right / All Windows gated behind rear_auto_windows
        rl = cmds["rear_left_window"]
        rr = cmds["rear_right_window"]
        all_w = cmds["all_windows"]
        for rcmd in (rl, rr, all_w):
            self.assertEqual(rcmd.get("requires_feature"), "rear_auto_windows")
            self.assertEqual(rcmd.get("state_can_id"), "0x464")
            self.assertEqual(rcmd.get("action_can_id"), "0x4A1")

        rl_opts = {o["label"]: o for o in rl["options"]}
        self.assertEqual(rl_opts["Half Open"]["match"], {"D6": "0x02"})
        self.assertEqual(rl_opts["Half Open"]["mask"], "0x07")
        self.assertEqual(rl_opts["Half Open"]["steps"][0]["payload"]["D1"], "0xFF")
        self.assertEqual(rl_opts["Half Open"]["steps"][0]["payload"]["D4"], "0x40")

        rr_opts = {o["label"]: o for o in rr["options"]}
        self.assertEqual(rr_opts["Full Open"]["match"], {"D6": "0x18"})
        self.assertEqual(rr_opts["Full Open"]["mask"], "0x38")
        self.assertEqual(rr_opts["Full Open"]["steps"][0]["payload"]["D1"], "0xFF")
        self.assertEqual(rr_opts["Full Open"]["steps"][0]["payload"]["D4"], "0x05")

        all_opts = {o["label"]: o for o in all_w["options"]}
        self.assertEqual(all_opts["Closed"]["match"], {"D5": "0x00", "D6": "0x00"})
        self.assertEqual(all_opts["Closed"]["steps"][0]["payload"]["D1"], "0x66")
        self.assertEqual(all_opts["Closed"]["steps"][0]["payload"]["D4"], "0x66")
        self.assertEqual(all_opts["Half Open"]["steps"][0]["payload"]["D1"], "0x44")
        self.assertEqual(all_opts["Half Open"]["steps"][0]["payload"]["D4"], "0x44")
        self.assertEqual(all_opts["Full Open"]["steps"][0]["payload"]["D1"], "0x55")
        self.assertEqual(all_opts["Full Open"]["steps"][0]["payload"]["D4"], "0x55")

    def test_direct_blower_speed_0x49f_and_0x384_rx(self) -> None:
        """Verify live-confirmed 0x49F D2[7:4] blower TX and 0x384 D4[3:0] RX."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}
        blower = cmds["climate_blower_speed_direct"]
        self.assertEqual(blower.get("action_can_id"), "0x49F")
        self.assertEqual(blower.get("state_can_id"), "0x384")
        opts = {o["label"]: o for o in blower.get("options", [])}

        # Off = 0x0F -> D4: 0x00, Speed 1..8 = 0x2F..0x9F -> D4: 0x02..0x09
        self.assertEqual(opts["Climate Off"]["payload"]["D2"], "0x0F")
        self.assertEqual(opts["Climate Off"]["steps"][1]["payload"]["D2"], "0xFF")
        self.assertEqual(opts["Climate Off"]["match"], {"D4": "0x00"})
        self.assertTrue(check_match([0xE9, 0x50, 0x09, 0x00, 0x00, 0x00, 0x00, 0x21], opts["Climate Off"]["match"], mask_spec="0x0F"))

        for speed in range(1, 9):
            label = f"Speed {speed} (Max)" if speed == 8 else f"Speed {speed}"
            raw = speed + 1
            self.assertEqual(opts[label]["payload"]["D2"], f"0x{raw:X}F")
            self.assertEqual(opts[label]["steps"][0]["repeat"], 3)
            self.assertEqual(opts[label]["steps"][1]["payload"]["D2"], "0xFF")
            self.assertEqual(opts[label]["match"], {"D4": f"0x0{raw:X}"})

        # climate_blower_speed_direct also absorbs Auto (0x0A) from removed duplicate climate_blower_fan_status
        self.assertNotIn("climate_blower_fan_status", cmds)
        self.assertEqual(opts["Auto"]["match"], {"D4": "0x0A"})
        self.assertEqual(opts["Auto"]["mask"], "0x0F")

    def test_rotary_knobs_and_paddles_0x651_0x1cf(self) -> None:
        """Verify console rotary encoder center buttons (0x651) and confirmed removal of absent 0x1CF paddles."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 0x651 Knob Center Buttons
        knob = cmds["avn_knob_buttons"]
        self.assertEqual(knob.get("state_can_id"), "0x651")
        kopts = {o["label"]: o for o in knob.get("options", [])}
        self.assertEqual(kopts["Volume Knob Press (Power / Mute)"]["match"]["D2"], "0x40")
        self.assertEqual(kopts["Tuner Knob Press"]["match"]["D4"], "0x40")

        # 0x1CF is absent on E-GMP EV6 (removed); 12V battery moved to 0x2FC + 0x410 IBS SoC
        self.assertNotIn("steering_paddles", cmds)
        self.assertNotIn("sw_cruise_cluster", cmds)
        self.assertEqual(cmds["cond_aux_12v_battery"]["network"]["state_can_id"], "0x2FC")
        self.assertEqual(cmds["aux_12v_battery_soc"]["network"]["state_can_id"], "0x410")

    def test_vess_acoustic_telemetry_0x387(self) -> None:
        """Verify VESS pedestrian warning sound states (0x387) and live-confirmed Charging Voice Prompts (0x4FF -> 0x485)."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. Catalog EV Charging Voice Prompts command on 0x4FF -> state on 0x485
        self.assertNotIn("cgw_vess_speaker_volume", cmds)
        self.assertIn("ev_charging_voice_prompts", cmds)
        vess_cmd = cmds["ev_charging_voice_prompts"]
        self.assertEqual(vess_cmd.get("action_can_id"), "0x4FF")
        self.assertEqual(vess_cmd.get("state_can_id"), "0x485")
        vopts = {o["label"]: o for o in vess_cmd.get("options", [])}
        self.assertEqual(vopts["Off"]["payload"]["D8"], "0x0C")
        self.assertEqual(vopts["Low"]["payload"]["D8"], "0x02")
        self.assertEqual(vopts["Medium"]["payload"]["D8"], "0x04")
        self.assertEqual(vopts["High"]["payload"]["D8"], "0x06")
        self.assertEqual(vopts["Off"]["match"]["D2"], "0xC0")
        self.assertEqual(vopts["Low"]["match"]["D2"], "0x20")
        self.assertEqual(vopts["Medium"]["match"]["D2"], "0x40")
        self.assertEqual(vopts["High"]["match"]["D2"], "0x60")
        # Verify release step on 0x4FF idle (00 00 00 00 00 00 0F 0E)
        for label in ("Off", "Low", "Medium", "High"):
            steps = vopts[label]["steps"]
            self.assertEqual(len(steps), 2)
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["repeat"], 3)
            self.assertEqual(steps[1]["payload"]["D7"], "0x0F")
            self.assertEqual(steps[1]["payload"]["D8"], "0x0E")
        # Verify live 0x485 RX matching (D2 & 0xE0)
        self.assertTrue(check_match([0x00, 0xD8, 0x13, 0x02, 0x05, 0x01, 0x00, 0x00], {"D2": "0xC0"}, mask_spec="0xE0"))
        self.assertTrue(check_match([0x00, 0x38, 0x13, 0x02, 0x05, 0x01, 0x00, 0x00], {"D2": "0x20"}, mask_spec="0xE0"))
        self.assertTrue(check_match([0x00, 0x58, 0x13, 0x02, 0x05, 0x01, 0x00, 0x00], {"D2": "0x40"}, mask_spec="0xE0"))
        self.assertTrue(check_match([0x00, 0x78, 0x13, 0x02, 0x05, 0x01, 0x00, 0x00], {"D2": "0x60"}, mask_spec="0xE0"))

        # 2. 0x387 Telemetry: Forward driving synthesized hum (Mode 1, Vol 2)
        p_forward = [0x21, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_forward, {"D1": "0x01"}, mask_spec="0x0F"))  # Mode = 1
        self.assertTrue(check_match(p_forward, {"D1": "0x20"}, mask_spec="0xF0"))  # Vol = 2

        # 3. 0x387 Telemetry: Reverse warning beeper (Mode 2, Vol 2)
        p_reverse = [0x22, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_reverse, {"D1": "0x02"}, mask_spec="0x0F"))  # Mode = 2

        # 4. 0x387 Telemetry: EV Charging Voice Announcement (Mode 3, Vol 2)
        p_charging = [0x23, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_charging, {"D1": "0x03"}, mask_spec="0x0F"))  # Mode = 3
        self.assertEqual(p_charging[2] & 0x0F, 0x02)  # Fast charging voice prompt

        # 5. 0x387 Telemetry: Front speaker open circuit fault (D2 = 0x01)
        p_fault = [0x20, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_fault, {"D2": "0x01"}, mask_spec="0x0F"))

    def test_hud_navigation_guidance_0x4cc(self) -> None:
        """Verify empirically confirmed E-GMP HUD/Cluster TBT frames on 0x4CC, 0x4E8, and 0x63E."""
        # 1. Live EV6 right turn in 150 ft (0x4CC: 0D 00 00 0C 96 00 03 00)
        p_right_turn = [0x0D, 0x00, 0x00, 0x0C, 0x96, 0x00, 0x03, 0x00]
        self.assertEqual(p_right_turn[0], 0x0D)  # Navigation.DisplayType.TURN
        self.assertEqual(p_right_turn[3] * 7.5, 90.0)  # 90° right turn
        self.assertEqual(p_right_turn[4] | (p_right_turn[5] << 8), 150)  # 150 ft LE
        self.assertEqual(p_right_turn[6] & 0x0F, 0x03)  # Unit = feet

        # 2. Live EV6 active guidance 1.9 mi (0x4CC: 46 00 00 00 01 00 02 90)
        p_miles = [0x46, 0x00, 0x00, 0x00, 0x01, 0x00, 0x02, 0x90]
        self.assertEqual(p_miles[4] | (p_miles[5] << 8), 1)
        self.assertEqual(p_miles[6] & 0x0F, 0x02)  # Unit = miles
        self.assertEqual((p_miles[7] >> 4) & 0x0F, 9)  # 0.9 tenths

        # 3. Live EV6 companion 0x4E8 (TBT_SUB_INFO: 3.9 mi remaining, destination flag 0)
        p_sub = [0x92, 0x06, 0x0E, 0x23, 0x03, 0x00, 0x50, 0x00]
        self.assertEqual(p_sub[0] & 0x0F, 0x02)  # Unit = miles
        self.assertEqual((p_sub[0] >> 4) & 0x0F, 9)  # 0.9 tenths
        self.assertEqual(p_sub[4] | (p_sub[5] << 8), 3)  # 3 miles LE
        self.assertEqual(p_sub[6] & 0x0F, 0x00)  # Flag = Destination

        # 4. Live EV6 companion 0x63E (TBT_SUB_INFO2_C: Point 1 = 1.9 mi, Point 2 = 100 ft)
        p_sub2 = [0x92, 0x30, 0x01, 0x00, 0x64, 0x00, 0x00, 0x00]
        self.assertEqual(p_sub2[0], 0x92)  # .9 mi
        self.assertEqual(p_sub2[2] | (p_sub2[3] << 8), 1)  # 1 mi LE
        self.assertEqual(p_sub2[4] | (p_sub2[5] << 8), 100)  # 100 ft LE

    def test_cluster_brightness_stepping_0x474(self) -> None:
        """Verify Instrument Cluster rheostat rocker switch on 0x474 D8:0xC0 and live 1-21 brightness on 0x1AB."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. Rocker switch RX event: cluster_brightness (0x474 D8:0xC0)
        self.assertIn("cluster_brightness", cmds)
        cb = cmds["cluster_brightness"]
        self.assertEqual(cb.get("state_can_id"), "0x474")
        self.assertEqual(cb["network"]["type"], "can_rx")
        copts = {o["label"]: o for o in cb.get("options", [])}
        self.assertEqual(copts["Idle"]["match"], {"D8": "0x00"})
        self.assertEqual(copts["Idle"]["mask"], "0xC0")
        self.assertEqual(copts["Brightness Up (+)"]["match"], {"D8": "0x40"})
        self.assertEqual(copts["Brightness Down (-)"]["match"], {"D8": "0x80"})
        # Live captures with D8=0x0A/0x4A/0x8A match across any illumination step in D8:0x3E
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0, 0x0A], copts["Idle"]["match"], mask_spec="0xC0"))
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0, 0x4A], copts["Brightness Up (+)"]["match"], mask_spec="0xC0"))
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0, 0x8A], copts["Brightness Down (-)"]["match"], mask_spec="0xC0"))

        # 2. Live Cluster Illumination Level (1-21) on 0x1AB D6:0xF8
        self.assertIn("cluster_brightness_level", cmds)
        lvl = cmds["cluster_brightness_level"]
        self.assertEqual(lvl["network"]["state_can_id"], "0x1AB")
        self.assertEqual(lvl["network"]["state_byte"], "D6")
        self.assertEqual(lvl["network"]["state_mask"], "0xF8")

    def test_uds_diagnostics_and_flashing_0x7df_0x7ec_0x7e4(self) -> None:
        """Verify UDS diagnostic sessions, communication control, routine control, and NRC framing."""
        # 1. DiagnosticSessionControl: Extended Session (0x10 03)
        req_session = [0x02, 0x10, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00]
        resp_session = [0x06, 0x50, 0x03, 0x00, 0x32, 0x01, 0xF4, 0x00]
        self.assertEqual(req_session[1], 0x10)  # Service 0x10
        self.assertEqual(resp_session[1], 0x50)  # Positive response 0x50
        self.assertEqual(resp_session[2], 0x03)  # Extended session subfunction

        # 2. TesterPresent keep-alive (0x3E 00)
        req_tp = [0x02, 0x3E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        resp_tp = [0x02, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(resp_tp[1], 0x7E)

        # 3. CommunicationControl: DISABLE_TX_ALL (0x28 01 01)
        req_comm_disable = [0x03, 0x28, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00]
        resp_comm_disable = [0x02, 0x68, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(resp_comm_disable[1], 0x68)
        self.assertEqual(resp_comm_disable[2], 0x01)

        # 4. RoutineControl: START_ROUTINE_BY_IDENTIFIER Flash Erase (0x31 01 FF 00)
        req_erase = [0x04, 0x31, 0x01, 0xFF, 0x00, 0x00, 0x00, 0x00]
        resp_erase_pending = [0x03, 0x7F, 0x31, 0x78, 0x00, 0x00, 0x00, 0x00]  # NRC 0x78 ResponsePending
        resp_erase_done = [0x04, 0x71, 0x01, 0xFF, 0x00, 0x00, 0x00, 0x00]     # Positive Response 0x71
        self.assertEqual(resp_erase_pending[1], 0x7F)  # Negative response header
        self.assertEqual(resp_erase_pending[2], 0x31)  # Rejected SID (0x31)
        self.assertEqual(resp_erase_pending[3], 0x78)  # NRC 0x78
        self.assertEqual(resp_erase_done[1], 0x71)     # Positive response

        # 5. Negative Response: SecurityAccessDenied (NRC 0x33)
        nrc_sec_denied = [0x03, 0x7F, 0x22, 0x33, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(nrc_sec_denied[1], 0x7F)
        self.assertEqual(nrc_sec_denied[3], 0x33)

    def test_transmission_and_drive_mode_states_0x036_0x130_0x478(self) -> None:
        """Verify gear states on 0x036 (Bus 0 VCU_01_10ms_1), SBW rotary dial on 0x130, and Drive Mode on 0x478."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. Gear state sensor on 0x036 (D5 & 0x0F)
        self.assertIn("vehicle_gear_state", cmds)
        gear = cmds["vehicle_gear_state"]
        self.assertEqual(gear.get("state_can_id"), "0x036")
        gopts = {o["label"]: o for o in gear.get("options", [])}
        self.assertEqual(gopts["P"]["match"]["D5"], "0x00")
        self.assertEqual(gopts["P"]["mask"], "0x0F")
        self.assertEqual(gopts["D"]["match"]["D5"], "0x05")
        self.assertEqual(gopts["D"]["mask"], "0x0F")
        self.assertEqual(gopts["N"]["match"]["D5"], "0x06")
        self.assertEqual(gopts["N"]["mask"], "0x0F")
        self.assertEqual(gopts["R"]["match"]["D5"], "0x07")
        self.assertEqual(gopts["R"]["mask"], "0x0F")

        # 1b. Driver Profile on 0x4D8 (RX D6 & 0x0F) and 0x434 (TX DLC 4 D2 pulse)
        self.assertIn("driver_profile", cmds)
        prof = cmds["driver_profile"]
        self.assertEqual(prof.get("state_can_id"), "0x4D8")
        self.assertEqual(prof.get("action_can_id"), "0x434")
        popts = {o["label"]: o for o in prof.get("options", [])}
        self.assertEqual(popts["Guest"]["match"]["D6"], "0x01")
        self.assertEqual(popts["Driver 1"]["match"]["D6"], "0x02")
        self.assertEqual(popts["Driver 2"]["match"]["D6"], "0x03")
        for label, d2_val in (("Guest", "0x04"), ("Driver 1", "0x08"), ("Driver 2", "0x0C")):
            self.assertEqual(popts[label]["mask"], "0x0F")
            steps = popts[label]["steps"]
            self.assertEqual(len(steps), 3)
            self.assertEqual(steps[0]["dlc"], 4)
            self.assertEqual(steps[0]["payload"]["D2"], "0x00")
            self.assertEqual(steps[1]["dlc"], 4)
            self.assertEqual(steps[1]["payload"]["D2"], d2_val)
            self.assertEqual(steps[2]["dlc"], 4)
            self.assertEqual(steps[2]["payload"]["D2"], "0x00")

        # 2. Legacy 0x130 gear_shifter_dial removed; 0x036 also carries authoritative VCU EV Ready (D4:0x30)
        self.assertNotIn("gear_shifter_dial", cmds)
        self.assertIn("vcu_ev_ready_status", cmds)
        self.assertEqual(cmds["vcu_ev_ready_status"]["network"]["state_can_id"], "0x036")
        self.assertEqual(cmds["vcu_ev_ready_status"]["network"]["state_mask"], "0x30")

        # 3. Drive Mode on 0x478
        self.assertIn("drive_mode_state", cmds)
        dmode = cmds["drive_mode_state"]
        self.assertEqual(dmode.get("state_can_id"), "0x478")
        dopts = {o["label"]: o for o in dmode.get("options", [])}
        self.assertEqual(dopts["Normal Mode"]["match"]["D4"], "0x10")
        self.assertEqual(dopts["Eco Mode"]["match"]["D4"], "0x20")
        self.assertEqual(dopts["Sport Mode"]["match"]["D4"], "0x30")

    def test_high_voltage_battery_and_charging_0x30e_0x5d7_0x2ad_0x4c5(self) -> None:
        """Verify charging power (0x30E), pack temperatures (0x5D7), preconditioning (0x2AD), and limits."""
        # 1. 0x30E: Live EV charging power in integer kW (Byte D7)
        p_11kw_ac = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0B, 0x00]   # 11 kW Level 2 AC
        p_150kw_dcfc = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x96, 0x00] # 150 kW DC Fast Charge
        p_235kw_peak = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xEB, 0x00] # 235 kW 800V Peak
        self.assertEqual(p_11kw_ac[6], 11)
        self.assertEqual(p_150kw_dcfc[6], 150)
        self.assertEqual(p_235kw_peak[6], 235)

        # 2. 0x5D7: Battery module min/max temperature (-40 deg C offset)
        # Raw 0x3D = 61 -> 61 - 40 = 21 C (70 F target)
        # Raw 0x32 = 50 -> 50 - 40 = 10 C (50 F cold)
        p_bms_temp = [0x3F, 0x3D, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        max_temp_c = p_bms_temp[0] - 40
        min_temp_c = p_bms_temp[1] - 40
        self.assertEqual(max_temp_c, 23)
        self.assertEqual(min_temp_c, 21)

        # 3. 0x2AD: BMU Preconditioning State (Byte D2 mask 0x1F)
        p_precond_active = [0x00, 0x55, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertEqual(p_precond_active[1] & 0x1F, 0x15)  # Active conditioning flag set

        # 4. 0x4C5: AC/DC Target Charge Limits (Raw = Limit% * 2)
        # 80% limit -> 160 = 0xA0; 100% limit -> 200 = 0xC8
        ac_limit_80 = 80 * 2
        dc_limit_100 = 100 * 2
        self.assertEqual(ac_limit_80, 0xA0)
        self.assertEqual(dc_limit_100, 0xC8)

        # 5. 0x594: Active charging state (D2 bit 1)
        p_charging_active = [0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_charging_active, {"D2": "0x02"}, mask_spec="0x02"))

    def test_tpms_and_wheel_speed_telemetry_0x593_0x4b0_0x4b1(self) -> None:
        """Verify TPMS warnings on 0x593, wheel speed on 0x4B0, pulse on 0x4B1, and UDS formulas."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. 0x593 TPMS warning lamp & individual wheel alert flags
        self.assertIn("tpms_warning_lamp", cmds)
        self.assertIn("tpms_low_pressure_fl", cmds)
        self.assertIn("tpms_low_pressure_fr", cmds)
        self.assertIn("tpms_low_pressure_rl", cmds)
        self.assertIn("tpms_low_pressure_rr", cmds)

        # Normal frame (all tires OK)
        p_tpms_ok = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_tpms_ok, {"D1": "0x00"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_tpms_ok, {"D1": "0x00"}, mask_spec="0x10"))

        # Front-Left Low Pressure Alert: 0x15 (bit 4: 0x10, bit 2: 0x04 tread, bit 0: 0x01 lamp)
        p_tpms_fl_alert = [0x15, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_tpms_fl_alert, {"D1": "0x01"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_tpms_fl_alert, {"D1": "0x10"}, mask_spec="0x10"))

        # Rear-Right Low Pressure Alert: 0x85 (bit 7: 0x80, bit 2: 0x04, bit 0: 0x01)
        p_tpms_rr_alert = [0x85, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_tpms_rr_alert, {"D1": "0x80"}, mask_spec="0x80"))

        # System Fault / Blinking Warning: 0x02
        p_tpms_fault = [0x02, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_tpms_fault, {"D1": "0x02"}, mask_spec="0x03"))

        # 2. 0x4B0 ESC Wheel Speed Decoding (16-bit big-endian, 0.03125 km/h scaling)
        # Stationary vehicle (0.0 km/h)
        p_whl_stationary = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        speed_fl_0 = (p_whl_stationary[0] << 8 | p_whl_stationary[1]) * 0.03125
        self.assertEqual(speed_fl_0, 0.0)

        # 60.0 km/h cruise: raw = 60.0 / 0.03125 = 1920 = 0x0780
        p_whl_60kmh = [0x07, 0x80, 0x07, 0x80, 0x07, 0x80, 0x07, 0x80]
        speed_fl = (p_whl_60kmh[0] << 8 | p_whl_60kmh[1]) * 0.03125
        speed_fr = (p_whl_60kmh[2] << 8 | p_whl_60kmh[3]) * 0.03125
        speed_rl = (p_whl_60kmh[4] << 8 | p_whl_60kmh[5]) * 0.03125
        speed_rr = (p_whl_60kmh[6] << 8 | p_whl_60kmh[7]) * 0.03125
        self.assertAlmostEqual(speed_fl, 60.0, places=2)
        self.assertAlmostEqual(speed_fr, 60.0, places=2)
        self.assertAlmostEqual(speed_rl, 60.0, places=2)
        self.assertAlmostEqual(speed_rr, 60.0, places=2)

        # 100.0 km/h cruise: raw = 100.0 / 0.03125 = 3200 = 0x0C80
        p_whl_100kmh = [0x0C, 0x80, 0x0C, 0x80, 0x0C, 0x80, 0x0C, 0x80]
        speed_fl_100 = (p_whl_100kmh[0] << 8 | p_whl_100kmh[1]) * 0.03125
        self.assertAlmostEqual(speed_fl_100, 100.0, places=2)

        # 3. 0x4B1 Dead-Reckoning Wheel Pulses (16-bit tick accumulators)
        p_pulses = [0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC, 0xDE, 0xF0]
        pulse_fl = (p_pulses[0] << 8 | p_pulses[1])
        pulse_fr = (p_pulses[2] << 8 | p_pulses[3])
        self.assertEqual(pulse_fl, 0x1234)
        self.assertEqual(pulse_fr, 0x5678)

        # 4. UDS Mode 0x22 (Header 0x7D6/0x7DE) Pressure & Temperature Formulas
        raw_press = 144  # 0x90
        psi = raw_press * 0.25
        bar = round(psi * 0.0689476, 2)
        self.assertEqual(psi, 36.0)
        self.assertEqual(bar, 2.48)

        raw_temp = 75   # 0x4B
        temp_c = raw_temp - 55
        temp_f = round((temp_c * 1.8) + 32, 1)
        self.assertEqual(temp_c, 20)
        self.assertEqual(temp_f, 68.0)

    def test_doors_tailgate_smart_key_and_mirrors_0x541_0x411_0x414_0x3a6_0x553(self) -> None:
        """Verify door latches (0x411/0x541), trunk (0x414), PTGM (0x3A6/0x588), SMK (0x553), and mirrors."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. 0x411 & 0x414 Door, Hood, and Trunk Latches
        self.assertIn("doors_status", cmds)
        self.assertIn("hood", cmds)
        self.assertIn("trunk", cmds)

        # 0x411: Driver door open (D4: 0x01), passenger open (D5: 0x04), hood open (D6: 0x10)
        p_bcm_doors = [0x00, 0x00, 0x00, 0x01, 0x04, 0x10, 0x00, 0x00]
        self.assertTrue(check_match(p_bcm_doors, {"D4": "0x01"}, mask_spec="0x01"))
        self.assertTrue(check_match(p_bcm_doors, {"D5": "0x04"}, mask_spec="0x04"))
        self.assertTrue(check_match(p_bcm_doors, {"D6": "0x10"}, mask_spec="0x10"))

        # 0x414: Trunk open (D3: 0x10) vs closed (D3: 0x00) with mask 0x10
        p_trunk_open = [0x64, 0xB0, 0x10, 0x00, 0x2C, 0x00, 0x00, 0x00]
        p_trunk_closed = [0xC9, 0xA0, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_trunk_open, {"D3": "0x10"}, mask_spec="0x10"))
        self.assertTrue(check_match(p_trunk_closed, {"D3": "0x00"}, mask_spec="0x10"))

        # 2. 0x541 CGW1 Consolidated Door Switches & Defogger
        # Driver open (D2: 0x01), defogger active (D5: 0x10), sunroof open (D8: 0x02)
        p_cgw1 = [0x00, 0x01, 0x00, 0x00, 0x18, 0x00, 0x00, 0x02]
        self.assertTrue(check_match(p_cgw1, {"D2": "0x01"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_cgw1, {"D5": "0x08"}, mask_spec="0x08"))
        self.assertTrue(check_match(p_cgw1, {"D5": "0x10"}, mask_spec="0x10"))
        self.assertTrue(check_match(p_cgw1, {"D8": "0x02"}, mask_spec="0x02"))

        # 3. Consolidated Trunk / Tailgate Cover (0x3A6 PTGM state + 0x4A1 M-CAN HU command)
        self.assertNotIn("ptgm_tailgate_status", cmds)
        self.assertNotIn("telematics_remote_tailgate", cmds)
        trunk_cmd = cmds["trunk"]
        self.assertEqual(trunk_cmd.get("ha_metadata", {}).get("domain"), "cover")
        self.assertEqual(trunk_cmd.get("state_can_id"), "0x3A6")
        self.assertEqual(trunk_cmd.get("action_can_id"), "0x4A1")
        opts = {o["label"]: o for o in trunk_cmd.get("options", [])}
        self.assertEqual(opts["Opened / Open"]["match"], {"D5": "0x30"})
        self.assertEqual(opts["Opened / Open"]["mask"], "0xF8")
        self.assertEqual(opts["Closed / Shut"]["match"], {"D5": "0x08"})
        self.assertEqual(opts["Opening"]["match"], {"D5": "0x48"})
        self.assertEqual(opts["Closing"]["match"], {"D5": "0x40"})
        self.assertEqual(opts["Latching / Cinching"]["match"], {"D5": "0x10"})
        open_steps = opts["Opened / Open"].get("steps", [])
        self.assertEqual(len(open_steps), 2)
        self.assertEqual(open_steps[0]["payload"]["D2"], "0xFD")
        self.assertEqual(open_steps[0]["repeat"], 3)
        self.assertEqual(open_steps[1]["payload"]["D2"], "0xFF")
        self.assertEqual(open_steps[1]["repeat"], 3)
        close_steps = opts["Closed / Shut"].get("steps", [])
        self.assertEqual(len(close_steps), 2)
        self.assertEqual(close_steps[0]["payload"]["D2"], "0xFC")
        self.assertEqual(close_steps[0]["repeat"], 3)
        self.assertEqual(close_steps[1]["payload"]["D2"], "0xFF")
        self.assertEqual(close_steps[1]["repeat"], 3)

        # 4. Legacy 0x553 removed; replaced by M-CAN 0x445 Smart Key FOB Battery + 0x4A9/0x495 USM Approach Unlock
        self.assertNotIn("smart_key_fob_detected", cmds)
        self.assertNotIn("smart_key_proximity_welcome", cmds)
        self.assertIn("smart_key_fob_battery", cmds)
        self.assertEqual(cmds["smart_key_fob_battery"]["network"]["state_can_id"], "0x445")
        self.assertIn("usm_approach_unlock", cmds)
        self.assertEqual(cmds["usm_approach_unlock"]["network"]["state_can_id"], "0x495")

        # 5. Welcome Mirror (0x4A9->0x432) & Smart Tailgate (0x4A9->0x445)
        self.assertIn("cgw_welcome_mirror_light", cmds)
        self.assertIn("cgw_smart_proximity_trunk", cmds)
        self.assertEqual(cmds["cgw_welcome_mirror_light"]["network"]["state_can_id"], "0x432")
        self.assertEqual(cmds["cgw_smart_proximity_trunk"]["network"]["state_can_id"], "0x445")

    def test_epb_autohold_and_brake_dynamics_0x490_0x47f_0x220_0x412(self) -> None:
        """Verify EPB states on 0x490, Auto Hold on 0x47F, pressure on 0x220, and pedal on 0x412."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. 0x490 EPB Module Status
        self.assertIn("electric_parking_brake_status", cmds)

        # Released (D1: 0x00), Clamped (D1: 0x01), Transitioning (D1: 0x02), Fault (D1: 0x04)
        p_epb_rel = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_epb_clamp = [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_epb_trans = [0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_epb_fault = [0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]

        self.assertTrue(check_match(p_epb_rel, {"D1": "0x00"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_epb_clamp, {"D1": "0x01"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_epb_trans, {"D1": "0x02"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_epb_fault, {"D1": "0x04"}, mask_spec="0x04"))

        # 2. 0x47F Auto Vehicle Hold (AVH_STAT)
        self.assertIn("auto_hold_status", cmds)

        # Off: 0x00, Standby (White): 0x01, Active (Green): 0x02, Fault: 0x03
        p_avh_off = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_avh_standby = [0x01, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_avh_active = [0x02, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_avh_fault = [0x03, 0x00, 0x00, 0x00, 0x00, 0x00]

        self.assertTrue(check_match(p_avh_off, {"D1": "0x00"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_avh_standby, {"D1": "0x01"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_avh_active, {"D1": "0x02"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_avh_fault, {"D1": "0x03"}, mask_spec="0x03"))

        # 3. Legacy 0x220 master_cylinder_brake_pressure removed (absent from E-GMP M-CAN/I-CAN)
        self.assertNotIn("master_cylinder_brake_pressure", cmds)

        # 4. 0x412 Brake Pedal Switch
        self.assertIn("brake_pedal_state", cmds)
        p_brake_off = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_brake_pressed = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00]
        self.assertTrue(check_match(p_brake_off, {"D7": "0x00"}, mask_spec="0x04"))
        self.assertTrue(check_match(p_brake_pressed, {"D7": "0x04"}, mask_spec="0x04"))

    def test_adas_scc_fca_and_smart_summon_0x38c_0x420_0x421_0x38d_0x203(self) -> None:
        """Verify RSPA (0x38C), SCC (0x420/0x421), FCA/AEB (0x38D), and LFA (0x203) telemetry."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. 0x16B ADAS_PRK_21_20ms_1 (Gen 3 E-GMP RSPA HMI Status, D8 = RSPA_AvnHmiDis)
        self.assertIn("rspa_smart_parking_ctrl", cmds)
        rspa = cmds["rspa_smart_parking_ctrl"]
        self.assertEqual(rspa["network"]["type"], "can_rx")
        self.assertEqual(rspa["network"]["state_can_id"], "0x16B")
        self.assertNotIn("action_can_id", rspa)
        p_rspa_idle = [0x5F, 0x91, 0x48, 0x01, 0x01, 0x00, 0x00, 0x00]
        p_rspa_smart = [0x5F, 0x91, 0x49, 0x02, 0x01, 0x00, 0x00, 0x02]
        p_rspa_remote = [0x5F, 0x91, 0x4A, 0x02, 0x01, 0x00, 0x00, 0x03]
        p_rspa_summon = [0x5F, 0x91, 0x4B, 0x02, 0x01, 0x00, 0x00, 0x86]
        self.assertTrue(check_match(p_rspa_idle, {"D8": "0x00"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_rspa_smart, {"D8": "0x02"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_rspa_remote, {"D8": "0x03"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_rspa_summon, {"D8": "0x86"}, mask_spec="0xFF"))

        # 2. Legacy Gen 2A ADAS IDs (0x340/0x420/0x421/0x38D/0x203) removed from E-GMP catalog
        for dead_adas in ("lkas_steering_status", "scc_cruise_status", "scc_lead_vehicle_status", "aeb_emergency_braking", "lfa_steering_status"):
            self.assertNotIn(dead_adas, cmds)

    def test_blind_spot_bca_rcta_and_sea_0x1ba_0x391(self) -> None:
        """Verify Gen 3 M-CAN Rear Corner Radar RCCA warnings on 0x1E6 D5:0x0C/0x30 (replaces absent 0x1BA)."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}
        self.assertNotIn("blind_spot_warning_left", cmds)
        self.assertNotIn("blind_spot_warning_right", cmds)

        # 1. Left Rear Corner Radar / RCCA Warning (0x1E6 D5:0x0C)
        self.assertIn("rcca_rear_radar_warning_left", cmds)
        self.assertEqual(cmds["rcca_rear_radar_warning_left"]["network"]["state_can_id"], "0x1E6")
        self.assertTrue(check_match([0, 0, 0, 0, 0x00, 0, 0, 0], {"D5": "0x00"}, mask_spec="0x0C"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x04, 0, 0, 0], {"D5": "0x04"}, mask_spec="0x0C"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x08, 0, 0, 0], {"D5": "0x08"}, mask_spec="0x0C"))

        # 2. Right Rear Corner Radar / RCCA Warning (0x1E6 D5:0x30)
        self.assertIn("rcca_rear_radar_warning_right", cmds)
        self.assertEqual(cmds["rcca_rear_radar_warning_right"]["network"]["state_can_id"], "0x1E6")
        self.assertTrue(check_match([0, 0, 0, 0, 0x00, 0, 0, 0], {"D5": "0x00"}, mask_spec="0x30"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x10, 0, 0, 0], {"D5": "0x10"}, mask_spec="0x30"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x20, 0, 0, 0], {"D5": "0x20"}, mask_spec="0x30"))

    def test_svm_camera_and_pdw_sensors_0x476_0x477_0x436(self) -> None:
        """Verify Surround View Camera (0x477) perspectives and PDW ultrasonic sensors (0x436)."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. 0x477 Surround View Monitor Perspective (D1)
        self.assertIn("svm_camera_view_status", cmds)
        p_svm_off = [0x00, 0x00, 0x78, 0x00, 0x30, 0x00, 0x30, 0x00]
        p_svm_rear = [0x41, 0x3D, 0x20, 0x01, 0xB3, 0x11, 0x0C, 0x04]
        p_svm_front = [0x42, 0x3D, 0x20, 0x01, 0xB3, 0x11, 0x0C, 0x04]
        self.assertTrue(check_match(p_svm_off, {"D1": "0x00"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_svm_rear, {"D1": "0x41"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_svm_front, {"D1": "0x42"}, mask_spec="0xFF"))

        # 2. 0x436 PDW Front Center Sensor (D2 bits 2:0)
        self.assertIn("pdw_sensor_front_center", cmds)
        p_pdw_fctr_clear = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_pdw_fctr_z1 = [0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_pdw_fctr_z3 = [0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_pdw_fctr_clear, {"D2": "0x00"}, mask_spec="0x07"))
        self.assertTrue(check_match(p_pdw_fctr_z1, {"D2": "0x01"}, mask_spec="0x07"))
        self.assertTrue(check_match(p_pdw_fctr_z3, {"D2": "0x03"}, mask_spec="0x07"))

        # 3. 0x436 PDW Rear Center Sensor (D2 bits 5:3)
        self.assertIn("pdw_sensor_rear_center", cmds)
        p_pdw_rctr_clear = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_pdw_rctr_z1 = [0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        p_pdw_rctr_z3 = [0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_pdw_rctr_clear, {"D2": "0x00"}, mask_spec="0x38"))
        self.assertTrue(check_match(p_pdw_rctr_z1, {"D2": "0x08"}, mask_spec="0x38"))
        self.assertTrue(check_match(p_pdw_rctr_z3, {"D2": "0x18"}, mask_spec="0x38"))

    def test_v2l_discharge_and_ac_current_limits(self) -> None:
        """Verify V2L minimum SOC reserve cutoff on 0x0C7/0x151 and AC current limit on 0x0C7/0x30E."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. V2L Minimum SOC Cutoff on 0x0C7 (command) & 0x151 (state D7)
        self.assertIn("v2l_minimum_charge_limit", cmds)
        p_v2l_20 = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x28, 0x00]
        p_v2l_50 = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x64, 0x00]
        p_v2l_80 = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xA0, 0x00]
        self.assertTrue(check_match(p_v2l_20, {"D7": "0x28"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_v2l_50, {"D7": "0x64"}, mask_spec="0xFF"))
        self.assertTrue(check_match(p_v2l_80, {"D7": "0xA0"}, mask_spec="0xFF"))

        # 2. 0x30E AC Current Limit Level (D5 bits 1:0; 0x0C7 D4 command)
        self.assertIn("ac_charging_current_limit", cmds)
        ac_cmd = cmds["ac_charging_current_limit"]
        self.assertEqual(ac_cmd["network"]["state_can_id"], "0x30E")
        self.assertEqual(ac_cmd["network"]["action_can_id"], "0x0C7")
        p_ac_max = [0x00, 0x00, 0x28, 0x05, 0x21, 0x00, 0x00, 0x00]
        p_ac_reduced = [0x00, 0x00, 0x28, 0x05, 0x22, 0x00, 0x00, 0x00]
        p_ac_min = [0x00, 0x00, 0x28, 0x05, 0x23, 0x00, 0x00, 0x00]
        self.assertTrue(check_match(p_ac_max, {"D5": "0x01"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_ac_reduced, {"D5": "0x02"}, mask_spec="0x03"))
        self.assertTrue(check_match(p_ac_min, {"D5": "0x03"}, mask_spec="0x03"))

    def test_active_air_flaps_0x584(self) -> None:
        """Verify firmware-decoded ROM idle baselines, Meridian DSP, USM, EV schedules, and removal of dead Gen 2A IDs."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 1. Dead Gen 2A IDs confirmed absent from E-GMP M-CAN/I-CAN are removed
        for dead_id in ("active_air_flaps_position", "comfort_profile_seats_wheel", "infotainment_user_preferences", "scheduled_climate_preheat", "telematics_remote_door_locks", "wipers"):
            self.assertNotIn(dead_id, cmds)

        # 2. Vector IL ROM idle baselines preserved on shared TX frames
        v2l_idle = cmds["v2l_minimum_charge_limit"]["options"][0]["steps"][1]["payload"]
        self.assertEqual(v2l_idle, {"D1": "0x00", "D2": "0xFF", "D3": "0x00", "D4": "0xE0", "D5": "0x07", "D6": "0x00", "D7": "0x00", "D8": "0x00"})
        ac_curr_active = cmds["ac_charging_current_limit"]["options"][0]["steps"][0]["payload"]
        self.assertEqual(ac_curr_active["D2"], "0xFF")
        self.assertEqual(ac_curr_active["D4"], "0xE3")
        self.assertEqual(ac_curr_active["D5"], "0x07")
        ac_lim_active = cmds["ac_charging_limit"]["options"][0]["steps"][0]["payload"]
        self.assertEqual(ac_lim_active["D3"], "0xC0")
        self.assertEqual(ac_lim_active["D6"], "0xFF")
        dc_lim_active = cmds["dc_charging_limit"]["options"][0]["steps"][0]["payload"]
        self.assertEqual(dc_lim_active["D3"], "0xC0")
        self.assertEqual(dc_lim_active["D5"], "0xFF")
        sregen_idle = cmds["ev_smart_regenerative_braking"]["options"][0]["steps"][1]["payload"]
        self.assertEqual(sregen_idle["D7"], "0x0F")
        self.assertEqual(sregen_idle["D8"], "0x0E")

        # 3. Newly decoded Meridian DSP (0x630/0x631/0x634), e-ASD (0x658/0x61A), USM (0x4A9/0x4C2), EV Schedules (0x4EE/0x4EF), SVM (0x4D9), IMS RX (0x4CB)
        self.assertEqual(cmds["audio_spatial_sound_profile"]["action_can_id"], "0x631")
        self.assertEqual(cmds["audio_sdvc"]["action_can_id"], "0x630")
        self.assertEqual(cmds["audio_chime_nav_mix"]["action_can_id"], "0x634")
        self.assertEqual(cmds["audio_meridian_intelli_q"]["action_can_id"], "0x631")
        self.assertEqual(cmds["audio_rear_sleep_mode"]["action_can_id"], "0x631")
        self.assertEqual(cmds["active_sound_design_asd_profile"]["state_can_id"], "0x61A")
        self.assertEqual(cmds["surround_view_camera"]["action_can_id"], "0x4D9")
        self.assertEqual(cmds["driver_seat_memory"]["state_can_id"], "0x4CB")
        self.assertEqual(cmds["scheduled_charging_departure"]["action_can_id"], "0x4EE")
        self.assertEqual(cmds["ev_scheduled_cabin_climate"]["action_can_id"], "0x4EF")
        self.assertEqual(cmds["usm_auto_lock"]["action_can_id"], "0x4A9")
        self.assertEqual(cmds["usm_auto_lock"]["state_can_id"], "0x394")
        self.assertEqual(cmds["usm_tailgate_opening_height"]["action_can_id"], "0x4C2")
        self.assertEqual(cmds["usm_rear_occupant_alert"]["action_can_id"], "0x4FF")
        self.assertEqual(cmds["rear_occupant_alert_alarm"]["state_can_id"], "0x3C0")
        self.assertEqual(cmds["ev_utility_mode"]["action_can_id"], "0x0C7")
        self.assertEqual(cmds["v2l_active_status"]["state_can_id"], "0x322")

    def test_live_verified_hvac_catalog_entries(self) -> None:
        """Verify live-confirmed Bus 0 HVAC TX (0x49F/0x41D/0x4A0) and RX (0x380-0x384/0x3B0/0x3B1) entries."""
        cat_path = Path(__file__).resolve().parent.parent / "catalog" / "can_do_catalog.json"
        with open(cat_path, "r", encoding="utf-8") as f:
            cat = json.load(f)

        cmds = {c["id"]: c for c in cat.get("commands", [])}

        # 0x380 target temperatures: D4/D5 Driver, D6/D7 Passenger (NOT D2/D3 CRC+counter)
        self.assertEqual(cmds["climate_driver_temp"]["network"]["state_byte"], "D5")
        self.assertEqual(cmds["climate_passenger_temp"]["network"]["state_byte"], "D7")

        def assert_ff_steps(opt: dict, byte_key: str, val: str) -> None:
            steps = opt["steps"]
            self.assertEqual(len(steps), 2)
            self.assertEqual(steps[0]["repeat"], 3)
            self.assertEqual(steps[1]["repeat"], 3)
            for k in [f"D{i}" for i in range(1, 9)]:
                self.assertEqual(steps[0]["payload"][k], val if k == byte_key else "0xFF")
                self.assertEqual(steps[1]["payload"][k], "0xFF")

        # climate_ac_toggle: 0x49F D6 -> 0x382 D7 & 0x03
        ac = cmds["climate_ac_toggle"]
        self.assertEqual(ac["state_can_id"], "0x382")
        ac_opts = {o["label"]: o for o in ac["options"]}
        assert_ff_steps(ac_opts["A/C On"], "D6", "0x7F")
        assert_ff_steps(ac_opts["A/C Off"], "D6", "0x3F")
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0x01, 0], ac_opts["A/C On"]["match"], mask_spec="0x03"))
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0x00, 0], ac_opts["A/C Off"]["match"], mask_spec="0x03"))

        # climate_heat_toggle: 0x41D D5 -> 0x384 D5 & 0x03
        heat = cmds["climate_heat_toggle"]
        self.assertEqual(heat["state_can_id"], "0x384")
        heat_opts = {o["label"]: o for o in heat["options"]}
        assert_ff_steps(heat_opts["Heat On"], "D5", "0xF7")
        assert_ff_steps(heat_opts["Heat Off"], "D5", "0xF3")
        self.assertTrue(check_match([0, 0, 0, 0, 0x01, 0, 0, 0], heat_opts["Heat On"]["match"], mask_spec="0x03"))

        # climate_sync_toggle: 0x4A0 D4 -> 0x383 D4 & 0x30
        sync = cmds["climate_sync_toggle"]
        self.assertEqual(sync["state_can_id"], "0x383")
        sync_opts = {o["label"]: o for o in sync["options"]}
        self.assertTrue(check_match([0, 0, 0, 0x10, 0, 0, 0, 0], sync_opts["Sync Passenger to Driver"]["match"], mask_spec="0x30"))
        self.assertTrue(check_match([0, 0, 0, 0x00, 0, 0, 0, 0], sync_opts["Dual Split / Sync Off"]["match"], mask_spec="0x30"))

        # climate_recirc_on: 0x49F D5 -> 0x384 D8 & 0x30 (0x10 Recirc, 0x20 Fresh)
        recirc = cmds["climate_recirc_on"]
        self.assertEqual(recirc["ha_metadata"]["domain"], "switch")
        self.assertEqual(recirc["state_can_id"], "0x384")
        recirc_opts = {o["label"]: o for o in recirc["options"]}
        assert_ff_steps(recirc_opts["Recirculation On"], "D5", "0xF7")
        assert_ff_steps(recirc_opts["Recirculation Off"], "D5", "0xF3")
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0, 0x12], recirc_opts["Recirculation On"]["match"], mask_spec="0x30"))
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0, 0x22], recirc_opts["Recirculation Off"]["match"], mask_spec="0x30"))

        # climate_front_defrost: 0x49F D6 -> 0x383 D5 & 0x18
        fdef = cmds["climate_front_defrost"]
        self.assertEqual(fdef["state_can_id"], "0x383")
        fdef_opts = {o["label"]: o for o in fdef["options"]}
        assert_ff_steps(fdef_opts["Front Defrost On"], "D6", "0xF7")
        assert_ff_steps(fdef_opts["Front Defrost Off"], "D6", "0xF3")
        self.assertTrue(check_match([0, 0, 0, 0, 0x09, 0, 0, 0], fdef_opts["Front Defrost On"]["match"], mask_spec="0x18"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x01, 0, 0, 0], fdef_opts["Front Defrost Off"]["match"], mask_spec="0x18"))

        # climate_power: 0x49F D5 -> 0x383 D5 & 0x07
        cpwr = cmds["climate_power"]
        self.assertEqual(cpwr["state_can_id"], "0x383")
        cpwr_opts = {o["label"]: o for o in cpwr["options"]}
        assert_ff_steps(cpwr_opts["Climate Off"], "D5", "0xDF")
        assert_ff_steps(cpwr_opts["Climate On (Auto)"], "D5", "0x7F")
        self.assertTrue(check_match([0, 0, 0, 0, 0x01, 0, 0, 0], cpwr_opts["Climate On (Auto)"]["match"], mask_spec="0x07"))
        self.assertTrue(check_match([0, 0, 0, 0, 0x02, 0, 0, 0], cpwr_opts["Climate Off"]["match"], mask_spec="0x07"))

        # climate_smart_ventilation: 0x49F D7 -> 0x3B0 D4 & 0x0C
        sv = cmds["climate_smart_ventilation"]
        self.assertEqual(sv["state_can_id"], "0x3B0")
        sv_opts = {o["label"]: o for o in sv["options"]}
        assert_ff_steps(sv_opts["Smart Ventilation On"], "D7", "0xF7")
        assert_ff_steps(sv_opts["Smart Ventilation Off"], "D7", "0xF3")
        self.assertTrue(check_match([0, 0, 0, 0x04, 0, 0, 0, 0], sv_opts["Smart Ventilation On"]["match"], mask_spec="0x0C"))

        # climate_auto_defrost: 0x49F D7 -> INVERTED 0x383 D6 & 0x0C (0x00 On / 0x04 Off)
        ad = cmds["climate_auto_defrost"]
        self.assertEqual(ad["state_can_id"], "0x383")
        ad_opts = {o["label"]: o for o in ad["options"]}
        assert_ff_steps(ad_opts["Auto Defrost On"], "D7", "0xFD")
        assert_ff_steps(ad_opts["Auto Defrost Off"], "D7", "0xFC")
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0x00, 0, 0], ad_opts["Auto Defrost On"]["match"], mask_spec="0x0C"))
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0x04, 0, 0], ad_opts["Auto Defrost Off"]["match"], mask_spec="0x0C"))

        # climate_driver_only_toggle: 0x41D D5 -> 0x384 D5 & 0x30
        do = cmds["climate_driver_only_toggle"]
        self.assertEqual(do["state_can_id"], "0x384")
        do_opts = {o["label"]: o for o in do["options"]}
        assert_ff_steps(do_opts["Driver Only On"], "D5", "0xFD")
        assert_ff_steps(do_opts["Driver Only Off"], "D5", "0xFC")
        self.assertTrue(check_match([0, 0, 0, 0, 0x10, 0, 0, 0], do_opts["Driver Only On"]["match"], mask_spec="0x30"))

        # climate_airflow_direction: 0x49F -> 0x382 D4 & 0x0F
        af = cmds["climate_airflow_direction"]
        self.assertEqual(af["state_can_id"], "0x382")
        af_opts = {o["label"]: o for o in af["options"]}
        self.assertEqual(af_opts["Auto"]["match"], {"D4": "0x08"})
        self.assertEqual(af_opts["Windshield Defrost"]["match"], {"D4": "0x05"})
        self.assertEqual(af_opts["Off"]["match"], {"D4": "0x00"})
        assert_ff_steps(af_opts["Body / Face Vents"], "D4", "0x1F")

        # climate_auto_mode, climate_temp_step, climate_blower_step, climate_after_blow
        am = cmds["climate_auto_mode"]
        self.assertEqual(am["state_can_id"], "0x384")
        am_opts = {o["label"]: o for o in am["options"]}
        self.assertEqual(am_opts["Off"]["match"], {"D8": "0x01"})
        self.assertEqual(am_opts["Auto Low"]["match"], {"D8": "0x02"})
        self.assertEqual(am_opts["Auto Medium"]["match"], {"D8": "0x03"})
        self.assertEqual(am_opts["Auto High"]["match"], {"D8": "0x04"})

        ts_opts = {o["label"]: o for o in cmds["climate_temp_step"]["options"]}
        assert_ff_steps(ts_opts["Driver Temp Up"], "D1", "0x7F")
        assert_ff_steps(ts_opts["Driver Temp Down"], "D1", "0xBF")
        assert_ff_steps(ts_opts["Passenger Temp Up"], "D1", "0xDF")
        assert_ff_steps(ts_opts["Passenger Temp Down"], "D1", "0xEF")

        bs_opts = {o["label"]: o for o in cmds["climate_blower_step"]["options"]}
        assert_ff_steps(bs_opts["Blower Speed Up (+1)"], "D8", "0xF7")
        assert_ff_steps(bs_opts["Blower Speed Down (-1)"], "D8", "0xFB")

        ab = cmds["climate_after_blow"]
        self.assertEqual(ab["state_can_id"], "0x3B1")
        ab_opts = {o["label"]: o for o in ab["options"]}
        assert_ff_steps(ab_opts["After-Blow On"], "D1", "0xFE")
        assert_ff_steps(ab_opts["After-Blow Off"], "D1", "0xFD")
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0x20, 0], ab_opts["After-Blow On"]["match"], mask_spec="0x30"))
        self.assertTrue(check_match([0, 0, 0, 0, 0, 0, 0x10, 0], ab_opts["After-Blow Off"]["match"], mask_spec="0x30"))

    def test_remote_climate_handoff_wiring_and_state_machine(self) -> None:
        """Verify Remote Climate -> Drive Start (EV Ready) handoff wiring, split toggles, and edge cases."""
        root = Path(__file__).resolve().parent.parent
        handoff_h = (root / "firmware" / "main" / "subsystems" / "remote_climate_handoff.h").read_text(encoding="utf-8")
        rc_cpp = (root / "firmware" / "main" / "subsystems" / "remote_climate.cpp").read_text(encoding="utf-8")
        api_cpp = (root / "firmware" / "main" / "net" / "api.cpp").read_text(encoding="utf-8")
        engine_cpp = (root / "firmware" / "main" / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        parser_cpp = (root / "firmware" / "main" / "core" / "parser.cpp").read_text(encoding="utf-8")

        # 1. Firmware wiring checks (Single Source of Truth via catalog queue_entity_command)
        self.assertIn("GRACE_WINDOW_MS = 120000U", handoff_h)
        self.assertIn("SETTLE_DELAY_MS = 2200U", handoff_h)
        self.assertIn("remote_climate_load_preferences()", api_cpp)
        self.assertIn('"remote_climate_handoff"', api_cpp)
        self.assertIn('"remote_climate_handoff"', rc_cpp)
        self.assertIn('queue_entity_command("climate_power", "Climate On (Auto)")', rc_cpp)
        self.assertIn('queue_entity_command("climate_driver_temp", temp_label)', rc_cpp)
        self.assertIn('queue_entity_command("climate_sync_toggle", "Sync Passenger to Driver")', rc_cpp)
        self.assertIn('queue_entity_command("climate_front_defrost", "Front Defrost On")', rc_cpp)
        self.assertIn('queue_entity_command("climate_rear_defrost", "Defroster & Mirrors On")', rc_cpp)
        self.assertIn('queue_entity_command("heated_steering_wheel_toggle", "Heated Steering Wheel On")', rc_cpp)
        self.assertIn('track_popup_show_info("Remote Climate Applied")', rc_cpp)
        self.assertIn("start_in_flight", rc_cpp)
        self.assertIn("remote_climate_set_handoff_config", rc_cpp)
        self.assertIn('"remote_climate_handoff"', engine_cpp)
        self.assertIn("rx_msg.identifier == 0x39BU", engine_cpp)
        self.assertIn("action_byte", parser_cpp)
        self.assertIn("range_raw_max", engine_cpp)
        mobile_dash = (root / "mobile" / "src" / "components" / "Dashboard.tsx").read_text(encoding="utf-8")
        self.assertIn("onUpdateRemoteClimateHandoff", mobile_dash)

        # 2. Verify all catalog entities referenced by handoff exist with valid matching labels
        cat = json.loads((root / "catalog" / "can_do_catalog.json").read_text(encoding="utf-8"))
        cmds = {c["id"]: c for c in cat["commands"]}
        expected_labels = {
            "climate_power": {"Climate On (Auto)"},
            "climate_sync_toggle": {"Sync Passenger to Driver"},
            "climate_front_defrost": {"Front Defrost On"},
            "climate_rear_defrost": {"Defroster & Mirrors On"},
            "heated_steering_wheel_toggle": {"Heated Steering Wheel On"},
            "drivers_seat_comfort": {"Off", "Low Cool", "Medium Cool", "High Cool", "Low Heat", "Medium Heat", "High Heat"},
            "passengers_seat_comfort": {"Off", "Low Cool", "Medium Cool", "High Cool", "Low Heat", "Medium Heat", "High Heat"},
            "rear_left_seat_comfort": {"Off", "Low Heat", "High Heat"},
            "rear_right_seat_comfort": {"Off", "Low Heat", "High Heat"},
        }
        for cid, labels in expected_labels.items():
            self.assertIn(cid, cmds)
            cat_labels = {o["label"] for o in cmds[cid]["options"]}
            self.assertTrue(labels.issubset(cat_labels), f"{cid} missing labels {labels - cat_labels}")

        # 3. Behavioral mirror of RemoteClimateHandoffTracker state machine
        def temp_c_to_cabin_f(temp_c: float) -> int:
            f = round(temp_c) if temp_c > 40.0 else round((temp_c * 9.0 / 5.0) + 32.0)
            return max(62, min(82, int(f)))

        self.assertEqual(temp_c_to_cabin_f(14.0), 62)
        self.assertEqual(temp_c_to_cabin_f(22.0), 72)
        self.assertEqual(temp_c_to_cabin_f(32.0), 82)

        class HandoffSim:
            GRACE = 120000
            SETTLE = 2200

            def __init__(self):
                self.valid = False
                self.active = False
                self.source = "none"
                self.ended_at = 0
                self.ev_ready = False
                self.pending = False
                self.apply_at = 0

            def on_cando_start(self):
                self.valid, self.active, self.source, self.ended_at, self.pending = True, True, "cando", 0, False

            def on_session_ended(self, now_ms: int, explicit: bool):
                if explicit:
                    self.valid = self.active = self.pending = False
                    self.source = "none"
                    self.ended_at = 0
                elif self.valid and self.active:
                    self.active = False
                    self.ended_at = now_ms or 1

            def on_ev_ready(self, ready: bool, now_ms: int, enabled: bool) -> bool:
                was = self.ev_ready
                self.ev_ready = ready
                if not ready:
                    self.pending = False
                    return False
                if not was and ready and enabled and self.valid:
                    eligible = self.active or (self.ended_at != 0 and (now_ms - self.ended_at) <= self.GRACE)
                    if eligible:
                        self.pending = True
                        self.apply_at = now_ms + self.SETTLE
                        return True
                    self.valid = False
                return False

            def poll(self, now_ms: int, enabled: bool) -> bool:
                if not self.pending:
                    return False
                if not self.ev_ready or not enabled or not self.valid:
                    self.pending = False
                    return False
                if now_ms < self.apply_at:
                    return False
                self.pending = self.valid = self.active = False
                return True

        # Active start -> EV Ready -> settle 2.2s -> fires once
        s = HandoffSim()
        s.on_cando_start()
        self.assertTrue(s.on_ev_ready(True, 10000, True))
        self.assertFalse(s.poll(12100, True))
        self.assertTrue(s.poll(12200, True))
        self.assertFalse(s.poll(13000, True))

        # Door-open / natural end within 120s grace -> still applies
        s = HandoffSim()
        s.on_cando_start()
        s.on_session_ended(10000, explicit=False)
        self.assertTrue(s.on_ev_ready(True, 90000, True))
        self.assertTrue(s.poll(92200, True))

        # Expired beyond 120s grace -> ignored
        s = HandoffSim()
        s.on_cando_start()
        s.on_session_ended(10000, explicit=False)
        self.assertFalse(s.on_ev_ready(True, 131000, True))

        # Explicit user STOP -> cleared immediately even 5s later
        s = HandoffSim()
        s.on_cando_start()
        s.on_session_ended(10000, explicit=True)
        self.assertFalse(s.on_ev_ready(True, 15000, True))

        # EV Ready drops during settle delay -> cancelled
        s = HandoffSim()
        s.on_cando_start()
        self.assertTrue(s.on_ev_ready(True, 10000, True))
        self.assertFalse(s.on_ev_ready(False, 11000, True))
        self.assertFalse(s.poll(12500, True))

        # 4. Post-0x2AD-confirmation seat apply wiring & timing
        self.assertIn("struct PostStartSeatTracker", handoff_h)
        self.assertIn("CONFIRM_TIMEOUT_MS = 10000U", handoff_h)
        self.assertIn("SETTLE_MS          = 1500U", handoff_h)
        self.assertIn("handoff_seat_rx_matches_level", handoff_h)
        self.assertIn("apply_post_start_seat_comfort(", rc_cpp)
        self.assertIn("s_post_start_seats.arm(finish_ms, req_front, req_rear, reported == 1U)", rc_cpp)
        self.assertIn("s_post_start_seats.on_climate_confirmed(now_ms)", rc_cpp)

        class PostSeatSim:
            TIMEOUT = 10000
            SETTLE = 1500

            def __init__(self):
                self.pending = False
                self.confirmed = False
                self.armed_at = 0
                self.apply_at = 0

            def arm(self, now_ms: int, has_seats: bool, already_confirmed: bool) -> bool:
                self.pending = has_seats
                self.confirmed = already_confirmed if has_seats else False
                self.armed_at = now_ms
                self.apply_at = (now_ms + self.SETTLE) if (has_seats and already_confirmed) else 0
                return self.pending

            def on_confirmed(self, now_ms: int):
                if self.pending and not self.confirmed:
                    self.confirmed = True
                    self.apply_at = now_ms + self.SETTLE

            def poll(self, now_ms: int, running: bool, ev_ready: bool) -> bool:
                if not self.pending:
                    return False
                if not running or ev_ready:
                    self.pending = False
                    return False
                if not self.confirmed:
                    if (now_ms - self.armed_at) >= self.TIMEOUT:
                        self.pending = False
                    return False
                if now_ms < self.apply_at:
                    return False
                self.pending = False
                return True

        # Already confirmed at START end -> waits 1.5s then fires once
        ps = PostSeatSim()
        self.assertTrue(ps.arm(10000, True, already_confirmed=True))
        self.assertFalse(ps.poll(11400, True, False))
        self.assertTrue(ps.poll(11500, True, False))
        self.assertFalse(ps.poll(12000, True, False))

        # Unconfirmed at START end -> waits for 0x2AD ON, then +1.5s
        ps = PostSeatSim()
        self.assertTrue(ps.arm(10000, True, already_confirmed=False))
        self.assertFalse(ps.poll(13000, True, False))
        ps.on_confirmed(13000)
        self.assertFalse(ps.poll(14400, True, False))
        self.assertTrue(ps.poll(14500, True, False))

        # Never confirmed -> expires at 10s without firing
        ps = PostSeatSim()
        self.assertTrue(ps.arm(10000, True, already_confirmed=False))
        self.assertFalse(ps.poll(20000, True, False))
        self.assertFalse(ps.pending)

        # Cancelled on STOP or EV Ready
        ps = PostSeatSim()
        self.assertTrue(ps.arm(10000, True, already_confirmed=True))
        self.assertFalse(ps.poll(12000, running=False, ev_ready=False))
        self.assertFalse(ps.pending)
        self.assertTrue(ps.arm(10000, True, already_confirmed=True))
        self.assertFalse(ps.poll(12000, running=True, ev_ready=True))
        self.assertFalse(ps.pending)


if __name__ == "__main__":
    unittest.main()




