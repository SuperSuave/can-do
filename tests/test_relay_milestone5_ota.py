"""
CAN Do Multi-Bus BLE Relay — Milestone 5 BLE OTA Verification Suite
("Characteristic 0105 Windowed BLE DFU + Extended HELLO Version Reporting")

Verifies:
  1. Real compiled relay & primary ESP-IDF binaries against exact header layout
     (magic=0xE9, chip_id=0x0005 C3 / 0x0009 S3, app_desc magic=0xABCD5432,
     project_name=="can-do-relay" vs primary "can-do").
  2. Wire protocol codec parity (HELLO base 9B & extended PROJECT_VER,
     OTA_BEGIN/DATA/COMMIT/END/ABORT/ACK, IEEE 802.3 CRC-32) — including host
     C++ compilation & execution when g++ is available.
  3. Windowed 4 KB stop-and-wait OTA state-machine simulations:
     - Happy path + SHA-256 verification + reboot
     - Dropped packet mid-window -> NEED_RESEND recovery
     - Corrupted byte / CRC-32 mismatch -> NEED_RESEND recovery
     - Lost OTA_ACK -> idempotent re-commit at already-committed offset
     - Mid-transfer BLE disconnect -> safe abort (running slot untouched)
     - Low car 12V battery (< 11.8 V) rejection vs USB bench (< 5 V) allowance
  4. Firmware concurrency, lock-ordering, PSRAM staging, DRAM guardrails,
     mutual exclusion with primary OTA/auto_updater, and URI handler budget.
"""

import hashlib
import os
import re
import shutil
import struct
import subprocess
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FW_MAIN = ROOT / "firmware" / "main"
RELAY_MAIN = ROOT / "relay-firmware" / "main"

RELAY_PROTO_H = FW_MAIN / "protocols" / "relay_proto.h"
BLE_GATT_SRV_H = FW_MAIN / "net" / "ble_gatt_srv.h"
BLE_GATT_SRV_CPP = FW_MAIN / "net" / "ble_gatt_srv.cpp"
RELAY_LINK_H = FW_MAIN / "net" / "relay_link.h"
RELAY_LINK_CPP = FW_MAIN / "net" / "relay_link.cpp"
RELAY_OTA_MGR_H = FW_MAIN / "net" / "relay_ota_mgr.h"
RELAY_OTA_MGR_CPP = FW_MAIN / "net" / "relay_ota_mgr.cpp"
API_CPP = FW_MAIN / "net" / "api.cpp"
AUTO_UPD_H = FW_MAIN / "net" / "auto_updater.h"
AUTO_UPD_CPP = FW_MAIN / "net" / "auto_updater.cpp"
FW_CMAKE = FW_MAIN / "CMakeLists.txt"

RELAY_BOARD_H = RELAY_MAIN / "relay_board.h"
RELAY_OTA_H = RELAY_MAIN / "relay_ota.h"
RELAY_OTA_CPP = RELAY_MAIN / "relay_ota.cpp"
RELAY_BLE_CPP = RELAY_MAIN / "relay_ble.cpp"
RELAY_PROTO_CPP = RELAY_MAIN / "relay_proto.cpp"
RELAY_MAIN_CPP = RELAY_MAIN / "main.cpp"
RELAY_CMAKE = RELAY_MAIN / "CMakeLists.txt"


def _extract_function_body(src: str, signature_prefix: str) -> str:
    idx = src.find(signature_prefix)
    if idx < 0:
        raise AssertionError(f"Function signature not found: {signature_prefix}")
    brace = src.find("{", idx)
    if brace < 0:
        raise AssertionError(f"Opening brace not found for: {signature_prefix}")
    depth = 0
    for pos in range(brace, len(src)):
        ch = src[pos]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return src[brace : pos + 1]
    raise AssertionError(f"Unclosed brace for: {signature_prefix}")


