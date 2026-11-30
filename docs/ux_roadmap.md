# CAN Do — UX & Multi-Bus Implementation Roadmap

This document outlines a **5-thread implementation plan** for multi-bus topology awareness, smart MITM guardrails, dynamic compatibility/status UX, live trigger learning & diagnostics, and secure credential storage. Each thread is scoped to be run independently (with Threads 3 & 4 parallelizable after Thread 2, and Thread 5 completely independent).

---

## Dependency Overview

```mermaid
flowchart LR
    T1["Thread 1: Bus Topology Core\n(Catalog + Firmware Routing + PHY)"] --> T2["Thread 2: Bus Setup UX\n& Dimmed-With-Reason Gating"]
    T2 --> T3["Thread 3: Global Status Ribbon,\nDynamic Compat, Trim Overrides & C3 Cleanup"]
    T2 --> T4["Thread 4: Live Trigger Learn,\nVerify Wiring & Inline Rule Diagnostics"]
    T5["Thread 5: NVS Credentials (Option A)\n& Setup Backup/Restore"]
```

* **Thread 5** is 100% independent and can be executed anytime (including first or in parallel).
* **Threads 3 & 4** can run in parallel once **Thread 2** is complete.

---

## Shared Contracts (Consistent Across All Threads)

### 1. Canonical Bus Registry (8 E-GMP Buses + `none`)

| ID | Label | Default PHY | Notes |
| :--- | :--- | :--- | :--- |
| `m_can` | `M-CAN` | Classic 500k | Default when `rx_buses` / `tx_buses` is omitted |
| `b_can` | `B-CAN` | Classic 500k | Body |
| `i_can` | `I-CAN` | Classic 500k | Interior |
| `d_can` | `D-CAN (OBD-II Port)` | Classic 500k | Diagnostic / OBD-II |
| `c_can` | `C-CAN FD` | CAN FD 500k/2M | Chassis FD |
| `e_can` | `E-CAN FD` | CAN FD 500k/2M | EV / ADAS FD |
| `g_can` | `G-CAN FD` | CAN FD 500k/2M | Gateway FD |
| `p_can` | `P-CAN FD` | CAN FD 500k/2M | Powertrain FD |
| `none` | `Not Connected` | — | Unconnected channel |

### 2. Preferences Schema (`/spiffs/preferences.json` & `UserPreferences`)

```json
{
  "can_topology": {
    "can0": "m_can",
    "can1": "none",
    "mitm_vehicle_port": 0,
    "phy_override": { "can0": "auto", "can1": "auto" }
  },
  "mitm_bridge_enabled": false,
  "feature_overrides": {
    "add": [],
    "remove": []
  }
}
```

* **Migration rule:** If `can_topology` is missing on boot/load, default `can0: "m_can"` and `can1: (mitm_bridge_enabled ? "m_can" : "none")`.

### 3. `/api/system/status` Additions (per channel `can0` / `can1`)

```json
"can0": {
  "online": true,
  "driver": "twai",
  "fd_capable": false,
  "assigned_bus": "m_can",
  "mode": "classic_500k",
  "last_rx_age_ms": 42
}
```

### 4. Catalog Command Network Schema (`network`)

On E-GMP, the Central Gateway frequently broadcasts state frames onto multiple buses (e.g., `0x559` / `0x410` readable on both `M-CAN` and `B-CAN`), whereas injected commands (`TX`) are typically only accepted on one specific bus. Each command in `catalog/can_do_catalog.json` uses explicit logical bus arrays:

```json
"network": {
  "rx_buses": ["m_can", "b_can"],
  "tx_buses": ["b_can"],
  "mitm": {
    "bus": "m_can",
    "direction": "module_to_vehicle",
    "requirement": "recommended"
  }
}
```

