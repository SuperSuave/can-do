import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FW_MAIN = ROOT / "firmware" / "main"


class TestHardwareAutomationTraces(unittest.TestCase):
    def setUp(self):
        self.api_cpp = (FW_MAIN / "net" / "api.cpp").read_text(encoding="utf-8")
        self.api_h = (FW_MAIN / "net" / "api.h").read_text(encoding="utf-8")
        self.can_engine = (FW_MAIN / "core" / "can_engine.cpp").read_text(encoding="utf-8")
        self.cmake = (FW_MAIN / "CMakeLists.txt").read_text(encoding="utf-8")
        self.traces_cpp = (FW_MAIN / "core" / "automation_traces.cpp").read_text(encoding="utf-8")
        self.traces_h = (FW_MAIN / "core" / "automation_traces.h").read_text(encoding="utf-8")

    def test_cmake_and_routes_registered(self):
        self.assertIn('"core/automation_traces.cpp"', self.cmake)
        get_pos = self.api_cpp.find('reg_uri("/api/automations/traces", HTTP_GET, api_automations_traces_get_handler);')
        del_pos = self.api_cpp.find('reg_uri("/api/automations/traces", HTTP_DELETE, api_automations_traces_delete_handler);')
        base_pos = self.api_cpp.find('reg_uri("/api/automations", HTTP_GET, api_get_automations_handler);')
        self.assertGreater(get_pos, 0)
        self.assertGreater(del_pos, 0)
        self.assertLess(get_pos, base_pos, "Specific /api/automations/traces route must be registered before /api/automations")
        self.assertLess(del_pos, base_pos)

        cors_decl = self.api_cpp.find("static void set_cors_headers(httpd_req_t *req);")
        get_fn = self.api_cpp.find("static esp_err_t api_automations_traces_get_handler(")
        del_fn = self.api_cpp.find("static esp_err_t api_automations_traces_delete_handler(")
        self.assertGreater(cors_decl, 0)
        self.assertLess(cors_decl, get_fn, "set_cors_headers must be declared before api_automations_traces_get_handler")
        self.assertLess(cors_decl, del_fn, "set_cors_headers must be declared before api_automations_traces_delete_handler")

    def test_ws_broadcast_signature_and_trigger_id(self):
        self.assertIn('const std::string& trigger_id = ""', self.api_h)
        self.assertIn('void broadcast_ws_automation_event(const std::string& id, const std::string& name, const std::string& trigger_id)', self.api_cpp)
        self.assertIn('\\"trigger_id\\":\\"', self.api_cpp)

    def test_psram_backed_storage_and_engine_hooks(self):
        self.assertIn("MALLOC_CAP_SPIRAM", self.traces_cpp)
        self.assertIn("automation_traces_init();", self.can_engine)
        self.assertIn("automation_traces_begin(", self.can_engine)
        self.assertIn("automation_traces_commit(", self.can_engine)
        self.assertIn("automation_traces_update_step(", self.can_engine)
        self.assertIn("automation_traces_should_record_blocked(", self.can_engine)
        self.assertIn("TraceOutcome::STOPPED_CONDITION", self.can_engine)
        self.assertIn("automation_traces_update_step(", self.traces_h)

    def test_host_cpp_compilation_and_json_contract(self):
        if shutil.which("g++") is None:
            self.skipTest("g++ not available for host compilation test")
        harness = r'''
#include <cassert>
#include <iostream>
#include <string>
#include "automation_traces.h"

int main() {
    automation_traces_init();
    assert(automation_traces_count() == 0);

    // 1. Happy path + branch update + double-commit idempotency + JSON escaping
    auto s1 = automation_traces_begin(
        "r1", "Rule \"Quoted\" \\ Test", "t1", "CAN 0x200 D1=0x01",
        TraceSource::DEVICE_TRACE, 5000, 1710000000000LL, 14105, true, true, "Shop\"WiFi");
    assert(s1 != nullptr);
    int trig_idx = automation_traces_add_step(
        s1, TracePhase::TRIGGER, TraceStatus::EXECUTED, 0, TraceBranchKind::NONE,
        0, 0, "trigger", "CAN 0x200 matched", "Bus 0", "Line1\nLine2\t\\ok");
    assert(trig_idx == 0);
    int rep_idx = automation_traces_add_step(
        s1, TracePhase::BRANCH, TraceStatus::INFO, 0, TraceBranchKind::REPEAT,
        1, 0, nullptr, "Repeat until condition", "Running...");
    assert(rep_idx == 1);
    int act_idx = automation_traces_add_step(
        s1, TracePhase::ACTION, TraceStatus::EXECUTED, 1, TraceBranchKind::NONE,
        2, 4, "action/0", "TX 0x4A2", "Bus 0", "OK");
    assert(act_idx == 2);
    automation_traces_update_step(s1, rep_idx, TraceStatus::PASSED, 8, "Condition met", "Stop condition met after 2 passes (8 ms)");
    automation_traces_commit(s1, TraceOutcome::COMPLETED, 5010);
    // Second commit must be a no-op
    automation_traces_commit(s1, TraceOutcome::FAILED, 5099, "Should be ignored");
    assert(automation_traces_count("r1") == 1);

    // 2. Blocked condition throttle + STOPPED_CONDITION + offline epoch (0)
    assert(automation_traces_should_record_blocked("r1", 6000, 1000) == true);
    assert(automation_traces_should_record_blocked("r1", 6500, 1000) == false);
    assert(automation_traces_should_record_blocked("r1", 7000, 1000) == true);
    auto s2 = automation_traces_begin(
        "r1", "Rule 1", "t1", "CAN 0x200",
        TraceSource::DEVICE_TRACE, 7000, 0, 12496, false, false, nullptr);
    assert(s2 != nullptr);
    automation_traces_add_step(
        s2, TracePhase::CONDITION, TraceStatus::FAILED, 0, TraceBranchKind::NONE,
        0, 0, "condition/0", "Gear == Park", "Condition failed");
    automation_traces_commit(s2, TraceOutcome::STOPPED_CONDITION, 7000, "Stopped at guard condition #1");
    assert(automation_traces_count("r1") == 2);

    // 3. Step cap truncation (>24 steps reserves terminal result step) + FAILED step auto-promotes COMPLETED
    auto s3 = automation_traces_begin(
        "r2", "Rule 2", "manual_test", "Manual run",
        TraceSource::MANUAL, 8000, 1710000003000LL, 0, true, false, nullptr);
    assert(s3 != nullptr);
    int b_idx = automation_traces_add_step(
        s3, TracePhase::BRANCH, TraceStatus::INFO, 0, TraceBranchKind::REPEAT,
        0, 0, nullptr, "Repeat until condition", "Running...");
    for (int i = 0; i < 30; ++i) {
        automation_traces_add_step(
            s3, TracePhase::ACTION, TraceStatus::EXECUTED, 1, TraceBranchKind::NONE,
            static_cast<uint32_t>(i), 1, nullptr, "Burst step");
    }
    automation_traces_update_step(s3, b_idx, TraceStatus::FAILED, 50, "Timed out", "Timed out after 30 passes");
    automation_traces_commit(s3, TraceOutcome::COMPLETED, 8060);

    std::cout << automation_traces_to_json(nullptr, 10, 9000) << "\n";

    // 4. Selective clear preserves r2 and resets r1 blocked throttle
    assert(automation_traces_clear("r1") == 2);
    assert(automation_traces_count("r1") == 0);
    assert(automation_traces_count("r2") == 1);
    assert(automation_traces_should_record_blocked("r1", 7100, 1000) == true);

    // 5. Ring buffer wrap-around past AUTOMATION_TRACE_RING_CAPACITY (40)
    assert(automation_traces_clear(nullptr) == 1);
    for (uint32_t i = 0; i < AUTOMATION_TRACE_RING_CAPACITY + 5; ++i) {
        std::string rid = "wrap_" + std::to_string(i);
        auto sw = automation_traces_begin(
            rid.c_str(), rid.c_str(), "t", "Wrap trigger",
            TraceSource::DEVICE_TRACE, 10000 + i * 10, 0);
        automation_traces_commit(sw, TraceOutcome::COMPLETED, 10005 + i * 10);
    }
    assert(automation_traces_count() == AUTOMATION_TRACE_RING_CAPACITY);
    std::cout << automation_traces_to_json(nullptr, 3, 20000) << "\n";
    assert(automation_traces_clear(nullptr) == AUTOMATION_TRACE_RING_CAPACITY);
    assert(automation_traces_count() == 0);
    return 0;
}
'''
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            harness_cpp = tmp_path / "harness.cpp"
            exe_suffix = ".exe" if os.name == "nt" else ""
            bin_path = tmp_path / f"harness{exe_suffix}"
            harness_cpp.write_text(harness, encoding="utf-8")
            subprocess.run(
                [
                    "g++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    f"-I{FW_MAIN / 'core'}",
                    str(FW_MAIN / "core" / "automation_traces.cpp"),
                    str(harness_cpp),
                    "-o", str(bin_path),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            res = subprocess.run([str(bin_path)], check=True, capture_output=True, text=True)
            lines = [ln for ln in res.stdout.splitlines() if ln.strip()]
            self.assertEqual(len(lines), 2)

            # First JSON payload: 3 traces newest-first (r2, r1 blocked, r1 completed)
            data = json.loads(lines[0])
            self.assertEqual(len(data["traces"]), 3)

            t_r2, t_blocked, t_r1 = data["traces"]
            # r2: truncated + failed branch auto-promoted outcome to "failed"
            self.assertEqual(t_r2["rule_id"], "r2")
            self.assertEqual(t_r2["trigger_source"], "manual")
            self.assertEqual(t_r2["outcome"], "failed")
            self.assertTrue(t_r2["truncated"])
            self.assertEqual(len(t_r2["steps"]), 24)
            self.assertEqual(t_r2["steps"][0]["branch_kind"], "repeat")
            self.assertEqual(t_r2["steps"][0]["status"], "failed")
            self.assertEqual(t_r2["steps"][-1]["phase"], "result")
            self.assertEqual(t_r2["steps"][-1]["status"], "failed")

            # r1 blocked: offline wall clock omits started_at_ms, preserves age_ms & voltage rounding
            self.assertEqual(t_blocked["rule_id"], "r1")
            self.assertEqual(t_blocked["outcome"], "stopped_condition")
            self.assertNotIn("started_at_ms", t_blocked)
            self.assertEqual(t_blocked["age_ms"], 2000)
            self.assertEqual(t_blocked["context"]["voltage"], "12.50")

            # r1 happy path: escaped JSON, updated repeat branch precedes indented child action
            self.assertEqual(t_r1["rule_id"], "r1")
            self.assertEqual(t_r1["rule_name"], 'Rule "Quoted" \\ Test')
            self.assertEqual(t_r1["outcome"], "completed")
            self.assertEqual(t_r1["age_ms"], 4000)
            self.assertEqual(t_r1["duration_ms"], 10)
            self.assertEqual(t_r1["context"]["voltage"], "14.11")
            self.assertTrue(t_r1["context"]["wifi_connected"])
            self.assertEqual(t_r1["context"]["wifi_ssid"], 'Shop"WiFi')
            self.assertEqual(len(t_r1["steps"]), 4)
            self.assertEqual(t_r1["steps"][0]["detail"], "Line1\nLine2\t\\ok")
            self.assertEqual(t_r1["steps"][1]["phase"], "branch")
            self.assertEqual(t_r1["steps"][1]["branch_kind"], "repeat")
            self.assertEqual(t_r1["steps"][1]["status"], "passed")
            self.assertEqual(t_r1["steps"][1]["duration_ms"], 8)
            self.assertEqual(t_r1["steps"][2]["indent"], 1)
            self.assertEqual(t_r1["steps"][-1]["phase"], "result")

            # Second JSON payload: wrap-around newest-first ordering
            wrap_data = json.loads(lines[1])
            self.assertEqual([t["rule_id"] for t in wrap_data["traces"]], ["wrap_44", "wrap_43", "wrap_42"])


if __name__ == "__main__":
    unittest.main()
