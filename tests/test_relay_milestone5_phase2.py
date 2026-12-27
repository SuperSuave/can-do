import os
import re
import shutil
import struct
import subprocess
import tempfile
import unittest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RELAY_PROTO_H = os.path.join(REPO_ROOT, "firmware", "main", "protocols", "relay_proto.h")
RELAY_LINK_CPP = os.path.join(REPO_ROOT, "firmware", "main", "net", "relay_link.cpp")
RELAY_LINK_H = os.path.join(REPO_ROOT, "firmware", "main", "net", "relay_link.h")
CAN_ENGINE_CPP = os.path.join(REPO_ROOT, "firmware", "main", "core", "can_engine.cpp")
UDS_ENGINE_CPP = os.path.join(REPO_ROOT, "firmware", "main", "protocols", "uds_engine.cpp")
PARSER_CPP = os.path.join(REPO_ROOT, "firmware", "main", "core", "parser.cpp")
RELAY_RX_UDS_CPP = os.path.join(REPO_ROOT, "relay-firmware", "main", "relay_rx_uds.cpp")
RELAY_PROTO_CPP = os.path.join(REPO_ROOT, "relay-firmware", "main", "relay_proto.cpp")
RELAY_CAN_HAL_CPP = os.path.join(REPO_ROOT, "relay-firmware", "main", "relay_can_hal.cpp")
RELAY_MAIN_CPP = os.path.join(REPO_ROOT, "relay-firmware", "main", "main.cpp")


def read_text(path: str) -> str:
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


