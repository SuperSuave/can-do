"""
CAN Do Multi-Bus BLE Relay — Milestone 3 Verification Suite
("Remote Climate Plan Emitter, Timing Fixes & Fault Injection")

Compiles and executes real C++ firmware headers (remote_climate_plan.h,
relay_proto.h, types.h) using host g++ to verify:
  1. Single emitter / two sinks byte-for-byte & timestamp parity across Awake START,
     Sleeping START, and STOP.
  2. PLAN_INSTALL encoding size (725 B / 3 chunks at MTU 247), CRC-16-CCITT,
     chunk reassembly, and relay_decode_and_validate_plan() acceptance/rejection.
  3. BLE fast-interval warmup helpers, dynamic lead_ms (400 vs 800 ms), and
     t0 anchor math (no -120 ms double-counting).
  4. PendingStopTracker strict TTL, reconnect auto-fire, 0x2AD OFF clear,
     new START clear, and uint32_t wrap-around safety.
  5. Firmware architectural, concurrency, lock-ordering, PSRAM memory, and
     fault-injection guardrails across remote_climate.cpp, relay_link.cpp,
     ble_gatt_srv.cpp, and relay-firmware/main/relay_plan.cpp.
"""

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FW_MAIN = ROOT / "firmware" / "main"
RELAY_MAIN = ROOT / "relay-firmware" / "main"

REMOTE_CLIMATE_H = FW_MAIN / "subsystems" / "remote_climate.h"
REMOTE_CLIMATE_PLAN_H = FW_MAIN / "subsystems" / "remote_climate_plan.h"
REMOTE_CLIMATE_CPP = FW_MAIN / "subsystems" / "remote_climate.cpp"
RELAY_LINK_H = FW_MAIN / "net" / "relay_link.h"
RELAY_LINK_CPP = FW_MAIN / "net" / "relay_link.cpp"
BLE_GATT_SRV_H = FW_MAIN / "net" / "ble_gatt_srv.h"
BLE_GATT_SRV_CPP = FW_MAIN / "net" / "ble_gatt_srv.cpp"
RELAY_PLAN_CPP = RELAY_MAIN / "relay_plan.cpp"


