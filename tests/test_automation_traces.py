import json
import re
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

    def test_cmake_and_routes_registered(self):
        self.assertIn('"core/automation_traces.cpp"', self.cmake)
        get_pos = self.api_cpp.find('reg_uri("/api/automations/traces", HTTP_GET, api_automations_traces_get_handler);')
        del_pos = self.api_cpp.find('reg_uri("/api/automations/traces", HTTP_DELETE, api_automations_traces_delete_handler);')
        base_pos = self.api_cpp.find('reg_uri("/api/automations", HTTP_GET, api_get_automations_handler);')
        self.assertGreater(get_pos, 0)
        self.assertGreater(del_pos, 0)
        self.assertLess(get_pos, base_pos, "Specific /api/automations/traces route must be registered before /api/automations")
        self.assertLess(del_pos, base_pos)

    def test_ws_broadcast_signature_and_trigger_id(self):
        self.assertIn('const std::string& trigger_id = ""', self.api_h)
        self.assertIn('void broadcast_ws_automation_event(const std::string& id, const std::string& name, const std::string& trigger_id)', self.api_cpp)
        self.assertIn('\\"trigger_id\\":\\"', self.api_cpp)

    def test_psram_backed_storage_and_engine_hooks(self):
        self.assertIn("MALLOC_CAP_SPIRAM", self.traces_cpp)
        self.assertIn("automation_traces_init();", self.can_engine)
        self.assertIn("automation_traces_begin(", self.can_engine)
        self.assertIn("automation_traces_commit(", self.can_engine)
        self.assertIn("automation_traces_should_record_blocked(", self.can_engine)
        self.assertIn("TraceOutcome::STOPPED_CONDITION", self.can_engine)

    def test_host_cpp_compilation_and_json_contract(self):
        if shutil.which("g++") is None:
            self.skipTest("g++ not available for host compilation test")
        harness = r'''
#include <cassert>
#include <iostream>
#include "automation_traces.h"
int main() {
    automation_traces_init();
    auto s = automation_traces_begin("r1", "Test Rule", "t1", "CAN 0x200 D1=0x01",
        TraceSource::DEVICE_TRACE, 5000, 1710000000000LL, 14100, true, true, "ShopWiFi");
    assert(s != nullptr);
    automation_traces_add_step(s, TracePhase::TRIGGER, TraceStatus::EXECUTED, 0, TraceBranchKind::NONE,
        0, 0, "trigger", "CAN 0x200 matched", "Bus 0", "D1=0x01");
    automation_traces_add_step(s, TracePhase::ACTION, TraceStatus::EXECUTED, 0, TraceBranchKind::NONE,
        2, 4, "action/0", "TX 0x4A2", "Bus 0", "OK");
    automation_traces_commit(s, TraceOutcome::COMPLETED, 5010);
    std::cout << automation_traces_to_json("r1", 10, 6000) << std::endl;
    assert(automation_traces_clear("r1") == 1);
    assert(automation_traces_count() == 0);
    return 0;
}
'''
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            harness_cpp = tmp_path / "harness.cpp"
            bin_path = tmp_path / "harness"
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
            data = json.loads(res.stdout)
            self.assertEqual(len(data["traces"]), 1)
            t = data["traces"][0]
            self.assertEqual(t["rule_id"], "r1")
            self.assertEqual(t["outcome"], "completed")
            self.assertEqual(t["age_ms"], 1000)
            self.assertEqual(t["duration_ms"], 10)
            self.assertEqual(t["context"]["voltage"], "14.10")
            self.assertTrue(t["context"]["wifi_connected"])
            self.assertEqual(t["context"]["wifi_ssid"], "ShopWiFi")
            self.assertEqual(len(t["steps"]), 3)
            self.assertEqual(t["steps"][-1]["phase"], "result")


if __name__ == "__main__":
    unittest.main()