* **`network.rx_buses`** (`LogicalBus[]`): Every logical bus where `state_can_id` is readable (Triggers, Conditions, live Dashboard sensors). Defaults to `["m_can"]` when omitted on RX-capable commands.
* **`network.tx_buses`** (`LogicalBus[]`, ordered — first wired match wins): Every logical bus where `action_can_id` is accepted for transmission (Actions, Dashboard controls). Defaults to `["m_can"]` when omitted on TX-capable commands; empty `[]` for RX-only sensors.
* **`network.mitm`**: Uses logical `bus` (`LogicalBus`), `direction` (`"module_to_vehicle" | "vehicle_to_module"`), and `requirement` (`"none" | "recommended" | "required"`), replacing raw `0`/`1` port indices in UI and new entries while keeping legacy `bus`, `source_bus`, and `target_bus` fields backward-compatible.

### 5. Global Firmware Guardrails (Applies to Every Firmware Thread)

* **Lock ordering:** Never call `mqtt_mgr_publish_*`, `broadcast_ws_*`, or `can_engine_on_*` while holding `s_ble_mutex`, `g_automations_mutex`, or `g_catalog_mutex`.
* **Memory & PSRAM:** Keep `internal_free_heap >= 48 KB` on ESP32-S3; use `PsramVector` / `PsramAllocator` (`firmware/main/core/psram_alloc.h`) for catalog/index containers and keep `CanEntity` / `CatalogStep` compact. Never place stacks of tasks that touch Flash, LittleFS, or NVS in PSRAM.
* **1-Based Indexing & Validation:** Keep catalog payload bytes strictly **1-based (`D1`–`D8`)** and run `python scripts/optimize_catalog.py` + `tests/`.

---

## Thread 1 — Bus Topology Core (Catalog, Firmware Routing & Auto PHY)

**Goal:** Decouple logical vehicle buses from physical `CAN0`/`CAN1` ports in the catalog, firmware parser/engine, MCP2518FD driver, and `/api/system/status`.

**Prerequisites:** None.

**Key Files:**
* [`catalog/can_do_catalog.json`](../catalog/can_do_catalog.json) & [`scripts/optimize_catalog.py`](../scripts/optimize_catalog.py)
* [`firmware/main/core/types.h`](../firmware/main/core/types.h)
* [`firmware/main/core/mcp2518fd.cpp`](../firmware/main/core/mcp2518fd.cpp) & `mcp2518fd.h`
* [`firmware/main/core/parser.cpp`](../firmware/main/core/parser.cpp)
* [`firmware/main/core/can_engine.cpp`](../firmware/main/core/can_engine.cpp)
* [`firmware/main/net/api.cpp`](../firmware/main/net/api.cpp)
* [`frontend/src/types/catalog.ts`](../frontend/src/types/catalog.ts) & [`frontend/src/types/settings.ts`](../frontend/src/types/settings.ts)

**Scope:**
1. **Catalog & Validator:** Add optional `network.rx_buses`, `network.tx_buses`, and logical `network.mitm` fields (`bus`, `direction`, `requirement: "none" | "recommended" | "required"`) to schema + `optimize_catalog.py` validation (defaulting unspecified RX/TX entries to `["m_can"]` and preserving legacy `bus`/`source_bus`/`target_bus` compatibility). Tag the 4 existing MITM commands with their `bus`, `direction`, and `requirement`, and verify any non-M-CAN commands (e.g., `d_can` UDS / `b_can` / `p_can`).
2. **Firmware Topology & Routing:**
   * Add compact `LogicalBus` enum (`uint8_t`) and `CanTopology` config loaded from `/spiffs/preferences.json` (and reloaded on `POST /api/preferences`).
   * In `parser.cpp`, resolve `entity.bus` to whichever physical port (`CAN 0` or `CAN 1`) matches `rx_buses`, resolve `entity.action_bus` and `CatalogStep::bus` to the first wired match in `tx_buses`, and resolve logical MITM `bus` + `direction` into physical `source_bus`/`target_bus` via `mitm_vehicle_port`.
   * **MITM Safety Interlock:** Refuse enabling `mitm_bridge_enabled` in `can_engine.cpp` and `POST /api/system/control` unless `can0 == can1 && can0 != NONE` (return `400` with clear message if attempted on mismatched buses).
