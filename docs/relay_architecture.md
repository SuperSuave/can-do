# CAN Do — Multi-Bus BLE Relay Architecture Specification

> **Status:** Design specification (implementation-ready)
> **Scope:** Extending a primary ESP32-S3 CAN Do unit beyond its 2 local CAN ports using one or more lightweight BLE-linked CAN relays (**ESP32-C3** and **ESP32-S3** targets).
> **Primary Use Case (v1):** Primary S3 runs both local ports inline on **M-CAN (MITM bridge)** while a remote relay handles **I-CAN (`0x39B`)** for remote climate/charging — with zero protocol or topology rework needed to add **D-CAN (OBD-II UDS)**, **B-CAN**, or **dual-port CAN FD S3 relays (`C/E/G/P-CAN`)**.

---

## 1. Architectural Principles & Roles

1. **Design for S3 Capabilities; C3 Is a Strict Subset**
   - The BLE wire protocol, `CanTopology` schema, and Web UI natively support multi-port relays, 29-bit extended CAN IDs, CAN FD (up to 64 bytes), and all 8 canonical E-GMP logical buses (`m_can`, `b_can`, `i_can`, `d_can`, `c_can`, `e_can`, `g_can`, `p_can`).
   - Hardware limits are advertised dynamically by each relay in its `HELLO` handshake (`ports`, `fd_mask`). A 1-port classic-only ESP32-C3 simply advertises `ports = 1, fd_mask = 0b00`; a dual-CAN ESP32-S3 advertises `ports = 2, fd_mask = 0b10` (WiCAN-EB-S3) or `0b11` (S3 DevKit + 2-CH HAT).
2. **Separate, Thin `relay-firmware/` Project (Main `firmware/` Stays S3-Only)**
   - Per [`GEMINI.md`](../GEMINI.md), main `firmware/` remains strictly ESP32-S3 with zero ESP32-C3 fallbacks or constraints.
   - Relays run a separate minimal ESP-IDF project (`relay-firmware/`) containing only NimBLE, CAN driver(s), NVS, `esp_timer` plan runner, ADC 12V monitor, LED/optional button, and BLE OTA. **No Wi-Fi, WebUI, catalog, MQTT, or vehicle state machines** live on the relay.
   - ~90% of `relay-firmware/` is shared across `esp32c3` and `esp32s3`; ~10% is a thin board/CAN HAL (`twai` for C3 port 0; `twai` + reused [`mcp2518fd.cpp`](../firmware/main/core/mcp2518fd.cpp) for S3 ports 0–1).
3. **Keep `CAN_BUS_COUNT = 2` for Local Physical Ports**
   - Local hardware drivers (`mcp2518fd.cpp`, `can_engine.cpp`, `gvret_server.cpp`) remain 2-port (`CAN_BUS_0`, `CAN_BUS_1`).
   - Relays are modeled as **logical bus endpoints** (`BusEndpoint`), never as fake `CAN_BUS_2+` physical slots.
4. **BLE Out of the Real-Time Timing Loop**
   - Timing-critical sequences (such as E-GMP Remote Climate `0x39B` at 200 ms / 5 Hz) are compiled on the primary S3 and pre-installed onto the relay as a self-contained, self-timed **TX Plan**, executed locally from `esp_timer`. Once ACKed, BLE jitter or link loss cannot break CAN cadence.

```mermaid
flowchart LR
    subgraph Primary["Primary S3 (CAN Do Full Firmware)"]
        CAT["Catalog & Automations\n(Single Source of Truth)"]
        RCLIM["remote_climate.cpp\nM-CAN 0x4F1/0x4A2/0x0C7/0x4DD\n+ Plan Emitter"]
        ENG["can_engine.cpp\nLocal CAN0/CAN1 + MITM\n+ Remote TX Dispatch"]
        RLINK["relay_link.cpp\nEndpoint Resolver & Plan Sync"]
        GATT["ble_gatt_srv.cpp (GATT Server)\nPhone Svc 0001 + Relay Svc 0100"]
        SCAN["ble_mgr.cpp (Passive Observer)\nAuto-Discovers Unpaired Relays"]
    end

    subgraph Relays["Remote Relays (relay-firmware/)"]
        C3["WiCAN-OBD (ESP32-C3)\n1-Port Classic TWAI\ne.g. I-CAN or D-CAN"]
        S3R["WiCAN-EB-S3 / DevKit (ESP32-S3)\n2-Port TWAI + MCP2518FD\ne.g. I-CAN + E-CAN FD"]
    end

    subgraph Vehicle["E-GMP Vehicle Buses"]
        MCAN["M-CAN (Inline MITM)\nCAN0 <-> CAN1"]
        ICAN["I-CAN (500k)\n0x39B TMU"]
        OTHER["D-CAN / B-CAN / C·E·G·P-CAN FD"]
    end

    CAT --> ENG
    RCLIM --> ENG
    RCLIM --> RLINK
    ENG --> RLINK
    RLINK <--> GATT
    ENG <--> MCAN
    GATT <-->|"BLE LE SC + HMAC"| C3
    GATT <-->|"BLE LE SC + HMAC"| S3R
    C3 -.->|"Passive ADV Beacon\n(Unpaired Only)"| SCAN
    S3R -.->|"Passive ADV Beacon\n(Unpaired Only)"| SCAN
    C3 <--> ICAN
    S3R <--> OTHER
```

---

## 2. Standardized Identity, UUIDs & Zero-Touch Auto-Discovery

### 2.1 Naming & UUID Namespace

