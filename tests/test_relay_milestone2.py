#!/usr/bin/env python3
"""
Milestone 2 relay topology / API / remote TX guardrail checks.

Covers (static checks on the real firmware + frontend sources):
  - CanTopology.remote_buses + resolve_logical_bus_endpoint() (local port always wins, zero heap)
  - preferences.json `can_topology.remote_buses` parsing and BUS_CONFIG push
  - GET /api/relays, POST /api/relays/control, and the /api/system/status "relays" summary
  - can_engine.cpp remote TX_SINGLE dispatch when a step's bus is not wired locally
  - Frontend settings.ts / busTopology.ts / relay UI wiring

Runs automatically with:
    python -m unittest discover -s tests
"""

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
FW_MAIN = REPO_ROOT / "firmware" / "main"
FRONTEND_SRC = REPO_ROOT / "frontend" / "src"


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def function_body(src: str, signature: str) -> str:
    """Return the text of the brace-balanced body that follows `signature`."""
    start = src.index(signature)
    open_idx = src.index("{", start)
    depth = 0
    for i in range(open_idx, len(src)):
        if src[i] == "{":
            depth += 1
        elif src[i] == "}":
            depth -= 1
            if depth == 0:
                return src[open_idx : i + 1]
    raise AssertionError(f"unbalanced braces after {signature}")


class TestTopologyResolver(unittest.TestCase):
    def setUp(self):
        self.types_h = read(FW_MAIN / "core" / "types.h")

    def test_remote_bus_binding_is_heap_free(self):
        self.assertRegex(self.types_h, r"struct RemoteBusBinding\s*{\s*char relay_id\[13\]")
        self.assertIn("RemoteBusBinding remote_buses[8];", self.types_h)
        self.assertIn("enum class BusEndpointKind", self.types_h)
        self.assertNotRegex(self.types_h, r"remote_buses\s*;\s*//.*std::")

    def test_topology_equality_includes_remote_buses(self):
        body = function_body(self.types_h, "bool operator==(const CanTopology& o) const")
        self.assertIn("remote_buses[i]", body)

    def test_local_port_wins_before_remote_lookup(self):
        body = function_body(self.types_h, "inline BusEndpoint resolve_logical_bus_endpoint")
        self.assertLess(body.index("resolve_logical_bus_port"), body.index("remote_buses"))
        self.assertIn("BusEndpointKind::LOCAL", body)
        self.assertIn("BusEndpointKind::REMOTE", body)

    def test_mitm_rule_ignores_remote_buses(self):
        body = function_body(self.types_h, "constexpr inline bool can_topology_allows_mitm")
        self.assertNotIn("remote", body)

    def test_catalog_steps_keep_logical_bus_for_remote_dispatch(self):
        step_body = function_body(self.types_h, "struct CatalogStep")
        self.assertIn("LogicalBus logical_bus", step_body)
        self.assertIn("a.logical_bus = cs.logical_bus;", self.types_h)
        parser = read(FW_MAIN / "core" / "parser.cpp")
        self.assertGreaterEqual(parser.count("set_catalog_step_logical_bus(entity, step);"), 2)


class TestPreferencesAndEngine(unittest.TestCase):
    def setUp(self):
        self.engine = read(FW_MAIN / "core" / "can_engine.cpp")

    def test_remote_buses_parsed_and_validated(self):
        body = function_body(self.engine, "static void parse_remote_buses_json")
        self.assertIn("strlen(rid->valuestring) != 12", body)
        self.assertIn("port->valueint >= 2", body)
        self.assertIn("remote_buses[static_cast<uint8_t>(bus) - 1U]", body)

    def test_topology_pushed_to_relay_after_load(self):
        body = function_body(self.engine, "void can_engine_load_preferences")
        self.assertIn("parse_remote_buses_json", body)
        self.assertLess(body.index("parser_set_can_topology"), body.index("relay_link_apply_topology"))

    def test_remote_tx_dispatch_only_when_local_bus_unwired(self):
        helper = function_body(self.engine, "static bool try_remote_can_tx")
        self.assertIn("resolve_logical_bus_endpoint", helper)
        self.assertIn("relay_link_send_tx_single", helper)
        self.assertIn("BusEndpointKind::REMOTE", helper)
        # The remote path must be the first thing tried for unwired steps and never touch can_send()
        self.assertNotIn("can_send(", helper)
        burst = function_body(
            self.engine,
            "static void execute_can_burst_ctx(uint32_t can_id, const PsramVector<ActionStep>& steps,\r\n"
            "                                  uint32_t delay_ms, const EvalContext& ctx, int depth) {"
            if "\r\n" in self.engine
            else "static void execute_can_burst_ctx(uint32_t can_id, const PsramVector<ActionStep>& steps,\n"
            "                                  uint32_t delay_ms, const EvalContext& ctx, int depth) {",
        )
        guard = burst.index("if (step.bus >= CAN_BUS_COUNT)")
        self.assertIn("try_remote_can_tx(step, tx_msg, frame_delay_ms)", burst[guard : guard + 400])
        self.assertLess(guard, burst.index("can_send(target_bus"))