3. **Dynamic MCP2518FD PHY + TWAI Guard:**
   * Let `dual_can_init()` / reconfigure set each MCP2518FD port to Classic 500k (`m/b/i/d_can`) vs. CAN FD 500k/2M (`c/e/g/p_can`) per `can_topology` + optional `phy_override`.
   * If a TWAI-only port (`!dual_can_is_available(CAN_BUS_0)`) is ever assigned an FD bus via an imported config, force that port into `TWAI_MODE_LISTEN_ONLY` and log a warning so it cannot error-frame a live FD bus.
4. **Status API:** Add `fd_capable`, `assigned_bus`, and `last_rx_age_ms` to `can0`/`can1` in `GET /api/system/status` (and update Vite dev mocks in [`frontend/vite.config.ts`](../frontend/vite.config.ts)).

**Verify:**
* `python scripts/optimize_catalog.py --check`
* `python -m unittest discover -s tests`
* `idf.py build` (both `wican-eb-s3` and `s3_devkit`)
* `cd frontend && npm run lint`

**Starter Prompt for Thread 1:**
> Read `docs/ux_roadmap.md` and implement **Thread 1 (Bus Topology Core)**: add the 8 canonical E-GMP logical buses (`m_can`, `b_can`, `i_can`, `d_can` Classic 500k; `c_can`, `e_can`, `g_can`, `p_can` CAN FD 500k/2M; plus `none`) plus `network.rx_buses`, `network.tx_buses`, and logical `network.mitm` (`bus`, `direction`, `requirement`) to `catalog/can_do_catalog.json` schema + `scripts/optimize_catalog.py`, `frontend/src/types/{catalog,settings}.ts`, and firmware (`types.h`, `parser.cpp`, `can_engine.cpp`, `mcp2518fd.cpp`, `api.cpp`). Support `can_topology` in `/spiffs/preferences.json` (`can0`, `can1`, `mitm_vehicle_port`, `phy_override`), route `rx_buses` → `entity.bus`, `tx_buses` → `entity.action_bus`/`CatalogStep::bus`, and logical MITM `bus`+`direction` via `mitm_vehicle_port`, auto-configure MCP2518FD Classic vs. FD per port, force TWAI Listen-Only if assigned an FD bus, interlock MITM unless `can0 === can1 && can0 !== none`, and expose `fd_capable`, `assigned_bus`, and `last_rx_age_ms` on `can0`/`can1` in `/api/system/status`. Follow all `GEMINI.md` memory/lock guardrails.

---

## Thread 2 — Bus Setup/Settings UX, MITM Interlock, Catalog Editor/Filter & Dimmed-With-Reason Gating

**Goal:** Build the user-facing bus assignment flow in Onboarding & Device Settings, the smart MITM offer/swap/interlock, explicit Rx/Tx bus editing & filtering in the Catalog UI, and role-aware "dimmed with reason" availability across the app.

**Prerequisites:** Thread 1 merged.

**Key Files:**
* New shared helper: `frontend/src/utils/busTopology.ts` (bus metadata, port availability, role-aware Rx/Tx/MITM availability resolver)
* [`frontend/src/components/OnboardingWizardModal.tsx`](../frontend/src/components/OnboardingWizardModal.tsx)
* [`frontend/src/components/DeviceDashboard.tsx`](../frontend/src/components/DeviceDashboard.tsx)
* [`frontend/src/components/VehicleDashboard.tsx`](../frontend/src/components/VehicleDashboard.tsx)
* [`frontend/src/components/AutomationBuilder.tsx`](../frontend/src/components/AutomationBuilder.tsx)
* [`frontend/src/components/CommandEditorModal.tsx`](../frontend/src/components/CommandEditorModal.tsx)
* [`frontend/src/components/CommandDetailModal.tsx`](../frontend/src/components/CommandDetailModal.tsx)
* [`frontend/src/components/CommandFilter.tsx`](../frontend/src/components/CommandFilter.tsx)
* [`frontend/src/components/CommandCard.tsx`](../frontend/src/components/CommandCard.tsx) & [`frontend/src/components/GroupedCommandView.tsx`](../frontend/src/components/GroupedCommandView.tsx)