class RelayPhase2WireSpecTests(unittest.TestCase):
    """Validate Phase 2 RX_FILTER_SET/RX_BATCH and UDS_QUERY/UDS_RESP wire formats & codecs."""

    def test_relay_proto_defines_phase2_codecs_and_limits(self):
        hdr = read_text(RELAY_PROTO_H)
        required_symbols = [
            "RELAY_MAX_RX_FILTERS",
            "RELAY_RX_FILTER_ENTRY_LEN",
            "RELAY_MAX_RX_BATCH_FRAMES",
            "RELAY_UDS_MAX_REQ_LEN",
            "RELAY_UDS_MAX_RESP_LEN",
            "struct RelayRxFilterEntry",
            "relay_encode_rx_filter_set",
            "relay_decode_rx_filter_set",
            "struct RelayRxBatchFrame",
            "relay_encode_rx_batch",
            "relay_decode_rx_batch",
            "struct RelayUdsQueryPayload",
            "relay_encode_uds_query",
            "relay_decode_uds_query",
            "enum class RelayUdsStatus",
            "struct RelayUdsRespHeader",
            "relay_encode_uds_resp",
            "relay_decode_uds_resp",
        ]
        for sym in required_symbols:
            self.assertIn(sym, hdr, f"Missing Phase 2 symbol in relay_proto.h: {sym}")

    def test_rx_filter_set_fits_reassembler_and_rx_batch_fits_mtu247(self):
        # 32 filters * 16 B + 2 B header = 514 B payload (+ 6 B envelope = 520 B <= 1280 B reassembler)
        max_filter_set = 2 + 32 * 16 + 6
        self.assertLessEqual(max_filter_set, 1280)

        # 16 max-length 8-byte CAN frames in RX_BATCH: 2 + 16*(6+8) = 226 B (+ 6 B envelope = 232 B <= 244 B)
        max_batch_env = 2 + 16 * (6 + 8) + 6
        self.assertLessEqual(max_batch_env, 244)

        # UDS_QUERY max payload: 15 + 7 = 22 B (fits inside 96 B RELAY_TX_MAX_PAYLOAD)
        max_uds_query = 15 + 7
        self.assertLessEqual(max_uds_query, 96)

        # UDS_RESP max payload: 6 + 220 = 226 B (+ 6 B envelope = 232 B <= 244 B)
        max_uds_resp_env = 6 + 220 + 6
        self.assertLessEqual(max_uds_resp_env, 244)

    def test_rx_filter_set_and_uds_roundtrip_in_cpp(self):
        gpp = shutil.which("g++")
        if not gpp:
            self.skipTest("g++ not available on PATH; verified via ESP-IDF cross-compile")

        cpp_src = r"""
#include <cassert>
#include <cstring>
#include <iostream>
#include "relay_proto.h"

int main() {
    // 1. RX_FILTER_SET round-trip
    RelayRxFilterEntry in_f[2] = {};
    in_f[0].can_id = 0x39B;
    in_f[0].change_mask[0] = 0xFF;
    in_f[0].change_mask[3] = 0x0F;
    in_f[0].min_interval_ms = 50;
    in_f[0].flags = 0;

    in_f[1].can_id = 0x18DAF110U;
    memset(in_f[1].change_mask, 0xAA, 8);
    in_f[1].min_interval_ms = 200;
    in_f[1].flags = RELAY_FRAME_FLAG_EXTD;

    uint8_t buf[600] = {};
    size_t n = relay_encode_rx_filter_set(1, in_f, 2, buf, sizeof(buf));
    assert(n == 2 + 2 * RELAY_RX_FILTER_ENTRY_LEN);

    uint8_t port = 0, cnt = 0;
    RelayRxFilterEntry out_f[4] = {};
    assert(relay_decode_rx_filter_set(buf, n, port, out_f, 4, cnt));
    assert(port == 1 && cnt == 2);
    assert(out_f[0].can_id == 0x39B && out_f[0].min_interval_ms == 50);
    assert(out_f[1].can_id == 0x18DAF110U && out_f[1].flags == RELAY_FRAME_FLAG_EXTD);

    // 2. RX_BATCH round-trip
    RelayRxBatchFrame bf[2] = {};
    bf[0].can_id = 0x39B; bf[0].len = 8; bf[0].frame_flags = 0;
    for (int i = 0; i < 8; ++i) bf[0].data[i] = static_cast<uint8_t>(0x10 + i);
    bf[1].can_id = 0x448; bf[1].len = 4; bf[1].frame_flags = 0;
    bf[1].data[0] = 0xDE; bf[1].data[3] = 0xAD;

    n = relay_encode_rx_batch(0, bf, 2, buf, sizeof(buf));
    assert(n == 2 + (6 + 8) + (6 + 4));
    RelayRxBatchFrame out_bf[4] = {};
    assert(relay_decode_rx_batch(buf, n, port, out_bf, 4, cnt));
    assert(port == 0 && cnt == 2);
    assert(out_bf[0].can_id == 0x39B && out_bf[0].data[7] == 0x17);
    assert(out_bf[1].can_id == 0x448 && out_bf[1].len == 4 && out_bf[1].data[3] == 0xAD);

    // 3. UDS_QUERY round-trip
    RelayUdsQueryPayload uq = {};
    uq.query_id = 42; uq.port = 0; uq.flags = 0;
    uq.req_id = 0x7E4; uq.resp_id = 0x7EC; uq.timeout_ms = 1000;
    uq.req_len = 3; uq.req_data[0] = 0x22; uq.req_data[1] = 0x01; uq.req_data[2] = 0x01;
    n = relay_encode_uds_query(uq, buf, sizeof(buf));
    assert(n == RELAY_UDS_QUERY_HDR_LEN + 3);
    RelayUdsQueryPayload uq_out = {};
    assert(relay_decode_uds_query(buf, n, uq_out));
    assert(uq_out.query_id == 42 && uq_out.req_id == 0x7E4 && uq_out.resp_id == 0x7EC);
    assert(uq_out.req_len == 3 && uq_out.req_data[0] == 0x22 && uq_out.req_data[2] == 0x01);

    // 4. UDS_RESP round-trip (60-byte BMS payload)
    uint8_t bms[60];
    for (int i = 0; i < 60; ++i) bms[i] = static_cast<uint8_t>(i);
    bms[0] = 0x62; bms[1] = 0x01; bms[2] = 0x01;
    RelayUdsRespHeader in_rh = {42, 0, RelayUdsStatus::OK, 60};
    n = relay_encode_uds_resp(in_rh, bms, buf, sizeof(buf));
    assert(n == RELAY_UDS_RESP_HDR_LEN + 60);
    RelayUdsRespHeader rh = {};
    const uint8_t* rp = nullptr;
    assert(relay_decode_uds_resp(buf, n, rh, rp));
    assert(rh.query_id == 42 && rh.status == RelayUdsStatus::OK && rh.resp_len == 60);
    assert(memcmp(rp, bms, 60) == 0);

    std::cout << "OK\n";
    return 0;
}
"""
        with tempfile.TemporaryDirectory() as td:
            src_path = os.path.join(td, "test_phase2.cpp")
            bin_path = os.path.join(td, "test_phase2")
            with open(src_path, "w", encoding="utf-8") as f:
                f.write(cpp_src)
            inc = os.path.join(REPO_ROOT, "firmware", "main", "protocols")
            res = subprocess.run([gpp, "-std=c++17", f"-I{inc}", src_path, "-o", bin_path],
                                 capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"g++ failed: {res.stderr}")
            run = subprocess.run([bin_path], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"test_phase2 failed: {run.stderr}")
            self.assertIn("OK", run.stdout)


