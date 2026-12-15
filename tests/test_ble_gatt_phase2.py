#!/usr/bin/env python3
"""
Phase 2 BLE GATT Service unit tests + optional live-device bleak integration test.

Offline unit tests run automatically with:
    python -m unittest discover -s tests

Live ESP32-S3 integration test (requires `pip install bleak`):
    python tests/test_ble_gatt_phase2.py --live --phone-id <ID> --key <HEX> [--name can-do-XXXX]
"""

import argparse
import asyncio
import json
import os
import re
import sys
import unittest
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tests.test_ble_gatt_phase1 import (
    CHUNK_FLAG_END,
    CHUNK_FLAG_START,
    FramedEventReassembler,
    GATT_CHAR_AUTH_UUID,
    GATT_CHAR_INFO_UUID,
    GATT_SERVICE_UUID,
    compute_auth_mac,
    encode_framed_chunks,
)

GATT_CHAR_PROV_UUID    = "ca11d000-0006-4e47-4d50-43414e444f00"
GATT_CHAR_CATALOG_UUID = "ca11d000-0007-4e47-4d50-43414e444f00"

CONTROLLABLE_DOMAINS = {
    "switch",
    "select",
    "button",
    "lock",
    "cover",
    "light",
    "climate",
    "number",
}


def clamp_paak_params(
    enter_rssi: int = -64,
    exit_rssi: int = -82,
    exit_timeout_s: int = 10,
) -> Dict[str, int]:
    """Mirror firmware ble_gatt_srv_update_phone() PaaK clamping bounds."""
    return {
        "enter_rssi": max(-95, min(-35, int(enter_rssi))),
        "exit_rssi": max(-100, min(-45, int(exit_rssi))),
        "exit_timeout_s": max(3, min(120, int(exit_timeout_s))),
    }


def entity_is_controllable(entity: Dict[str, Any]) -> bool:
    """Mirror firmware entity_is_controllable() predicate."""
    for opt in entity.get("options") or []:
        if opt.get("action_payload") or opt.get("steps"):
            return True
    dom = (entity.get("ha_metadata") or {}).get("domain") or ""
    return dom in CONTROLLABLE_DOMAINS


def entity_in_scope(entity: Dict[str, Any], scope: str = "dashboard") -> bool:
    """Mirror firmware entity_in_scope() predicate."""
    if scope == "all":
        return True
    ctrl = entity_is_controllable(entity)
    if scope == "controllable":
        return ctrl
    dom = (entity.get("ha_metadata") or {}).get("domain") or ""
    return ctrl or dom in ("sensor", "binary_sensor")