**Scope:**
1. **Shared Helper (`busTopology.ts`):**
   * Exports the 8-bus registry (`id`, `label`, `isFd`, `defaultPhy`) + role-aware `getCommandAvailability(cmd, topology, mitmEnabled, equippedFeatures)` returning `{ rxAvailable, txAvailable, matchedRxBus?, matchedTxBus?, dimmedReason?, warningBadge? }`.
   * Hybrid RX+TX commands keep live sensor / Trigger / Condition functionality enabled whenever `rx_buses` matches a wired port, even if `tx_buses` is dimmed (`TX requires B-CAN`).
2. **Setup Wizard & Device Settings (`OnboardingWizardModal` + `DeviceDashboard`):**
   * Add a reusable **CAN Bus Wiring** section (`CAN 0` & `CAN 1` selectors).
   * **Per-port FD guardrail:**
     * Live device with `fd_capable === false` → gray out the 4 FD buses with `CAN FD · Use CAN 1` (or show a red/amber warning banner if an existing config assigned an FD bus to a TWAI port).
     * Live device with `fd_capable === true` → all 8 selectable (works seamlessly for both official boards and DIY MCP2518FD builds).
     * Offline preview (`fd_capable === undefined`) → all 8 selectable with subtle `FD` badge + note.
   * **MITM Flow:**
     * `can0 === can1` (not `none`) → inline callout offering `[Enable MITM Bridge]` with uncut-bus warning + `CAN 0: Vehicle ⇄ CAN 1: Module` **Swap** toggle once enabled.
     * `can0 !== can1` → MITM toggle disabled with reason *"MITM requires both ports inline on the same bus"*.
   * Upgrade `DeviceDashboard` channel chips from `C0: OK / C1: OK` to `C0 · M-CAN` / `C1 · B-CAN` (or `C0 · M-CAN (Vehicle) ⇄ C1 · M-CAN (Module)`).
3. **Catalog Editor, Detail, Cards & Filter UX:**
   * **`CommandEditorModal.tsx`:** Replace raw `CAN Bus Index (0–4)` and `Action Bus Index (0–4)` number inputs with **Rx Buses (Readable On)** and **Tx Buses (Transmittable On)** multi-select bus pills from the 8-bus registry (first Tx bus = preferred TX bus). Replace MITM `Source Bus (0–4)` / `Target Bus (0–4)` numbers with logical **MITM Bus**, **Blocked Direction** (`Module → Vehicle` vs. `Vehicle → Module`), and **Requirement** (`None` / `Recommended` / `Required`).
   * **`CommandDetailModal.tsx`:** Display explicit **Rx Buses** and **Tx Buses** rows in the Overview tab with live wired/unwired port status (e.g., `Rx: M-CAN ✓ (CAN 0), B-CAN` · `Tx: B-CAN (Not connected)`).
   * **`CommandCard.tsx` / `GroupedCommandView.tsx`:** Show a single pill when Rx and Tx match (`M-CAN`), or a split badge (`Rx: M-CAN · Tx: B-CAN`) with per-direction availability styling when they differ.
   * **`CommandFilter.tsx`:** Add a **CAN Bus Filter** (`All Buses`, **`My Connected Buses`**, or any individual bus) that evaluates `rx_buses` when Role = Trigger/Condition, `tx_buses` when Role = Action, and `rx_buses ∪ tx_buses` when Role = All.
