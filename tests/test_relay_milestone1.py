#!/usr/bin/env python3
"""
Milestone 1 BLE Relay Architecture unit tests & firmware guardrail checks.

Covers:
  - Shared binary wire protocol (CRC-16-CCITT, envelope framing, chunk reassembly)
  - Exact 31-byte Primary ADV beacon layout & 19-byte Scan Response budget
  - All v1 opcodes (HELLO, BUS_CONFIG, TX_SINGLE, PLAN_INSTALL validation limits,
    PLAN_ABORT, IDENTIFY, STANDBY_HINT, STATUS_HEARTBEAT, PLAN_ACK, PLAN_DONE)
  - Primary S3 Relay GATT service (0100-0105), SessionRole::RELAY isolation,
    slot reservation, NimBLE bond deletion, br_* cred_store keys, ble_mgr.cpp
    passive discovery + scan-pause fix, and esp32-memory-guardrails
  - relay-firmware/ scaffold, S3 + C3 board/CAN HAL profiles, and power safety

Runs automatically with:
    python -m unittest discover -s tests
"""

import os
import re
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
FW_DIR = REPO_ROOT / "firmware"
FW_MAIN = FW_DIR / "main"
RELAY_DIR = REPO_ROOT / "relay-firmware"
RELAY_MAIN = RELAY_DIR / "main"

RELAY_PROTO_VER = 1
CHUNK_FLAG_START = 0x01
CHUNK_FLAG_END = 0x02

OP_HELLO = 0x01
OP_BUS_CONFIG = 0x02
OP_TX_SINGLE = 0x03
OP_PLAN_INSTALL = 0x04
OP_PLAN_ABORT = 0x05
OP_IDENTIFY = 0x06
OP_STANDBY_HINT = 0x07
OP_STATUS_HEARTBEAT = 0x10
OP_PLAN_ACK = 0x11
OP_PLAN_DONE = 0x12

FRAME_FLAG_EXTD = 0x01
FRAME_FLAG_FDF = 0x02
FRAME_FLAG_BRS = 0x04
FRAME_FLAG_RTR = 0x08
FRAME_FLAG_SS = 0x10

PLAN_ACK_OK = 0
PLAN_ACK_ERR_LIMIT = 1
PLAN_ACK_ERR_PORT_OFFLINE = 2
PLAN_ACK_ERR_BUS_OFF = 3
PLAN_ACK_ERR_FD_UNSUP = 4
PLAN_ACK_ERR_CRC = 5


def crc16_ccitt(data: bytes) -> int:
    """Mirror relay_crc16_ccitt() (poly 0x1021, init 0xFFFF)."""
    crc = 0xFFFF
    for b in data:
        crc ^= (b << 8)
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return crc


def encode_envelope(opcode: int, msg_id: int, payload: bytes, flags: int = 0) -> bytes:
    header = struct.pack("<BBH", ((RELAY_PROTO_VER & 0x0F) << 4) | (flags & 0x0F), opcode, msg_id)
    body = header + payload
    return body + struct.pack("<H", crc16_ccitt(body))


def decode_envelope(raw: bytes) -> Optional[Tuple[int, int, int, bytes]]:
    if len(raw) < 6:
        return None
    ver = (raw[0] >> 4) & 0x0F
    if ver != RELAY_PROTO_VER:
        return None
    expected_crc = crc16_ccitt(raw[:-2])
    actual_crc = struct.unpack("<H", raw[-2:])[0]
    if expected_crc != actual_crc:
        return None
    flags = raw[0] & 0x0F
    opcode = raw[1]
    msg_id = struct.unpack("<H", raw[2:4])[0]
    return (flags, opcode, msg_id, raw[4:-2])


def encode_beacon_mfg(hw_type: int, ports: int, fd_mask: int, flags: int, mac_suffix: bytes) -> bytes:
    ports_fd = (ports & 0x0F) | ((fd_mask & 0x0F) << 4)
    return bytes([0xFF, 0xFF, RELAY_PROTO_VER, hw_type, ports_fd, flags, mac_suffix[0], mac_suffix[1]])


def chunk_ctrl_message(msg: bytes, seq: int, mtu: int = 247) -> List[bytes]:
    max_chunk = min((mtu - 5) if mtu > 23 else 18, 246)
    chunks: List[bytes] = []
    off = 0
    while off < len(msg):
        take = min(max_chunk, len(msg) - off)
        fl = 0
        if off == 0:
            fl |= CHUNK_FLAG_START
        if off + take >= len(msg):
            fl |= CHUNK_FLAG_END
        chunks.append(bytes([seq & 0xFF, fl]) + msg[off:off + take])
        off += take
    return chunks


def validate_plan_install(payload: bytes, hw_ports: int, fd_mask: int) -> int:
    """Mirror relay_decode_and_validate_plan() validation bounds."""
    if len(payload) < 5:
        return PLAN_ACK_ERR_LIMIT
    plan_id, lead_ms, count = struct.unpack("<HHB", payload[:5])
    _ = plan_id
    if count == 0 or count > 64:
        return PLAN_ACK_ERR_LIMIT
    if lead_ms < 50 or lead_ms > 2000:
        return PLAN_ACK_ERR_LIMIT

    pos = 5
    prev_offset = 0
    for i in range(count):
        if pos + 9 > len(payload):
            return PLAN_ACK_ERR_LIMIT
        offset_ms, port, flags, can_id, dlen = struct.unpack("<HBBIB", payload[pos:pos + 9])
        _ = can_id
        pos += 9
        if offset_ms > 20000 or (i > 0 and offset_ms < prev_offset):
            return PLAN_ACK_ERR_LIMIT
        prev_offset = offset_ms
        if port >= hw_ports:
            return PLAN_ACK_ERR_PORT_OFFLINE
        is_fd = (flags & FRAME_FLAG_FDF) != 0
        if is_fd:
            if (fd_mask & (1 << port)) == 0:
                return PLAN_ACK_ERR_FD_UNSUP
            if dlen > 64:
                return PLAN_ACK_ERR_LIMIT
        elif dlen > 8:
            return PLAN_ACK_ERR_LIMIT
        if pos + dlen > len(payload):
            return PLAN_ACK_ERR_LIMIT
        pos += dlen
    return PLAN_ACK_OK


def should_pause_ble_bg_scan(
    *,
    is_connected: bool,
    has_beacons: bool,
    has_paired: bool,
    standby: bool,
    ws_clients: bool,
    gatt_interactive: bool,
) -> Tuple[bool, int]:
    """Mirror start_background_ble_scan() scan-pause fix in ble_mgr.cpp.
    Returns (paused, interval_ms).
    """
    has_targets = has_beacons or ((not is_connected) and has_paired)
    want_relay_discovery = (not standby) and (ws_clients or gatt_interactive)
    if (is_connected and (not has_beacons) and (not want_relay_discovery)) or ((not has_targets) and standby):
        return (True, 0)
    if has_targets:
        return (False, 500 if standby else 100)
    if is_connected and want_relay_discovery:
        return (False, 500)
    return (False, 250)


