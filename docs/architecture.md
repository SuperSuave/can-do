CAN Do: Master Architecture Document

1. The Prime Directive

Edge-First Execution: The ESP32 operates entirely offline. It does not rely on Wi-Fi or MQTT to process local CAN triggers.

Single Source of Truth: The JSON Catalog (`catalog/can_do_catalog.json`) dictates everything. If a feature isn't in the Catalog, the ESP32 C++ backend does not know about it.

1-Based Indexing Law: All CAN frame payload bytes are strictly represented using 1-based indexing (D1 through D8), where D1 is the first byte.

2. The Trigger / Condition / Action Engine

Triggers: What initiates an event. This can be a local CAN frame (e.g., driver door opens) or an external MQTT payload from Home Assistant (e.g., Android Auto connected).

Conditions: The state checks required before firing (e.g., is the ignition on? Is the gear in Park?).

Actions: The execution sequence. This defines the exact payload bursts, timing intervals, and sequence order to inject onto the CAN bus.

3. The Home Assistant Bridge (Optional)

When connected to Wi-Fi, the ESP32 translates the Catalog's device classes into Home Assistant MQTT Auto-Discovery JSON payloads.

State changes on the CAN bus are parsed based on the Catalog and published to MQTT purely for history tracking and UI updates.

# CAN Do Architecture Reference for AI Assistants

This document defines the core architecture, constraints, and data flows for **CAN Do**, an edge-first CAN bus automation engine for Hyundai, Kia, and Genesis (E-GMP) vehicles.

When generating code, refactoring, or assisting with this repository, you must adhere strictly to the rules and patterns outlined below.

---

## 🏛️ Core Axioms & Design Rules

1. **Single Source of Truth (`catalog/can_do_catalog.json`):**
   - All vehicle entities, commands, and automation rules must originate from `catalog/can_do_catalog.json`.
   - Never hardcode entity lists, command payloads, or automation logic directly into the C++ firmware.

2. **No Wildcards on the Edge (ESP32):**
   - The ESP32 C++ engine **does not** parse or evaluate wildcard strings (e.g., shell-style globs like `* * * * * * 1*`).
   - All catalog match rules and UI-authored filters use explicit 1-based byte specs (`D1`–`D8`), target values, and bitmasks parsed at boot into 0-indexed C++ state transitions (`byte_index`, `from_value`, `to_value`), following this catalog schema:

```json
    {
      "id": "drivers_seat_comfort",
      "ha_metadata": {
        "name": "Driver Seat Comfort",
        "domain": "select",
        "icon": "mdi:car-seat-heater"
      },
      "category": "Seats & Steering Wheel Comfort",
      "subcategory": "Seat Comfort",
      "roles": ["trigger", "condition", "action"],
      "network": {
        "bus": 0,
        "type": "can_tx",
        "state_can_id": "0x496",
        "action_can_id": "0x4A2",
        "delay_ms": 20
      },
      "tags": ["all_egmp"],
      "popup_message": "",
      "contributor": {
        "name": "Electroniq Buttons Community",
        "github": "",
        "notes": "Consolidated driver seat heat and ventilation states"
      },
      "options": [
        {
          "label": "Off",
          "popup": "Driver Seat: Off",
          "match": { "D1": "0x16" },
          "default": true,
          "steps": [
            { "payload": { "D5": "0x2F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        },
        {
          "label": "Low Heat",
          "popup": "Driver Seat: Heat Low",
          "requires_feature": "heated_seats",
          "match": { "D1": "0x36" },
          "steps": [
            { "payload": { "D5": "0x6F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        },
        {
          "label": "Medium Heat",
          "popup": "Driver Seat: Heat Med",
          "requires_feature": "heated_seats",
          "match": { "D1": "0x4E" },
          "steps": [
            { "payload": { "D5": "0x7F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        },
        {
          "label": "High Heat",
          "popup": "Driver Seat: Heat High",
          "requires_feature": "heated_seats",
          "match": { "D1": "0x46" },
          "steps": [
            { "payload": { "D5": "0x8F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        },
        {
          "label": "Low Cool",
          "popup": "Driver Seat: Cool Low",
          "requires_feature": "ventilated_seats",
          "match": { "D1": "0x1E" },
          "steps": [
            { "payload": { "D5": "0x3F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        },
        {
          "label": "Medium Cool",
          "popup": "Driver Seat: Cool Med",
          "requires_feature": "ventilated_seats",
          "match": { "D1": "0x26" },
          "steps": [
            { "payload": { "D5": "0x4F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        },
        {
          "label": "High Cool",
          "popup": "Driver Seat: Cool High",
          "requires_feature": "ventilated_seats",
          "match": { "D1": "0x2E" },
          "steps": [
            { "payload": { "D5": "0x5F" }, "repeat": 3 },
            { "payload": { "D5": "0xFF" }, "repeat": 3 }
          ]
        }
      ]
    }
```