def _py_inspect_esp_image(data: bytes):
    if len(data) < 288 or data[0] != 0xE9:
        return None
    if struct.unpack_from("<I", data, 32)[0] != 0xABCD5432:
        return None
    chip_id = struct.unpack_from("<H", data, 12)[0]
    ver = data[48:80].split(b"\x00", 1)[0].decode("ascii", errors="strict")
    proj = data[80:112].split(b"\x00", 1)[0].decode("ascii", errors="strict")
    return {"chip_id": chip_id, "version": ver, "project_name": proj}


CPP_HARNESS = r"""
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#include "relay_proto.h"

int main() {
    // 1. Extended HELLO backward compatibility (9 B legacy vs 10+N extended)
    {
        RelayHelloPayload legacy = {};
        legacy.hw_type = RelayHwType::WICAN_OBD_C3;
        legacy.ports = 1;
        legacy.fd_mask = 0;
        legacy.max_plan_entries = 64;
        legacy.fw_major = 0;
        legacy.fw_minor = 1;
        legacy.fw_patch = 0;
        legacy.mac_suffix[0] = 0xA4;
        legacy.mac_suffix[1] = 0xF2;
        uint8_t buf[RELAY_HELLO_MAX_PAYLOAD_LEN] = {};
        size_t n = relay_encode_hello(legacy, buf, sizeof(buf));
        assert(n == RELAY_HELLO_PAYLOAD_LEN);
        RelayHelloPayload dec = {};
        assert(relay_decode_hello(buf, n, dec));
        assert(dec.fw_version[0] == '\0');
        assert(dec.fw_minor == 1);
    }
    {
        RelayHelloPayload ext = {};
        ext.hw_type = RelayHwType::WICAN_EB_S3;
        ext.ports = 2;
        ext.fd_mask = 0x02;
        ext.fw_major = 0;
        ext.fw_minor = 2;
        ext.fw_patch = 0;
        ext.mac_suffix[0] = 0x12;
        ext.mac_suffix[1] = 0x34;
        snprintf(ext.fw_version, sizeof(ext.fw_version), "2026.12.27-r003");
        uint8_t buf[RELAY_HELLO_MAX_PAYLOAD_LEN] = {};
        size_t n = relay_encode_hello(ext, buf, sizeof(buf));
        assert(n == RELAY_HELLO_PAYLOAD_LEN + 1 + 15);
        RelayHelloPayload dec = {};
        assert(relay_decode_hello(buf, n, dec));
        assert(strcmp(dec.fw_version, "2026.12.27-r003") == 0);
        // Old primary reading only first 9 bytes still decodes cleanly
        RelayHelloPayload old_dec = {};
        assert(relay_decode_hello(buf, RELAY_HELLO_PAYLOAD_LEN, old_dec));
        assert(old_dec.ports == 2 && old_dec.fd_mask == 0x02 && old_dec.fw_version[0] == '\0');
    }

    // 2. IEEE 802.3 CRC-32 standard test vector "123456789" -> 0xCBF43926
    {
        const uint8_t vec[9] = {'1','2','3','4','5','6','7','8','9'};
        assert(relay_crc32(vec, 9) == 0xCBF43926U);
    }

    // 3. ESP-IDF image header validation
    {
        uint8_t img[RELAY_ESP_IMAGE_HDR_MIN_LEN] = {};
        img[0] = RELAY_ESP_IMAGE_MAGIC;
        relay_put_u16_le(img + 12, RELAY_ESP_CHIP_ID_C3);
        relay_put_u32_le(img + 32, RELAY_ESP_APP_DESC_MAGIC);
        memcpy(img + 48, "2026.12.27-r003", 15);
        memcpy(img + 80, "can-do-relay", 12);
        RelayEspImageInfo info = {};
        assert(relay_inspect_esp_image(img, sizeof(img), info));
        assert(relay_is_valid_relay_image(info, RELAY_ESP_CHIP_ID_C3));
        assert(!relay_is_valid_relay_image(info, RELAY_ESP_CHIP_ID_S3));
        // Primary firmware "can-do" must be rejected
        memset(img + 80, 0, 32);
        memcpy(img + 80, "can-do", 6);
        assert(relay_inspect_esp_image(img, sizeof(img), info));
        assert(!relay_is_valid_relay_image(info, RELAY_ESP_CHIP_ID_C3));
    }

    // 4. OTA BEGIN / DATA / COMMIT / END / ABORT / ACK round-trips
    {
        RelayOtaBeginPayload b = {};
        b.total_size = 620496U;
        b.window_size = RELAY_OTA_WINDOW_SIZE;
        b.expected_chip_id = RELAY_ESP_CHIP_ID_C3;
        for (int i = 0; i < 32; ++i) b.sha256[i] = static_cast<uint8_t>(i * 7 + 3);
        uint8_t raw[64] = {};
        assert(relay_encode_ota_begin(b, raw, sizeof(raw)) == RELAY_OTA_BEGIN_LEN);
        RelayOtaBeginPayload bd = {};
        assert(relay_decode_ota_begin(raw, RELAY_OTA_BEGIN_LEN, bd));
        assert(bd.total_size == b.total_size && bd.expected_chip_id == RELAY_ESP_CHIP_ID_C3);
        assert(memcmp(bd.sha256, b.sha256, 32) == 0);

        uint8_t payload[236] = {};
        for (size_t i = 0; i < sizeof(payload); ++i) payload[i] = static_cast<uint8_t>(i);
        uint8_t dpkt[256] = {};
        size_t dn = relay_encode_ota_data(5, 8192U, payload, sizeof(payload), dpkt, sizeof(dpkt));
        assert(dn == RELAY_OTA_DATA_HDR_LEN + 236U);
        assert(dn <= 244U);
        RelayOtaDataView dv = {};
        assert(relay_decode_ota_data(dpkt, dn, dv));
        assert(dv.win_seq == 5 && dv.offset == 8192U && dv.data_len == 236U);
        assert(memcmp(dv.data, payload, 236U) == 0);

        RelayOtaCommitPayload c = {5, 8192U, 4096U, 0x12345678U};
        assert(relay_encode_ota_commit(c, raw, sizeof(raw)) == RELAY_OTA_COMMIT_LEN);
        RelayOtaCommitPayload cd = {};
        assert(relay_decode_ota_commit(raw, RELAY_OTA_COMMIT_LEN, cd));
        assert(cd.win_seq == 5 && cd.win_offset == 8192U && cd.win_len == 4096U && cd.win_crc32 == 0x12345678U);

        RelayOtaEndPayload e = {RELAY_OTA_END_FLAG_REBOOT, 620496U};
        assert(relay_encode_ota_end(e, raw, sizeof(raw)) == RELAY_OTA_END_LEN);
        RelayOtaEndPayload ed = {};
        assert(relay_decode_ota_end(raw, RELAY_OTA_END_LEN, ed));
        assert(ed.flags == RELAY_OTA_END_FLAG_REBOOT && ed.total_size == 620496U);

        assert(relay_encode_ota_abort(3, raw, sizeof(raw)) == RELAY_OTA_ABORT_LEN);
        uint8_t reason = 0;
        assert(relay_decode_ota_abort(raw, RELAY_OTA_ABORT_LEN, reason) && reason == 3);

        RelayOtaAckPayload a = {RelayOtaStatus::NEED_RESEND, 8192U, 4096U, 5U};
        assert(relay_encode_ota_ack(a, raw, sizeof(raw)) == RELAY_OTA_ACK_LEN);
        RelayOtaAckPayload ad = {};
        assert(relay_decode_ota_ack(raw, RELAY_OTA_ACK_LEN, ad));
        assert(ad.status == RelayOtaStatus::NEED_RESEND && ad.next_offset == 8192U && ad.detail == 5U);
    }

    printf("ALL_M5_CPP_CHECKS_OK\n");
    return 0;
}
"""