4. **Role-Aware Dimmed-With-Reason Gating:**
   * `VehicleDashboard`: Keep live sensor/state readouts active when `rxAvailable` is true, and dim (`opacity-50`, non-interactive) TX controls when `txAvailable` is false (missing TX bus or unmet `mitm.requirement === "required"`), showing a concise reason pill (`TX requires B-CAN`, `Requires M-CAN MITM`) with a quick link to Device Settings. Keep `mitm.requirement === "recommended"` enabled with an amber hint pill.
   * `AutomationBuilder`: Evaluate Triggers & Conditions against `rxAvailable` and Actions against `txAvailable`; dim unavailable TX actions in the action picker with bus/MITM reason chip, and show a non-destructive warning banner on any existing saved rule step whose bus was later unwired.

**Verify:**
* `cd frontend && npm run lint && npm run build` (confirm LittleFS bundle budget stays lean).

**Starter Prompt for Thread 2:**
> Read `docs/ux_roadmap.md` and implement **Thread 2 (Bus Setup UX, Catalog Editor/Filter & Dimmed-With-Reason Gating)** on top of Thread 1. Create `frontend/src/utils/busTopology.ts` with the 8 E-GMP buses (`B/D/I/M` Classic, `C/E/G/P` FD) and role-aware `rxAvailable`/`txAvailable` resolver. Add the CAN 0 / CAN 1 wiring selector to `OnboardingWizardModal.tsx` and `DeviceDashboard.tsx`: gray out FD buses when live `fd_capable === false` (allow with `FD` badge when offline), show the inline MITM Bridge offer + Vehicle/Module side Swap + uncut-bus warning when `can0 === can1`, and lock out MITM when `can0 !== can1`. Update `CommandEditorModal.tsx` (replace raw `0–4` bus inputs with Rx Buses / Tx Buses multi-select pills and logical MITM bus/direction/requirement), `CommandDetailModal.tsx` (explicit Rx/Tx bus rows with live port status), `CommandCard.tsx` / `GroupedCommandView.tsx` (unified or split Rx/Tx badges), and `CommandFilter.tsx` (role-aware Bus filter including `My Connected Buses`). Apply role-aware dimmed-with-reason gating to `VehicleDashboard.tsx` and `AutomationBuilder.tsx`, and update `DeviceDashboard` channel status chips. Verify with `npm run lint` and `npm run build`.

---

## Thread 3 — Global Status Ribbon, Dynamic Compatibility, Trim Overrides, 12V Gate & C3 Cleanup

**Goal:** Deliver global status visibility, dynamic catalog-derived automation compatibility, vehicle trim feature overrides with catalog feedback, 12V safety-gate visibility, and leftover ESP32-C3 cleanup.

**Prerequisites:** Thread 2 merged (uses `busTopology.ts` and `UserPreferences`).

**Key Files:**
* New component: `frontend/src/components/GlobalStatusRibbon.tsx` (mounted in [`frontend/src/App.tsx`](../frontend/src/App.tsx))
* New helper: `frontend/src/utils/ruleCompatibility.ts`
* [`frontend/src/components/CommunityAutomationsModal.tsx`](../frontend/src/components/CommunityAutomationsModal.tsx)
* [`frontend/src/components/OnboardingWizardModal.tsx`](../frontend/src/components/OnboardingWizardModal.tsx) & [`frontend/src/components/VehicleDashboard.tsx`](../frontend/src/components/VehicleDashboard.tsx)
* [`frontend/src/components/ContributeModal.tsx`](../frontend/src/components/ContributeModal.tsx)
* [`frontend/src/components/DeviceDashboard.tsx`](../frontend/src/components/DeviceDashboard.tsx)
* [`.github/workflows/firmware.yml`](../.github/workflows/firmware.yml), [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml), [`firmware/can-do-esp32c3.bin`](../firmware/can-do-esp32c3.bin)

