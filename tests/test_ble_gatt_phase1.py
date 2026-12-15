#!/usr/bin/env python3
"""
Phase 1 BLE GATT Service unit tests + optional live-device bleak integration test.

Offline unit tests run automatically with:
    python -m unittest discover -s tests

Live ESP32-S3 integration test (requires `pip install bleak`):
    python tests/test_ble_gatt_phase1.py --live [--name can-do-XXXX] [--pair]
"""

import argparse
import asyncio
import hashlib
import hmac
import json
import sys
import unittest
from typing import Dict, List, Optional, Tuple

GATT_SERVICE_UUID    = "ca11d000-0001-4e47-4d50-43414e444f00"
GATT_CHAR_INFO_UUID  = "ca11d000-0002-4e47-4d50-43414e444f00"
GATT_CHAR_AUTH_UUID  = "ca11d000-0003-4e47-4d50-43414e444f00"
GATT_CHAR_CMD_UUID   = "ca11d000-0004-4e47-4d50-43414e444f00"
GATT_CHAR_STATE_UUID = "ca11d000-0005-4e47-4d50-43414e444f00"

CHUNK_FLAG_START = 0x01
CHUNK_FLAG_END   = 0x02


def compute_auth_mac(key_hex: str, nonce_hex: str) -> str:
    """Compute firmware-compatible HMAC-SHA256(key, nonce) lowercase hex string."""
    key_bytes = bytes.fromhex(key_hex)
    nonce_bytes = bytes.fromhex(nonce_hex)
    if len(key_bytes) != 32:
        raise ValueError("BLE phone key must be 32 bytes (64 hex chars)")
    if len(nonce_bytes) != 16:
        raise ValueError("BLE auth nonce must be 16 bytes (32 hex chars)")
    return hmac.new(key_bytes, nonce_bytes, hashlib.sha256).hexdigest()


def encode_framed_chunks(payload: bytes, seq: int, mtu: int = 247) -> List[bytes]:
    """Mirror firmware send_framed_event() 2-byte [seq, flags] chunk framing."""
    max_chunk = (mtu - 5) if mtu > 23 else 18
    max_chunk = min(max_chunk, 246)
    chunks: List[bytes] = []
    offset = 0
    total = len(payload)
    if total == 0:
        return chunks
    while offset < total:
        take = min(max_chunk, total - offset)
        flags = 0
        if offset == 0:
            flags |= CHUNK_FLAG_START
        if offset + take >= total:
            flags |= CHUNK_FLAG_END
        chunks.append(bytes([seq & 0xFF, flags]) + payload[offset:offset + take])
        offset += take
    return chunks


class FramedEventReassembler:
    """Reassembles 2-byte [seq, flags] framed notifications from EVENT_STATE."""

    def __init__(self) -> None:
        self._active_seq: Optional[int] = None
        self._buf = bytearray()

    def feed(self, packet: bytes) -> Optional[bytes]:
        if len(packet) < 2:
            raise ValueError("Packet shorter than 2-byte chunk header")
        seq = packet[0]
        flags = packet[1]
        body = packet[2:]

        if flags & CHUNK_FLAG_START:
            self._active_seq = seq
            self._buf = bytearray(body)
        else:
            if self._active_seq is None or seq != self._active_seq:
                self._active_seq = None
                self._buf.clear()
                raise ValueError(f"Unexpected continuation chunk seq={seq} (active={self._active_seq})")
            self._buf.extend(body)

        if flags & CHUNK_FLAG_END:
            completed = bytes(self._buf)
            self._active_seq = None
            self._buf.clear()
            return completed
        return None


class TestBleGattProtocol(unittest.TestCase):
    def test_single_packet_roundtrip(self) -> None:
        msg = json.dumps({"t": "ack", "id": 7, "ok": True}, separators=(",", ":")).encode()
        chunks = encode_framed_chunks(msg, seq=1, mtu=247)
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0][0], 1)
        self.assertEqual(chunks[0][1], CHUNK_FLAG_START | CHUNK_FLAG_END)

        reasm = FramedEventReassembler()
        out = reasm.feed(chunks[0])
        self.assertEqual(out, msg)

    def test_multi_packet_roundtrip_default_mtu(self) -> None:
        states = {f"entity_{i}": f"value_{i}" for i in range(12)}
        msg = json.dumps({"t": "sync", "id": 2, "states": states}, separators=(",", ":")).encode()
        chunks = encode_framed_chunks(msg, seq=42, mtu=23)
        self.assertGreater(len(chunks), 3)
        self.assertEqual(chunks[0][1], CHUNK_FLAG_START)
        self.assertEqual(chunks[1][1], 0x00)
        self.assertEqual(chunks[-1][1], CHUNK_FLAG_END)

        reasm = FramedEventReassembler()
        result = None
        for ch in chunks:
            result = reasm.feed(ch)
        self.assertEqual(result, msg)
        self.assertEqual(json.loads(result.decode())["states"], states)

    def test_rejects_out_of_order_continuation(self) -> None:
        reasm = FramedEventReassembler()
        self.assertIsNone(reasm.feed(bytes([5, CHUNK_FLAG_START]) + b'{"t":"sync"'))
        with self.assertRaises(ValueError):
            reasm.feed(bytes([6, CHUNK_FLAG_END]) + b"}")

    def test_hmac_sha256_auth_vector(self) -> None:
        key_hex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
        nonce_hex = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
        mac = compute_auth_mac(key_hex, nonce_hex)
        self.assertEqual(len(mac), 64)
        expected = hmac.new(bytes.fromhex(key_hex), bytes.fromhex(nonce_hex), hashlib.sha256).hexdigest()
        self.assertEqual(mac, expected)

    def test_hmac_validates_lengths(self) -> None:
        with self.assertRaises(ValueError):
            compute_auth_mac("abcd", "00" * 16)
        with self.assertRaises(ValueError):
            compute_auth_mac("00" * 32, "abcd")