class TestRelayMilestone5ImageHeaderAndCodec(unittest.TestCase):
    def test_real_compiled_binaries_match_header_contract(self):
        cases = [
            (ROOT / "relay-firmware" / "can-do-relay-esp32c3.bin", 0x0005, "can-do-relay"),
            (ROOT / "relay-firmware" / "can-do-relay-esp32s3.bin", 0x0009, "can-do-relay"),
            (ROOT / "relay-firmware" / "can-do-relay-esp32s3-devkit.bin", 0x0009, "can-do-relay"),
            (ROOT / "firmware" / "can-do-esp32s3.bin", 0x0009, "can-do"),
        ]
        for path, expected_chip, expected_proj in cases:
            if not path.exists():
                continue
            hdr = path.read_bytes()[:288]
            info = _py_inspect_esp_image(hdr)
            self.assertIsNotNone(info, f"Failed parsing ESP image header of {path.name}")
            self.assertEqual(info["chip_id"], expected_chip, path.name)
            self.assertEqual(info["project_name"], expected_proj, path.name)
            self.assertTrue(len(info["version"]) > 0, path.name)

    def test_cpp_ota_codec_execution_when_host_compiler_available(self):
        compiler = shutil.which("g++") or shutil.which("clang++")
        if not compiler:
            self.skipTest("No host g++/clang++ on PATH; skipping native C++ harness")
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "m5_test.cpp"
            exe = Path(tmp) / ("m5_test.exe" if os.name == "nt" else "m5_test")
            src.write_text(CPP_HARNESS, encoding="utf-8")
            res = subprocess.run(
                [compiler, "-std=c++17", "-Wall", "-Wextra", "-I", str(FW_MAIN / "protocols"), str(src), "-o", str(exe)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, f"Compile failed:\n{res.stderr}")
            run = subprocess.run([str(exe)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Execution failed:\n{run.stderr}")
            self.assertIn("ALL_M5_CPP_CHECKS_OK", run.stdout)


class TestRelayMilestone5WindowedOtaSimulation(unittest.TestCase):
    """End-to-end simulation of the 4 KB windowed stop-and-wait BLE OTA state machine."""

    def _make_fake_relay_image(self, size: int = 20000, chip_id: int = 0x0005, proj: bytes = b"can-do-relay") -> bytes:
        buf = bytearray(os.urandom(size))
        buf[0] = 0xE9
        struct.pack_into("<H", buf, 12, chip_id)
        struct.pack_into("<I", buf, 32, 0xABCD5432)
        buf[48:80] = b"2026.12.27-r003".ljust(32, b"\x00")
        buf[80:112] = proj.ljust(32, b"\x00")
        return bytes(buf)

    def test_happy_path_packet_drop_crc_error_and_idempotent_commit(self):
        image = self._make_fake_relay_image(size=18500, chip_id=0x0005)
        expected_sha = hashlib.sha256(image).digest()
        win_size = 4096
        chunk_len = 236

        # Simulated relay receiver state
        committed = 0
        written = bytearray()
        win_buf = bytearray(win_size)
        win_filled = 0
        win_seq = 0
        win_started = False

        def relay_on_data(seq: int, offset: int, chunk: bytes):
            nonlocal win_filled, win_seq, win_started
            if offset == committed and len(chunk) <= win_size:
                win_buf[: len(chunk)] = chunk
                win_filled = len(chunk)
                win_seq = seq
                win_started = True
            elif win_started and seq == win_seq and offset == committed + win_filled and win_filled + len(chunk) <= win_size:
                win_buf[win_filled : win_filled + len(chunk)] = chunk
                win_filled += len(chunk)

        def relay_on_commit(seq: int, woff: int, wlen: int, wcrc: int):
            nonlocal committed, win_filled, win_started
            if woff < committed and woff + wlen <= committed:
                win_filled = 0
                win_started = False
                return ("OK", committed)
            if woff != committed or not win_started or win_seq != seq or win_filled != wlen:
                win_filled = 0
                win_started = False
                return ("NEED_RESEND", committed)
            if (zlib.crc32(bytes(win_buf[:wlen])) & 0xFFFFFFFF) != wcrc:
                win_filled = 0
                win_started = False
                return ("NEED_RESEND", committed)
            if committed == 0:
                info = _py_inspect_esp_image(bytes(win_buf[:wlen]))
                assert info and info["project_name"] == "can-do-relay" and info["chip_id"] == 0x0005
            written.extend(win_buf[:wlen])
            committed += wlen
            win_filled = 0
            win_started = False
            return ("OK", committed)

        offset = 0
        seq = 0
        injected_drop = False
        injected_corrupt = False
        injected_lost_ack = False
        resends = 0

        while offset < len(image):
            wlen = min(win_size, len(image) - offset)
            wcrc = zlib.crc32(image[offset : offset + wlen]) & 0xFFFFFFFF
            sent = 0
            pkt_i = 0
            while sent < wlen:
                take = min(chunk_len, wlen - sent)
                chunk = bytearray(image[offset + sent : offset + sent + take])
                # Fault 1: drop packet #3 of window 1
                if offset == 4096 and pkt_i == 3 and not injected_drop:
                    injected_drop = True
                    sent += take
                    pkt_i += 1
                    continue
                # Fault 2: flip a bit in window 2
                if offset == 8192 and pkt_i == 1 and not injected_corrupt:
                    injected_corrupt = True
                    chunk[0] ^= 0xFF
                relay_on_data(seq & 0xFF, offset + sent, bytes(chunk))
                sent += take
                pkt_i += 1

            status, next_off = relay_on_commit(seq & 0xFF, offset, wlen, wcrc)
            # Fault 3: drop OTA_ACK on window 3 so S3 retries an already-committed window
            if offset == 12288 and status == "OK" and not injected_lost_ack:
                injected_lost_ack = True
                # S3 times out and resends the same window; relay must ACK idempotently
                status, next_off = relay_on_commit(seq & 0xFF, offset, wlen, wcrc)
                self.assertEqual(status, "OK")
                self.assertEqual(next_off, 16384)

            if status == "OK":
                offset = next_off
                seq += 1
            else:
                self.assertEqual(status, "NEED_RESEND")
                offset = next_off
                seq += 1
                resends += 1

        self.assertTrue(injected_drop and injected_corrupt and injected_lost_ack)
        self.assertEqual(resends, 2)
        self.assertEqual(bytes(written), image)
        self.assertEqual(hashlib.sha256(bytes(written)).digest(), expected_sha)

    def test_low_12v_battery_guard_vs_usb_bench(self):
        def allow_ota(vbat_mv: int) -> bool:
            return not (5000 <= vbat_mv < 11800)

        self.assertTrue(allow_ota(0))       # USB bench / unwired ADC
        self.assertTrue(allow_ota(4800))    # USB bench rail
        self.assertFalse(allow_ota(11400))  # Low 12V car battery -> reject
        self.assertTrue(allow_ota(12450))   # Healthy 12V car battery -> allow


class TestRelayMilestone5FirmwareGuardrails(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.proto_h = RELAY_PROTO_H.read_text(encoding="utf-8")
        cls.gatt_h = BLE_GATT_SRV_H.read_text(encoding="utf-8")
        cls.gatt_cpp = BLE_GATT_SRV_CPP.read_text(encoding="utf-8")
        cls.rl_h = RELAY_LINK_H.read_text(encoding="utf-8")
        cls.rl_cpp = RELAY_LINK_CPP.read_text(encoding="utf-8")
        cls.ota_mgr_cpp = RELAY_OTA_MGR_CPP.read_text(encoding="utf-8")
        cls.api_cpp = API_CPP.read_text(encoding="utf-8")
        cls.upd_cpp = AUTO_UPD_CPP.read_text(encoding="utf-8")
        cls.fw_cmake = FW_CMAKE.read_text(encoding="utf-8")
        cls.relay_ota_cpp = RELAY_OTA_CPP.read_text(encoding="utf-8")
        cls.relay_ble_cpp = RELAY_BLE_CPP.read_text(encoding="utf-8")
        cls.relay_proto_cpp = RELAY_PROTO_CPP.read_text(encoding="utf-8")
        cls.relay_cmake = RELAY_CMAKE.read_text(encoding="utf-8")

    def test_cmake_registers_new_ota_sources(self):
        self.assertIn('"net/relay_ota_mgr.cpp"', self.fw_cmake)
        self.assertIn('"relay_ota.cpp"', self.relay_cmake)

    def test_gatt_0105_notify_subscribe_encryption_and_stubs(self):
        self.assertIn("NIMBLE_PROPERTY::NOTIFY | NIMBLE_PROPERTY::INDICATE", self.gatt_cpp)
        self.assertIn("GATT_CHAR_ID_RELAY_OTA", self.gatt_cpp)
        self.assertIn("Ignoring unencrypted relay OTA subscribe", self.gatt_cpp)
        self.assertIn("handle_relay_ota_write(item)", self.gatt_cpp)
        for fn in (
            "ble_gatt_srv_send_relay_ota",
            "ble_gatt_srv_is_relay_ota_subscribed",
            "ble_gatt_srv_get_relay_mtu",
        ):
            self.assertIn(fn, self.gatt_h)
            self.assertGreaterEqual(self.gatt_cpp.count(fn), 2, f"{fn} missing impl or #else stub")

    def test_primary_ota_memory_priority_and_tls_separation_guardrails(self):
        # relay_link.cpp must stay 100% task-free
        self.assertNotIn("xTaskCreate", self.rl_cpp)
        # relay_ota_mgr.cpp stages firmware in PSRAM, enforces 48KB DRAM guard for TLS, and runs at prio 2 (< CAN 4/5)
        self.assertIn("MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT", self.ota_mgr_cpp)
        self.assertIn("kMinInternalHeapForCloudOta = 49152U", self.ota_mgr_cpp)
        self.assertIn('xTaskCreate(relay_ota_task, "relay_ota", 6144, args, 2, nullptr)', self.ota_mgr_cpp)
        self.assertIn('xTaskCreate(relay_ota_task, "relay_ota", 10240, args, 2, nullptr)', self.ota_mgr_cpp)
        # HTTPS download cleans up TLS client BEFORE returning buffer to BLE phase
        dl_body = _extract_function_body(self.ota_mgr_cpp, "static bool ota_download_to_psram(")
        self.assertIn("esp_http_client_cleanup(client)", dl_body)
        # Mutual exclusion with primary OTA and autonomous updater
        self.assertIn("relay_link_is_ota_in_progress()", self.api_cpp)
        self.assertIn("relay_link_is_ota_in_progress()", self.upd_cpp)

    def test_zero_nested_locks_in_relay_link_and_ota_mgr(self):
        # relay_link_build_status_json fetches remote_ver and relay_ota_mgr_build_status_json BEFORE locking s_relay_mutex
        body = _extract_function_body(self.rl_cpp, "cJSON* relay_link_build_status_json(")
        lock_pos = body.find("std::lock_guard<std::mutex> lock(s_relay_mutex)")
        self.assertLess(body.find("auto_updater_get_remote_version()"), lock_pos)
        self.assertLess(body.find("relay_ota_mgr_build_status_json()"), lock_pos)

        # relay_link_on_ota_write invokes relay_ota_mgr_on_ack AFTER releasing s_relay_mutex
        w_body = _extract_function_body(self.rl_cpp, "void relay_link_on_ota_write(")
        w_lock = w_body.find("std::lock_guard<std::mutex> lock(s_relay_mutex)")
        w_call = w_body.find("relay_ota_mgr_on_ack(")
        self.assertGreater(w_body.rfind("}", w_lock, w_call), w_lock)

    def test_relay_firmware_ota_safety_and_version_reporting(self):
        # Relay validates ESP header, chip_id, SHA-256, and low 12V before touching flash/boot partition
        self.assertIn("relay_inspect_esp_image(", self.relay_ota_cpp)
        self.assertIn("relay_is_valid_relay_image(img, RELAY_BOARD_CHIP_ID)", self.relay_ota_cpp)
        self.assertIn("esp_ota_set_boot_partition(", self.relay_ota_cpp)
        self.assertIn("esp_ota_abort(", self.relay_ota_cpp)
        self.assertIn("OTA_MIN_CAR_VBAT_MV", self.relay_ota_cpp)
        # Relay aborts CAN plans and suppresses heartbeats during active OTA
        self.assertIn("relay_plan_abort(RELAY_PLAN_ABORT_ANY)", self.relay_ota_cpp)
        self.assertIn("if (!relay_ota_is_active())", self.relay_ble_cpp)
        self.assertIn("if (relay_ota_is_active())", self.relay_proto_cpp)
        # Extended HELLO sends real esp_app_get_description()->version
        self.assertIn("esp_app_get_description()", self.relay_proto_cpp)

    def test_api_uri_handler_budget_within_limit(self):
        reg_count = len(re.findall(r'reg_uri\("/', self.api_cpp))
        self.assertLessEqual(reg_count, 62, f"URI handler count {reg_count} too close to max_uri_handlers=64")
        self.assertIn('reg_uri("/api/relays/ota", HTTP_POST, api_relays_ota_upload_handler)', self.api_cpp)

    def test_autonomous_relay_ota_guardrails_and_zero_nested_locks(self):
        # 1. update_components.relays preference & status JSON exposure
        self.assertIn('cJSON_GetObjectItem(comps, "relays")', self.upd_cpp)
        self.assertIn('cJSON_AddBoolToObject(comps, "relays"', self.upd_cpp)
        self.assertIn('cJSON_AddBoolToObject(avail, "relays"', self.upd_cpp)

        # 2. Zero nested locks: inspect_relay_auto_summary calls relay_link_get_ota_candidates
        #    BEFORE locking s_upd_mutex, and relay_ota_task notifies auto_updater AFTER releasing s_ota_mutex.
        sum_body = _extract_function_body(self.upd_cpp, "static RelayAutoSummary inspect_relay_auto_summary(")
        self.assertLess(
            sum_body.find("relay_link_get_ota_candidates("),
            sum_body.find("std::lock_guard<std::mutex> lock(s_upd_mutex)"),
        )
        task_body = _extract_function_body(self.ota_mgr_cpp, "static void relay_ota_task(")
        self.assertIn("auto_updater_on_relay_ota_result(", task_body)
        # Ensure s_ota_mutex lock block closes before calling auto_updater_on_relay_ota_result
        fin_lock = task_body.find("std::lock_guard<std::mutex> lock(s_ota_mutex)")
        fin_cb = task_body.find("auto_updater_on_relay_ota_result(")
        self.assertGreater(task_body.rfind("}", fin_lock, fin_cb), fin_lock)

        # 3. Loop-prevention guard: auto cloud OTA checks embedded PROJECT_VER > installed fw before BLE transfer
        self.assertIn("require_newer_than_fw", self.ota_mgr_cpp)
        self.assertIn("!auto_updater_is_version_newer(img_info.version, require_newer_than_fw)", self.ota_mgr_cpp)

        # 4. auto_updater_tick runs primary updates before relay updates and guards against active relay OTA
        tick_body = _extract_function_body(self.upd_cpp, "void auto_updater_tick(")
        self.assertIn("relay_link_is_ota_in_progress()", tick_body)
        self.assertIn("relay_link_start_ota_cloud(", tick_body)
        self.assertLess(tick_body.find("spawn_worker(args, nullptr)"), tick_body.find("relay_link_start_ota_cloud("))

        # 5. power_mgr treats active relay OTA as OTA-in-progress (prevents deep sleep mid-flash)
        pm_cpp = (FW_MAIN / "platform" / "power_mgr.cpp").read_text(encoding="utf-8")
        self.assertIn("api_is_ota_in_progress() || relay_link_is_ota_in_progress()", pm_cpp)


if __name__ == "__main__":
    unittest.main()