**Scope:**
1. **Global Blocking-Mode Status Ribbon:** Thin top banner visible across all tabs *only* when blocking states are active:
   * Listen-Only / Sniffer mode active → `[Disable]`
   * SavvyCAN (GVRET) connected (`gvret_clients > 0`) → automations paused + `[Disconnect]`
   * Automations master switch OFF → `[Resume]`
   * CAN bus asleep (`last_rx_age_ms` stale on all connected buses) → info banner (*"Vehicle bus asleep — wake car to send commands"*).
2. **Dynamic Rule Compatibility:** `deriveRuleRequirements(rule, catalog)` walks triggers/conditions (checking `rx_buses`) and actions (checking `tx_buses` + `mitm.requirement`) alongside `requires_feature` strictly from `can_do_catalog.json` (zero manual flags on automations). Render readiness badges (`Ready` vs. dimmed/amber reason chips) on `CommunityAutomationsModal` presets and user automation cards.
3. **Trim Feature Overrides + Feedback Prompt:**
   * Resolve effective vehicle features as `(trim.features ∪ overrides.add) \ overrides.remove` across `VehicleDashboard` and `ruleCompatibility`.
   * Add an expandable **"Customize equipped features"** checklist in Setup Step 1 & Vehicle/Device Settings.
   * Whenever `overrides.add` or `overrides.remove` is non-empty, display: *"Looks like we missed something for [Trim Name] (`+360 Camera`). Let us know!"* linking to a pre-filled GitHub Issue URL (or `ContributeModal`) with the exact vehicle ID, region, and diff.
4. **12V Safety-Gate & Power Tier Visibility:** Surface a clear badge when `vbat_volts < min_12v_gate_voltage` or low-power tier is gating UDS/Remote Climate (*"Paused — 12V at 12.0V, below 12.2V cutoff"*).
5. **ESP32-C3 Cleanup:** Remove leftover `esp32c3` dropdown/branches in `firmware.yml` and `deploy.yml`, delete stale `firmware/can-do-esp32c3.bin`, and update `'ESP32-C3'` fallback text in `DeviceDashboard.tsx` to `'ESP32-S3'`.

**Verify:**
* `cd frontend && npm run lint && npm run build`
* Validate YAML syntax on updated workflow files.

**Starter Prompt for Thread 3:**
> Read `docs/ux_roadmap.md` and implement **Thread 3 (Status Ribbon, Dynamic Compatibility, Trim Overrides, 12V Gate & C3 Cleanup)**: (1) Add `GlobalStatusRibbon.tsx` in `App.tsx` for Listen-Only/Sniffer, GVRET-connected, Automations-paused, and Bus-asleep states with one-click recovery actions. (2) Add `ruleCompatibility.ts` to dynamically derive bus/MITM/vehicle-feature requirements from `can_do_catalog.json` and render readiness badges in `CommunityAutomationsModal.tsx` and `AutomationBuilder.tsx`. (3) Add `feature_overrides` (`add`/`remove`) in Onboarding & Settings + effective feature resolution in `VehicleDashboard.tsx`, with a *"Looks like we missed something for this trim, let us know!"* pre-filled GitHub Issue / `ContributeModal` prompt when modified. (4) Surface 12V safety-gate & power-tier badges when `vbat_volts < min_12v_gate_voltage`. (5) Clean up leftover ESP32-C3 refs in `.github/workflows/{firmware,deploy}.yml`, `firmware/can-do-esp32c3.bin`, and `DeviceDashboard.tsx`.

---

## Thread 4 — Live Trigger Learn, Verify Bus Wiring & Inline Rule Diagnostics

**Goal:** Add interactive live capture for CAN/BLE triggers, passive bus wiring verification, and inline rule diagnostics using existing `/ws` and `/api/automations/diagnostics`.

**Prerequisites:** Thread 2 merged (for bus wiring UI placement).