def build_catalog_page(
    catalog: Dict[str, Any],
    *,
    req_id: int = 1,
    page: int = 0,
    page_size: int = 8,
    scope: str = "dashboard",
    if_version: str = "",
) -> Dict[str, Any]:
    """Mirror firmware handle_catalog_write() page/cache-hit response."""
    cat_ver = catalog.get("can_do_version") or "unknown"
    page = max(0, int(page))
    page_size = max(1, min(16, int(page_size)))
    if scope not in ("dashboard", "controllable", "all"):
        scope = "dashboard"

    matching = [e for e in catalog.get("commands", []) if entity_in_scope(e, scope)]
    total = len(matching)

    if if_version and if_version == cat_ver:
        return {
            "t": "catalog_not_modified",
            "id": req_id,
            "can_do_version": cat_ver,
            "scope": scope,
            "total": total,
        }

    total_pages = max(1, (total + page_size - 1) // page_size)
    start = page * page_size
    end = start + page_size
    entities_out: List[Dict[str, Any]] = []
    for e in matching[start:end]:
        ha = e.get("ha_metadata") or {}
        ctrl = entity_is_controllable(e)
        entry: Dict[str, Any] = {
            "id": e["id"],
            "name": ha.get("name") or e["id"],
            "category": e.get("category") or "",
            "domain": ha.get("domain") or "",
            "controllable": ctrl,
        }
        if ctrl:
            labels = [o["label"] for o in (e.get("options") or []) if o.get("label")]
            if labels:
                entry["options"] = labels
        entities_out.append(entry)

    return {
        "t": "catalog_page",
        "id": req_id,
        "can_do_version": cat_ver,
        "scope": scope,
        "page": page,
        "page_size": page_size,
        "total": total,
        "total_pages": total_pages,
        "done": (page + 1) >= total_pages,
        "entities": entities_out,
    }


def roundtrip_framed(obj: Dict[str, Any], seq: int, mtu: int) -> Dict[str, Any]:
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    chunks = encode_framed_chunks(raw, seq=seq, mtu=mtu)
    if not chunks:
        raise AssertionError("Expected at least one chunk")
    reasm = FramedEventReassembler()
    out: Optional[bytes] = None
    for ch in chunks:
        out = reasm.feed(ch)
    if out is None:
        raise AssertionError("Reassembler did not finish message")
    return json.loads(out.decode("utf-8"))


class TestBleGattPhase2SourceGuardrails(unittest.TestCase):
    def test_uuids_and_properties_registered(self) -> None:
        src = (REPO_ROOT / "firmware" / "main" / "net" / "ble_gatt_srv.cpp").read_text(encoding="utf-8")
        self.assertIn("CA11D000-0006-4E47-4D50-43414E444F00", src)
        self.assertIn("CA11D000-0007-4E47-4D50-43414E444F00", src)
        self.assertRegex(
            src,
            r"createCharacteristic\(\s*GATT_CHAR_PROV_UUID,\s*NIMBLE_PROPERTY::WRITE\s*\|\s*NIMBLE_PROPERTY::WRITE_ENC\s*\|\s*NIMBLE_PROPERTY::NOTIFY",
        )
        self.assertRegex(
            src,
            r"createCharacteristic\(\s*GATT_CHAR_CATALOG_UUID,\s*NIMBLE_PROPERTY::WRITE\s*\|\s*NIMBLE_PROPERTY::WRITE_ENC\s*\|\s*NIMBLE_PROPERTY::NOTIFY",
        )

    def test_no_new_freertos_tasks_in_ble_gatt_srv(self) -> None:
        src = (REPO_ROOT / "firmware" / "main" / "net" / "ble_gatt_srv.cpp").read_text(encoding="utf-8")
        self.assertNotIn("xTaskCreate", src)

    def test_sdkconfig_memory_and_cccd_guardrails(self) -> None:
        for fname in ("sdkconfig.defaults.esp32s3", "sdkconfig.defaults.s3_devkit"):
            cfg = (REPO_ROOT / "firmware" / fname).read_text(encoding="utf-8")
            self.assertIn("CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=256", cfg)
            m = re.search(r"^CONFIG_BT_NIMBLE_MAX_CCCDS=(\d+)", cfg, flags=re.MULTILINE)
            self.assertIsNotNone(m, f"Missing CONFIG_BT_NIMBLE_MAX_CCCDS in {fname}")
            self.assertGreaterEqual(int(m.group(1)), 24)

    def test_can_entity_uses_compact_category_idx(self) -> None:
        types_h = (REPO_ROOT / "firmware" / "main" / "core" / "types.h").read_text(encoding="utf-8")
        self.assertIn("uint8_t category_idx = 0;", types_h)
        self.assertNotRegex(types_h, r"struct CanEntity\s*\{[^}]*std::string\s+category\s*;",)


class TestBleGattPhase2ProvisioningFraming(unittest.TestCase):
    def test_wifi_scan_paginated_chunks_roundtrip(self) -> None:
        aps = [
            {"ssid": f"HomeNet_{i:02d}", "rssi": -45 - i * 2, "auth": 3, "known": i == 0}
            for i in range(20)
        ]
        page_size = 8
        total_pages = (len(aps) + page_size - 1) // page_size
        self.assertEqual(total_pages, 3)

        for mtu in (247, 23):
            collected: List[Dict[str, Any]] = []
            for p in range(total_pages):
                msg = {
                    "t": "wifi_scan_result",
                    "id": 11,
                    "page": p,
                    "pages": total_pages,
                    "done": (p + 1) == total_pages,
                    "networks": aps[p * page_size : (p + 1) * page_size],
                }
                decoded = roundtrip_framed(msg, seq=p + 1, mtu=mtu)
                self.assertEqual(decoded["t"], "wifi_scan_result")
                self.assertEqual(decoded["page"], p)
                self.assertEqual(decoded["done"], p == total_pages - 1)
                collected.extend(decoded["networks"])
            self.assertEqual(collected, aps)

    def test_wifi_status_transitions_and_no_password_leak(self) -> None:
        connecting = {
            "t": "wifi_status",
            "id": 21,
            "state": "connecting",
            "ssid": "GarageWiFi",
            "ip": "",
            "rssi": 0,
            "mdns": "can-do-1234.local",
            "ap_active": True,
            "ap_ssid": "CAN-Do-1234",
        }
        connected = {
            "t": "wifi_status",
            "id": 21,
            "state": "connected",
            "ssid": "GarageWiFi",
            "ip": "192.168.1.42",
            "rssi": -58,
            "mdns": "can-do-1234.local",
            "ap_active": False,
            "ap_ssid": "CAN-Do-1234",
            "known": [{"ssid": "GarageWiFi", "priority": 80}],
        }
        failed = {
            "t": "wifi_status",
            "id": 22,
            "state": "failed",
            "ssid": "WrongNet",
            "ip": "",
            "rssi": 0,
            "mdns": "can-do-1234.local",
            "ap_active": True,
            "ap_ssid": "CAN-Do-1234",
            "error": "Authentication failed — check your Wi-Fi password",
        }
        for seq, payload in enumerate((connecting, connected, failed), start=1):
            for mtu in (247, 23):
                decoded = roundtrip_framed(payload, seq=seq, mtu=mtu)
                self.assertEqual(decoded, payload)
                for kn in decoded.get("known", []):
                    self.assertNotIn("password", kn)

    def test_set_paak_clamping_bounds(self) -> None:
        self.assertEqual(
            clamp_paak_params(enter_rssi=-10, exit_rssi=-150, exit_timeout_s=999),
            {"enter_rssi": -35, "exit_rssi": -100, "exit_timeout_s": 120},
        )
        self.assertEqual(
            clamp_paak_params(enter_rssi=-120, exit_rssi=-10, exit_timeout_s=0),
            {"enter_rssi": -95, "exit_rssi": -45, "exit_timeout_s": 3},
        )


class TestBleGattPhase2CatalogSummary(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        catalog_path = REPO_ROOT / "catalog" / "can_do_catalog.json"
        cls.catalog = json.loads(catalog_path.read_text(encoding="utf-8"))

    def test_catalog_version_cache_hit(self) -> None:
        ver = self.catalog.get("can_do_version")
        self.assertTrue(ver)
        resp = build_catalog_page(self.catalog, req_id=5, if_version=ver)
        self.assertEqual(resp["t"], "catalog_not_modified")
        self.assertEqual(resp["can_do_version"], ver)
        raw = json.dumps(resp, separators=(",", ":")).encode("utf-8")
        self.assertLess(len(raw), 120)
        chunks = encode_framed_chunks(raw, seq=1, mtu=247)
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0][1], CHUNK_FLAG_START | CHUNK_FLAG_END)

    def test_catalog_full_pagination_and_framing_roundtrip(self) -> None:
        for scope in ("dashboard", "controllable"):
            seen_ids: List[str] = []
            page = 0
            while True:
                resp = build_catalog_page(self.catalog, req_id=100 + page, page=page, page_size=8, scope=scope)
                decoded_247 = roundtrip_framed(resp, seq=page & 0xFF, mtu=247)
                decoded_23 = roundtrip_framed(resp, seq=page & 0xFF, mtu=23)
                self.assertEqual(decoded_247, resp)
                self.assertEqual(decoded_23, resp)
                self.assertEqual(decoded_247["can_do_version"], self.catalog["can_do_version"])

                for ent in decoded_247["entities"]:
                    self.assertIn("id", ent)
                    self.assertIn("name", ent)
                    self.assertIn("category", ent)
                    self.assertIn("domain", ent)
                    self.assertIn("controllable", ent)
                    seen_ids.append(ent["id"])

                if decoded_247["done"]:
                    self.assertEqual(page + 1, decoded_247["total_pages"])
                    self.assertEqual(len(seen_ids), decoded_247["total"])
                    break
                page += 1

            self.assertEqual(len(seen_ids), len(set(seen_ids)), f"Duplicate entity IDs in scope={scope}")
            self.assertGreater(len(seen_ids), 20)