class TestRelayLinkTopology(unittest.TestCase):
    def setUp(self):
        self.link = read(FW_MAIN / "net" / "relay_link.cpp")

    def test_apply_topology_validates_fd_and_replays_on_ready(self):
        body = function_body(self.link, "void relay_link_apply_topology")
        self.assertIn("fd_mask", body)
        self.assertIn("relay_link_send_bus_config", body)
        # Local wiring wins, so such bindings must stay idle
        self.assertIn("resolve_logical_bus_port", body)
        self.assertGreaterEqual(
            self.link.count("relay_link_apply_topology(parser_get_can_topology());"),
            2,
            "Both HELLO and ctrl_subscribed READY transitions must apply topology",
        )

    def test_header_has_stub_for_non_ble_builds(self):
        self.assertIn("void relay_link_apply_topology(const CanTopology&) {}", self.link)
        self.assertIn("void relay_link_get_counts(size_t* out_paired, size_t* out_ready)", self.link)


class TestRelayApi(unittest.TestCase):
    def setUp(self):
        self.api = read(FW_MAIN / "net" / "api.cpp")

    def test_routes_registered(self):
        self.assertIn('reg_uri("/api/relays", HTTP_GET, api_relays_get_handler);', self.api)
        self.assertIn('reg_uri("/api/relays/control", HTTP_POST, api_relays_control_handler);', self.api)

    def test_uri_budget_not_exceeded(self):
        m = re.search(r"config\.max_uri_handlers\s*=\s*(\d+)\s*;", self.api)
        self.assertIsNotNone(m, "config.max_uri_handlers must be configured")
        max_handlers = int(m.group(1))
        self.assertGreaterEqual(max_handlers, 64)
        self.assertLessEqual(len(re.findall(r"\breg_uri\(", self.api)), max_handlers)

    def test_control_actions(self):
        body = function_body(self.api, "static esp_err_t api_relays_control_handler")
        for action in ("pair", "cancel_pair", "unpair", "rename", "identify", "dismiss", "scan"):
            self.assertIn(f'"{action}"', body)
        for call in (
            "relay_link_start_pairing",
            "relay_link_cancel_pairing",
            "relay_link_unpair",
            "relay_link_rename",
            "relay_link_send_identify",
            "relay_link_dismiss_discovered",
        ):
            self.assertIn(call, body)
        # Unpair strips remote_buses bindings pointing at the relay (in RAM and preferences.json)
        self.assertIn("RemoteBusBinding()", body)
        self.assertIn("/spiffs/preferences.json", body)

    def test_handlers_do_not_hold_relay_locks(self):
        # s_relay_mutex is private to relay_link.cpp; api.cpp must go through the public API only
        self.assertNotIn("s_relay_mutex", self.api)

    def test_system_status_has_relays_summary(self):
        self.assertIn('cJSON_AddObjectToObject(root, "relays")', self.api)
        for key in ("paired_count", "ready_count", "remote_buses"):
            self.assertIn(f'"{key}"', self.api)


class TestFrontendRelaySurface(unittest.TestCase):
    def test_settings_normalizes_remote_buses(self):
        src = read(FRONTEND_SRC / "types" / "settings.ts")
        self.assertIn("remote_buses?: RemoteBusesConfig", src)
        self.assertIn("normalizeRemoteBuses", src)
        self.assertIn("/^[0-9a-fA-F]{12}$/", src)

    def test_bus_topology_unlocks_remote_buses_and_offline_badge(self):
        src = read(FRONTEND_SRC / "utils" / "busTopology.ts")
        self.assertIn("topo.remote_buses", src)
        self.assertIn("relay offline", src)

    def test_ui_wiring(self):
        wiring = read(FRONTEND_SRC / "components" / "settings" / "VehicleWiringView.tsx")
        self.assertIn("RemoteRelaysCard", wiring)
        app = read(FRONTEND_SRC / "App.tsx")
        self.assertIn("RelayDiscoveryPrompt", app)
        store = read(FRONTEND_SRC / "services" / "relayStore.ts")
        for token in ("/api/relays", "/api/relays/control", "relay_status", "relay_discovered"):
            self.assertIn(token, store)

    def test_prompt_uses_native_overlays(self):
        prompt = read(FRONTEND_SRC / "components" / "relays" / "RelayDiscoveryPrompt.tsx")
        self.assertIn('popover="manual"', prompt)
        dialog = read(FRONTEND_SRC / "components" / "relays" / "RelayPairDialog.tsx")
        self.assertIn("showModal()", dialog)
        self.assertNotIn('role="dialog"', dialog)

    def test_relay_offline_badge_and_reactivity_wired_across_views(self):
        card = read(FRONTEND_SRC / "components" / "CommandCard.tsx")
        self.assertIn("useRelayReadyMap", card)
        self.assertIn("availability.relayOfflineBadge", card)
        detail = read(FRONTEND_SRC / "components" / "CommandDetailModal.tsx")
        self.assertIn("useRelayReadyMap", detail)
        self.assertIn("remote_buses", detail)
        dash = read(FRONTEND_SRC / "components" / "VehicleDashboard.tsx")
        self.assertIn("useRelayReadyMap", dash)


if __name__ == "__main__":
    unittest.main()
