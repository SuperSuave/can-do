# HKMC E-GMP CAN Bus & Protocol Engineering Reference

This document provides a comprehensive technical reference for the CAN bus signals, command payloads, and ISO-TP transport protocols decoded from Hyundai/Kia/Genesis E-GMP firmware (Kia EV6, Hyundai Ioniq 5, Ioniq 6, Genesis GV60) and implemented in the **CAN Do** system.

---

## 📑 Table of Contents
1. [Network Topology & Bus Layout](#1-network-topology--bus-layout)
2. [Power Windows & Body Control (`ALL_HU_CNTL_E_01`)](#2-power-windows--body-control-all_hu_cntl_e_01)
3. [Instrument Cluster Call & Alert Modal Popups](#3-instrument-cluster-call--alert-modal-popups)
4. [High Voltage Battery, Preconditioning & Charging](#4-high-voltage-battery-preconditioning--charging)
5. [HVAC, Climate Control & DATC](#5-hvac-climate-control--datc)
6. [Seats & Steering Wheel Comfort](#6-seats--steering-wheel-comfort)
7. [Doors, Access & Power Tailgate](#7-doors-access--power-tailgate)
8. [Ambient Mood Lighting (Native M-CAN 2-Stage Sequence on `0x4AD`)](#8-ambient-mood-lighting-native-m-can-2-stage-sequence-on-0x4ad)
9. [Transmission & Shifter State](#9-transmission--shifter-state)
10. [Instrument Cluster Rheostat & Backlight Synchronization (`0x474`)](#10-instrument-cluster-rheostat--backlight-synchronization-0x474)
11. [Infotainment User Settings Menus (`HU_USM_E_02` on `0x542`)](#11-infotainment-user-settings-menus-hu_usm_e_02-on-0x542)
12. [External Audio DSP Amplifier (`HU_AMP_E_01` on `0x60C` / `0x520`)](#12-external-audio-dsp-amplifier-hu_amp_e_01-on-0x60c--0x520)
13. [Central Gateway Body State, EV Controls & Power Supervision (`0x410` / `0x541` / `0x559`)](#13-central-gateway-body-state-ev-controls--power-supervision-0x410--0x541--0x559)
14. [Cockpit Physical Controls & Steering Wheel Switches (`0x4A2` / `0x448` / `0x651` / `0x1CF`)](#14-cockpit-physical-controls--steering-wheel-switches-0x4a2--0x448--0x651--0x1cf)
15. [Virtual Engine Sound System (VESS) & EV Charging Voice Prompts (`0x387` / `0x4FF` / `0x485`)](#15-virtual-engine-sound-system-vess--ev-charging-voice-prompts-0x387--0x4ff--0x485)
16. [Navigation & Head-Up Display Turn-by-Turn Guidance (`0x4CC` / `0x4E8` / `0x63E` / `0x640` / `0x642` & AR-HUD ADASIS v2.3)](#16-navigation--head-up-display-turn-by-turn-guidance-0x4cc--0x4e8--0x63e--0x640--0x642--ar-hud-adasis-v23)
17. [Unified Diagnostic Services (UDS) & Firmware Flashing (`0x7DF` / `0x7EC` / `0x7E4`)](#17-unified-diagnostic-services-uds--firmware-flashing-0x7df--0x7ec--0x7e4)
18. [Tire Pressure Monitoring System (TPMS) & Wheel Speed Dynamics (`0x3A1` / `0x3A2` / `0x4B0` / `0x4B1`)](#18-tire-pressure-monitoring-system-tpms--wheel-speed-dynamics-0x3a1--0x3a2--0x4b0--0x4b1)
19. [Electronic Parking Brake (EPB), Auto Hold & Braking Dynamics (`0x1F1` / `0x064` / `0x220` / `0x412`)](#19-electronic-parking-brake-epb-auto-hold--braking-dynamics-0x1f1--0x064--0x220--0x412)
20. [Advanced Driver Assistance Systems (ADAS), Smart Cruise & Smart Summon (`0x16B` / `0x16D` / `0x4D8` / `0x420` / `0x421` / `0x38D` / `0x203`)](#20-advanced-driver-assistance-systems-adas-smart-cruise--smart-summon-0x16b--0x16d--0x4d8--0x420--0x421--0x38d--0x203)
21. [Blind-Spot Collision-Avoidance Assist (BCA), Rear Cross-Traffic & Safe Exit Assist (`0x1BA` / `0x391` / `0x393`)](#21-blind-spot-collision-avoidance-assist-bca-rear-cross-traffic--safe-exit-assist-0x1ba--0x391--0x393)
22. [Surround View Monitor (SVM), Parking Distance Warning (PDW) & PCA (`0x166` / `0x167` / `0x171` / `0x172` / `0x476` / `0x477` / `0x4A8` / `0x4AD` / `0x4D9`)](#22-surround-view-monitor-svm-parking-distance-warning-pdw--pca-0x166--0x167--0x171--0x172--0x476--0x477--0x4a8--0x4ad--0x4d9)
23. [Vehicle-to-Load (V2L) & Bi-Directional Power Export (`0x578` / `0x5D0` / `0x598` / `0x0C7` / `0x30E`)](#23-vehicle-to-load-v2l--bi-directional-power-export-0x578--0x5d0--0x598--0x0c7--0x30e)
24. [Active Air Flaps (AAF) & Thermal Aerodynamics (`0x584`)](#24-active-air-flaps-aaf--thermal-aerodynamics-0x584)
25. [Remote Charge Start via Kia Connect (`remote_charge_start.csv`)](#25-remote-charge-start-via-kia-connect-observed-remote_charge_startcsv)
26. [Driver Profile Switching & Telemetry (`0x434` / `0x4D8`)](#26-driver-profile-switching--telemetry-0x434--0x4d8-on-bus-0-m-can)
27. [Vehicle Clock, Calendar & GPS Time Sync (`0x4F0` / `0x4EB`)](#27-vehicle-clock-calendar--gps-time-sync-0x4f0--0x4eb-on-bus-0-m-can)
28. [Vector IL ROM Shared-Frame Idle Baselines (`IlTxDefaultInitValue`)](#28-vector-il-rom-shared-frame-idle-baselines-iltxdefaultinitvalue--0x109ac8)
29. [Cluster Content, Theme, Efficiency Units, Service Reminder & AR-HUD / VESS USM (`0x4AB` / `0x4AC` / `0x472` / `0x473` / `0x2A3` / `0x660` / `0x661` / `0x4C4`)](#29-cluster-content-theme-efficiency-units-service-reminder--ar-hud--vess-usm-0x4ab--0x4ac--0x472--0x473--0x2a3--0x660--0x661--0x4c4)

---

## 1. Network Topology & Bus Layout

E-GMP vehicles employ a segmented multi-bus architecture connected through a Central Gateway (CGW) / Integrated Central Control Unit (ICU):
* **C-CAN / B-CAN (Chassis & Body)**: Central gateway frames (`0x541`, `0x559`), body commands (`0x4A2`), power seats, door modules, lighting.
* **E-CAN / P-CAN (Powertrain & EV)**: VCU, BMS (`0x5D7`, `0x2AD`), Inverter/Motor controllers, OBC (`0x30E`).
* **M-CAN (Multimedia & Infotainment)**: Head unit (AVN), Instrument Cluster (CLU), telematics unit (TMU2 / `0x588`), HUD.

Diagnostic & Multi-Frame ISO-TP communication operates via physical request IDs (`0x7A0`–`0x7DF`) and flow-control response IDs (`0x7A8`–`0x7E8`).

---

## 2. Power Windows & Body Control (`ALL_HU_CNTL_E_01`)

Individual and global power window control is executed through the body command frame on **CAN ID `0x4A2`** (or TMU2 **`0x588`**), corresponding to function `ALL_HU_CNTL_E_01` (Function `0x15` in `BODY.Bcan.TE_TX_IL`).

### 2.1 Action Command Structure (`0x4A2`)

| Byte Index | 1-Based (Catalog) | Name | Description / Valid Values |
| :---: | :---: | :--- | :--- |
| `0` | `D1` | **Command ID** | Always `0x15` (`ALL_HU_CNTL_E_01`) |
| `1` | `D2` | **Driver Window** | `0x05`=Close, `0x06`=Open, `0x04`=Vent, `0x0F`=Ignore |
| `2` | `D3` | **Passenger Window** | `0x05`=Close, `0x06`=Open, `0x04`=Vent, `0x0F`=Ignore |
| `3` | `D4` | **IMS Memory Recall** | **`0x07`** (Ignore IMS recall), `0x01` (Profile 1), `0x02` (Profile 2) |
| `4` | `D5` | **Rear Left Window** | `0x05`=Close, `0x06`=Open, `0x04`=Vent, `0x0F`=Ignore |
| `5` | `D6` | **Rear Right Window** | `0x05`=Close, `0x06`=Open, `0x04`=Vent, `0x0F`=Ignore |
| `6` | `D7` | **Reserved** | `0x00` |
| `7` | `D8` | **Reserved** | `0x00` |

> [!NOTE]
> Setting Byte 3 (IMS) to **`0x07`** is critical: it prevents unintended seat, steering column, and side mirror motorized movement when sending window adjustment commands.

#### Example Command Payloads:
* **Roll Down Driver Window Only**: `15 06 0F 07 0F 0F 00 00`
* **Roll Up Driver Window Only**: `15 05 0F 07 0F 0F 00 00`
* **Vent All 4 Windows**: `15 04 04 07 04 04 00 00`
* **Global Close (Roll Up All 4 Windows)**: `15 05 05 07 05 05 00 00`
* **Global Open (Roll Down All 4 Windows)**: `15 06 06 07 06 06 00 00`
* **Front Windows Only (Open Fronts, Leave Rears)**: `15 06 06 07 0F 0F 00 00`

---

### 2.2 Live Window Telemetry (`0x559` CGW4)

The Central Gateway broadcasts open/closed window status on **CAN ID `0x559` (`CGW4`)**, located in **Byte 1 (`D2` in 1-based notation)**:

| Signal Name | Bit (Global) | Byte `D2` Bit | Mask | Values |
| :--- | :---: | :---: | :---: | :--- |
| `CF_Gway_DrvWdwStat` | Bit 8 | Bit 0 | `0x01` | `0` = Closed, `1` = Open / Venting |
| `CF_Gway_RLWdwState` | Bit 9 | Bit 1 | `0x02` | `0` = Closed, `1` = Open / Venting |
| `CF_Gway_RRWdwState` | Bit 10 | Bit 2 | `0x04` | `0` = Closed, `1` = Open / Venting |
| `CF_Gway_AstWdwStat` | Bit 11 | Bit 3 | `0x08` | `0` = Closed, `1` = Open / Venting |
| **All Windows Group** | Bits 8–11 | Bits 0–3 | `0x0F` | `0x00` = All Closed, `0x0F` = All Open |

---

### 2.3 M-CAN Window Control (`0x4A1`), Position/Movement Telemetry (`0x464`) & EV6 MICOM VR Table

Empirically verified on Kia EV6 GT-Line (US) M-CAN (Bus 0) and cross-verified against EV6 Head Unit MICOM firmware (`FUN_00051162`, `VR.java` / `UNIVRProtocol`, `CID=0xCA`, `MID=0x55`/`0xD5`):

#### Action Command (`0x4A1`, M-CAN)
MICOM initializes all 8 bytes of `0x4A1` to `0xFF` so untouched signals stay idle. Each window command sends **3x active frame @ ~40 ms**, **3x idle (`FF FF FF FF FF FF FF FF`) @ ~40 ms**, a **~300 ms pause**, **3x release (`00` on active window byte, `FF` elsewhere) @ ~40 ms**, and **3x idle (`FF ...`) @ ~40 ms**.

| Byte Index | 1-Based (Catalog) | Name | Description / Valid Values |
| :---: | :---: | :--- | :--- |
| `0` | `D1` | **Front Window Target** | High nibble `[7:4]` = **Driver** (`C_DrvWindowCmdAVN`, `case 0x01`: `0x30/0x40/0x50/0x60`), Low nibble `[3:0]` = **Passenger** (`C_AstWindowCmdAVN`, `case 0x02`: `0x03/0x04/0x05/0x06`). Per nibble: `0x0`=Release/No-Op, `0x3`=Slightly Open, `0x4`=Half Open, `0x5`=Full Open, `0x6`=Close, `0xF`=Idle/SNA. Dual-front: `0x33`, `0x44`, `0x55`, `0x66`, release `0x00` (with `D4=0xFF` idle). |
| `1`–`2` | `D2`–`D3` | **Other Body Controls** | `0xFF` idle. `D2[1:0]` = Power Tailgate (`C_PTGCNTLCmdAVN`, `case 0x09`: `0xFD` = Open [verified], `0xFC` = Close [firmware value; blocked by US EV6 PTGM]); `D2[5:4]` (`0x30` mask) = **Heated Steering Wheel** (`C_StrgWhlHeatedCmdAVN`, `case 0x07`: `0xDF` = On, `0xCF` = Off; 1-stage only); `D2[7:6]` (`0xC0` mask) = **Rear Defrost & Heated Mirrors** (`C_RrDefoggerCmdAVN`, `case 0x06`: `0x7F` = On, `0x3F` = Off). All send 3× cmd + 3× `FF` release. |
| `3` | `D4` | **Rear Window Target** | High nibble `[7:4]` = **Rear Left** (`C_RLWindowCmdAVN`, `case 0x03`: `0x30/0x40/0x50/0x60`), Low nibble `[3:0]` = **Rear Right** (`C_RRWindowCmdAVN`, `case 0x04`: `0x03/0x04/0x05/0x06`). Same per-nibble values as `D1` (`0xFF` when idle / front-only commands). Requires rear auto up/down safety windows (`rear_auto_windows`; not equipped on US-spec EV6). |
| `4` | `D5` | **Sunroof Glass & Blind** | `0xFF` idle; `C_GlassCmdAVN` (`case 0x10`) on `D5[7:5]` (`0x3F`/`0x5F`/`0x7F`), `C_BlindCmdAVN` (`case 0x11`) on `D5[4:2]` (`0xE7`/`0xEB`) — see §2.4 |
| `5`–`7` | `D6`–`D8` | **Reserved / Idle** | `0xFF` |

* **All-4-Windows Single-Frame Presets (`case 0x12`, `C_Window_ALL_UPDOWN`)**: MICOM initializes `0x4A1` to `0xFF` and sets both `D1` and `D4` in one frame — All 4 Slightly Open (`D1=0x33, D4=0x33`), All 4 Half Open (`D1=0x44, D4=0x44`), All 4 Full Open (`D1=0x55, D4=0x55`), All 4 Closed (`D1=0x66, D4=0x66`), Front 2 Slightly Open (`D1=0x33, D4=0xFF`), Front 2 Closed (`D1=0x66, D4=0xFF`).

#### Live Window Status (`0x464`, M-CAN, 5 Hz heartbeat + ~30 ms event bursts)

| Byte Index | 1-Based (Catalog) | Bits / Mask | Signal | Values |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `[7:0]` (`0xFF`) | Checksum / CRC | Updates on counter or payload change |
| `1` | `D2` | `[7:4]` (`0xF0`) | Alive Counter | `0x00`..`0xE0` (mod 15) |
| `2` | `D3` | `[3:0]` (`0x0F`) / `[7:4]` (`0xF0`) | **Front Motor Movement** (Low=Driver, High=Passenger) | `0x0` = Stopped, `0x5` = Opening, `0x6` = Closing (e.g. `0x05 -> 0x55 -> 0x50 -> 0x00`) |
| `3` | `D4` | `[3:0]` (`0x0F`) / `[7:4]` (`0xF0`) | **Rear Motor Movement** (Low=Rear Left, High=Rear Right) | Same movement nibbles as `D3` when equipped; `0xFF` (SNA / not equipped on US-spec EV6) |
| `4` | `D5` | `[2:0]` (`0x07`) | **Driver Window Position** | `0` = Closed, `1` = Slightly Open, `2` = Half Open, `3` = Full Open |
| `4` | `D5` | `[5:3]` (`0x38`) | **Passenger Window Position** | `0x00` (0) = Closed, `0x08` (1) = Slightly Open, `0x10` (2) = Half Open, `0x18` (3) = Full Open |
| `4` | `D5` | `[5:0]` (`0x3F`) | **Both Front Windows** | `0x00` = Both Closed, `0x09` = Both Slightly Open, `0x12` = Both Half Open, `0x1B` = Both Full Open |
| `5` | `D6` | `[2:0]` (`0x07`) | **Rear Left Window Position** (`C_RLWdwDetailOpenState`) | `0` = Closed, `1` = Slightly Open, `2` = Half Open, `3` = Full Open, `7` = SNA / not equipped |
| `5` | `D6` | `[5:3]` (`0x38`) | **Rear Right Window Position** (`C_RRWdwDetailOpenState`) | `0x00` (0) = Closed, `0x08` (1) = Slightly Open, `0x10` (2) = Half Open, `0x18` (3) = Full Open, `0x38` (7) = SNA / not equipped |
| `5` | `D6` | `[5:0]` (`0x3F`) | **Both Rear Windows** | `0x00` / `0x09` / `0x12` / `0x1B`; `0x3F` (`7, 7` = SNA / not equipped on US-spec EV6) |

#### Companion VR Signal & Confirmed EV6 MICOM Dead-Ends (`FUN_00051162`)
* **Quiet-Cabin VR Fan Drop (`0x4F3` `D5[7:6]`, mask `0xC0`, `HU_VRActivity`)**: Companion Head Unit VR signal that momentarily lowers HVAC blower speed while Voice Recognition is active *(documented from MICOM firmware; not yet live-verified in catalog)*.
* **NOT wired on EV6 (`C_TxSinal_Exist_Resp`, `case 0x1c`)**:
  * `C_AVNIMSButtonCmd` (`case 0x05`) — Memory seat 1/2 actuation is absent and flagged `0`.
  * `C_SlideFrtMove` / `C_SlideBwdMove` / `C_HeightUpMove` / `C_HeightDownMove` / `C_ReclFrtMove` / `C_ReclBwdMove` (`0x16`–`0x1b`) — Power seat motor moves have no cases.
  * `C_SunroofCmdAVN` (`0x00`) & `C_TrunkTlgtCmdAVN` (`0x08`) — Flagged `0`; EV6 uses `C_GlassCmdAVN`/`C_BlindCmdAVN` and `C_PTGCNTLCmdAVN`.
  * `ALL_MdLmpAIVoice_Req` (`case 0x20`) — Hardcoded to return `0xFF, 0xFF, 0xFF, 0xFF` (unsupported on EV6 MLU).

---

### 2.4 M-CAN Sunroof Glass & Blind Control (`0x4A1`) & Status Telemetry (`0x442`)

Empirically verified live on 2023 Kia EV6 GT-Line (US) M-CAN (Bus 0). Front windows (`0x464`) remain completely unaffected when sending sunroof `D5` commands.

#### Action Command (`0x4A1`, M-CAN)
Send **3× active frame @ 40 ms** followed by **3× idle (`FF FF FF FF FF FF FF FF`) @ 40 ms**:

| Action | Signal | `0x4A1` Payload (`D1..D8`) | `D5` Value | Live `0x442` Transition (`D6` Glass / `D7` Blind) |
| :--- | :--- | :--- | :---: | :--- |
| **Glass Slide Open** *(auto-opens blind)* | `C_GlassCmdAVN = 1` (`D5[7:5]`) | `FF FF FF FF 3F FF FF FF` | `0x3F` | `D6: 0x30 → 0x60`, `D7: 0x30 → 0x50 → 0x60` |
| **Glass Close** *(closes slide or tilt)* | `C_GlassCmdAVN = 2` (`D5[7:5]`) | `FF FF FF FF 5F FF FF FF` | `0x5F` | `D6: 0x60/0x10 → 0x50 → 0x30` |
| **Glass Tilt Open** | `C_GlassCmdAVN = 3` (`D5[7:5]`) | `FF FF FF FF 7F FF FF FF` | `0x7F` | `D6: 0x30 → 0x10` |
| **Blind / Cover Open** *(glass stays closed)* | `C_BlindCmdAVN = 1` (`D5[4:2]`) | `FF FF FF FF E7 FF FF FF` | `0xE7` | `D7: 0x30 → 0x50 → 0x60` |
| **Blind / Cover Close** | `C_BlindCmdAVN = 2` (`D5[4:2]`) | `FF FF FF FF EB FF FF FF` | `0xEB` | `D7: 0x60 → 0x50 → 0x30` |

#### Live Sunroof Status (`0x442`, M-CAN)
| Byte Index | 1-Based (Catalog) | Mask | Signal | Values |
| :---: | :---: | :---: | :--- | :--- |
| `5` | `D6` | `0xF0` | **Sunroof Glass** | `0x30` = Closed, `0x10` = Tilted, `0x60` = Slide Opened, `0x50` = Moving |
| `6` | `D7` | `0xF0` | **Sunroof Blind / Cover** | `0x30` = Closed, `0x60` = Opened, `0x50` = Moving |

---

## 3. Instrument Cluster OSD Track & Alert Banner Popups

The Head Unit MICOM pushes media metadata, navigation turn-by-turn prompts, incoming call dialogs, and alert banners to the digital instrument cluster over M-CAN via **`All_HU_CLU_PE_01`/`06`** and **`cluster_track_popup_message`**.

```
[CAN Do / Head Unit]
       │
       ├──── Step 1: 0x4CE Trigger Frame (3x @ 10 ms) ────────► [Instrument Cluster]
       │     (Payload: [media_type, 0x11, 00, 00, 00, 00, 00, 00])   (Opens OSD Card)
       │
       ├──── Step 2: ISO 15765-2 ISO-TP Text (0x6E0) ────────► [Instrument Cluster]
       │     (Payload: UTF-16LE Title / Notification String)   (Renders Custom Text)
       │
       ◄──── Step 3: Flow Control (0x6BE: 30 00 00 00...) ────── [Instrument Cluster]
```

### 3.1 Step 1: Trigger Frame Specification (`0x4CE` / `HU_DATC_MediaSource`)

* **CAN ID**: `0x4CE` (Standard 11-bit ID `1230` dec)
* **Bus**: M-CAN
* **DLC**: 8 bytes
* **Transmission Pattern**: 3 repeats @ 10 ms interval immediately prior to ISO-TP text stream.

#### Signal Layout:
| Byte Index | 1-Based | Signal Name | Description / Valid Values |
| :---: | :---: | :--- | :--- |
| `0` | `D1` | `CF_Hu_MediaType` | Active media transport category:<br>`0x04`: General Apps / Sounds of Nature (Default fallback, pairs with `0x6E0`)<br>`0x10`: Bluetooth Audio (pairs with `0x6D4`)<br>`0x22`: AM/FM Radio (pairs with `0x6DC`)<br>`0x62`: SiriusXM Satellite Radio (pairs with `0x6EC`)<br>`0xC4`: USB Flash Audio (pairs with `0x6EA`)<br>`0xDC`: Apple CarPlay (pairs with `0x6D6`)<br>`0xDE`: Android Auto (pairs with `0x6D2`) |
| `1` | `D2` | `CF_Hu_MediaPulse` | **`0x11`**: High-priority track change / OSD popup notification pulse |
| `2`–`7` | `D3`–`D8` | Reserved | `0x00 0x00 0x00 0x00 0x00 0x00` |

---

### 3.2 Step 2: Text Transport Specification (`0x6E0` via ISO 15765-2)

* **TX CAN ID**: **`0x6E0`** (Default Apps transport; or active media paired ID from table below)
* **Flow Control CAN ID**: **`0x6BE`** (Cluster acknowledgment)
* **Character Encoding**: **UTF-16LE** (2 bytes per character, little-endian)
* **Maximum Length**: 64 UTF-16 code units (128 bytes)

#### Paired Transport Identifiers:
| Media Source (`0x4CE` D1) | ISO-TP TX CAN ID | Cluster Flow Control CAN ID |
| :--- | :---: | :---: |
| **Apps / Fallback (`0x04`)** | **`0x6E0`** | **`0x6BE`** |
| **Bluetooth Audio (`0x10`)** | `0x6D4` | `0x6B4` |
| **Radio Tuner (`0x22`)** | `0x6DC` | `0x6BB` |
| **SiriusXM (`0x62`)** | `0x6EC` | `0x6CA` |
| **USB Media (`0xC4`)** | `0x6EA` | `0x6C8` |
| **Apple CarPlay (`0xDC`)** | `0x6D6` | `0x6B6` |
| **Android Auto (`0xDE`)** | `0x6D2` | `0x6B2` |

---

### 3.3 Valid Example Message Payloads:

#### 1. Short Single-Frame Notification: "Pre-Heat" (UTF-16LE: 8 chars = 16 bytes)
* **Step 1 (Trigger)**:
  `04 11 00 00 00 00 00 00` on CAN ID `0x4CE` (3 repeats @ 10 ms)
* **Step 2 (First Frame on `0x6E0`)**:
  `10 10 50 00 72 00 65 00` (First Frame: 16 bytes total; 'P', 'r', 'e')
* **Step 3 (Cluster Flow Control on `0x6BE`)**:
  `30 00 00 00 00 00 00 00` (Clear to send, BS=0, ST=0)
* **Step 4 (Consecutive Frame on `0x6E0`)**:
  `21 2D 00 48 00 65 00 61` (CF 1: '-', 'H', 'e', 'a')
* **Step 5 (Consecutive Frame on `0x6E0`)**:
  `22 74 00 00 00 00 00 00` (CF 2: 't', null terminator)

#### 2. Verified In-Vehicle Toast Notifications:
| Notification Label | Trigger (`0x4CE`) | ISO-TP Target | Rendered Display Text |
| :--- | :---: | :---: | :--- |
| **Preconditioning Active** | `04 11 00 00 00 00 00 00` | `0x6E0` | ⓘ Preconditioning Active |
| **Battery Cold / Limited** | `04 11 00 00 00 00 00 00` | `0x6E0` | ⚠ Battery Cold / Limited |
| **Charge Interrupted** | `04 11 00 00 00 00 00 00` | `0x6E0` | ‼ Charge Interrupted |
| **Seat Comfort Auto-Set** | `04 11 00 00 00 00 00 00` | `0x6E0` | ⓘ Seat Comfort Set |
| **Tailgate Open Warning** | `04 11 00 00 00 00 00 00` | `0x6E0` | ⚠ Tailgate Open |

> [!NOTE]
> Frame **`0x52A` (`CLU15`)** is strictly an **output telemetry broadcast** from the instrument cluster carrying vehicle speed, odometer, and gear selector status; the cluster firmware ignores incoming command injections on `0x52A`. Verified on-screen dialogs rely exclusively on `0x4CE` + `0x6E0`.

---

### 3.4 HUD 2-Line Popups (`0x684`) & Media-Off Fallback

When the HUD is enabled with AV Info on (`0x660` D3[1:0]≠0 mode via `0x661` D1[3:1] = 2 Standard / 3 AR; `0x660` D6[3:2] = 1), `track_popup` additionally sends, in OEM order:

1. **`0x684`** (FC `0x685`) fixed 128-byte frame: `B0` = OpState (`0x4CE` D1 >> 1), `B1..63` Title UTF-16LE (31 chars), `B64..127` Subtitle UTF-16LE (32 chars).
2. Cluster single-line on the active media channel (`0x6E0`/`0x6D4`/`0x6D6`/`0x6D2`/`0x6EA`).
3. Mirrored HUD single-line (`0x677`/`0x66C`/`0x66A`/`0x66B`/`0x668`).

The active media source is reused whenever media plays. When media is off (`0x14`/`0x16`) or has no channel, the popup pins `0x4CE` D1 = `0x02` (Apps, OpState `0x01`) instead of "Sounds of Nature" (`0x04`). Popup alert `level` accepts `"none"` (no icon prefix, full 50-char cluster budget), `"info"` (`ⓘ `), `"warning"` (`⚠ `), or `"error"`/`"critical"` (`‼ `). Popup text without a subtitle is auto-split on `": "`/`" - "`/`" — "` or word-wrapped onto HUD line 2 based on live `0x660`/`0x661` HUD mode (~13 code units in Standard HUD's larger top-line font, ~20 code units in AR-HUD); an explicit `subtitle` (HA/API/MQTT/BLE/automation) fills line 2 directly.

---

### 3.5 Handsfree Call Popup Modal (Cluster + HUD, Inline MITM on `0x4CE`)

Firmware-verified from Mobis STD5W Head Unit MICOM disassembly (`FUN_000522f2` + `ClusterService.smali`), E-GMP supports a dedicated 2-line **Handsfree Call Modal** on both the Instrument Cluster and HUD with up to **64 UTF-16LE characters per line** (no BOM). Unlike media toasts, triggering and dismissing the call modal requires **inline MITM on `0x4CE`** so the Head Unit's cyclic `0x4CE` media `OPSTATE` does not overwrite the call state.

#### Handsfree ISO-TP Channels:
| Target | Line / Field | `CLUSTER.TE_TX_TP` | `tp_ch` | TX CAN ID | Flow Control RX ID | Payload |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| **Cluster** | **Caller Name** (Line 1) | `TP_TxHandleCon_H_UCLU_47` (`18`) | `15` | **`0x6DD`** | **`0x6BC`** | Raw UTF-16LE (up to 64 chars, no BOM) |
| **Cluster** | **Caller Number** (Line 2) | `TP_TxHandleCon_H_UCLU_10` (`3`) | `16` | **`0x6DE`** | **`0x6BD`** | Raw UTF-16LE (up to 64 chars, no BOM) |
| **HUD** | **Caller Name** (Line 1) | `TP_HU_HFname_HUD_73` (`122`) | `26` | **`0x66E`** | **`0x69E`** | Raw UTF-16LE (up to 64 chars, no BOM) |
| **HUD** | **Caller Number** (Line 2) | `TP_HU_HFno_HUD_72` (`123`) | `25` | **`0x66D`** | **`0x69D`** | Raw UTF-16LE (up to 64 chars, no BOM) |

#### Sequence (Inline MITM on `0x4CE` Byte `D1` = `OPSTATE << 1`):
1. **Trigger Modal (`0x4CE` `D1`):** Patch `0x4CE` `D1` in MITM (matching `getCallOpState()`):
   * **`0xE2`** (`0x71 << 1`) = **Incoming Call** (ringing modal — `style: "call_incoming"`)
   * **`0xE4`** (`0x72 << 1`) = **Active / Talking Call** (`style: "call_active"`)
   * **`0xE8`** (`0x74 << 1`) = **Outgoing Call** (`style: "call_outgoing"`)
   * **`0xE6`** (`0x73 << 1`) = **Call Ended** (dismiss)
2. **Send Text (~100 ms after state switch):** Transmit raw UTF-16LE strings on **`0x6DD`/`0x6BC`** + **`0x6DE`/`0x6BD`** (Cluster) and **`0x66E`/`0x69E`** + **`0x66D`/`0x69D`** (HUD). Send a 2-byte null (`00 00`) on Line 2 (`0x6DE`/`0x66D`) when no subtitle is provided to clear stale text.
3. **Dismiss:** After `hold_ms`, pin **`0x4CE` `D1` = `0xE6`** briefly (~300 ms; `FUN_0004dd7e case 7` sets an internal clear flag on `0x73`), then release `0x4CE` MITM back to the Head Unit's normal media `OPSTATE`.

> [!NOTE]
> **Switchable Climate/Media Touch Bar ISO-TP Channel**: From the same MICOM `FUN_000522f2` table, `TE=82` (`TP_TxHandleCon_H_UMKBD_184`) maps to **`0x6F2` TX / `0x6AD` FC** on M-CAN (ISO-TP channel to the switchable infotainment/climate touch control bar).

---

## 4. High Voltage Battery, Preconditioning & Charging

E-GMP's 800V high-voltage battery architecture integrates the Battery Management Unit (BMU), On-Board Charger (OBC), and Integrated Center Control Unit (ICCU) with the Infotainment EV subsystems.

---

### 4.1 Manual & Navigation Battery Preconditioning (`0x0C7` / `0x25D` / `0x4ED` / `0x2AD`)

To achieve peak 800V DC fast-charging speeds (up to 240 kW), the traction battery cells must be preheated to $\ge 21^\circ\text{C}$ ($70^\circ\text{F}$). Firmware implements a streamlined native CAN Do HSM (`firmware/main/subsystems/precondition.c`, using `track_popup` cluster/HUD toasts instead of `0x4E8`/`0x4CC` distance-countdown hijacking) at a **40 ms tick cadence** on M-CAN:

1. **Head Unit / BMU Control Frame (`0x0C7`, M-CAN, DLC: 8, event-driven)**:
   * Pure event-driven TX from MICOM (`IL handle 0x5A`, RAM `0x40016B10`); `HEVService` resets preconditioning command bits back to release (`D4[4:3]=0`, `D4[7:5]=7`, `D5[2:0]=7`) after 120 ms. No CRC or rolling counter.
   * **Preconditioning Bitfields**:
     * `D4[4:3]` (`0x18`, `HU_EV_BATTERY_CONDITIONING_C`): `0` = Release/Idle, `1` (`0x08`) = Disable, `2` (`0x10`) = Enable.
     * `D4[7:5]` (`0xE0`, `EVStationFlag`): `0` (`0x00`) = Cancel/None, `2` (`0x40`) = Fast charger set, `7` (`0xE0`) = Invalid/Release.
     * `D5[2:0]` (`0x07`, `EVStationType`): `0` (`0x00`) = Cancel/None, `3` (`0x03`) = DC Fast Charger, `7` (`0x07`) = Invalid/Release.
   * **Sibling EV Settings Sharing `0x0C7`**: `D1[2:0]` (`V2LModeSet`), `D1[5:3]` (`V2GModeSet`), `D2` (`V2XDischrgLimSocValSet`), `D3[5:0]` (`PnCSetReq` / `USM EcoVehicle`), `D3[7:6]` (`EV_HU_UTILMODESETREQ_C`, `0x80` = Utility Mode ON), `D4[2:0]` (`EV_HU_CHGINCURRSET_C`, AC charge current limit), `D5[4:3]` (`EV_HU_MAXPOWERMODESET_C`), `D6[5:0]` (`EV_HU_QCKCHRGCUSTOMSET_C`).
   * **Two-Phase Command Bursts (`send_0c7_burst`, 3 ticks Phase 1 + 3 ticks Phase 2 @ 40 ms)**:
     * **Enable Battery Conditioning Mode** (sent automatically before Start whenever `0x25D`/`0x09425A03` has not confirmed `0x80`): `00 00 00 F0 07 00 00 00` → `00 00 00 E0 07 00 00 00`, followed by `WAIT_CONDITIONING_MODE` (up to 2 s confirmation wait on `0x25D` `D6 & 0x80`, then mandatory **3 s settle**).
     * **Preconditioning Start Burst**: `00 00 00 40 03 00 00 00` → `00 00 00 E0 07 00 00 00`.
     * **Preconditioning Stop Burst**: `00 00 00 00 00 00 00 00` → `00 00 00 E0 07 00 00 00`.
   * **In-Place MITM Bit-Masking**: While `S_REQUESTED` is active (outside Utility Mode), `precondition_fwd_hook()` masks only the preconditioning fields to release (`D4 = (D4 & 0x07) | 0xE0`, `D5 = (D5 & 0xF8) | 0x07`) instead of dropping the whole `0x0C7` frame, preserving all sibling head-unit and catalog EV Settings commands and release frames. Utility Mode is detected via `(D3 & 0xC0) == 0x80` and cancels/pauses preconditioning without sending a stop burst.

2. **Battery Conditioning Mode & Heater Power (`0x25D`, Ioniq 6 CCU-hub 29-bit `0x09425A03`)**:
   * Byte 5 (`D6[7:6]`, `mask = 0xC0`): Latched EV Settings Battery Conditioning Mode (`0x80` = Enabled, `0x40` = Disabled).
   * Byte 2 (`D3`): Battery Heater Power (`0.1 kW` per count; `0x00` idle, `0x32`–`0x35` = `5.0–5.3 kW` while heating); Byte 3 (`D4`): heater energy sum (Wh).

3. **Infotainment Navigation Preconditioning Route Status (`0x4ED`, 200 ms cyclic from Head Unit)**:
   * `IL handle 0x1C`, RAM `0x40016398`, ROM init / idle no-route payload: **`00 00 00 00 00 FF FF 1F`**.
   * `D6[7:0]` + `D7[2:0]` (`NAVI_PRECOND_ROUTEDIS_C`): **11-bit Intel LE** route distance (`0..2046`; **`0x7FF` (2047)** = no route).
   * `D7[7:3]` + `D8[4:0]` (`NAVI_PRECOND_REMAINTIME_C`): **10-bit Intel LE** remaining minutes (`0..1022`; **`0x3FF` (1023)** = no route).
   * While `S_REQUESTED` is active, `precondition_fwd_hook()` rewrites `D6..D8` in-place to **`10 A0 00`** (`routeDis = 16`, `remainMin = 20 min`) so the Head Unit's cyclic `FF FF 1F` ("no route") does not cancel preconditioning.

4. **Telemetry Feedback (`0x2AD` on Ioniq 5/EV6, 29-bit `0x0A82AA03` on Ioniq 6)**:
   * Broadcast by VCU/BMU at 100 ms; Byte 1 (`D2` in 1-based indexing), Mask `0x1F` (some EV6 trims set bit 6 `0x40` → `0x41`/`0x45`/`0x55`, while live US EV6 GT-Line reports `0x01` with bit 6 clear; do not rely on bit 6 for model detection):
     * `0x01`: **Preconditioning Off / Idle** (Coolant heater disabled)
     * `0x05`: **Starting / Handshake** (Circulation pump & PTC handshake; 70 s timeout on Ioniq 5/EV6, **90 s** on Ioniq 6 detected via `0x0A82AA03`)
     * `0x15`: **Active / Heating Running** (High-voltage PTC coolant heater energized; `D2[5:4]` drives the dash coil indicator)
   * **Cluster Popup Fallback Media Type**: `track_popup` defaults its media-off fallback `0x4CE` media type to `0x02` ("Apps", paired with `0x6E0`/`0x6BE` and HUD `0x677`/`0x684`) across all E-GMP vehicles (EV6, Ioniq 5, and Ioniq 6).
   * **Cutoffs & Pack Telemetry**: Pack min/max temperature on `0x152` (`0x05415002` on Ioniq 6; `D1`=min °C, `D2`=max °C, cutoff $\ge 21^\circ\text{C}$) and HV SoC on `0x2FC` (`0x0BC2FA02` on Ioniq 6; `D8 * 0.5%`, cutoff $< 20\%$).

---

### 4.2 Live Charging Power Telemetry (`0x258` + `0x259` OBC Primary / `0x30E` VCMS Fallback)

Live E-GMP EV charging power (`ev_charging_power`) is decoded primarily from the On-Board Charger (OBC) HV output voltage and current frames, with VCMS `0x30E` retained only as a non-zero fallback (e.g., for DC Fast Charging where the OBC is bypassed):

* **Primary OBC Power (`0x258` × `0x259`)** — empirically verified on live E-GMP AC Level 2 charging (11.0 kW EVSE):
  * **`0x258` HV Output Voltage**: Bytes `D2`–`D3` (16-bit unsigned Little Endian), factor `0.1 V`:
    $$\text{Voltage (V)} = (D2 \mid (D3 \ll 8)) \times 0.1$$
  * **`0x259` HV Output Current**: Bytes `D1`–`D2` (16-bit unsigned Little Endian), factor `0.01 A`:
    $$\text{Current (A)} = (D1 \mid (D2 \ll 8)) \times 0.01$$
  * **Charging Power (kW)**:
    $$\text{Power (kW)} = \frac{\text{Voltage (V)} \times \text{Current (A)}}{1000}$$

| Charging State | `0x258` Payload | `0x259` Payload | Decoded V × A → Power |
| :--- | :---: | :---: | :--- |
| **11 kW Level 2 AC (High SoC ~80%)** | `00 05 1F 00 10 25 00 24` | `38 05 86 3C 45 02 00 00` | `794.1 V × 13.36 A = 10.6 kW` (DC into pack) |
| **11 kW Level 2 AC (Low SoC ~25%)** | `00 08 1B 00 10 25 00 24` | `44 05 89 3C 4D 02 00 00` | `692.0 V × 13.48 A = 9.3 kW` (DC into pack; ~10.6–11 kW AC wall draw incl. OBC/LDC/pump losses) |
| **Charge Taper / Ramp-Down** | `00 EF 1E 00 10 25 00 28` | `EB 03 13 3C 2D 02 00 00` | `791.9 V × 10.03 A = 7.9 kW` |
| **Charging Stopped / Standby** | `00 00 00 00 10 25 00 28` | `00 00 00 3C 01 00 00 00` | `0.0 V × 0.00 A = 0 kW` |

* **Non-Zero VCMS Fallback (`0x30E` / `VCMS_02_100ms_4`)**:
  * **Signal**: Byte 6 (`D7` in 1-based indexing, start bit 48, length 8, unsigned Intel, factor 1, offset 0, `0–255 kW`).
  * Empirical captures during 11.0 kW AC charging showed `0x30E` remaining constant at `00 00 38 05 21 00 00 [counter]` / `00 00 10 05 21 00 00 [counter]` (`D7 = 0x00`) both while charging and after stopping. Therefore, firmware and Home Assistant only use `0x30E` `D7` as a fallback when `D7 > 0` and OBC `0x258 × 0x259` is `0` or unavailable (preserving DCFC support where the OBC is inactive).

---

### 4.3 Gen 3 E-GMP Charging Status, Power Source, Remaining Time & Passive BMS Telemetry

Empirically verified on live E-GMP AC Level 2 charging (Kia EV6, SavvyLens 1.9M-frame capture):

1. **Active Charging State (`0x326` / `BMS_06_100ms_1`)**:
   * Bytes `D1`–`D3`: AUTOSAR CRC16 + alive counter.
   * Byte `D5`, Bits `[1:0]` (`mask = 0x03`): `0x01` = Charging In Progress, `0x00` = Not Charging / Disconnected.
2. **Charging Power Source & Protocol (`0x30B` / `VCMS_02_100ms_1`)**:
   * Bytes `D1`–`D3`: AUTOSAR CRC16 + alive counter.
   * Byte `D7`:
     * `D7 & 0x30 == 0x10`: Standard AC Charging (Level 2 / Level 1)
     * `D7 & 0x0C == 0x04`: DC Fast Charging (CCS / 800V DCFC)
     * `D7 & 0x3C == 0x00`: Not Charging / Disconnected
3. **Remaining Charging Time to Target Limit (`0x327` / `0x25C` / `0x328`)**:
   * **AC Level 2 Remaining Time (`0x327` / `BMS_06_100ms_2`)**: Bytes `D1`–`D2` LE (minutes, e.g., `F5 00` = `245 min` → `EB 00` = `235 min`).
   * **DC Fast Charge Remaining Time (`0x25C` / `BMS_04_100ms_2`)**: Bytes `D3`–`D4` LE (minutes, e.g., `2D 00` = `45 min`).
   * **Level 1 (120V) Trickle Remaining Time (`0x328` / `BMS_06_100ms_3`)**: Bytes `D1`–`D2` LE (minutes, e.g., `2E 09` = `2350 min` → `D4 08` = `2260 min`).
   * > [!IMPORTANT]
     > E-GMP BMS **continuously broadcasts hypothetical estimates on all three IDs simultaneously** (rather than `0xFFFF` for inactive modes). Firmware and Home Assistant therefore gate each sensor against live `0x326` / `0x30B` (and OBC power `> 2.0 kW` for Level 2 vs 120V) so inactive modes report `0 min` while retaining the raw estimate in HA `estimated_minutes` attributes.
4. **Passive E-GMP BMS Pack Telemetry (No UDS `0x7EC` Polling Required)**:
   * **HV Pack Voltage (`0x237` Bytes `D6`–`D7` LE, mirrored on `0x338` `D6`–`D7`)**: factor `0.1 V` (observed `690.7 V` → `695.6 V` across 23% → 26% SoC, tracking inverter bus `0x10D`/`0x123` and OBC `0x258`).
   * **Cell Min / Max Voltage (`0x2FB` Bytes `D7` / `D8`, mirrored on `0x336` `D8` / `0x337` `D1`)**: factor `0.02 V` (observed `0xB3`/`0xB4` = `3.58 V`/`3.60 V` → `0xB5` = `3.62 V`; `delta_mv = (D8 - D7) * 20`). Bytes `D1`–`D3` carry AUTOSAR CRC16 + alive counter.
   * **HV Battery SoC & 12V Aux Rail (`0x2FC` / `BMS_02_100ms_2`)**: `D8 * 0.5%` (0.5% resolution, e.g. `0x33` = `25.5%`); `D7 * 0.1 V` (12V LDC/aux rail, e.g. `0x91` = `14.5 V`).
   * **HV Module Min / Max Temperatures (`0x152`)**: `D1` = Min temp (signed °C), `D2` = Max temp (signed °C) (observed `11 15` = `17 °C` min / `21 °C` max).
   * **EV Driving Range / Distance to Empty (`0x2B7` Bytes `D1`–`D2` LE)**: unsigned km (observed `5F 00` = `95 km` at 23% SoC → `6C 00` = `108 km` at 26% SoC).
   * **EV Trip & Accumulated Average Efficiency (`0x2FF`, M-CAN RX, AUTOSAR CRC16 + alive counter in `D1`–`D3`)**: Decoded directly from STD5W MICOM `FUN_0004b384` + `HEV.java` (`CID=0x88, MID=0x8C, func=2`) and `HKMC_TAppEV3` (`com.hkmc.daudio.app.ev3.data.a.t.hO()`):
     * `D4:0x03` (`AVG_FCL_DR_INFO_RESET`, sub-ID `0x15`): Current-trip ("Drive Info") average efficiency reset flag.
     * `D4:0x0C` (`DRIVE_INFO_DIGIT`, sub-ID `0x2F`): Decimal scaling for Drive Info (`1` → `raw * 1.0`, else `raw * 0.1`).
     * `D4:0xF0` + `D5:0x3F` (`AVG_FCL_DR_INFO`, sub-ID `0x16`): 10-bit Intel LE `(D4 >> 4) | ((D5 & 0x3F) << 4)` — **Current-trip ("Drive Info") average efficiency**.
     * `D5:0xC0` (`CLU_TERMAVGSYNC`, sub-ID `0x07`): Cluster accumulated/term average efficiency sync flag.
     * `D6:0x03` (`AVG_FCI_DIGIT`, sub-ID `0x2E`): Decimal scaling for Accumulated efficiency (`1` → `raw * 1.0`, else `raw * 0.1`).
     * `D6:0xFC` + `D7:0x0F` (`CLU_TERMAVGFCI`, sub-ID `0x08`): 10-bit Intel LE `(D6 >> 2) | ((D7 & 0x0F) << 6)` — **Accumulated / Since-Charge average efficiency**.
     * **Validation & Clamping**: `raw == 1023` (`0x3FF`) is invalid (`---`); `raw == 0` is empty/no-data; valid range is `1..999` (`1000..1022` clamped to `999`).
     * **Efficiency Unit (`0x226` / `CLU_02_100ms_1` Byte `D8:0x03`, `CLU_AVGFCU`, `HEV.SignalID = 5`)**: `0` = `km/kWh`, `1` = `kWh/100km`, `2` or `3` = `mi/kWh`. Values on `0x2FF` are already in the active cluster unit (`HKMC_TAppEV3` normalizes to `km/kWh` via `f`, `100.0 / f`, or `f * 1.609375`).
5. **Legacy Gen 2 Fallback IDs**: Pre-E-GMP vehicles used `0x594` (charging state), `0x595` (charge source), `0x597` (AC/DC remaining time), `0x5D6` (cell extremes), and `0x5D7` (module temps); none of these broadcast on Gen 3 E-GMP.

---

### 4.4 AC / DC Target Charge Limits (`0x4C5` / `Charge_Limit_Control`)

The Head Unit EV settings screen configures target state-of-charge limits (50% to 100% in 10% increments) on CAN ID **`0x4C5`**:
* **Factor**: $0.5$ (Encoding formula: $\text{Raw} = \text{Limit\%} \times 2$)
* **Byte 4 (`D5`)**: AC Target Charge Limit
* **Byte 5 (`D6`)**: DC Fast Charge Target Limit

| Limit Percentage | Encoded Value (Hex) | Encoded Value (Dec) |
| :---: | :---: | :---: |
| **50%** | `0x64` | 100 |
| **60%** | `0x78` | 120 |
| **70%** | `0x8C` | 140 |
| **80%** (Factory Recommended) | `0xA0` | 160 |
| **90%** | `0xB4` | 180 |
| **100%** | `0xC8` | 200 |

* **Example Payload (AC 80% / DC 100%)**: `00 00 00 00 A0 C8 00 00`
* **Example Payload (AC 100% / DC 80%)**: `00 00 00 00 C8 A0 00 00`

---

### 4.5 High Voltage Battery Module Extremes & Temperatures (`0x5D7` / `BMS`)

The BMS broadcasts pack thermal health across all battery cell modules on CAN ID **`0x5D7`** at 100 ms (DLC: 8):
* **Byte 0 (`D1`)**: `CR_Bms_BatMaxTemp_C` (Highest Battery Module Temperature)
* **Byte 1 (`D2`)**: `CR_Bms_BatMinTemp_C` (Lowest Battery Module Temperature)
* **Temperature Offset**: $-40^\circ\text{C}$
  $$\text{Temperature } (^\circ\text{C}) = \text{Raw Byte} - 40$$

| Temperature State | Raw Byte (Hex) | Raw Value (Dec) | Decoded Temp ($^\circ\text{C}$) | Decoded Temp ($^\circ\text{F}$) |
| :--- | :---: | :---: | :---: | :---: |
| **Severely Cold Battery** | `0x1E` | 30 | $-10^\circ\text{C}$ | $14^\circ\text{F}$ |
| **Cold Battery (Needs Preconditioning)** | `0x32` | 50 | $+10^\circ\text{C}$ | $50^\circ\text{F}$ |
| **Preconditioning Target Reached** | `0x3D` | 61 | $+21^\circ\text{C}$ | $70^\circ\text{F}$ |
| **Optimal Warm Battery** | `0x46` | 70 | $+30^\circ\text{C}$ | $86^\circ\text{F}$ |
| **High Battery Warning** | `0x55` | 85 | $+45^\circ\text{C}$ | $113^\circ\text{F}$ |

* **Example Payload (Cold Pack: Min 10°C, Max 12°C)**: `34 32 00 00 00 00 00 00`
* **Example Payload (Conditioned Pack: Min 21°C, Max 23°C)**: `3F 3D 00 00 00 00 00 00`

---

### 4.6 Vehicle-to-Load (V2L) Minimum Discharge Threshold (`0x0C7` / `0x151`)

Controls the minimum traction battery state-of-charge percentage reserved before the Vehicle-to-Load bidirectional 120V/240V inverter automatically cuts off:
* **Command ID (`0x0C7`)**:
  * Byte 1 (`D2`): Scaled percentage value (`raw = percent * 2`):
    * `20%`: `0x28`
    * `30%`: `0x3C`
    * `40%`: `0x50`
    * `50%`: `0x64`
    * `60%`: `0x78`
    * `70%`: `0x8C`
    * `80%`: `0xA0`
  * **Transmission Protocol**: Send 3 repeats of the target command byte at 20ms intervals followed by 3 repeats of `0xFF` latch frame.
* **Telemetry State (`0x151`)**:
  * Byte 6 (`D7`): Active V2L cutoff limit percentage matching command scale (`0x28`=20%, `0x3C`=30%, `0x50`=40%, `0x64`=50%, `0x78`=60%, `0x8C`=70%, `0xA0`=80%).


## 5. HVAC, Remote Climate Control & DATC

### 5.1 Remote Climate Activation via Dual-Bus M-CAN + I-CAN (`0x39B` TMU + `0x4F1`/`0x4A2`/`0x0C7`/`0x4DD`)

Remote climate start and stop require **I-CAN (Infotainment CAN, Classic 500 kbps)** for the Telematics Unit (`TMU_01_200ms`, CAN ID **`0x39B`**) session announce, heartbeat, and stop telegram, paired with **M-CAN** for the Head Unit session/command burst (`0x4F1`, `0x4A2`, `0x0C7`, `0x4DD`). Single-bus M-CAN harnesses cannot start or stop remote climate.

```
[CAN Do / HA] ───(0x39B @ 5Hz on I-CAN)────────────────► [CGW / TMU]  (Session Announce, Heartbeat & Stop Telegram)
              ───(0x4F1/0x4A2/0x0C7/0x4DD on M-CAN)────► [ICU / DATC] (Wake, Request/Apply, Opcode & HU State)
              ◄──(0x2AD BMS/Climate State)─────────────  [BMS / VCU]  (04 01 = Climate ON, 00 02 = Climate OFF)
              ◄──(0x380 DATC Setpoints / 0x037 HV)─────  [DATC / VCU] (HV Engaged & Applied Setpoints)
```

> [!NOTE]
> Earlier reverse engineering notes occasionally confused CAN ID `0x520` with climate control. In verified E-GMP firmware, **`0x520`** is `AMP_HU_PE_01` (External Audio Amplifier DSP master volume and tone). The authentic telematics frame is strictly **`0x39B`** on **I-CAN**.

#### Frame Specification: `0x39B` (DLC: 8, Periodic: 200 ms / 5 Hz, Bus: I-CAN)

| Byte Index | 1-Based (Catalog) | Bit(s) | Signal Name | Description / Scaling |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | All | Session & Mode | **`0x00`** = Session open before apply (`t < 29`), **`0x50`** = Running heartbeat (`t >= 29`, and pre-stop `t < 26`), **`0x40`** = Stop strobe / closing (`t >= 26`) |
| `1` | `D2` | All | `CF_Tmu_TempSet` | Target temp code: $\text{raw} = 2T_c - 28$ (`14.0°C` = `0x00`, `17.0°C` = `0x06`, `22.0°C` = `0x10`, `25.0°C` = `0x16`, `32.0°C` = `0x24`) |
| `2` | `D3` | All | Reserved | `0x00` |
| `3` | `D4` | Bits 2–5 | `CF_Tmu_AliveCnt1` | 4-bit rolling counter shifted left by 2: `(cnt & 0x0F) << 2` (`0x00, 0x04, ..., 0x3C`) |
| `4` | `D5` | All | Reserved | `0x00` |
| `5` | `D6` | All | Command Class | **`0x03`** = Climate command (held throughout START and STOP session windows); **`0x01`** = Lock/Unlock; **`0x00`** = Post-session steady heartbeat |
| `6` | `D7` | All | Command Phase | **`0x10`** = Active command / session window; **`0x14`** = Stop apply strobe (2 frames at `t = 28, 33`); **`0x00`** = Post-session steady heartbeat |
| `7` | `D8` | All | Reserved | `0x00` |

#### Dual-Bus Start & Stop Lifecycle (40 ms base tick, ~8.32 s sequence):
1. **Sleeping Car Pre-Wake (when no M-CAN `0x4F1` seen within 2 s)**: 3.0 s of `0x4F1` `00 C0 ...` on M-CAN, then 3x `0x4A2` `00 00 F3 43 ...` (opening `0x39B` `00 [sp] 00 00 00 03 10 00` on I-CAN at `since == 0`), then 3x `0x4F1` `00 D0 ...` + `0x4A2` `00 00 F3 C3 ...`. Awake cars skip this preamble.
2. **Start Sequence**:
   - **M-CAN**: 3x `0x4F1` `00 D0 ...` (1 Hz keepalive), 5 Hz `0x4DD` (`00 00 00 00 08 00 00 00`), at +1.04 s (`t = 26..28`) 3x `0x4A2` request (`D5[7:4]`=driver seat, `D5[3:0]`=passenger seat, `D6[7:4]`=rear-left seat, `D6[3:0]`=rear-right seat; `0`=unchanged, `2`=off, `3/4/5`=cool L/M/H, `6/7/8`=heat L/M/H) -> (`t = 29..31`) 3x `0x4A2` apply (`D5=0xFF`, `D6=0xFF`) + 3x `0x0C7` `00 00 00 01 ...` -> (`t = 32..34`) 3x `0x0C7` `00 00 00 00 ...`, closing at `t = 205..207` (~8.2 s) with 3x `0x4F1` `00 C0 ...`.
   - **I-CAN**: 5 Hz `0x39B` (`phase == 3`) with `class = 0x03`, `phase = 0x10` for the entire session window: `00 [sp] 00 [cnt] 00 03 10 00` (`t < 29`, 6 frames) -> `50 [sp] 00 [cnt] 00 03 10 00` (`t >= 29`, 35 frames).
3. **Stop Sequence (I-CAN Stop Strobe, no `0x4A2` / `0x0C7`)**:
   - **I-CAN**: 5 Hz `0x39B` (`phase == 3`): `50 [sp] 00 [cnt] 00 03 10 00` (`t < 26`, 5 pre-stop frames) -> `40 [sp] 00 [cnt] 00 03 14 00` (`26 <= t <= 35`, 2-frame stop strobe at `t = 28, 33`) -> `40 [sp] 00 [cnt] 00 03 10 00` (`t > 35`, 34-frame cooldown).
   - **M-CAN**: 3x `0x4F1` `00 D0 ...` (1 Hz keepalive) + 5 Hz `0x4DD` (`00 00 00 00 08 00 00 00`) + closing 3x `0x4F1` `00 C0 ...`.
4. **Feedback & Auto-Retry**: Monitors `0x2AD` bytes `0..1` (`04 01` = ON, `00 02` = OFF) and retries once if the car contradicts the requested state (re-evaluating `0x4F1` awake status before retrying).

---

### 5.2 Live Remote Climate Telemetry & Execution State

The vehicle confirms active remote climate operation across multiple independent ECUs:

| CAN ID | Frame / ECU | Byte (1-Based) | Mask / Bits | Signal Name | Meaning / Active Value |
| :---: | :---: | :---: | :---: | :--- | :--- |
| **`0x384`** | `DATC_07_200ms` | Byte `D4` | `0x0F` | `CF_Datc_BlowerSpeed` | Live-confirmed 5 Hz blower fan speed (`0x00` = Off, `0x02`–`0x09` = Speeds 1–8; `D1` is CRC) |
| **`0x02AD`**| `VCU_04_100ms_3`| Byte `D1` | Bits 2–3 | `CF_Vcu_AirconAct` | **`> 0`** = High-voltage A/C compressor / PTC heater running |
| **`0x02AE`**| `VCU_04_100ms_4`| Byte `D5` | Bits 6–7 | `CF_Vcu_HvContactStat` | **`> 0`** = High-voltage battery main contactors closed |
| **`0x5F5`** | `DATC1` | Byte `D2` | `0xFF` | `CR_Datc_DrTargetTempC`| Driver Displayed Target Temp in $0.5^\circ\text{C}$ steps |
| **`0x5F5`** | `DATC1` | Byte `D3` | `0xFF` | `CR_Datc_DrTargetTempF`| Driver Displayed Target Temp in $^\circ\text{F}$ integer (`0x44` = 68°F, `0x48` = 72°F) |
| **`0x31B`** | `HVAC` | Byte `D4` | `0x0F` | `CF_Datc_BlowerFan` | 1 Hz blower fan speed status (`0x00` = Off, `0x02`–`0x09` = Speeds 1–8) |
| **`0x31C`** | `DATC_31_1000ms_2` | Byte `D1` | `0xFF` | `CR_Datc_OutTempC` | Ambient outdoor temperature ($\text{Temp\_C} = (\text{raw} \times 0.5) - 41$, valid `0x02`–`0xCA`; fallback `0x227` bits 51–58 `CLU_OutTempF` / `0x226` `D4` `CLU_OutTempC` which is `0xFF` on US °F vehicles) |

---

### 5.3 Direct Head Unit Setpoint Commands (`0x4A0` / `HU_DATC_E_01`)

While the vehicle is awake or driving, touchscreen target temperature adjustments and Passenger Zone Sync commands are transmitted from the Head Unit MICOM over **CAN ID `0x4A0` (`HU_DATC_E_01`)**.

* **CAN ID**: `0x4A0` (Standard 11-bit ID `1184` dec)
* **Bus**: M-CAN
* **DLC**: 8 bytes
* **Transmission Pattern**: 3 repeats of the active setpoint frame @ 20 ms interval, followed by 3 repeats of `0xFF` idle release on the active byte.

#### Signal Layout:

| Byte Index | 1-Based | Mask | Signal Name | Valid Values & Scaling |
| :---: | :---: | :---: | :--- | :--- |
| `1` | `D2` | `0xFF` | `CF_Hu_DrTargetTemp` | Driver cabin target temp code (`0x06` to `0x1A`):<br>$\text{raw} = \text{Temp\_F} - 56$ (or $0.5^\circ\text{C}$ steps from 17.0°C)<br>`0xFF`: Idle / No Change |
| `3` | `D4` | `0xFF` | `CF_Hu_DualSyncSet` | `0x0B`: **Sync Active** (Passenger setpoint follows Driver)<br>`0x07`: **Dual Split / Sync Off** (Independent passenger zone) |
| `7` | `D8` | `0xFF` | `CF_Hu_AstTargetTemp`| Passenger cabin target temp code (`0x06` to `0x1A`):<br>$\text{raw} = \text{Temp\_F} - 56$<br>`0xFF`: Idle / No Change |

#### Temperature Encoding Table:

| Target Temperature | Raw Code (`D2` Driver / `D8` Passenger) | Step 1 Active Burst (3x @ 20 ms) | Step 2 Idle Release (3x @ 20 ms) |
| :---: | :---: | :--- | :--- |
| **62°F** ($17.0^\circ\text{C}$) | `0x06` | `00 06 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |
| **68°F** ($20.0^\circ\text{C}$) | `0x0C` | `00 0C 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |
| **70°F** ($21.0^\circ\text{C}$) | `0x0E` | `00 0E 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |
| **72°F** ($22.0^\circ\text{C}$) | `0x10` | `00 10 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |
| **74°F** ($23.5^\circ\text{C}$) | `0x12` | `00 12 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |
| **76°F** ($24.5^\circ\text{C}$) | `0x14` | `00 14 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |
| **82°F** ($27.5^\circ\text{C}$) | `0x1A` | `00 1A 00 00 00 00 00 00` | `00 FF 00 00 00 00 00 00` |

#### Passenger Zone Sync Payloads:
* **Sync Passenger to Driver**: `00 00 00 0B 00 00 00 00` (Byte `D4` = `0x0B`)
* **Split Independent Dual Zone**: `00 00 00 07 00 00 00 00` (Byte `D4` = `0x07`)
* **Simultaneous Dual Cabin 72°F**: `00 10 00 0B 00 00 00 10` (Sets driver `D2` and passenger `D8` concurrently)

---


### 5.4 Live-Verified HVAC Controls & DATC Telemetry (`0x49F`, `0x41D`, `0x4A0`, `0x4A1` → `0x380`–`0x384`, `0x3B0`, `0x3B1`)

All `0x49F` and `0x41D` TX frames are all-`0xFF` idle (3× active @ 30–40 ms + 3× `FF FF FF FF FF FF FF FF` release).

| Control | TX CAN ID & Active Byte | Live-Verified RX State | Notes |
| :--- | :--- | :--- | :--- |
| **Driver / Pass Target Temp** | `0x4A0` `D2`/`D8` (`raw = °F - 56`, `0x06..0x1A`); step `0x49F D1` (`0x7F` Drv+, `0xBF` Drv-, `0xDF` Pass+, `0xEF` Pass-) | **`0x380 D4/D5`** (Driver °C/°F) & **`D6/D7`** (Pass °C/°F) | `0x380 D1–D3` are CRC16 + alive counter (`0x0F` = 71 °F) |
| **A/C Toggle** (`climate_ac_toggle`) | `0x49F D6`: `0x7F` On / `0x3F` Off | **`0x382 D7 & 0x03`**: `0x01` On / `0x00` Off | |
| **Auto Mode + 3-Level Step** (`climate_auto_mode`) | `0x49F D5`: `0x7F` (On & cycles Low→Med→High) | **`0x384 D8 & 0x0F`**: `0x01` Off, `0x02` Low, `0x03` Med, `0x04` High (`0x382 D6 & 0x0C`: `0x04` On / `0x00` Off) | |
| **Heat Toggle** (`climate_heat_toggle`) | `0x41D D5`: `0xF7` On / `0xF3` Off | **`0x384 D5 & 0x03`**: `0x01` On / `0x00` Off | |
| **Sync Toggle** (`climate_sync_toggle`) | `0x4A0 D4`: `0x0B` On / `0x07` Off (rel `0xFF`) | **`0x383 D4 & 0x30`**: `0x10` On / `0x00` Off | |
| **Air Recirculation** (`climate_recirc_on`) | `0x49F D5`: `0xF7` Recirc / `0xF3` Fresh | **`0x384 D8 & 0x30`**: `0x10` Recirc / `0x20` Fresh (also `0x382 D7 & 0x0C`: `0x04` / `0x08`) | Replaces non-changing `0x31B D5 & 0x40` |
| **Front Windshield Defrost** (`climate_front_defrost`) | `0x49F D6`: `0xF7` On / `0xF3` Off | **`0x383 D5 & 0x18`**: `0x08` On / `0x00` Off (airflow mode `0x382 D4 & 0x0F = 0x05`) | |
| **Climate Power** (`climate_power`) | `0x49F D5`: `0xDF` Off / `0x7F` Wake (Auto) | **`0x383 D5 & 0x07`**: `0x01` On / `0x02` Off (blower `0x384 D4 & 0x0F = 0x00`) | |
| **Smart Ventilation** (`climate_smart_ventilation`) | `0x49F D7`: `0xF7` On / `0xF3` Off | **`0x3B0 D4 & 0x0C`**: `0x04` On / `0x00` Off | |
| **Auto Defog** (`climate_auto_defrost`) | `0x49F D7`: `0xFD` On / `0xFC` Off | **`0x383 D6 & 0x0C`**: **`0x00` On / `0x04` Off** | **Inverted RX** on Gen 3 (`DatcBypassStatus.java`) |
| **Driver-Only Zone** (`climate_driver_only_toggle`) | `0x41D D5`: `0xFD` On / `0xFC` Off | **`0x384 D5 & 0x30`**: `0x10` On / `0x00` Off | Replaces `0x465` (0 frames on EV6) |
| **Airflow Direction** (`climate_airflow_direction`) | `0x49F D4`: `0x1F` Face, `0x2F` Face+Floor, `0x3F` Floor, `0x4F` Floor+Defrost (`D5=0x7F` Auto, `D6=0xF7` Defrost, `D5=0xDF` Off) | **`0x382 D4 & 0x0F`**: `0x00` Off, `0x01` Face, `0x02` Face+Floor, `0x03` Floor, `0x04` Floor+Defrost, `0x05` Defrost, `0x08` Auto | Replaces non-changing `0x31B D4 & 0xF0` |
| **Direct Blower Speed & Step** (`climate_blower_speed_direct` / `climate_blower_step`) | `0x49F D2[7:4]`: `0x0F` Off, `0x2F..0x9F` Speeds 1–8; `0x49F D8`: `0xF7` +1 / `0xFB` -1 | **`0x384 D4 & 0x0F`**: `0x00` Off, `0x02..0x09` Speeds 1–8, `0x0A` Auto | |
| **After-Blow USM** (`climate_after_blow`) | `0x41D D1`: `0xFE` On / `0xFD` Off | **`0x3B1 D7 & 0x30`**: `0x20` On / `0x10` Off | |
| **Rear Defogger & Heated Mirrors** (`climate_rear_defrost`) | `0x4A1 D2[7:6]`: `0x7F` On / `0x3F` Off | **`0x414 D8 & 0x03`**: `0x01` On / `0x00` Off | |

---

## 6. Seats & Steering Wheel Comfort

### 6.1 Individual Seat Ventilation & Heating (`0x4A2` TX → `0x496` / `0x475` / `0x438` / `0x453` M-CAN RX)
* **TX CAN ID**: `0x4A2` (Bus 0 M-CAN; post-pulse idle `00 03 FF F3 FF FF FF 00` — always preserve `D2=0x03`, `D3=0xFF`, `D4=0xF3`, `D7=0xFF` and `0xF` in untouched seat nibbles):
  * `D5` High Nibble (`0xF0`): Driver Seat | `D5` Low Nibble (`0x0F`): Front Passenger Seat
  * `D6` High Nibble (`0xF0`): Rear Left Seat | `D6` Low Nibble (`0x0F`): Rear Right Seat (`FUN_0006ad34`)
  * Nibble Values: `0x2` = Off, `0x3`/`0x4`/`0x5` = Cool Low/Med/High, `0x6`/`0x7`/`0x8` = Heat Low/Med/High, `0xF` = Idle / No Change
* **RX Telemetry (Bus 0 M-CAN, `DLC=1`, `BODY case 5`)**:
  * **`0x496`** (Driver), **`0x475`** (Front Passenger on M-CAN — note `0x49C` `FR_SHVU_02_00ms` is **I-CAN Bus 1 only**!), **`0x438`** (Rear Left), **`0x453`** (Rear Right).
  * Exact state mask for all 4 seats: **`D1 & 0x78`** (`(B0 >> 3) & 0xF`, masking out trim option bits `D1 & 0x07` so both ventilated `0x06` and heated-only `0x01` trims decode identically):
    * `0x10` = Off, `0x18` = Low Cool, `0x20` = Medium Cool, `0x28` = High Cool, `0x30` = Low Heat, `0x40` = High Heat, `0x48` = Medium Heat.

### 6.2 `0x4F2` Clarification (`All_HU_CLU_PE_05`, NOT Comfort Profiles)
Firmware disassembly (`FUN_0004dd7e case 0x11` + `UNIClusterProtocol`) proves **`0x4F2`** is **`All_HU_CLU_PE_05`** (Cluster Language `D1`, Welcome/Navi flags `D3`, EV Support `D6:0x03`, and 10-bit HU auto-brightness backlight PWM `0..1000` on `D7:0xC0 + D8:0xFF`), **not** seat/wheel comfort profiles. Seat/wheel/defog comfort profiles (`ALL_HU_GW_E_02`) live on **`0x4A2`**. Likewise, `0x4A2 D1` has zero callers in EV6 MICOM (no HU IMS seat memory recall TX), while **IMS RX status** is broadcast on M-CAN **`0x4CB`** (`PSM_01_00ms`), `0x386 D2:0x03`, and `0x2A6 D1:0x07`.

### 6.3 Heated Steering Wheel Control (`0x4A1`) & Telemetry (`0x418` / `0x559`)
* **TX Command (`0x4A1`, M-CAN / Bus 0)** — Live-confirmed on 2023 Kia EV6 (`0x4A2` has no effect):
  * Byte 1 (`D2`) bits `[5:4]` (mask `0x30`, idle `0xFF`), send **3× command @ 40 ms** followed by **3× idle (`FF FF FF FF FF FF FF FF`)**:
    * **On** (raw `1`, `D2 = 0xDF`): `FF DF FF FF FF FF FF FF`
    * **Off** (raw `0`, `D2 = 0xCF`): `FF CF FF FF FF FF FF FF`
    * *(1-stage only: raw `2` / `D2 = 0xEF` has no effect)*
* **RX Telemetry (`0x418`, Bus 0 & Bus 1)**:
  * Byte 1 (`D2`) bits `[3:2]` (`mask = 0x0C`): `0x00` = Off (e.g. `D2 = 0x10`, `0x30`), `0x04` = On (e.g. `D2 = 0x24`).
  * `D1` is CRC and `D2[7:4]` increments on state transitions, so matching must mask `D2 & 0x0C`.
* **Legacy / CGW4 Telemetry (`0x559`)**:
  * Byte 0 (`D1`), Bit 4 (`mask = 0x10`): `0` = Off, `1` = Heated Steering Wheel Active.

### 6.4 Rear Defogger & Mirror Heaters Control (`0x4A1`) & Telemetry (`0x414` / `0x541`)
* **TX Command (`0x4A1`, M-CAN / Bus 0)** — Live-confirmed on 2023 Kia EV6 (`0x4A2` has no effect):
  * Byte 1 (`D2`) bits `[7:6]` (mask `0xC0`, idle `0xFF`), send **3× command @ 40 ms** followed by **3× idle (`FF FF FF FF FF FF FF FF`)**:
    * **On** (raw `1`, `D2 = 0x7F`): `FF 7F FF FF FF FF FF FF`
    * **Off** (raw `0`, `D2 = 0x3F`): `FF 3F FF FF FF FF FF FF`
* **RX Telemetry (`0x414`, Bus 0 & Bus 1 — MICOM `rx[310]` `C_DefoggerRly`)**:
  * Byte 7 (`D8`) bits `[1:0]` (`mask = 0x03`): `0x00` = Off (e.g. `78 c0 00 00 2c 00 00 00`), `0x01` = On (e.g. `6d b0 00 00 2c 00 00 01`).
  * `D1` is CRC and `D2[7:4]` increments on state transitions, so matching must mask `D8 & 0x03`.
* **Legacy / CGW1 Telemetry (`0x541`, not present on Kia EV6)**:
  * Byte 4 (`D5`), Bit 4 (`mask = 0x10`): `0` = Off, `1` = Rear Defogger / Heated Side Mirrors Active.

---

## 7. Doors, Access & Power Tailgate

Access, closure monitoring, and power tailgate automation in the E-GMP architecture coordinate across several Electronic Control Units bridged via the Central Gateway:
* **Body Control Module (BCM / IPM)**: Broadcasts low-level door latch switches, frunk/hood latches, trunk switches, and lock actuator positions on CAN IDs **`0x411`** and **`0x414`** at 100 ms.
* **Central Gateway (CGW1 / `0x541` & CGW2 / `0x553`)**: Broadcasts consolidated door switches, rear defogger, smart key driver profiles, and proximity handshakes at 100 ms.
* **Power Tailgate Module (PTGM / `0x3A6`)**: Controls the electronic spindle motors, pinch sensors, and power latch for the rear liftgate.
* **Head Unit Actuator Injection (`0x4A2` / `ALL_HU_CNTL_E_01`)**: Transmits physical multi-step door lock/unlock pulses from the cockpit touchscreen.
* **Telematics Modem Units (`TMU1` / `0x587` & `TMU2` / `0x588`)**: Ingests remote wireless cellular commands for door locks, hazard/horn triggers, and tailgate movement.

---

### 7.1 Cabin Door Latches, Hood & Trunk Telemetry (`0x411` / `0x414` / `0x541`)

Cabin doors, front hood (frunk), and rear liftgate latch sensors are monitored for display on the instrument cluster and infotainment screens, as well as providing safety interlocks for remote climate and drive-away readiness.

#### A. Low-Level Body Status Frame (`0x411` / `Body_Status_1041`)
Broadcast periodically at 100 ms (10 Hz). DLC = 8 bytes. Transmitting node: **BCM / IPM**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | [0] | `0x01` | `CF_Bcm_DrvDoorSw` | Driver Door: `0` = Closed, `1` = Open / Ajar |
| `4` | `D5` | [2] | `0x04` | `CF_Bcm_PassDoorSw` | Passenger Door: `0` = Closed, `1` = Open / Ajar |
| `5` | `D6` | [4] | `0x10` | `CF_Bcm_HoodSw` | Front Hood / Frunk Latch: `0` = Latched, `1` = Open / Ajar |
| `6` | `D7` | [4] | `0x10` | `CF_Bcm_RLDoorSw` | Rear-Left Door: `0` = Closed, `1` = Open / Ajar |
| `7` | `D8` | [0] | `0x01` | `CF_Bcm_RRDoorSw` | Rear-Right Door: `0` = Closed, `1` = Open / Ajar |

#### B. Trunk / Tailgate Latch Status (`0x414` / `Body_Status_Trunk`)
Broadcast periodically at 100 ms (10 Hz). DLC = 8 bytes. Transmitting node: **BCM / IPM**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | [0] | `0x01` | `CF_Bcm_TrunkSw` | Trunk / Tailgate Latch: `0` = Closed & Latched, `1` = Open / Ajar |
| `3` | `D4` | [1] | `0x02` | `CF_Bcm_TrunkPawl`| Trunk Safety Secondary Pawl: `0` = Latched, `1` = Released |
| `7` | `D8` | [1:0] | `0x03` | `C_DefoggerRly` | Rear Defroster & Heated Side Mirrors: `0x00` = Off, `0x01` = On (CRC in `D1`, counter in `D2[7:4]`) |

#### C. Central Gateway Consolidated Frame (`0x541` / `CGW1`)
Broadcast periodically at 100 ms (10 Hz). DLC = 8 bytes. Transmitting node: **Central Gateway (CGW)**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `1` | `D2` | [1:0] | `0x03` | `CF_Gway_DrvDoorSw` | Driver Door Switch: `0x00` = Closed, `0x01` = Open / Ajar |
| `1` | `D2` | [2] | `0x04` | `CF_Gway_RLDoorSw` | Rear-Left Door Switch: `0` = Closed, `1` = Open |
| `4` | `D5` | [2] | `0x04` | `CF_Gway_RRDoorSw` | Rear-Right Door Switch: `0` = Closed, `1` = Open |
| `4` | `D5` | [3] | `0x08` | `CF_Gway_PassDoorSw` | Passenger Door Switch: `0` = Closed, `1` = Open |
| `4` | `D5` | [4] | `0x10` | `CF_Gway_DefoggerSw` | Rear Defogger & Heated Side Mirrors: `0` = Off, `1` = Active |
| `7` | `D8` | [1] | `0x02` | `CF_Gway_SunroofSw` | Panoramic Sunroof Glass: `0` = Closed, `1` = Open / Vent |

---

### 7.2 Central Door Locking Actuation & Telemetry (`0x411` / `0x4A2` / `0x587`)

Central door locks are locked/unlocked via either the cockpit touchscreen actuator injection (`0x4A2`), telematics remote commands (`0x587`), or physical door handles/fob.

#### A. Lock State Telemetry (`0x411`)
* Ingested from CAN ID `0x411` Byte 2 (`D3`):
  * **All Doors Unlocked**: `D3 & 0x40 == 0x40`
  * **All Doors Locked**: `D3 & 0x40 == 0x00`

#### B. Touchscreen Actuator Pulse Injection (`0x4A2` / `ALL_HU_CNTL_E_01`)
The cockpit touchscreen injects a progressive 4-step frame sequence to command door lock actuators:
* **Unlock Doors Sequence**:
  1. `[00 00 FF 43 FF FF C0 00]` (4 repeats @ 25 ms)
  2. `[00 00 FF C3 FF FF C0 00]` (4 repeats @ 25 ms)
  3. `[00 00 FF C3 FF FF D0 00]` (4 repeats @ 25 ms)
  4. `[00 00 FF C3 FF FF F0 00]` (2 repeats @ 25 ms)
* **Lock Doors Sequence**:
  1. `[00 00 FF 73 FF FF FF 00]` (4 repeats @ 25 ms)
  2. `[00 00 FF F3 FF FF 7F 00]` (4 repeats @ 25 ms)
  3. `[00 00 FF F3 FF FF FF 00]` (3 repeats @ 25 ms)

#### C. Telematics Remote Lock Commands (`0x587` / `TMU1_0x587`)
* Injected by telematics modem or edge gateway on CAN ID `0x587`:
  * **Lock Doors**: `[01 00 00 00 00 00 00 00]`
  * **Unlock Doors**: `[02 00 00 00 00 00 00 00]`
  * **Flash Hazards & Honk Horn Alert**: `[00 01 00 00 00 00 00 00]`

#### Live-Verified Hazard Lights Control (`0x4D8` TX → `0x413` RX, Bus 0)
Replaces non-existent legacy `0x587` (confirmed live on 2023 Kia EV6 GT-Line US). Preserve idle payload `41 10 F0 F0 40 F2 FE 3C` and modify `D6[5:4]` (`HazardFromHUSVM`); send **3× command @ 40 ms** + **3× idle `0xF2`**:

| Action | `0x4D8` TX Payload (`D6`) | Behavior |
| :--- | :--- | :--- |
| **Hazard ON / Flash** | `41 10 F0 F0 40 D2 FE 3C` (`D6[5:4]=1`) | Triggers a 2-flash hazard pulse (repeating `< 1s` holds flashing since HU broadcasts `0xF2` at 1 Hz) |
| **Hazard OFF** | `41 10 F0 F0 40 C2 FE 3C` (`D6[5:4]=0`) | Cleanly cancels hazard state |
| **Idle** | `41 10 F0 F0 40 F2 FE 3C` (`D6[5:4]=3`) | Normal head-unit idle |

**RX State (`0x413`, 1-indexed `D1..D8`):**
* `D1` = CRC, `D2[7:4]` = rolling counter
* **`D2 & 0x0F`**: `0x05` = Hazard Active, `0x00` = Inactive
* **`D3`**: `0x50` = Both L+R Lamps Lit (`34 75 50 41 00 00 00 00`), `0x00` = Lamps Dark (`d9 85 00 41 00 00 00 00`)

---

### 7.3 Power Tailgate Module (PTGM) State Machine & Remote Actuation (`0x3A6` / `0x4A1` / `0x414`)

Vehicles equipped with an electric power liftgate communicate via the dedicated Power Tailgate Module (PTGM).

#### A. Live-Confirmed PTGM Status & Motion Telemetry (`0x3A6` / `PTGM_01_200ms`, Bus 0)
Broadcast periodically at 200 ms (5 Hz). DLC = 8 bytes. Transmitting node: **PTGM**.

| State | `0x3A6` `D5` | `D5 & 0x78` (`PTGOpnClsState`) | Observed Payload | Notes |
| :--- | :---: | :---: | :--- | :--- |
| **Closed** | **`0x0C`** | `0x08` (`1`) | `5d 61 42 10 0c 10 00 06` | `0x414 D3 = 0x00` (mask `0x10`) |
| **Opening** | **`0x4C`** | `0x48` (`9`) | `dd 21 41 10 4c 10 00 06` | Active upward motion |
| **Fully Open** | **`0x34`** | `0x30` (`6`) | `32 81 40 10 34 10 00 06` | `0x414 D3 = 0x10` (mask `0x10`) |
| **Closing** | **`0x44`** | `0x40` (`8`) | `70 91 40 10 44 10 00 06` | ~4.6 s (`D3` toggles `0x40`/`0x41` with chime) |
| **Latching / Cinching** | **`0x14`** | `0x10` (`2`) | `07 41 40 10 14 10 00 06` | ~1.6 s soft-close pull-in right before `0x0C` |

#### B. Head Unit M-CAN Tailgate Command (`0x4A1`, Bus 0)
Send **3× active frame @ 40 ms** followed by **3× idle (`FF FF FF FF FF FF FF FF`) @ 40 ms**:

| Action | `D2[1:0]` Raw | Payload (`0x4A1`) | Live Result (2023 Kia EV6 US) |
| :--- | :---: | :---: | :--- |
| **Open Tailgate** | `1` (`0xFD`) | `FF FD FF FF FF FF FF FF` | **Works** (`0x3A6 D5`: `0x0C → 0x4C → 0x34`; `0x414 D3`: `0x00 → 0x10`) |
| **Close Tailgate** | `0` (`0xFC`) | `FF FC FF FF FF FF FF FF` | Firmware voice-app value; **ignored by US EV6 PTGM** (US safety interlock; `0xFE` also ignored) |

---

### 7.4 Smart Key Fob Proximity & Driver Recognition (`0x553` / `CGW2`)

Broadcast periodically at 100 ms (10 Hz). DLC = 8 bytes. Transmitting node: **Smart Key Unit (SMK) / Central Gateway**.
Registered in the Mobis Head Unit MICOM firmware descriptor table at offset `0x029A50`.

#### Payload Layout

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `6` | `D7` | [2:0] | `0x07` | `CF_Gway_SMKFobID` | Active Key Fob / Driver Profile Identifier:<br>`0x00`: No Key Detected / Out of Range<br>`0x01`: Driver 1 (Key Fob 1)<br>`0x02`: Driver 2 (Key Fob 2)<br>`0x03`: Smartphone NFC / UWB Digital Key<br>`0x04`: Valet Key / Card Key |
| `7` | `D8` | [0] | `0x01` | `CF_Gway_SMKApproach` | Proximity Welcome Handshake:<br>`0`: Key not in exterior welcome perimeter<br>`1`: Key detected in proximity zone ($\le 1.5	ext{ m}$) |

---

### 7.5 Welcome Mirrors & Smart Hands-Free Proximity Trunk (`0x410` / `CGW_USM1`)

Vehicle user settings for welcome accessories and hands-free automatic trunk opening are supervised by the Central Gateway on CAN ID **`0x410`**:

| Signal Name | 1-Based Byte (`can-do`) | Bitmask | Description & Functional Options |
| :--- | :---: | :---: | :--- |
| `CF_Gway_WlightRValue` | `D3` | `0x03` | Welcome Mirror Unfold & Approach Light:<br>`0x00`: Feature Disabled / Off<br>`0x02`: Welcome Unfold On Approach (unfolds mirrors when fob within 1.5 m) |
| `CF_Gway_HfreeTrunkRValue` | `D5` | `0x07` | Smart Proximity Hands-Free Trunk:<br>`0x00`: Feature Disabled / Off<br>`0x07`: Smart Proximity Trunk Active (automatically opens if standing near tailgate for 3s) |

---

### 7.6 Seatbelt Buckles, Seat Occupancy & Rear Occupant Alert (`0x411` / `0x412` / `0x418` / `0x48B` / `0x20B` / `0x4F1`)

E-GMP seatbelt buckle switches and seat occupancy telemetry originate from the **Integrated Central Control Unit (`ICU`)**, **Occupant Detection System (`ODS`)**, and **Airbag Control Unit (`ACU`)**, verified against `CanGEN3CsmEv.java`, `CanCsm.java`, EV6 MICOM RX/TX master tables, and 58 live 2023 US Kia EV6 CAN captures.

#### A. All 5 Seatbelt Buckles & ICU Passenger Occupancy (`0x411` / `ICU_02_200ms`)
Broadcast on **Bus 0 M-CAN** & **Bus 1 C-CAN** (DLC = 8 bytes).

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Decoded Values & Empirical EV6 Notes |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `4` | `D5` | `[5:4]` | `0x30` | `PAS_Seat_Belt` | **Passenger Seatbelt** *(live-confirmed)*: `0x00`=Unbuckled, `0x10`=Buckled (`1`), `2/3`=Err/Inv. Defaults to `0x10` when IGN/ACU is off. |
| `5` | `D6` | `[3:2]` | `0x0C` | `DRV_Seat_Belt` | **Driver Seatbelt** *(live-confirmed)*: `0x00`=Unbuckled, `0x04`=Buckled (`1`), `2/3`=Err/Inv. Defaults to `0x04` when IGN/ACU is off. |
| `5` | `D6` | `[7:6]` | `0xC0` | `Warn_PassStOccSta` | **Passenger Seat Occupancy (ICU SBR)**: `0x00`=Unoccupied, `0x40`=Occupied (`1`). Remains `0x00` on US EV6 (which uses ODS `0x48B` instead). |
| `6` | `D7` | `[7:6]` | `0xC0` | `C_RLSeatBeltSw` / `Warn_RrLftStBltSwSta` | **Rear Left Seatbelt**: `0x00`=Unbuckled, `0x40`=Buckled (`1`), `2/3`=Err/Inv. Pending live unbuckled transition verification (captured EV6 logs had rear child seats buckled, showing `D7=0x44`). |
| `6` | `D7` | `[3:2]` | `0x0C` | `C_RCSeatBeltSw` / `Warn_RrCtrStBltSwSta` | **Rear Center Seatbelt**: `0x00`=Unbuckled, `0x04`=Buckled (`1`), `2/3`=Err/Inv. Pending live unbuckled transition verification (captured EV6 logs showed `D7=0x44`). |
| `7` | `D8` | `[3:2]` | `0x0C` | `C_RRSeatBeltSw` / `Warn_RrRtStBltSwSta` | **Rear Right Seatbelt**: `0x00`=Unbuckled, `0x04`=Buckled (`1`), `2/3`=Err/Inv. Pending live unbuckled transition verification (captured EV6 logs had rear child seats buckled, showing `D8=0x04`). |

#### B. Companion Seat Occupancy, Rear SBR Mats & Direct ACU Buckles (`0x48B` / `0x412` / `0x418` / `0x20B`)

| CAN ID | Message | Bus (DLC) | 1-Based Byte (0-based) | Bits / Mask | Signal Name | Decoded Values & Empirical EV6 Notes |
| :---: | :--- | :--- | :---: | :---: | :--- | :--- |
| **`0x48B`** | `ODS_01_1000ms_1` | **M-CAN** & **C-CAN** (DLC 8) | **`D5`** (`Byte 4`) | `[7:0]` / `0xFF` | `CR_Wcs_ClassStat` | **Passenger ODS Weight Sensor** *(live-confirmed on US EV6 M-CAN & `CanCsm.get_CR_Wcs_ClassStat()`)*: **`0x02` = Occupied** (`== 2` in OEM code; observed 250× in occupied sessions), **`0x01` = Unoccupied / Empty** (observed 1,000+× in empty/solo driving logs), `0x04` = 1-frame ignition-on init (`D3=0x00`). Active when IGN is on. |
| **`0x412`** | `ICU_03_200ms` | **M-CAN** & **C-CAN** (DLC 8) | **`D3`** (`Byte 2`) | `[4:2]` / `0x1C` | `Warn_DrvStOccSta` | **Driver Seat Occupancy**: `0x00`=Unoccupied, `0x04`=Occupied (`1`). Remains `0x00` on US 2023 EV6 (even while driving at 80 km/h); applies on trims/markets fitted with a driver occupancy mat. |
| **`0x418`** | `ICU_08_200ms` | **M-CAN** & **C-CAN** (DLC 8) | **`D3`** (`Byte 2`) | `[3:2]` / `0x0C` | `Warn_RrLftSBRMATSwSta` | **Rear Left SBR Mat**: `0x00`=Unoccupied, `0x04`=Occupied (`1`). Pending live verification on M-CAN (`0x00` in US EV6 captures even with rear child seats installed). |
| **`0x418`** | `ICU_08_200ms` | **M-CAN** & **C-CAN** (DLC 8) | **`D3`** (`Byte 2`) | `[5:4]` / `0x30` | `Warn_RrRhtSBRMATSwSta` | **Rear Right SBR Mat**: `0x00`=Unoccupied, `0x10`=Occupied (`1`). Pending live verification on M-CAN (`0x00` in US EV6 captures even with rear child seats installed). |
| **`0x20B`** | `ACU_01_100ms_1` | **C-CAN FD only** (DLC 8) | **`D5`** (`Byte 4`) | `[7:6]` / `0xC0` | `CF_DriBkl_Stat` | **Direct ACU Driver Buckle**: `0x00`=Unbuckled, `0x40`=Buckled (`1`), `2/3`=Err/Inv. Absent on Bus 0 M-CAN. |
| **`0x20B`** | `ACU_01_100ms_1` | **C-CAN FD only** (DLC 8) | **`D5`** (`Byte 4`) | `[5:4]` / `0x30` | `CF_PasBkl_Stat` | **Direct ACU Passenger Buckle**: `0x00`=Unbuckled, `0x10`=Buckled (`1`), `2/3`=Err/Inv. Absent on Bus 0 M-CAN. |

#### C. Rear Occupant Alert (ROA) Dismiss TX (`0x4F1`) & Seatbelt TX Caveats
* **No writable seatbelt TX controls exist** in EV6 MICOM TX tables (no chime mute, no SBR toggle, no pretensioner actuation).
* **Closest writable control (`0x4F1`, Bus 0 M-CAN TX)**: `BODY.Bcan.TE_TX_IL.HU_RrStRemindOffSetReq` occupies **1-based `D2[3]`** (`0x08`, MICOM TX signal 147), alongside `EV_PHEV_IG3_CHANGE_C_REQ` (`D2[5:4]`, `0x30`) and `HU_TeleVehicleStatusReq` (`D2[7:6]`, `0xC0`). `BCMService.requestRrStRemindOffSet(true)` sets `D2[3]=1` for 500 ms then resets it to `0`:
  * **Dismiss Pulse**: `00 C8 00 00 00 00 00 00` (5× @ 100 ms) → **Reset**: `00 C0 00 00 00 00 00 00` (3× @ 40 ms).
  * *Pending live EV6 confirmation*: while the Head Unit is awake it periodically transmits `0x4F1` (`00 F0 00 00 00 00 00 00` / `00 C0 ...`) with `D2[3]=0`.
* **Ignored / Non-Decoded IDs**:
  * `APSB_01_10ms_1` (`0x156`) and `APSB_01_10ms_2` (`0x157`) are RX-only on C-CAN with no decoded bitfields in EV6 MICOM or Java telematics.
  * Legacy descriptor `0x0D3` (*"Seat Belt Buckle & Occupant Classification"*) does **not** exist in verified Gen 3 E-GMP EV6 MICOM tables (`0x0D3` = 211 is an internal message index for `MCU_05_1000ms_4`). Use `0x411` / `0x48B` / `0x412` / `0x418` / `0x20B` instead.

---

## 8. Ambient Mood Lighting (Native M-CAN 2-Stage Sequence on `0x4AD`)

Ambient lighting in E-GMP vehicles (Kia EV6, Hyundai Ioniq 5/6, Genesis GV60) is commanded directly from the Head Unit MICOM over M-CAN via a verified **2-Stage State Machine**. The Mood Lamp Units require a latch/commit frame following the active color burst to commit the PWM color register into EEPROM/RAM.

* **Target CAN ID**: **`0x4AD` (`MLU_01`)**
* **Timing**: ~40 ms spacing between consecutive frames (empirical Head Unit MICOM median 36–42 ms across 73 captured bursts)

### 8.1 Two-Stage Transmission Protocol:
1. **Stage 1 (Active Color Burst)**: 3 frames @ 40 ms delay:
   * `[D1, D2, D3, D4, 0x00, 0x00, 0x00, 0x00]`
   * Packed as a 32-bit little-endian word (`D1 | (D2 << 8) | (D3 << 16) | (D4 << 24)`) containing **three 10-bit channels** (8-bit RGB + 2-bit preset mode flag per channel):
     * Bits `0–7` (`D1`): **Red** (`0–255`), Bits `8–9` (`D2 & 0x03`): `f1` (`0` = Custom Color, `1` = Factory Preset)
     * Bits `10–17` (`(D2 >> 2) | ((D3 & 0x03) << 6)`): **Green** (`0–255`), Bits `18–19` (`(D3 >> 2) & 0x03`): `f2` (`0` = Custom, `1` = Preset)
     * Bits `20–27` (`(D3 >> 4) | ((D4 & 0x0F) << 4)`): **Blue** (`0–255`), Bits `28–29` (`(D4 >> 4) & 0x03`): `f3` (`0` = Custom, `1` = Preset)
   * Tapping Custom Color vs. Factory Preset on the AVN sends **only** `0x4AD` (no separate mode CAN ID); the `f1=f2=f3` bits distinguish Factory Presets (`1,1,1`) from Custom Colors (`0,0,0`).
2. **Stage 2 (Latch / Commit Frame)**: 3 frames @ 40 ms delay:
   * **`00 02 08 20 00 00 00 00`**
   * *Critical*: Without this latch burst, the MLU microcontroller discards the RGB burst after 200 ms timeout.

### 8.2 Valid Message Payloads:

#### Factory Theme Presets (7 Verified Single-Color OEM Presets, `f1=f2=f3=1`):
| Factory Theme | Stage 1 Color Burst (`0x4AD`) | Stage 2 Latch (`0x4AD`) | `0x455` Match (`D3–D6`) | Decoded RGB |
| :--- | :--- | :--- | :--- | :--- |
| **Blue Flight** | `4F 29 36 1C 00 00 00 00` | `00 02 08 20 00 00 00 00` | `4F 29 36 5C` | `(79, 138, 195)` |
| **Peaceful Forest** | `7F 69 A6 17 00 00 00 00` | `00 02 08 20 00 00 00 00` | `7F 69 A6 57` | `(127, 154, 122)` |
| **Dreamy Purple** | `6B 69 55 19 00 00 00 00` | `00 02 08 20 00 00 00 00` | `6B 69 55 59` | `(107, 90, 149)` |
| **Violet Cloud** | `A7 89 F5 17 00 00 00 00` | `00 02 08 20 00 00 00 00` | `A7 89 F5 57` | `(167, 98, 127)` |
| **Orange Delight** | `D0 C1 75 15 00 00 00 00` | `00 02 08 20 00 00 00 00` | `D0 C1 75 55` | `(208, 112, 87)` |
| **Golden Insight** | `D9 B9 F6 15 00 00 00 00` | `00 02 08 20 00 00 00 00` | `D9 B9 F6 55` | `(217, 174, 95)` |
| **Refreshing Sea** | `32 69 E6 19 00 00 00 00` | `00 02 08 20 00 00 00 00` | `32 69 E6 59` | `(50, 154, 158)` |

#### Single-Zone E-GMP Architecture Note:
> [!NOTE]
> Dual-tone ambient lighting (two simultaneous colors across dash/doors) is **not supported** on single-zone E-GMP hardware (e.g. Kia EV6, which features a single continuous dash and console ambient LED channel). All ambient commands and telemetry in CAN Do—including the 7 single-color Factory Themes above, 64 verified empirical palette colors, and dynamic edge animations—operate strictly on single-zone `0x4AD`.

#### Dynamic Edge Animation Modes (`firmware/main/subsystems/ambient_anim.cpp`):
The ESP32 firmware features an edge-first FreeRTOS background task (`ambient_anim_task`) that executes dynamic animations locally without requiring continuous Home Assistant, Wi-Fi, or MQTT connectivity:
* **Rainbow Spectrum Wave**: Smoothly sweeps through all 64 palette colors on single-zone `0x4AD`.
* **4th of July Patriotic Wave**: 3-stage rotating sequence cycling Crimson Red, Pure White, and Electric Blue.
* **Police Strobe**: High-visibility 350ms alternating strobe between Crimson Red and Electric Blue.
* **Ocean Tide**: Marine surge oscillating between Pure Cyan, Sky Blue, Electric Blue, and Cerulean.
* **Sunset Glow**: Warm transitions from Scarlet Red to Warm Sunset and Amber/Champagne Gold.
* **Northern Lights Aurora**: Shifting hues between Spring Lime, Bright Emerald, Turquoise, and Pure Cyan.
* **Ambient Breathe**: Smooth OEM brightness level modulation (Level 2 → 5 → 8 → 10 → 8 → 5) on `0x4AD`.

#### Verified 64-Color OEM Custom Palette (`0x4AD`, `f1=f2=f3=0`):
Captured empirically from real E-GMP vehicle CAN bus logs (`ambient.csv`) while cycling through all 64 steps of the infotainment custom color wheel:

| Index | Color Name | Stage 1 Payload (`0x4AD`) | Decoded RGB | Hex |
| :---: | :--- | :--- | :--- | :--- |
| **1** | Mint Whisper | `F6 FC 63 0F 00 00 00 00` | `(246, 255, 246)` | `#F6FFF6` |
| **2** | Soft Mint | `E9 FC D3 0D 00 00 00 00` | `(233, 255, 221)` | `#E9FFDD` |
| **3** | Lime / Mint Glow | `DC FC C3 0B 00 00 00 00` | `(220, 255, 188)` | `#DCFFBC` |
| **4** | Pastel Lime | `CA F0 33 09 00 00 00 00` | `(202, 252, 147)` | `#CAFC93` |
| **5** | Yellow Lime | `A6 88 B3 05 00 00 00 00` | `(166, 226, 91)` | `#A6E25B` |
| **6** | Spring Lime | `A8 CC 23 06 00 00 00 00` | `(168, 243, 98)` | `#A8F362` |
| **7** | Chartreuse Green | `95 AC 23 06 00 00 00 00` | `(149, 235, 98)` | `#95EB62` |
| **8** | Fresh Grass | `84 94 23 06 00 00 00 00` | `(132, 229, 98)` | `#84E562` |
| **9** | Meadow Green | `75 7C 23 06 00 00 00 00` | `(117, 223, 98)` | `#75DF62` |
| **10** | Leaf Green | `68 74 23 06 00 00 00 00` | `(104, 221, 98)` | `#68DD62` |
| **11** | Emerald Green | `5D 78 93 06 00 00 00 00` | `(93, 222, 105)` | `#5DDE69` |
| **12** | Bright Emerald | `51 84 63 07 00 00 00 00` | `(81, 225, 118)` | `#51E176` |
| **13** | Mint Green | `47 9C 53 08 00 00 00 00` | `(71, 231, 133)` | `#47E785` |
| **14** | Seafoam Green | `3E B8 83 09 00 00 00 00` | `(62, 238, 152)` | `#3EEE98` |
| **15** | Pastel Mint | `35 D4 93 0A 00 00 00 00` | `(53, 245, 169)` | `#35F5A9` |
| **16** | Light Aqua | `2C E8 D3 0B 00 00 00 00` | `(44, 250, 189)` | `#2CFABD` |
| **17** | Bright Turquoise | `25 E8 F3 0C 00 00 00 00` | `(37, 250, 207)` | `#25FACF` |
| **18** | Deep Turquoise | `1E E8 13 0E 00 00 00 00` | `(30, 250, 225)` | `#1EFAE1` |
| **19** | Aqua Wave | `19 E8 D3 0E 00 00 00 00` | `(25, 250, 237)` | `#19FAED` |
| **20** | Pure Cyan | `14 E8 93 0F 00 00 00 00` | `(20, 250, 249)` | `#14FAF9` |
| **21** | Electric Cyan | `10 D0 C3 0F 00 00 00 00` | `(16, 244, 252)` | `#10F4FC` |
| **22** | Sky Blue Light | `10 98 C3 0F 00 00 00 00` | `(16, 230, 252)` | `#10E6FC` |
| **23** | Sky Blue | `10 48 C3 0F 00 00 00 00` | `(16, 210, 252)` | `#10D2FC` |
| **24** | Glacier Blue | `10 EC C2 0F 00 00 00 00` | `(16, 187, 252)` | `#10BBFC` |
| **25** | Cerulean | `10 8C C2 0F 00 00 00 00` | `(16, 163, 252)` | `#10A3FC` |
| **26** | Cobalt Light | `10 28 C2 0F 00 00 00 00` | `(16, 138, 252)` | `#108AFC` |
| **27** | Pacific Blue | `10 BC C1 0F 00 00 00 00` | `(16, 111, 252)` | `#106FFC` |
| **28** | Electric Blue | `10 64 81 0F 00 00 00 00` | `(16, 89, 248)` | `#1059F8` |
| **29** | Royal Blue | `10 0C 41 0F 00 00 00 00` | `(16, 67, 244)` | `#1043F4` |
| **30** | Sapphire Blue | `10 B8 20 0F 00 00 00 00` | `(16, 46, 242)` | `#102EF2` |
| **31** | Deep Blue | `10 80 F0 0E 00 00 00 00` | `(16, 32, 239)` | `#1020EF` |
| **32** | Cobalt Indigo | `21 70 F0 0E 00 00 00 00` | `(33, 28, 239)` | `#211CEF` |
| **33** | Indigo Blue | `2F 70 F0 0E 00 00 00 00` | `(47, 28, 239)` | `#2F1CEF` |
| **34** | Blue Violet | `40 70 F0 0E 00 00 00 00` | `(64, 28, 239)` | `#401CEF` |
| **35** | Electric Indigo | `52 70 F0 0E 00 00 00 00` | `(82, 28, 239)` | `#521CEF` |
| **36** | Lavender Violet | `64 70 F0 0E 00 00 00 00` | `(100, 28, 239)` | `#641CEF` |
| **37** | Grape Purple | `78 70 F0 0E 00 00 00 00` | `(120, 28, 239)` | `#781CEF` |
| **38** | Electric Purple | `88 74 F0 0E 00 00 00 00` | `(136, 29, 239)` | `#881DEF` |
| **39** | Bright Violet | `9B 84 F0 0E 00 00 00 00` | `(155, 33, 239)` | `#9B21EF` |
| **40** | Deep Purple / Violet | `A9 8C F0 0E 00 00 00 00` | `(169, 35, 239)` | `#A923EF` |
| **41** | Amethyst | `B7 8C A0 0E 00 00 00 00` | `(183, 35, 234)` | `#B723EA` |
| **42** | Royal Purple | `C1 84 00 0E 00 00 00 00` | `(193, 33, 224)` | `#C121E0` |
| **43** | Purple Orchid | `CC 7C 20 0D 00 00 00 00` | `(204, 31, 210)` | `#CC1FD2` |
| **44** | Purple Magenta | `D5 6C 00 0C 00 00 00 00` | `(213, 27, 192)` | `#D51BC0` |
| **45** | Bright Magenta | `DD 5C E0 0A 00 00 00 00` | `(221, 23, 174)` | `#DD17AE` |
| **46** | Deep Fuchsia | `E4 4C 90 09 00 00 00 00` | `(228, 19, 153)` | `#E41399` |
| **47** | Hot Fuchsia | `EB 38 90 09 00 00 00 00` | `(235, 14, 153)` | `#EB0E99` |
| **48** | Neon Pink | `EF 28 40 07 00 00 00 00` | `(239, 10, 116)` | `#EF0A74` |
| **49** | Deep Rose Pink | `F6 18 00 06 00 00 00 00` | `(246, 6, 96)` | `#F60660` |
| **50** | Crimson Pink | `FA 10 10 05 00 00 00 00` | `(250, 4, 81)` | `#FA0451` |
| **51** | Crimson Red | `FE 04 50 04 00 00 00 00` | `(254, 1, 69)` | `#FE0145` |
| **52** | Scarlet Red | `FF C8 D0 01 00 00 00 00` | `(255, 50, 29)` | `#FF321D` |
| **53** | Vermilion Red-Orange | `FF 10 31 02 00 00 00 00` | `(255, 68, 35)` | `#FF4423` |
| **54** | Deep Orange | `FF 40 71 02 00 00 00 00` | `(255, 80, 39)` | `#FF5027` |
| **55** | Bright Orange | `FF A4 01 03 00 00 00 00` | `(255, 105, 48)` | `#FF6930` |
| **56** | Tangerine | `FF E0 51 03 00 00 00 00` | `(255, 120, 53)` | `#FF7835` |
| **57** | Warm Sunset / Amber | `FF 3C E2 03 00 00 00 00` | `(255, 143, 62)` | `#FF8F3E` |
| **58** | Golden Orange | `FF 98 62 04 00 00 00 00` | `(255, 166, 70)` | `#FFA646` |
| **59** | Amber Gold | `FF 0C 83 05 00 00 00 00` | `(255, 195, 88)` | `#FFC358` |
| **60** | Champagne Gold | `FF 34 63 07 00 00 00 00` | `(255, 205, 118)` | `#FFCD76` |
| **61** | Peach Cream | `FF 68 E3 09 00 00 00 00` | `(255, 218, 158)` | `#FFDA9E` |
| **62** | Warm Ivory | `FF A0 83 0C 00 00 00 00` | `(255, 232, 200)` | `#FFE8C8` |
| **63** | Warm White | `FE CC 63 0E 00 00 00 00` | `(254, 243, 230)` | `#FEF3E6` |
| **64** | Pure White | `FF FC F3 0F 00 00 00 00` | `(255, 255, 255)` | `#FFFFFF` |
| **—** | **Mood Light Off** | `00 00 00 00 00 00 00 00` | `(0, 0, 0)` | `#000000` |

---

### 8.3 Ambient Mood Lighting Status & Feedback Frame (`0x455` / M-CAN)

Broadcast periodically (~600 ms) and immediately updated (15–35 ms) by the infotainment system whenever ambient mood lighting attributes are adjusted:

```text
0x455 Payload: [ D1 ] [ D2 ] [ D3   D4   D5   D6 ] [ D7 ] [ D8 ]
```

| Byte Index | 1-Based | Mask | Signal / Field Name | Description & Decoding Formula |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `0xF0` | `State_Flag` | Feature Active Flag: Always `0x4_` when operational. |
| `0` | `D1` | `0x0F` | `Brightness_Level` | **Display UI Brightness Level**: `(D1 & 0x0F) - 1`<br>`0x1` (`0x41`): **Off / 0**<br>`0x2` (`0x42`): **Level 1** (10%)<br>`0x3` (`0x43`): **Level 2** (20%)<br>`...`<br>`0xB` (`0x4B`): **Level 10 / Max** (100%) |
| `1` | `D2` | `0xFF` | `Reserved_0` | Always `0x00` |
| `2` | `D3` | `0xFF` | `Color_Byte_1` | Exact byte-for-byte match of `0x4AD` Command Byte `D1` |
| `3` | `D4` | `0xFF` | `Color_Byte_2` | Exact byte-for-byte match of `0x4AD` Command Byte `D2` |
| `4` | `D5` | `0xFF` | `Color_Byte_3` | Exact byte-for-byte match of `0x4AD` Command Byte `D3` |
| `5` | `D6` | `0xFF` | `Color_Byte_4_Latched` | Matches `(0x4AD Byte D4) | 0x40` (the `0x40` bit indicates active/latched status) |
| `6` | `D7` | `0xFF` | `Reserved_1` | Always `0x00` |
| `7` | `D8` | `0xFF` | `Reserved_2` | Always `0x00` |

---

### 8.4 Mood Lamp Unit (MLU) Hardware Emitted Output State (`0x2DB` / M-CAN)

Broadcast by the lighting controller / MLU hardware reflecting real-time physical illumination and emitted chromaticity coordinates:

```text
0x2DB Payload: [ D1   D2 ] [ D3 ] [ D4 ] [ D5   D6 ] [ D7 ] [ D8 ]
```

| Byte Index | 1-Based | Field Name | Description & Values |
| :---: | :---: | :--- | :--- |
| `0–1` | `D1–D2` | `CIE_Chromaticity` | **CIE 1931 xy Chromaticity Coordinates** of emitted light:<br>• `30 1A`: Dreamy Purple / Indigo<br>• `88 67`: Golden Insight / Amber Gold ($x \approx 0.53$)<br>• `52 6F` / `52 65`: Peaceful Forest / Fresh Grass ($x \approx 0.32$)<br>• `27 12`: Deep Blue ($x \approx 0.15, y \approx 0.07$) |
| `2` | `D3` | `Reserved_0` | Constant `0x00` |
| `3` | `D4` | `PWM_Output_Duty` | **Physical Illumination State**:<br>`0x00`: **Off** (0 PWM output duty cycle)<br>`0xFA` (250): **Active / Illuminated** (~98% full PWM duty) |
| `4–5` | `D5–D6` | `Target_Scale` | Constant `0x0A 0x0A` (Scale factor 10, 10) |
| `6` | `D7` | `Mode` | Constant `0x02` (Normal operational state) |
| `7` | `D8` | `Reserved_1` | Constant `0x00` |

---

### 8.5 10-Step Brightness Matrix on `0x4AD`

Brightness adjustment on `0x4AD` uses a 2-byte command structure: Byte `D5` provides the coarse step (`0x00` to `0x05`), while bit 7 of Byte `D4` (`0x20` vs `0xA0`) toggles the +1 sub-step:

$$\text{Display Level} = (\text{D5} \times 2) - [1 \text{ if } \text{D4} == 0x20 \text{ else } 0]$$

| UI Display Level | 0x4AD Command Payload | 0x455 Status Byte `D1` | 0x2DB PWM Byte `D4` | Physical State |
| :---: | :---: | :---: | :---: | :--- |
| **OFF (0)** | `00 02 08 A0 00 00 00 00` | **`0x41`** | **`0x00`** | **Lamp Off** (0 PWM) |
| **Level 1** | `00 02 08 20 01 00 00 00` | **`0x42`** | **`0xFA`** | Active (10%) |
| **Level 2** | `00 02 08 A0 01 00 00 00` | **`0x43`** | **`0xFA`** | Active (20%) |
| **Level 3** | `00 02 08 20 02 00 00 00` | **`0x44`** | **`0xFA`** | Active (30%) |
| **Level 4** | `00 02 08 A0 02 00 00 00` | **`0x45`** | **`0xFA`** | Active (40%) |
| **Level 5** | `00 02 08 20 03 00 00 00` | **`0x46`** | **`0xFA`** | Active (50%) |
| **Level 6** | `00 02 08 A0 03 00 00 00` | **`0x47`** | **`0xFA`** | Active (60%) |
| **Level 7** | `00 02 08 20 04 00 00 00` | **`0x48`** | **`0xFA`** | Active (70%) |
| **Level 8** | `00 02 08 A0 04 00 00 00` | **`0x49`** | **`0xFA`** | Active (80%) |
| **Level 9** | `00 02 08 20 05 00 00 00` | **`0x4A`** | **`0xFA`** | Active (90%) |
| **Level 10 (Max)** | `00 02 08 A0 05 00 00 00` | **`0x4B`** | **`0xFA`** | Active (100% Max) |

*Note: Like color changes, brightness commands require the standard Stage 2 latch burst (`00 02 08 20 00 00 00 00`) to commit the value into the MLU register.*

---

### 8.6 OEM Custom Color Wheel Protocol & Gating

Empirically verified directly on vehicle head unit interactions:
1. **Interactive Preview Gating**: Stepping clockwise or counter-clockwise through the circular color wheel only updates the local cursor on the LCD screen; **zero CAN frames are transmitted** during navigation.
2. **Commit on "OK"**: Pressing the "OK" button initiates the hardware commit sequence:
   * **Stage 1 (Burst)**: `[D1, D2, D3, D4, 0x00, 0x00, 0x00, 0x00]` on `0x4AD` transmitting the 64-palette color bytes.
   * **Stage 2 (Latch)**: 2–3 frames of `00 02 08 20 00 00 00 00` on `0x4AD` committing the RGB registers.
3. **Telemetric Acknowledgement**: Within 15–35 ms, `0x455` updates with `[D3..D6]` matching the color and `0x2DB` reports the corresponding CIE 1931 xy coordinates.

---

## 9. Transmission, Shifter & Drive Mode Ingestion (`0x036` / `0x130` / `0x434` / `0x478`)

The transmission and shifter subsystem handles gear position arbitration, physical rotary shift-by-wire (SBW) dial turns, brake pedal interlocks, drive mode selection, and rear-view camera video activation.

In the STD5W Head Unit MICOM, `VCU_GearPosSta` from Bus 0 M-CAN **`0x036`** (`VCU_01_10ms_1`, `D5 & 0x0F`) directly populates the head unit's gear state (`PgsService.java` `mGearVCU`) and drives the video multiplexer hardware and camera power controller (`0x0C82CA`: `SET CAMERA`, `0x0FF338`: `DrvGpio_Camera_Pwr on`), automatically switching the infotainment screen to the analog/LVDS rear-view backup camera display when Reverse (`R`) is selected.

---

### 9.1 Powertrain Gear Selector State (`0x036` / `VCU_01_10ms_1` on Bus 0 M-CAN)

Broadcast at high frequency (10 ms / 100 Hz) on Bus 0 M-CAN (DLC: 8), split by the gateway from CAN-FD `VCU_01_10ms` into `0x036`–`0x039`:

| Byte Index | 1-Based | Bit(s) | Mask | Signal Name | Valid States & Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `4` | `D5` | Bits 0–3 | `0x0F` | `VCU_GearPosSta` | **Active Gear Position**:<br>`0x00`: **Park (P)**<br>`0x05`: **Drive (D)**<br>`0x06`: **Neutral (N)**<br>`0x07`: **Reverse (R)** |

#### Valid Example Payloads (`0x036`):
* **Parked (P)**: `xx xx xx xx x0 xx xx xx` (live EV6 Bus 0 capture: `D5 FC 4C 51 00 00 25 05`)
* **Drive (D)**: `xx xx xx xx x5 xx xx xx`
* **Neutral (N)**: `xx xx xx xx x6 xx xx xx`
* **Reverse (R)**: `xx xx xx xx x7 xx xx xx`

---

### 9.2 Rotary Shift-by-Wire (SBW) Console Dial (`0x130` / `B_CAN`)

Broadcast at 20 ms by the center console Shift-by-Wire module, digitizing driver turns of the rotary shift knob and presses of the central Park button:

| Signal Name | Byte | Bit(s) | Mask | Valid States & Values |
| :--- | :---: | :---: | :---: | :--- |
| `CF_Sbw_ParkBtn` | `D5` | Bits 4–7 | `0xF0` | `0x00` = Released, `0x10` = Park (P) Button Pressed |
| `CF_Sbw_TurnKnob` | `D6` | Bits 4–7 | `0xF0` | `0x00` = Center/Detent, `0x10` = Turned to Reverse (R), `0x50` = Turned to Drive (D) |

#### Valid Example Payloads (`0x130`):
* **Park Button Pressed In**: `00 00 00 00 10 00 00 00`
* **Dial Turned Right to Drive (D)**: `00 00 00 00 00 50 00 00`
* **Dial Turned Left to Reverse (R)**: `00 00 00 00 00 10 00 00`
* **Neutral / Idle Detent**: `00 00 00 00 00 00 00 00`

---

### 9.3 Vehicle Drive Mode Selection (`0x478` + `0x206`–`0x208`, M-CAN Bus 0)

Firmware-proven (`FUN_0004b384 case 0x94` → `FUN_00066558` → `SYS_DRIVE_MODE_DATA_M_RESP 0x8140`), **`0x478` (`DLC=7`, Bus 0 M-CAN)** is event-driven / IGN1-gated Drive Mode feedback, paired with companion M-CAN frames **`0x208 D2:0xF0`** (`ICSC_02_100ms_3`, `mDriveModeType`) and **`0x206 D7:0xF0/D8:0xF0`** + **`0x207 D5:0xF0`** (`mIndividualModeFeedback` for My Drive/Custom):

| Byte Index | 1-Based | Bit(s) | Mask | Signal Name | Drive Mode Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | Bits 4–7 | `0xF0` | `CF_Vcu_DriveMode` | `0x10`: **Normal Mode** (Balanced acceleration & regen)<br>`0x20`: **Eco Mode** (Torque limiting, eco HVAC limits)<br>`0x30`: **Sport Mode** (Maximum torque response, tightened steering)<br>`0x40`: **Snow Mode / Custom** (AWD 50:50 torque split, slip suppression) |

#### Valid Example Payloads (`0x478`):
* **Normal Mode Active**: `00 00 00 10 00 00 00 00`
* **Eco Mode Active**: `00 00 00 20 00 00 00 00`
* **Sport Mode Active**: `00 00 00 30 00 00 00 00`
* **Snow Mode Active**: `00 00 00 40 00 00 00 00`

---

### 9.4 Head Unit Camera Trigger & Screen Switching

Inside the STD5W MICOM video supervisor (`0x0C82A0`–`0x0C8320`):
1. **Gear Monitoring**: Evaluates gear telemetry from CAN traffic. When Reverse (`R`) is detected:
2. **Camera Power GPIO**: Executes `DrvGpio_Camera_Pwr on` (`0x0FF338`) to energize the rear camera and Surround View Monitor (SVM) sensors.
3. **Display Layer Switching**: Executes `SET CAMERA` (`0x0C82CA`) to switch the video multiplexer from the Linux UI framebuffer to the analog/LVDS camera feed with parking trajectory overlay.
4. **Hysteresis Exit**: Upon shifting out of `R`, the camera feed remains active until forward vehicle speed exceeds 15 km/h (10 mph) or a 10-second timeout elapses.

---

## 10. Instrument Cluster Rheostat & Backlight Synchronization (`0x1AB` & `0x474`, M-CAN Bus 0)

Firmware disassembly (`FUN_0004b384` + `SYS_RHEOSTAT_M 0x8145`) separates live illumination level from the rheostat rocker switch:
* **Live Cluster Illumination Level (`0x1AB` `CLU_01_20ms_1`, M-CAN Bus 0)**: **`D6:0xF8`** (`(B5 >> 3) & 0x1F`) reports the live 5-bit brightness step (**1–21**).
* **Rheostat Rocker Switch & Ambient Sensor (`0x474` `CLU_BRIGHT_CTRL`, M-CAN RX-only)**: **`D8:0xC0`** (`CLU_RhstaSwiSta`: `0x00`=Idle, `0x40`=Up, `0x80`=Down), `D8:0x3E` (forwarded 5-bit illumination step), and `D5:0x80..D8:0x01` (18-bit `Lamp_AutoLtSnsrHorVals` ambient light sensor).
* **Head Unit Auto-Brightness Backlight PWM**: Reported by HU on `0x4F2` `D7:0xC0 + D8:0xFF` (10-bit `0..1000`).

In the STD5W Head Unit MICOM (`dec_micom_sw.bin`), brightness state changes are ingested and processed by the illumination task at flash offsets `0x10AC60`–`0x10AF50`, which tracks the vehicle rheostat wire level (`WIRE_RHEO_LEVEL_VEHICLE` at `0x0FFC8C`), references the nonlinear LCD duty-cycle step table at `0x10AEC0`, and applies smooth fade filtering (`+Fade ING` at `0x0FF490` until `+Fade END` at `0x0FF4C0`).

---

### 10.1 Frame Specification & Byte Layout (`0x474`)

* **CAN ID**: `0x474` (Standard 11-bit ID `1140` dec)
* **DLC**: 8 bytes
* **Bus**: B-CAN / M-CAN

| Byte Index | 1-Based | Bit(s) | Mask | Signal Name | Description / Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0–6` | `D1–D7` | 8-bit | `0xFF` | `CF_Clu_Reserved` | Padded static frame bytes (`0x00 00 00 00 00 00 00`) |
| `7` | `D8` | Bits 0–7 | `0xFF` | `CF_Clu_RheoBtn` | **Brightness Stepping Command**:<br>`0x0A`: **Idle / Button Released**<br>`0x4A`: **Brightness Up (+)** (Step illumination up)<br>`0x8A`: **Brightness Down (-)** (Step illumination down) |

---

### 10.2 Valid Message Payloads on `0x474`

| Function / Action | Payload (`0x474`) | Repetition Pattern | Description |
| :--- | :---: | :---: | :--- |
| **Brightness Up (+)** | `00 00 00 00 00 00 00 4A` | 3 repeats @ 20 ms | Momentary active button press increment |
| **Brightness Down (-)** | `00 00 00 00 00 00 00 8A` | 3 repeats @ 20 ms | Momentary active button press decrement |
| **Idle Release Pulse** | `00 00 00 00 00 00 00 0A` | 2 repeats @ 20 ms | Mandatory idle latch release after active press |

> [!IMPORTANT]
> **Momentary Button Emulation Protocol**:
> Automotive body microcontrollers register button presses as discrete edge transitions. Transmitting a single raw `0x4A` frame will leave the ECU in a stuck-button state. Automation engines must always execute a 2-stage burst:
> 1. **Active Pulse**: 3 consecutive frames of `0x4A` or `0x8A` at 20 ms intervals.
> 2. **Idle Release**: 2 consecutive frames of `0x0A` at 20 ms intervals.

---

### 10.3 MICOM Backlight Synchronization & Fade Logic

When an illumination step command is accepted on `0x474`, the STD5W MICOM coordinates the display transition:
1. **Rheostat Ingestion**: Reads updated vehicle level (`WIRE_RHEO_LEVEL_VEHICLE`).
2. **Curve Interpolation**: Looks up the target pulse width modulation (`PULSE DUTY`) from the step array at `0x10AEC0` (20 discrete illumination steps from `0x0035` [53] to `0x007D` [125]).
3. **Adaptive Backlight Fading**:
   - If `gained_brightness > 340`: Applies direct immediate step (`0x0FF43C`).
   - If `gained_brightness < 340`: Initiates smooth multi-frame fade (`+Fade ING, dbg_cnt:%d, cur lv:%d, target:%d` at `0x0FF490`).
   - Terminates fade at target brightness level (`+Fade END dbg_cnt:%d, target:%d` at `0x0FF4C0`).

---

## 11. Infotainment User Settings Menus (`HU_USM_E_02` on `0x542`)

The Head Unit MICOM broadcasts vehicle user preferences configured on the touchscreen under *"Vehicle Settings"* to body and lighting controllers on CAN ID **`0x542` (`HU_USM_E_02`)**.

* **CAN ID**: `0x542` (Standard 11-bit ID `1346` dec)
* **Periodic Rate**: 50 ms (20 Hz)
* **DLC**: 8 bytes

### 11.1 Byte-by-Byte Signal Layout:

| Byte Index | 1-Based | Mask | Signal Name | Valid Values & Meanings |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `0x0F` | `CF_Hu_AutoLockOpt` | `0x00`: Disabled<br>`0x01`: Auto-Lock on Shift out of Park (P)<br>`0x02`: Auto-Lock on Vehicle Speed (> 15 km/h / 10 mph) |
| `1` | `D2` | `0x0F` | `CF_Hu_AutoUnlockOpt` | `0x00`: Disabled<br>`0x01`: Auto-Unlock on Shift into Park (P)<br>`0x02`: Auto-Unlock on Vehicle Power Off (IGN Off) |
| `2` | `D3` | `0xFF` | `CF_Hu_OneTouchFlash` | `0x00`: Disabled<br>`0x03`: One-Touch Turn Signal 3 Flashes<br>`0x05`: One-Touch Turn Signal 5 Flashes<br>`0x07`: One-Touch Turn Signal 7 Flashes |
| `3` | `D4` | `0x0F` | `CF_Hu_EscortHeadlamp` | `0x00`: Headlight Delay Off<br>`0x01`: Headlight Delay / Escort Active (15s after exit) *(legacy; see live-verified `0x4A9` → `0x432` below)* |
| `4` | `D5` | `0x01` | `CF_Hu_MoodLinkDrive` | `0`: Ambient Light Independent<br>`1`: Ambient Light Linked to Drive Mode |
| `4` | `D5` | `0x02` | `CF_Hu_MoodDimDark` | `0`: Full Brightness Always<br>`1`: Dim Ambient Light in Dark / Night Driving |
| `4` | `D5` | `0x04` | `CF_Hu_WelcomeMirror` | `0`: Manual Side Mirrors<br>`1`: Auto-Unfold Side Mirrors on Smart Key Approach |
| `5`–`7` | `D6`–`D8` | All | Reserved | `0x00 0x00 0x00` |

### 11.2 Valid Example Message Payloads:
* **Standard Factory Preset (Speed Lock, Park Unlock, 5 Flashes, Escort On, Dim In Dark)**:
  `02 01 05 01 02 00 00 00`
* **Shift-to-P Lock & Unlock with 7 Flashes**:
  `01 01 07 01 02 00 00 00`
* **All Convenience Features Disabled (Manual Locks, No Escort, 3 Flashes)**:
  `00 00 03 00 00 00 00 00`

### 11.3 Firmware-Verified E-GMP USM Settings (`0x4A9` / `0x4C2` / `0x4AD` / `0x4FF` / `0x0C7`, Bus 0 M-CAN)
> [!NOTE]
> **`0x542` (`HU_USM_E_02`) is absent on Gen 3 E-GMP**, and **`0x410` (`ICU_10_200ms`) is RX-only** (`D3` = 12V IBS `Batt_SoC` 0–100%). All Gen 3 USM preferences are transmitted by the Head Unit on `0x4A9`, `0x4C2`, `0x4AD`, `0x4FF`, `0x43C`, and `0x0C7` (3× active pulse @ 40 ms + 3× ROM idle release):

| Setting | TX (`D1..D8`) & Idle | RX (`D1..D8`, Bus 0) | Values (from `USMService` / `DoorTrunkUtils` / `ConvenienceUtils`) |
| :--- | :--- | :--- | :--- |
| **Auto-Lock** | `0x4A9 D1:0xE0` (idle all-0) | `0x394 D3:0x07` | `1`=Off, `2`=Enable on Speed, `3`=Enable on Shift |
| **Auto-Unlock** | `0x4A9 D1:0x1C` | `0x394 D3:0x38` | `1`=Off, `2`=Vehicle Off, `3`=On Shift to P |
| **Power Tailgate Enable** | `0x4A9 D1:0x03` | `0x3A6 D3:0x30` | **Inverted**: `1`=On, `2`=Off |
| **Smart Tailgate** | `0x4A9 D2:0xE0` | `0x445 D7:0x07` | `1`=Off, `2`=On |
| **Seat Easy Access** | `0x4A9 D2:0x1C` | `0x386 D1:0x07` | `1`=Off, `2`=Normal, `3`=Extended |
| **Headlight Delay** | `0x4A9 D2:0x03` | `0x432 D3:0x07` | `1`=Off, `2`=On *(live-confirmed)* |
| **One-Touch Turn Signal** | `0x4A9 D3:0xE0` | `0x414 D5:0x1C` | `1`=Off, `2`=3 Flashes, `3`=5 Flashes, `4`=7 Flashes |
| **Welcome Mirror (Unlock / Approach)** | `0x4A9 D4:0x30` / `D4:0xC0` | `0x432 D5:0x07` / `D5:0x38` | `1`=Off, `2`=On |
| **Wireless Charger (Front)** | `0x4A9 D4:0x03` | `0x44B D1:0x03` | `1`=Off, `2`=On |
| **Auto Rear Wiper** | `0x4A9 D4:0x0C` | `0x432 D3:0x38` | `1`=Off, `2`=On |
| **Power Tailgate Speed** | `0x4A9 D5:0x03` | `0x3A6 D2:0x0F` | `1`=Fast, `2`=Normal |
| **Two-Press Unlock / Walk-Away / Approach** | `0x4A9 D5:0xC0` / `D7:0xC0` / `D8:0x03` | `0x394 D4:0x03` / — / `0x495 D1:0x03` | `1`=Off, `2`=On |
| **Tailgate Opening Height** | `0x4C2 D2:0xE0` (idle `D7=0x03`) | `0x3A6 D5:0x07` *(keep `trunk` masked `0xF8`)* | `1..3`=Levels 1–3, `4`=Full Open, `6`=User Set |
| **High Beam Assist (HBA)** | `0x4AD D6:0x03` (idle `00 02 08 20 ...`) | `0x11B D5:0x0C` | `1`=Off, `2`=On |
| **Rear Occupant Alert (USM / Alarm)** | `0x4FF D6:0xC0` (idle `D7=0F, D8=0E`) | `0x394 D2:0x07` (setting) / `0x3C0 D3:0x07` (active alarm) | `1`=Off, `2`=On; alarm `!= 0` active |
| **i-Pedal (One-Pedal Driving)** | `0x0C7 D3:0x0C` (idle `00 FF 00 E0 07 00 00 00`) | `0x2E3 D6:0x80 + D7:0x01` (Intel LE 2b) | `1`=Off (`D3=0x04`), `2`=On (`D3=0x08`) |
| **HUD Height / Brightness / Rotation** | `0x4AA D5:0x3E` / `D6:0x1F` / `D6:0xE0+D7:0x03` | `0x660` / `0x661` | 5-bit sliders reset to `0x1F` (`00 00 00 00 3E FF 03 07`) |

---

## 12. External Audio DSP Amplifier (`0x637` → `0x60E`, `0x631` → `0x60D`, Legacy `0x60C` / `0x520`)

### 12.1 Live-Confirmed Meridian External AMP Control (`0x637` / `0x631`, Bus 0)
Empirically verified live on 2023 Kia EV6 GT-Line (US) Meridian AMP (responds and updates live RX even with no media playing):

#### A. Volume, Balance, Fader & 3-Band EQ (`0x637` TX → `0x60E` RX)
`0x637` (`D1`–`D6`) maps **byte-for-byte** to `0x60E` (`D1`–`D6`). Any byte set to **`0xFF`** is ignored ("no change"), so individual settings can be adjusted independently without clobbering others. Send **3× command @ 40 ms** followed by **3× idle (`FF FF FF FF FF FF FF FF`) @ 40 ms**:

| Byte (`0x637` TX & `0x60E` RX) | Parameter | Range / Center | Live Verified |
| :---: | :--- | :--- | :--- |
| **`D1`** | **Master Volume** | `0x00`–`0x4B` (0–75) | `0x2B → 0x29 → 0x2B` |
| **`D2`** | **Balance (L/R)** | `0x00`–`0x14` (`0x0A` = Center) | `0x0A → 0x0C → 0x0A` |
| **`D3`** | **Fader (F/R)** | `0x00`–`0x14` (`0x0A` = Center) | `0x0A → 0x08 → 0x0A` |
| **`D4`** | **Bass** | `0x00`–`0x14` (`0x0A` = Flat) | `0x0C → 0x0E → 0x0C` |
| **`D5`** | **Midrange** | `0x00`–`0x14` (`0x0A` = Flat) | `0x0A → 0x0B → 0x0A` |
| **`D6`** | **Treble** | `0x00`–`0x14` (`0x0A` = Flat) | `0x0A → 0x09 → 0x0A` |

#### B. Master Mute, AMP Toggles & Firmware-Decoded Meridian DSP (`0x631` / `0x630` / `0x634` TX → `0x60C` / `0x60D` RX)
Send **3× command @ 40 ms** followed by **3× idle @ 40 ms** (`0x631` post-init idle: **`F8 FF FF 0F 00 07 FC 00`**; `0x630` & `0x634` idle: **`FF FF FF FF FF FF FF FF`**):

| Control | TX (`D1..D8`, Bus 0 M-CAN) | Firmware / Live Values & RX Feedback |
| :--- | :--- | :--- |
| **Master Mute** | `0x631 D3:0x0C` (`FF FF F7/F3 FF FF FF FF FF`) | `1`=Mute, `0`=Unmute; RX `0x60D D3:0xC0` (`0x40`=Muted, `0x00`=Unmuted) |
| **AMP Toggle** | `0x631 D3:0x03` (`FF FF FD/FC FF FF FF FF FF`) | `1`=On, `0`=Off; RX `0x60D D3:0x03` (`0x01`=On, `0x00`=Off) |
| **Meridian Horizon Mode** (`FUN_000934fa`) | `0x631 D4:0x0C` | `0`=Authentic (`D4=0x03`), `1`=Surround (`D4=0x07`), `2`=Custom (`D4=0x0B`); Custom Imaging `D7:0x1C`, Immersion `D7:0xE0` (`0..6`) |
| **Meridian Intelli-Q** (`FUN_0009356c`) | `0x631 D1:0x38` | `0`=Off (`D1=0xC0`), `1`=Soft (`0xC8`), `2`=Normal (`0xD0`), `3`=Strong (`0xD8`) |
| **Hardware Rear Sleep / Quiet Mode** (`FUN_00092d4c`) | `0x631 D3:0xC0` | `1`=On (`D3=0x7F`), `0`=Off (`D3=0x3F`) |
| **Live Dynamic** (`FUN_000b35da`) | `0x631 D6:0x07` | `0`=Off, `2`=Natural, `3`=Concert |
| **SDVC 4-Step** (`FUN_00091ec2`) | `0x630 D2:0x0E` | `0`=Off (`D2=0xF1`), `1`=Low (`0xF3`), `2`=Medium (`0xF5`), `3`=High (`0xF7`) |
| **Navi / TTS Volume & Priority** (`FUN_000923ac`/`92524`) | `0x634 D1` & `0x634 D7:0xC0` | `D1` = `0..35` (Kia); `D7:0xC0`: `0`=AV/Same (`0x3F`), `1`=Priority Navi (`0x7F`); Active flag `0x630 D1:0x30` |
| **AMP Ready & Fault RX** | *(RX-only)* `0x60C` (`AMP_HU_PE_01`) | `D1:0x30 == 0x20` (AMP Ready), `D2:0x38` (`0x08`/`0x38` AMP Fault/Mute-Hold) |
| **e-ASD Active Sound Design** (`FUN_00051910`) | `0x658` (idle **`FF FF FF 01 00 00 00 00`**) | `D1:0x7C` = `EV_ASD_MODE`; RX state on **`0x61A`** (`D6:0xC0 + D7:0x07` Intel LE 5-bit) & `0x61D` |

### 12.2 Legacy `0x60C` / `0x520` Reference
On legacy Gen5/pre-Meridian systems, external DSP commands used `0x60C` / `0x520`:

* **Native E-GMP CAN ID**: **`0x60C`** (`HU_AMP_E_01`, M-CAN)
* **Legacy Gen5 CAN ID**: **`0x520`** (`AMP_HU_PE_01`, C-CAN)
* **DLC**: 8 bytes
* **Broadcast**: Periodic 100 ms (10 Hz) or burst-on-event (knob turns / touchscreen EQ adjustments).

### 12.1 Byte-by-Byte Payload Layout:

| Byte Index | 1-Based | Range / Mask | Signal Name | Description / Scaling |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `0`–`75` (`0x00`–`0x4B`) | `CF_Hu_MasterVol` | Master volume step (`0` = Mute, `45` = Max standard, `75` = Max premium) |
| `1` | `D2` | Bitfield | `CF_Hu_AmpMuteMode` | `0x00`: Normal Audio Active<br>`0x01`: Master Mute Active (`AMP_Mute`)<br>`0x02`: SPDIF Hardware Mute (`AMP_SPDIFMute`)<br>`0x04`: Phone Call Audio Routing<br>`0x08`: Navigation Prompt / TTS Mode |
| `2` | `D3` | `0`–`20` (`0x00`–`0x14`) | `CF_Hu_AudioFader` | Front / Rear Fader balance (Offset 10):<br>`0x0A` (10): Centered (0)<br>`0x14` (20): Full Front (+10)<br>`0x00` (0): Full Rear (-10) |
| `3` | `D4` | `0`–`20` (`0x00`–`0x14`) | `CF_Hu_AudioBalance` | Left / Right Balance (Offset 10):<br>`0x0A` (10): Centered (0)<br>`0x14` (20): Full Right (+10)<br>`0x00` (0): Full Left (-10) |
| `4` | `D5` | `0`–`20` (`0x00`–`0x14`) | `CF_Hu_EqBass` | Bass Band Equalizer (Offset 10):<br>`0x0A` (10): Flat (0 dB)<br>`0x14` (20): Max Bass (+10 dB)<br>`0x00` (0): Min Bass (-10 dB) |
| `5` | `D6` | `0`–`20` (`0x00`–`0x14`) | `CF_Hu_EqMid` | Midrange Band Equalizer (Offset 10):<br>`0x0A` (10): Flat (0 dB)<br>`0x14` (20): Max Mid (+10 dB)<br>`0x00` (0): Min Mid (-10 dB) |
| `6` | `D7` | `0`–`20` (`0x00`–`0x14`) | `CF_Hu_EqTreb` | Treble Band Equalizer (Offset 10):<br>`0x0A` (10): Flat (0 dB)<br>`0x14` (20): Max Treble (+10 dB)<br>`0x00` (0): Min Treble (-10 dB) |
| `7` | `D8` | Bitfield | `CF_Hu_DspModes` | Bit 0 (`0x01`): Speed-Dependent Volume Control (SDVC)<br>Bit 1 (`0x02`): Meridian Horizon / Bose Surround Sound<br>Bit 2 (`0x04`): Quiet Mode (Limits front volume to 25, mutes rear speakers)<br>Bit 3 (`0x08`): Kids / Passenger Talk Mode |

### 12.2 Valid Message Payloads:

| Function / Preset | Payload (`0x60C` / `0x520`) | Description |
| :--- | :---: | :--- |
| **Normal Listening (Vol 25, Flat EQ, Centered)** | `19 00 0A 0A 0A 0A 0A 00` | Factory neutral audio state |
| **Audiophile Preset (Vol 35, Bass +5, Treb +3, Surround On)** | `23 00 0A 0A 0F 0A 0D 02` | Enhanced soundstage with surround |
| **Master Mute Active** | `19 01 0A 0A 0A 0A 0A 00` | Mutes DSP output while preserving volume step |
| **Quiet Mode Active** | `16 00 0A 0A 0A 0A 0A 04` | Restricts cabin sound to front row |
| **Kids Music Mode** | `16 00 0A 0A 0A 0A 0A 08` | Optimizes frequency response for children |
| **SPDIF Digital Audio Mute** | `19 02 0A 0A 0A 0A 0A 00` | Hardware digital audio link suppression |
| **Audio Completely Off (Vol 0, Muted)** | `00 01 0A 0A 0A 0A 0A 00` | Complete audio system shutdown |


---

## 13. Central Gateway Body State, EV Controls & Power Supervision (`0x410` / `0x541` / `0x559`)

The Central Gateway (CGW) arbitrates body status, door lock states, power window switches, and vehicle settings between the high-speed powertrain (C-CAN / E-CAN) and the infotainment multimedia network (M-CAN).

In the Mobis STD5W Head Unit MICOM (`dec_micom_sw.bin`), the Central Gateway interface is divided into:
1. **`0x410` (`CGW_USM1`)**: Bidirectional EV user settings menu (USMService IPC command dispatch & CGW telemetry feedback).
2. **`0x541` (`CGW1`)**: Ingested body frame (individual door ajar switches, rear defogger, wiper stalks, and sunroof position).
3. **`0x559` (`CGW4`)**: Ingested comfort & closure frame (power window open/closed status and heated steering wheel active telemetry).
4. **Power State Management (`0x04A000`–`0x04F000`)**: MICOM power state machine tracking Standby, Deep Sleep (`STOP`), Accessory (`ACC MODE`), and Battery Low-Voltage Protection.

---

### 13.1 User Settings & EV Control Dispatch (`0x410` / `CGW_USM1`)

When the user adjusts EV drive settings (i-Pedal, Smart Regenerative Braking, or Virtual Engine Sound System volume) on the infotainment touchscreen, the Head Unit `USMService` dispatches a standard 8-byte command packet on **CAN ID `0x410`**:

#### Command Structure (`USMService.sendEcoVehicle`):
* **Protocol Header (Bytes `D1`–`D4`)**: `0x92, 0x11, 0x11, 0x1B` (`0x111B` = Function ID 4379)
* **Subtype (Byte `D5`)**: Target vehicle subsystem function
* **Setting Value (Byte `D6`)**: Desired parameter / level
* **Padded Trailing Bytes (`D7`–`D8`)**: `0x00, 0x00`

| Function Target | Subtype (`D5`) | Setting Value (`D6`) | Action Description |
| :--- | :---: | :---: | :--- |
| **i-Pedal (One-Pedal Hold)** | `0x0E` | `0x01` | Latch i-Pedal ON (one-pedal driving & full stop hold) |
| **i-Pedal (One-Pedal Hold)** | `0x0E` | `0x00` | Turn i-Pedal OFF |
| **Smart Regenerative Braking** | `0x04` | `0x00` | Radar-guided auto regen OFF |
| **Smart Regenerative Braking** | `0x04` | `0x01` | Smart Regen Gentle (Level 1) |
| **Smart Regenerative Braking** | `0x04` | `0x02` | Smart Regen Medium (Level 2) |
| **Smart Regenerative Braking** | `0x04` | `0x03` | Smart Regen Strong (Level 3) |
| **VESS Speaker Volume** | `0x06` | `0x00` | External Pedestrian Speaker Normal |
| **VESS Speaker Volume** | `0x06` | `0x01` | External Pedestrian Speaker Mute / Off |
| **VESS Speaker Volume** | `0x06` | `0x02` | External Pedestrian Speaker Low |
| **VESS Speaker Volume** | `0x06` | `0x03` | External Pedestrian Speaker High |

#### Live-Verified Smart Regenerative System (`0x4FF` TX → `0x2E2` RX, Bus 0)
Replaces the legacy `0x410` `sendEcoVehicle` subtype `0x04` mapping above (confirmed live on 2023 Kia EV6 GT-Line US). Send **3× command frame @ 40 ms** followed by **3× release `00 00 00 00 00 00 00 00` @ 40 ms** *(no CRC/counter; leaving `D8 = 0x00` confirmed safe — `0x485` Charging Voice Prompts stays untouched)*:

| Control | Setting | `0x4FF` TX Payload (`D2`) | `0x2E2` RX State (5 Hz) |
| :--- | :--- | :--- | :--- |
| **Deceleration Level** | **Slow** | `00 20 00 00 00 00 00 00` (`D2[7:5]=1`) | `D8 & 0x1C == 0x04` (`0x04`) |
| **Deceleration Level** | **Medium** | `00 40 00 00 00 00 00 00` (`D2[7:5]=2`) | `D8 & 0x1C == 0x08` (`0x08`) |
| **Deceleration Level** | **Strong** | `00 60 00 00 00 00 00 00` (`D2[7:5]=3`) | `D8 & 0x1C == 0x0C` (`0x0C`) |
| **Link to Navigation** | **Off (Unchecked)** | `00 08 00 00 00 00 00 00` (`D2[4:3]=1`) | `D7 & 0x0C == 0x04` (`0x04`) |
| **Link to Navigation** | **On (Checked)** | `00 10 00 00 00 00 00 00` (`D2[4:3]=2`) | `D7 & 0x0C == 0x08` (`0x08`) |

#### Telemetry Feedback Broadcast (`CGW_USM1` on `0x410`):
The Central Gateway broadcasts periodic status confirming the active vehicle preferences:
* **`CF_Gway_WlightRValue` (Byte `D3`, Bits 0–1, `mask = 0x03`)**: Welcome mirror unfold on approach (`0x00` = Disabled, `0x02` = Enabled).
* **`CF_Gway_MoodLpRValue` (Byte `D4`, Bits 6–7, `mask = 0xC0`)**: Ambient mood lighting active (`0x00` = Off, `0x40` = On).
* **`CF_Gway_HfreeTrunkRValue` (Byte `D5`, Bits 0–2, `mask = 0x07`)**: Smart hands-free trunk proximity unlock (`0x00` = Disabled, `0x07` = Enabled).
* **`CF_Gway_PasSpkrLvRValue` (Byte `D6`, Bits 0–2, `mask = 0x07`)**: VESS speaker volume status (`0x00` = Normal, `0x01` = Mute, `0x02` = Low, `0x03` = High).

---

### 13.2 Central Gateway Body State Ingestion (`0x541` / `CGW1`)

Broadcast periodically at 100 ms (10 Hz) by the Central Gateway. Precedes `0x542` in the MICOM message descriptor table (`0x010657`, `0x0108E6`, `0x010B75`):

| Byte Index | 1-Based | Bit(s) | Mask | Signal Name | Description / Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `1` | `D2` | Bit 0 | `0x01` | `CF_Gway_DrvDoorSw` | Driver Front Door Ajar: `0` = Closed, `1` = Open |
| `1` | `D2` | Bit 1 | `0x02` | `CF_Gway_RLDoorSw` | Rear-Left Door Ajar: `0` = Closed, `1` = Open |
| `3` | `D4` | Bits 4–7 | `0xF0` | `CF_Gway_WiperStalk` | Wiper stalk switch: `0x00` = Off, `0x10` = Active / Mist / Auto |
| `4` | `D5` | Bit 2 | `0x04` | `CF_Gway_RRDoorSw` | Rear-Right Door Ajar: `0` = Closed, `1` = Open |
| `4` | `D5` | Bit 3 | `0x08` | `CF_Gway_AstDoorSw` | Passenger (Front-Right) Door Ajar: `0` = Closed, `1` = Open |
| `4` | `D5` | Bit 4 | `0x10` | `CF_Gway_RearDefogSw` | Rear Glass Defogger & Heated Side Mirrors: `0` = Off, `1` = Active |
| `7` | `D8` | Bit 1 | `0x02` | `CF_Gway_SunroofStat` | Sunroof Glass State: `0` = Closed, `1` = Open / Venting |

#### Valid Example Payloads (`0x541`):
* **All Doors Closed, Normal Idle**: `00 00 00 00 00 00 00 00`
* **Driver Door Ajar**: `00 01 00 00 00 00 00 00`
* **Passenger Door Open**: `00 00 00 00 08 00 00 00`
* **Rear Defogger & Heated Mirrors Active**: `00 00 00 00 10 00 00 00`
* **Sunroof Open / Venting**: `00 00 00 00 00 00 00 02`
* **Wipers Active / Misting**: `00 00 00 10 00 00 00 00`

---

### 13.3 Power Windows & Heated Steering Wheel (`0x559` / `CGW4`)

Broadcast periodically at 100 ms (10 Hz). Handled by the MICOM body supervision module at flash offsets `0x04186E`, `0x0418B4`, and `0x04A480`:

| Byte Index | 1-Based | Bit(s) | Mask | Signal Name | Description / Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | Bit 4 | `0x10` | `CF_Gway_HtdStrrWhlStat` | Heated Steering Wheel: `0` = Inactive, `1` = Active / Heating |
| `1` | `D2` | Bit 0 | `0x01` | `CF_Gway_DrvWdwStat` | Driver Front Window: `0` = Closed, `1` = Open / Venting |
| `1` | `D2` | Bit 1 | `0x02` | `CF_Gway_RLWdwState` | Rear-Left Window: `0` = Closed, `1` = Open / Venting |
| `1` | `D2` | Bit 2 | `0x04` | `CF_Gway_RRWdwState` | Rear-Right Window: `0` = Closed, `1` = Open / Venting |
| `1` | `D2` | Bit 3 | `0x08` | `CF_Gway_AstWdwStat` | Passenger (Front-Right) Window: `0` = Closed, `1` = Open / Venting |
| `1` | `D2` | Bits 0–3 | `0x0F` | **All Windows Group** | `0x00` = All 4 Closed, `0x0F` = All 4 Open |

#### Valid Example Payloads (`0x559`):
* **All Windows Closed, Heated Wheel Off**: `00 00 00 00 00 00 00 00`
* **Heated Steering Wheel Active**: `10 00 00 00 00 00 00 00`
* **Driver Window Open / Cracked**: `00 01 00 00 00 00 00 00`
* **All 4 Windows Open / Venting**: `00 0F 00 00 00 00 00 00`
* **Heated Steering Wheel On + Front Windows Open**: `10 09 00 00 00 00 00 00`

---

### 13.4 Head Unit MICOM Power Management State Machine

The STD5W MICOM continuously monitors vehicle power rails and CGW body bus activity in tasks executing between `0x04A000` and `0x04F000`:
* **Operating States**:
  - **`STANDBY`**: Infotainment Linux AP suspended; MICOM listening on CAN bus for wake triggers.
  - **`STOP` (Deep Sleep)**: Vehicle locked, bus sleep requested, low-quiescent current mode.
  - **`ACC MODE` (`0x04CF3A`)**: Accessory power enabled (Infotainment display active, powertrain inactive).
  - **`ACC OFF MODE` (`0x04D8DA`)**: Accessory shutdown sequence initiated.
* **Monitored Wake Triggers & Events**:
  - `STOP_PANIC` (`0x0FF550`)
  - `STOP_WLIGHT_ON` (`0x0FF560`): Proximity welcome mirror / puddle lamp activation.
  - `STOP_DOOR_OPEN` / `STANDBY_DOOR_OPEN` (`0x0FF574` / `0x0FF6F4`)
  - `STOP_DOOR_UNLOCK` / `STANDBY_DOOR_UNLOCK` (`0x0FF5F8` / `0x0FF6D8`)
  - `STOP_TRUNK_OPEN` (`0x0FF640`)
  - `STOP_CHARGING` (`0x0FF674`): EV charging session started or terminated.
  - `STOP_REMOTE_ENG_RUN` (`0x0FF6AC`): Remote climate / high-voltage contactor pre-run.
  - `BATT_AUTO_CUT_PREWRNG` (`0x0FF658`): 12V auxiliary battery discharge warning / auto-cut protection.


---

## 14. Cockpit Physical Controls & Steering Wheel Switches (`0x4A2` / `0x448` / `0x651` / `0x1CF`)

Cockpit physical interaction encompasses both **downstream command transmission** from the Head Unit MICOM (`ALL_HU_CNTL_E_01` on CAN ID `0x4A2`) and **upstream button ingestion** from steering wheel clockspring switches (`0x448`, `0x1CF`) and console rotary encoders (`0x651`).

---

### 14.1 Head Unit Master Cockpit Actuator (`0x4A2`, Jump Table @ `0x06C01E`)

CAN ID `0x4A2` (Bus 0 M-CAN, `DLC=8`) carries all 14 active MICOM cockpit/body TX signals. **ROM Boot Init (`0x109AC8`)**: `00 03 F0 00 00 00 00 00` | **Post-Pulse Idle Baseline (`0x6C1C6..0x6C22E`)**: **`00 03 FC F0 FF FF FF 00`** (all active fields reset to all-1s; `D3=0xFF`, `D4=0xF3` are also idle-safe because unused bits have 0 callers):

| 0-Based / `[1-Based]` | Width | Verified Firmware Signal | Reset / Idle | Live & Firmware Values |
| :--- | :---: | :--- | :---: | :--- |
| `B0` `[D1]` | 4×1b | **DEAD / UNCALLED** (0 callers in EV6 ROM — no IMS TX) | `0` | Unused |
| `B1:0x03` `[D2:0x03]` | 2b | `C_TeleHeatingCmdIBOX` | `3` (`0x03`) | Always keep `0x03` idle |
| `B2:0x0C/0x30/0xC0` `[D3]` | 3×2b | `profileId` / `StrgWhlHeating` / `DefoggerHeating` | `0xFC` (`0xFF`) | *(Live EV6 wheel/defog uses `0x4A1`)* |
| **`B3:0x30` `[D4:0x30]`** | 2b | **`HU_CDMOpenCmd` (Charge Port Door)** | **`3` (`0x30`)** | **Live EV6**: `0x10`=Open (`D4=0xD0`), `0x20`=Close (`D4=0xE0`) → `0xF0` release; RX **`0x3AA D5:0x06`** (`0x02`=Open, `0x04`=Closed) |
| `B3:0xC0` `[D4:0xC0]` | 2b | `C_PreCrankReq` (sent before lock/unlock pulses) | `3` (`0xC0`) | Always keep `0xC0` when not locking |
| **`B4:0xF0 / 0x0F` `[D5]`** | 2×4b | **Driver / Passenger Seat Comfort** | `0xFF` | `2`=Off, `3/4/5`=Cool L/M/H, `6/7/8`=Heat L/M/H, `F`=Idle |
| **`B5:0xF0 / 0x0F` `[D6]`** | 2×4b | **Rear Left / Rear Right Seat Heat** (`FUN_0006ad34`) | `0xFF` | `2`=Off, `6`=Heat Low, `8`=Heat High, `F`=Idle |
| `B6:0x03 / 0x0C` `[D7]` | 2×2b | `C_HazardFromIBOX` / `C_PanicFromIBOX` | `0x0F` | *(Previous §14.1 `D7=0x01/0x02` was Hazard, NOT Charge Port!)* |
| **`B6:0x30 / 0xC0` `[D7]`** | 2×2b | **`C_CtrlDrUnlockRlyIBOX` / `C_CtrlDrLockRlyIBOX`** | `0xF0` | Multi-step lock/unlock bursts preserving `D2=0x03, D3=0xFF, D5=0xFF, D6=0xFF` |

---

### 14.2 Steering Wheel Media & Menu Switches (`0x448` / `CLU_HU_PE_01`)

Firmware disassembly (`FUN_000469a8`, `cases 0xE6..0xEE`) proves `0x448` uses **9 independent, non-overlapping 2-bit slots** (`0=release, 1=press, 2=hold`) with zero Hyundai/Kia branching in EV6 MICOM:
* `D3:0x03` → key `0x08` (`sw_speak`), `D3:0x0C` → key `0x0A` (`sw_call`), `D3:0xC0` → key `0x04` (`sw_mode`)
* `D4:0x03` → key `0x05` (**Mute**), `D4:0x0C` → key `0x03` (`sw_seek` Down), `D4:0x30` → key `0x02` (**Vol Up**), `D4:0xC0` → key `0x07` (**Vol Down**)
* `D5:0x03` → key `0x06` (`sw_seek` Up), `D5:0x0C` (`sw_page`), `D6:0x30` → key `0x0B` (**Custom/Star**), `D7:0x03/0x0C/0x30` (`sw_menu`).

The Instrument Cluster digitizes the steering wheel clockspring resistance ladder and broadcasts physical button presses on CAN ID `0x448` (`CLU_HU_PE_01`) at 100 ms:

| Signal Name | Byte | Bit(s) | Mask | Value Meaning |
| :--- | :---: | :---: | :---: | :--- |
| `CF_Clu_CallSw` | `D3` | Bit 2 | `0x04` | `1` = Phone Call / Answer Pressed (verified live on 2023 Kia EV6) |
| `CF_Clu_ModeSw` | `D3` | Bit 6 | `0x40` | `1` = Mode Button Pressed (Cycle AM/FM/Media/CarPlay) |
| `CF_Clu_VolMute` / `CF_Clu_VoiceSw` | `D4` | Bit 0 | `0x01` | `1` = Volume Press / Mute on 2023 Kia EV6 (`0x01 -> 0x00`); Voice Recognition on legacy mapping |
| `CF_Clu_SeekDown` | `D4` | Bit 2 | `0x04` | `1` = Seek / Track Down Pressed |
| `CF_Clu_SeekUp` / `CF_Clu_VolUp` (EV6) | `D4` | Bit 4 | `0x10` | `1` = Seek / Track Up Pressed (also reported on 2023 Kia EV6 Vol Up) |
| `CF_Clu_VolDown` (EV6) | `D4` | Bit 6 | `0x40` | `1` = Volume Toggle Down Pressed (2023 Kia EV6) |
| `CF_Clu_VolUp` (Hyundai/Genesis) | `D5` | Bit 0 | `0x01` | `1` = Volume Toggle Up Pressed (Ioniq 5/6, GV60) |
| `CF_Clu_PageSw` / `CF_Clu_VolMute` | `D5` | Bit 2 | `0x04` | `1` = Cluster Page Button Pressed (verified live on 2023 Kia EV6); Vol Mute on Ioniq 5/6 |
| `CF_Clu_VolDown` (Hyundai/Genesis) | `D5` | Bit 6 | `0x40` | `1` = Volume Toggle Down Pressed (Ioniq 5/6, GV60) |
| `CF_Clu_CustomSw` | `D6` | Bit 4 | `0x10` | `1` = Custom Star Button (★) Pressed |
| `CF_Clu_MenuDown` | `D7` | Bit 0 | `0x01` | `1` = Cluster Menu Toggle Down |
| `CF_Clu_MenuUp` | `D7` | Bit 2 | `0x04` | `1` = Cluster Menu Toggle Up (verified live on 2023 Kia EV6) |
| `CF_Clu_MenuOk` | `D7` | Bit 4 | `0x10` | `1` = Cluster Menu OK / Select Pressed In |

#### Valid Example Payloads (`0x448`):
* **No Buttons Pressed (Idle)**: `00 00 00 00 00 00 00 00`
* **Volume Up Pressed**: `00 00 00 00 01 00 00 00`
* **Volume Down Pressed**: `00 00 00 00 40 00 00 00`
* **Volume Mute Pressed**: `00 00 00 00 04 00 00 00`
* **Seek / Skip Up Pressed**: `00 00 00 10 00 00 00 00`
* **Custom Star (★) Pressed**: `00 00 00 00 00 10 00 00`
* **Voice Assistant Pressed**: `00 00 00 01 00 00 00 00`
* **Mode Button Pressed**: `00 00 40 00 00 00 00 00`

---

### 14.3 Rotary Encoder Knobs & Center Switches (`0x651` / `HU_ROTARY_KNOB`)

The infotainment display center knobs transmit discrete momentary press states on CAN ID `0x651`:
* **Volume Knob Center Press (Power / Audio Mute)**: Byte `D2`, Bit 6 (`mask = 0x40`): `0x40` = Pressed, `0x00` = Released.
  * Verified Payload: `00 40 00 00 00 00 00 00`
* **Tuner / File Scroll Center Press**: Byte `D4`, Bit 6 (`mask = 0x40`): `0x40` = Pressed, `0x00` = Released.
  * Verified Payload: `00 00 00 40 00 00 00 00`

---

### 14.4 Steering Wheel Regenerative Braking Paddles & ADAS (`0x1CF`)

The steering column paddles and cruise control cluster broadcast at 10 ms (100 Hz) on CAN ID `0x1CF`:
* **Left Regenerative Paddle (Pull & Hold)**: Byte `D4`, Bit 7 (`mask = 0x80`): `0x80` = Pulled (Max regen deceleration / stop).
* **Right Regenerative Paddle (Pull & Hold)**: Byte `D4`, Bit 5 (`mask = 0x20`): `0x20` = Pulled (Coast / regen level decrease).
* **Adaptive Cruise Control Button**: Byte `D3`, Bit 7 (`mask = 0x80`): `0x80` = Cruise toggled.
* **Distance Gap Cycle Button**: Byte `D3`, Bits 4–5 (`mask = 0x30`): `0x30` = Following distance adjusted.
* **Resume / Accelerate (+) Toggle**: Byte `D3`, Bit 4 (`mask = 0x10`): `0x10` = Accel toggle pushed up.
* **Set / Decelerate (-) Toggle**: Byte `D3`, Bit 5 (`mask = 0x20`): `0x20` = Decel toggle pushed down.


---

## 15. Virtual Engine Sound System (VESS) & EV Charging Voice Prompts (`0x387` / `0x4FF` / `0x485`)

The Virtual Engine Sound System (VESS) generates synthesized external acoustic alerts through a waterproof speaker assembly mounted behind the front bumper fascia. It ensures compliance with pedestrian safety regulations (FMVSS 141 / UNECE R138) by emitting forward low-speed motor hums, reverse warning chimes, and EV charging status voice announcements.

In the Mobis STD5W Head Unit MICOM (`dec_micom_sw.bin`), CAN ID `0x0387` is registered in the primary CAN dispatch table at `0x0FDED7` alongside `0x039B` (`TMU_01`), sharing message descriptor offset `0x160C`.

---

### 15.1 Real-Time Acoustic Telemetry (`0x387` / `VESS_01`)

Broadcast periodically at 100 ms (10 Hz) by the external VESS ECU (DLC: 8):

| Byte Index | 1-Based | Bit(s) | Mask | Signal Name | Description / Valid States |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | Bits 0–3 | `0x0F` | `CF_Vess_Mod` | **Acoustic Operating Mode**:<br>`0x00`: Sound Inactive / Standby (Vehicle in Park or speed > 30 km/h)<br>`0x01`: Forward Driving Synthesized Hum Active (0–30 km/h)<br>`0x02`: Reverse Warning Chime Active (Transmission in `R`)<br>`0x03`: EV Charging Voice Announcement Active<br>`0x04`: Welcome / Goodbye Chime Sequence |
| `0` | `D1` | Bits 4–7 | `0xF0` | `CF_Vess_Vol` | **Sound Pressure Level Output**:<br>`0x00`: Muted / Sound Off<br>`0x10`: Level 1 (Low Volume)<br>`0x20`: Level 2 (Standard / Normal Volume)<br>`0x30`: Level 3 (High Volume) |
| `1` | `D2` | Bits 0–3 | `0x0F` | `CF_Vess_Stat` | **Hardware & Speaker Diagnostic Status**:<br>`0x00`: Normal / No Fault<br>`0x01`: External Speaker Disconnected / Open Circuit<br>`0x02`: Speaker Output Short to Ground<br>`0x04`: Internal ECU Thermal Fault / Hardware Error |
| `2` | `D3` | Bits 0–3 | `0x0F` | `CF_Vess_ChgStat` | **Charging Notification Audio State**:<br>`0x00`: Idle / Normal<br>`0x01`: Plug Insertion Audio Chime<br>`0x02`: Fast DC Charging Voice Announcement ("Charging Started")<br>`0x03`: Scheduled Charging Confirmation Chime |

---

### 15.2 Valid Message Payloads on `0x387`

| Vehicle State / Event | Payload (`0x387`) | Active Acoustic Output |
| :--- | :---: | :--- |
| **Forward Driving (0–30 km/h, Normal Volume)** | `21 00 00 00 00 00 00 00` | Forward synthesized EV motor hum (`Vol = 2`, `Mode = 1`) |
| **Reverse Warning Chime (Gear in R)** | `22 00 00 00 00 00 00 00` | Intermittent pedestrian reverse beeper (`Vol = 2`, `Mode = 2`) |
| **EV Charging Started Voice Announcement** | `23 00 02 00 00 00 00 00` | Voice prompt: "Charging Started" (`Vol = 2`, `Mode = 3`) |
| **Standby / Silent Idle (Parked, Ready)** | `20 00 00 00 00 00 00 00` | System active, speaker silent (`Vol = 2`, `Mode = 0`) |
| **Forward Driving (Low Volume Preset)** | `11 00 00 00 00 00 00 00` | Quiet forward synthesized hum (`Vol = 1`, `Mode = 1`) |
| **Forward Driving (High Volume Preset)** | `31 00 00 00 00 00 00 00` | Maximum forward pedestrian alert (`Vol = 3`, `Mode = 1`) |
| **Muted by User Preference** | `01 00 00 00 00 00 00 00` | Forward drive sound suppressed (`Vol = 0`, `Mode = 1`) |
| **Speaker Open Circuit Fault** | `20 01 00 00 00 00 00 00` | Diagnostic alert: Front speaker disconnected (`Stat = 1`) |

---

### 15.3 Live-Confirmed EV Charging Voice Prompts (`0x4FF` TX → `0x485` RX, Bus 0)

On E-GMP (live-confirmed on 2023 US Kia EV6 GT-Line, `SetVESSGuideModeLevelState`), **EV Charging Voice Prompts** (spoken *"Charging started"* / *"Charging completed"* announcements through the exterior VESS speaker) are controlled on **`0x4FF` Byte `D8[3:1]`** (`mask = 0x0E`, idle `00 00 00 00 00 00 0F 0E`; 3× command + 3× release at 40 ms) and confirmed at 1 Hz on **`0x485` Byte `D2[7:5]`** (`mask = 0xE0`):

| Option | Raw Value | TX (`0x4FF`, 3× cmd + 3× `00 00 00 00 00 00 0F 0E`) | RX (`0x485`, `D2 & 0xE0`) |
| :--- | :---: | :---: | :---: |
| **Off** | `6` | `00 00 00 00 00 00 0F 0C` | `0xC0` |
| **Low** | `1` | `00 00 00 00 00 00 0F 02` | `0x20` |
| **Medium** | `2` | `00 00 00 00 00 00 0F 04` | `0x40` |
| **High** | `3` | `00 00 00 00 00 00 0F 06` | `0x60` |

> **Note**: The separate **Pedestrian Driving Hum Level** (`SetVESSControl` on `0x43C` `D1[7:5]` → `0x485` `D1[5:3]`: `1`=Soft, `2`=Normal, `3`=Strong) is locked/disabled (`0`) on US FMVSS 141 vehicles. The legacy `0x410` `[92 11 11 1B 06 ...]` payload has no effect on E-GMP.

#### Live-Verified EV Charge Port Connector Auto-Lock (`0x43C` TX → `0x19C` RX, Bus 0)
Confirmed live on 2023 Kia EV6 GT-Line US (replaces non-updating `0x30C`). Send **3× command @ 40 ms** followed by **3× idle release `E0 00 07 00 00 00 00 00`** *(no CRC/counter)*. RX state is on **`0x19C` `D7`** with **`mask = 0x07`** (required because `D7` bit 3 `0x08` toggles independently: `0x01`/`0x09`, `0x02`, `0x0B`):

| Mode | `0x43C` TX Payload (`D3[7:5]`) | `0x19C` RX State (`D7 & 0x07`) |
| :--- | :--- | :---: |
| **While Charging** | `E0 00 27 00 00 00 00 00` (`val=1`) | `0x01` (`0x01` / `0x09`) |
| **Always** | `E0 00 47 00 00 00 00 00` (`val=2`) | `0x02` |
| **Do Not Lock** | `E0 00 67 00 00 00 00 00` (`val=3`) | `0x03` (`0x0B`) |


---

## 16. Navigation & Head-Up Display Turn-by-Turn Guidance (`0x4CC` / `0x4E8` / `0x63E` / `0x640` / `0x642` & AR-HUD ADASIS v2.3)

Empirically verified against Mobis STD5W Head Unit MICOM firmware (`dec_micom_sw.bin`, `FUN_0007417C` / `FUN_00074aac` / `FUN_000cfcd8`), decompiled `ClusterService.java` / `Navigation.java` / `HeadUpUtils.java`, and live Kia EV6 M-CAN route-guidance captures (`ev6-7-7-26.csv`, `ev6-7-7-26_logs_2.csv`).

> [!IMPORTANT]
> **Standard (`0x02`) vs. AR (`0x03`) HUD Mode Parity:**
> * Unlike Audio Tracks (where Android transmits a separate 128-byte `0x684` Title+Artist frame alongside the mirrored `0x664..0x677` channels), **there is no separate "AR-only" 2D TBT text/icon ISO-TP channel**.
> * Neither `ClusterService` nor the navigation stack reads `HUD_ModeStatus` (`USMService.getHUD_ModeStatus()` is only read by `VehicleSettings` / `HeadUpUtils.java`).
> * Both Standard (`0x02`) and AR (`0x03`) HUD modes consume the **exact same core 2D TBT set** (`0x4CC`, `0x4E8`, `0x63E`, `0x640`, `0x642`, `0x6E7`→`0x6DF`, `0x680`→`0x681`).
>
> **Legacy / Non-E-GMP ID Corrections:**
> * **`0x29B`** on E-GMP EV6 is an 8-byte **camera** frame (`ALL_HU_AVM_E_02`, `FUN_0004F320`), **not** HUD navigation.
> * **`0x29C`** does **not** exist in the EV6 MICOM TX/RX tables or live M-CAN captures; HUD on/off, height, and brightness settings use internal MICOM IPC (`0x1101`–`0x1123`), not CAN frames.
> * **`0x386`** stays completely static (`02 01 00 00 00 00 00 00`) during active EV6 route guidance and does not carry HUD TBT data.
> * **`0x6E2` / `0x6C0`** are legacy Gen 2 ISO-TP IDs (0 packets on E-GMP).

---

### 16.1 Primary TBT Frame (`0x4CC` / `TBT_INFO`, M-CAN, 8 bytes, 100 ms)

Replaces legacy `0x115` (`HU_CLU_PE_02`). Note that `ClusterService` sends big-endian fields over IPC, and the EV6 MICOM converts them to **little-endian** and swaps `D7` nibbles before transmitting `0x4CC` on M-CAN:

| Byte Index | 1-Based | Bit(s) / Width | Signal Name | Description / Values |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | 8-bit (`0xFF`) | `TBT_Display_Type` | OEM `Navigation.DisplayType`: `0x00`=No Symbol, `0x02`=Direct to Dest, `0x03`=Arrived, `0x04`=Near Dest, `0x08`=No Route Guidance (Compass), `0x09`=Calc Route, `0x0B`=Follow Street, `0x0C`=Change Lane, `0x0D`=Turn (angle in `D4`), `0x11`=Exit Right, `0x12`=Exit Left, `0x19`=Fork 2-Way, `0x1A`=Fork 3-Way, `0x1B`=Roundabout RHT, `0x1C`=Roundabout LHT, `0x1F`=U-Turn, `0x43`/`0x46`/`0x70`=Extended E-GMP guidance |
| `1–2` | `D2–D3` | 16-bit LE | `TBT_Side_Street` | Side street bitmask (`D2` low, `D3` high; `0x0000` normal, `0xFFFF` invalid) |
| `3` | `D4` | 8-bit (`0xFF`) | `TBT_Direction` | Turn/heading angle `0`–`47` (`degrees / 7.5`; e.g., `0x0C`=90° right, `0x24`=270° left) |
| `4–5` | `D5–D6` | 16-bit LE | `TBT_Distance` | Distance integer (`D5` low, `D6` high; `0xFFFF` = invalid/hidden) |
| `6` | `D7` | Bits 7–4 / 3–0 | `Combi_Side_Street` / `Scale_Unit` | High nibble: combined side street. Low nibble: `0`=m, `1`=km, `2`=mi, `3`=ft, `15` (`0xF`)=invalid |
| `7` | `D8` | Bits 7–4 / 3–0 | `Distance_Tenths` / Unused | High nibble: tenths digit (`0`–`9`, `0xF`=invalid). Low nibble: unused (`0`) |

**Empirical Live EV6 Examples (`0x4CC`):**
* Idle / Compass: `08 00 00 27 00 00 03 00` or `09 FF FF 00 FF FF 0F F0`
* Right Turn in 150 ft: `0D 00 00 0C 96 00 03 00` (`D1=0x0D` Turn, `D4=0x0C` 90°, `D5–D6=0x0096` LE = 150, `D7=0x03` ft)
* Active Guidance 1.9 mi: `46 00 00 00 01 00 02 90` (`D5–D6=0x0001` LE = 1, `D7=0x02` mi, `D8=0x90` = `.9`)

---

### 16.2 Companion TBT Frames (`0x4E8`, `0x63E`, `0x640`, `0x642`, `0x644`, M-CAN, 8 bytes)

* **`0x4E8` (`TBT_SUB_INFO`)**: Carries remaining trip distance, ETA hours/minutes, compass heading, and destination flag:
  * `D1` (`0`): `(distance_tenths << 4) | distance_unit` (`0xFF` when invalid)
  * `D2` (`1`): ETA hours (`0xFF` invalid)
  * `D3` (`2`): ETA minutes (`0xFF` invalid)
  * `D4` (`3`): Compass heading `0`–`47` (`0x3F` invalid)
  * `D5–D6` (`4–5`): Remaining distance integer, 16-bit LE (`0xFFFF` invalid)
  * `D7` (`6`): High nibble status (`0x50` active), low nibble destination flag (`0`=Destination, `1–4`=Blue 1–4, `0xF`=None)
  * `D8` (`7`): `0x00`
  * Idle: `FF FF FF 3F FF FF FF 00`
* **`0x63E` (`TBT_SUB_INFO2_C`, Function `2` via `sendTBTSubInfo2C`, 200 ms)**: Carries Point 1 & Point 2 (**HUD distance**) — **both** points must be populated for the windshield HUD to render TBT:
  * `D1` (`0`): Point 1 `(tenths << 4) | unit` (`0xFF` invalid)
  * `D2` (`1`): Point 2 **`(unit << 4) | tenths`** (**nibbles swapped vs. `D1`**; `0xFF` invalid — proven by live EV6 `F3 3F FF FF FF FF 00 00` transition and `03 30 C8 00 C8 00 00 00` active 200 ft frames)
  * `D3–D4` (`2–3`): Point 1 distance integer, 16-bit LE (`0xFFFF` invalid)
  * `D5–D6` (`4–5`): Point 2 (**HUD**) distance integer, 16-bit LE (`0xFFFF` invalid)
  * `D7–D8` (`6–7`): `0x00 0x00`
  * Empirical Active (200 ft): `03 30 C8 00 C8 00 00 00` | Empirical Active (1.9 mi / 100 ft): `92 30 01 00 64 00 00 00` | Idle: `FF FF FF FF FF FF 00 00`
* **`0x640` (`REMAINDIS` / `ROADEVENTINFO_C` / `TBT_TRAP_INFO`)**: Empirically verified in live EV6 captures to carry remaining maneuver distance, road event alerts, and the **E-GMP proximity countdown bar graph**:
  * `D1–D2` (`0–1`): `remained_distance` integer, 16-bit LE (`0xFFFF` invalid)
  * `D3` (`2`): `(scale_unit << 4) | under_decimal` (`0xFF` invalid; note MICOM swaps nibbles vs. `0x4E8`/`0x63E`, e.g., `0x30` = ft `.0`, `0x23` = mi `.3`)
  * `D4` (`3`): Low bits `[1:0]` = `nv_display_TG` (`0x00` normal); high nibble `[7:4]` = `ROADEVENTINFO_C` (`0x0` idle)
  * `D5–D7` (`4–6`): `ROADEVENTINFO_C` (`FF FF FF` idle)
  * `D8` (`7`): **`TBT_TRAP_INFO` `barGraphLevel`** — proximity countdown bar graph `0`–`100` in 10% increments (`0x00` hidden, `0x0A`=10% ... `0x64`=100%; verified all 11 steps `0x00..0x64` in `ev6-7-7-26_logs_2.csv`)
  * Empirical Active Example (850 ft, 50% bar): `52 03 30 00 FF FF FF 32` | Idle: `FF FF FF 00 FF FF FF 00`
* **`0x642` (`CLU_PE_E_14`)**: Advanced junction / pattern guidance (`ClusterService.updateCluDataNew_14`):
  * `D1–D2` (`0–1`): `advanced_tbt_display` (16-bit LE)
  * `D3–D4` (`2–3`): `advanced_tbt_direction` (16-bit LE)
  * `D5–D6` (`4–5`): `advanced_tbt_direction1` (16-bit LE)
  * `D7` (`6`): `pattern_guide_lane`
  * `D8` (`7`): `(pattern_guide_color & 0x0F) << 4`
  * Empirical Active Neutral: `00 00 FF FF FF FF 00 00` | Idle: `FF FF FF FF FF FF 00 00`
  * `hud_nav` suppresses factory `0x642` in MITM mode and transmits the neutral active frame so factory junction patterns do not bleed over third-party guidance.
* **`0x644` (`THEME_E_01`)**: Event-driven TBT/HUD color theme (`ClusterService.updateThemeData_01`):
  * `D1` (`0`): `(pattern_branch_color << 4) | lane_info_color`
  * `D2` (`1`): `(tbt_arrow_color << 4) | car_mark_color`
  * `D3` (`2`): `(route_color << 4) | bar_graph_color`
  * Intentionally passed through by `hud_nav` MITM so drive-mode TBT color themes remain intact.
* **`0x4F2` (`All_HU_CLU_PE_05`, 1 Hz idle / 5 Hz active nav from Head Unit)**: Carries `HU_NaviStatus` (`D3:0x30`, 0-indexed `D2[5:4]`, corresponding to `ClusterService.updateOperationStatus`) alongside `HU_LanguageInfo` (`D1`), `HU_WelcomeReady` (`D3:0x03`), `HU_NaviDisp` (`D3:0xC0`), `HU_NaviCamSettingStatus` (`D5`), `EV_HU_EVSUPPORT_C` (`D6:0x03`), and 10-bit backlight PWM (`D7:0xC0+D8`):
  * Empirical Idle (no route): `FF FF CD FF FF 03 00 00` (`D3 = 0xCD`, `HU_NaviStatus = 0`)
  * Empirical Active Guidance: `D3 = 0xDD` (`HU_NaviStatus = 1`, `D3:0x30 = 0x10`)
  * `hud_nav` patches `0x4F2` `D3:0x30` in-place (`FWD_MODIFIED`) to `0x10` while guidance is active (and emits an immediate cloned frame on activation/clear) so the HUD ECU enables TBT rendering without clobbering sibling fields.
* **`0x4D8` (Head Unit Status, 200 ms / 5 Hz from Head Unit)**: Flipped by MICOM `FUN_00074aac` together with `0x4CC` and `0x4F2`; carries nav-active status bits in 1-based `D1[7:6]` (`0xC0`) and `D1[1:0]` (`0x03`, mask `0xC3`) alongside RSPA HMI (`D3`–`D5`), Hazard (`D6[5:4]`), and Driver Profile (`D6[3:0]`):
  * Empirical Idle (no route): `C3 3C F6 F0 C0 FF FE 3C` (`D1 = 0xC3`, `D1[7:6]=3`, `D1[1:0]=3`)
  * Empirical Active Guidance: `41 10 F0 F0 40 F2 FE 3C` (`D1 = 0x41`, `D1[7:6]=1`, `D1[1:0]=1`)
  * `hud_nav` patches `0x4D8` `D1` in-place (`(D1 & ~0xC3) | 0x41`, `FWD_MODIFIED`) while guidance is active and emits an immediate kick/restore clone on activation and clear without clobbering `D1[5:2]` or `D2`–`D8`.

---

### 16.3 Mirrored ISO-TP Street Name & Multi-Lane Guidance Channels (M-CAN)

The EV6 Head Unit transmits identical mirrored ISO 15765-2 payloads (padded with `0xAA`) to both the Instrument Cluster and Windshield HUD:

| Function | Cluster TX / FC | HUD TX / FC | Payload Format |
| :--- | :---: | :---: | :--- |
| **Crossroad / Street Name** | `0x6E7` / `0x6C5` | `0x6DF` / `0x6F4` | Byte 0 = `0xF0` + UTF-16LE road name (clear: 3-byte SF `F0 00 00`) |
| **Turn List / Next Junction** | `0x6E7` / `0x6C5` | `0x6DF` / `0x6F4` | Byte 0 = `0xF2` + header + UTF-16LE text (clear: 3-byte SF `F2 00 00`) |
| **Destination Name** | `0x6E7` / `0x6C5` | `0x6DF` / `0x6F4` | Byte 0 = `0xF4`, Byte 1 = `(type << 4)` + UTF-16LE name (clear: `F4 00 00`) |
| **Multi-Lane Guidance** | `0x680` / `0x6D0` | `0x681` / `0x6AA` | 81-byte (`0x51`) payload: Byte 0 = `0xF1`, Byte 1 = `num_lanes`, Byte 2 = `0x00`, Bytes `3..18` = per-lane status (`0x01`=recommended, `0x03`=normal), Bytes `19..66` = 16×3-byte lane arrow codes (clear: `F1 00 00...`) |

---

### 16.4 AR-HUD Mode & ADASIS v2.3 Electronic Horizon (`0x661`, `0x4B4`–`0x4C1`, `0x4DC`, `0x4DE`)

In AR Mode (`0x03`), the AR-HUD ECU renders **world-locked 3D turn arrows on the road** by fusing an **ADASIS v2.3 Electronic Horizon** stream from the Head Unit with front camera (`FR_CMR_*`) and front radar (`FR_RDR_*`) kinematics:

* **AR-HUD Handshake RX (`0x661`, M-CAN, DLC 5, HUD → AVN)**:
  * Verified in `dec_micom_sw.bin` (`rxsig 5`, read by `FUN_000cfcd8` in `FUN_00074aac` `case 0x2e`) and live EV6 logs (`AB 08 00 3F 00`).
  * Bytes **`D4–D5`** (`0`-indexed `D3..D4`, 16-bit LE) carry **`HUD_REQUIRED_ADASMAP_MSG`** (`Navigation.HANDSHAKING_RX.HUD_REQUIRED_ADASMAP_MSG = 7`; live EV6 value `0x003F`).
* **ADASIS v2.3 Electronic Horizon TX Stream (AVN → M-CAN, `FUN_0007417c` `case 0x31..0x3D`)**:

| CAN ID | MICOM / `Navigation.Func` Name | Role |
| :---: | :--- | :--- |
| **`0x4B4`** | `V2_3_POS_PE` | Live vehicle position/offset along the active route path |
| **`0x4B5`** | `V2_3_PATH_PE_00` | Path geometry, turn angle, lane count, slope |
| **`0x4B8`** | `V2_3_META_E` | Horizon metadata (country, units, driving side, protocol version) |
| **`0x4B9`** | `V2_3_SEG_E` | Upcoming road segment attributes |
| **`0x4BA`–`0x4BD`** | `V2_3_PROSHORT_E_00..02` | Short profile points (curvature, speed limits, heading) |
| **`0x4BE`** | `V2_3_PROLONG_E` | Long profile attributes |
| **`0x4BF`** | `V2_3_STUB_E` | Upcoming intersection branches / stubs |
| **`0x4C1`** | `V2_3_SEG_SUB_E` | Extended segment attributes |
| **`0x4DC`** | `V2_3_PROSHORT_SUB_E` | Extended short profile attributes |
| **`0x4DE`** | `V2_3_PROLONG_SUB_E` | Extended long profile attributes |

> [!NOTE]
> **Practical Implications & MITM Dual-Route Handling in `can-do`:**
> 1. Third-party `hud_nav` TBT injection (`0x4CC`/`0x4E8`/`0x63E`/`0x640`/`0x642` + `0x6E7`/`0x6DF` + `0x680`/`0x681`) works identically in both Standard and AR HUD modes for the 2D arrow, distance, proximity bar graph, street name, and multi-lane guidance.
> 2. Floating 3D world-projected AR turn chevrons are **not** generated from `0x4CC` alone—they require a live ADASIS v2.3 horizon synchronized with vehicle kinematics.
> 3. **Dual-Route Conflict Protection (`ar_horizon` = `"auto"` default):** Because ADAS_DRV (HDA2/NSCC-C), FR_CMR (ISLA), and VCU (Smart Regen Link-to-Nav) also consume the Head Unit's continuous ADASIS v2.3 stream when no factory route is active, `hud_nav_fwd()` does **not** unconditionally block ADASIS v2.3. Instead, it sniffs source-bus `0x4CC` to detect whether factory navigation simultaneously has an active route: when idle, ADASIS v2.3 passes through untouched; when a factory route is active concurrently with third-party `hud_nav`, ADASIS v2.3 (`0x4B4`–`0x4C1`, `0x4DC`, `0x4DE`) is automatically suppressed (configurable via `ar_horizon`: `"auto"`, `"passthrough"`, or `"block"`, and inspectable via `GET /api/nav`).

---

### 16.5 Speed Limits, Cameras, Hazard Zones & Cluster Display Frames (`0x4A3`, `0x4A4`, `0x4E7`, `0x641`, `0x63F`, `0x643`, M-CAN, DLC 8)

Decoded bit-for-bit from Mobis STD5W MICOM firmware `dec_micom_sw.bin` (`IlTxDefaultInitValue` @ `0x109AC8`, `IlTxValidBits` @ `0x109C40`), `FUN_0004dd7e` / `FUN_0007417c`, and Android `ClusterService.smali` / `ClusterService$NaviCluster.smali`. All 6 frames are **Bus 0 M-CAN TX (`DLC = 8`)**.

#### 16.5.1 `0x643` — Cluster Dynamic Weather & GPS Time (`HU_WeatherInfo`, `h=56`)
* **ROM Init:** `00 FC FF FF FF FF F3 00` | **Valid Mask:** `FF FF FF FF FF FF F3 00`
* **Source:** `FUN_0004dd7e case 0x14` ↔ `ClusterService.sendClusterWeatherInfoNew()`

| Byte & Mask (`0`-based / `[1-based]`) | Width | Field | Description / Values |
| :--- | :---: | :--- | :--- |
| **`B0:0xFF + B1:0x03`** `[D1..D2]` | 10b | `precipitation` | `0..1023` |
| **`B1:0x3C`** `[D2:0x3C]` | 4b | `weatherType` | Primary weather condition enum |
| **`B1:0xC0`** `[D2:0xC0]` | 2b | `GpsYear_century` | `0`=2000–2099, `1`=2100–2199, `2`=2200–2299, `3`=other |
| **`B2:0x7F`** `[D3:0x7F]` | 7b | `GpsYear` | `year - 2000` (`0x7F` if `< 2000`) |
| **`B2:0x80 + B3:0x07`** `[D3..D4]` | 4b | `GpsMonth` | `1..12` |
| **`B3:0xF8 + B4:0x01`** `[D4..D5]` | 6b | `GpsDay` | `1..31` |
| **`B4:0x3E`** `[D5:0x3E]` | 5b | `GpsHour` | `0..23` |
| **`B4:0xC0 + B5:0x0F`** `[D5..D6]` | 6b | `GpsMinute` | `0..59` |
| **`B5:0xF0 + B6:0x03`** `[D6..D7]` | 6b | `GpsSecond` | `0..59` |
| **`B6:0xF0`** `[D7:0xF0]` | 4b | `weatherTypeNew` | Extended weather condition enum |

#### 16.5.2 `0x63F` — Cluster Blue Light Filter (`HU_CLU_BlueLight`, `h=60`)
* **ROM Init:** `00 FF 00 C0 FF 00 00 00` | **Valid Mask:** `00 FF FF CF FF 00 00 00`
* **Source:** `FUN_0004dd7e case 0x18` ↔ `ClusterService.updateBlueLightInfo(blueLightLvl, blueLightSta)`

| Byte & Mask (`0`-based / `[1-based]`) | Width | Field | Description / Values |
| :--- | :---: | :--- | :--- |
| **`B1:0xF0`** `[D2:0xF0]` | 4b | `blueLightLvl` | Blue light filter intensity level (`0..15`) |
| **`B3:0x0C`** `[D4:0x0C]` | 2b | `blueLightSta` | Blue light filter ON/OFF state (`0`=Off, `1`=On) |
| *Shared sibling bits (preserve!)* | — | `B1:0x0F` (`HD_SPS_ChannelNo`), `B2:0xFF+B3:0x03`, `B3:0xC0+B4:0xFF` (`SXM_ChannelNo`) | Must be patched in-place in MITM (`FWD_MODIFIED`) or cloned from cached live HU frame |

#### 16.5.3 `0x4A3` — Speed Limit Info (`SLIF_INFO`, `h=127`)
* **ROM Init:** `FF FF FF FB FE FF 00 00` | **Valid Mask:** `FF FF FF FB FE FF 00 00`
* **Source:** `FUN_0007417c case 6` ↔ `NaviCluster.updateSLIFNaviInformation()`

| Byte & Mask (`0`-based / `[1-based]`) | Width | Field | Description / Values |
| :--- | :---: | :--- | :--- |
| **`B0:0x07`** `[D1:0x07]` | 3b | `linkClass` | Road class |
| **`B0:0x38`** `[D1:0x38]` | 3b | `frwInfo` | Freeway / highway indicator |
| **`B0:0xC0`** `[D1:0xC0]` | 2b | `spdUnit` | Speed unit (`0`=km/h, `1`=mph, `3`=invalid) |
| **`B1:0xFF`** `[D2:0xFF]` | 8b | `speedLimit` | Map speed limit value (`0xFF` = none/invalid) |
| **`B2:0xFF + B3:0x03`** `[D3..D4]` | 10b | `countryCode` | ISO / Nav country code |
| **`B3:0x38`** `[D4:0x38]` | 3b | `mapSource` | Map provider / source |
| **`B3:0xC0`** `[D4:0xC0]` | 2b | `tollExit` | Toll exit flag |
| **`B4:0x0E`** `[D5:0x0E]` | 3b | `weatherInfo` | Conditional wet/snow speed sign |
| **`B4:0x30`** `[D5:0x30]` | 2b | `buaInfo` | Built-up area flag |
| **`B4:0xC0`** `[D5:0xC0]` | 2b | `tunnelExit` | Tunnel exit flag |
| **`B5:0xFF`** `[D6:0xFF]` | 8b | `timeSpd` | Time-conditional speed limit |

#### 16.5.4 `0x4A4` — Border / Default Speed Limits (`ISLW_INFO`, `h=126`)
* **ROM Init:** `FF FF FF 00 00 00 00 00` | **Valid Mask:** `FF FF FF 00 00 00 00 00`
* **Source:** `FUN_0007417c case 0x16` ↔ `NaviCluster.updateISLWInformation()`
* **`B0` `[D1]`** = `borderMotor` (motorway default limit), **`B1` `[D2]`** = `borderCountry` (rural default limit), **`B2` `[D3]`** = `borderTown` (urban default limit); `0xFF` = invalid/none.

#### 16.5.5 `0x4E7` — Speed Cameras, Hazard Zones & ISLA Flashing (`TBT_TRAP_INFO` + `ISLA_ADD_C`, `h=88`)
* **ROM Init:** `00 F0 FF FF FF 01 FF 00` | **Valid Mask:** `F7 FF FF FF FF F9 FF FF`
* **Source:** `FUN_0007417c case 1` + `case 0x3e` ↔ `NaviCluster.updateTBTTrapInfo()` + `updateISLAAdd()`

| Byte & Mask (`0`-based / `[1-based]`) | Width | Field | Description / Values |
| :--- | :---: | :--- | :--- |
| **`B0:0x07`** `[D1:0x07]` | 3b | `ISLAPopup` | ISLA popup trigger (`ISLA_ADD_C`) |
| **`B0:0xF0 + B1:0x0F`** `[D1..D2]` | 8b | `cameraSafetyAlert` | Camera / safety alert type (`0xFF` = none) |
| **`B1:0x30`** `[D2:0x30]` | 2b | `overSpeedAlarm` | Overspeed chime / alarm state |
| **`B1:0xC0 + B2:0x07`** `[D2..D3]` | 5b | `warningZone2` | Secondary hazard zone (`0x1F` = none) |
| **`B2:0xF8`** `[D3:0xF8]` | 5b | `nonSpeed` | Non-speed enforcement camera (`0x1F` = none) |
| **`B3:0x0F`** `[D4:0x0F]` | 4b | `warningZone3` | Tertiary hazard zone (`0xF` = none) |
| **`B3:0xF0`** `[D4:0xF0]` | 4b | `warningZone` | Primary hazard (`BLACK_SPOT=1`, `FALLING_ROCKS=4`, `0xF`=none) |
| **`B4:0x0F`** `[D5:0x0F]` | 4b | `curveWarning` | `0`=None, `1`=Right, `2`=Left, `3`=RightCont, `4`=LeftCont, `15`=Invalid |
| **`B4:0xF0 + B5:0x01`** `[D5..D6]` | 5b | `warningZone4` | 4th hazard zone (`0x1F` = none) |
| **`B5:0x18`** `[D6:0x18]` | 2b | `ISLASpdWrn` | ISLA speed warning (`ISLA_ADD_C`) |
| **`B5:0xE0`** `[D6:0xE0]` | 3b | `ISLASymFlashMod` | ISLA speed-limit icon flashing mode (`ISLA_ADD_C`) |
| **`B6:0x0F`** `[D7:0x0F]` | 4b | `speedInfoType` | Camera / trap speed info type (`0xF` = none) |
| **`B6:0x30`** `[D7:0x30]` | 2b | `speedLimitUnit` | Unit (`0`=km/h, `1`=mph, `3`=invalid) |
| **`B6:0xC0`** `[D7:0xC0]` | 2b | `speedLimitType` | Speed limit sign type (`3` = invalid) |
| **`B7:0xFF`** `[D8:0xFF]` | 8b | `speedLimit` | Camera / trap speed limit value (`0x00` = none) |

#### 16.5.6 `0x641` — Speed Camera / Hazard Countdown Distance (`WARN_DIST`, `h=58`)
* **ROM Init:** `FF FF FF 00 00 FF FF FF` | **Valid Mask:** `FF FF FF F8 F0 FF FF FF`
* **Source:** `FUN_0007417c case 0x15` + `case 1` ↔ `NaviCluster.updateNaviWarnDist()`

| Byte & Mask (`0`-based / `[1-based]`) | Width | Field | Description / Values |
| :--- | :---: | :--- | :--- |
| **`B0..B1`** `[D1..D2]` | 16b LE | `warnDistOverDec` | Integer distance to speed camera / warning (`0xFFFF` = hidden) |
| **`B2:0x0F`** `[D3:0x0F]` | 4b | `warnDistScale` | Unit (`0`=m, `1`=km, `2`=mi, `3`=ft, `0xF`=invalid) |
| **`B2:0xF0`** `[D3:0xF0]` | 4b | `warnDistUnderDec` | Tenths decimal digit (`0xF` = invalid) |
| **`B3:0xF8`** `[D4:0xF8]` | 5b | `displayCountry` | From `TBT_TRAP_INFO` |
| **`B4:0xF0`** `[D5:0xF0]` | 4b | `popupInfo` | Secondary warning popup icon / type |
| **`B5..B6`** `[D6..D7]` | 16b LE | `popupDistOverDec` | Integer distance to secondary popup (`0xFFFF` = hidden) |
| **`B7:0x0F`** `[D8:0x0F]` | 4b | `popupDistScale` | Unit nibble (`0xF` = invalid) |
| **`B7:0xF0`** `[D8:0xF0]` | 4b | `popupDistUnderDec` | Tenths decimal digit (`0xF` = invalid) |


---

## 17. Unified Diagnostic Services (UDS) & Firmware Flashing (`0x7DF` / `0x7EC` / `0x7E4`)

The Mobis STD5W Head Unit MICOM implements the ISO 14229-1 (UDS) standard running over ISO 15765-2 (DoCAN) network layer. This interface serves diagnostic trouble code (DTC) interrogation, data identifier (DID) parameter reads, security unlock handshakes, flash memory reprogramming, and bus communication silence controls.

In `dec_micom_sw.bin`, the physical diagnostic addresses are assigned in the CAN routing table at `0x020818` (`0x7EC`) and `0x020833` (`0x7E4`). The global diagnostic request gateway filter executes at flash offset `0x092B20` (`0x7DF`, `0x7E0`, `0x7D0`), dispatching to routine control handlers referencing `START_ROUTINE_BY_IDENTIFIER` (`0x09FFA0`), `DISABLE_TX_ALL` (`0x0871C0`), `ENABLE_NORMAL_MSG_ALL` (`0x0FCDC7`), and `DOWNLOAD_SERVICE_POS_RES` (`0x0FC87B`).

---

### 17.1 Diagnostic Addressing Identifiers

| Identifier Type | CAN ID (Hex) | CAN ID (Dec) | Target / Direction | Description |
| :--- | :---: | :---: | :---: | :--- |
| **Functional Request** | **`0x7DF`** | `2015` | External Tester $
ightarrow$ All ECUs | Broadcast discovery, TesterPresent, global DTC clearing |
| **Head Unit Physical Request** | **`0x7EC`** | `2028` | External Tester $
ightarrow$ Head Unit (AVN) | Dedicated unicast diagnostic requests to MICOM |
| **Head Unit Physical Response**| **`0x7E4`** | `2020` | Head Unit (AVN) $
ightarrow$ External Tester | Dedicated unicast diagnostic replies & multi-frame transfers |

---

### 17.2 Core UDS Services & Payload Layout

#### 1. Diagnostic Session Control (`Service 0x10`)
* **Request (`0x7EC`)**: `[02 10 <SubFunction> 00 00 00 00 00]`
* **Sub-functions**:
  * `0x01`: Default Session (standard operational mode)
  * `0x02`: Programming Session (bootloader flash memory access)
  * `0x03`: Extended Diagnostic Session (advanced calibration & actuator test)
* **Positive Response (`0x7E4`)**: `[06 50 <SubFunction> <P2_High> <P2_Low> <P2*_High> <P2*_Low> 00]`
  * Example (`Extended Session`): `06 50 03 00 32 01 F4 00` ($P2 = 50	ext{ ms}, P2* = 5000	ext{ ms}$)

#### 2. Tester Present / Keep-Alive Heartbeat (`Service 0x3E`)
* Maintains non-default diagnostic sessions without timing out (sent every 2000 ms):
* **Request (`0x7EC`)**: `[02 3E 80 00 00 00 00 00]` (`0x80` = Suppress Positive Response)
* **Request with Response**: `[02 3E 00 00 00 00 00 00]` $
ightarrow$ **Response (`0x7E4`)**: `[02 7E 00 00 00 00 00 00]`

#### 3. Communication Control (`Service 0x28` / `DISABLE_TX_ALL`)
* Handled in firmware at `0x0871C0` (`DISABLE_TX_ALL`) and `0x0FCDC7` (`ENABLE_NORMAL_MSG_ALL`). Silences standard cyclic CAN transmissions during high-speed flash reprogramming:
* **Disable All Transmissions (`0x7EC`)**: `[03 28 01 01 00 00 00 00]` (`SubFunction 0x01` = disableRxAndTx, `CommunicationType 0x01` = normalCommunication)
  * **Positive Response (`0x7E4`)**: `[02 68 01 00 00 00 00 00]`
* **Enable Normal Transmissions (`0x7EC`)**: `[03 28 00 01 00 00 00 00]` (`SubFunction 0x00` = enableRxAndTx)
  * **Positive Response (`0x7E4`)**: `[02 68 00 00 00 00 00 00]`

#### 4. Read Data By Identifier (`Service 0x22`)
* Queries ECU configuration and identification records:
* **Request (`0x7EC`)**: `[03 22 <DID_High> <DID_Low> 00 00 00 00]`

| Target DID | DID Name | Length | Decoded Content / Example |
| :---: | :--- | :---: | :--- |
| **`0xF190`** | `VINDataIdentifier` | 17 bytes | Vehicle Identification Number (ASCII string, ISO-TP multi-frame) |
| **`0xF187`** | `SparePartNumber` | 10–13 bytes | Mobis Head Unit Part Specification (e.g. `96560-GI000`) |
| **`0xF189`** | `SoftwareVersionNumber` | 8–16 bytes | MICOM Firmware Revision Tag |
| **`0xF195`** | `SystemSupplierECUSoftwareVersion`| 8 bytes | Mobis STD5W OS / Kernel Version Tag |
| **`0x0100`** | `USM_VehicleConfiguration` | 4 bytes | Active vehicle settings menu option bitmask |

#### 5. Routine Control (`Service 0x31` / `START_ROUTINE_BY_IDENTIFIER`)
* Handled in firmware at `0x09FFA0` for firmware sector erase and integrity checks:
* **Erase Flash Memory (`ERASE_CODE`)**:
  * **Request (`0x7EC`)**: `[04 31 01 FF 00 00 00 00]` (`SubFunction 0x01` = Start, `RoutineID 0xFF00` = Flash Erase)
  * **Pending Response (`0x7E4`)**: `[03 7F 31 78 00 00 00 00]` (`NRC 0x78` = RequestCorrectlyReceivedResponsePending)
  * **Success Response (`0x7E4`)**: `[04 71 01 FF 00 00 00 00]` (`0x71` = Positive Routine Response)
* **Check Memory Checksum / CRC32**:
  * **Request (`0x7EC`)**: `[04 31 01 02 01 00 00 00]` (`RoutineID 0x0201` = CRC Verification)
  * **Success Response (`0x7E4`)**: `[05 71 01 02 01 00 00 00]`

#### 6. Firmware Download & Data Transfer (`Services 0x34` / `0x36` / `0x37`)
* Handled in firmware routines `DOWNLOAD_SERVICE_POS_RES` (`0x0FC87B`) and `TRANSPER_DATA_PKT` (`0x0FC9C3`):
* **Request Download (`Service 0x34`)**:
  * **Request (`0x7EC`)**: `[08 34 00 44 <MemAddr 4B> <MemSize 4B>]` (via ISO-TP First Frame)
  * **Positive Response (`0x7E4`)**: `[04 74 20 <MaxBlockLength 2B> 00 00 00]`
* **Transfer Data (`Service 0x36`)**:
  * **Request (`0x7EC`)**: `[<Len> 36 <BlockSeqCounter> <ChunkData...>]`
  * **Positive Response (`0x7E4`)**: `[02 76 <BlockSeqCounter> 00 00 00 00 00]`
* **Request Transfer Exit (`Service 0x37`)**:
  * **Request (`0x7EC`)**: `[01 37 00 00 00 00 00 00]`
  * **Positive Response (`0x7E4`)**: `[01 77 00 00 00 00 00 00]`

---

### 17.3 Negative Response Code (NRC) Frame Structure

When an invalid request, incorrect sequence, or security violation occurs, the Head Unit returns an NRC frame on CAN ID **`0x7E4`**:
* **Payload Structure**: `[03 7F <RejectedSID> <NRC_Code> 00 00 00 00]`

| NRC Hex | Code Name | Description / Trigger Condition |
| :---: | :--- | :--- |
| **`0x12`** | `SubFunctionNotSupported` | Requested sub-function byte is not implemented in active session |
| **`0x13`** | `IncorrectMessageLength` | Frame DLC or ISO-TP length does not match service requirement |
| **`0x22`** | `ConditionsNotCorrect` | Request attempted outside required state (e.g. erasing while driving) |
| **`0x31`** | `RequestOutOfRange` | Target memory address, routine ID, or DID does not exist |
| **`0x33`** | `SecurityAccessDenied` | Attempted protected write/flash operation without unlocking Service 0x27 |
| **`0x35`** | `InvalidKey` | Cryptographic signature or calculated response key did not match |
| **`0x36`** | `ExceedNumberOfAttempts` | Security lockout due to consecutive failed key attempts (10s delay) |
| **`0x78`** | `ResponsePending` | Long-running operation active (erase/checksum); host must wait |
---

## 18. Tire Pressure Monitoring System (TPMS) & Wheel Speed Dynamics (`0x3A1` / `0x3A2` / `0x4B0` / `0x4B1`)

Tire monitoring and chassis dynamics in the E-GMP architecture span four distinct subsystems:
1. **Periodic Live Pressure & Warning Broadcasts (`0x3A1` / `TPMS_01_200ms_1` and `0x3A2` / `TPMS_01_200ms_2`)**: Broadcast by the Integrated Body Control Unit (IBU) / TPMS receiver at 200 ms (5 Hz) on C-CAN / M-CAN (`DLC = 8`). Verified empirically in EV6 CAN captures (`ev6-7-7-26.csv`, `ev6-7-7-26_logs_2.csv`, `charging.csv`) and OEM Gen5W Android HSCAN disassembly (`CanGEN3CsmEv.java`). *(Legacy pre-E-GMP / Gen 2 vehicles used `0x593` / `TPMS11`.)*
2. **Individual Wheel Speed Telemetry (`0x4B0` / `WHL_SPD`)**: Broadcast at 10 ms (100 Hz) / 20 ms (50 Hz) by the Electronic Stability Control (ESC) / ABS module across C-CAN, providing 16-bit rotational wheel speed for all four corners.
3. **High-Resolution Dead-Reckoning Wheel Pulses (`0x4B1` / `WHL_PUL`)**: Broadcast at 20 ms (50 Hz) by the ESC/ABS module. Registered directly in the Mobis Head Unit MICOM firmware at descriptor table offset `0x0207C1` (`B1 04`), used by the onboard navigation dead-reckoning engine during GPS signal loss (e.g., tunnels, underground parking).
4. **On-Demand UDS Diagnostic Telemetry (`0x7A0` / `0x7A8`)**: Gen5W head unit diagnostics (`DiagManager.java` / `VCRMRegularDiagUnit.java`) query TPMS/IBU on `0x7A0`/`0x7A8` for DTCs (`0x19 02 0C`) and UDS Mode `0x22` DIDs `0xC00C`–`0xC00F`. *(Older community tools also reference legacy `0x7D6`/`0x7DE`.)*

---

### 18.1 Gen 3 E-GMP TPMS Live Pressures & Warning Lamps (`0x3A1` / `0x3A2`)

Both frames stream continuously at **200 ms (5 Hz)** with **DLC = 8 bytes** (`TPMS_01_200ms_1` and `TPMS_01_200ms_2`).

#### `0x3A1` (`TPMS_01_200ms_1`) Payload Layout

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits / Mask | Signal Name | Scaling & Values |
| :---: | :---: | :---: | :--- | :--- |
| `0`–`1` | `D1`–`D2` | `0xFF` | `CRC16` | AUTOSAR E2E 16-bit checksum (masked out in MQTT change detection) |
| `2` | `D3` | `0xFF` | `AliveCounter` | Rolling 8-bit alive counter (masked out in MQTT change detection) |
| `3` | `D4` | `[1:0]` (`0x03`) | `POS_FL_W_LAMP` | Front-Left warning (`0`=Normal, `1`=Low Pressure, `2`=Severe Low, `3`=Sensor Fault) |
| `3` | `D4` | `[3:2]` (`0x0C`) | `POS_FR_W_LAMP` | Front-Right warning (`0x00`/`0x04`/`0x08`/`0x0C`) |
| `3` | `D4` | `[5:4]` (`0x30`) | `POS_RL_W_LAMP` | Rear-Left warning (`0x00`/`0x10`/`0x20`/`0x30`) |
| `3` | `D4` | `[7:6]` (`0xC0`) | `POS_RR_W_LAMP` | Rear-Right warning (`0x00`/`0x40`/`0x80`/`0xC0`) |
| `4` | `D5` | `0xFF` | `PRESSURE_FL` | Front-Left tire pressure (`1 PSI/bit`; `0xFF` = parked/unavailable until driving) |
| `5` | `D6` | `0xFF` | `PRESSURE_FR` | Front-Right tire pressure (`1 PSI/bit`; `0xFF` = parked/unavailable until driving) |
| `6` | `D7` | `0xFF` | `PRESSURE_RL` | Rear-Left tire pressure (`1 PSI/bit`; `0xFF` = parked/unavailable until driving) |
| `7` | `D8` | `0xFF` | `PRESSURE_RR` | Rear-Right tire pressure (`1 PSI/bit`; `0xFF` = parked/unavailable until driving) |

#### `0x3A2` (`TPMS_01_200ms_2`) Payload Layout

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits / Mask | Signal Name | Description |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `[0]` (`0x01`) | `TPMS_PressureValid` | `0`: Parked / drive-to-display (`0x3A1` `D5..D8 = FF`); `1`: Live PSI populated |
| `0` | `D1` | `[4:3]` (`0x18`) | `TPMS_W_LAMP` | Master TPMS Warning Lamp (`0x00`=Normal, `0x08`=Low Pressure, `0x10`=Sensor/System Fault) |
| `0` | `D1` | `[6:5]` (`0x60`) | `TREAD_W_LAMP` | Tread / Severe Deflation Lamp (`CanGEN3CsmEv.java`) |
| `1`–`7` | `D2`–`D8` | `0xFF` | `Reserved` | Observed `00 00 00 00 00 00 00` across all EV6 captures |

#### Verified EV6 Frame Examples (`0x3A1` / `0x3A2`)
* **Parked / Drive-to-Display (`ev6-7-7-26.csv`)**:
  * `0x3A1`: `[A5 ED 70 00 FF FF FF FF]` (`D4=0x00` all OK, `D5..D8=0xFF` unavailable)
  * `0x3A2`: `[00 00 00 00 00 00 00 00]` (`D1=0x00` pressures not yet populated)
* **Driving — Live Pressures Active (`ev6-7-7-26.csv`)**:
  * `0x3A1`: `[AD 3E 4B 00 23 22 22 23]` → **35 / 34 / 34 / 35 PSI** (`0x23=35`, `0x22=34`)
  * `0x3A2`: `[01 00 00 00 00 00 00 00]` (`D1` flips `00` → `01` on the exact frame live PSI populates)
* **Highway Driving (`ev6-7-7-26_logs_2.csv`)**:
  * `0x3A1`: `[CF 58 66 00 2A 2B 28 28]` → **42 / 43 / 40 / 40 PSI**
  * `0x3A2`: `[01 00 00 00 00 00 00 00]`
* **Master Warning Lamp Active (`charging.csv`)**:
  * `0x3A2`: `[08 00 00 00 00 00 00 00]` (`TPMS_W_LAMP = 1`, Low Pressure Warning)

> [!NOTE]
> **Wheel Position Order**: `D4` (`POS_FL`, `POS_FR`, `POS_RL`, `POS_RR`) and Gen 2 `TPMS11` (`0x593`) both order wheels `FL, FR, RL, RR`. `D5..D8` follow this convention; individual-corner deflation confirmation is still welcome from live testing.
>
> **Legacy Gen 2 (`0x593` / `TPMS11`, 6 bytes, 100 ms)**: Pre-E-GMP platforms broadcast `TPMS_W_LAMP` (`D1[1:0]`), `TREAD_W_LAMP` (`D1[3:2]`), and `POS_FL/FR/RL/RR_W_LAMP` (`D1[4..7]`), with 4 wheel pressures in `D3..D6`. E-GMP vehicles do not emit `0x593`.

---

### 18.2 ESC 4-Wheel Speed Telemetry (`0x4B0` / `WHL_SPD`)

Broadcast periodically at 10 ms (100 Hz) to 20 ms (50 Hz). DLC = 8 bytes. Transmitting node: **ESC / ABS Module**.
Each wheel speed is represented as a 16-bit big-endian unsigned integer (MSB first).

#### Payload Layout

| Byte Range (0-Indexed) | Byte Range (`can-do`) | Signal Name | Endianness | Formula / Resolution | Valid Range |
| :---: | :---: | :--- | :---: | :--- | :--- |
| `0`–`1` | `D1`–`D2` | `WHL_SPD_FL` | Big-Endian (MSB first) | $\text{Speed (km/h)} = \text{Raw} \times 0.03125$ | $0.0\text{ to }511.9\text{ km/h}$ |
| `2`–`3` | `D3`–`D4` | `WHL_SPD_FR` | Big-Endian (MSB first) | $\text{Speed (km/h)} = \text{Raw} \times 0.03125$ | $0.0\text{ to }511.9\text{ km/h}$ |
| `4`–`5` | `D5`–`D6` | `WHL_SPD_RL` | Big-Endian (MSB first) | $\text{Speed (km/h)} = \text{Raw} \times 0.03125$ | $0.0\text{ to }511.9\text{ km/h}$ |
| `6`–`7` | `D7`–`D8` | `WHL_SPD_RR` | Big-Endian (MSB first) | $\text{Speed (km/h)} = \text{Raw} \times 0.03125$ | $0.0\text{ to }511.9\text{ km/h}$ |

> [!NOTE]
> Alternative platform variants scale raw integers directly in hundredths of a km/h ($\text{Speed} = \text{Raw} / 100$). For standard E-GMP CAN bus logs, the $0.03125$ factor ($1/32$) matches openpilot and factory ESC calibration.
> To convert km/h to mph: $\text{Speed (mph)} = \text{Speed (km/h)} \times 0.621371$.

#### Verified Frame Examples (`0x4B0`)
* **Vehicle Stationary (0.0 km/h on all wheels)**:
  `[00 00 00 00 00 00 00 00]`
* **Vehicle Cruising at ~60.0 km/h (~37.3 mph)** ($\text{Raw} = 60.0 / 0.03125 = 1920 = \text{0x0780}$):
  `[07 80 07 80 07 80 07 80]`
* **Vehicle Cruising at ~100.0 km/h (~62.1 mph)** ($\text{Raw} = 100.0 / 0.03125 = 3200 = \text{0x0C80}$):
  `[0C 80 0C 80 0C 80 0C 80]`

---

### 18.3 Dead-Reckoning Wheel Pulses (`0x4B1` / `WHL_PUL`)

Broadcast periodically at 20 ms (50 Hz). DLC = 8 bytes. Transmitting node: **ESC / ABS Module**.
Registered in the Head Unit MICOM firmware at offset `0x0207C1` (`B1 04`). Each corner maintains a continuous 16-bit pulse counter.

#### Payload Layout

| Byte Range (0-Indexed) | Byte Range (`can-do`) | Signal Name | Endianness | Description |
| :---: | :---: | :--- | :---: | :--- |
| `0`–`1` | `D1`–`D2` | `WHL_PUL_FL` | Big-Endian | Front-Left wheel sensor pulse edge accumulator |
| `2`–`3` | `D3`–`D4` | `WHL_PUL_FR` | Big-Endian | Front-Right wheel sensor pulse edge accumulator |
| `4`–`5` | `D5`–`D6` | `WHL_PUL_RL` | Big-Endian | Rear-Left wheel sensor pulse edge accumulator |
| `6`–`7` | `D7`–`D8` | `WHL_PUL_RR` | Big-Endian | Rear-Right wheel sensor pulse edge accumulator |

> [!TIP]
> The Head Unit navigation engine uses wheel pulse counts (nominally ~48 to 96 pulses per wheel revolution depending on tone ring tooth count and tire circumference) along with steering angle (`0x1CF` / `SAS11`) and yaw rate to accurately track vehicle position through tunnels and parking garages.

---

### 18.4 On-Demand UDS Diagnostic Query for Live Tire Pressures & Temperatures (`0x7D6` / `0x7DE`)

Because raw tire pressures and internal temperatures are transmitted via RF (433.92 MHz) from wheel-mounted sensor transmitters and internalized by the TPMS module, they are read dynamically via UDS Service `0x22` (`ReadDataByIdentifier`):

* **Request CAN ID**: `0x7D6` (TPMS ECU Physical Request)
* **Response CAN ID**: `0x7DE` (TPMS ECU Physical Response)
* **UDS Service**: `0x22` (`ReadDataByIdentifier`)
* **Data Identifier (DID)**: `0x0106` (or `0x2106`)

#### Request Frame
```text
CAN ID: 0x7D6
Payload: [03 22 01 06 00 00 00 00]
```

#### Response Payload Decoding Formulas
The multi-frame ISO-TP response returns an array containing pressure and temperature bytes for each tire position:

| Metric | Raw Byte Offset in Response | Scaling Formula | Unit |
| :--- | :---: | :--- | :---: |
| **Front-Left Pressure** | Byte `e` (offset 14) | $\text{Pressure} = \text{Raw} \times 0.25$ | $\text{PSI}$ |
| **Front-Left Temperature** | Byte `f` (offset 15) | $\text{Temp} = \text{Raw} - 55$ | $^\circ\text{C}$ |
| **Front-Right Pressure** | Byte `m` (offset 22) | $\text{Pressure} = \text{Raw} \times 0.25$ | $\text{PSI}$ |
| **Front-Right Temperature** | Byte `n` (offset 23) | $\text{Temp} = \text{Raw} - 55$ | $^\circ\text{C}$ |
| **Rear-Left Pressure** | Byte `u` (offset 30) | $\text{Pressure} = \text{Raw} \times 0.25$ | $\text{PSI}$ |
| **Rear-Left Temperature** | Byte `v` (offset 31) | $\text{Temp} = \text{Raw} - 55$ | $^\circ\text{C}$ |
| **Rear-Right Pressure** | Byte `ac` (offset 38) | $\text{Pressure} = \text{Raw} \times 0.25$ | $\text{PSI}$ |
| **Rear-Right Temperature** | Byte `ad` (offset 39) | $\text{Temp} = \text{Raw} - 55$ | $^\circ\text{C}$ |

* **Pressure Conversion to Bar**: $\text{Bar} = \text{PSI} \times 0.0689476 \approx \text{Raw} \times 0.01724$ (or $\text{Raw} \times 0.02$).
* **Temperature in Fahrenheit**: $\text{Temp (}^\circ\text{F)} = (\text{Temp (}^\circ\text{C)} \times 1.8) + 32$.
* **Example Calculation**:
  * Raw pressure byte = `0x90` ($144$ decimal): $144 \times 0.25 = 36.0\text{ PSI}$ ($2.48\text{ bar}$).
  * Raw temperature byte = `0x4B` ($75$ decimal): $75 - 55 = 20^\circ\text{C}$ ($68^\circ\text{F}$).
---

## 19. Electronic Parking Brake (EPB), Auto Hold & Braking Dynamics (`0x1F1` / `0x064` / `0x220` / `0x412`)

The E-GMP braking system integrates traditional friction braking, high-voltage regenerative deceleration, automated standstill vehicle hold (`AVH`), and electric motorized rear caliper clamping (`EPB`). Telemetry spans the Electronic Parking Brake module (`EPB_01_50ms_1` on `0x1F1`), Electronic Stability Control / Integrated Electronic Brake (`ESC_01_10ms_4` on `0x064`), and Body Control Module (`BCM` / `ICU`).

> [!IMPORTANT]
> On **Gen 3 E-GMP**, legacy Gen 2A IDs `0x490` (`EPB11`), `0x47F` (`ESP11`), and `0x507` (`TCS15`) do **not** carry EPB or Auto-Hold telemetry (on EV6 Bus 0 M-CAN, `0x47F` carries unrelated `FF FF ...` / touch-strip data and produces permanent false faults if decoded as `ESP11`). Neither EPB nor Auto-Hold has a head-unit CAN TX / USM toggle in EV6 MICOM firmware — both are physical-switch / chassis-ECU controlled.

---

### 19.1 Electronic Parking Brake Module (`0x1F1` / `EPB_01_50ms_1`)

Broadcast periodically at 50 ms (20 Hz) on **Bus 0 M-CAN**. DLC = 8 bytes. Transmitting node: **EPB / IEB Module**.
Verified end-to-end in EV6 MICOM (`dec_micom_sw.bin`: `sig[741]` → `FUN_0004b384` → `FUN_00064026` `SYS_PARKING_BRAKE_STATUS_M` / `FUN_000645aa` `mEPBStatus`), `CanGEN3CsmEv.parseEPB_01_50ms_1()`, and live 2023 Kia EV6 logs (`charging.csv`, `ev6-7-7-26.csv`, `ev6-7-7-26_logs_2.csv`):

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Empirical EV6 Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | [3:0] | `0x0F` | `EPB_I_LAMP` | Red BRAKE Cluster Indicator Lamp:<br>`0x00`: Off (also drops to `0x00` when IGN is OFF while parked/charging)<br>`0x01`: On (Clamped + IGN ON) |
| `3` | `D4` | [7:4] | `0xF0` | `EPB_F_LAMP` | EPB Fault Warning Lamp (`CanGEN3CsmEv`: `(convertCanFrame[4] >> 4) & 0x0F`):<br>`0x00`: Normal / Off<br>`0x10`: Fault Warning Active<br>`0x20`: Fault Warning Blinking |
| `6` | `D7` | [4:2] | `0x1C` | `EPB_STATUS` | **Mechanical Caliper State** *(firmware + live-confirmed; remains accurate even with IGN OFF)*:<br>`0x04` (raw `1`, byte `0x24`): **Released**<br>`0x08` (raw `2`, byte `0x28`): **Applied / Clamped**<br>`0x0C` (raw `3`, byte `0x2C`): **Applying**<br>`0x10` (raw `4`, byte `0x30`): **Releasing** |

#### Verified Live EV6 Frame Examples (`0x1F1`)
* **Parking Brake Released (Driving)**:
  `[AB CB 50 00 00 00 24 00]` (`D4 = 0x00`, `D7 & 0x1C = 0x04`)
* **Parking Brake Applied / Clamped (IGN ON)**:
  `[FD EF 6B 01 00 00 28 00]` (`D4 & 0x0F = 0x01`, `D7 & 0x1C = 0x08`)
* **Parking Brake Applied / Clamped (IGN OFF while Charging)**:
  `[.. .. .. 00 00 00 28 00]` (`D4 = 0x00` lamp off, `D7 & 0x1C = 0x08` stays clamped)

---

### 19.2 Automatic Vehicle Hold (`0x064` / `ESC_01_10ms_4`)

Broadcast periodically at 10 ms (100 Hz) on **Bus 0 M-CAN**. DLC = 8 bytes. Transmitting node: **ESC / IEB Module**.
Verified end-to-end in EV6 MICOM (`sig[966]` `0x3C6` → `FUN_0004b384` `uRam40016cb5` → `FUN_0006411c` [`== 2` sets `DAT_40005acb = 1`] → `FUN_00065cfc` `SYS_INTERFACE_STATUS_M` `0x813D` `data[22]` → `VehicleInterface.java` `id/si_auto_hold` in `HKMC_EngineerMode.apk`) and 22 live Kia EV6 logs.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Empirical EV6 Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | [7:0] | `0xFF` | `ESC_StandstillAck` | **Observed SCC Standstill / Self-Test Byte** *(distinct from AVH)*: flips `0x00 → 0x01` ~75 ms after SCC `0x1A3` sets `StopReq = 1` at a standstill; briefly pulses `0x04` during IGN-ON self-test. |
| `3` | `D4` | [6:4] | `0x70` | `AVH_LAMP` / `AVH_STAT` | **Auto Vehicle Hold Operational State**:<br>`0x00` (raw `0`): **Auto Hold Off** *(live-confirmed across 22 EV6 logs: `D4 = 0x04`)*<br>`0x10` (raw `1`): **Standby (White Lamp)** *(standard 3-bit Hyundai `AVH_LAMP` enum)*<br>`0x20` (raw `2`): **Active / Holding (Green Lamp)** *(firmware-proven in `FUN_0006411c`)*<br>`0x30` (raw `3`): **System Fault (Amber Lamp)**<br>`0x40` (raw `4`): **Active Blinking (Green)** |

#### Verified Frame Examples (`0x064`)
* **Auto Hold Off (Live EV6 Idle/Driving)**:
  `[00 00 00 04 FF FA 00 00]` (`D4 & 0x70 = 0x00`)
* **Auto Hold Standby (White Lamp)**:
  `[00 00 00 14 FF FA 00 00]` (`D4 & 0x70 = 0x10`)
* **Auto Hold Active / Holding (Green Lamp — Firmware-Proven)**:
  `[00 00 00 24 FF FA 00 00]` (`D4 & 0x70 = 0x20`)
* **Auto Hold Fault (Amber Lamp)**:
  `[00 00 00 34 FF FA 00 00]` (`D4 & 0x70 = 0x30`)

---

### 19.3 Master Cylinder Hydraulic Brake Line Pressure (`0x220` / `ESP12`)

Broadcast periodically at 10 ms (100 Hz). DLC = 8 bytes. Transmitting node: **ESC / Integrated Electronic Brake (IEB)**.
Reports high-frequency physical brake line pressure used by the Vehicle Control Unit (VCU) for blending regenerative electric deceleration with mechanical friction calipers.

#### Payload Layout

| 0-Indexed Start Bit | 1-Based Bytes (`can-do`) | Length | Endianness | Signal Name | Scaling & Formula | Range |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| `26` | `D4`–`D5` | 12 bits | Intel (Little-Endian) | `CYL_PRES` | $\text{Pressure (Bar)} = \text{Raw} \times 0.1\text{ bar}$<br>$\text{Pressure (PSI)} = \text{Raw} \times 1.45038\text{ psi}$ | $0.0\text{ to }409.5\text{ bar}$<br>($0\text{ to }5939\text{ psi}$) |
| `38` | `D5` | 1 bit | - | `CYL_PRES_STAT` | Sensor Validity: `0` = Valid, `1` = Sensor Fault | $0\text{ or }1$ |
| `0` | `D1`–`D2` | 11 bits | Intel (Little-Endian) | `LAT_ACCEL` | $\text{Lateral Accel (m/s}^2\text{)} = (\text{Raw} \times 0.01) - 10.23$ | $-10.23\text{ to }+10.24\text{ m/s}^2$ |

* **Formula Details**:
  $$\text{Pressure (Bar)} = \frac{\text{Raw}_{12\text{-bit}}}{10}$$
  $$\text{Pressure (PSI)} = \text{Pressure (Bar)} \times 14.5038$$
* **Example Calculation**:
  * Raw value = `350` (`0x15E`): $350 \times 0.1 = 35.0\text{ bar}$ ($507.6\text{ psi}$ — moderate driver braking).
  * Raw value = `1200` (`0x4B0`): $1200 \times 0.1 = 120.0\text{ bar}$ ($1740.5\text{ psi}$ — emergency hard braking).

---

### 19.4 Driver Brake Pedal Switch (`0x412` / `Brake_Pedal_Status`)

Broadcast periodically at 100 ms (10 Hz). DLC = 8 bytes. Transmitting node: **BCM / IPM**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `6` | `D7` | [2] | `0x04` | `CF_Bcm_BrakePedalSw` | Primary Brake Light Switch:<br>`0x00`: Released (Driver foot off brake)<br>`0x04`: Depressed / Pressed (Foot on brake pedal, brake lights active) |
---

## 20. Advanced Driver Assistance Systems (ADAS), Smart Cruise & Smart Summon (`0x16B` / `0x16D` / `0x4D8` / `0x420` / `0x421` / `0x38D` / `0x203`)

The E-GMP ADAS suite coordinates radar sensors, forward cameras, ultrasonic perimeter transceivers, and steering/braking actuators across high-speed CAN networks.

---

### 20.1 Remote Smart Parking Assist / Smart Summon (`0x16B` / `0x16D` RX & `0x4D8` HMI TX)

> [!IMPORTANT]
> On **Gen 3 E-GMP**, legacy Gen 2A `RSPA1` (`0x38C`) was reassigned to **`CLU_03_200ms_2`** (Instrument Cluster Display on Bus 1 C-CAN; 0 frames on Bus 0 M-CAN). Real E-GMP RSPA telemetry is broadcast on Bus 0 M-CAN by the **ADAS Parking Controller (`ADAS_PRK`)** on **`0x16B`** (`ADAS_PRK_21_20ms_1`) and **`0x16D`** (`ADAS_PRK_21_20ms_3`), while the Head Unit (`MID_RSPA = 0x13`, MICOM `FUN_00081c3c`) only transmits touchscreen HMI selections/cancel on **`0x4D8`**. Actual remote forward/reverse crawl commands originate from encrypted Smart Key Fob RF → IBU/SMK → `ADAS_PRK` → MDPS/IEB/VCU and **cannot be injected on Bus 0 M-CAN**.

#### RX Master Status Frame: `0x16B` (`ADAS_PRK_21_20ms_1`, Bus 0 M-CAN, DLC=8)
Live EV6 Bus 0 idle baseline: `5F 91 48 01 01 00 00 00` (`D1..D2` = CRC-16, `D3` = Alive Counter).

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name (`RspaConstants.Info`) | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0..1` | `D1..D2` | [7:0] | `0xFF` | `CRC16` | 16-bit frame checksum |
| `2` | `D3` | [7:0] | `0xFF` | `AliveCounter` | Rolling counter |
| `3` | `D4` | [1:0] | `0x03` | `RSPA_AvnDis` | `0`=Init, `1`=No Display *(idle)*, `2`=RSPA Display Active, `3`=Invalid |
| `3` | `D4` | [3:2] | `0x0C` | `RSPA_AvnModDis` | `0`=Default *(idle)*, `1`=Parking Mode, `2`=Exit Mode, `3`=Invalid |
| `3` | `D4` | [6:4] | `0x70` | `RSPA_AvnModNumDis` | `0`=Default *(idle)*, `1`=2-Mode, `2`=4-Mode, `3`=6-Mode, `4`=8-Mode, `7`=Invalid |
| `4` | `D5` | [1:0] | `0x03` | `RSPA_AvnSubViewDis` | `0`=Default, `1`=No Display *(idle)*, `2`=Replaced Image Display, `3`=Invalid |
| `4..6` | `D5[7:2]`, `D6`, `D7[1:0]` | 2-bit each | `0x03`..`0xC0` | `RSPA_AvnMod*Dis` | Parking/exit mode button enables: `D5[3:2]` ADL, `D5[5:4]` PDFL, `D5[7:6]` PL, `D6[1:0]` PDRL, `D6[3:2]` PDRR, `D6[5:4]` PR, `D6[7:6]` PDFR, `D7[1:0]` ADR (`0`=Default, `1`=Disabled, `2`=Enabled, `3`=Invalid) |
| `7` | **`D8`** | [7:0] | `0xFF` | **`RSPA_AvnHmiDis`** | **Master RSPA Operating State**:<br>`0x00` (0): Idle / None<br>`0x01` (1): Select Operating Mode<br>`0x02` (2): Smart Parking Active<br>`0x03` (3): Remote Parking Active<br>`0x04` (4): Parking Completed<br>`0x05` (5): Smart Pull Out Active<br>`0x06` (6): Pull Out Completed<br>`0x0B` (11): Check RSPA / Fault<br>`0x10..0x1B` (16–27): Paused (Tailgate/Range/Hold Button/Doors/Trunk/RCCW/Seatbelt/Brake/Surroundings)<br>`0x07..0x0A`, `0x1C..0x31`, `0x8A..0x92`: Cancelled / Blocked (Over Speed, Narrow Space, Cancel Input, EPB/Pedal, Hood Open, USS Blockage, Steep Slope)<br>`0x80` (128): Searching (Drive Forwards)<br>`0x81` (129): Searching Completed<br>`0x82` (130): Select Parking Mode<br>`0x83` (131): Checking Space<br>`0x84` (132): Select Pull Out Mode<br>`0x85` (133): Remote Moving Info<br>`0x86` (134): **Under Remote Control (Summon Active)**<br>`0x87` (135): Remote Moving Completed |

#### RX Detected Slot Types: `0x16D` (`ADAS_PRK_21_20ms_3`, Bus 0 M-CAN, DLC=8)
Live EV6 Bus 0 idle baseline: `00 00 00 00 10 00 00 00`. Each 3-bit slot field uses `ModeTypDis` (`0`=Init, `1`=Not Found, `2`=Rev Perpendicular, `3`=Rev Parallel, `4`=Rev Diagonal, `5`=Fwd Diagonal, `7`=Invalid):
* `D7[6:4]` (`0x70`): Upper Left slot type (monitored in `CanRxInd_0x16D_h197`)
* `D7[7]` + `D8[1:0]` (`D7:0x80, D8:0x03`): Lower Left slot type (3-bit Intel LE)
* `D8[4:2]` (`0x1C`): `RSPA_UppRtTypDis` (Upper Right slot type)
* `D8[7:5]` (`0xE0`): `RSPA_LwrRtTypDis` (Lower Right slot type)

#### Head-Unit RSPA HMI TX Controls: `0x4D8` (Bus 0 M-CAN, DLC=8, 200 ms cyclic + event-on-change)
Shared with `HazardFromHUSVM` (`D6[5:4]`). Live EV6 Bus 0 idle baseline: `41 10 F0 F0 40 F2 FE 3C`.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name (`RspaConstants.RspaControl`) | Values & Live Idle |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `2` | `D3` | [7:4] | `0xF0` | `AVN_RSPA_ModeSelect` | `0`=None, `2`=Upper Left, `4`=Lower Left, `6`=Upper Right, `8`=Lower Right, `0xF`=Invalid *(idle `D3=0xF0`)* |
| `3` | `D4` | [3:2] | `0x0C` | `AVN_RSPA_CancelInput` | `0`=Default *(idle `D4=0xF0`)*, `1`=No Input, `2`=Cancel Input (`0x08`), `3`=Invalid |
| `3` | `D4` | [7:4] | `0xF0` | `AVN_RSPA_ModeSetStat` | `0`=None, `1`=Rear Diag L, `2`=Front L / Exit Rear L, `3`=Side L / Exit Side Front L, `4`=Rear L / Exit Front L, `5`=Rear R / Exit Front R, `6`=Side R / Exit Side Front R, `7`=Front R / Exit Rear R, `8`=Front Diag R, `0xF`=Invalid *(idle `D4=0xF0`)* |
| `4` | `D5` | [7:6] | `0xC0` | `AVN_RSPA_Disp_Rdy` | `0`=Impossible to Display, `1` (`0x40`)=Possible to Display *(idle `D5=0x40`)*, `2`=Reserved, `3`=Invalid |

---

### 20.2 Smart Cruise Control Acceleration & Standstill Hold (`0x420` / `SCC11`)

Broadcast periodically at 20 ms (50 Hz). DLC = 8 bytes. Transmitting node: **Front Radar Module (`SCC`)**.

#### Payload Layout

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0`–`1` | `D1`–`D2` | [10:0] | `0x07FF` | `aReqValue` | Longitudinal Acceleration Request:<br>Signed 11-bit integer, scale $0.01	ext{ m/s}^2$<br>Range: $-10.23	ext{ to }+10.24	ext{ m/s}^2$ |
| `2` | `D3` | [0] | `0x01` | `StopReq` | Standstill Brake Hold Request:<br>`0`: Active cruising / deceleration<br>`1`: Standstill Hold (Stop & Go traffic latch at 0 km/h) |

---

### 20.3 Smart Cruise Lead Vehicle & Distance Gaps (`0x421` / `SCC12`)

Broadcast periodically at 50 ms (20 Hz). DLC = 8 bytes. Transmitting node: **Front Radar Module (`SCC`)**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | [0] | `0x01` | `CF_VS_VehPresent` | Lead Vehicle Present Ahead:<br>`0`: Open road (No lead target)<br>`1`: Lead vehicle locked ahead |
| `1` | `D2` | [7:0] | `0xFF` | `VSetDis` | Cruise Set Speed ($1	ext{ km/h}$ integer, e.g. `0x46` = 70 km/h) |
| `2` | `D3` | [2:0] | `0x07` | `DistFolder` | Following Distance Gap Setting (1 to 4 bars):<br>`0x01`: Gap 1 (Shortest, ~1.0s)<br>`0x02`: Gap 2 (~1.3s)<br>`0x03`: Gap 3 (~1.6s)<br>`0x04`: Gap 4 (Longest, ~2.1s) |

---

### 20.4 Forward Collision-Avoidance Assist (`0x38D` / `FCA11`)

Broadcast periodically at 20 ms (50 Hz). DLC = 8 bytes. Transmitting node: **Front Safety Camera / Radar Fusion Controller**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | [1:0] | `0x03` | `FCA_Warn` | Collision Warning Stage:<br>`0x00`: No Warning<br>`0x01`: Level 1 Alert (Visual popup + low chime)<br>`0x02`: Level 2 Alert (Urgent visual + rapid acoustic alarm + brake pre-fill)<br>`0x03`: Level 3 Intervention (Autonomous Emergency Braking clamped) |
| `1` | `D2` | [0] | `0x01` | `FCA_Act` | Active Autonomous Emergency Braking (AEB):<br>`0`: Inactive<br>`1`: Active AEB Deceleration Clamped |

---

### 20.5 Lane Following Assist (LFA) & Highway Driving Assist (`0x203` / `LFA_ALT`)

Broadcast periodically at 20 ms (50 Hz). DLC = 8 to 24 bytes (CAN-FD layout). Transmitting node: **Front View Camera (`FCU_C`) / Central Gateway**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | [3:0] | `0x0F` | `ADAS_ActvACISta` | LFA Operating State:<br>`0x00`: LFA Off<br>`0x01`: LFA Standby (White lane icon on cluster — searching for lane lines)<br>`0x02`: LFA Active / Steering (Green lane icon on cluster — actively centering vehicle between lines)<br>`0x03`: Hands-Off Alert Level 1 (Visual warning to hold steering wheel)<br>`0x04`: Hands-Off Alert Level 2 (Acoustic alarm + red wheel alert) |
| `4`–`5` | `D5`–`D6` | [13:0] | `0x3FFF` | `ADAS_StrAnglReqVal` | Commanded Steering Angle Request: Signed 14-bit, scale $0.1^\circ$ |
| `7` | `D8` | [1:0] | `0x03` | `FCA_ESA_ActvSta` | Evasive Steering Assist (ESA) Active Flag (`0` = Off, `1` = Active) |
---

## 21. Blind-Spot Collision-Avoidance Assist (BCA), Rear Cross-Traffic & Safe Exit Assist (`0x1BA` / `0x391` / `0x393`)

The E-GMP blind-spot safety suite is driven by dual 77 GHz Rear Corner Radars (`RR_C_RDR`) mounted inside the rear bumper corners, interfaced across the central gateway and Head Unit MICOM (descriptor table offset `0x028D45` / handler `0x04E462`).

---

### 21.1 Subsystem Functional Scope

1. **Blind-Spot Collision Warning (BCW)**:
   - Operates at vehicle speeds $\ge 20	ext{ km/h}$ ($\ge 12	ext{ mph}$).
   - Solid Amber Mirror LED (`0x01`): Indicates an approaching vehicle detected within the adjacent lane blind-spot zone.
   - Flashing Amber LED + Acoustic Chime (`0x02`): Triggers when the driver activates the turn signal toward an occupied blind-spot lane.
2. **Blind-Spot Collision-Avoidance Assist (BCA)**:
   - In imminent collision scenarios where the vehicle drifts toward an occupied lane, BCA commands asymmetric single-sided caliper braking (`Brake_Control_RL` / `Brake_Control_RR`) through the ESC to yaw the vehicle back into its lane.
3. **Rear Cross-Traffic Collision-Avoidance Assist (RCCA / RCTA)**:
   - Active when shifting into Reverse (`R`).
   - Scans 180° perpendicular to the rear bumper up to 25 meters away for approaching cross-traffic.
   - Broadcasts left/right directional warning arrows to the instrument cluster and triggers autonomous emergency brake clamping.
4. **Safe Exit Assist (SEA)**:
   - When the vehicle is stopped, monitors approaching traffic from the rear.
   - Overrides the electronic rear child lock to keep rear doors latched if a passenger attempts to open a door into oncoming traffic or bicycles.

---

### 21.2 Message Payload Specifications (`0x1BA` / `442` & `0x391`)

Broadcast periodically at 50 ms (20 Hz). DLC = 24 bytes (CAN-FD) or 8 bytes (C-CAN). Transmitting node: **Rear Corner Radar (`RR_C_RDR`) / Central Gateway**.

#### Bitfield Layout

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | [1:0] | `0x03` | `BCW_LtIndSta` | Left Blind-Spot Indicator Status:<br>`0x00`: No Detection / Blind Spot Clear<br>`0x01`: Vehicle Detected (Solid Amber LED in Left Mirror)<br>`0x02`: Flashing Alert (Turn signal active + Vehicle in blind spot)<br>`0x03`: Reserved / Invalid |
| `3` | `D4` | [3:2] | `0x0C` | `BCW_LtSndWrngSta` | Left Acoustic Warning Chime: `0` = Silent, `1` = Beep / Alarm |
| `4` | `D5` | [1:0] | `0x03` | `BCW_RtIndSta` | Right Blind-Spot Indicator Status:<br>`0x00`: No Detection / Blind Spot Clear<br>`0x01`: Vehicle Detected (Solid Amber LED in Right Mirror)<br>`0x02`: Flashing Alert (Turn signal active + Vehicle in blind spot)<br>`0x03`: Reserved / Invalid |
| `4` | `D5` | [3:2] | `0x0C` | `BCW_RtSndWrngSta` | Right Acoustic Warning Chime: `0` = Silent, `1` = Beep / Alarm |
| `9` | `D10` | [3:0] | `0x0F` | `BCA_DRV_WarnSta` | BCA Avoidance State:<br>`0x00`: Inactive / Monitoring<br>`0x01`: Warning Stage 1<br>`0x02`: Active Asymmetric Braking Intervention |
| `16` | `D17` | [1:0] | `0x03` | `OSMrrLamp_LtIndSta` | Outside Left Mirror LED Physical Output (`0` = Off, `1` = On, `2` = Blink) |
| `16` | `D17` | [3:2] | `0x0C` | `OSMrrLamp_RtIndSta` | Outside Right Mirror LED Physical Output (`0` = Off, `1` = On, `2` = Blink) |

#### Verified Frame Examples (`0x1BA`)
* **All Blind Spots Clear (Normal Driving)**:
  `[00 00 00 00 00 00 00 00 ...]`
* **Vehicle Detected in Left Blind Spot (`D4 = 0x01`)**:
  `[00 00 00 01 00 00 00 00 ...]` (Solid Amber LED on Left Mirror)
* **Vehicle in Left Blind Spot + Left Turn Signal Active (`D4 = 0x06`)**:
  `[00 00 00 06 00 00 00 00 ...]` (`0x02` flashing + `0x04` chime active)
* **Vehicle Detected in Right Blind Spot (`D5 = 0x01`)**:
  `[00 00 00 00 01 00 00 00 ...]` (Solid Amber LED on Right Mirror)
* **Vehicles in Both Blind Spots (`D4 = 0x01`, `D5 = 0x01`)**:
  `[00 00 00 01 01 00 00 00 ...]`
---

## 22. Surround View Monitor (SVM), Parking Distance Warning (PDW) & PCA (`0x166` / `0x167` / `0x171` / `0x172` / `0x476` / `0x477` / `0x4A8` / `0x4AD` / `0x4D9`)

The E-GMP 360° Surround View Monitor (`SVM`), Parking Distance Warning (`PDW`), and Parking Collision-Avoidance Assist (`PCA`) architecture coordinates 4 wide-angle cameras and 8–12 ultrasonic transceivers through the **ADAS Parking Controller (`ADAS_PRK`)** and **Surround View ECU (`SVM`)** on **Bus 0 M-CAN**.

> [!IMPORTANT]
> On **Gen 3 E-GMP**, legacy Gen 2A `0x436` (`PAS11`) has **0 packets on Bus 0 M-CAN** (Gen 2 fallback `0x3E5`/`0x3E6` is also legacy-only). All 6 live ultrasonic proximity zones are broadcast on **`0x166`** (`ADAS_PRK_20_20ms_1`), with PCA and PDW configuration telemetry on **`0x171`**, **`0x172`**, **`0x167`**, and **`0x477`**, and writable USM / camera settings on **`0x4A8`**, **`0x4AD`**, and **`0x4D9`**.

---

### 22.1 Subsystem Functional Scope & Head Unit Hardware Trigger

1. **Hardware Video Multiplexer Switching**:
   - In the Mobis STD5W Head Unit MICOM (`dec_micom_sw.bin`), gear status from Bus 0 M-CAN `0x036` (`VCU_GearPosSta`, `D5 & 0x0F == 0x07` for `R`) or the physical cockpit "View" button (`0x4A2` / `0x448`) triggers the camera controller:
     - `0x0FF338`: `DrvGpio_Camera_Pwr on` (energizes camera and SVM sensor power supply rail).
     - `0x0C82CA`: `SET CAMERA` (instructs the video multiplexer hardware to switch the display stream to the low-latency camera feed with guideline and PDW OSD overlays).
2. **Surround View Camera Control (`0x476`) & Option Control (`0x4D9`)**:
   - `0x476` requests camera power and view perspectives; `0x4D9` (`HU_AVM_Option`, `sig[291]`, `FUN_0004f320` case `10`) controls steering guidelines & PDW OSD overlays.
3. **Surround View Camera Status (`0x477`, `SVM_02_600ms`)**:
   - Reports active view perspective (`D1`), guidelines/angle (`D2`), **SVM Auto-On state** (`D5[7:6]`), and **AVM Option overlay flags** (`D5[3:0]`).
4. **Live 6-Zone Ultrasonic Distance Warnings (`0x166`, `ADAS_PRK_20_20ms_1`)**:
   - Broadcast at 20 ms (50 Hz) on Bus 0 M-CAN. Verified end-to-end through `CanRxInd_0x166` → `FUN_0004b384` (`DAT_40016cba..cbf`) → `FUN_0006e6ce` (`SYS_VEHICLE_WARNING_M` `0x8134`, types `9..14`) → `PgsService.java` → `rearcamera/custom/H.java`.

---

### 22.2 Message Specifications: Surround View Camera (`0x476` & `0x477`)

DLC = 8 bytes, Bus 0 M-CAN.

#### Camera Control (`0x476` / `1142` dec)

| 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :--- | :--- |
| `D1` | [0] | `0x01` | `SVC_PowerReq` | Camera System Power Request (`0x00`=Off/Standby, `0x01`=Active) |
| `D3` | [7:0] | `0xFF` | `SVC_ViewModeCmd` | Requested View Perspective (`0x42`=Rear + 360° Top View, `0x52`=Front + 360° Top View) |
| `D8` | [7:0] | `0xFF` | `SVC_AliveCnt` | Rolling Counter / Flag (`0x03`) |

#### Camera Status (`0x477` / `SVM_02_600ms` / `1143` dec)

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | [7:0] | `0xFF` | `SVC_ActiveViewStatus` | Active Camera Perspective: `0x00`=Standby/Off, `0x41`=Rear + 360°, `0x42`=Front + 360° |
| `1` | `D2` | [7:0] | `0xFF` | `SVC_GuidelineStatus` | Trajectory Angle: `0x00`=Standby, `0x01`=Standard, `0x3D`=Wide + Dynamic Guidelines |
| `4` | `D5` | [3:0] | `0x0F` | `AVM_Option` (`sig[157]`) | **Overlay Flags** (`PgsService.java`): bit 0 (`0x01`)=Steering Guidelines, **bit 1 (`0x02`)=PDW OSD** (`0x00`=Both Off, `0x01`=Guidelines Only, `0x02`=PDW OSD Only, `0x03`=Both On; live EV6 `D5=0xB3`/`0x33` → `0x03`; sleep sentinel `0x0F`) |
| `4` | `D5` | [7:6] | `0xC0` | `USM.Safety.SVMAUTOONOFF` (`sig[159]`) | **SVM Auto-On State**: `0x40` (`1`)=Off, `0x80` (`2`)=On *(live EV6 `D5=0xB3` → `0x80` On)* |

---

### 22.3 Message Specifications: Live 6-Zone Ultrasonic PDW (`0x166`, `ADAS_PRK_20_20ms_1`)

Broadcast periodically at 20 ms (50 Hz) on **Bus 0 M-CAN**. DLC = 8 bytes. Transmitting node: **`ADAS_PRK` (`358` dec)**.

| 0-Indexed Byte | 1-Based Byte (`can-do`) | Bits | Bitmask | MICOM Signal | Zone / Signal | Values & Verification |
| :---: | :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | `D4` | [2:0] | `0x07` | `sig[862]` | `PDW_SystemState` | Live-confirmed `0x00` (`D4=0x48`) Standby → `0x01` (`D4=0x49`) Active/Monitoring when entering Reverse and during live FCTR alerts |
| `5` | `D6` | [2:0] | `0x07` | `sig[864]` | **Front Left (`PDWFL`)** | `SYS_VEHICLE_WARNING` type `9` |
| `5` | `D6` | [5:3] | `0x38` | `sig[865]` | **Front Center (`PDWFCTR`)** | `SYS_VEHICLE_WARNING` type `10` *(live-confirmed `D6=0x08` Level 1 in `ev6-7-7-26_logs_2.csv`)* |
| `6` | `D7` | [2:0] | `0x07` | `sig[866]` | **Front Right (`PDWFR`)** | `SYS_VEHICLE_WARNING` type `11` |
| `6` | `D7` | [5:3] | `0x38` | `sig[867]` | **Rear Left (`PDWRL`)** | `SYS_VEHICLE_WARNING` type `12` |
| `7` | `D8` | [2:0] | `0x07` | `sig[868]` | **Rear Center (`PDWRCTR`)** | `SYS_VEHICLE_WARNING` type `13` |
| `7` | `D8` | [5:3] | `0x38` | `sig[869]` | **Rear Right (`PDWRR`)** | `SYS_VEHICLE_WARNING` type `14` |

**3-Bit Zone Encoding** (verified from `rearcamera/custom/H.java`):
* `0` = Clear / No Obstacle (`0x00`)
* `1` = Zone 1 — Far / Green (`0x01` unshifted / `0x08` shifted `[5:3]`)
* `2` = Zone 2 — Medium / Yellow (`0x02` / `0x10`)
* `3` = Zone 3 — Close / Red, blinking (`0x03` / `0x18`)
* `4` / `7` = Sensor Fault / Error (`0x04`,`0x07` / `0x20`,`0x38`)

---

### 22.4 PCA, PDW Option Telemetry (`0x171` / `0x172` / `0x167`) & Writable USM / Camera TX (`0x4A8` / `0x4AD` / `0x4D9`)

All frames below are **Bus 0 M-CAN**, DLC = 8 bytes. TX idle baselines are directly verified from `IlTxDefaultInitValue` (`0x109AC8`) in `dec_micom_sw.bin`.

| Feature | Dir | CAN ID (Frame) | 1-Based Byte:Mask (0-based) | MICOM Proof & Verified Values / TX Sequences |
| :--- | :---: | :--- | :---: | :--- |
| **PDW Hardware Option (`PDWSupport`)** | RX | **`0x172`** (`ADAS_PRK_10_20ms_2`) | `D1:0x1C` (`D0[4:2]`) | `sig[835]` → `RvmConstants.java`: `0x00`=Default, `0x04`=RPAS, `0x08`=PAS *(live EV6 `D1=0x48`)*, `0x0C`=FSR, `0x10`=RPASF, `0x14`=PASF, `0x18`=Invalid |
| **PDW Auto-On** | RX / **TX** | **`0x172`** / **`0x4A8`** | `D1:0x60` / `D7:0x30` | RX `sig[836]`: `0x20`=Off, `0x40`=On *(live EV6 `D1=0x48` → On; BCM R-value companion on `0x432` `D8:0x38`, `sig[272]`)*.<br>**TX `0x4A8`** (`sig[594]`, `FUN_00069bee` case `0x15`, ROM idle `00 00 00 00 00 00 00 00`): Off=`00 00 00 00 00 00 10 00`, On=`00 00 00 00 00 00 20 00` (3× @ 40 ms → 3× idle) |
| **Parking Safety / PCA Mode** | RX / **TX** | **`0x171`** / **`0x4A8`** | `D4:0x07` / `D5:0xE0` | RX `sig[837]`: `0x01`=Off, `0x02`=Rear Warning Only, `0x03`=Rear Active Assist *(live EV6 `D4=0x03`)*.<br>**TX `0x4A8`** (`sig[589]`, `FUN_00069bee` case `0x16`, ROM idle `00 00 00 00 00 00 00 00`): Off=`... 20 00 00 00`, Warn=`... 40 00 00 00`, Active=`... 60 00 00 00` (3× @ 40 ms → 3× idle) |
| **PCA Live Equip / Fault Status** | RX | **`0x171`** (`ADAS_PRK_10_20ms_1`) | `D4:0x70` (`D3[6:4]`) | `sig[838]` → `SYS_VEHICLE_WARNING` type `16`: `0x00`=Normal, `0x10`=ESC Fault, `0x20`=Off, `0x30`=Sensor Blocked/Error, `0x40`/`0x70`=PCA Fault |
| **PCA Live Intervention Level** | RX | **`0x171`** (`ADAS_PRK_10_20ms_1`) | `D5:0x07` (`D4[2:0]`) | `sig[839]` → `SYS_VEHICLE_WARNING` type `17`: `0x00`=Inactive, `0x01`=Standby/Ready *(live in Reverse)*, `0x02`=Warning, `0x03`=Active Braking |
| **ADAS_PRK Option Info** | RX | **`0x167`** (`ADAS_PRK_20_20ms_2`) | `D7:0x0F` (`D6[3:0]`) | `sig[861]` → `FUN_00066d3a` (`0x817C`). Live EV6: `0x02` |
| **SVM Auto-On** | RX / **TX** | **`0x477`** / **`0x4AD`** | `D5:0xC0` / `D7:0xC0` | RX `sig[159]`: `0x40`=Off, `0x80`=On *(live EV6 `D5=0xB3` → On)*.<br>**TX `0x4AD`** (`sig[513]`, `FUN_00069bee` case `0x18`, **ROM & live idle `00 02 08 20 00 00 00 00`** preserving ambient lighting `0x200` RGB no-op latch): Off=`00 02 08 20 00 00 40 00`, On=`00 02 08 20 00 00 80 00` (3× @ 40 ms → 3× idle) |
| **SVM Guidelines & PDW OSD Overlay** | RX / **TX** | **`0x477`** / **`0x4D9`** | `D5:0x0F` / `D7:0xF0` | RX `sig[157]`: bit 0 = Guidelines, bit 1 = PDW OSD (`0x00`..`0x03`, live EV6 `0x03`).<br>**TX `0x4D9`** (`sig[291]` `HU_AVM_Option`, `FUN_0004f320` case `10`, **ROM idle `FF FF FF FF 7F FE FF FF`** keeping untouched camera nibbles at `0xF`/no-op): `0F`=Off, `1F`=Guidelines Only, `2F`=PDW OSD Only, `3F`=Both On in `D7` (3× @ 40 ms → 3× idle) |

#### Verified Live EV6 Frame Examples
* **PDW Idle (`0x166`)**: `[FE 6B 1F 48 00 00 00 00]` (`D4 & 0x07 = 0x00`, all 6 zones `Clear`)
* **PDW Active in Reverse (`0x166`)**: `[DB A5 0A 49 00 00 00 00]` (`D4 & 0x07 = 0x01`, all 6 zones `Clear`)
* **PDW Live Front-Center Alert Level 1 (`0x166`)**: `[F9 D4 9B 49 00 08 00 00]` (`D4 & 0x07 = 0x01`, `D6 & 0x38 = 0x08` FCTR Zone 1)
* **PCA Rear Active Assist Ready (`0x171`)**: `[6A 60 1A 03 00 00 04 01]` (`D4 & 0x07 = 0x03`, `D4 & 0x70 = 0x00`, `D5 & 0x07 = 0x00`)
* **PDW PAS Equipped + Auto-On Enabled (`0x172`)**: `[48 00 00 00 00 00 00 00]` (`D1 & 0x1C = 0x08`, `D1 & 0x60 = 0x40`)
* **Surround View Rear Active + Guidelines & PDW OSD On + SVM Auto-On (`0x477`)**: `[41 3D 20 01 B3 11 0C 04]` (`D1 = 0x41`, `D5 & 0xC0 = 0x80`, `D5 & 0x0F = 0x03`)

---

### 22.5 Firmware-Decoded Camera, Mirror Fold & Remote 360° Capture TX (`0x4D8` / `0x4D9` / `0x4A6` / `0x41F` / `0x4CD`)

Verified from `dec_micom_sw.bin` (`FUN_0004f320`, `IlTxDefaultInitValue` @ `0x109AC8`, `IlTxValidBits` @ `0x109C40`) and Android `com.hkmc.pgs` (`FmvConstants`, `RvmConstants`, `AvmConstants`) + `VRService` / `FindMyVehicle`:

| Feature / Signal | CAN ID | 1-Based Byte:Mask (0-based) | Idle Baseline (`D1..D8`) | Enum Values |
| :--- | :---: | :---: | :--- | :--- |
| **Side Mirror Fold (`OMUOSMirCtrl`)** | **`0x4D8`** | `D6:0xC0` (`B5:0xC0`) | Live `41 10 F0 F0 40 F2 FE 3C`<br>*(ROM `C3 3C F6 F0 C0 FF FE 3C`)* | `0`=Off (`D6=0x32`), **`1`=Fold (`D6=0x72`)**, **`2`=Unfold (`D6=0xB2`)**, `3`=Invalid/Idle (`D6=0xF2`). Sits 2 bits left of `HazardFromHUSVM` (`D6:0x30`). |
| **Remote 360° Capture Mode (`SVM_CaptureModeCMD`)** | **`0x41F`** | `D2:0x0C` (`B1:0x0C`) | `00 0C 00 00 00 00 00 00` | `0`=Default (`0x00`), `1`=Off (`0x04`), `2`=On (`0x08`), `3`=Invalid/Idle (`0x0C`) |
| **Remote 360° Capture View (`SVM_CaptureModeViewRequest`)** | **`0x4CD`** | `D5:0x1C` (`B4:0x1C`) | `00 00 00 00 1C 00 00 00` | `0`=Default, `1`=Front (`0x04`), `2`=Rear (`0x08`), `3`=Left (`0x0C`), `4`=Right (`0x10`), `5`=Top (`0x14`), `6`=Error, `7`=Idle (`0x1C`) |
| **Non-360° RVM Guidelines (`RVM_GdLnStaNvalueSet`)** | **`0x4A6`** | `D2:0x03` (`B1:0x03`) | `C0 00 00 00 00 00 00 00` | `0`=Not Used, `1`=Off (`0x01`), `2`=On (`0x02`), `3`=Invalid |
| **Non-360° RVM Menu (`HU_RVM_SelectedMenu`)** | **`0x4A6`** | `D2:0xFC` (`B1:0xFC`) | `C0 00 00 00 00 00 00 00` | `0`=Off (`0x00`), `1`=Rear View (`0x04`), `2`=Rear Top / Hitch (`0x08`), `3`=DRVM (`0x0C`), `0xF`=EOB |
| **360° SVM View Menu (`HU_AVM_SelectedMenu`)** | **`0x4D9`** | `D6:0xF8` (`B5:0xF8`) | `FF FF FF FF 7F FE FF FF` | 5-bit shifted `<<3` preserving `D6[2:0]=0x06`: `0x00`=Off, `0x01`=Rear, `0x02`=Front, `0x03`=Rear Left, `0x04`=Front Left, `0x05`=Rear Right, `0x06`=Front Right, `0x07`=Rear Wide, `0x08`=Front Wide, `0x0A`=DRVM, `0x0B`=Rear ARD, `0x0C`=Front ARD, `0x0D`=Rear Side, `0x0E`=Front Side, `0x0F`=AVM DRVM, `0x10`=Trailer Rear, `0x11`=Display Setting, **`0x12`=3D View** |
| **360° SVM Top Zoom (`HU_AVM_SelectedZoom`)** | **`0x4D9`** | `D3:0x30` (`B2:0x30`) | `FF FF FF FF 7F FE FF FF` | `1`=Zoom Out (`D3=0xDF`), `2`=Zoom Normal (`D3=0xEF`), `3`=Zoom In (`D3=0xFF`) |
| **360° SVM Mode / Camera Off / View Options** | **`0x4D9`** | `D3:0xC0`, `D6:0x06`, `D5:0x70`, `D8:0x0F`, `D8:0xF0` | `FF FF FF FF 7F FE FF FF` | `HU_AVM_SelectedMode` (`D3:0xC0`), `HU_AVM_CameraOff` (`D6:0x06`), `HU_AVM_TopView_Option` (`D5:0x70`: `1`=Wide, `6`=Around, `7`=Side), `HU_AVM_FrontView_Option` (`D8:0x0F`: `1`=Front, `2`=FL, `3`=FR, `4`=Wide, `5`=2-Section), `HU_AVM_RearView_Option` (`D8:0xF0`: `1`=Rear, `2`=RL, `3`=RR, `4`=Wide) |
---

## 23. Vehicle-to-Load (V2L) & Bi-Directional Power Export (`0x578` / `0x5D0` / `0x598` / `0x0C7` / `0x30E`)

E-GMP vehicles feature an Integrated Charging Control Unit (ICCU) capable of bidirectional AC power export (Vehicle-to-Load / V2L) up to 3.6 kW (230V / 16A in Europe/Asia or 120V / 15A–20A in North America). V2L powers an internal cabin 120V/230V AC socket under the rear seat and an external charging-port V2L adapter plug.

---

### 23.1 Subsystem Functional Scope & Safety Interlocks

1. **Discharge Threshold Protection & Edge Control**:
   - Direct edge control of the minimum V2L reserve threshold is commanded over CAN ID `0x0C7` (`D2`) with telemetry feedback monitored on `0x151` (`D7`) (see **Section 4.6** for full command and timing details).
   - When the High-Voltage Battery System drains down to the configured cutoff SOC, the ICCU immediately de-energizes the bi-directional inverter, trips the adapter output relay, and posts an acoustic/visual banner on the instrument cluster.
2. **AC Charging Current Derating (`0x0C7` Command / `0x30E` Status)**:
   - Configures maximum continuous current draw during Level 2 AC charging:
     - `0x01`: **Maximum (100%)** — Full 32A / 48A circuit capacity.
     - `0x02`: **Reduced (90%)** — Derates current draw by ~10% to protect aging household branch circuits.
     - `0x03`: **Minimum (60%)** — Derates current draw by ~40% (e.g. 16A on a 32A circuit).
3. **Hardware Adapter Detection & Mode Negotiation**:
   - The exterior V2L adapter contains a specific passive resistance encoding between the Proximity Pilot (PP) and PE pins. When inserted into the vehicle's charge receptacle, the ICCU detects the V2L impedance, locks the charge inlet motorized latch, and signals the VCU to approve high-voltage contactor closure.

---

### 23.2 Message Specifications: AC Charging Current Limit (`0x0C7` / `0x30E`)

Empirically verified from E-GMP M-CAN / E-CAN captures (`charging current.csv`).

* **Command Frame (`0x0C7`, Head Unit / M-CAN, DLC = 8)**:
  * Byte `D4` (0-indexed Byte 3): sent as a 3-frame burst (~40 ms spacing) followed by `00 00 00 00 00 00 00 00` release:
    * `00 00 00 01 00 00 00 00` → **Maximum (100%)**
    * `00 00 00 02 00 00 00 00` → **Reduced (90%)**
    * `00 00 00 03 00 00 00 00` → **Minimum (60%)**

* **Status Frame (`0x30E`, `VCMS_02_100ms_4`, Bus 0 & Bus 1, DLC = 8)**:

| 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :--- | :--- |
| `D5` | [1:0] | `0x03` | `AC_Current_Limit` | AC Charging Current Derate Mode (raw `D5` observed as `0x21`/`0x22`/`0x23`):<br>`0x01`: Maximum (100% full rating)<br>`0x02`: Reduced (90% derated current draw)<br>`0x03`: Minimum (60% derated current draw) |

#### Verified Frame Examples (`0x30E`)
* **Maximum AC Current (100%)**:
  `[00 00 28 05 21 00 00 XX]`
* **Reduced AC Current (90%)**:
  `[00 00 28 05 22 00 00 XX]`
* **Minimum AC Current (60%)**:
  `[00 00 28 05 23 00 00 XX]`

> [!NOTE]
> Charge-time estimate frames (`0x328`, `0x329`, `0x1F7`–`0x1F9`, `0x338`) recalculate ~2–3 s after `0x30E` changes, scaling inversely with the current limit (e.g., `0x329` `D2`–`D3` LE = `265 min` at 100%, `295 min` at 90%, `440 min` at 60%). Because those values depend on SOC, always read the current-limit setting from `0x30E` `D5 & 0x03`.
---

## 24. Active Air Flaps (AAF) & Thermal Aerodynamics (`0x584`)

E-GMP vehicles (Kia EV6, Hyundai Ioniq 5/6, Genesis GV60) feature dual motorized Active Air Flap shutters integrated into the front lower bumper intake. The flaps dynamically modulate frontal airflow between aerodynamic drag reduction (cruising efficiency) and high-volume cooling (DC ultra-fast charging, high-load hill climbs, or extreme ambient HVAC demand).

---

### 24.1 Subsystem Functional Scope & Control Strategy

1. **Aerodynamic Drag Reduction ($C_d$)**:
   - At highway speeds ($\ge 80	ext{ km/h}$ / $\ge 50	ext{ mph}$), when battery and power electrics coolant temperatures remain below thermal thresholds ($< 35^\circ	ext{C}$), the flaps close completely (`0x00`). This smooths frontal airflow, directing air beneath the flat aerodynamic underbody trays and reducing the vehicle drag coefficient ($C_d$) to as low as 0.21–0.28 depending on vehicle model.
2. **Intermediate & Thermal Cooling Demand**:
   - The Vehicle Control Unit (VCU) and Thermal Management System (TMS) command intermediate positions (`0x01` ~50% partial open or dynamic percentage `0-100%`) during moderate air conditioning compressor load or gentle regenerative braking thermal cycles.
3. **Ultra-Fast DC Charging & Heavy Dissipation**:
   - During 800V DC ultra-fast charging (up to 240–350 kW), high-voltage coolant chillers dissipate massive heat loads. The flaps rotate to 100% full open (`0x02`), accompanied by maximum cooling fan RPM, ensuring the battery pack stays within the optimal charging envelope.
4. **Anti-Pinch & Ice Jamming Failsafe**:
   - If freezing rain or road debris obstructs shutter rotation, the AAF ECU detects motor stall current, sets `CF_Aaf_ModeStatus = 0x02` (Failsafe), activates `CF_Aaf_WrnLamp`, and holds the flaps in the safest open position to prevent powertrain overheating.

---

### 24.2 Message Specifications: Active Air Flaps (`0x584`, `AAF11`)

Broadcast periodically at 100 ms (10 Hz). DLC = 8 bytes. Transmitting node: **Active Air Flap Controller (`AAF11` / `1412` dec)**. Receiving nodes: **VCU, Instrument Cluster (`CLU`), Engine/Motor Management (`EMS`)**.

#### Bitfield Layout

| 1-Based Byte (`can-do`) | Bits | Bitmask | Signal Name | Values & Functional Description |
| :---: | :---: | :---: | :--- | :--- |
| `D1` | [1:0] | `0x03` | `CF_Aaf_ActFlapStatus` | **Actual Air Flap Physical Position**:<br>`0x00`: Fully Closed (Drag Reduction)<br>`0x01`: Intermediate / Partial Open (~50%)<br>`0x02`: Fully Open (Maximum Cooling Airflow)<br>`0x03`: Initializing / Error |
| `D1` | [4:2] | `0x1C` | `CF_Aaf_ModeStatus` | **AAF Operating Mode**:<br>`0x00`: Automatic Thermal Control<br>`0x04`: Manual Test / Diagnostic Mode<br>`0x08`: Failsafe Protection Mode |
| `D1` | [5] | `0x20` | `CF_Aaf_WrnLamp` | **Cluster Warning Lamp Request**: `0` = Off, `1` = Warning Active |
| `D4` | [7:0] | `0xFF` | `CF_Aaf_PStatus` | **Flap Open Percentage**: `0%` (0x00) to `100%` (0x64) |

#### Verified Frame Examples (`0x584`)
* **Highway Cruising (Flaps Fully Closed, 0% Open)**:
  `[00 00 00 00 00 00 00 00]`
* **Moderate HVAC / Cooling Load (Intermediate ~50% Open)**:
  `[01 00 00 32 00 00 00 00]` (`D1 = 0x01`, `D4 = 0x32` / 50%)
* **350 kW DC Fast Charging (Flaps Fully Open, 100% Airflow)**:
  `[02 00 00 64 00 00 00 00]` (`D1 = 0x02`, `D4 = 0x64` / 100%)
* **Ice Jamming / Stall Warning (Failsafe Mode + Warning Lamp Active)**:
  `[2A 00 00 64 00 00 00 00]` (`D1 = 0x2A`: `0x02` open + `0x08` failsafe + `0x20` warning lamp)

---

## 25. EV Charging Start / Stop Control (`0x39B` on I-CAN + `0x4F1`/`0x4DD` on M-CAN)

Live-verified on a plugged-in 2023 Kia EV6 GT-Line (US) and cross-checked against EV6 MICOM (`FUN_00047f1e` / `TX_BUF_0x39B_h165`), `TM_HSCANServiceEV.requestImmediatelyCharging()`, and `IG3Checker`. Channel mapping: **Bus 0 = M-CAN, Bus 1 = I-CAN**.

### 25.1 Verified Dual-Bus Start & Stop Protocol (`0x39B` @ 5 Hz / 200 ms)

`0x39B` (`TMU_01_200ms`, DLC = 8, I-CAN) carries the charging command bits alongside the rolling alive counter and IG3 session flags (note: MICOM CSV tables use 0-based `D0..D7`; all bytes below are CAN Do **1-based `D1..D8`**):

| 0-Indexed | 1-Based | Bits (LSB0) | Mask | Signal | Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `3` | **`D4`** | `[5:2]` | `0x3C` | `CF_Tmu_AliveCnt1` | 4-bit rolling counter: `(cnt & 0x0F) << 2` (`0x00, 0x04, ..., 0x3C`) |
| `3` | **`D4`** | `[7:6]` | `0xC0` | `CHARGECTR` (`TMU1` `0x08`) | `1` (`0x40`) = Start Charging, `0` (`0x00`) = Stop / Idle |
| `4` | **`D5`** | `[1:0]` | `0x03` | `IMMECHAR_MODE` (`TMU1` `0x09`) | `1` = Immediate Charge Active, `0` = Off |
| `4` | **`D5`** | `[7:2]` | `0xFC` | `IMMECHAR_DATA` (`TMU1` `0x0A`) | `(SOC% - 40) << 2` (40%→`0`, 80%→`0xA0`, 100%→`0xF0`; combined with mode=1: `0xA1` for 80%, **`0xF1`** for 100% US/EU default) |
| `5` | **`D6`** | `[1:0]` | `0x03` | `IG3RLY` (`TMU1` `0x0B`) | **`0x03`** = IG3 session open (required before Start/Stop) |
| `5` | **`D6`** | `[7:6]` | `0xC0` | `CHAR_CANCEL` (`TMU1` `0x0D`) | `1` (`0x40` → `D6 = 0x43` with `IG3RLY=3`) = Stop Charging rising pulse; `0` (`0x03`) = falldown/clear |
| `6` | **`D7`** | `[4]` | `0x10` | `IG3DrvState` (`TMU1` `0x10`) | **`0x10`** = IG3 drive state active |

* **Start Sequence (`remote_charging_tmu` → Start Charging):**
  1. M-CAN `0x4F1` `00 D0 00 00 00 00 00 00` (3× @ 40 ms wake, plus 1 Hz `0x4F1` + `0x4DD` `00 00 00 00 08 00 00 00` keepalives).
  2. I-CAN `0x39B` @ 200 ms (~1 s IG3 open): `00 00 00 [cnt] 00 03 10 00`.
  3. I-CAN `0x39B` @ 200 ms (~3 s Start): `00 00 00 [0x40 | cnt] F1 03 10 00`.
  4. Close M-CAN session: `0x4F1` `00 C0 00 00 00 00 00 00` (3× @ 40 ms).
* **Stop Sequence (`remote_charging_tmu` → Stop Charging):**
  1. M-CAN `0x4F1` `00 D0` wake + ~1 s I-CAN `0x39B` IG3 open (`00 00 00 [cnt] 00 03 10 00`).
  2. ~2 s Rising `CHAR_CANCEL=1`: `00 00 00 [cnt] 00 43 10 00`.
  3. ~1 s Falldown `CHAR_CANCEL=0`: `00 00 00 [cnt] 00 03 10 00`, then M-CAN `0x4F1` `00 C0` close.

### 25.1b Observed Kia Connect Response Timeline (`remote_charge_start.csv`)

| t | Frame | Event |
| :--- | :--- | :--- |
| 18.07 | `0x4F1` | `00 F0` → `00 C0` (3 frames) |
| 19.08 | `0x4F1` | `00 C0` → `00 D0` (1 Hz keepalive) |
| 19.19 | `0x036`–`0x039`, `0x2AB`–`0x2AE`, `0x151`, `0x25x` | EV powertrain frames begin broadcasting |
| 20.25–20.65 | `0x2AE` D1 | `00→01→03→06` (contactor closure) |
| 22.69 | `0x258` | HV output voltage ~3 V → ~673 V |
| 24.47 | `0x4F1` | back to `00 C0` |
| 25.96 | `0x0C7` | `00 00 00 01 00 00 00 00` ×3, then all-zero ×3 (same burst as remote climate) |
| ~31 | `0x258`×`0x259` | steady ~10.4–10.6 kW AC (685 V, ~15.3 A) |

* The `0x4F1` wake sequence, `0x4DD`/`0x4D8`/`0x4E7`/`0x4E8` head-unit state changes and the `0x0C7` burst match the remote climate start (`remote_climate_start_ev6-2.csv`). No `0x4A2` is sent for a charge start.
* `0x0C7` D4=`0x01` is therefore **not** charge-specific; it is part of every remote wake session.

### 25.2 Firmware-Decoded Charging, Climate, V2L & Passive HV Signals (`CanGEN3CsmEv.java`)

All §25.2 candidates have now been decoded directly from `CanGEN3CsmEv.java` and `dec_micom_sw.bin`:

| Frame | Bus | Bitfield (`D1..D8`) | Official Signal | Decoded Meaning |
| :--- | :---: | :--- | :--- | :--- |
| **`0x25C`** | M-CAN + I-CAN | `D1:0x30`, `D3..D4` | `CF_Bms_FstCha` / `CR_Bms_QcChgRemainedTime_min` | DC Fast Charge active state + remaining DC fast-charge minutes |
| **`0x25D`** | M-CAN + I-CAN | `D4:0xFF` | `CF_Bms_ChgFinished` | Charging session finished flag |
| **`0x2AB` / `0x2AC`** | M-CAN + I-CAN | `0x2AB D4..D8`, `0x2AC D1..D3, D6, D8` | `VCU_04_100ms_1` / `VCU_04_100ms_2` (`G3CAN_VCU_04_1_M` / `_2_M`) | **Scheduled Departure 1 & 2 (times/days/enable), Off-Peak Charging window & mode (`VCU_SchedChgSet_OpModeSta`), and Scheduled Climate enable & target temp (`VCU_SchedClimateSet_TempVal`)** — companion RX frames to `0x2AD` (`HEVService`) |
| **`0x2AD`** | M-CAN + I-CAN | `D1:0x03/0x0C/0x30`, `D2:0x30`, `D4:0x30/0xC0` | `CF_Vcu_Aircon_Ctr`, `VCU_BattCondIndSta`, `CF_Vcu_Aircon_Finish`, `VCU_SchedClimateSet_DefrostEnSta`, `VCU_SchedClimateSet_TempUnitTyp` | VCU Remote/Normal climate control + **Battery Preconditioning Active Indicator** + Scheduled Climate defrost/unit (`0` = °C, `1` = °F) |
| **`0x30B`** | M-CAN + I-CAN | `D4:0x0C`, `D7:0x0C/0x30` | `CF_OBC_PD_Stat`, `CF_OBC_DCChargingStat`, `CF_OBC_ACChargingStat` | **Authoritative Plug Detect & AC/DC Charging Active** (paired with `0x326` `D5:0x03`) |
| **`0x444`** | M-CAN | `D8:0x03` | `C_SMKTeleEngineRunning` | M-CAN Remote Start / Remote Climate Running (`FUN_00048454 case 0x0f3`) |
| **`0x036`** | M-CAN + I-CAN | `D4:0x30`, `D5:0x0F` | `CF_Vcu_Ev_Rdy`, `TransSelectedGear` | **Authoritative EV System Ready** + Gear Position (`FUN_0004b384 case 0x3d6/3d7`) |
| **`0x2FC` + `0x237`** | I-CAN (+ Bus 0 partial) | `0x2FC D1..D2` (`int16_le * 0.1 A`), `0x237 D6..D7` (`uint16_le * 0.1 V`) | `CR_Bms_BatI_A`, `CR_Bms_BatTotV_V` | **Passive HV Pack Current & Voltage** (no UDS `0x7EC` polling required on I-CAN; check M-CAN gateway masking live) |
| **`0x322` / `0x324`** | I-CAN only | `0x322 D6:0x03`, `0x324 D7..D8` | `VCMS_V2XDisOpFlag`, `VCMS_V2LEstDischgRmnTime` | V2L Discharging Active flag & remaining runtime minutes |
| **`0x4EE` / `0x4EF`** | M-CAN TX | `0x4EE D1/D2/D5:0xC0`, `0x4EF D1..D7` | `EV_HU_EV_P_01_C` / `EV_HU_EV_P_02_C` | Off-Peak Tariff Schedule & Scheduled Departure + Cabin Preheat TX (`FUN_000758b8 cases 5/6`) |

#### 25.2a Scheduled Departure, Off-Peak Charging & Scheduled Climate (`0x2AB` / `0x2AC` / `0x2AD`, Bus 0 M-CAN + Bus 1 I-CAN)

Decoded bit-for-bit from `HEVService` (`G3CAN_VCU_04_1_M` / `G3CAN_VCU_04_2_M` / `G3CAN_VCU_04_3_M`) and empirically verified against live EV6 M-CAN + I-CAN captures (`ambient.csv`):

* **`0x2AB` (`VCU_04_100ms_1`)**: Bytes `D1`–`D3` (`B0`–`B2`) carry AUTOSAR CRC16 + alive counter (mask `D1`–`D3` to `0x00` for change detection). Live EV6 sample: `A8 0F E3 0C 0C 00 00 00` (Depart 1 & 2 = `12:00`, disabled).
  * `D4` (`B3`): `0x1F` = `VCU_DepartSet1_HrVal` (`0..23`), `0xE0 >> 5` = `VCU_DepartSet1_MinVal` (`×10 min`, `0..5`).
  * `D5` (`B4`): `0x1F` = `VCU_DepartSet2_HrVal` (`0..23`), `0xE0 >> 5` = `VCU_DepartSet2_MinVal` (`×10 min`, `0..5`).
  * `D6` (`B5`): `0x03`/`0x0C`/`0x30`/`0xC0` = `VCU_DepartSet1_Mon` / `Tue` / `Wed` / `Thu` (2-bit flags; `1` = active).
  * `D7` (`B6`): `0x03` = `VCU_DepartSet1_EnSta` (`0` = Off, `1` = Enabled), `0x0C`/`0x30`/`0xC0` = `VCU_DepartSet1_Fri` / `Sat` / `Sun`.
  * `D8` (`B7`): `0x03`/`0x0C`/`0x30`/`0xC0` = `VCU_DepartSet2_Mon` / `Tue` / `Wed` / `Thu`.
* **`0x2AC` (`VCU_04_100ms_2`)**: Static payload (no rolling counter). Live EV6 sample: `00 15 10 00 00 40 00 50` (Depart 2 Off; Off-Peak `21:00–16:00`, Mode `0` = Off; Sched Climate Off, Temp code `0x14` = `76 °F` / `24.0 °C`).
  * `D1` (`B0`): `0x03` = `VCU_DepartSet2_EnSta`, `0x0C`/`0x30`/`0xC0` = `VCU_DepartSet2_Fri` / `Sat` / `Sun`.
  * `D2` (`B1`): `0x1F` = `VCU_OffPeakTimeStHrVal` (`0..23`), `0xE0 >> 5` = `VCU_OffPeakTimeStMinVal` (`×10 min`).
  * `D3` (`B2`): `0x1F` = `VCU_OffPeakTimeEndHrVal` (`0..23`), `0xE0 >> 5` = `VCU_OffPeakTimeEndMinVal` (`×10 min`).
  * `D6` (`B5`): `0x03` = `VCU_SchedChgSet_OpModeSta` (`0` = Off / Immediate, `1` = Off-Peak Priority, `2` = Off-Peak Only).
  * `D8` (`B7`): `0x03` = `VCU_SchedClimateSet_EnSta` (`0` = Off, `1` = Enabled), `0xFC >> 2` = `VCU_SchedClimateSet_TempVal` (6-bit DATC code: `14.0 + raw * 0.5 °C` or `56 + raw °F`, unit in `0x2AD D4:0xC0`; `0x3F` = invalid).

---

## 26. Driver Profile Switching & Telemetry (`0x434` / `0x4D8` on Bus 0 M-CAN)

Verified from Gen5W STD5W MICOM (`CanRxInd_0x434_h48`, `FUN_0004f92a`, `FUN_0007fa1e`) and Android `USMService` / `UserProfileUSMService` / `UserProfileService` disassembly.

### 26.1 External Driver Profile Command (`0x434` `IAU_16_200ms`, Bus 0 M-CAN, DLC = 4)

Feeds the Digital Key 1.0 `UserProfile_IDRValue` path (`FROM_DIGITAL_KEY = 3`). Strictly on **Bus 0 (M-CAN)** (Bus 1 `0x434` only reads a separate status bit).

| Byte Index | 1-Based | Bit(s) | Mask | Signal | Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `1` | `D2` | Bits 2–5 | `0x3C` | `UserProfile_IDRValue` | `0x00`: Idle / ignored<br>`0x04`: **Guest** (`userType = 0`)<br>`0x08`: **Driver 1** (`userType = 1`)<br>`0x0C`: **Driver 2** (`userType = 2`) |

* **Change-Triggered**: `CanRxInd_0x434_h48` only raises the change flag when `D2 & 0x3C` changes from the previous frame. Always pulse `00 00 00 00` → `00 <target> 00 00` (3× @ 50 ms) → `00 00 00 00` (2× @ 50 ms) with **DLC = 4**.
* **Android Gating Window (`UserProfileService.checkPossibleStatus()`)**:
  * **Before ACC/IGN ON** (`LOGICON` / door unlock wake, `SYSTEMREADY`, `DELAYMODE`, `OFF`): switches active driver profile immediately.
  * **Startup Warning / Confirm Screen Visible** (`sys.boot.show_screen == true`, `sys.boot.confirm_screen == false`): broadcasts `com.mobis.intent.action.CHANGE_FOCUS_CONSENT` to change the selected profile on the startup screen.
  * **After tapping "Confirm" while ACC/IGN ON**: blocked by Android (`checkPossibleStatus()` returns `false`).

### 26.2 Active Driver Profile Telemetry (`0x4D8`, Bus 0 M-CAN, DLC = 8)

Broadcast by the Head Unit on Bus 0 M-CAN (`SetProfileIDRvalue(userId + 1)`):

| Byte Index | 1-Based | Bit(s) | Mask | Values |
| :---: | :---: | :---: | :---: | :--- |
| `5` | `D6` | Bits 0–3 | `0x0F` | `0x01`: **Guest**, `0x02`: **Driver 1**, `0x03`: **Driver 2** |

* Live EV6 Bus 0 example: `41 10 F0 F0 40 F2 FE 3C` (`D6 = 0xF2` → `D6 & 0x0F = 0x02` = **Driver 1**).

---

## 27. Vehicle Clock, Calendar & GPS Time Sync (`0x4F0` / `0x4EB` on Bus 0 M-CAN)

Verified from Gen5W STD5W MICOM (`FUN_0004ad9e` `case 0x33`, `FUN_0004e478`, `FUN_000758b8` `case 9`), Android `IGExtClock` / `DATCService` / `DVRSService` / `HEVService.sendCurrentTimeData()`, and live 2023 US Kia EV6 M-CAN captures. Both frames carry the Head Unit's **local timezone + DST** (`Calendar.getInstance()`), synchronized from GPS when `GPS_AUTO_TIME == 1`.

### 27.1 Full Calendar Date, Time & GPS Sync (`0x4F0` `HU_CLOCK_PE_02`, Bus 0 M-CAN, DLC = 8)

* **Direction / Cadence**: Head-Unit TX (`TX[79]`, RAM `0x40015AA2`), **~1 Hz** (event-driven on second tick). No CRC or rolling counter.
* **Live EV6 Captures**:
  * `4A 0B 21 0F 70 1A 12 01` → **2026-12-18 11:33:15 AM** (GPS Auto-Time, GPS Available, 12h)
  * `4A 0F 24 01 70 1A 13 02` → **2026-12-19 15:36:01 / 3:36:01 PM** (GPS Auto-Time, GPS Available, 12h)

| 0-Indexed Byte | 1-Based (`can-do`) | Bits | Mask | Official Signal | Encoding & Exact Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `[1:0]` | `0x03` | `HU_TimeSetting` | `0x00`=Not Set / No Real Time, `0x01`=Manual / User Time, **`0x02`=GPS Auto-Time**, `0x03`=Invalid |
| `0` | `D1` | `[5:2]` | `0x3C` | `HU_Status` | `0x04`=Booting HU, **`0x08`=GPS Available**, `0x0C`=Setting Mode, `0x10`=GPS Unavailable, `0x3C`=Invalid |
| `0` | `D1` | `[7:6]` | `0xC0` | `HU_TimeFormat` | `0x00`=Unknown, **`0x40`=12-Hour**, `0x80`=24-Hour, `0xC0`=Invalid |
| `1` | `D2` | `[7:0]` | `0xFF` | `HU_DisplayHour` | `0..23` (`0x00..0x17`, always 24-hour even in 12h mode; `0xFF`=Invalid) |
| `2` | `D3` | `[7:0]` | `0xFF` | `HU_DisplayMinute` | `0..59` (`0x00..0x3B`; `0xFF`=Invalid) |
| `3` | `D4` | `[7:0]` | `0xFF` | `HU_DisplaySecond` | `0..59` (`0x00..0x3B`, ticks every 1.00 s; `0xFF`=Invalid) |
| `4` | `D5` | `[5:2]` | `0x3C` | `HU_DisplayMonth` | `1..12` (`(D5 >> 2) & 0x0F`, `0x04`=Jan .. `0x30`=Dec; `0x3C`=Invalid) |
| `4` | `D5` | `[7:6]` | `0xC0` | `HU_DisplayYear1` | Century: `0x00`=19xx, **`0x40`=20xx**, `0x80`=21xx, `0xC0`=Invalid |
| `5` | `D6` | `[7:0]` | `0xFF` | `HU_DisplayYear2` | `0..99` (`year % 100`, e.g. `0x1A`=26 → `2026`; `0xFF`=Invalid) |
| `6` | `D7` | `[7:0]` | `0xFF` | `HU_DisplayDay` | `1..31` (`0x01..0x1F`, e.g. `0x12`=18; `0xFF`=Invalid) |
| `7` | `D8` | `[1:0]` | `0x03` | `HU_AM_PM_INFO` | `0x00`=24h / N/A, **`0x01`=AM**, **`0x02`=PM**, `0x03`=Invalid |
| `7` | `D8` | `[7:2]` | `0xFC` | `HU_ClockInfo` / `HU_ComRefresh` / `HU_ETDReq` | Analog-clock handshake bits (`0` steady-state on EV6; `D8[5:4]` briefly strobed `3→0` in MICOM `case 0x33`) |

> [!NOTE]
> **CAN Do Offline Clock Sync & Grouped HA Entities**: The ESP32 firmware (`process_vehicle_clock_4f0` in `can_engine.cpp`) continuously synchronizes its local clock via `mktime()` + `settimeofday()` whenever `0x4F0` reports `HU_Status == 2` (`GPS Available`) with a valid date/time and non-invalid `HU_TimeSetting`, keeping offline `time_condition` and `time_schedule` automations accurate without Wi-Fi/NTP. In Home Assistant and the catalog, these signals are grouped into two sensors — **`vehicle_time`** (formatted local time + `hour`, `minute`, `time_24h`, `time_12h`, `time_format`, `am_pm`, `gps_time_sync`, `gps_clock_status`, `gps_available`) and **`vehicle_date`** (`YYYY-MM-DD` + `year`, `month`, `month_name`, `day`, `day_of_week` from `0x4EB` with calendar fallback). Standby/shutdown `0xFF` invalid sentinel frames from MICOM are ignored so valid state is never overwritten with `"Invalid"`, and Byte `D4` (seconds) is masked out of raw MQTT frame diffing so `state/0x4F0` and `state/0x4EB` publish cleanly on minute/date/status transitions rather than at 1 Hz.

### 27.2 EV Schedule Clock & Day-of-Week (`0x4EB` `EV_HU_GW_P_05_C`, Bus 0 M-CAN, DLC = 8)

* **Direction / Cadence**: Head-Unit TX (`TX[84]`, RAM `0x40016388`), **cyclic 200 ms (5 Hz)** (seconds update at 1 Hz). No CRC or rolling counter.
* **Live EV6 Capture** (exact same instant as `0x4F0` above):
  * `04 58 21 0F 80 00 00 00` → **Friday** (`0x04`), **11:33:15** (`0x58 >> 3 = 11`, `0x21 = 33`, `0x0F = 15`), **Ready/Valid** (`0x80`).

| 0-Indexed Byte | 1-Based (`can-do`) | Bits | Mask | Field | Encoding & Exact Values |
| :---: | :---: | :---: | :---: | :--- | :--- |
| `0` | `D1` | `[6:0]` | `0x7F` | **Day of Week** *(non-sequential one-hot)* | `0x01`=**Sunday**, `0x40`=**Monday**, `0x20`=**Tuesday**, `0x10`=**Wednesday**, `0x08`=**Thursday**, `0x04`=**Friday**, `0x02`=**Saturday** |
| `1` | `D2` | `[7:3]` | `0xF8` | **Current Hour** (`0..23`) | `(hour & 0x1F) << 3` → decode as `D2 >> 3` |
| `2` | `D3` | `[7:0]` | `0xFF` | **Current Minute** (`0..59`) | Direct integer (`0x21` = 33) |
| `3` | `D4` | `[7:0]` | `0xFF` | **Current Second** (`0..59`) | Direct integer (`0x0F` = 15) |
| `4` | `D5` | `[7]` | `0x80` | **Time Valid / TMU Ready Flag** | `0x80`=Valid / Ready, `0x00`=Not Ready *(patched `\|= 0x80` by `remote_climate.cpp` during inline MITM remote climate)* |
| `5..7` | `D6..D8` | — | — | Unused | Always `0x00 0x00 0x00` |

---

## 28. Vector IL ROM Shared-Frame Idle Baselines (`IlTxDefaultInitValue` @ `0x109AC8`)

All Head Unit M-CAN TX frames sharing multiple signals MUST preserve the runtime post-pulse idle bytes verified from `dec_micom_sw.bin` (`IlTxDefaultInitValue` @ `0x109AC8`, `IlTxValidBits` @ `0x109C40`, and `FUN_0005aee8` / `HEVService` / `USM` timers):

| CAN ID | Bus | True Runtime Idle Baseline (`D1..D8`) | Critical Sibling-Clobber Hazard Avoided |
| :---: | :---: | :--- | :--- |
| **`0x0C7`** | M-CAN | **`00 FF 00 E0 07 00 00 00`** | Zeroing `D4:0xE0`/`D5:0x07` actively sends Battery Preconditioning Stop (`{0,0}`); zeroing `D2` clobbers V2L Min SoC (`0xFF` idle). |
| **`0x4C5`** | M-CAN | **`00 00 C0 00 FF FF 00 00`** | Zeroing `D3` clears `D3:0xC0`; zeroing sibling `D5` (AC) or `D6` (DC) overwrites the other charge limit to `0%`. |
| **`0x4FF`** | M-CAN | **`00 00 00 00 00 00 0F 0E`** | Zeroing `D7`/`D8` clobbers Charging Voice Prompts (`D8:0x0E` resets to `0x0E`) and sibling USM (`D7:0x0F`). |
| **`0x4A2`** | M-CAN | **`00 03 FF F0 FF FF FF 00`** *(or `D4=0xF3`)* | Preserves `C_TeleHeatingCmdIBOX` (`D2:0x03`), `C_PreCrankReq` (`D4:0xC0`), `HU_CDMOpenCmd` (`D4:0x30`), all 4 seat nibbles (`D5`/`D6`), and door lock/hazard fields (`D7`). |
| **`0x4A1`** | M-CAN | **`FF FF FF FF FF FF FF FF`** | Preserves heated steering wheel, rear defogger, trunk, windows, and sunroof idle bits. |
| **`0x4A9`** | M-CAN | **`00 00 00 00 00 00 00 00`** | All USM pulses reset to `0` after 3× active frames. |
| **`0x4AA`** | M-CAN | **`00 00 00 00 3E FF 03 07`** | 5-bit HUD sliders (`Height`, `Rotation`, `Brightness`) reset to `0x1F`. |
| **`0x4AD`** | M-CAN | **`00 02 08 20 00 00 00 00`** | Preserves 10-bit Ambient RGB no-op sentinel (`0x200`). |
| **`0x4C2`** | M-CAN | **`00 00 00 00 00 00 03 00`** | Preserves `D7=0x03` ROM init. |
| **`0x4D8`** | M-CAN | **`41 10 F0 F0 40 F2 FE 3C`** *(ROM `C3 3C F6 F0 C0 FF FE 3C`, valid `FF FF F6 FC C0 FF FE 3C`)* | Preserves `OMUOSMirCtrl` (`D6:0xC0`), `HazardFromHUSVM` (`D6:0x30`), RSPA HMI (`D3:0xF0`, `D4:0xFC`, `D5:0xC0`), and active profile/nav bits. |
| **`0x4D9`** | M-CAN | **`FF FF FF FF 7F FE FF FF`** *(valid `FF FF FF FF 7F FE FF FF`)* | Real HU SVM view/zoom/off/overlay TX (`0x476`/`0x477` are RX-only). |
| **`0x4A6`** | M-CAN | **`C0 00 00 00 00 00 00 00`** *(valid `F0 FF 00 00 00 00 00 00`)* | Non-360° Rear View Monitor (RVM) guidelines (`D2:0x03`) & menu (`D2:0xFC`). |
| **`0x41F`** | M-CAN | **`00 0C 00 00 00 00 00 00`** *(valid `00 0C 00 00 00 00 00 00`)* | Remote 360° Surround View `SVM_CaptureModeCMD` (`D2:0x0C`). |
| **`0x4CD`** | M-CAN | **`00 00 00 00 1C 00 00 00`** *(valid `0F 00 00 00 1C 00 00 00`)* | Remote 360° Surround View `SVM_CaptureModeViewRequest` (`D5:0x1C`). |
| **`0x4C3`** | M-CAN | **`E0 00 00 00 00 00 00 00`** *(valid `E0 FF 00 00 00 00 00 00`)* | Preserves `D1:0xE0` ROM init. |
| **`0x630` / `0x634`** | M-CAN | **`FF FF FF FF FF FF FF FF`** | Preserves SDVC (`0x630 D2:0x0E`), Navi active (`0x630 D1:0x30`), Navi vol (`0x634 D1`), and Navi priority (`0x634 D7:0xC0`). |
| **`0x631`** | M-CAN | **`F8 FF FF 0F 00 07 FC 00`** | Preserves AMP/SPDIF Mute (`D1:0xC0`/`D3:0x0C`), Rear Sleep (`D3:0xC0`), Horizon (`D4:0x0C`/`D7`), Intelli-Q (`D1:0x38`), Live Dynamic (`D6:0x07`). |
| **`0x658`** | M-CAN | **`FF FF FF 01 00 00 00 00`** | Preserves e-ASD Master Vol / Mode / Custom / APS idle fields (RX on `0x61A`/`0x61D`). |
| **`0x4F1`** | M-CAN | **`00 C0 00 00 00 00 00 00`** *(cold boot `00 F0`)* | Awake EV6 idle is `00 C0`; pulse `00 C8` → `00 C0` for ROA dismiss. |
| **`0x4AB`** | M-CAN | **`00 00 FE 80 FF FF 3E 00`** *(valid `FF FF FE FE FF FF FE FF`)* | Preserves `ClusterService` (`D3:0xFE` = `0x7F`), 17-bit `ClusterService.DISTANCE` (`D4:0x80, D5:0xFF, D6:0xFF` = `0x1FFFF`), and 5-bit `ClusterService.DURATION` (`D7:0x3E` = `0x1F`). Zeroing `D3..D7` clobbers service interval values. |
| **`0x4AC`** | M-CAN | **`00 00 00 00 00 00 00 00`** *(valid `00 00 00 00 00 00 00 FF`)* | All Cluster Theme & secondary Energy Reset pulses (`D8`) release back to `0x00` after 24 ticks (`~240–480 ms`). |
| **`0x2A3`** | M-CAN | **`00 00 00 00 00 00 00 00`** *(valid `E0 01 00 C0 0F 0C FF 01`)* | AR-HUD (`HUDEtc`), VESS Guide Mode, and `DoorETC` pulses release back to `0x00` after 24 ticks. |
| **`0x4C4`** | M-CAN | **`00 00 00 00 00 00 00 00`** *(valid `3F 3F C0 00 00 00 00 00`)* | `USM_UserProfile_Setting_C` (Digital Key / NFC / Profile link setup — **not** Vehicle Units). |
| **`0x4D7`** | M-CAN | **`03 07 00 00 00 00 00 00`** *(valid `F3 3F 00 00 00 00 00 00`)* | Internal HU boot / ignition / power-state sync (`FUN_00068df2`, `FUN_0006ffb8`, `FUN_00070096`, `FUN_000704e6`) — no user settings (skip for HA). |

---

## 29. Cluster Content, Theme, Efficiency Units, Service Reminder & AR-HUD / VESS USM (`0x4AB` / `0x4AC` / `0x472` / `0x473` / `0x2A3` / `0x660` / `0x661` / `0x4C4`)

Decoded bit-for-bit from Gen5W STD5W MICOM firmware (`dec_micom_sw.bin`: `FUN_0006a32a`, `FUN_0006a7d2`, `FUN_0006b52e`, `FUN_000696d6`, `FUN_0006a602`, `FUN_0006ab70`, `FUN_0006b0f2`, `FUN_00068df2`) and `Settings_W.dex` (`UnitSettingUtils.java`). All TX signals below operate on **Bus 0 (M-CAN)** and use the standard USM pulse-and-release pattern (pulse target value for 24 ticks / `~240–480 ms`, then release back to the ROM Idle frame).

### 29.1 Cluster Content, Efficiency Units & Service Reminder TX (`0x4AB`, Bus 0 M-CAN)

* **ROM Idle (`IlTxDefaultInitValue`)**: `00 00 FE 80 FF FF 3E 00`
* **Valid Bitmask (`IlTxValidBits`)**: `FF FF FE FE FF FF FE FF`
* **Critical Preservation Rule**: Every TX frame on `0x4AB` MUST keep `D3 = 0xFE`, `D4 |= 0x80` (bit 7), `D5 = 0xFF`, `D6 = 0xFF`, and `D7 = 0x3E` unless explicitly modifying Service Interval distance/duration.

| 0-Indexed Byte | 1-Based (`can-do`) | Mask (Width) | `USM.java` Setting | Notes / Typical Values |
| :---: | :---: | :---: | :--- | :--- |
| `B0` | `D1` | `0x03` (2b) | `ClusterContent.WELCOMESOUND` | Welcome / Goodbye chime (`1`=Off, `2`=On) |
| `B0` | `D1` | `0x1C` (3b) | `USM_Cluster_SET_ENG_Reset` | Energy Economy Auto Reset (Off / After Ignition / After Charging) |
| `B0` | `D1` | `0xE0` (3b) | `ClusterContent.VOICEGUIDANCEVOLUME` | Cluster / Voice Guidance volume level |
| `B1` | `D2` | `0x03` (2b) | `ClusterService.ENABLESERVICEINTERNAL` | Service Reminder Enable (`1`=Off, `2`=On) |
| `B1` | `D2` | `0x0C` (2b) | `ClusterContent.GEARPOSITIONPOPUP` | Gear Position Popup (`1`=Off, `2`=On) |
| `B1` | `D2` | `0x30` (2b) | `ClusterContent.WIPERLIGHTSDISPLAY` | Wiper / Lights Display (`1`=Off, `2`=On) |
| `B1` | `D2` | `0xC0` (2b) | `ClusterContent.TRAFFICINFO` | Traffic Info on Cluster (`1`=Off, `2`=On) |
| `B2` | `D3` | `0xFE` (7b) | `ClusterService` (Reset / Control) | Idle `0x7F` (`0xFE` shifted) |
| `B3` | `D4` | `0x06` (2b) | `ClusterContent.SPEEDODOMETERSUBSCALE` | Secondary Speedometer Sub-Scale (`1`=Off, `2`=On) |
| `B3` | `D4` | `0x18` (2b) | `Unit.FUELEFFICIENCYUNITMILE` | Efficiency Unit (Mile): `1`=US (`mi/kWh`), `2`=UK *(preserve `D4:0x80`)* |
| `B3` | `D4` | `0x60` (2b) | `Unit.FUELEFFICIENCYUNITKM` | Efficiency Unit (KM): `1`=`km/kWh`, `2`=`kWh/100km` *(preserve `D4:0x80`)* |
| `B3..B5` | `D4..D6` | `D4:0x80, D5:0xFF, D6:0xFF` (17b) | `ClusterService.DISTANCE` | Service interval distance value (idle `0x1FFFF`) |
| `B6` | `D7` | `0x3E` (5b) | `ClusterService.DURATION` | Service interval months (idle `0x1F`) |
| `B6` | `D7` | `0xC0` (2b) | `ClusterService` (Duration/Dist type) | Service interval type |
| `B7` | `D8` | `0x03` (2b) | `USM_Reset_C_REQ` | **Cluster Reset** (`1`=Trigger, `0`=Idle — **caution**, do not expose casually) |
| `B7` | `D8` | `0x0C` (2b) | `ClusterContent.ICYROADWARNING` | Icy Road Warning (`1`=Off, `2`=On) |
| `B7` | `D8` | `0x30` (2b) | `ClusterService.SERVICEREMINDERUNIT` | Service reminder distance unit (`km` vs `mi`) |
| `B7` | `D8` | `0xC0` (2b) | `USM_Reset_USM_SETTING_C_REQ` | **Factory Reset USM Settings** (`1`=Trigger, `0`=Idle — **caution**, do not expose casually) |

### 29.2 Cluster Theme & Auto-Link TX (`0x4AC`, Bus 0 M-CAN)

* **ROM Idle (`IlTxDefaultInitValue`)**: `00 00 00 00 00 00 00 00`
* **Valid Bitmask (`IlTxValidBits`)**: `00 00 00 00 00 00 00 FF`

| 0-Indexed Byte | 1-Based (`can-do`) | Mask (Width) | `USM.java` Setting | Notes |
| :---: | :---: | :---: | :--- | :--- |
| `B7` | `D8` | `0x03` (2b) | `ClusterContent.THEMEAUTOSETSTATUS` | Link Cluster Theme to Drive Mode (`1`=Off, `2`=On) |
| `B7` | `D8` | `0x1C` (3b) | `ClusterContent.THEMESTATUS` | Cluster Theme Selection (Theme A / B / C / Dynamic) |
| `B7` | `D8` | `0xE0` (3b) | `USM_Cluster_SET_ENG_Reset` (ext) | Secondary / EV Energy Economy Auto Reset |

### 29.3 Live Cluster Content & Theme Auto-Link RX (`0x472`, `h=35`, SRAM `0x40015B16`)

| 0-Indexed Byte | 1-Based (`can-do`) | Mask (Width) | Signal / USM Setting | Paired TX |
| :---: | :---: | :---: | :--- | :--- |
| `B3` | `D4` | `0x07` (3b) | `ClusterContent.VOICEGUIDANCEVOLUME` | `0x4AB D1:0xE0` |
| `B3` | `D4` | `0x38` (3b) | `USM_Cluster_SET_ENG_Reset` | `0x4AB D1:0x1C` |
| `B3` | `D4` | `0xC0` (2b) | `ClusterContent.WELCOMESOUND` | `0x4AB D1:0x03` |
| `B4` | `D5` | `0x03` (2b) | `ClusterContent.TRAFFICINFO` | `0x4AB D2:0xC0` |
| `B4` | `D5` | `0x0C` (2b) | `ClusterContent.WIPERLIGHTSDISPLAY` | `0x4AB D2:0x30` |
| `B4` | `D5` | `0x30` (2b) | `ClusterContent.GEARPOSITIONPOPUP` | `0x4AB D2:0x0C` |
| `B4` | `D5` | `0xC0` (2b) | `Unit.FUELEFFICIENCYUNITKM` | `0x4AB D4:0x60` |
| `B5` | `D6` | `0x07` (3b) | `Warning.WARNINGVOLUME` | `0x4A8 D8:0xE0` |
| `B5` | `D6` | `0x18` (2b) | `Unit.FUELEFFICIENCYUNITMILE` | `0x4AB D4:0x18` |
| `B5` | `D6` | `0x60` (2b) | `ClusterContent.ICYROADWARNING` | `0x4AB D8:0x0C` |
| `B6..B7` | `D7..D8` | `D7:0xC0, D8:0x01` (3b LE) | `USM_Cluster_SET_ENG_Reset` (EV/secondary) | `0x4AC D8:0xE0` |
| `B7` | `D8` | `0x06` (2b) | `ClusterContent.THEMEAUTOSETSTATUS` | `0x4AC D8:0x03` |

### 29.4 Live Service Reminder & Cluster Theme RX (`0x473`, `h=34`, SRAM `0x4001648E`)

| 0-Indexed Byte | 1-Based (`can-do`) | Mask (Width) | Signal / USM Setting | Paired TX |
| :---: | :---: | :---: | :--- | :--- |
| `B3` | `D4` | `0x03` (2b) | `ClusterService.SERVICEREMINDERMODE` | `0x4AB` |
| `B3` | `D4` | `0x0C` (2b) | `ClusterService.ENABLESERVICEINTERNAL` | `0x4AB D2:0x03` |
| `B3` | `D4` | `0x30` (2b) | `ClusterService.SERVICEREMINDERUNIT` | `0x4AB D8:0x30` |
| `B3..B4` | `D4..D5` | `D4:0xC0, D5:0x1F` (7b LE) | Service interval duration (months) | `0x4AB D7:0x3E` |
| `B4..B6` | `D5..D7` | `D5:0xE0, D6:0xFF, D7:0x3F` (17b LE) | Service interval distance | `0x4AB D4..D6` |
| `B7` | `D8` | `0x78` (4b) | `ClusterETC.THEMESTATUSNEW` (Live Cluster Theme) | `0x4AC D8:0x1C` |

### 29.5 AR-HUD Adjustment, VESS Guide Mode & DoorETC (`0x2A3` TX → `0x660` / `0x661` RX)

* **ROM Idle (`IlTxDefaultInitValue`)**: `00 00 00 00 00 00 00 00`
* **Valid Bitmask (`IlTxValidBits`)**: `E0 01 00 C0 0F 0C FF 01`

| 0-Indexed Byte | 1-Based (`can-do`) | Mask (Width) | `USM.java` Setting | Paired Live RX |
| :---: | :---: | :---: | :--- | :--- |
| `B3` | `D4` | `0xC0` (2b) | `DoorETC.ALLPOWERDOOROPEN` (`case 0x25`, slot 1) | — |
| `B4` | `D5` | `0x0F` (4b) | `EcoVehicle.VESSGUIDEMODESTATE` (`case 0x1B`, sub `11`) | — |
| `B5` | `D6` | `0x0C` (2b) | `HUDEtc.SPEED` (`case 0x23`, sub `2`) | `0x660 D5:0x0C` (2b) |
| `B6` | `D7` | `0x0F` (4b) | `HUDEtc.ARLEFTRIGHT` (`case 0x23`, sub `3`) | `0x661 D2:0x0F` (4b) |
| `B6..B7` | `D7..D8` | `D7:0xF0, D8:0x01` (5b) | `HUDEtc.ARVIEW` (`case 0x23`, sub `4`) | `0x661 D1:0xF8` (5b) |

#### 29.5.1 Complete `0x4AA` HUD Control Map (`0x4AA` TX → `0x660` / `0x661` RX)

Decoded from `FUN_000696d6` (`IlPutTx_sig540`–`IlPutTx_sig554`), `cases 1..4` (USM HUD status/control handlers), and `HeadUpDisplayCANValueMap.java`:

* **ROM Idle (`IlTxDefaultInitValue`)**: `00 00 00 00 3E FF 03 07` (`il_h=68`)
* **Valid Bitmask (`IlTxValidBits`)**: `FF FF FC C0 FE FF 0F 07`
* **Pulse Behavior**: 24 ticks (`~240–480 ms`) → release to idle (`0` for 2-bit toggles and 3-bit `Display Mode`; `0x1F` for 5-bit `Height`/`Rotation`/`Brightness`).
* **Critical Preservation Rule**: Every `0x4AA` TX frame MUST preserve `D5 = 0x3E`, `D6 = 0xFF`, `D7 |= 0x03`, and `D8 = 0x07` (except the signal actively being pulsed) so toggling one HUD setting never zeroes out `Height`, `Brightness`, or `Rotation`.

| 0-Indexed Byte | 1-Based (`can-do`) | Mask (Width) | `USM.java` Setting | Live RX State (`0x660` / `0x661`) | Verified Value Encoding |
| :---: | :---: | :---: | :--- | :--- | :--- |
| `B0` | `D1` | `0xC0` (2b) | `HUD Enable (On/Off)` (`case 1`, `sig540`) | `0x660 D4:0x03` | TX `1`=Off, `2`=On, `0`=Idle; RX `0`=Off, `1`=On |
| `B7` | `D8` | `0x07` (3b, idle `7`) | `HUD Display Mode` (`sig554`) | `0x661 D1:0x07` | `1`=Disabled, `2`=Standard, `3`=Augmented Reality |
| `B4` | `D5` | `0x3E` (5b, idle `0x1F`) | `HUDDisplayControl.HEIGHT` (`sig549`) | `0x660 D1:0xF8` | `0..19` = Level 1..20 (`0x1F` = Idle/Invalid) |
| `B5..B6` | `D6..D7` | `D6:0xE0, D7:0x03` (5b LE, idle `0x1F`) *(+ `D2:0xC0` `sig544`)* | `HUDDisplayControl.ROTATION` (`sig552`) | `0x660 D3:0xF8` | Sign-magnitude: `5..1` = CCW 5..1 (`-5..-1`), `0` = Center, `17..21` = CW 1..5 (`+1..+5`), `0x1F` = Idle |
| `B5` | `D6` | `0x1F` (5b, idle `0x1F`) | `HUDDisplayControl.BRIGHTNESS` (`sig551`) | `0x660 D2:0xF8` | `0..19` = Level 1..20 (`0x1F` = Idle/Invalid) |
| `B1` | `D2` | `0x03` (2b) | `HUDContentSelection.TURNBYTURN` (`sig541`) | `0x660 D5:0xC0` | TX `1`=Off, `2`=On, `0`=Idle; RX `0`=Off, `1`=On |
| `B2` | `D3` | `0xC0` (2b) | `HUDContentSelection.TRAFFICINFO` (`sig547`) | `0x660 D5:0x30` | TX `1`=Off, `2`=On, `0`=Idle; RX `0`=Off, `1`=On |
| `B2` | `D3` | `0x0C` (2b) | `HUDContentSelection.DRIVINGASSISTINFO` (`sig545`) | `0x660 D5:0x0C` | TX `1`=Off, `2`=On, `0`=Idle; RX `0`=Off, `1`=On |
| `B2` | `D3` | `0x30` (2b) | `HUDContentSelection.LANESAFETYINFO` (`sig546`) | *(not in EV6 RX mask)* | TX `1`=Off, `2`=On, `0`=Idle (action-only) |
| `B3` | `D4` | `0xC0` (2b) | `HUDContentSelection.BLINDSPOTSAFETYINFO` (`sig548`) | `0x660 D6:0x30` | TX `1`=Off, `2`=On, `0`=Idle; RX `0`=Off, `1`=On |
| `B6` | `D7` | `0x0C` (2b) | `HUDContentSelection.AVINFO` (`sig553`) | `0x660 D6:0x0C` | TX `1`=Off (`0x07`), `2`=On (`0x0B`), release `0x03`; RX `0`=Off, `1`=On |

*(Note: `HUDSpeedOdometer` — `SPEEDNUMBERSIZE` / `SPEEDCOLOR` — is accepted by `case 4` in the USM RX/IPC handler but has no TX cases in EV6's `FUN_000696d6`.)*

### 29.6 User Profile / Digital Key Setup (`0x4C4`) & Boot Sync (`0x4D7`)

* **`0x4C4`** (ROM Idle `00 00 00 00 00 00 00 00`, Valid `3F 3F C0 00 00 00 00 00`): All 6 signals (`D1:0x03`, `D1:0x3C`, `D2:0x03`, `D2:0x0C`, `D2:0x30`, `D3:0xC0`) belong to `USM_UserProfile_Setting_C` (`case 0x15` — Digital Key / NFC / Profile link settings), **not** Vehicle Units. Vehicle Units (`case 0x11`) are split across `0x4D8`, `0x4A8`, and `0x4AB` (`FUN_0006a7d2`).
* **`0x4D7`** (ROM Idle `03 07 00 00 00 00 00 00`, Valid `F3 3F 00 00 00 00 00 00`): Driven purely by MICOM boot / ignition / periodic state publishers — no user settings.

### 29.7 Verified USM & Unit Enum Values (`Settings_W.dex` `UnitSettingUtils.java`)

| Setting | TX / RX Location | Verified Raw Values |
| :--- | :--- | :--- |
| **Standard 2-bit USM Toggles** (`WELCOMESOUND`, `GEARPOSITIONPOPUP`, `WIPERLIGHTSDISPLAY`, `TRAFFICINFO`, `ICYROADWARNING`, `THEMEAUTOSETSTATUS`, `ENABLESERVICEINTERNAL`) | `0x4AB` / `0x4AC` ↔ `0x472` / `0x473` | `0`=Invalid/Idle, **`1`=Off**, **`2`=On** |
| **Distance / Speed Unit** | `0x4D8` | `0`=`km`, `1`=`mile` |
| **Efficiency Unit (KM)** | TX `0x4AB D4:0x60` ↔ RX `0x472 D5:0xC0` | `0`=Default, **`1`=`km/kWh`**, **`2`=`kWh/100km`**, `3`=Reserved |
| **Efficiency Unit (Mile)** | TX `0x4AB D4:0x18` ↔ RX `0x472 D6:0x18` | `0`=Default, **`1`=US (`mi/kWh`)**, **`2`=UK**, `3`=Reserved |
| **Temperature Unit** | `0x4A8 D8:0x18` | Gen3 E-GMP: **`0`=`°C`**, **`1`=`°F`** *(Gen2: `1`=`°C`, `2`=`°F`)*, `3`=Invalid |
| **Tire Pressure Unit** | `0x4A8 D5:0x1C` | **TX**: `0`=Default, **`1`=`psi`**, **`2`=`kPa`**, **`3`=`bar`**, `7`=Invalid<br>**RX**: **`0`=`psi`**, **`1`=`kPa`**, **`2`=`bar`**, `7`=Invalid |

---

## 30. Gen3 EV Telematics I-CAN & Dual-Bus RX/TX Map (`CanGEN3CsmEv` / `FUN_0004805e` / `FUN_00047f1e`)

Verified directly against decompiled EV6 MICOM C (`FUN_00047f1e` @ `0x047F1E`, `FUN_0004805e` @ `0x04805E`, NVRAM restore of `TX_BUF_0x39B_h165`), MICOM RX/TX signal tables, and decompiled Gen5W Android APKs (`CanGEN3CsmEv.java`, `TM_HSCANServiceEV.java`, `AdvancedACN.java`, `DiagWarningLampManager.java`, `DiagManager.java`). All byte offsets below use CAN Do **1-based indexing (`D1..D8`)**.

> [!NOTE]
> **MICOM Bus 1 (I-CAN) Forwarding Architecture (`FUN_0004805e`)**: MICOM raw-forwards all 316 Bus 1 (I-CAN) RX frames up to Android (`CID=0x8E, MID=0x0B`) for `CanGEN3CsmEv` to parse, while natively bit-parsing only `0x010`, `0x20B`, and `0x20C` on Bus 1. Crucially, **11 of the 29 telematics RX IDs also broadcast identically on Bus 0 (M-CAN)** (no I-CAN tap required), **5 appear on both buses with shorter DLCs or different bitfields on M-CAN** (making the telematics fault/status bytes I-CAN-only), and **13 are Bus 1 (I-CAN) only**.

### 30.1 EV Battery, Charging, OBC, LDC & Motor Control

| CAN ID | Message | Bus Availability (MICOM C Verified) | Signal Name | 1-Based Byte & Mask (`D1..D8`) | Scaling / Verified Values |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **`0x057`** | `BMS_26_500ms_2` | **I-CAN (Bus 1) only** (DLC=8) | `xEV_Bms_GDS_SOH` | `D8:0xFF` | **Passive HV Battery SOH** (8-bit raw %, no UDS poll; `0xFF`=invalid) |
| **`0x25E`** | `BMS_04_100ms_4` | **M-CAN & I-CAN** (DLC=8, `sig 666`) | `xEV_BatPwrSum_Kwh` | `D7..D8` (16b LE) | `((D8 << 8) \| D7) * 0.1` kWh |
| **`0x3B7`** | `OBC_02_200ms_2` | **M-CAN & I-CAN** (M-CAN DLC=4, `sig 405`) | `OBC_AcPwrDis` | `D4:0xFF` | `D4 * 0.1` kW (Live AC charging power) |
| **`0x33D`** | `CCM_01_100ms_3` | **M-CAN & I-CAN** (DLC=8, `sig 529`) | `CCM_EvseMainsPwr` | `D6:0x80, D7:0xFF` (9b) | `(D7 << 1) \| ((D6 >> 7) & 1)` kW (`511`=`0x1FF` invalid) |
| **`0x30D`** | `VCMS_02_100ms_3` | **M-CAN & I-CAN** (DLC=8, `sig 566/567`) | `VCMS_ChgAlarm_Stat` / `Subcode` | `D8:0x0F` / `D8:0xF0` | 4-bit alarm status (`0`=Normal) + 4-bit subcode (`(D8 & 0xF0) >> 4`) |
| **`0x336`** | `BMS_07_100ms_1` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Bms_StdCha_120V` | `D4:0x03` (2b) | `1` (`0x01`) = 120V trickle charge active |
| **`0x336`** | `BMS_07_100ms_1` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Bms_ChgFinishedForOBC` / `CF_Bms_Flt` | `D5:0xC0` / `D5:0x0C` | `0x40` = OBC charge finished / `0x04` = BMS fault |
| **`0x337`** | `BMS_07_100ms_2` | **I-CAN (Bus 1) only** (DLC=8) | `CF_BMS_ServiceLampReq` | `D6:0x03` (2b) | `1` (`0x01`) = Service Lamp ON |
| **`0x1F6`** | `BMS_08_100ms_1` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Bms_NormalChgForOBC` | `D7:0x0C` (2b) | `0x04` (`(D7 >> 2) & 3 == 1`) = Normal AC charge for OBC |
| **`0x1F8`** | `BMS_08_100ms_3` | **I-CAN for `D1:0x03`** *(M-CAN parses `D1:0x30, D2..D7`)* | `CF_Bms_VCRM_Req` | `D1:0x03` (2b) | `1` (`0x01`) = BMS VCRM MIL Request ON |
| **`0x2E6`** | `OBC_01_100ms_1` | **I-CAN for `D5..D6`** *(M-CAN DLC=4)* | `CF_OBC_FLT`, `SERVICE_LAMP_Req`, `VCRM_Req` | `D5:0x03`, `D6:0x0C`, `D6:0x03` | `1` = Fault / Service Lamp / VCRM Request ON |
| **`0x256`** | `LDC_01_100ms_1` | **I-CAN for `D6`** *(M-CAN DLC=4)* | `CF_Ldc_Flt`, `CF_Ldc_Srvlamp_Rqst` | `D6:0x0C`, `D6:0x03` | `1` = 12V DC-DC Fault / Service Lamp ON |
| **`0x483`** | `MCU_05_1000ms_3` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Mcu_VCRM_Req` | `D8:0x03` (2b) | `1` (`0x01`) = MCU VCRM Request ON |
| **`0x308`** | `MCU_09_1000ms_3` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Mcu_Lamp_Req` | `D8:0x03` (2b) | `1` (`0x01`) = MCU Warning Lamp ON |

### 30.2 Climate / HVAC (`DATC`)

| CAN ID | Message | Bus Availability (MICOM C Verified) | Signal Name | 1-Based Byte & Mask (`D1..D8`) | Scaling / Verified Values |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **`0x382`** | `DATC_05_200ms` | **M-CAN & I-CAN** (M-CAN DLC=7, `sig 507`) | `FATC6_CR_Fatc_TempDispUnit` | `D6:0x03` (2b) | `0` = °C, `1` = °F |
| **`0x383`** | `DATC_06_200ms` | **M-CAN & I-CAN** (DLC=8, `sig 498`) | `FATC6_CR_Fatc_FrDefLed` | `D5:0x18` (2b) | `(D5 >> 3) & 3` — Front Defroster LED status |
| **`0x147`** | `DATC_01_20ms_2` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Fatc_AcnCompFlt` | `D1:0x0C` (2b) | `0x04` = A/C compressor fault |
| **`0x1B1`** | `DATC_02_20ms_1` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Fatc_PTCFlt` | `D8:0x0C` (2b) | `0x04` = PTC cabin heater fault |

### 30.3 Chassis, Steering, ADAS, Lighting, Occupant & Crash Safety

| CAN ID | Message | Bus Availability (MICOM C Verified) | Signal Name | 1-Based Byte & Mask (`D1..D8`) | Scaling / Verified Values |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **`0x126`** | `SAS_01_10ms_1` | **M-CAN & I-CAN** (M-CAN DLC=7, `sig 914/915`) | `SAS_Angle` / `SAS_Speed` | `D4..D5` / `D6` | Signed 16-bit LE `* 0.1°` / 8-bit `* 4 °/s` |
| **`0x04C`** | `YRS_01_10ms_2` | **M-CAN & I-CAN** (M-CAN DLC=7, `sig 970`) | `CR_Yrs_LongAc` | `D5..D6` (16b LE) | `raw * 0.000127465 - 4.17677312` g |
| **`0x0EB`** | `MDPS_01_10ms_1` | **M-CAN & I-CAN** (M-CAN DLC=4, `sig 944`) | `CF_Mdps11_WLmp` | `D4:0x07` (3b) | `2` (`0x02`) = MDPS Warning Lamp ON |
| **`0x167`** | `ADAS_PRK_20_20ms_2` | **M-CAN & I-CAN** (M-CAN DLC=7, `sig 860`) | `CF_Spas_Stat` | `D4:0x3C` (4b) | `6` (`0x18`) = SPAS Fault / MIL |
| **`0x16C`** | `ADAS_PRK_21_20ms_2` | **I-CAN (Bus 1) only** (DLC=8) | `RSPA_Sta` | `D8:0x0F` (4b) | `6` or `8` = RSPA Fault / MIL |
| **`0x1BB`** | `RR_C_RDR_02_50ms_1` | **I-CAN for `D4:0x0F`** *(M-CAN parses `D4:0x30/0xC0, D5, D8`)* | `CF_BCW_Stat` | `D4:0x0F` (4b) | Blind-Spot Collision Warning status |
| **`0x35B`** | `AFS_01_100ms` | **I-CAN (Bus 1) only** (DLC=8) | `CF_Afs_LedHLStat` | `D1:0xC0` (2b) | `(D1 >> 6) & 3` — LED Headlight / AFS status |
| **`0x417`** | `ICU_07_200ms` | **I-CAN for `D7`** *(M-CAN DLC=5)* | `C_HLampBifuncLhOpenSts` / `Rh` | `D7:0x03` / `D7:0x0C` | `1` = LH / RH headlight bulb open fault |
| **`0x48B`** | `ODS_01_1000ms_1` | **M-CAN & I-CAN** (M-CAN DLC=5, `sig 135`) | `CR_Wcs_ClassStat` | `D5:0xFF` (8b) | Front passenger occupancy (`0x02`=Occupied, `0x01`=Unoccupied) |
| **`0x20B`** | `ACU_01_100ms_1` | **I-CAN (Bus 1) only** (MICOM native) | `CF_DriBkl_Stat` / `CF_PasBkl_Stat` / `CF_SWL_Ind` | `D5:0xC0`, `D5:0x30`, `D4:0x07` | Buckles: `1`=Buckled; `CF_SWL_Ind`: `1`=ACU MIL ON, `2`=VCRM2; DTC at `D6..D7` |
| **`0x20C`** | `ACU_01_100ms_2` | **I-CAN (Bus 1) only** (MICOM native `sig 1162`) | `CF_Acu_FltStat` | `D1:0x07` (3b) | `0` or `1` = Active/Valid ACU DTC fault |
| **`0x010`** | `ACU_02_00ms` | **I-CAN (Bus 1) only** (MICOM native `sig 1306`) | `Crash_Active_Status` / `Acu_TypOfCrash` | `D4:0x03` / `D5..D6` | `1` = Airbag Deployed; `Acu_TypOfCrash = (D6 << 8) \| D5` |

### 30.4 C-Verified `0x39B` (`TMU_01_200ms`) MICOM Handler Notes (`FUN_00047f1e`)

* **`case 0x11` is a raw 8-byte overwrite** (`memcpy(&TX_BUF_0x39B_h165, param_1 + 8, 8)`), not `AirCleaningCtrlReq` on EV6.
* **`case 0x0C` (`TMU_RDY`) is absent** from `FUN_00047f1e` on EV6.
* **NVRAM-Persisted Boot Fields**: `case 0x01` (`VI`, `D1:0x0C`, NVRAM `0xBE`), `case 0x0B` (`IG3RLY`, `D6:0x03`, NVRAM `0xDC`), and `case 0x10` (`SEPZONEDISP`, `D7:0x10`, NVRAM `0x139`) are restored into `TX_BUF_0x39B_h165` by MICOM at boot before Android starts.