async def run_live_test(device_name: Optional[str], phone_id: str, key_hex: str) -> int:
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
            found = dev
            break

    if not found:
        print("FAIL: No advertising CAN Do peripheral found.")
        return 1

    async with BleakClient(found, pair=(sys.platform != "darwin")) as client:
        info = json.loads((await client.read_gatt_char(GATT_CHAR_INFO_UUID)).decode())
        print(f"PASS: DEVICE_INFO = {info}")

        auth_q: asyncio.Queue[Dict] = asyncio.Queue()
        prov_q: asyncio.Queue[Dict] = asyncio.Queue()
        cat_q: asyncio.Queue[Dict] = asyncio.Queue()
        prov_reasm = FramedEventReassembler()
        cat_reasm = FramedEventReassembler()

        def on_auth(_s: int, data: bytearray) -> None:
            auth_q.put_nowait(json.loads(data.decode()))

        def on_prov(_s: int, data: bytearray) -> None:
            msg = prov_reasm.feed(bytes(data))
            if msg is not None:
                prov_q.put_nowait(json.loads(msg.decode()))

        def on_cat(_s: int, data: bytearray) -> None:
            msg = cat_reasm.feed(bytes(data))
            if msg is not None:
                cat_q.put_nowait(json.loads(msg.decode()))

        await client.start_notify(GATT_CHAR_AUTH_UUID, on_auth)
        await client.start_notify(GATT_CHAR_PROV_UUID, on_prov)
        await client.start_notify(GATT_CHAR_CATALOG_UUID, on_cat)

        nonce_info = json.loads((await client.read_gatt_char(GATT_CHAR_AUTH_UUID)).decode())
        mac = compute_auth_mac(key_hex, nonce_info["nonce"])
        await client.write_gatt_char(
            GATT_CHAR_AUTH_UUID,
            json.dumps({"op": "auth", "phone_id": phone_id, "mac": mac}).encode(),
            response=True,
        )
        auth_resp = await asyncio.wait_for(auth_q.get(), timeout=5.0)
        if auth_resp.get("t") != "auth_ok":
            print(f"FAIL: Auth failed: {auth_resp}")
            return 1
        print(f"PASS: Authenticated as {auth_resp}")

        # 1. Provisioning: wifi_status
        await client.write_gatt_char(
            GATT_CHAR_PROV_UUID,
            json.dumps({"op": "wifi_status", "id": 1}).encode(),
            response=True,
        )
        wstatus = await asyncio.wait_for(prov_q.get(), timeout=5.0)
        print(f"PASS: wifi_status = {wstatus}")

        # 2. Catalog Summary: meta + page 0 + cache hit
        await client.write_gatt_char(
            GATT_CHAR_CATALOG_UUID,
            json.dumps({"op": "meta", "id": 2}).encode(),
            response=True,
        )
        meta = await asyncio.wait_for(cat_q.get(), timeout=5.0)
        print(f"PASS: catalog_meta = {meta}")

        await client.write_gatt_char(
            GATT_CHAR_CATALOG_UUID,
            json.dumps({"op": "page", "id": 3, "page": 0, "page_size": 8}).encode(),
            response=True,
        )
        pg0 = await asyncio.wait_for(cat_q.get(), timeout=5.0)
        print(f"PASS: catalog_page 0 returned {len(pg0.get('entities', []))} entities (ver={pg0.get('can_do_version')})")

        await client.write_gatt_char(
            GATT_CHAR_CATALOG_UUID,
            json.dumps({"op": "page", "id": 4, "page": 0, "if_version": pg0.get("can_do_version", "")}).encode(),
            response=True,
        )
        hit = await asyncio.wait_for(cat_q.get(), timeout=5.0)
        print(f"PASS: catalog cache hit = {hit}")

    return 0


if __name__ == "__main__":
    if "--live" in sys.argv:
        parser = argparse.ArgumentParser(description="Live BLE GATT Phase 2 test")
        parser.add_argument("--live", action="store_true")
        parser.add_argument("--name", default=None)
        parser.add_argument("--phone-id", required=True)
        parser.add_argument("--key", required=True)
        args = parser.parse_args()
        sys.exit(asyncio.run(run_live_test(args.name, args.phone_id, args.key)))
    unittest.main()
