# CAN Do: Assistant & Workspace Directives

Welcome to **CAN Do**, an edge-first automotive CAN bus integration and automation engine designed for Hyundai, Kia, and Genesis (E-GMP) vehicles (Ioniq 5/6, EV6, GV60, etc.).

This file (`GEMINI.md`) is automatically loaded as context into every conversation thread in this workspace.

---

## 🏛️ Core Architectural Axioms

1. **Edge-First Offline Execution**:
   - The ESP32 operates 100% offline. Vehicle triggers, conditions, and actions execute locally in microseconds without requiring active Wi-Fi or MQTT connections.
2. **Single Source of Truth (`catalog/can_do_catalog.json`)**:
   - All vehicle entities, byte masks, commands, and automation definitions strictly originate from `catalog/can_do_catalog.json`.
   - **Never** hardcode vehicle entity lists, byte masks, or command sequences directly into C++ firmware or UI components.
3. **The 1-Based Indexing Law**:
   - In catalog JSON specifications and UI representations, payload bytes are **strictly 1-based (`D1` through `D8`)**, where `D1` is the first byte.
   - Note: The C++ firmware engine (`firmware/main/parser.cpp`, `can_engine.cpp`) converts these into 0-indexed byte offsets internally at boot.
4. **No Wildcards on the Edge**:
   - The ESP32 C++ engine does not parse wildcard strings or regex globs.
   - Byte transition conditions evaluate numerically: `(actual & mask) == (target & mask)`.
5. **Synchronized Versioning**:
   - Project releases coordinate version tags across:
     - `firmware/version.txt`
     - `catalog/can_do_catalog.json` (`can_do_version`)
     - `frontend/package.json` (`version`)
     - `custom_components/can_do/manifest.json` (`version`) and `const.py` (`VERSION`)
   - **Tag Format & Release Policy (`YYYY.M.D-rNNN`)**:
     - Tags always follow `YYYY.M.D-rNNN` using the current local year, unpadded month (`1`–`12`), unpadded day (`1`–`31`), and `-r` + 3-digit zero-padded daily release sequence (`-r001`, `-r002`, etc., incremented after checking existing local and `origin` tags for that date).
     - Never create or push a tag unprompted; when the user explicitly asks to tag or release without specifying a tag name, automatically derive and use the next `YYYY.M.D-rNNN` tag without asking them to name it.

---

## 📂 Monorepo Organization

```text
/can-do
├── catalog/
│   └── can_do_catalog.json       # PRIMARY TRUTH: Entities, D1-D8 byte masks, commands, automations
├── firmware/                     # ESP-IDF C++ engine (ESP32-S3 Dual CAN FD only; ESP32-C3 discontinued)
│   ├── partitions_16mb.csv       # WiCAN-EB-S3 partition table (dual 6MB OTA A/B + 2MB LittleFS)
│   ├── partitions_8mb.csv        # ESP32-S3 DevKit partition table (dual 3MB OTA A/B + 1.94MB LittleFS)
│   └── main/                     # FreeRTOS tasks (can_rx_task prio 5, can_tx_task prio 4, API, parser)
├── frontend/                     # React 19 + Vite 6 + TypeScript + Tailwind 4 UI & Automation Builder
│   ├── src/                      # Catalog explorer, live logs, automation builder
│   └── dist/                     # Compiled web assets for LittleFS embedding
├── custom_components/can_do/     # Home Assistant Custom Component (HACS integration via MQTT / zeroconf)
└── docs/
    ├── architecture.md           # Master architecture specification & engine logic
    └── egmp_can_reference.md     # E-GMP CAN ID, ISO-TP, and payload reference
```

---

## 🛠️ Key Build & Development Commands

### Frontend (`frontend/`)
```bash
cd frontend
npm install
npm run dev        # Dev server on http://localhost:3000
npm run build      # Production build to frontend/dist
npm run lint       # Type check via tsc --noEmit
```

### ESP-IDF Firmware (`firmware/`)
```bash
cd firmware
idf.py set-target esp32s3
idf.py build
idf.py -p <PORT> flash monitor
```

---

## 💡 Guidelines for AI Assistants

1. **Strict E-GMP & ESP32-S3 Hardware Focus (No Legacy Carryover)**:
   - This project strictly targets **E-GMP vehicles (Kia EV6, Hyundai Ioniq 5/6, Genesis GV60)**.
   - Discard older Gen 1 / Gen 2 / pre-E-GMP information (e.g., analog IG3 relays, older ICE/HEV/PHEV schemas) unless empirically verified to still apply to E-GMP.
   - **Supported hardware is strictly ESP32-S3** (`esp32s3` WiCAN-EB-S3 16MB Flash / 8MB PSRAM, and `esp32s3-devkit` 8MB Flash / 2MB PSRAM). **ESP32-C3 is discontinued and unsupported** — do not add ESP32-C3 fallbacks, constraints, or workarounds.