class TestRelayWireProtocol(unittest.TestCase):
    def test_crc16_ccitt_standard_vector(self) -> None:
        self.assertEqual(crc16_ccitt(b"123456789"), 0x29B1)

    def test_envelope_roundtrip_and_corruption_rejection(self) -> None:
        payload = struct.pack("<BBBB", 0, 3, 1, 0)  # BUS_CONFIG port0 -> I_CAN classic
        env = encode_envelope(OP_BUS_CONFIG, 42, payload)
        self.assertEqual(len(env), 10)
        decoded = decode_envelope(env)
        self.assertIsNotNone(decoded)
        assert decoded is not None
        flags, op, mid, pl = decoded
        self.assertEqual((flags, op, mid, pl), (0, OP_BUS_CONFIG, 42, payload))

        # Flip every single byte -> CRC check must fail
        for idx in range(len(env)):
            corrupted = bytearray(env)
            corrupted[idx] ^= 0x01
            self.assertIsNone(decode_envelope(bytes(corrupted)), f"Bit flip at byte {idx} was not rejected")

        # Short buffers & wrong version rejected
        self.assertIsNone(decode_envelope(b"\x10\x01\x00\x00\x00"))
        bad_ver = bytearray(env)
        bad_ver[0] = 0x20  # version 2
        bad_ver[-2:] = struct.pack("<H", crc16_ccitt(bytes(bad_ver[:-2])))
        self.assertIsNone(decode_envelope(bytes(bad_ver)))

    def test_unpaired_beacon_fits_exact_31_byte_primary_adv(self) -> None:
        # Primary ADV = Flags (3 B) + 128-bit Service UUID (18 B) + Mfg AD (2 B hdr + 8 B data = 10 B) = 31 B
        mfg_c3 = encode_beacon_mfg(0x01, 1, 0x00, 0x01, bytes([0xA4, 0xF2]))
        mfg_eb = encode_beacon_mfg(0x02, 2, 0x02, 0x01, bytes([0x12, 0x34]))
        mfg_dk = encode_beacon_mfg(0x03, 2, 0x03, 0x03, bytes([0xDE, 0xAD]))

        self.assertEqual(len(mfg_c3), 8)
        self.assertEqual(mfg_c3[4], 0x01)  # C3: 1 port, fd_mask=0b00
        self.assertEqual(mfg_eb[4], 0x22)  # WiCAN-EB-S3: 2 ports, fd_mask=0b10
        self.assertEqual(mfg_dk[4], 0x32)  # S3 DevKit: 2 ports, fd_mask=0b11

        primary_adv_len = 3 + 18 + (2 + len(mfg_c3))
        self.assertEqual(primary_adv_len, 31)

        scan_resp_name = b"can-do-relay-A4F2"
        scan_resp_len = 2 + len(scan_resp_name)
        self.assertEqual(scan_resp_len, 19)
        self.assertLessEqual(scan_resp_len, 31)

    def test_42_frame_sleeping_climate_plan_chunks_and_validation(self) -> None:
        # Sleeping-car Remote Climate: 1 opener at 3000ms + 41 frames at 3240..11240ms (200ms step)
        entries = bytearray()
        offsets = [3000] + [3240 + i * 200 for i in range(41)]
        self.assertEqual(len(offsets), 42)
        self.assertEqual(offsets[-1], 11240)
        for off in offsets:
            entries += struct.pack("<HBBIB", off, 0, 0x00, 0x39B, 8) + bytes(8)

        pl = struct.pack("<HHB", 1, 400, len(offsets)) + bytes(entries)
        env = encode_envelope(OP_PLAN_INSTALL, 7, pl)
        # 42 * 17 = 714 B entries + 5 B hdr + 6 B envelope = 725 B -> exactly 3 chunks at MTU 247!
        self.assertEqual(len(env), 725)
        chunks = chunk_ctrl_message(env, seq=1, mtu=247)
        self.assertEqual(len(chunks), 3)
        self.assertEqual(chunks[0][1], CHUNK_FLAG_START)
        self.assertEqual(chunks[1][1], 0x00)
        self.assertEqual(chunks[2][1], CHUNK_FLAG_END)

        # Valid on both 1-port C3 and 2-port S3
        self.assertEqual(validate_plan_install(pl, hw_ports=1, fd_mask=0x00), PLAN_ACK_OK)
        self.assertEqual(validate_plan_install(pl, hw_ports=2, fd_mask=0x02), PLAN_ACK_OK)

    def test_plan_install_boundary_and_capability_checks(self) -> None:
        def one_entry(offset_ms: int, port: int, flags: int, dlen: int, lead_ms: int = 400) -> bytes:
            e = struct.pack("<HBBIB", offset_ms, port, flags, 0x39B, dlen) + bytes(dlen)
            return struct.pack("<HHB", 1, lead_ms, 1) + e

        # Lead bounds: 50..2000 ok, 49 and 2001 rejected
        self.assertEqual(validate_plan_install(one_entry(0, 0, 0, 8, lead_ms=50), 1, 0), PLAN_ACK_OK)
        self.assertEqual(validate_plan_install(one_entry(0, 0, 0, 8, lead_ms=2000), 1, 0), PLAN_ACK_OK)
        self.assertEqual(validate_plan_install(one_entry(0, 0, 0, 8, lead_ms=49), 1, 0), PLAN_ACK_ERR_LIMIT)
        self.assertEqual(validate_plan_install(one_entry(0, 0, 0, 8, lead_ms=2001), 1, 0), PLAN_ACK_ERR_LIMIT)

        # Offset bounds: 20000 ok, 20001 rejected
        self.assertEqual(validate_plan_install(one_entry(20000, 0, 0, 8), 1, 0), PLAN_ACK_OK)
        self.assertEqual(validate_plan_install(one_entry(20001, 0, 0, 8), 1, 0), PLAN_ACK_ERR_LIMIT)

        # Non-monotonic offsets rejected
        non_mono = struct.pack("<HHB", 1, 400, 2)
        non_mono += struct.pack("<HBBIB", 400, 0, 0, 0x39B, 8) + bytes(8)
        non_mono += struct.pack("<HBBIB", 200, 0, 0, 0x39B, 8) + bytes(8)
        self.assertEqual(validate_plan_install(non_mono, 1, 0), PLAN_ACK_ERR_LIMIT)

        # Port index bounds & FD capability checks
        self.assertEqual(validate_plan_install(one_entry(0, 1, 0, 8), hw_ports=1, fd_mask=0x00), PLAN_ACK_ERR_PORT_OFFLINE)
        self.assertEqual(validate_plan_install(one_entry(0, 0, FRAME_FLAG_FDF, 16), hw_ports=1, fd_mask=0x00), PLAN_ACK_ERR_FD_UNSUP)
        self.assertEqual(validate_plan_install(one_entry(0, 0, FRAME_FLAG_FDF, 16), hw_ports=2, fd_mask=0x02), PLAN_ACK_ERR_FD_UNSUP)
        self.assertEqual(validate_plan_install(one_entry(0, 1, FRAME_FLAG_FDF | FRAME_FLAG_BRS, 64), hw_ports=2, fd_mask=0x02), PLAN_ACK_OK)
        self.assertEqual(validate_plan_install(one_entry(0, 0, FRAME_FLAG_FDF, 64), hw_ports=2, fd_mask=0x03), PLAN_ACK_OK)

        # Classic frame > 8 bytes rejected
        self.assertEqual(validate_plan_install(one_entry(0, 0, 0, 9), hw_ports=2, fd_mask=0x03), PLAN_ACK_ERR_LIMIT)