3. **Decoupled "Engine-as-Executor" Model:**
   - The ESP32 is a headless, lightning-fast execution engine. It does not host a dynamic visual rule-builder.
   - The C++ backend evaluates triggers, conditions, and actions in microseconds against a RAM-based state cache.

---

## 📂 Monorepo Structure

```text
/CAN-Do
│
├── /catalog
│   └── can_do_catalog.json       # PRIMARY SOURCE OF TRUTH (Canonical JSON catalog)
│
├── /docs
│   ├── architecture.md           # Core axioms, execution engine, and firmware design
│   └── egmp_can_reference.md     # Complete E-GMP CAN ID, payload, bitmask & ISO-TP reference
│
├── /frontend                     # React 19 + Vite 6 + TypeScript + Tailwind 4 + HeroUI SPA
│   ├── src/
│   │   ├── components/           # CatalogExplorer, VehicleDashboard, AutomationBuilder, DeviceDashboard
│   │   ├── services/
│   │   │   ├── deviceWs.ts       # Singleton WebSocket manager (/ws) & auto-reconnection loop
│   │   │   └── updateService.ts  # Staged OTA & LittleFS asset updater
│   │   ├── utils/
│   │   │   └── automationConverters.ts # Visual DAG <-> automations.json compiler/decompiler
│   │   └── types/                # Catalog, automation, and device settings TypeScript schemas
│   ├── package.json
│   └── vite.config.ts            # Builds & pre-gzips SPA directly into firmware/data/www/
│
├── /custom_components/can_do     # Home Assistant HACS MQTT integration (12 platforms + coordinator)
│
└── /firmware                     # ESP-IDF C++ Engine
    ├── /main
    │   ├── main.cpp              # FreeRTOS tasks, OS hooks, and app entry
    │   ├── /core                 # can_engine.cpp, parser.cpp, mcp2518fd.cpp, psram_alloc.h, types.h
    │   ├── /net                  # api.cpp, mqtt_mgr.cpp, ble_mgr.cpp, network_mgr.cpp, gvret_server.cpp, usb_can.cpp, serial_cli.cpp
    │   ├── /platform             # power_mgr.cpp, vbat_sensor.cpp, timezone_mgr.cpp, persistent_settings.c
    │   ├── /protocols            # uds_engine.cpp, isotp_tx.c, hsm.c, utf8_utf16_converter.c
    │   └── /subsystems           # precondition.c, track_popup.c, hud_nav.c, remote_climate.cpp, ambient_anim.cpp, beep.c
    ├── partitions.csv            # Custom 4MB layout (OTA A/B + 960KB LittleFS) for ESP32-C3
    ├── partitions_8mb.csv        # Custom 8MB layout (OTA A/B + 1984KB LittleFS) for ESP32-S3
    ├── sdkconfig.defaults        # Default ESP-IDF configuration (ESP32-C3)
    └── sdkconfig.defaults.esp32s3 # ESP32-S3 configuration (Dual-CAN, 2MB PSRAM, NimBLE BLE)
⚙️ Execution & Data Flow
1. The State Cache (std::unordered_map)
The FreeRTOS CAN RX task runs continuously at high priority.

Every incoming frame updates a RAM-based hash map (can_state_cache) linking a CAN ID to its raw 8-byte array.

This cache allows triggers and conditions to be evaluated instantly without waiting for a frame broadcast interval.

2. Rule Evaluation, Masking & Transitions
Rules are evaluated using explicit numerical checks rather than string matching or wildcards:

- **Triggers**: Monitor specific byte transitions with optional bitmasks:
  ```json
  {
    "type": "byte_transition",
    "can_id": "0x448",
    "bus": 0,
    "byte": "D7",
    "mask": "0xF0",
    "from": "0x00",
    "to": "0x10"
  }
  ```
  Masked byte evaluation logic: `(actual & mask) == (target & mask)`.

- **Structured Conditions (AND/OR/NOT)**:
  Conditions compile into explicit logic groups or leaf checks:
  ```json
  {
    "logic": "and",
    "conditions": [
      {
        "can_id": "0x120",
        "bus": 0,
        "byte": "D1",
        "mask": "0xFF",
        "operator": "equal",
        "value": "0x01"
      }
    ]
  }
  ```

- **Sequential Branching Actions (If-Then-Else & Choose)**:
  Actions execute sequentially and support branching:
  - **Transmit Frames**: `{ "type": "can_tx", "can_id": "0x4A2", "bus": 0, "payload": { "D5": "0x4F" }, "repeat": 3 }`
  - **Delay**: `{ "type": "delay", "ms": 500 }`
  - **If-Then-Else**:
    ```json
    {
      "type": "if_then",
      "conditions": [ ... ],
      "then": [ ... ],
      "else": [ ... ]
    }
    ```
  - **Choose (Switch-Case)**:
    ```json
    {
      "type": "choose",
      "choices": [
        {
          "conditions": [ ... ],
          "sequence": [ ... ]
        }
      ],
      "default": [ ... ]
    }
    ```

3. Asynchronous Communication
WebSockets (/ws): Real-time state changes and system logs (esp_log hook output) are broadcast asynchronously to connected React web dashboards (`frontend/src/services/deviceWs.ts`) using `httpd_queue_work`.

MQTT Auto-Discovery: Publishes dynamic Home Assistant discovery configurations based on the loaded catalog. Command and state topics are strictly decoupled to prevent desyncs.

REST Endpoints:

POST /api/upload: Receives raw files (.json, web assets) with an X-File-Path header, writing directly to LittleFS.

POST /api/ota: Performs safe A/B partition firmware flashing.

GET /api/states: Dumps the current RAM state of all catalog entities as JSON.

🛠️ Development & Build Flow
Authoring: Update catalog entries inside `catalog/can_do_catalog.json` (and validate schema/integrity with `python scripts/optimize_catalog.py catalog/can_do_catalog.json --check`).

Compilation: `npm run build` in `frontend/` compiles and pre-gzips the React 19 SPA into `firmware/data/www/`, and `firmware/main/CMakeLists.txt` minifies `catalog/can_do_catalog.json` into `firmware/data/catalog.json` before packing the LittleFS `storage` partition.

Flashing / Deployment: The firmware and LittleFS image are flashed via USB initially (`idf.py flash`); subsequent updates are pushed wirelessly via the React web dashboard (`/api/upload`, `/api/ota`, or `/api/ota/cloud_pull`).

4. **Catalog-Driven Dual-CAN MITM Bridge (`network.mitm`)**:
   - On dual-CAN hardware (`CAN_BUS_0 <-> CAN_BUS_1`, when `mitm_bridge_enabled` is enabled and `sniffer_mode`/`hardware_listen_only` are disabled), frames received on a physical bus are evaluated by subsystem forwarding hooks (`precondition_fwd_hook`, `hud_nav_fwd`) and catalog `network.mitm` rules before bridging to the opposite bus:
     ```json
     "mitm": {
       "mode": "on_demand",
       "source_bus": 1,
       "target_bus": 0,
       "block_can_ids": ["0x6E0"],
       "reverse_block_can_ids": ["0x6BE"],
       "match": { "D1": "0x10" },
       "mask": "0xFF",
       "hold_ms": 5000
     }
     ```
   - `mode`: `"none"` (disabled), `"always"` (block whenever MITM bridge is active), or `"on_demand"` (arm for `hold_ms` when the entity or one of its blocked CAN IDs is actuated by an automation/command).
   - `source_bus` / `target_bus`: Forward blocking blocks `block_can_ids` received on `source_bus` heading to `target_bus`; optional `reverse_block_can_ids` blocks frames received on `target_bus` heading to `source_bus` (e.g., ISO-TP Flow Control `0x6BE`/`0x6C0`).
   - Optional `match` (`D1`..`D8`) + `mask` restrict suppression to frames whose payload bytes match numerically (`(actual & mask) == (target & mask)`).

---

## 🔒 Firmware Concurrency, Memory & Coexistence Invariants

To prevent lock-order deadlocks, Task Watchdog (TWDT) resets, internal SRAM exhaustion, and Wi-Fi/BLE coexistence blackholes on ESP32-S3, strictly preserve these invariants:

1. **Never Hold Module Mutexes Across External Dispatches (`s_ble_mutex`, `g_automations_mutex`, `g_catalog_mutex`)**:
   - **Rule**: Copy any matched event/rule state to stack-local variables, release the mutex (`s_ble_mutex`, `g_automations_mutex`, or `g_catalog_mutex`), and *only then* invoke `mqtt_mgr_publish_*`, `broadcast_ws_*`, or `can_engine_on_*`.
   - **Why**: ESP-IDF's `esp_mqtt_client_enqueue()` acquires `MQTT_API_LOCK(client)` internally, and `esp_mqtt_task` holds that same lock while dispatching `MQTT_EVENT_DATA` and writing to sockets. Calling `mqtt_mgr_publish_*` while holding `s_ble_mutex` or `g_automations_mutex` creates an AB-BA deadlock and stalls `nimble_host` / `httpd` / `can_rx_task`.
2. **Keep `esp_mqtt_task` Event Callbacks Non-Blocking & Below TWDT**:
   - Never call `load_automations_from_fs()` or heavy LittleFS parsers directly inside `MQTT_EVENT_DATA` (offload via `mqtt_auto_reload_task`).
   - In `MQTT_EVENT_CONNECTED`, only set `s_mqtt_connected = true` *after* `esp_mqtt_client_subscribe_multiple()` returns.
   - Keep `mqtt_cfg.network.timeout_ms <= 2000` so a stalled TCP write inside `esp_mqtt_task` never blocks `MQTT_API_LOCK` past `can_rx_task`'s 3,000 ms Task Watchdog.
3. **Internal SRAM vs. PSRAM Allocation & Threshold (`sdkconfig.defaults.esp32s3`, `psram_alloc.h`)**:
   - Keep `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=256`, `CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768`, `CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y`, and `CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE=6144`.
   - Raising `ALWAYSINTERNAL` (e.g. to `1024` or `16384`) forces `cJSON`, `std::string`/`std::vector`, and socket buffers into internal DRAM and starves Wi-Fi/BLE DMA below the 32 KB reserve.
   - **Sub-256 B Internal DRAM Exhaustion Trap**: Even with `ALWAYSINTERNAL=256`, every standard `malloc`/`new` <= 256 bytes lands in internal DRAM until non-reserved internal SRAM hits 0 (leaving only the 32 KB `MALLOC_CAP_INTERNAL`-only reserve). Subsequent FreeRTOS tasks (`esp_mqtt_client_start()` -> `Error create mqtt task`, `network_ready_task` for SNTP/mDNS, `cloud_ota_task`) and SPI/Wi-Fi DMA drain that 32 KB reserve and silently fail.
   - **Required Patterns**:
     - Use `PsramVector` / `PsramList` / `PsramUnorderedMap` / `PsramAllocator` (`firmware/main/core/psram_alloc.h`) for bulk long-lived containers such as `global_catalog`, `catalog_by_can_id`, and `s_mitm_rules`.
     - Never embed full ~730-byte automation `ActionStep` structs inside catalog options; `EntityOption::steps` uses compact `CatalogStep` (~24 bytes) and converts on-demand via `catalog_steps_to_action_steps()`.
     - Back large non-ISR FreeRTOS queues (> 2 KB, e.g. `s_mqtt_pub_queue`, `s_mqtt_cmd_queue`, `s_gvret_queue`) with PSRAM via `heap_caps_malloc_prefer(..., MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_DEFAULT)` + `xQueueCreateStatic()`.
     - **Flash/SPI Safety**: Never place stacks of tasks that access Flash, LittleFS, or NVS (`esp_mqtt_task`, `mqtt_cmd`, `httpd`) in PSRAM (`CONFIG_MQTT_TASK_STACK_ON_EXTERNAL_MEMORY` must remain off while `mqtt_event_handler` touches LittleFS/SPIFFS).
     - Maintain steady-state `internal_free_heap >= 48 KB` in `/api/system/status`; never rely solely on `esp_get_free_heap_size()` on PSRAM targets.
4. **Wi-Fi Mesh Selection & BLE Coexistence (`network_mgr.cpp`, `ble_mgr.cpp`)**:
   - `sta_config` must set `WIFI_ALL_CHANNEL_SCAN`, `WIFI_CONNECT_AP_BY_SIGNAL`, and `listen_interval = 1` so the STA associates with the strongest BSSID rather than the lowest channel mesh node under BLE coexistence sleep.
   - `NimBLEScan::setInterval()` and `setWindow()` in `h2zero/esp-nimble-cpp` take **milliseconds** (not `0.625 ms` HCI units).
   - When opening the serial port (`COM8`) from Python scripts without intending to reboot the board, set `dtr = False` and `rts = False` *before* calling `s.open()`.