2. **Strict Ground-Truth Verification (Do Not Trust Unverified Scripts)**:
   - **Never rely on unverified documentation, scratch scripts, or third-party snippets** outside of what we have directly verified and updated ourselves. Many older/community scripts in the workspace contain guesswork, non-working payloads, or incorrect assumptions.
   - Ground truth must come exclusively from:
     - Real, empirical E-GMP vehicle CAN bus logs (e.g., user-captured CSVs).
     - Verified Mobis STD5W Head Unit MICOM firmware disassembly (`dec_micom_sw.bin`).
     - Directly verified documentation ([`docs/egmp_can_reference.md`](file:///d:/Documents/can-do/docs/egmp_can_reference.md)) and test suite ([`tests/test_remote_climate.py`](file:///d:/Documents/can-do/tests/test_remote_climate.py)).
3. **Preserve Integrity & References**:
   - Check [`docs/architecture.md`](file:///d:/Documents/can-do/docs/architecture.md) and [`docs/egmp_can_reference.md`](file:///d:/Documents/can-do/docs/egmp_can_reference.md) before inventing CAN IDs, byte patterns, or altering state-machine conventions.
   - When adding entities or automations, adhere to existing schemas in [`catalog/can_do_catalog.json`](file:///d:/Documents/can-do/catalog/can_do_catalog.json).
4. **Flash Budget Awareness**:
   - Embedded LittleFS storage is constrained (~1.94–2MB `storage` partition on ESP32-S3). Static frontend assets must remain lean and be gzip-compressed where appropriate.
5. **Firmware Concurrency, Memory & Radio Guardrails (Do Not Regress)**:
   - **Lock Ordering**: Never call `mqtt_mgr_publish_*`, `broadcast_ws_*`, or `can_engine_on_*` while holding `s_ble_mutex`, `g_automations_mutex`, or `g_catalog_mutex` (MQTT API calls take `MQTT_API_LOCK`, which causes AB-BA deadlocks and freezes `nimble_host`/`httpd`).
   - **MQTT Timeouts, Publishing & Callbacks**:
     - Keep `mqtt_cfg.network.timeout_ms <= 2000` (< 3s `can_rx_task` TWDT), set `s_mqtt_connected = true` *after* `esp_mqtt_client_subscribe_multiple()`, and never run `load_automations_from_fs()` synchronously on `esp_mqtt_task`.
     - **Never use `esp_mqtt_client_enqueue(..., store=true)` in `mqtt_pub_worker_task`** (`firmware/main/net/mqtt_mgr.cpp`): ESP-IDF's `esp_mqtt_task` dequeues at most **one** `QUEUED` outbox item per loop iteration before sleeping for `MQTT_POLL_READ_TIMEOUT_MS` (1,000 ms), which hard-caps all outbound MQTT telemetry to **~1 msg/sec**, fills the outbox within seconds of driving, drops live state updates with `-2`, and causes multi-minute sync stalls (while inbound HA commands still wake `poll_read` immediately). Because `mqtt_pub_worker_task` is already a dedicated priority-3 background worker isolated behind our non-blocking PSRAM `s_mqtt_pub_queue`, always use **`esp_mqtt_client_publish()`** so QoS 0 publishes write directly to the socket in <1 ms with zero outbox usage (and QoS 1/fragmented publishes remain supported natively).
   - **PSRAM, Internal DRAM & Stack Limits**:
     - Keep `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=256`, `CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768`, `CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y`, and `CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE=6144` in `sdkconfig.defaults.esp32s3` (and `sdkconfig.defaults.s3_devkit`). Because allocations `<= 256 B` still default to internal DRAM, hundreds of small STL vectors/structs will silently drain internal SRAM down to the 32 KB reserve and cause `esp_mqtt_client_start()` (`Error create mqtt task`), `net_ready` (SNTP/mDNS), and `cloud_ota_task` to fail even with >1.5 MB PSRAM free.
     - Use `PsramVector` / `PsramAllocator` (`firmware/main/core/psram_alloc.h`) for bulk catalog/index containers, keep `EntityOption::steps` on compact `CatalogStep` (never automation `ActionStep`), and back large non-ISR FreeRTOS queues (>2 KB) with PSRAM via `xQueueCreateStatic()` on `CONFIG_SPIRAM` targets.
     - Never place stacks of tasks that touch Flash, LittleFS, or NVS (`esp_mqtt_task`, `mqtt_cmd`, `httpd`) in PSRAM.
     - Never guard memory using `esp_get_free_heap_size()` alone on PSRAM targets; verify `heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) >= 48 KB` (`internal_free_heap` in `/api/system/status`).
   - **Wi-Fi + BLE Coex**: Keep `WIFI_ALL_CHANNEL_SCAN` + `WIFI_CONNECT_AP_BY_SIGNAL` + `listen_interval = 1` in `network_mgr.cpp`, and remember `NimBLEScan::setInterval`/`setWindow` take **milliseconds** (not `0.625 ms` units).
6. **Home Assistant Cross-Layer Parity**:
   - Whenever modifying `catalog/can_do_catalog.json`, `firmware/main/` entity decoders or MQTT topics, or `frontend/` entity definitions, inspect `custom_components/can_do/` for impacted decoders/topics, keep any local `custom_components/can_do/can_do_catalog.json` cache synced with `catalog/can_do_catalog.json`, and run `python -m unittest discover -s tests` (including `tests/test_ha_cross_layer_parity.py`) before finishing.
7. **Thread Context Handoff**:
   - When finishing complex or multi-step tasks, summarize modified files, current state, and the logical next action so new threads can resume without loss of context.
8. **Token-Efficient Codebase Navigation (`graphify`)**:
   - When `graphify-out/graph.json` exists, prefer `graphify` CLI lookups (`graphify def`, `callers`, `callees`, `chain`, `importers`, `tests`, `outline`, `query`) before broad text searches or reading large files in full.
   - Reserve [`CODEBASE_MAP.md`](file:///d:/Documents/can-do/CODEBASE_MAP.md) for targeted line-range lookups of cross-transport wire contracts (HTTP `/api/*`, MQTT topics, BLE GATT UUIDs) that AST graphs do not link across languages.