class TestBleScanPauseFixPolicy(unittest.TestCase):
    def test_hid_connected_with_ui_open_keeps_low_duty_passive_scan(self) -> None:
        # Active + HID connected + 0 beacons + Web UI open -> 4% duty (500ms/20ms) passive scan
        paused, itvl = should_pause_ble_bg_scan(
            is_connected=True, has_beacons=False, has_paired=True,
            standby=False, ws_clients=True, gatt_interactive=False,
        )
        self.assertFalse(paused)
        self.assertEqual(itvl, 500)

        # Same with interactive mobile GATT client open
        paused, itvl = should_pause_ble_bg_scan(
            is_connected=True, has_beacons=False, has_paired=True,
            standby=False, ws_clients=False, gatt_interactive=True,
        )
        self.assertFalse(paused)
        self.assertEqual(itvl, 500)

        # Active + HID connected + 0 beacons + NO UI/GATT -> paused (saves RF airtime)
        paused, _ = should_pause_ble_bg_scan(
            is_connected=True, has_beacons=False, has_paired=True,
            standby=False, ws_clients=False, gatt_interactive=False,
        )
        self.assertTrue(paused)

    def test_standby_pauses_completely_when_idle(self) -> None:
        paused, _ = should_pause_ble_bg_scan(
            is_connected=False, has_beacons=False, has_paired=False,
            standby=True, ws_clients=False, gatt_interactive=False,
        )
        self.assertTrue(paused)

        paused, _ = should_pause_ble_bg_scan(
            is_connected=True, has_beacons=False, has_paired=True,
            standby=True, ws_clients=True, gatt_interactive=True,
        )
        self.assertTrue(paused)