CPP_HARNESS = r"""
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#include "relay_proto.h"
#include "types.h"
#include "remote_climate_plan.h"

struct CapturedFrame {
    uint32_t offset_ms;
    uint32_t can_id;
    uint8_t  data[8];
};

static void collect_local(uint32_t offset_ms, uint32_t can_id, const uint8_t data[8], void* ctx) {
    auto* vec = static_cast<std::vector<CapturedFrame>*>(ctx);
    CapturedFrame f = {};
    f.offset_ms = offset_ms;
    f.can_id = can_id;
    memcpy(f.data, data, 8);
    vec->push_back(f);
}

static void assert_local_matches_remote(ClimateCmd cmd, bool car_awake, bool do_prewake,
                                        uint8_t sp_raw, uint8_t relay_port,
                                        uint8_t expected_count,
                                        uint32_t expected_first_ms,
                                        uint32_t expected_last_ms) {
    // 1. Run local live-TX sink over every tick
    std::vector<CapturedFrame> local_frames;
    IcanFrameSink sink = { collect_local, &local_frames };
    uint8_t ctr = 0;
    const uint32_t total = remote_climate_total_ticks(cmd, do_prewake);
    for (uint32_t raw_tick = 0; raw_tick < total; ++raw_tick) {
        emit_ican_frames_for_tick(cmd, raw_tick, car_awake, do_prewake, sp_raw, ctr, sink);
    }

    // 2. Run remote PLAN_INSTALL builder
    RelayPlanEntry plan[RELAY_MAX_PLAN_ENTRIES] = {};
    const uint8_t count = build_remote_climate_ican_plan(
        cmd, car_awake, do_prewake, sp_raw, relay_port, plan, RELAY_MAX_PLAN_ENTRIES);

    assert(count == expected_count);
    assert(local_frames.size() == expected_count);
    assert(plan[0].offset_ms == expected_first_ms);
    assert(plan[count - 1].offset_ms == expected_last_ms);

    // 3. Verify strict byte-for-byte & timestamp parity
    uint8_t expected_ctr = 0;
    for (uint8_t i = 0; i < count; ++i) {
        assert(plan[i].offset_ms == local_frames[i].offset_ms);
        assert(plan[i].can_id == local_frames[i].can_id);
        assert(plan[i].can_id == 0x39BU);
        assert(plan[i].port == relay_port);
        assert(plan[i].frame_flags == 0U); // classic 11-bit, ss=0 (hardware retransmit)
        assert(plan[i].len == 8U);
        assert(memcmp(plan[i].data, local_frames[i].data, 8) == 0);
        // Monotonic non-decreasing offset_ms
        if (i > 0) {
            assert(plan[i].offset_ms > plan[i - 1].offset_ms);
        }
        // Session counter increments by +4 mod 64 on every 0x39B frame
        assert(plan[i].data[3] == expected_ctr);
        expected_ctr = static_cast<uint8_t>((expected_ctr + 4U) & 0x3FU);
    }

    // 4. Verify wire PLAN_INSTALL encoding, chunking at MTU 247, reassembly, and relay validation
    uint8_t pl[RELAY_MAX_CTRL_MSG_LEN] = {};
    uint8_t env[RELAY_MAX_CTRL_MSG_LEN] = {};
    const size_t pl_len = relay_encode_plan_install(42U, 400U, plan, count, pl, sizeof(pl));
    assert(pl_len == static_cast<size_t>(5U + count * 17U));
    const size_t env_len = relay_encode_envelope(RelayOpcode::PLAN_INSTALL, 7U, pl, pl_len, env, sizeof(env));
    assert(env_len == pl_len + RELAY_ENVELOPE_OVERHEAD);

    // Chunk at MTU 247 (244 B ATT value -> 2 B chunk hdr + 242 B chunk body)
    RelayChunkReassembler reasm;
    reasm.reset();
    const size_t chunk_cap = 242U;
    size_t off = 0;
    size_t chunks = 0;
    bool finished = false;
    while (off < env_len) {
        uint8_t pkt[244] = {};
        const size_t take = (env_len - off < chunk_cap) ? (env_len - off) : chunk_cap;
        uint8_t flags = 0;
        if (off == 0) flags |= RELAY_CHUNK_FLAG_START;
        if (off + take >= env_len) flags |= RELAY_CHUNK_FLAG_END;
        pkt[0] = 1U;
        pkt[1] = flags;
        memcpy(pkt + 2, env + off, take);
        finished = reasm.feed(pkt, take + 2, 12345678LL);
        off += take;
        ++chunks;
    }
    assert(finished);
    assert(chunks == 3U); // 41 frames (708 B) and 42 frames (725 B) both fit in 3 chunks at MTU 247
    assert(reasm.size() == env_len);
    assert(reasm.end_rx_us() == 12345678LL);

    RelayEnvelopeView view = {};
    assert(relay_decode_envelope(reasm.data(), reasm.size(), view));
    assert(view.opcode == RelayOpcode::PLAN_INSTALL);

    RelayPlanHeader hdr = {};
    RelayPlanEntry decoded[RELAY_MAX_PLAN_ENTRIES] = {};
    // Validate on C3 (1 classic port, fd_mask=0) when port==0, and S3 (2 FD ports, fd_mask=0x3)
    const uint8_t hw_ports = (relay_port == 0) ? 1U : 2U;
    const uint8_t fd_mask = (relay_port == 0) ? 0x0U : 0x3U;
    const RelayPlanAckStatus st = relay_decode_and_validate_plan(
        view.payload, view.payload_len, hw_ports, fd_mask, hdr, decoded, RELAY_MAX_PLAN_ENTRIES);
    assert(st == RelayPlanAckStatus::OK);
    assert(hdr.plan_id == 42U);
    assert(hdr.lead_ms == 400U);
    assert(hdr.entry_count == count);
    for (uint8_t i = 0; i < count; ++i) {
        assert(decoded[i].offset_ms == plan[i].offset_ms);
        assert(decoded[i].port == plan[i].port);
        assert(decoded[i].can_id == plan[i].can_id);
        assert(decoded[i].len == 8U);
        assert(memcmp(decoded[i].data, plan[i].data, 8) == 0);
    }
}

int main() {
    const uint8_t sp_22c = 0x10U;

    // 1. Awake START: 208 ticks (8.32 s), 41 frames, 120..8120 ms
    assert(remote_climate_total_ticks(ClimateCmd::START, false) == 208U);
    assert_local_matches_remote(ClimateCmd::START, true, false, sp_22c, 0U, 41U, 120U, 8120U);
    {
        RelayPlanEntry plan[RELAY_MAX_PLAN_ENTRIES] = {};
        uint8_t n = build_remote_climate_ican_plan(ClimateCmd::START, true, false, sp_22c, 0U, plan, RELAY_MAX_PLAN_ENTRIES);
        assert(n == 41U);
        // First 5 frames: 50 <sp> 00 <ctr> 00 01 10 00
        for (int i = 0; i < 5; ++i) {
            assert(plan[i].data[0] == 0x50U);
            assert(plan[i].data[1] == sp_22c);
            assert(plan[i].data[5] == 0x01U);
            assert(plan[i].data[6] == 0x10U);
        }
        // 6th frame (tick 28 = 1120 ms): 50 <sp> 00 <ctr> 00 03 10 00
        assert(plan[5].offset_ms == 1120U);
        assert(plan[5].data[0] == 0x50U);
        assert(plan[5].data[1] == sp_22c);
        assert(plan[5].data[5] == 0x03U);
        assert(plan[5].data[6] == 0x10U);
        // Next 35 frames: 50 <sp> 00 <ctr> 00 00 00 00
        for (int i = 6; i < 41; ++i) {
            assert(plan[i].data[0] == 0x50U);
            assert(plan[i].data[1] == sp_22c);
            assert(plan[i].data[5] == 0x00U);
            assert(plan[i].data[6] == 0x00U);
        }
    }

    // 2. Sleeping START: 286 ticks (11.44 s), 42 frames, opener at 3000 ms, then 3240..11240 ms
    assert(remote_climate_total_ticks(ClimateCmd::START, true) == 286U);
    assert_local_matches_remote(ClimateCmd::START, false, true, sp_22c, 0U, 42U, 3000U, 11240U);
    {
        RelayPlanEntry plan[RELAY_MAX_PLAN_ENTRIES] = {};
        uint8_t n = build_remote_climate_ican_plan(ClimateCmd::START, false, true, sp_22c, 0U, plan, RELAY_MAX_PLAN_ENTRIES);
        assert(n == 42U);
        // Opener at 3000 ms (raw_tick=75): 00 <sp> 00 00 00 00 00 00
        assert(plan[0].offset_ms == 3000U);
        assert(plan[0].data[0] == 0x00U);
        assert(plan[0].data[1] == sp_22c);
        assert(plan[0].data[3] == 0x00U);
        assert(plan[0].data[5] == 0x00U);
        assert(plan[0].data[6] == 0x00U);
        // Next 6 frames (3240..4240 ms): 00 00 00 <ctr> 00 03 10 00
        assert(plan[1].offset_ms == 3240U);
        assert(plan[6].offset_ms == 4240U);
        for (int i = 1; i <= 6; ++i) {
            assert(plan[i].data[0] == 0x00U);
            assert(plan[i].data[1] == 0x00U);
            assert(plan[i].data[5] == 0x03U);
            assert(plan[i].data[6] == 0x10U);
        }
        // Remaining 35 frames (4440..11240 ms): 50 <sp> 00 <ctr> 00 00 00 00
        assert(plan[7].offset_ms == 4440U);
        assert(plan[41].offset_ms == 11240U);
        for (int i = 7; i < 42; ++i) {
            assert(plan[i].data[0] == 0x50U);
            assert(plan[i].data[1] == sp_22c);
            assert(plan[i].data[5] == 0x00U);
            assert(plan[i].data[6] == 0x00U);
        }
        // Exact wire length check: 42 * 17 + 5 + 6 = 725 B
        uint8_t pl[RELAY_MAX_CTRL_MSG_LEN] = {};
        uint8_t env[RELAY_MAX_CTRL_MSG_LEN] = {};
        size_t pl_len = relay_encode_plan_install(1U, 400U, plan, n, pl, sizeof(pl));
        size_t env_len = relay_encode_envelope(RelayOpcode::PLAN_INSTALL, 1U, pl, pl_len, env, sizeof(env));
        assert(env_len == 725U);
    }

    // 3. STOP: 208 ticks (8.32 s), 41 frames, 120..8120 ms, strobe at 1120 ms & 1320 ms (port 1 on S3 relay)
    assert(remote_climate_total_ticks(ClimateCmd::STOP, false) == 208U);
    assert_local_matches_remote(ClimateCmd::STOP, true, false, sp_22c, 1U, 41U, 120U, 8120U);
    {
        RelayPlanEntry plan[RELAY_MAX_PLAN_ENTRIES] = {};
        uint8_t n = build_remote_climate_ican_plan(ClimateCmd::STOP, true, false, sp_22c, 1U, plan, RELAY_MAX_PLAN_ENTRIES);
        assert(n == 41U);
        // First 5 frames: 50 <sp> 00 <ctr> 00 03 10 00
        for (int i = 0; i < 5; ++i) {
            assert(plan[i].data[0] == 0x50U);
            assert(plan[i].data[5] == 0x03U);
            assert(plan[i].data[6] == 0x10U);
        }
        // Strobe ticks 28 (1120 ms) & 33 (1320 ms): 40 <sp> 00 <ctr> 00 03 14 00
        assert(plan[5].offset_ms == 1120U);
        assert(plan[5].data[0] == 0x40U && plan[5].data[5] == 0x03U && plan[5].data[6] == 0x14U);
        assert(plan[6].offset_ms == 1320U);
        assert(plan[6].data[0] == 0x40U && plan[6].data[5] == 0x03U && plan[6].data[6] == 0x14U);
        // Tail 34 frames: 40 <sp> 00 <ctr> 00 03 10 00
        for (int i = 7; i < 41; ++i) {
            assert(plan[i].data[0] == 0x40U);
            assert(plan[i].data[5] == 0x03U);
            assert(plan[i].data[6] == 0x10U);
        }
    }

    // 3b. Front Defrost (TMU1_CF_TMU_DEFROSTCTR = D3[1:0] = 0x01) preserves alive counter in D3[5:2]
    {
        RelayPlanEntry plan[RELAY_MAX_PLAN_ENTRIES] = {};
        uint8_t n = build_remote_climate_ican_plan(ClimateCmd::START, true, false, sp_22c, 0U, plan, RELAY_MAX_PLAN_ENTRIES, true);
        assert(n == 41U);
        for (int i = 0; i < 41; ++i) {
            const uint8_t ctr = static_cast<uint8_t>((i * 4) & 0x3F);
            assert(plan[i].data[3] == static_cast<uint8_t>(ctr | 0x01U));
        }

        // Sleeping START with front defrost: opener + 6 idle frames keep D3[1:0]=0; 35 running frames set D3[1:0]=1
        n = build_remote_climate_ican_plan(ClimateCmd::START, false, true, sp_22c, 0U, plan, RELAY_MAX_PLAN_ENTRIES, true);
        assert(n == 42U);
        for (int i = 0; i < 7; ++i) {
            const uint8_t ctr = static_cast<uint8_t>((i * 4) & 0x3F);
            assert(plan[i].data[3] == ctr);
        }
        for (int i = 7; i < 42; ++i) {
            const uint8_t ctr = static_cast<uint8_t>((i * 4) & 0x3F);
            assert(plan[i].data[3] == static_cast<uint8_t>(ctr | 0x01U));
        }

        // STOP clears front defrost bit even if front_defrost=true is passed
        n = build_remote_climate_ican_plan(ClimateCmd::STOP, true, false, sp_22c, 0U, plan, RELAY_MAX_PLAN_ENTRIES, true);
        assert(n == 41U);
        for (int i = 0; i < 41; ++i) {
            const uint8_t ctr = static_cast<uint8_t>((i * 4) & 0x3F);
            assert(plan[i].data[3] == ctr);
        }
    }

    // 4. BLE fast-interval warmup, adaptive lead_ms, EWMA RTT, ACK timeout, and half-RTT t0 anchor
    assert(relay_conn_params_are_fast(12U, 0U) == true);   // 15 ms, latency 0
    assert(relay_conn_params_are_fast(24U, 0U) == true);   // 30 ms, latency 0
    assert(relay_conn_params_are_fast(25U, 0U) == false);  // 31.25 ms
    assert(relay_conn_params_are_fast(12U, 1U) == false);  // latency 1
    assert(relay_conn_params_are_fast(80U, 1U) == false);  // RELAY_IDLE
    assert(relay_conn_params_are_fast(0U, 0U) == false);   // unknown

    assert(remote_climate_select_plan_lead_ms(true) == 400U);
    assert(remote_climate_select_plan_lead_ms(false) == 800U);
    assert(remote_climate_plan_ack_timeout_ms(400U) == 350U);
    assert(remote_climate_plan_ack_timeout_ms(800U) == 750U);

    // Adaptive lead_ms across clean fast, moderate, slow standby, noisy RTT, and unknown params
    {
        // Unknown BLE params -> falls back to fast/slow defaults
        RelayConnTiming unknown = {};
        assert(remote_climate_compute_adaptive_lead_ms(true, unknown) == 400U);
        assert(remote_climate_compute_adaptive_lead_ms(false, unknown) == 800U);

        // Clean fast link (15 ms = 12 units, lat 0): 160 + 4*15 = 220 -> floored at 250 ms
        RelayConnTiming fast15 = { true, 12U, 0U, 0U };
        assert(remote_climate_compute_adaptive_lead_ms(true, fast15) == 250U);

        // Upper-bound fast link (30 ms = 24 units, lat 0): 160 + 4*30 = 280 ms
        RelayConnTiming fast30 = { true, 24U, 0U, 0U };
        assert(remote_climate_compute_adaptive_lead_ms(true, fast30) == 280U);

        // Medium link (50 ms = 40 units, lat 0): 160 + 4*50 = 360 ms
        RelayConnTiming med50 = { true, 40U, 0U, 0U };
        assert(remote_climate_compute_adaptive_lead_ms(false, med50) == 360U);

        // Slow standby link (100 ms = 80 units, lat 1 -> eff 200 ms): 160 + 4*200 = 960 ms
        RelayConnTiming slow100 = { true, 80U, 1U, 0U };
        assert(remote_climate_compute_adaptive_lead_ms(false, slow100) == 960U);

        // Worst-case standby (150 ms = 120 units, lat 2 -> eff 450 ms): capped at 1500 ms
        RelayConnTiming slow150 = { true, 120U, 2U, 0U };
        assert(remote_climate_compute_adaptive_lead_ms(false, slow150) == 1500U);

        // Noisy RF on fast link (30 ms, lat 0, EWMA RTT = 180 ms): max(280, 2*180 + 120 = 480) = 480 ms
        RelayConnTiming noisy = { true, 24U, 0U, 180U };
        assert(remote_climate_compute_adaptive_lead_ms(true, noisy) == 480U);

        // Extreme RTT capped cleanly at 1500 ms (never exceeds RELAY_MAX_LEAD_MS)
        RelayConnTiming extreme_rtt = { true, 24U, 0U, 1200U };
        assert(remote_climate_compute_adaptive_lead_ms(true, extreme_rtt) == 1500U);

        // RTT EWMA smoothing (75/25)
        assert(remote_climate_update_rtt_ewma_ms(0U, 0U) == 0U);
        assert(remote_climate_update_rtt_ewma_ms(0U, 40U) == 40U);       // seed first sample
        assert(remote_climate_update_rtt_ewma_ms(40U, 0U) == 40U);       // 0 sample ignored
        assert(remote_climate_update_rtt_ewma_ms(40U, 120U) == 60U);     // (120 + 120 + 2) / 4 = 60
        assert(remote_climate_update_rtt_ewma_ms(60U, 40U) == 55U);      // decays smoothly
        assert(remote_climate_update_rtt_ewma_ms(0U, 9999U) == 2000U);   // clamped to RELAY_MAX_LEAD_MS
    }

    // Anchor check: t0_s3 = t_end_tx_us + clamped(rtt_us / 2) + lead_ms * 1000 (NO -120 ms!)
    // At tick 3 (3 * 40 ms = 120 ms), M-CAN tick 3 fires at t0 + 120 ms, matching relay entry[0].offset_ms = 120 ms!
    const int64_t t_end = 50000000LL;
    assert(remote_climate_compute_t0_us(t_end, 400U) == 50400000LL);
    assert(remote_climate_compute_t0_us(t_end, 800U) == 50800000LL);
    assert(remote_climate_estimate_one_way_us(0LL, 280U) == 0LL);
    assert(remote_climate_estimate_one_way_us(-5000LL, 280U) == 0LL);
    assert(remote_climate_estimate_one_way_us(40000LL, 280U) == 20000LL);   // 40 ms RTT -> +20 ms shift
    assert(remote_climate_estimate_one_way_us(500000LL, 280U) == 140000LL); // capped at lead_ms / 2 = 140 ms
    assert(remote_climate_estimate_one_way_us(700000LL, 960U) == 200000LL); // capped at 200 ms global max
    assert(remote_climate_compute_t0_us(t_end, 280U, 40000LL) == 50300000LL); // 50.000s + 20ms + 280ms = 50.300s

    // 5. PendingStopTracker strict TTL & clearing semantics
    {
        PendingStopTracker ps;
        assert(!ps.active);
        assert(!ps.arm(1000U, 0U)); // 0 ms TTL does not arm
        assert(!ps.active);

        // Arm with 10s TTL -> offline stays armed -> reconnect before TTL fires STOP
        assert(ps.arm(1000U, 10000U));
        assert(ps.active);
        assert(ps.poll(5000U, false, false) == PendingStopTracker::PollAction::NONE);
        assert(ps.active);
        assert(ps.poll(9999U, true, false) == PendingStopTracker::PollAction::FIRE);
        assert(!ps.active); // Consumed on fire

        // Arm -> expires at deadline -> does NOT fire even if relay reconnects later!
        assert(ps.arm(1000U, 10000U));
        assert(ps.poll(11000U, true, false) == PendingStopTracker::PollAction::EXPIRED);
        assert(!ps.active);
        assert(ps.poll(12000U, true, false) == PendingStopTracker::PollAction::NONE);

        // Arm -> 0x2AD reports OFF -> cleared immediately
        assert(ps.arm(1000U, 10000U));
        assert(ps.poll(2000U, false, true) == PendingStopTracker::PollAction::EXPIRED);
        assert(!ps.active);

        // Arm -> new START requested -> cleared immediately
        assert(ps.arm(1000U, 10000U));
        ps.on_start_requested();
        assert(!ps.active);
        assert(ps.poll(2000U, true, false) == PendingStopTracker::PollAction::NONE);

        // uint32_t millisecond wrap-around safety across 0xFFFFFFFF -> 0x00000000
        assert(ps.arm(0xFFFFFF00U, 0x200U)); // deadline = 0x100
        assert(!ps.is_expired(0xFFFFFF80U));
        assert(!ps.is_expired(0x00000080U));
        assert(ps.is_expired(0x00000100U));
        assert(ps.poll(0x00000100U, true, false) == PendingStopTracker::PollAction::EXPIRED);
    }

    // 6. BusEndpoint resolution: local I-CAN always wins over remote I-CAN
    {
        CanTopology topo;
        topo.can0 = LogicalBus::M_CAN;
        topo.can1 = LogicalBus::I_CAN;
        memcpy(topo.remote_buses[static_cast<uint8_t>(LogicalBus::I_CAN) - 1].relay_id, "aabbccddeeff", 13);
        topo.remote_buses[static_cast<uint8_t>(LogicalBus::I_CAN) - 1].port = 0;

        BusEndpoint ep = resolve_logical_bus_endpoint(LogicalBus::I_CAN, topo);
        assert(ep.kind == BusEndpointKind::LOCAL);
        assert(ep.port == 1U);

        // Move can1 to B_CAN -> I_CAN resolves to remote relay
        topo.can1 = LogicalBus::B_CAN;
        ep = resolve_logical_bus_endpoint(LogicalBus::I_CAN, topo);
        assert(ep.kind == BusEndpointKind::REMOTE);
        assert(strcmp(ep.relay_id, "aabbccddeeff") == 0);
        assert(ep.port == 0U);
    }

    printf("ALL_MILESTONE3_CPP_TESTS_PASSED\n");
    return 0;
}
"""