All CAN Do BLE devices share the `can-do-` name prefix and `CA11D000-…-4E47-4D50-43414E444F00` (`NGMP-CANDO`) UUID namespace already established in [`main.cpp:66`](../firmware/main/main.cpp#L66) and [`ble_gatt_srv.cpp:51-57`](../firmware/main/net/ble_gatt_srv.cpp#L51-L57):

| Device / Service | Broadcast Name | Fixed 128-bit UUID | Notes |
| :--- | :--- | :--- | :--- |
| **Primary S3 (Phone Service)** | `can-do-XXXX` | `CA11D000-0001-4E47-4D50-43414E444F00` | Existing (`0002`–`0007` characteristics) |
| **Relay Service & Discovery** | `can-do-relay-XXXX` | `CA11D000-0100-4E47-4D50-43414E444F00` | New (`0101`–`0105` characteristics) |
| *(Future Accessories)* | `can-do-<type>-XXXX` | `CA11D000-0200-4E47-4D50-43414E444F00` | Reserved |

- **Why the UUID stays fixed (no MAC inside the UUID):** BLE OS and controller scan filters (NimBLE, Android `ScanFilter`, iOS CoreBluetooth) require exact 128-bit UUID matches and cannot wildcard prefixes.
- **Deterministic `XXXX` suffix:** Derived on relays via `esp_efuse_mac_get_default(mac)` (`%02X%02X` from `mac[4]`, `mac[5]`), matching `ESP_MAC_WIFI_STA` on the primary without requiring Wi-Fi initialization.
- **`relay_id`:** 12-character lowercase hex string derived from the relay's 6-byte base eFuse MAC (`aabbccddeeff`), giving a stable identity across reboots and re-flashes.

### 2.2 Unpaired Relay Advertisement (Exact 31-Byte Passive-Scan Layout)

Because [`ble_mgr.cpp:340`](../firmware/main/net/ble_mgr.cpp#L340) uses **passive scanning** (`setActiveScan(false)`), the scanner only receives the 31-byte **Primary ADV** packet (not Scan Responses). Everything the primary S3 needs for auto-discovery fits into exactly 31 bytes:

**Primary ADV Packet (31 / 31 bytes — received passively by S3):**

| Field | Bytes | Format |
| :--- | :---: | :--- |
| Flags AD | `3 B` | `02 01 06` (`LE General Discoverable | BR/EDR Unsupported`) |
| Complete 128-bit Service UUID | `18 B` | `11 07` + `CA11D000-0100-4E47-4D50-43414E444F00` (little-endian) |
| Manufacturer Data AD | `10 B` | `09 FF` + Company ID `FF FF` + **6-byte relay payload** (below) |

**6-Byte Manufacturer Payload:**

| Offset | Field | Encoding |
| :---: | :--- | :--- |
| `0` | `proto_ver` | `0x01` |
| `1` | `hw_type` | `0x01` = WiCAN-OBD (C3), `0x02` = WiCAN-EB-S3, `0x03` = S3 DevKit 2-CH HAT, `0x04` = Generic C3, `0x05` = Generic S3 |
| `2` | `ports_fd` | `[3:0]` = port count (`1` or `2`); `[7:4]` = `fd_mask` (bit 0 = port 0 FD, bit 1 = port 1 FD). Examples: C3 = `0x01`, WiCAN-EB-S3 = `0x22`, S3 DevKit = `0x32` |
| `3` | `flags` | `bit 0`: unpaired/pairable, `bit 1`: physical button pressed, `bit 2..7`: reserved |
| `4..5` | `mac_suffix` | `mac[4]`, `mac[5]` (reconstructs `can-do-relay-XXXX` even if BLE uses a random address) |

**Scan Response Packet (19 / 31 bytes — seen by active scanners & mobile phones):**
- Complete Local Name (`19 B`): `can-do-relay-XXXX` (lets phones recognize the relay cleanly and avoid confusing it with a primary CAN Do unit).

### 2.3 Primary S3 Advertising Extensions (No Second 128-bit UUID Needed)

The primary S3's Primary ADV packet ([`ble_gatt_srv.cpp:824-826`](../firmware/main/net/ble_gatt_srv.cpp#L824-L826)) already occupies 21/31 bytes (`Flags` + Phone `GATT_SERVICE_UUID`), so a second 128-bit UUID cannot fit there. Instead:
- Relays scan for the existing primary `GATT_SERVICE_UUID` (`CA11D000-0001-…`) and discover Relay Service `CA11D000-0100-…` in the GATT database after connecting.
- S3's Scan Response Manufacturer Data (`mfg` at [`ble_gatt_srv.cpp:830`](../firmware/main/net/ble_gatt_srv.cpp#L830), currently 4 bytes: `{0xFF, 0xFF, proto_ver, flags}`) extends cleanly to 6 bytes when targeted relay pairing is active:
  - `flags` bit 4 (`0x10`): `relay_pairing_open`
  - `mfg[4..5]` (optional when bit 4 is set): `target_mac[4..5]` of the approved relay (fits at 21/31 bytes in Scan Response; existing mobile app parses bytes `0..3` only and ignores trailing bytes).

### 2.4 Auto-Prompt Discovery Flow & `ble_mgr.cpp` Scan Fix

1. **Relay boots unpaired:** Alternates broadcasting the 31-byte unpaired beacon (~2.0 s) and briefly scanning for a primary S3 with `relay_pairing_open` matching its `mac_suffix` (~0.4 s). Uses **0 BLE connection slots** while idle.
2. **Primary S3 detects it passively:** `ble_mgr.cpp` parses the `0100` UUID + `0xFFFF` mfg header, enforces a proximity floor (**`RSSI >= -75 dBm`**), ignores dismissed IDs, tracks up to 6 nearby unpaired relays in PSRAM, and emits a WebSocket event `{"type":"relay_discovered", ...}` (plus exposes them in `GET /api/relays` and phone GATT status).
3. **Required fix in [`ble_mgr.cpp:324`](../firmware/main/net/ble_mgr.cpp#L324):** Currently, `start_background_ble_scan()` stops passive scanning when `(is_connected && !has_beacons)` (e.g., an HID remote is connected and no iBeacons exist). Update this condition so a low-duty passive scan (`500 ms` interval / `20 ms` window = 4% RF airtime) remains active whenever a Web UI (`/ws`) or interactive mobile GATT client is open—while still pausing completely in Tier 2 Standby when idle.
4. **UI auto-prompt:** Web UI (and Mobile App over BLE GATT) shows a non-intrusive toast/banner:
   > **New CAN Do Relay detected:** `can-do-relay-A4F2` (`C3 · 1-Port Classic · -46 dBm`) — **[Pair & Assign Bus]** · **[Ignore]**
5. **No auto-accept:** S3 never pairs or keys a relay until the user explicitly clicks **Pair** in the UI/app.

---

## 3. BLE Roles, GATT Service & Session Isolation

### 3.1 Roles & Connection Slot Budget

- **Primary S3:** BLE **Peripheral / GATT Server** (owns bonds, credentials, and pairing state; avoids adding a second Central state machine alongside HID buttons).
- **Relay (C3 / S3):** BLE **Central / GATT Client** (owns scan, reconnect, and exponential backoff).
- **Slot budget on S3 (`sdkconfig.defaults.esp32s3`):**
  - Current defaults: `CONFIG_BT_NIMBLE_MAX_CONNECTIONS = 4` (`1` HID Central + `3` Peripheral slots in `ble_gatt_srv.cpp`).
  - **v1 (1 paired relay):** Reserve `1` of the `3` peripheral slots exclusively for paired relays when at least one relay is paired (`max_phone_conns = 2`, `reserved_relay_conns = 1`). Phones cannot starve the relay out of reconnecting.
  - **Scaling to ≥ 2 simultaneous relays later:** Note that **1 dual-CAN S3 relay** already provides **+2 buses** (including CAN FD) for only **1 slot**. If ≥ 2 concurrent relays + 2 PaaK phones + 1 HID remote are needed, bump `CONFIG_BT_NIMBLE_MAX_CONNECTIONS` to `5` or `6` and `CONFIG_BT_NIMBLE_MAX_CCCDS` from `32` to `48`, and verify `internal_free_heap >= 48 KB` per [`esp32-memory-guardrails`](../.agents/skills/esp32-memory-guardrails/SKILL.md) (BT controller ACL state uses internal DRAM).

### 3.2 Relay GATT Service (`CA11D000-0100-4E47-4D50-43414E444F00`)

All characteristics live under the S3's single `NimBLEServer` instance (`s_server`) alongside the existing phone service (`0001`). **Directions strictly follow BLE GATT Server/Client semantics:**

| Characteristic | UUID Suffix | Properties | Direction | Purpose |
| :--- | :---: | :--- | :---: | :--- |
| **`info`** | `0101` | `READ` | Relay reads S3 | Binary/compact struct: `proto_ver`, `pairing_open`, `target_mac_suffix[2]`, `primary_id` |
| **`auth`** | `0102` | `READ \| READ_ENC \| WRITE \| WRITE_ENC \| NOTIFY` | Bidirectional (encrypted) | Pairing handshake & reconnect nonce/HMAC-SHA256 verification |
| **`ctrl`** | `0103` | `INDICATE \| NOTIFY` *(encrypted)* | **S3 → Relay** | Chunked binary commands (`BUS_CONFIG`, `TX_SINGLE`, `PLAN_INSTALL`, `PLAN_ABORT`, `IDENTIFY`, `STANDBY_HINT`, `RX_FILTER_SET`, `UDS_QUERY`) |
| **`status`** | `0104` | `WRITE \| WRITE_NR \| WRITE_ENC` | **Relay → S3** | Binary `HELLO`, `PLAN_ACK`, `PLAN_DONE`, `STATUS_HEARTBEAT` (future `RX_BATCH`/`UDS_RESP`). ACKs use Write-With-Response; periodic heartbeats may use Write-No-Response. |
| **`ota`** | `0105` | `NOTIFY \| INDICATE \| WRITE \| WRITE_ENC` | Bidirectional | BLE DFU firmware streaming (Milestone 5): 4 KB windowed CRC-32 commits + full-image SHA-256 + ESP-IDF header/chip verification (~620 KB in ~21–30 s) |

> **Why `ctrl` is S3 `INDICATE`/`NOTIFY` and `status` is Relay `WRITE`:** In BLE GATT, only the Server (S3) can notify/indicate and only the Client (relay) can write. Reusing S3's existing outbound chunker ([`send_framed_notify()`](../firmware/main/net/ble_gatt_srv.cpp#L663-L733)) on `ctrl` keeps all multi-chunk logic in the direction S3 already implements, while `status` messages from relay → S3 fit in a single ATT write (MTU 247). Every `ctrl` message carries a CRC-16 and `msg_id`, and `PLAN_INSTALL` requires an explicit `PLAN_ACK` write on `status`.

### 3.3 Session Isolation in `ble_gatt_srv.cpp`

Extend `GattSession` with `SessionRole role = SessionRole::UNKNOWN;` (assigned `PHONE` or `RELAY` on first auth/pair operation):
1. **No Standby Lockout:** Relay sessions **never** increment `s_gatt_interactive_clients` (`ble_gatt_srv_has_interactive_client()`), so periodic relay heartbeats never prevent S3 from entering Tier 2 Standby in [`power_mgr.cpp:354`](../firmware/main/platform/power_mgr.cpp#L354).
2. **No PaaK / Profile Pollution:** Relay sessions skip PaaK RSSI polling, auto-lock/unlock, and Driver Profile evaluation.
3. **Separate Connection Parameter Policy:**
   - **Idle / Standby:** `100–150 ms` interval (`80..120` units), slave latency `1–2`, supervision timeout `4000 ms` (`400` units).
   - **Active / Plan Upload:** `15–30 ms` interval (`12..24` units), slave latency `0`, supervision timeout `4000 ms`.
4. **Bond Hygiene:** Unpairing a relay (and revoking phones) **must** call `ble_store_util_delete_peer()` to remove its NimBLE NVS bond (`CONFIG_BT_NIMBLE_MAX_BONDS = 8`) so pair/unpair cycles cannot exhaust bond storage.

---

## 4. Pairing, Security & Credential Storage

1. **Targeted Pairing Window (Buttonless-First):**
   - WiCAN-OBD (ESP32-C3) has **no user button** (`GPIO 9` is `LED_MSG_PIN` in [`board_pins.h:118`](../firmware/main/core/board_pins.h#L118)), and behind-dash S3 relays are physically inaccessible.
   - Pairing requires: (a) relay is unpaired (or user triggered factory reset), (b) user explicitly clicks **Pair** on the specific discovered relay in S3 UI / authenticated mobile app, opening a **60 s window pinned to `target_relay_id` / `target_mac_suffix`**.
   - If a relay board *does* define `RELAY_BTN_PIN`, pressing the button sets `flags.bit1` in its ADV beacon to highlight it in the UI ("Button pressed") and supports hold-at-boot factory reset.
   - **Buttonless factory reset:** Power-cycling a relay **3 times within 10 seconds** (tracked via a short NVS/RTC boot counter cleared after 10 s of uptime) wipes its stored `relay_key` + BLE bond and re-enters unpaired discovery mode.
2. **Key Provisioning:**
   - Relay connects, establishes **LE Secure Connections (Just Works)** encrypted link (`sec_ok`: encrypted + 16-byte key size, already enabled in [`ble_mgr.cpp:1567`](../firmware/main/net/ble_mgr.cpp#L1567)).
   - Relay reads `info` (`0101`), verifies `pairing_open == 1` and `target_mac_suffix` matches itself, subscribes to `auth` (`0102`), and writes `PAIR_REQ(relay_id, hw_type, ports_fd, fw_ver)`.
   - S3 validates `relay_id` matches the approved target, generates a random **32-byte `relay_key`**, stores it in encrypted NVS namespace `cando_creds` under key `br_<relay_id>` via [`cred_store.cpp`](../firmware/main/platform/cred_store.cpp) (mirroring `bp_<phone_id>`), stores metadata `{relay_id, name, hw_type, ports, fd_mask, peer_addr}` in `ble_cfg` (`gatt_relays`), notifies `PAIR_OK(primary_id, relay_key[32])` over the encrypted link, and closes the pairing window immediately.
   - Relay persists `{primary_id, primary_addr, relay_key}` in its NVS, stops unpaired advertising permanently, and transitions to `READY`.
3. **Reconnect Authentication:**
   - On subsequent connects, relay establishes encrypted bonded link, reads 16-byte random `nonce` from `auth` (`0102`), writes `AUTH_REQ(relay_id, HMAC-SHA256(relay_key, nonce))`, and S3 verifies via `cred_store_hmac_sha256()` + `cred_store_ct_equal()`.
   - Unauthenticated sessions disconnect after `AUTH_TIMEOUT_MS` (5 s) or 3 failures.
4. **Unpair:** S3 deletes `br_<relay_id>` from `cando_creds`, removes metadata from `gatt_relays`, calls `ble_store_util_delete_peer()`, disconnects if active, and strips any `remote_buses` references pointing to that `relay_id`.

---

## 5. Versioned Binary Wire Protocol

### 5.1 Transport Framing & Integrity

- **S3 → Relay (`ctrl` `0103`):** Uses existing 2-byte chunk header `[seq u8][flags u8]` (`CHUNK_FLAG_START = 0x01`, `CHUNK_FLAG_END = 0x02`). At MTU 247, each chunk carries up to 242 payload bytes (a 42-frame climate plan is ~725 bytes → **3 chunks**).
- **Relay → S3 (`status` `0104`):** Single ATT write (≤ 244 bytes).
- **Reassembled Message Envelope (little-endian):**
  ```text
  [ver:4 | flags:4 (1 B)] [opcode (1 B)] [msg_id (u16)] [payload (N B)] [crc16_ccitt (u16)]
  ```
  - `ver = 1`. Any message with invalid CRC-16, unknown version, or out-of-range fields is rejected and reported via `PLAN_ACK`/`STATUS_HEARTBEAT` error code.

### 5.2 Opcode Registry

| Opcode | Name | Direction | Phase | Payload Summary |
| :---: | :--- | :---: | :---: | :--- |
| `0x01` | `HELLO` | Relay → S3 | v1 | `hw_type (u8)`, `ports (u8)`, `fd_mask (u8)`, `max_plan_entries (u8)`, `fw_major/minor/patch (3B)`, `mac_suffix (2B)`, optional trailing `[ver_len (u8)][fw_version (PROJECT_VER)]` |
| `0x02` | `BUS_CONFIG` | S3 → Relay | v1 | `port (u8)`, `logical_bus (u8)`, `phy_mode (u8: 0=off, 1=classic_500k, 2=fd_500k_2m)`, `listen_only (u8)` |
| `0x03` | `TX_SINGLE` | S3 → Relay | v1 | `port (u8)`, `frame_flags (u8)`, `can_id (u32)`, `len (u8)`, `data[len]` |
| `0x04` | `PLAN_INSTALL` | S3 → Relay | v1 | `plan_id (u16)`, `lead_ms (u16)`, `entry_count (u8)`, `entries[]` (see §5.3) |
| `0x05` | `PLAN_ABORT` | S3 → Relay | v1 | `plan_id (u16)` (`0xFFFF` = abort any active plan) |
| `0x06` | `IDENTIFY` | S3 → Relay | v1 | `duration_ms (u16)` — rapid-blinks relay LED for physical identification |
| `0x07` | `STANDBY_HINT` | S3 → Relay | v1 | `standby (u8: 0=active, 1=standby)` — coordinates transceiver standby & BLE power profile |
| `0x10` | `STATUS_HEARTBEAT` | Relay → S3 | v1 | Sent every 2 s (5 s in standby) & on state change: `uptime_s (u32)`, `vbat_mv (u16)`, `active_plan_id (u16)`, `last_plan_id (u16)`, `last_plan_err (u8)`, `port_count (u8)`, per-port `{state, tec, rec, tx_ok_delta, tx_fail_delta}` |
| `0x11` | `PLAN_ACK` | Relay → S3 | v1 | `plan_id (u16)`, `status (u8: 0=OK, 1=ERR_LIMIT, 2=ERR_PORT_OFFLINE, 3=ERR_BUS_OFF, 4=ERR_FD_UNSUP, 5=ERR_CRC)`, `anchored_lead_ms (u16)` |
| `0x12` | `PLAN_DONE` | Relay → S3 | v1 | `plan_id (u16)`, `sent_count (u8)`, `fail_count (u8)`, `end_reason (u8: 0=complete, 1=aborted, 2=replaced, 3=bus_off)` |
| `0x20` | `RX_FILTER_SET` | S3 → Relay | v2 | Per-port ID whitelist + change-mask + max rate (`min_interval_ms`) |
| `0x21` | `RX_BATCH` | Relay → S3 | v2 | Batched filtered CAN/FD RX frames |
| `0x30` | `UDS_QUERY` | S3 → Relay | v2 | Local ISO-TP UDS request (`port`, `req_id`, `resp_id`, `service/pid`, `timeout_ms`) so `0x30` Flow Control runs locally without BLE RTT |
| `0x31` | `UDS_RESP` | Relay → S3 | v2 | Reassembled ISO-TP response payload (e.g., D-CAN BMS PID `220101`) |

### 5.3 `PLAN_INSTALL` Entry Format & Validation Limits

Each entry is variable-length (supporting 11-bit/29-bit IDs, multi-port S3 relays, and CAN FD up to 64 B):

```text
[offset_ms (u16)] [port (u8)] [frame_flags (u8)] [can_id (u32)] [len (u8)] [data (len B)]
```

- `frame_flags`: `bit 0 = extd` (29-bit ID), `bit 1 = fdf` (CAN FD), `bit 2 = brs`, `bit 3 = rtr`, `bit 4 = ss` (single-shot; `0` = normal hardware retransmit so sleeping ECUs wake and ACK).
- Size for an 8-byte classic frame = **17 bytes** (42 frames = 714 bytes + 11 B header/CRC = **725 bytes**, 3 chunks at MTU 247).
- **Relay safety validation limits:**
  - `entry_count`: `1..64`
  - `offset_ms`: monotonically non-decreasing, **`<= 20,000 ms`** *(critical: sleeping-car Remote Climate ends at `11,240 ms`; 20 s covers it with headroom)*
  - `lead_ms`: `50..2,000 ms`
  - `port < hw_ports`
  - If `fdf == 1`: `(fd_mask & (1 << port)) != 0` and `len <= 64`; else `len <= 8`
- **Replacement rule:** Installing a new valid plan atomically cancels any currently running plan on the relay and immediately anchors the new plan.

---

## 6. Topology & Generic Multi-Bus Routing

### 6.1 Preferences Schema (`preferences.json` & `UserPreferences`)

`can0` and `can1` remain local physical ports. Remote buses attach generically by canonical `LogicalBus` ID:

```json
{
  "can_topology": {
    "can0": "m_can",
    "can1": "m_can",
    "mitm_vehicle_port": 0,
    "phy_override": { "can0": "auto", "can1": "auto" },
    "remote_buses": {
      "i_can": { "relay_id": "aabbccddeeff", "port": 0 }
    }
  },
  "mitm_bridge_enabled": true
}
```

- **MITM rule unchanged:** `can_topology_allows_mitm(topo)` remains `topo.can0 != NONE && topo.can0 == topo.can1`. Remote buses consume zero local ports, so both local ports stay free for inline M-CAN MITM.
- **Backward compatibility:** Missing `remote_buses` defaults to empty; existing preferences load identically.

### 6.2 Firmware Endpoint Resolver (`types.h` & `relay_link.h`)

Add a compact, zero-heap binding table to `CanTopology` in [`firmware/main/core/types.h`](../firmware/main/core/types.h):

```cpp
enum class BusEndpointKind : uint8_t {
    NONE   = 0,
    LOCAL  = 1,
    REMOTE = 2,
};

struct RemoteBusBinding {
    char relay_id[13] = {0}; // 12-char hex + NUL; empty = unbound
    uint8_t port = 0;
};

struct BusEndpoint {
    BusEndpointKind kind = BusEndpointKind::NONE;
    uint8_t port = CAN_PORT_UNASSIGNED; // Local CAN0/1 or remote relay port 0/1
    char relay_id[13] = {0};
};
```

- `CanTopology` stores `RemoteBusBinding remote_buses[8]` (indexed by `static_cast<uint8_t>(bus) - 1` for `M_CAN..P_CAN`, ~112 bytes total, no heap allocations).
- `resolve_logical_bus_endpoint(LogicalBus target, const CanTopology& topo)`:
  1. Checks local `can0` / `can1` first via `resolve_logical_bus_port()` — **a local port always wins**.
  2. Otherwise checks `topo.remote_buses[idx]`; if bound, returns `BusEndpoint{REMOTE, binding.port, binding.relay_id}`.
  3. Otherwise returns `BusEndpoint{NONE}`.

### 6.3 Consumers Across the Codebase

| Subsystem / Layer | How It Uses Remote Buses |
| :--- | :--- |
| **[`remote_climate.cpp`](../firmware/main/subsystems/remote_climate.cpp)** | Resolves `LogicalBus::I_CAN` via `resolve_logical_bus_endpoint()`. `LOCAL` sends live frames via `can_send()`; `REMOTE` compiles and installs a `PLAN_INSTALL` via `relay_link`. |
| **[`can_engine.cpp`](../firmware/main/core/can_engine.cpp#L2982)** | In `execute_can_burst_ctx()`, when `step.bus >= CAN_BUS_COUNT` (unwired locally) but `step.logical_bus` resolves to a `REMOTE` endpoint, dispatches via `relay_link_send_single()` (or batched plan). This immediately enables catalog I-CAN commands like `remote_charging_tmu` and future B-CAN/E-CAN actions. |
| **[`uds_engine.cpp`](../firmware/main/protocols/uds_engine.cpp)** *(Phase 2)* | When `D_CAN` resolves to `REMOTE`, runs `UDS_QUERY` (`0x7E4 → 0x7EC`) locally on the relay. |
| **Frontend ([`busTopology.ts`](../frontend/src/utils/busTopology.ts))** | `getConnectedBuses(topology)` includes configured `remote_buses`. Existing `getCommandAvailability()` dimmed-with-reason gates, dashboard cards, and Automation Builder automatically unlock remote-bus entities—showing an **"I-CAN relay offline"** warning when configured but not `READY`. |
| **Home Assistant ([`custom_components/can_do/`](../custom_components/can_do/))** | Pure MQTT consumer—zero breaking changes required; S3 publishes `remote_climate` / `remote_climate_tmu` and entity states identically. |

---

## 7. Remote Climate Refactor & Precision Timing (`remote_climate.cpp`)

### 7.1 One Emitter, Two Sinks

Extract all `0x39B` frame generation from `send_session_frames()` and the sleeping-car preamble ([`remote_climate.cpp:247-400`](../firmware/main/subsystems/remote_climate.cpp#L247-L400)) into a single deterministic function:

```cpp
using IcanFrameSink = void (*)(uint32_t offset_ms, const uint8_t data[8], void* ctx);

// Emits all I-CAN 0x39B frames for raw_tick (0..207 awake, 0..285 sleeping).
// Advances session_counter identically for both local live TX and remote plan recording.
void emit_ican_frames_for_tick(ClimateCmd cmd, bool car_awake, bool do_prewake,
                               uint8_t setpoint_raw, uint32_t raw_tick,
                               uint8_t& session_counter,
                               IcanFrameSink sink, void* ctx);
```

- **Local sink:** Immediately transmits via `send_frame_on(local_ican, 0x39B, data)`.
- **Remote sink:** Appends `{ offset_ms = raw_tick * 40U, port = ep.port, flags = 0, can_id = 0x39BU, len = 8, data }` for `raw_tick = 0 .. total_ticks - 1`.
  - **Awake START / STOP:** `total_ticks = 208` (8.32 s), 41 `0x39B` frames (`offset_ms = 120 .. 8,120 ms`).
  - **Sleeping START (`do_prewake = true`):** `total_ticks = 286` (11.44 s), 42 `0x39B` frames: opener `00 <sp> 00 00 00 00 00 00` at raw tick `75` (`3,000 ms`), followed by ticks `81..281` (`3,240 .. 11,240 ms`).
  - Both awake and asleep `idle_shape` differences (`0x00 0x00 ... 03 10` vs `0x50 <sp> ... 01/03 10` vs `50 <sp> ... 00 00`) are captured identically with zero logic on the relay.

### 7.2 Eliminating Timing Drift, Standby Timeouts & Deadlocks

Four concrete fixes over the initial draft:

1. **Non-Blocking Callers (Prevents `ble_worker_task` Deadlock):**
   - Phone GATT commands call `queue_entity_command()` → `remote_climate_start_with_seats()` directly on `ble_worker_task`.
   - `remote_climate_start_with_seats()` and `remote_climate_stop()` **must never block waiting on BLE**. They validate endpoint readiness (`relay_link_is_ready()`), latch request parameters, wake `REMOTE_CLIM`, and return immediately.
   - All BLE fast-interval warmup, `PLAN_INSTALL` upload, and `PLAN_ACK` waiting execute strictly on **`REMOTE_CLIM` task** (blocking on a FreeRTOS task notification / semaphore signaled by `ble_worker_task` when `PLAN_ACK` arrives).
   - Defer `publish_climate_state(true)` until `PLAN_ACK` succeeds (or roll back cleanly if aborted).
2. **Standby BLE Fast-Interval Warmup Before Install:**
   - When the car is parked/sleeping, the relay link is in idle params (`100–150 ms`, latency `1–2`), where uploading 3 chunks + ACK can take 500–900 ms and switching intervals via `ble_gap_update_params()` takes ≥ 6 connection events (~0.9–1.2 s).
   - Sequence on `REMOTE_CLIM` when `ep.kind == REMOTE`:
     1. Wake local M-CAN (`can_engine_wake_from_standby()`, `power_mgr_request_active(25000U)`).
     2. Request `relay_link_promote_fast(ep.relay_id)` (`15–30 ms`, latency `0`) and wait up to **`1,500 ms`** for `onConnParamsUpdate` confirmation (skipped if already `FAST`).
     3. Build the plan via `emit_ican_frames_for_tick()` (`s_session_counter = 0` at start of each attempt), and compute **`lead_ms` adaptively** from the actual negotiated BLE `conn_itvl` / `conn_latency` and rolling per-relay `PLAN_INSTALL → PLAN_ACK` RTT EWMA (`clamp(max(160 + 4 * eff_itvl_ms, 2 * rtt_ewma_ms + 120), 250, 1500) ms`, falling back to `400 / 800 ms` only when params are unknown). Send `PLAN_INSTALL` with that `lead_ms`.
     4. Wait up to **`lead_ms - 50 ms`** for `PLAN_ACK`.
3. **Exact Anchor Alignment with Half-RTT Compensation (No `- 120 ms` Double-Counting):**
   - Record `t_end_tx_us` on S3 when the **final chunk (`CHUNK_FLAG_END`)** is queued/sent, and `t_ack_rx_us` when `PLAN_ACK` arrives (`rtt_us = t_ack_rx_us - t_end_tx_us`).
   - Relay records `t_end_rx_us` upon receiving the final chunk and anchors its `esp_timer` schedule to `t0_relay = t_end_rx_us + lead_ms * 1000`.
   - S3 estimates one-way BLE transit time as `one_way_us = clamp(rtt_us / 2, 0, min(200 ms, lead_ms / 2))` and sleeps until `t0_s3 = t_end_tx_us + one_way_us + lead_ms * 1000`, then starts **tick 0**. Because tick 3 is already encoded at `offset_ms = 120` inside the plan, **do not subtract 120 ms**. Expected M-CAN ↔ I-CAN skew is automatically compensated across fast and fallback intervals without per-install calibration.
4. **Zero-Drift Tick Loop on S3:**
   - Replace relative `vTaskDelay(pdMS_TO_TICKS(CLIMATE_TICK_MS))` at [`remote_climate.cpp:477`](../firmware/main/subsystems/remote_climate.cpp#L477) with **`vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(CLIMATE_TICK_MS))`** (or `esp_timer`-anchored sleeps). This eliminates the +200 to +800 ms cumulative drift between S3's M-CAN loop and the relay's `esp_timer` over an 11.4 s sleeping-car sequence.

### 7.3 Failure Handling, Retry & `pending_stop` TTL

| Scenario | Behavior |
| :--- | :--- |
| **Start/Stop requested while remote relay is not `READY`** | Refused immediately with `ESP_ERR_INVALID_STATE` ("I-CAN relay offline"). For `STOP`, S3 sets `pending_stop = true` with a strict **TTL**. |
| **`PLAN_ACK` missing or error before `t0`** | S3 aborts before tick 0, emits **zero M-CAN frames**, logs failure, and keeps climate `OFF`. |
| **BLE disconnects after `PLAN_ACK`** | Relay completes the pre-installed `0x39B` plan autonomously. S3 completes M-CAN and checks `0x2AD` as usual. Mid-sequence "I-CAN lost" check in `remote_climate_step_tick()` applies to `LOCAL` endpoints only. |
| **`0x2AD` contradicts START/STOP (retry)** | S3 re-checks `is_mcan_awake()`, builds and installs a fresh plan (requires relay `READY`), and runs the retry attempt cleanly. |
| **Preemption (STOP during START, or START during STOP tail)** | S3 sends new `PLAN_INSTALL`, which atomically replaces the relay's active plan. Local abort sends `PLAN_ABORT`. |
| **Relay `bus_off` mid-plan** | Relay aborts plan and sends `PLAN_DONE(bus_off)`. Existing `0x2AD` check + retry handles recovery. Note: **No ACK on sleeping I-CAN is normal** until M-CAN pre-wake wakes ECUs — only `bus_off` or transceiver fault is treated as a fault. |
| **Stale `pending_stop` protection** | `pending_stop` is **automatically cleared** when: (a) the configured session duration expires, (b) `0x2AD` reports `OFF` (`00 02`), or (c) a new `START` is requested. A relay reconnecting hours later will never fire a stale STOP. |

---

## 8. Relay Power Management, 12V Battery Safety & Field OTA

Because a relay wired to permanent 12V (KL30) stays powered while the vehicle is parked, `relay-firmware/` enforces four mandatory safeguards:

1. **Transceiver Standby (`CAN_STB_PIN`):** Drive `CAN_STB_PIN = 1` (standby) whenever no plan is running and no RX filter is active. Assert `0` (normal) + `30 µs` settle right before executing `TX_SINGLE` / `PLAN_INSTALL` (covering SN65HVD233 / TCAN3413 wake time).
2. **Standby Power Coordination:** When S3 enters Tier 2 Standby, it sends `STANDBY_HINT(1)` and shifts the BLE link to idle parameters (`100–150 ms`, latency `1–2`); relay enables ESP-IDF DFS + BLE modem sleep (40 MHz Main XTAL LP clock, matching `sdkconfig.defaults.esp32s3`).
3. **Exponential Reconnect Scan Backoff:** If S3 disconnects (e.g., enters Tier 3 Deep Sleep or reboots), the relay scans actively for 10 s, then backs off to **1 s scan every 20–30 s** so it cannot drain the 12V battery searching for a sleeping primary.
4. **Local Low-12V Emergency Deep Sleep:** Both WiCAN-OBD-C3 (`GPIO 4`) and WiCAN-EB-S3 (`GPIO 4`) wire `VBAT_ADC_PIN` ([`board_pins.h`](../firmware/main/core/board_pins.h)). If `vbat` reads `>= 5.0 V` (car power, not USB bench) and stays `< 11.5 V` for 60 s, the relay enters deep sleep with a 30-minute timer wake check.
5. **In-Car Maintainability (BLE OTA & Diagnostics):**
   - `STATUS_HEARTBEAT` reports `fw_ver`, `vbat_mv`, `rssi`, per-port `state`/`tec`/`rec`/`tx_ok`/`tx_fail`, and `last_plan_result`, surfaced in S3's `/api/system/status` and UI.
   - Characteristic `0105` is reserved for **BLE OTA** (S3 fetches/accepts a `relay-firmware` `.bin` and streams it over BLE to the relay's dual-OTA partition) so behind-dash relays never need physical removal for updates.

---

## 9. API, WebSocket & UI Surface

`api.cpp` currently registers **54 / 64** URI handlers (`max_uri_handlers = 64`). Adding 2 compact endpoints stays well within budget:

- **`GET /api/relays`** — Returns:
  ```json
  {
    "pairing_active": false,
    "pairing_target_id": "",
    "pairing_remaining_s": 0,
    "paired_relays": [
      {
        "relay_id": "aabbccddeeff",
        "name": "can-do-relay-EEFF",
        "hw_type": "wican_obd_c3",
        "state": "ready",
        "ports": 1,
        "fd_mask": 0,
        "rssi": -52,
        "vbat_volts": 12.64,
        "fw_version": "0.1.0",
        "last_status_age_ms": 840,
        "port_status": [{ "port": 0, "assigned_bus": "i_can", "state": "running", "tec": 0, "rec": 0, "bus_off": false }]
      }
    ],
    "discovered_relays": [
      {
        "relay_id": "11223344a4f2",
        "name": "can-do-relay-A4F2",
        "hw_type": "wican_eb_s3",
        "ports": 2,
        "fd_mask": 2,
        "rssi": -46,
        "button_pressed": false,
        "last_seen_age_ms": 420
      }
    ]
  }
  ```
- **`POST /api/relays/control`** — `{ "action": "pair" | "cancel_pair" | "unpair" | "rename" | "identify" | "dismiss" | "scan" | "ota_cloud" | "ota_abort", "relay_id"?: "...", "name"?: "...", "url"?: "..." }`.
- **`POST /api/relays/ota?relay_id=<id>`** — Streams a raw `can-do-relay-<target>.bin` application image (`application/octet-stream`) into Primary S3 PSRAM, validates the ESP-IDF image header (`magic=0xE9`, `project_name="can-do-relay"`, `chip_id` match), and starts asynchronous BLE OTA streaming on characteristic `0105`.
- **`GET /api/system/status`** — Adds compact `"relays": { "paired_count": N, "ready_count": M, "remote_buses": { "i_can": { "relay_id": "...", "port": 0, "ready": true } } }`.
- **WebSocket (`/ws`)** — Emits `relay_discovered` (triggers auto-prompt toast) and `relay_status` (live online/offline/port updates).
- **UI Touchpoints:**
  - Global auto-prompt toast/modal when `discovered_relays` contains an undismissed relay.
  - [`VehicleWiringView.tsx`](../frontend/src/components/settings/VehicleWiringView.tsx) & [`CanBusWiringSection.tsx`](../frontend/src/components/CanBusWiringSection.tsx): Remote Relays card (paired list, status, Identify LED, Unpair, per-port bus assignment dropdowns respecting `fd_mask`).
  - [`busTopology.ts`](../frontend/src/utils/busTopology.ts) & [`settings.ts`](../frontend/src/types/settings.ts): `remote_buses` normalization, `getConnectedBuses()`, and offline reason badge (`"I-CAN relay offline"`).

---

## 10. Firmware Concurrency & Memory Guardrails

All primary S3 additions must satisfy [`GEMINI.md`](../GEMINI.md) and [`esp32-memory-guardrails`](../.agents/skills/esp32-memory-guardrails/SKILL.md):

- **Lock ordering:** Never call `mqtt_mgr_publish_*`, `broadcast_ws_*`, or `can_engine_on_*` while holding `s_gatt_mutex`, `s_ble_mutex`, or `s_relay_mutex`.
- **Internal DRAM (`>= 48 KB` free):** Store `discovered_relays`, `paired_relays`, and relay RX queue backing storage in PSRAM (`PsramVector`, `xQueueCreateStatic()` with `MALLOC_CAP_SPIRAM`); keep `StaticQueue_t` in internal DRAM. Never place stacks of tasks that touch Flash/NVS (`ble_worker`, `REMOTE_CLIM`, `httpd`) in PSRAM.
- **Watchdog safety:** `REMOTE_CLIM` plan-wait uses bounded FreeRTOS notification timeouts (`<= 1,500 ms` warmup, `<= lead_ms` ACK) and never starves `can_rx_task` (prio 5) or `can_tx_task` (prio 4).

---

## 11. Implementation Milestones & Verification Plan

### Milestone 1 — Relay Skeleton (S3 + C3 Profiles) + S3 Discovery, Pairing & Single-Frame TX
- **New `relay-firmware/`:** ESP-IDF project with shared core (`relay_ble.cpp`, `relay_proto.cpp`, `relay_plan.cpp`, `relay_power.cpp`) and board/CAN HAL profiles for both **`esp32s3`** (`WiCAN-EB-S3` hybrid TWAI + reused [`mcp2518fd.cpp`](../firmware/main/core/mcp2518fd.cpp) & `esp32s3-devkit` dual-MCP2518FD) and **`esp32c3`** (`WiCAN-OBD-C3` single-port TWAI).
- **Primary S3:** Relay GATT service (`0100`–`0104`), `SessionRole::RELAY` + slot reservation + bond deletion on unpair, `ble_mgr.cpp` passive discovery (`0100` beacon + scan-pause fix), `cred_store` `br_*` keys, `relay_link` module (`HELLO`, `STATUS_HEARTBEAT`, `BUS_CONFIG`, `IDENTIFY`, `TX_SINGLE`).
- **Verify:** Compile both `esp32s3` and `esp32c3` relay targets cleanly; power on freshly flashed relay (S3 or C3) → primary S3 discovers passively → targeted pair → `HELLO` reports accurate `ports`/`fd_mask` → heartbeat online → send single `0x39B` frame verified on bench CAN analyzer (and verify port 1 FD TX on S3); verify `internal_free_heap >= 48 KB` and primary S3 still enters Tier 2 Standby while relay is connected.

### Milestone 2 — Generic Multi-Bus Topology, Catalog Remote TX & UI Auto-Prompt
- **Primary S3:** `CanTopology.remote_buses` + `resolve_logical_bus_endpoint()` in `types.h` / `parser.cpp` / `can_engine.cpp`; remote TX dispatch in `execute_can_burst_ctx()`; `/api/relays` + `/api/relays/control` + `/ws` events.
- **Frontend:** `settings.ts`, `busTopology.ts`, auto-prompt banner + pairing/assignment modal, Remote Relays management inside `VehicleWiringView.tsx` / `CanBusWiringSection.tsx`.
- **Verify:** Unit tests in `tests/` and `frontend` (`npm run lint`, Vitest); assign relay port 0 to `i_can` while `can0 == can1 == m_can` with MITM enabled (and verify S3 relay port 1 accepts CAN FD buses while C3 rejects FD buses); confirm `remote_climate_tmu` and `remote_charging_tmu` unlock in UI and show `"I-CAN relay offline"` when relay is unplugged.

### Milestone 3 — Remote Climate Plan Emitter, Timing Fixes & Fault Injection
- **Primary S3 + Relay:** Extract `emit_ican_frames_for_tick()`, switch `REMOTE_CLIM` to `vTaskDelayUntil()`, implement standby BLE fast-interval warmup + `PLAN_INSTALL`/`PLAN_ACK`/`PLAN_ABORT` + final-chunk anchoring + `pending_stop` TTL.
- **Verify (Bench):**
  - Local I-CAN path remains byte-for-byte identical.
  - Awake START (41 frames, 8.32 s), Sleeping START (42 frames, 11.44 s), and STOP (41 frames, strobe at ticks 28 & 33).
  - Trigger START from **phone over BLE GATT** to confirm zero `ble_worker_task` deadlock.
  - Fault injection: cut BLE mid-plan (plan finishes cleanly), cut relay power mid-plan (S3 handles via `0x2AD` retry), STOP while relay offline (`pending_stop` fires on reconnect and expires cleanly on TTL), trigger from Tier 2 Standby.

### Milestone 4 — On-Vehicle Dual-Bus Timing Verification (E-GMP)
- Capture M-CAN (`0x4F1 00 D0`, `0x4A2`, `0x0C7`, `0x4DD`, `0x2AD`) and I-CAN (`0x39B`) simultaneously on the car during awake and sleeping START/STOP.
- Measure actual skew between M-CAN tick 0 and relay `0x39B` offsets under cabin RF/coex load; verify adaptive `lead_ms` + half-RTT compensation and confirm reliable `0x2AD` (`04 01` / `00 02`) confirmation.

### Milestone 5 — BLE OTA & Phase 2 RX / D-CAN UDS
- **BLE OTA on `0105` (Implemented):** Primary S3 stages the relay `.bin` in PSRAM (via `POST /api/relays/ota?relay_id=...` or `POST /api/relays/control` `action:"ota_cloud"`), closes HTTPS/TLS before BLE starts, validates ESP-IDF header (`project_name="can-do-relay"` + `chip_id`), promotes BLE to fast params, streams 4 KB windows (`OTA_BEGIN`, `OTA_DATA*`, `OTA_COMMIT` with CRC-32, `OTA_END` with full-image SHA-256) with stop-and-wait `OTA_ACK` so flash erases never drop BLE packets, reboots the relay onto its inactive OTA slot with bootloader rollback enabled, and waits for `HELLO` reconnect reporting the new `PROJECT_VER` tag.
- **Phase 2 RX / D-CAN UDS (Implemented):** `RX_FILTER_SET` (`0x20`) / `RX_BATCH` (`0x21`) for filtered, change-masked, rate-limited remote RX (auto-synced from `global_catalog` + `global_automations` and injected into `can_engine` on `CAN_PORT_UNASSIGNED` without altering local `CAN_BUS_0`/`CAN_BUS_1`), and `UDS_QUERY` (`0x30`) / `UDS_RESP` (`0x31`) for local ISO-TP D-CAN BMS polling (`0x7E4 → 0x7EC`, `<3 ms` local `0x30` Flow Control, feeding directly into `uds_engine.cpp`'s `decode_bms_payload()`).