**Key Files:**
* [`firmware/main/core/can_engine.cpp`](../firmware/main/core/can_engine.cpp) & [`firmware/main/net/api.cpp`](../firmware/main/net/api.cpp)
* [`frontend/src/components/AutomationBuilder.tsx`](../frontend/src/components/AutomationBuilder.tsx)
* [`frontend/src/components/OnboardingWizardModal.tsx`](../frontend/src/components/OnboardingWizardModal.tsx) & [`frontend/src/components/DeviceDashboard.tsx`](../frontend/src/components/DeviceDashboard.tsx)
* [`frontend/src/services/deviceWs.ts`](../frontend/src/services/deviceWs.ts)

**Scope:**
1. **Trigger Learn Mode (`AutomationBuilder`):**
   * Add a **"Press button to detect…"** button inside CAN & BLE trigger editors with a 10-second listening countdown.
   * Subscribe to `/ws` entity state transitions (filtering to catalog entities with `roles.includes('trigger')` or `domain === 'event'`) and live BLE button events; on first real event, auto-populate the trigger (`entity`, `state`/value, or `ble_button` + `ble_action`) and show a confirmation toast.
2. **Verify Bus Wiring (Setup & Settings):**
   * Firmware tracks a lightweight per-bus ring/bitset of recently seen CAN IDs (e.g., last 5s) and exposes `GET /api/can/bus_probe` (keeping RAM tiny — no dynamic heap churn).
   * UI **"Verify Wiring"** button checks live frames on `CAN 0` & `CAN 1` against known catalog IDs per logical bus and reports: *"Traffic detected on CAN 0 (matches M-CAN)"*, *"No traffic heard on CAN 1 — check harness or wake car"*, or *"Mismatch: CAN 0 traffic looks like M-CAN, not B-CAN"*.
3. **Inline Rule Diagnostics (`AutomationBuilder`):**
   * Expose `last_exec_age_ms` (from existing `rule.last_exec_time_ms`) in `GET /api/automations/diagnostics`.
   * On each rule card in `AutomationBuilder`, show compact **"Last ran X ago"** + expandable/inline live condition pass/fail chips (e.g., `Gear: Park ❌ (Drive)`, `Time Window ✅`) pulled lazily when viewing Automations.

**Verify:**
* `idf.py build`
* `cd frontend && npm run lint && npm run build`

**Starter Prompt for Thread 4:**
> Read `docs/ux_roadmap.md` and implement **Thread 4 (Live Trigger Learn, Verify Bus Wiring & Inline Rule Diagnostics)**: (1) In `AutomationBuilder.tsx`, add a 10s **"Press button to detect…"** learn mode for CAN and BLE triggers using live `/ws` events. (2) Add lightweight per-bus recent CAN ID tracking in `can_engine.cpp` + `GET /api/can/bus_probe` in `api.cpp` (following `GEMINI.md` memory/lock guardrails) and a **"Verify Wiring"** check in Setup & Device Settings that matches live bus IDs against `can_do_catalog.json`. (3) Expose `last_exec_age_ms` in `GET /api/automations/diagnostics` and render compact "Last ran" + live condition pass/fail pills on automation rule cards in `AutomationBuilder.tsx`.

---

## Thread 5 — Secure NVS Credential Storage (Option A) & Setup Backup/Restore

**Goal:** Eliminate plaintext Wi-Fi/MQTT password storage on LittleFS without touching eFuses by default, provide opt-in hardware NVS encryption, and support safe full-setup backup/restore.

**Prerequisites:** None (can run in parallel with any other thread).