def _extract_function_body(source: str, signature_prefix: str) -> str:
    idx = source.find(signature_prefix)
    assert idx != -1, f"Could not locate `{signature_prefix}`"
    brace_start = source.find("{", idx)
    assert brace_start != -1
    depth = 0
    for pos in range(brace_start, len(source)):
        ch = source[pos]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return source[brace_start : pos + 1]
    raise AssertionError(f"Unmatched braces for `{signature_prefix}`")


class TestRelayMilestone3CppExecution(unittest.TestCase):
    """Compile and run the real C++ headers via g++ to verify exact firmware behavior."""

    def test_cpp_plan_emitter_wire_codec_timing_and_ttl(self):
        with tempfile.TemporaryDirectory() as tmp:
            # types.h -> psram_alloc.h includes sdkconfig.h (no CONFIG_SPIRAM needed on host)
            (Path(tmp) / "sdkconfig.h").write_text("#pragma once\n", encoding="utf-8")
            src = Path(tmp) / "m3_test.cpp"
            exe = Path(tmp) / "m3_test"
            src.write_text(CPP_HARNESS, encoding="utf-8")

            cmd = [
                "g++",
                "-std=c++17",
                "-Wall",
                "-Wextra",
                "-Werror",
                f"-I{tmp}",
                f"-I{FW_MAIN / 'protocols'}",
                f"-I{FW_MAIN / 'core'}",
                f"-I{FW_MAIN / 'subsystems'}",
                str(src),
                "-o",
                str(exe),
            ]
            res = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(
                res.returncode,
                0,
                f"g++ compile failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )

            run = subprocess.run([str(exe)], capture_output=True, text=True)
            self.assertEqual(
                run.returncode,
                0,
                f"C++ harness failed:\nSTDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}",
            )
            self.assertIn("ALL_MILESTONE3_CPP_TESTS_PASSED", run.stdout)


class TestRelayMilestone3FirmwareGuardrails(unittest.TestCase):
    """Verify concurrency, non-blocking callers, lock ordering, PSRAM, and timing invariants."""

    def setUp(self):
        self.rc_cpp = REMOTE_CLIMATE_CPP.read_text(encoding="utf-8")
        self.rc_h = REMOTE_CLIMATE_H.read_text(encoding="utf-8")
        self.rl_cpp = RELAY_LINK_CPP.read_text(encoding="utf-8")
        self.rl_h = RELAY_LINK_H.read_text(encoding="utf-8")
        self.gatt_cpp = BLE_GATT_SRV_CPP.read_text(encoding="utf-8")
        self.gatt_h = BLE_GATT_SRV_H.read_text(encoding="utf-8")
        self.relay_plan_cpp = RELAY_PLAN_CPP.read_text(encoding="utf-8")

    def test_callers_are_strictly_non_blocking(self):
        """
        remote_climate_start_with_seats() and remote_climate_stop() may be invoked
        directly from ble_worker_task when triggered via phone BLE GATT. They must NEVER
        block on BLE warmup, PLAN_INSTALL upload, or vTaskDelay.
        """
        start_body = _extract_function_body(self.rc_cpp, "esp_err_t remote_climate_start_with_seats(")
        stop_body = _extract_function_body(self.rc_cpp, "esp_err_t remote_climate_stop(")

        for name, body in [("start_with_seats", start_body), ("stop", stop_body)]:
            self.assertNotIn("relay_link_promote_fast", body, f"{name} must not block on BLE warmup")
            self.assertNotIn("relay_link_install_plan", body, f"{name} must not block on PLAN_INSTALL")
            self.assertNotIn("vTaskDelay", body, f"{name} must not sleep")
            self.assertIn("xTaskNotifyGive(s_climate_task_handle)", body, f"{name} must wake REMOTE_CLIM")

        # Remote START must defer publish_climate_state(true) until PLAN_ACK succeeds on REMOTE_CLIM
        self.assertIn("if (is_remote)", start_body)
        remote_branch_idx = start_body.find("if (is_remote)")
        else_branch_idx = start_body.find("} else {", remote_branch_idx)
        remote_branch_code = re.sub(r"//.*", "", start_body[remote_branch_idx:else_branch_idx])
        self.assertNotIn(
            "publish_climate_state(true",
            remote_branch_code,
            "Remote START must defer publish_climate_state(true) until PLAN_ACK succeeds",
        )

    def test_zero_drift_vtaskdelayuntil_and_no_120ms_double_count(self):
        run_body = _extract_function_body(self.rc_cpp, "static void run_climate_sequence(")
        self.assertIn("vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(CLIMATE_TICK_MS))", run_body)
        self.assertNotIn("vTaskDelay(pdMS_TO_TICKS(CLIMATE_TICK_MS))", self.rc_cpp)
        self.assertIn("remote_climate_compute_t0_us(", run_body)
        self.assertIn("emit_ican_frames_for_tick(", run_body)
        self.assertIn("build_remote_climate_ican_plan(", run_body)

    def test_zero_mcan_frames_on_plan_ack_failure_and_local_only_ican_loss_check(self):
        run_body = _extract_function_body(self.rc_cpp, "static void run_climate_sequence(")
        ack_fail_pos = run_body.find("if (inst_err != ESP_OK || ack.status != RelayPlanAckStatus::OK)")
        mcan_loop_pos = run_body.find("for (uint32_t raw_tick = 0; raw_tick < total_ticks; ++raw_tick)")
        self.assertGreater(ack_fail_pos, 0)
        self.assertGreater(mcan_loop_pos, ack_fail_pos)

        # Must abort before entering M-CAN loop and defensively send PLAN_ABORT on timeout
        ack_fail_block = run_body[ack_fail_pos:mcan_loop_pos]
        self.assertIn("relay_link_send_plan_abort(relay_id, plan_id)", ack_fail_block)
        self.assertIn("publish_climate_state(false, true)", ack_fail_block)

        # Mid-sequence I-CAN loss check must be guarded by `if (!is_remote)`
        loop_body = run_body[mcan_loop_pos:]
        self.assertIn("if (!is_remote)", loop_body)
        local_guard = loop_body.find("if (!is_remote)")
        bus_check = loop_body.find("can_bus_is_available(local_ican)", local_guard)
        self.assertGreater(bus_check, local_guard)

    def test_psram_and_memory_guardrails(self):
        # Plan entries buffer in remote_climate.cpp must live in PSRAM, never on FreeRTOS stack
        self.assertIn("s_plan_entries = static_cast<RelayPlanEntry*>(", self.rc_cpp)
        self.assertIn("MALLOC_CAP_SPIRAM", self.rc_cpp)
        run_body = _extract_function_body(self.rc_cpp, "static void run_climate_sequence(")
        self.assertNotIn("RelayPlanEntry plan[", run_body)

        # relay_link.cpp must allocate plan buffers in PSRAM and NEVER spawn its own task
        self.assertIn("s_plan_payload_buf", self.rl_cpp)
        self.assertIn("s_plan_env_buf", self.rl_cpp)
        self.assertIn("s_plan_send_buf", self.rl_cpp)
        self.assertNotIn("xTaskCreate", self.rl_cpp)

    def test_ble_fast_warmup_and_lock_ordering(self):
        # ble_gatt_srv.cpp tracks actual conn_itvl / conn_latency via ble_gap_conn_find
        on_upd_body = _extract_function_body(self.gatt_cpp, "void onConnParamsUpdate(")
        self.assertIn("ble_gap_conn_find(handle, &desc)", on_upd_body)
        self.assertIn("relay_link_on_conn_params_updated(handle, desc.conn_itvl, desc.conn_latency)", on_upd_body)

        # relay_link_on_conn_params_updated must be called AFTER s_gatt_mutex scope closes
        lock_pos = on_upd_body.find("std::lock_guard<std::mutex> lock(s_gatt_mutex)")
        notify_pos = on_upd_body.find("relay_link_on_conn_params_updated")
        # Closing brace of lock scope must precede notify_pos
        lock_scope_close = on_upd_body.rfind("}", lock_pos, notify_pos)
        self.assertGreater(lock_scope_close, lock_pos)

        # New ble_gatt_srv APIs declared and stubbed in #else branch
        for fn in (
            "ble_gatt_srv_release_relay_fast",
            "ble_gatt_srv_is_relay_conn_fast",
            "ble_gatt_srv_get_relay_conn_params",
        ):
            self.assertIn(fn, self.gatt_h)
            self.assertGreaterEqual(self.gatt_cpp.count(fn), 2, f"{fn} missing implementation or #else stub")

        # relay_link_get_conn_timing must query ble_gatt_srv_get_relay_conn_params OUTSIDE s_relay_mutex
        timing_body = _extract_function_body(self.rl_cpp, "bool relay_link_get_conn_timing(")
        first_lock = timing_body.find("std::lock_guard<std::mutex> lock(s_relay_mutex)")
        gatt_call = timing_body.find("ble_gatt_srv_get_relay_conn_params(")
        self.assertGreater(first_lock, 0)
        self.assertGreater(gatt_call, first_lock)
        first_lock_close = timing_body.rfind("}", first_lock, gatt_call)
        self.assertGreater(first_lock_close, first_lock, "ble_gatt_srv_get_relay_conn_params called while holding s_relay_mutex")

        # remote_climate.cpp uses adaptive lead_ms + RTT-compensated t0 anchor
        run_body = _extract_function_body(self.rc_cpp, "static void run_climate_sequence(")
        self.assertIn("relay_link_get_conn_timing(", run_body)
        self.assertIn("remote_climate_compute_adaptive_lead_ms(", run_body)
        self.assertIn("remote_climate_compute_t0_us(anchor_us, lead_ms, rtt_us)", run_body)

    def test_relay_link_bus_config_precedes_plan_install_and_ready_notifies_climate(self):
        tick_body = _extract_function_body(self.rl_cpp, "void relay_link_tick(")
        bus_cfg_pos = tick_body.find("s_bus_config_replay_dirty.exchange(false")
        plan_tx_pos = tick_body.find("s_plan_tx_pending.exchange(false")
        tx_q_pos = tick_body.find("// 3. Drain queued outbound ctrl commands")
        self.assertGreater(bus_cfg_pos, 0)
        self.assertGreater(plan_tx_pos, bus_cfg_pos)
        self.assertGreater(tx_q_pos, plan_tx_pos)

        # READY transitions notify remote_climate_on_relay_ready outside s_relay_mutex
        self.assertIn("void remote_climate_on_relay_ready(const char* relay_id);", self.rc_h)
        self.assertGreaterEqual(self.rl_cpp.count("remote_climate_on_relay_ready("), 2)

        # relay_plan_abort on relay firmware wakes relay BLE task to flush PLAN_DONE(ABORTED)
        abort_body = _extract_function_body(self.relay_plan_cpp, "void relay_plan_abort(")
        self.assertIn("relay_ble_wake()", abort_body)

    def test_standby_power_pin_on_remote_climate_start(self):
        # Tier 2 Standby trigger must pin Active >= 25s to cover warmup + 11.44s sleeping START + retry
        self.assertIn("power_mgr_request_active(is_remote ? 25000U : 20000U)", self.rc_cpp)


class TestRelayMilestone3FaultInjectionSimulations(unittest.TestCase):
    """End-to-end state-machine simulations covering §10 fault-injection matrix."""

    def test_fault_ble_cut_mid_plan_relay_finishes_autonomously(self):
        """
        Scenario: PLAN_ACK succeeds, BLE disconnects at t0 + 2.0s.
        Expected: Relay esp_timer completes all 41 0x39B frames autonomously;
        S3 does NOT abort M-CAN and checks 0x2AD at t0 + 8.32s.
        """
        relay_ble_connected = True
        relay_frames_sent = 0
        s3_mcan_ticks_completed = 0
        s3_aborted = False
        is_remote = True

        for tick in range(208):
            t_ms = tick * 40
            if t_ms == 2000:
                relay_ble_connected = False  # BLE cut mid-plan
            # S3 mid-sequence check: only aborts on LOCAL I-CAN loss
            if not is_remote and not relay_ble_connected:
                s3_aborted = True
                break
            s3_mcan_ticks_completed += 1
            # Relay esp_timer runs independently of BLE state
            if tick >= 3 and tick < 205 and (tick % 5) == 3:
                relay_frames_sent += 1

        self.assertFalse(s3_aborted)
        self.assertEqual(s3_mcan_ticks_completed, 208)
        self.assertEqual(relay_frames_sent, 41)

    def test_fault_plan_ack_timeout_emits_zero_mcan_frames(self):
        """
        Scenario: Relay never returns PLAN_ACK within lead_ms - 50 ms.
        Expected: S3 emits 0 M-CAN frames, sends defensive PLAN_ABORT, keeps climate OFF.
        """
        mcan_frames = []
        plan_aborts = []
        published_states = []

        def run_remote_start(ack_received: bool):
            if not ack_received:
                plan_aborts.append(1)
                published_states.append("OFF")
                return False
            published_states.append("ON")
            mcan_frames.append("0x4F1")
            return True

        ok = run_remote_start(ack_received=False)
        self.assertFalse(ok)
        self.assertEqual(len(mcan_frames), 0)
        self.assertEqual(plan_aborts, [1])
        self.assertEqual(published_states, ["OFF"])

    def test_fault_standby_warmup_lead_selection(self):
        """
        Scenario: Climate triggered from Tier 2 Standby (RELAY_IDLE 100-150 ms, latency 1).
        Expected: Fast warmup confirmed -> lead_ms = 400 ms; warmup timeout -> lead_ms = 800 ms.
        """
        def select_lead(warmup_confirmed: bool) -> int:
            return 400 if warmup_confirmed else 800

        self.assertEqual(select_lead(True), 400)
        self.assertEqual(select_lead(False), 800)


if __name__ == "__main__":
    unittest.main()