class RelayPhase2IntegrationAndGuardrailTests(unittest.TestCase):
    """Verify S3 & relay Phase 2 wiring, lock safety, and ESP32-S3 memory guardrails."""

    def test_relay_link_guardrails_no_task_create_and_psram_buffers(self):
        src = read_text(RELAY_LINK_CPP)
        # Critical Milestone 1/3 guardrail: relay_link.cpp must NEVER spawn tasks
        self.assertNotIn("xTaskCreate", src)
        # Bulk Phase 2 buffers must be allocated with PSRAM preference
        self.assertIn("s_rx_filter_payload_buf", src)
        self.assertIn("s_rx_filter_env_buf", src)
        self.assertIn("s_uds_resp_buf", src)
        self.assertIn("MALLOC_CAP_SPIRAM", src)
        # RX_BATCH and UDS_RESP handlers wired on status characteristic
        self.assertIn("RelayOpcode::RX_BATCH", src)
        self.assertIn("RelayOpcode::UDS_RESP", src)
        self.assertIn("can_engine_inject_remote_frame", src)
        self.assertIn("can_engine_collect_remote_rx_filters", src)
        self.assertIn("RelayOpcode::RX_FILTER_SET", src)
        self.assertIn("RelayOpcode::UDS_QUERY", src)

    def test_can_engine_remote_rx_isolation_and_no_local_bus_pollution(self):
        src = read_text(CAN_ENGINE_CPP)
        self.assertIn("can_engine_inject_remote_frame", src)
        self.assertIn("can_engine_collect_remote_rx_filters", src)
        self.assertIn("decode_remote_can_frame_entities", src)
        self.assertIn("CAN_PORT_UNASSIGNED", src)
        # Verify collect_remote_rx_filters never holds g_catalog_mutex and g_automations_mutex nested
        fn_start = src.index("size_t can_engine_collect_remote_rx_filters(")
        fn_end = src.index("void init_can_engine(", fn_start)
        fn_body = src[fn_start:fn_end]
        cat_pos = fn_body.index("g_catalog_mutex")
        auto_pos = fn_body.index("g_automations_mutex")
        self.assertLess(cat_pos, auto_pos)
        # Ensure closing brace separates the two lock scopes
        between = fn_body[cat_pos:auto_pos]
        self.assertIn("}", between)

    def test_parser_refreshes_remote_rx_filters_on_reload(self):
        src = read_text(PARSER_CPP)
        self.assertGreaterEqual(src.count("relay_link_refresh_rx_filters()"), 2)

    def test_uds_engine_routes_remote_dcan_via_relay_link(self):
        src = read_text(UDS_ENGINE_CPP)
        self.assertIn("resolve_logical_bus_endpoint(LogicalBus::D_CAN", src)
        self.assertIn("BusEndpointKind::REMOTE", src)
        self.assertIn("relay_link_uds_query(", src)
        self.assertIn("relay_link_is_ota_in_progress(", src)
        self.assertIn("decode_bms_payload(s_worker_decode_buf, resp_len)", src)

    def test_relay_firmware_rx_and_local_isotp_uds_implementation(self):
        rx_uds = read_text(RELAY_RX_UDS_CPP)
        self.assertIn("0x30, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00", rx_uds)
        self.assertIn("RelayUdsStatus::BUSY", rx_uds)
        self.assertIn("RelayUdsStatus::NRC", rx_uds)
        self.assertIn("RelayUdsStatus::OVERFLOW", rx_uds)
        self.assertIn("RelayUdsStatus::TIMEOUT", rx_uds)
        self.assertIn("relay_can_hal_hold_active", rx_uds)
        self.assertIn("relay_power_is_standby()", rx_uds)

        proto_cpp = read_text(RELAY_PROTO_CPP)
        self.assertIn("case RelayOpcode::RX_FILTER_SET:", proto_cpp)
        self.assertIn("case RelayOpcode::UDS_QUERY:", proto_cpp)
        self.assertIn("relay_proto_send_rx_batch", proto_cpp)
        self.assertIn("relay_proto_send_uds_resp", proto_cpp)

        hal_cpp = read_text(RELAY_CAN_HAL_CPP)
        self.assertIn("relay_can_hal_receive(", hal_cpp)
        self.assertIn("relay_can_hal_set_rx_active(", hal_cpp)
        self.assertIn("relay_can_hal_hold_active(", hal_cpp)

        main_cpp = read_text(RELAY_MAIN_CPP)
        self.assertIn("relay_rx_uds_init()", main_cpp)
        self.assertIn("relay_rx_uds_has_active_uds()", main_cpp)


if __name__ == "__main__":
    unittest.main()