**Key Files:**
* [`firmware/main/net/network_mgr.cpp`](../firmware/main/net/network_mgr.cpp)
* [`firmware/main/net/mqtt_mgr.cpp`](../firmware/main/net/mqtt_mgr.cpp)
* [`firmware/main/net/api.cpp`](../firmware/main/net/api.cpp)
* [`firmware/main/platform/persistent_settings.c`](../firmware/main/platform/persistent_settings.c) (or new `cred_store.cpp`)
* [`firmware/sdkconfig.defaults.esp32s3`](../firmware/sdkconfig.defaults.esp32s3) & [`firmware/sdkconfig.defaults.s3_devkit`](../firmware/sdkconfig.defaults.s3_devkit)
* [`frontend/src/components/DeviceDashboard.tsx`](../frontend/src/components/DeviceDashboard.tsx)

**Scope:**
1. **Move Secrets from LittleFS → NVS (Zero eFuses by Default):**
   * Create a small `cred_store` helper using a dedicated NVS namespace (`cando_creds`).
   * Migrate existing plaintext passwords from `/spiffs/networks.json` (STA + AP passwords) and `/spiffs/mqtt.json` (MQTT password) into NVS on first boot, then immediately scrub the `"password"` / `"ap_password"` fields from those LittleFS JSON files (keeping only non-secret SSID/priority/host/port/username in JSON).
   * Ensure `GET /api/wifi/networks` and `GET /api/mqtt` **never** return plaintext passwords (return `has_password: bool`).
2. **Opt-In Hardware NVS Encryption (Option A):**
   * Expose `nvs_encrypted: bool` in `/api/system/status`.
   * Add an explicit Device Settings security action: **"Enable Hardware NVS Encryption"** with a confirmation modal explaining it burns 1 of 6 ESP32-S3 HMAC eFuse key slots (permanent slot, compatible with re-flashing/wipes and other firmware) → firmware snapshots NVS secrets to RAM, burns/activates the HMAC key block, reformats encrypted NVS, re-writes secrets, and reboots cleanly.
3. **One-Click Setup Backup / Restore Bundle:**
   * **Export (`DeviceDashboard`):** Generates a single `.json` bundle containing `preferences`, `automations`, Wi-Fi SSIDs/priorities, and MQTT host/port/username — **all passwords stripped by default**.
   * **Opt-in Encrypted Vault:** Checkbox *"Include Wi-Fi & MQTT passwords (passphrase-encrypted)"* → prompts for passphrase and encrypts secrets with **AES-256-GCM + PBKDF2-SHA256** (WebCrypto / `mbedtls`) so plaintext passwords never touch disk.
   * **Import:** Validates schema, restores preferences + automations + non-secret Wi-Fi/MQTT settings, and prompts the user to re-enter passwords for any password-stripped networks/broker.

**Verify:**
* `idf.py build` (confirm `internal_free_heap >= 48 KB` and no NVS task stack in PSRAM).
* Test migration from legacy plaintext `networks.json` / `mqtt.json`.
* `cd frontend && npm run lint && npm run build`.

**Starter Prompt for Thread 5:**
> Read `docs/ux_roadmap.md` and implement **Thread 5 (Secure NVS Credentials Option A & Setup Backup/Restore)**: (1) Move Wi-Fi (STA + AP) and MQTT passwords out of LittleFS `/spiffs/networks.json` and `/spiffs/mqtt.json` into a dedicated ESP-IDF NVS namespace (`cando_creds`) with automatic one-time migration and scrubbing of legacy plaintext fields; ensure HTTP `GET` routes only return `has_password: bool`. Do **not** burn any eFuse by default. (2) Add an opt-in **"Enable Hardware NVS Encryption (burns 1 eFuse slot)"** flow in `DeviceDashboard.tsx` + `api.cpp` using ESP32-S3 HMAC eFuse NVS encryption, exposing `nvs_encrypted` in `/api/system/status`. (3) Add one-click Setup Backup/Restore in `DeviceDashboard.tsx` (preferences + automations + non-secret Wi-Fi/MQTT metadata, passwords stripped by default with restore prompt, plus optional passphrase-encrypted AES-256-GCM vault). Follow all `GEMINI.md` guardrails (never put Flash/NVS task stacks in PSRAM).