async def run_live_test(device_name: Optional[str], do_pair: bool, phone_id: Optional[str], key_hex: Optional[str]) -> int:
    try:
        from bleak import BleakClient, BleakScanner
    except ImportError:
        print("ERROR: bleak is not installed. Run: pip install bleak", file=sys.stderr)
        return 2

    print(f"Scanning for CAN Do BLE GATT service ({GATT_SERVICE_UUID})...")
    found = None
    devices = await BleakScanner.discover(timeout=8.0, return_adv=True)
    for dev, adv in devices.values():
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        if GATT_SERVICE_UUID in uuids:
            if device_name and (dev.name or "").lower() != device_name.lower():
                continue
            found = (dev, adv)
            break

    if not found:
        print("FAIL: No advertising CAN Do peripheral found.")
        return 1

    dev, adv = found
    print(f"PASS: Found {dev.name} ({dev.address}) RSSI={adv.rssi} mfg={adv.manufacturer_data}")

    async with BleakClient(dev, pair=(sys.platform != "darwin")) as client:
        info_raw = await client.read_gatt_char(GATT_CHAR_INFO_UUID)
        info = json.loads(info_raw.decode())
        print(f"PASS: DEVICE_INFO = {info}")

        auth_events: asyncio.Queue[Dict] = asyncio.Queue()
        state_events: asyncio.Queue[Dict] = asyncio.Queue()
        reasm = FramedEventReassembler()

        def on_auth_notify(_sender: int, data: bytearray) -> None:
            auth_events.put_nowait(json.loads(data.decode()))

        def on_state_notify(_sender: int, data: bytearray) -> None:
            msg = reasm.feed(bytes(data))
            if msg is not None:
                state_events.put_nowait(json.loads(msg.decode()))

        await client.start_notify(GATT_CHAR_AUTH_UUID, on_auth_notify)
        await client.start_notify(GATT_CHAR_STATE_UUID, on_state_notify)

        nonce_raw = await client.read_gatt_char(GATT_CHAR_AUTH_UUID)
        nonce_info = json.loads(nonce_raw.decode())
        print(f"PASS: AUTH read = {nonce_info}")
        if "err" in nonce_info:
            print(f"FAIL: Auth read returned error: {nonce_info}")
            return 1

        if do_pair:
            pair_req = json.dumps({"op": "pair", "name": "BleakTest"}).encode()
            await client.write_gatt_char(GATT_CHAR_AUTH_UUID, pair_req, response=True)
            pair_resp = await asyncio.wait_for(auth_events.get(), timeout=5.0)
            print(f"PASS: Pair response = {pair_resp}")
            if pair_resp.get("t") != "pair_ok":
                return 1
            phone_id = pair_resp["phone_id"]
            key_hex = pair_resp["key"]
        else:
            if not phone_id or not key_hex:
                print("NOTE: Pass --pair or --phone-id + --key to test authenticated commands.")
                return 0
            mac = compute_auth_mac(key_hex, nonce_info["nonce"])
            auth_req = json.dumps({"op": "auth", "phone_id": phone_id, "mac": mac}).encode()
            await client.write_gatt_char(GATT_CHAR_AUTH_UUID, auth_req, response=True)
            auth_resp = await asyncio.wait_for(auth_events.get(), timeout=5.0)
            print(f"PASS: Auth response = {auth_resp}")
            if auth_resp.get("t") != "auth_ok":
                return 1

        # Ping + state_sync over authenticated COMMAND
        await client.write_gatt_char(GATT_CHAR_CMD_UUID, json.dumps({"op": "ping", "id": 1}).encode(), response=True)
        pong = await asyncio.wait_for(state_events.get(), timeout=5.0)
        print(f"PASS: Ping/Pong = {pong}")

        await client.write_gatt_char(GATT_CHAR_CMD_UUID, json.dumps({"op": "state_sync", "id": 2}).encode(), response=True)
        sync_resp = await asyncio.wait_for(state_events.get(), timeout=5.0)
        print(f"PASS: state_sync returned {len(sync_resp.get('states', {}))} entity states")

    return 0


if __name__ == "__main__":
    if "--live" in sys.argv:
        parser = argparse.ArgumentParser(description="Live BLE GATT Phase 1 test")
        parser.add_argument("--live", action="store_true")
        parser.add_argument("--name", default=None)
        parser.add_argument("--pair", action="store_true")
        parser.add_argument("--phone-id", default=None)
        parser.add_argument("--key", default=None)
        args = parser.parse_args()
        sys.exit(asyncio.run(run_live_test(args.name, args.pair, args.phone_id, args.key)))
    unittest.main()