class TestPrimaryS3RelayGuardrails(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.proto_h = (FW_MAIN / "protocols" / "relay_proto.h").read_text(encoding="utf-8")
        cls.ble_gatt = (FW_MAIN / "net" / "ble_gatt_srv.cpp").read_text(encoding="utf-8")
        cls.ble_mgr = (FW_MAIN / "net" / "ble_mgr.cpp").read_text(encoding="utf-8")
        cls.relay_link = (FW_MAIN / "net" / "relay_link.cpp").read_text(encoding="utf-8")
        cls.cred_h = (FW_MAIN / "platform" / "cred_store.h").read_text(encoding="utf-8")
        cls.cred_cpp = (FW_MAIN / "platform" / "cred_store.cpp").read_text(encoding="utf-8")

    def test_relay_gatt_uuids_and_characteristics_registered(self) -> None:
        for suffix in ("0100", "0101", "0102", "0103", "0104", "0105"):
            self.assertIn(f"CA11D000-{suffix}-4E47-4D50-43414E444F00", self.proto_h)
        self.assertIn("createService(RELAY_SERVICE_UUID)", self.ble_gatt)
        self.assertIn("RELAY_CHAR_INFO_UUID", self.ble_gatt)
        self.assertIn("RELAY_CHAR_AUTH_UUID", self.ble_gatt)
        self.assertIn("RELAY_CHAR_CTRL_UUID", self.ble_gatt)
        self.assertIn("RELAY_CHAR_STATUS_UUID", self.ble_gatt)
        self.assertIn("RELAY_CHAR_OTA_UUID", self.ble_gatt)

    def test_session_role_isolation_and_slot_reservation_and_bond_cleanup(self) -> None:
        self.assertIn("enum class SessionRole", self.ble_gatt)
        self.assertIn("SessionRole::RELAY", self.ble_gatt)
        self.assertIn("RESERVED_RELAY_CONNS       = 1", self.ble_gatt)
        self.assertIn("relay_slot_reserved", self.ble_gatt)
        self.assertIn("ConnParamProfile::RELAY_IDLE", self.ble_gatt)
        self.assertIn("ConnParamProfile::RELAY_FAST", self.ble_gatt)
        self.assertIn("ble_store_util_delete_peer(", self.ble_gatt)
        self.assertIn("ble_gatt_srv_delete_peer_bond(", self.ble_gatt)
        self.assertIn("ble_gatt_srv_delete_peer_bond(", self.relay_link)
        # Relay sessions must NEVER count as interactive phone clients
        self.assertRegex(
            self.ble_gatt,
            r"is_session_interactive_locked\([\s\S]{0,120}if \(s\.role != SessionRole::PHONE\)\s*\{\s*return false;",
        )

    def test_cred_store_br_keys_present(self) -> None:
        for fn in (
            "cred_store_set_ble_relay_key",
            "cred_store_get_ble_relay_key",
            "cred_store_delete_ble_relay_key",
            "cred_store_clear_ble_relay_keys",
        ):
            self.assertIn(fn, self.cred_h)
            self.assertIn(fn, self.cred_cpp)
        self.assertIn('"br_"', self.cred_cpp)

    def test_ble_mgr_passive_discovery_and_scan_pause_fix(self) -> None:
        self.assertIn("RELAY_SERVICE_UUID", self.ble_mgr)
        self.assertIn("RELAY_DISCOVERY_MIN_RSSI", self.ble_mgr)
        self.assertIn("relay_beacon_decode_mfg(", self.ble_mgr)
        self.assertIn("relay_link_on_beacon(", self.ble_mgr)
        self.assertIn("want_relay_discovery", self.ble_mgr)
        self.assertIn("has_active_websocket_clients()", self.ble_mgr)
        self.assertIn("ble_gatt_srv_has_interactive_client()", self.ble_mgr)
        self.assertIn("(!has_targets && standby)", self.ble_mgr)

    def test_memory_guardrails_in_relay_link(self) -> None:
        self.assertNotIn("xTaskCreate", self.relay_link)
        self.assertIn("PsramVector<PairedRelay>", self.relay_link)
        self.assertIn("PsramVector<DiscoveredRelay>", self.relay_link)
        self.assertIn("StaticQueue_t s_relay_tx_queue_struct", self.relay_link)
        self.assertIn("MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT", self.relay_link)
        self.assertIn("xQueueCreateStatic(", self.relay_link)

    def test_slot_reservation_isolation_bond_cleanup_and_standby_regressions(self) -> None:
        # Slot reservation must count ALL non-relay sessions (including UNKNOWN / RPA phones)
        self.assertIn("count_non_relay_sessions_locked(", self.ble_gatt)
        self.assertIn("(!relay_pairing || is_known_enrolled_phone_addr_locked(id_addr))", self.ble_gatt)
        # Complete SessionRole isolation on phone characteristics & encryption check on relay subscribes
        self.assertIn("if (s && s->role != SessionRole::RELAY)", self.ble_gatt)
        self.assertIn("Ignoring unencrypted relay auth subscribe", self.ble_gatt)
        self.assertIn("Ignoring unencrypted relay ctrl subscribe", self.ble_gatt)
        # onIdentity captures resolved RPA identity addresses & bond deletion checks bonded_peers
        self.assertIn("void onIdentity(NimBLEConnInfo& connInfo) override", self.ble_gatt)
        self.assertIn("ble_store_util_bonded_peers(", self.ble_gatt)
        # Non-droppable relay disconnect notification (direct call outside s_gatt_mutex)
        self.assertNotIn("GATT_CHAR_ID_RELAY_DISCON", self.ble_gatt)
        self.assertIn("if (was_relay) {\n            relay_link_on_disconnect(handle);", self.ble_gatt)
        # Standby wakeup coalescing preserved (5000ms in standby)
        self.assertIn("return s_standby.load(std::memory_order_relaxed) ? 5000U : 1000U;", self.relay_link)
        # Rapid reconnect disconnects stale handle & resets ctrl_subscribed
        self.assertIn("stale_handle = pr->conn_handle;", self.relay_link)
        self.assertIn("pr->ctrl_subscribed = false;", self.relay_link)
        # Wrap-around ESP32 BT MAC (+2) base MAC derivation
        self.assertIn("derive_provisional_base_mac(", self.relay_link)
        # Lossless direct ctrl subscribe notification with monotonic sequence ordering (no droppable queue item)
        self.assertNotIn("GATT_CHAR_ID_RELAY_SUB", self.ble_gatt)
        self.assertRegex(
            self.ble_gatt,
            r"if \(valid_relay\)\s*\{\s*relay_link_on_ctrl_subscribed\(handle,\s*sub_any,\s*sub_seq\);\s*ble_mgr_wake_worker\(\);",
        )
        # Slot rejection falls back to direct disconnect if s_gatt_rx_queue is full
        self.assertIn("if (!queued && pServer) {", self.ble_gatt)
        # Auth path verifies session nonce before/after binding and reconciles monotonic ctrl_sub_seq
        self.assertIn("ble_gatt_srv_set_relay_authenticated(conn_handle, rid.c_str(), nonce, &ctrl_sub, &sub_seq)", self.relay_link)
        self.assertIn("ble_gatt_srv_get_relay_session_state(conn_handle, nonce, &ctrl_sub_now, &sub_seq_now)", self.relay_link)
        self.assertIn("if (sub_seq != 0 && sub_seq < pr->ctrl_sub_seq)", self.relay_link)
        # PAIR_REQ enforces full 12-char relay_id match when non-zero-prefix ID is pinned
        self.assertIn("full_id_pinned && rid != s_pairing_target_id", self.relay_link)
        # port_status JSON includes assigned_bus per docs/relay_architecture.md §9
        self.assertIn('#include "types.h"', self.relay_link)
        self.assertIn('"assigned_bus"', self.relay_link)
        self.assertIn("logical_bus_to_str(static_cast<LogicalBus>(r.port_rt[i].assigned_bus))", self.relay_link)
        # Stored BUS_CONFIG replay on READY transition (runs before s_relay_tx_queue drain, with bounded retry + TX_SINGLE gating)
        self.assertRegex(self.relay_link, r"bool\s+config_set\s*=\s*false;")
        self.assertRegex(self.relay_link, r"bool\s+config_dirty\s*=\s*false;")
        self.assertIn("s_bus_config_replay_dirty", self.relay_link)
        self.assertIn("s_bus_config_retry_pending", self.relay_link)
        self.assertIn("mark_bus_config_replay_locked(*pr)", self.relay_link)
        self.assertIn("blocked_by_dirty_bus_cfg", self.relay_link)
        replay_pos = self.relay_link.index("s_bus_config_replay_dirty.exchange(false")
        tx_drain_pos = self.relay_link.index("// 3. Drain queued outbound ctrl commands")
        self.assertLess(replay_pos, tx_drain_pos)

    def test_bus_config_replay_order_and_edge_cases(self) -> None:
        class PortRt:
            def __init__(self) -> None:
                self.assigned_bus = 0
                self.phy_mode = 0
                self.listen_only = False
                self.config_set = False
                self.config_dirty = False

        class RelayState:
            def __init__(self, ports: int, fd_mask: int) -> None:
                self.ports = ports
                self.fd_mask = fd_mask
                self.state = "offline"
                self.ctrl_subscribed = False
                self.hello_received = False
                self.port_rt = [PortRt() for _ in range(4)]

            def send_bus_config(self, port: int, bus: int, phy: int, listen_only: bool) -> None:
                pr = self.port_rt[port]
                pr.assigned_bus = bus
                pr.phy_mode = phy
                pr.listen_only = listen_only
                pr.config_set = True
                pr.config_dirty = False

            def _mark_replay(self) -> bool:
                any_dirty = False
                for i in range(self.ports):
                    pr = self.port_rt[i]
                    if not pr.config_set:
                        continue
                    if pr.phy_mode == 2 and (self.fd_mask & (1 << i)) == 0:
                        continue
                    pr.config_dirty = True
                    any_dirty = True
                return any_dirty

            def on_ctrl_sub(self, sub: bool) -> bool:
                self.ctrl_subscribed = sub
                if sub and self.hello_received and self.state != "ready":
                    self.state = "ready"
                    return self._mark_replay()
                if (not sub) and self.state == "ready":
                    self.state = "authenticated"
                return False

            def on_hello(self) -> bool:
                self.hello_received = True
                if self.ctrl_subscribed and self.state != "ready":
                    self.state = "ready"
                    return self._mark_replay()
                return False

            def on_disconnect(self) -> None:
                self.state = "offline"
                self.ctrl_subscribed = False
                self.hello_received = False

        # Configure port 1 as FD_500K_2M (phy=2) on WiCAN-EB-S3 (ports=2, fd_mask=0x02); leave port 0 unconfigured
        r = RelayState(ports=2, fd_mask=0x02)
        r.send_bus_config(port=1, bus=5, phy=2, listen_only=False)

        # Case 1: subscribe -> HELLO triggers READY + replay ONLY for port 1
        self.assertFalse(r.on_ctrl_sub(True))
        self.assertTrue(r.on_hello())
        self.assertEqual(r.state, "ready")
        self.assertFalse(r.port_rt[0].config_dirty)
        self.assertTrue(r.port_rt[1].config_dirty)

        # Duplicate HELLO while already READY does not re-trigger replay
        r.port_rt[1].config_dirty = False
        self.assertFalse(r.on_hello())
        self.assertFalse(r.port_rt[1].config_dirty)

        # Case 2: disconnect -> reconnect in reverse order (HELLO -> subscribe) also triggers replay
        r.on_disconnect()
        self.assertFalse(r.on_hello())
        self.assertTrue(r.on_ctrl_sub(True))
        self.assertEqual(r.state, "ready")
        self.assertTrue(r.port_rt[1].config_dirty)

        # Case 3: unsubscribe drops out of READY, re-subscribe re-enters READY and replays
        r.port_rt[1].config_dirty = False
        self.assertFalse(r.on_ctrl_sub(False))
        self.assertEqual(r.state, "authenticated")
        self.assertTrue(r.on_ctrl_sub(True))
        self.assertTrue(r.port_rt[1].config_dirty)

    def test_auth_disconnect_and_subscribe_seq_concurrency_invariants(self) -> None:
        # Verify monotonic ctrl_sub_seq & nonce-pinned auth reconciliation across interleavings
        class GattSess:
            def __init__(self, handle: int, nonce: bytes) -> None:
                self.handle = handle
                self.nonce = nonce
                self.alive = True
                self.authed = False
                self.ctrl_sub = False
                self.sub_seq = 0

        class PairedState:
            def __init__(self) -> None:
                self.handle: Optional[int] = None
                self.state = "offline"
                self.ctrl_sub = False
                self.ctrl_sub_seq = 0
                self.hello = False

            def on_ctrl_sub(self, handle: int, sub: bool, seq: int) -> None:
                if self.handle != handle:
                    return
                if seq != 0 and seq < self.ctrl_sub_seq:
                    return
                if seq != 0:
                    self.ctrl_sub_seq = seq
                self.ctrl_sub = sub
                if sub and self.hello and self.state != "ready":
                    self.state = "ready"
                elif (not sub) and self.state == "ready":
                    self.state = "authenticated"

            def on_disconnect(self, handle: int) -> None:
                if self.handle != handle:
                    return
                self.handle = None
                self.state = "offline"
                self.ctrl_sub = False
                self.ctrl_sub_seq = 0
                self.hello = False

        # Case 1: Session disconnects & handle 0 is recycled with a new nonce before auth completes
        sess_new = GattSess(handle=0, nonce=b"B" * 16)
        pr = PairedState()
        old_nonce = b"A" * 16
        # set_relay_authenticated rejects mismatched nonce -> PairedRelay never bound
        auth_ok = sess_new.alive and sess_new.nonce == old_nonce
        self.assertFalse(auth_ok)
        self.assertEqual(pr.state, "offline")
        self.assertIsNone(pr.handle)

        # Case 2: Bonded CCCD restored (sub=True, seq=1), then unsubscribed (seq=2) before binding,
        #         then re-subscribed (seq=3) before stale seq=2 reconciliation arrives
        sess = GattSess(handle=0, nonce=old_nonce)
        sess.ctrl_sub = True
        sess.sub_seq = 1
        # Step 1: set_relay_authenticated snapshots (True, 1)
        snap_sub, snap_seq = sess.ctrl_sub, sess.sub_seq
        # Concurrent unsubscribe before Step 2 binds pr.handle
        sess.ctrl_sub = False
        sess.sub_seq = 2
        pr.on_ctrl_sub(0, False, 2)  # No-op because handle not bound yet
        # Step 2: bind pr with snapshot (True, 1)
        pr.handle = 0
        pr.state = "authenticated"
        pr.ctrl_sub = snap_sub
        pr.ctrl_sub_seq = snap_seq
        # Step 3: get_relay_session_state sees (False, 2) -> reconciles
        pr.on_ctrl_sub(0, sess.ctrl_sub, sess.sub_seq)
        self.assertFalse(pr.ctrl_sub)
        self.assertEqual(pr.ctrl_sub_seq, 2)
        # Newer subscribe (True, 3) arrives, then stale (False, 2) replay is ignored
        pr.on_ctrl_sub(0, True, 3)
        pr.on_ctrl_sub(0, False, 2)
        self.assertTrue(pr.ctrl_sub)
        self.assertEqual(pr.ctrl_sub_seq, 3)

    def test_pair_req_full_id_pinning_logic(self) -> None:
        def pair_allowed(target_id: str, target_suffix: bytes, req_mac: bytes) -> bool:
            req_id = req_mac.hex()
            if req_mac[4:6] != target_suffix:
                return False
            full_id_pinned = (len(target_id) == 12) and (not target_id.startswith("00000000"))
            if full_id_pinned and req_id != target_id:
                return False
            return True

        # Exact 12-char pinned target matches only exact relay_id
        self.assertTrue(pair_allowed("aabbccddeeff", b"\xee\xff", bytes.fromhex("aabbccddeeff")))
        self.assertFalse(pair_allowed("aabbccddeeff", b"\xee\xff", bytes.fromhex("11223344eeff")))
        # Random-address provisional ID (00000000xxxx) and 4-char suffix allow matching suffix
        self.assertTrue(pair_allowed("00000000eeff", b"\xee\xff", bytes.fromhex("aabbccddeeff")))
        self.assertTrue(pair_allowed("eeff", b"\xee\xff", bytes.fromhex("aabbccddeeff")))
        self.assertFalse(pair_allowed("eeff", b"\xee\xff", bytes.fromhex("aabbccdd1234")))

    def test_relay_reconnect_backoff_prevents_storm_on_failed_handshake(self) -> None:
        # Mirror relay_ble.cpp reconnect state machine: failed handshakes must NOT reset backoff
        disconnected_since_ms = 0
        last_try_ms = 0
        try_direct = True
        ready = False
        disconnected_event = False
        disconnected_was_ready = False

        def on_disconnect() -> None:
            nonlocal ready, disconnected_event, disconnected_was_ready
            if ready:
                disconnected_was_ready = True
            ready = False
            disconnected_event = True

        def tick(ts: int, handshake_succeeds: bool) -> bool:
            nonlocal disconnected_since_ms, last_try_ms, try_direct, ready, disconnected_event, disconnected_was_ready
            if disconnected_event:
                disconnected_event = False
                was_ready = disconnected_was_ready
                disconnected_was_ready = False
                if was_ready:
                    disconnected_since_ms = ts
                    last_try_ms = 0
                    try_direct = True

            elapsed = ts - disconnected_since_ms
            retry_interval = 1500 if elapsed < 10000 else 25000
            if last_try_ms != 0 and (ts - last_try_ms) < retry_interval:
                return False

            try_direct = not try_direct
            if handshake_succeeds:
                ready = True
            else:
                # Failed handshake triggers async disconnect on nimble_host
                on_disconnect()
            last_try_ms = ts
            return True

        # Start from an established READY link dropping at t=1000
        ready = True
        on_disconnect()
        # t=1000: immediate first retry fails -> async disconnect must NOT cause 0ms storm at t=1020
        self.assertTrue(tick(1000, False))
        self.assertFalse(tick(1020, False))
        self.assertFalse(tick(2400, False))
        # t=2500 (1.5s later): active-phase retry executes and fails
        self.assertTrue(tick(2500, False))
        # t=10500 (elapsed=9500 < 10000): final active-phase retry executes and fails
        self.assertTrue(tick(10500, False))
        # After 10s elapsed (t=12000 -> elapsed=11000 >= 10000): enters 25s power-saving backoff
        self.assertFalse(tick(12000, False))
        self.assertFalse(tick(35000, False))
        self.assertTrue(tick(35500, True))
        self.assertTrue(ready)

    def test_slot_reservation_policy_scenarios(self) -> None:
        def on_connect_blocked(
            *,
            is_known_relay: bool,
            has_paired_relays: bool,
            relay_pairing: bool,
            non_relay_conns: int,
            is_known_phone: bool,
        ) -> bool:
            reserve_relay_slot = has_paired_relays or relay_pairing
            max_non_relay = 2 if reserve_relay_slot else 3
            return (
                (not is_known_relay)
                and reserve_relay_slot
                and (non_relay_conns >= max_non_relay)
                and ((not relay_pairing) or is_known_phone)
            )

        # 2 phones connected + 1 paired relay offline (pairing closed): 3rd phone (even unknown/RPA) blocked!
        self.assertTrue(on_connect_blocked(
            is_known_relay=False, has_paired_relays=True, relay_pairing=False,
            non_relay_conns=2, is_known_phone=False,
        ))
        # Known paired relay ALWAYS allowed into its reserved 3rd slot!
        self.assertFalse(on_connect_blocked(
            is_known_relay=True, has_paired_relays=True, relay_pairing=False,
            non_relay_conns=2, is_known_phone=False,
        ))
        # Targeted relay pairing open: unknown new relay allowed into 3rd slot, known phone blocked
        self.assertFalse(on_connect_blocked(
            is_known_relay=False, has_paired_relays=False, relay_pairing=True,
            non_relay_conns=2, is_known_phone=False,
        ))
        self.assertTrue(on_connect_blocked(
            is_known_relay=False, has_paired_relays=False, relay_pairing=True,
            non_relay_conns=2, is_known_phone=True,
        ))
        # No relays paired and pairing closed: 3rd phone allowed
        self.assertFalse(on_connect_blocked(
            is_known_relay=False, has_paired_relays=False, relay_pairing=False,
            non_relay_conns=2, is_known_phone=True,
        ))

    def test_esp32_bt_mac_wraparound_derivation(self) -> None:
        def derive_base(bt_mac: bytes, base_suffix: bytes) -> bytes:
            out = bytearray(bt_mac[:4]) + bytearray(base_suffix[:2])
            bt_s = (bt_mac[4] << 8) | bt_mac[5]
            base_s = (base_suffix[0] << 8) | base_suffix[1]
            if bt_s < base_s and (base_s + 2) == (0x10000 + bt_s):
                prefix = (int.from_bytes(out[:4], "big") - 1) & 0xFFFFFFFF
                out[:4] = prefix.to_bytes(4, "big")
            return bytes(out)

        # Normal case: base = AA:BB:CC:12:34:56 -> BT = AA:BB:CC:12:34:58
        self.assertEqual(
            derive_base(bytes.fromhex("aabbcc123458"), bytes.fromhex("3456")),
            bytes.fromhex("aabbcc123456"),
        )
        # Wrap-around case: base = AA:BB:CC:12:FF:FF -> BT = AA:BB:CC:13:00:01
        self.assertEqual(
            derive_base(bytes.fromhex("aabbcc130001"), bytes.fromhex("ffff")),
            bytes.fromhex("aabbcc12ffff"),
        )
        # Double-byte carry: base = AA:BB:CC:FF:FF:FE -> BT = AA:BB:CD:00:00:00
        self.assertEqual(
            derive_base(bytes.fromhex("aabbcd000000"), bytes.fromhex("fffe")),
            bytes.fromhex("aabbccfffffe"),
        )


class TestRelayFirmwareScaffoldAndProfiles(unittest.TestCase):
    def test_required_files_exist(self) -> None:
        expected = [
            RELAY_DIR / "CMakeLists.txt",
            RELAY_DIR / "version.txt",
            RELAY_DIR / "partitions_4mb.csv",
            RELAY_DIR / "partitions_8mb.csv",
            RELAY_DIR / "partitions_16mb.csv",
            RELAY_DIR / "sdkconfig.defaults",
            RELAY_DIR / "sdkconfig.defaults.esp32c3",
            RELAY_DIR / "sdkconfig.defaults.esp32s3",
            RELAY_DIR / "sdkconfig.defaults.s3_devkit",
            RELAY_MAIN / "CMakeLists.txt",
            RELAY_MAIN / "idf_component.yml",
            RELAY_MAIN / "power_mgr.h",
            RELAY_MAIN / "relay_board.h",
            RELAY_MAIN / "relay_can_hal.h",
            RELAY_MAIN / "relay_can_hal.cpp",
            RELAY_MAIN / "relay_proto_dispatch.h",
            RELAY_MAIN / "relay_proto.cpp",
            RELAY_MAIN / "relay_plan.h",
            RELAY_MAIN / "relay_plan.cpp",
            RELAY_MAIN / "relay_power.h",
            RELAY_MAIN / "relay_power.cpp",
            RELAY_MAIN / "relay_ble.h",
            RELAY_MAIN / "relay_ble.cpp",
            RELAY_MAIN / "main.cpp",
        ]
        for path in expected:
            self.assertTrue(path.exists(), f"Missing expected relay-firmware file: {path}")

    def test_no_wifi_or_http_in_relay_firmware(self) -> None:
        cmake = (RELAY_MAIN / "CMakeLists.txt").read_text(encoding="utf-8")
        self.assertNotIn("esp_wifi", cmake)
        self.assertNotIn("esp_http_server", cmake)
        self.assertNotIn("mqtt", cmake)
        self.assertNotIn("littlefs", cmake)
        # Reuses primary S3 MCP2518FD driver directly on esp32s3
        self.assertIn("../../firmware/main/core/mcp2518fd.cpp", cmake)

    def test_s3_and_c3_board_profiles_and_memory_guardrails(self) -> None:
        board_h = (RELAY_MAIN / "relay_board.h").read_text(encoding="utf-8")
        self.assertIn("RelayHwType::WICAN_OBD_C3", board_h)
        self.assertIn("RelayHwType::WICAN_EB_S3", board_h)
        self.assertIn("RelayHwType::S3_DEVKIT", board_h)
        self.assertIn("RELAY_BOARD_FD_MASK  = 0x00", board_h)
        self.assertIn("RELAY_BOARD_FD_MASK  = 0x02", board_h)
        self.assertIn("RELAY_BOARD_FD_MASK  = 0x03", board_h)

        for fname in ("sdkconfig.defaults.esp32s3", "sdkconfig.defaults.s3_devkit"):
            cfg = (RELAY_DIR / fname).read_text(encoding="utf-8")
            self.assertIn("CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=256", cfg)
            self.assertIn("CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768", cfg)
            self.assertIn("CONFIG_BT_NIMBLE_MEM_ALLOC_MODE_EXTERNAL=y", cfg)
            self.assertIn("CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE=6144", cfg)

        power_cpp = (RELAY_MAIN / "relay_power.cpp").read_text(encoding="utf-8")
        self.assertIn("VBAT_LOW_CUTOFF_MV         = 11500U", power_cpp)
        self.assertIn("NVS_KEY_VBAT_CUTOFF_MV", power_cpp)
        self.assertIn("relay_power_set_low_vbat_cutoff_mv", power_cpp)
        self.assertIn("cutoff_mv > 0U && mv >= VBAT_CAR_MIN_MV && mv < cutoff_mv", power_cpp)
        self.assertIn("FACTORY_RESET_BOOT_COUNT   = 3", power_cpp)
        self.assertIn("esp_deep_sleep_start()", power_cpp)
        self.assertIn("esp_reset_reason()", power_cpp)
        self.assertIn("relay_plan_abort(RELAY_PLAN_ABORT_ANY)", power_cpp)

        relay_proto_cpp = (RELAY_MAIN / "relay_proto.cpp").read_text(encoding="utf-8")
        self.assertIn("relay_decode_standby_hint_ext(", relay_proto_cpp)
        self.assertIn("relay_power_set_low_vbat_cutoff_mv(cutoff_mv)", relay_proto_cpp)

        ble_cpp = (RELAY_MAIN / "relay_ble.cpp").read_text(encoding="utf-8")
        self.assertIn("esp_efuse_mac_get_default(", ble_cpp)
        self.assertIn("RECONNECT_BACKOFF_IDLE_MS = 25000U", ble_cpp)
        self.assertIn("deleteAllBonds()", ble_cpp)
        self.assertIn("ble_store_clear()", ble_cpp)
        self.assertIn("onConnParamsUpdateRequest(", ble_cpp)
        self.assertIn("pClient->setConnectionParams(", ble_cpp)
        self.assertIn("setDuplicateFilter(false)", ble_cpp)
        # Reconnect AUTH path persists updated primary address & cleans up replaced peer bond
        self.assertIn("static bool save_primary_address(", ble_cpp)
        self.assertIn("save_primary_address(addr_str.c_str(), addr_type)", ble_cpp)
        self.assertIn("ble_store_util_delete_peer(old_addr.getBase())", ble_cpp)
        # Async disconnect from failed handshake must not reset 10s->25s backoff schedule
        self.assertIn("s_disconnected_was_ready", ble_cpp)

        can_hal_cpp = (RELAY_MAIN / "relay_can_hal.cpp").read_text(encoding="utf-8")
        self.assertIn("all_mcp_sleeping", can_hal_cpp)
        self.assertIn("MCP_SLEEP_RETRY_BACKOFF", can_hal_cpp)
        self.assertIn("relay_can_hal_is_port_fd_enabled(", can_hal_cpp)
        self.assertIn("esp_err_t uerr = twai_driver_uninstall();", can_hal_cpp)
        self.assertIn("(len > 0 && !data)", can_hal_cpp)
        # relay_can_hal_is_port_bus_off must synchronize TWAI/MCP reads with s_can_mutex
        self.assertRegex(
            can_hal_cpp,
            r"bool relay_can_hal_is_port_bus_off\(uint8_t port\)\s*\{\s*if \(port >= RELAY_BOARD_PORTS\) return true;\s*std::lock_guard<std::mutex> lock\(s_can_mutex\);",
        )

        plan_cpp = (RELAY_MAIN / "relay_plan.cpp").read_text(encoding="utf-8")
        self.assertIn("s_plan.generation != run_gen", plan_cpp)
        self.assertIn("relay_can_hal_is_port_fd_enabled(", plan_cpp)

        proto_cpp = (RELAY_MAIN / "relay_proto.cpp").read_text(encoding="utf-8")
        self.assertIn("RELAY_ENVELOPE_OVERHEAD + 2U", proto_cpp)


class TestRelayProtoCppConstexprExecution(unittest.TestCase):
    """Execute the REAL C++ firmware/main/protocols/relay_proto.h via GCC constexpr static_assert."""

    @staticmethod
    def _find_cpp_compilers() -> List[Path]:
        found: List[Path] = []
        for candidate in ("g++", "clang++"):
            p = shutil.which(candidate)
            if p:
                found.append(Path(p))
        for tools_root in (
            Path(os.environ.get("IDF_TOOLS_PATH", "")),
            Path(r"D:\.espressif\tools"),
            Path.home() / ".espressif" / "tools",
        ):
            if not tools_root or not tools_root.exists():
                continue
            for glob_pat in (
                "xtensa-esp-elf/*/xtensa-esp-elf/bin/xtensa-esp32s3-elf-g++*",
                "riscv32-esp-elf/*/riscv32-esp-elf/bin/riscv32-esp-elf-g++*",
            ):
                for exe in sorted(tools_root.glob(glob_pat)):
                    if exe.is_file() and exe not in found:
                        found.append(exe)
                        break
        return found

    def test_real_cpp_header_codecs_execute_cleanly(self) -> None:
        compilers = self._find_cpp_compilers()
        if not compilers:
            self.skipTest("No C++ compiler or ESP-IDF cross-compiler found in environment")

        cpp_test = r"""
#include "relay_proto.h"

constexpr bool test_crc_and_beacon() {
    const uint8_t vec[9] = {'1','2','3','4','5','6','7','8','9'};
    if (relay_crc16_ccitt(vec, 9) != 0x29B1U) return false;

    RelayBeaconData in{};
    in.hw_type = RelayHwType::WICAN_EB_S3;
    in.ports = 2;
    in.fd_mask = 0x02;
    in.flags = RELAY_ADV_FLAG_UNPAIRED;
    in.mac_suffix[0] = 0xA4;
    in.mac_suffix[1] = 0xF2;
    uint8_t mfg[RELAY_BEACON_MFG_LEN]{};
    relay_beacon_encode_mfg(in, mfg);
    if (mfg[4] != 0x22) return false;

    RelayBeaconData out{};
    if (!relay_beacon_decode_mfg(mfg, sizeof(mfg), out)) return false;
    if (out.hw_type != RelayHwType::WICAN_EB_S3 || out.ports != 2 || out.fd_mask != 0x02) return false;
    if (out.mac_suffix[0] != 0xA4 || out.mac_suffix[1] != 0xF2) return false;

    // Reject invalid ports=0
    mfg[4] = 0x00;
    if (relay_beacon_decode_mfg(mfg, sizeof(mfg), out)) return false;
    return true;
}

constexpr bool test_envelope_and_opcodes() {
    RelayBusConfigPayload cfg{};
    cfg.port = 1;
    cfg.logical_bus = 5;
    cfg.phy_mode = RelayPhyMode::FD_500K_2M;
    cfg.listen_only = 0;
    uint8_t pl[RELAY_BUS_CONFIG_PAYLOAD_LEN]{};
    if (relay_encode_bus_config(cfg, pl, sizeof(pl)) != 4) return false;

    uint8_t env[32]{};
    size_t env_len = relay_encode_envelope(RelayOpcode::BUS_CONFIG, 0x1234, pl, 4, env, sizeof(env));
    if (env_len != 10) return false;

    RelayEnvelopeView view{};
    if (!relay_decode_envelope(env, env_len, view)) return false;
    if (view.opcode != RelayOpcode::BUS_CONFIG || view.msg_id != 0x1234 || view.payload_len != 4) return false;

    RelayBusConfigPayload cfg_out{};
    if (!relay_decode_bus_config(view.payload, view.payload_len, cfg_out)) return false;
    if (cfg_out.port != 1 || cfg_out.logical_bus != 5 || cfg_out.phy_mode != RelayPhyMode::FD_500K_2M) return false;

    // Out-of-range phy_mode must be rejected by both encoder and decoder
    RelayBusConfigPayload bad_cfg = cfg;
    bad_cfg.phy_mode = static_cast<RelayPhyMode>(99);
    if (relay_encode_bus_config(bad_cfg, pl, sizeof(pl)) != 0) return false;

    // Corrupt every single byte -> must reject
    for (size_t i = 0; i < env_len; ++i) {
        env[i] ^= 0x01;
        if (relay_decode_envelope(env, env_len, view)) return false;
        env[i] ^= 0x01;
    }

    // TX_SINGLE: reject BRS without FDF, reject RTR with FDF, reject trailing byte
    RelayTxSinglePayload tx{};
    tx.port = 0;
    tx.frame_flags = RELAY_FRAME_FLAG_BRS;
    tx.can_id = 0x39B;
    tx.len = 8;
    uint8_t txbuf[80]{};
    if (relay_encode_tx_single(tx, txbuf, sizeof(txbuf)) != 0) return false;

    tx.frame_flags = RELAY_FRAME_FLAG_FDF | RELAY_FRAME_FLAG_RTR;
    if (relay_encode_tx_single(tx, txbuf, sizeof(txbuf)) != 0) return false;

    tx.frame_flags = RELAY_FRAME_FLAG_FDF | RELAY_FRAME_FLAG_BRS;
    tx.len = 64;
    tx.data[0] = 0xAA;
    tx.data[63] = 0x55;
    size_t txlen = relay_encode_tx_single(tx, txbuf, sizeof(txbuf));
    if (txlen != 71) return false;
    RelayTxSinglePayload tx_out{};
    if (!relay_decode_tx_single(txbuf, txlen, tx_out)) return false;
    if (tx_out.can_id != 0x39B || tx_out.len != 64 || tx_out.data[0] != 0xAA || tx_out.data[63] != 0x55) return false;
    // Trailing garbage byte must be rejected
    if (relay_decode_tx_single(txbuf, txlen + 1, tx_out)) return false;

    // Heartbeat roundtrip
    RelayHeartbeatPayload hb{};
    hb.uptime_s = 12345;
    hb.vbat_mv = 12640;
    hb.active_plan_id = 7;
    hb.last_plan_id = 6;
    hb.last_plan_err = 0;
    hb.port_count = 2;
    hb.ports[0] = {RelayPortState::STANDBY, 0, 0, 41, 0};
    hb.ports[1] = {RelayPortState::RUNNING, 4, 2, 10, 1};
    uint8_t hbbuf[64]{};
    size_t hblen = relay_encode_heartbeat(hb, hbbuf, sizeof(hbbuf));
    if (hblen != 26) return false;
    RelayHeartbeatPayload hb_out{};
    if (!relay_decode_heartbeat(hbbuf, hblen, hb_out)) return false;
    if (hb_out.vbat_mv != 12640 || hb_out.ports[1].tx_fail_delta != 1) return false;

    // Info char roundtrip
    RelayInfoCharData info{};
    info.pairing_open = true;
    info.target_mac_suffix[0] = 0xDE;
    info.target_mac_suffix[1] = 0xAD;
    const char pid[] = "can-do-A1B2";
    for (size_t i = 0; i < sizeof(pid); ++i) info.primary_id[i] = pid[i];
    uint8_t ibuf[RELAY_INFO_CHAR_LEN]{};
    relay_encode_info_char(info, ibuf);
    RelayInfoCharData info_out{};
    if (!relay_decode_info_char(ibuf, sizeof(ibuf), info_out)) return false;
    if (!info_out.pairing_open || info_out.target_mac_suffix[0] != 0xDE || info_out.primary_id[7] != 'A') return false;

    return true;
}

constexpr bool test_42_frame_plan_chunking_and_validation() {
    RelayPlanEntry entries[42]{};
    entries[0].offset_ms = 3000;
    entries[0].port = 0;
    entries[0].can_id = 0x39B;
    entries[0].len = 8;
    entries[0].data[1] = 0x2A;
    for (uint8_t i = 1; i < 42; ++i) {
        entries[i].offset_ms = static_cast<uint16_t>(3240U + (i - 1U) * 200U);
        entries[i].port = 0;
        entries[i].can_id = 0x39B;
        entries[i].len = 8;
        entries[i].data[0] = 0x50;
        entries[i].data[7] = i;
    }

    uint8_t plan_pl[800]{};
    size_t pl_len = relay_encode_plan_install(9, 400, entries, 42, plan_pl, sizeof(plan_pl));
    if (pl_len != 719) return false; // 5 + 42*17

    uint8_t env[800]{};
    size_t env_len = relay_encode_envelope(RelayOpcode::PLAN_INSTALL, 100, plan_pl, pl_len, env, sizeof(env));
    if (env_len != 725) return false;

    // Chunk at MTU 247 (242 B payload per chunk -> 3 chunks) and reassemble via RelayChunkReassembler
    RelayChunkReassembler reasm;
    size_t off = 0;
    int chunks = 0;
    bool complete = false;
    while (off < env_len) {
        size_t take = (env_len - off > 242) ? 242 : (env_len - off);
        uint8_t pkt[244]{};
        pkt[0] = 7; // seq
        pkt[1] = static_cast<uint8_t>((off == 0 ? RELAY_CHUNK_FLAG_START : 0) |
                                      (off + take >= env_len ? RELAY_CHUNK_FLAG_END : 0));
        relay_copy_bytes(pkt + 2, env + off, take);
        complete = reasm.feed(pkt, take + 2, 999999);
        off += take;
        ++chunks;
    }
    if (chunks != 3 || !complete || reasm.size() != 725 || reasm.end_rx_us() != 999999) return false;

    RelayEnvelopeView view{};
    if (!relay_decode_envelope(reasm.data(), reasm.size(), view)) return false;

    RelayPlanHeader hdr{};
    RelayPlanEntry decoded[64]{};
    if (relay_decode_and_validate_plan(view.payload, view.payload_len, 1, 0x00, hdr, decoded, 64) != RelayPlanAckStatus::OK) {
        return false;
    }
    if (hdr.plan_id != 9 || hdr.lead_ms != 400 || hdr.entry_count != 42) return false;
    if (decoded[41].offset_ms != 11240 || decoded[41].data[7] != 41) return false;

    // Trailing garbage byte must fail
    if (relay_decode_and_validate_plan(plan_pl, pl_len + 1, 1, 0x00, hdr, decoded, 64) != RelayPlanAckStatus::ERR_LIMIT) {
        return false;
    }

    // FD frame on classic-only port must return ERR_FD_UNSUP
    RelayPlanEntry fd_e{};
    fd_e.offset_ms = 100;
    fd_e.port = 0;
    fd_e.frame_flags = RELAY_FRAME_FLAG_FDF | RELAY_FRAME_FLAG_BRS;
    fd_e.can_id = 0x123;
    fd_e.len = 64;
    uint8_t fd_pl[100]{};
    size_t fd_len = relay_encode_plan_install(10, 400, &fd_e, 1, fd_pl, sizeof(fd_pl));
    if (relay_decode_and_validate_plan(fd_pl, fd_len, 2, 0x02, hdr, decoded, 64) != RelayPlanAckStatus::ERR_FD_UNSUP) {
        return false;
    }
    if (relay_decode_and_validate_plan(fd_pl, fd_len, 2, 0x03, hdr, decoded, 64) != RelayPlanAckStatus::OK) {
        return false;
    }
    return true;
}

static_assert(test_crc_and_beacon(), "CRC16 or beacon codec failed");
static_assert(test_envelope_and_opcodes(), "Envelope or opcode codec failed");
static_assert(test_42_frame_plan_chunking_and_validation(), "42-frame plan chunking/validation failed");
"""
        with tempfile.TemporaryDirectory() as tmpdir:
            src = Path(tmpdir) / "test_relay_proto_constexpr.cpp"
            src.write_text(cpp_test, encoding="utf-8")
            for compiler in compilers:
                proc = subprocess.run(
                    [
                        str(compiler),
                        "-std=c++23",
                        "-fsyntax-only",
                        "-Wall",
                        "-Wextra",
                        f"-I{FW_MAIN / 'protocols'}",
                        str(src),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(
                    proc.returncode,
                    0,
                    f"C++ constexpr execution failed on {compiler.name}:\n{proc.stderr}",
                )


if __name__ == "__main__":
    unittest.main()
