# Kia EV6 (E-GMP Gen5W) Firmware-Only Catalog Validation Report

**Firmware Sources Audited**:
- **MICOM Binary**: `dec_micom_sw.bin` (`CV_E.USA.S5W_M.V002.208.220711`, NXP MPC56xx/MPC57xx PowerPC e200 VLE, Vector CANbedded IL/TP)
- **Extracted Signal Tables**: `Docs/Micom_EV6_CAN_TX_RX_Master_Map.csv`, `Docs/Micom_EV6_TX_Signals_Complete.csv` (753 TX signals), `Docs/Micom_EV6_RX_Signals_Complete.csv` (1,308 RX signals), `Docs/CanGEN3EV_CAN_ID_Map.csv` (316 Gen 3 EV IDs)
- **Decompiled MICOM Handlers**: `scratch/vle_export/priority_handlers_decompiled.c`, `scratch/vle_export/extra_usm_handlers_decompiled.c`, plus 3 targeted Ghidra 12.1.4 headless VLE passes (`followup_decompiled.c` [106 funcs], `followup2_decompiled.c` [99 funcs], `followup3_decompiled.c` [21 funcs]) covering Audio/Meridian (`0x8F500..0x9B200`, `0xB3598..0xB3630`), Master CAN RX Signal Dispatchers (`FUN_000469a8`, `FUN_0004714c`, `FUN_00048454`, `FUN_0004b384`, `FUN_0008e06a`), System/DriveMode/Power/Rheostat (`0x62A00..0x69550`, `0x73A68..0x7417C`), Cluster/SVM/AMP (`FUN_0004dd7e`, `FUN_0004f320`, `FUN_00070aca`), `0x4A2` jump table (`0x06C01E`), and Vector IL ROM tables (`0x109AC8` / `0x109C40` / `0x10AEC0`)
- **Decompiled Gen5W Android APKs**: `USMService.java`, `USM.java`, `HEVService.java`, `HEV.java`, `BCMService.java`, `BODY.java`, `MicomAudioService.java`, `AudioSetup.java`, `AdvancedSoundEffectView.java`, `JsonVariable.java`, `ActiveSoundService.java`, `ActiveSoundUtils.java`, `PgsService.java`, `UNICameraProtocol.java`, `ClusterService.java`, `UNIClusterProtocol.java`, `SystemService.java`, `SystemProtocol.java`, `DriveMode.java`, `CanGEN3CsmEv.java`, `CanGEN3Csm.java`, `TM_HSCANServiceEV.java`

> **Byte Indexing & Bus Convention Used Throughout This Report**
> - **Bus 0 = M-CAN** (Multimedia / Body / USM / Cluster / AMP / HVAC)
> - **Bus 1 = I-CAN** (Telematics / HSCAN — `TM_HSCANServiceEV`, `CanGEN3CsmEv`, `0x39B` `TMU_01_200ms`; note that earlier extractor CSVs labeled Bus 1 as `Bus1_CCAN`)
> - **Byte offsets**: Written explicitly as **`B0..B7`** (0-based firmware offset) alongside **`[D1..D8]`** (1-based `can_do_catalog.json` / `convertCanFrame[1..8]` index) to prevent off-by-one translation errors.

---

## Executive Summary — Highest-Impact Firmware Discoveries

1. **Vector CANbedded ROM Idle Tables Found (`IlTxDefaultInitValue` @ `0x109AC8` & `IlTxValidBits` @ `0x109C40`)**: All 94 IL TX CAN IDs now have exact ROM boot defaults, valid bitmasks, and runtime post-pulse reset states — explaining the exact `0x0C7`, `0x4C5`, `0x4FF`, `0x4A2`, and `0x631`–`0x637` idle-byte bugs.
2. **`0x4A2` Completely Decoded (All 14 Active Signals + Jump Table @ `0x06C01E`)**:
   - **Charge Port Door (`HU_CDMOpenCmd`)** is **`0x4A2 B3:0x30 [D4:0x30]`** (`1=Close/0x10`, `2=Open/0x20`, `3=Idle/0x30`) — confirming `can_do_catalog.json` over `egmp_can_reference.md §14.1` (`D7` was actually `C_HazardFromIBOX`).
   - **Door Locks** are **`0x4A2 B6:0x30 [D7:0x30]`** (`C_CtrlDrUnlockRlyIBOX`) & **`B6:0xC0 [D7:0xC0]`** (`C_CtrlDrLockRlyIBOX`), preceded by `C_PreCrankReq` (`B3:0xC0 [D4:0xC0]`).
   - **Rear Seat Heat** (`USM_RearSeat_H_C_REQ`, `FUN_0006ad34`) is **`0x4A2 B5:0xF0 [D6:0xF0]`** (RL) and **`B5:0x0F [D6:0x0F]`** (RR), right after Front Drv/Pass on `B4 [D5]`.
   - **`driver_seat_memory` (`C_AVNIMSButtonCmd`)**: `0x4A2 B0` has **0 callers**, `case 0x12` is absent from `FUN_00049f0c`, and `case 0x15` (`ALL_HU_CNTL_E_01`) drops `imsOption`. EV6 Gen5W Head Unit has **no IMS seat memory recall TX** — however, **IMS RX status IS broadcast on M-CAN (`0x4CB` `PSM_01_00ms`, `0x386 B1:0x03`, `0x2A6 B0:0x07`)** feeding `SYS_IMS_DATA_M_RESP (0x814B)`.
   - **`0x4F2` (`comfort_profile_seats_wheel`)**: Proven via `FUN_0004dd7e case 0x11` + `UNIClusterProtocol` to be **`All_HU_CLU_PE_05`** (`HU_LanguageInfo`, `HU_WelcomeReady`, `HU_NaviStatus`, `HU_NaviDisp`, `HU_NaviCamSettingStatus`, `EV_HU_EVSUPPORT_C`, plus 10-bit HU auto-brightness PWM `0..1000` on `B6:0xC0, B7:0xFF`); seat/wheel/defog comfort profiles (`ALL_HU_GW_E_02`) live on **`0x4A2`**.
3. **Missing Bus 0 M-CAN Passenger Seat Frame Found (`0x475`)**: `0x49C` (`FR_SHVU_02_00ms`) is **I-CAN (Bus 1) only**. On **M-CAN (Bus 0)**, `FUN_00049f0c case 5` reads all four `DLC=1` seat frames identically: **`0x496`** (Driver), **`0x475`** (Passenger), **`0x438`** (RL), **`0x453`** (RR), with exact state mask **`B0:0x78 [D1:0x78]`** (`(B0 >> 3) & 0xF`) and option bits **`B0:0x07 [D1:0x07]`**.
4. **`ipedal_one_pedal_driving` Solved (Both TX & RX on M-CAN)**:
   - `0x410` is RX-only (`ICU_10_200ms`, `B2 [D3] = Batt_SoC`).
   - Real **i-Pedal TX** (`USMService.SetIPedal` -> `sendEcoVehicle(10)` -> `FUN_0006ab70 idx=9`): **`0x0C7 B2:0x0C [D3:0x0C]`** (2b, Bus 0 M-CAN).
   - Real **i-Pedal RX** (`FUN_0007fa1e case 0x1B` -> `FUN_000d0ca2`): **`0x2E3 B5:0x80 + B6:0x01 [D6:0x80 + D7:0x01]`** (`VCU_03_100ms_3`, 2b, Bus 0 M-CAN).
5. **All `0x542` & `0x410` USM Preferences Solved (TX + RX on M-CAN)**: Auto-Lock, Auto-Unlock, One-Touch Turn Signal, Headlight Delay, Smart Tailgate (`cgw_smart_proximity_trunk`), Welcome Mirror/Light (`cgw_welcome_mirror_light`), Wireless Charger, Seat Easy Access, Ambient Link/Dim, and ROA USM Toggle + ROA Active Alarm RX (`0x3C0 B2:0x07`) are all decoded from `FUN_0007fa1e` + `extra_usm_handlers_decompiled.c`.
6. **Scheduled Charging & Departure Climate Solved (M-CAN TX)**: `0x450` is absent and `0x321` is I-CAN RX-only. Real HU TX frames in `FUN_000758b8` + `HEVService.java` are **`0x4EE`** (Off-Peak Tariff Schedule), **`0x4EF`** (Scheduled Departure Times 1 & 2 + Scheduled Cabin Climate Preheat), and **`0x4EB`** (RTC Weekday/Time Sync).
7. **e-ASD (`0x658` TX + `0x61A`/`0x61D` RX) Solved**: `FUN_00051910` (`CID=0xCC, MID=0x57`) matches `ActiveSoundUtils.java` 1:1 — `0x658` really is e-ASD TX (idle `FF FF FF 01 00 00 00 00`), and **`0x61A` / `0x61D`** are the **M-CAN RX state frames**!
8. **§25.2 Charging Candidates, Remote Climate, V2L, & Passive HV Power Solved in `CanGEN3CsmEv.java`**: `0x25C` (`CF_Bms_FstCha`), `0x25D` (`CF_Bms_ChgFinished`), `0x2AD` (`CF_Vcu_Aircon_Ctr`, `CF_Vcu_NormalAirconCtr`, plus **`B1:0x30 = VCU_BattCondIndSta`**!), `0x444 B7:0x03` (`C_SMKTeleEngineRunning` on M-CAN!), `0x322`/`0x324` (V2L active flag + remaining time on I-CAN), and `0x2FC`/`0x237` (passive HV current & voltage on I-CAN, partially subscribed on M-CAN).
9. **Ghidra Follow-Up Closures (Audio DSP/Meridian, Drive Mode, Power/Rheostat, SWRC `0x448`, AVN `0x651`/`0x652`, Blind Spot/PDW)**:
   - **Meridian Horizon & Intelli-Q + SDVC + Quiet Mode + Navi Mix (100% Decoded on M-CAN)**: Horizon Mode = `0x631 B3:0x0C` (`0=Authentic, 1=Surround, 2=Custom`), Custom Imaging = `0x631 B6:0x1C`, Custom Immersion = `0x631 B6:0xE0`, Intelli-Q = `0x631 B0:0x38` (`0=Off, 1=Soft, 2=Normal, 3=Strong`), SDVC 4-step = `0x630 B1:0x0E`, Quiet Mode / Rear Sleep = `0x631 B2:0xC0`, Live Dynamic = `0x631 B5:0x07`, Navi/TTS Active/Vol/Priority = `0x630 B0:0x30` + `0x634 B0:0xFF` + `0x634 B6:0xC0`, AMP/SPDIF Mute RX feedback = `0x60D B0:0xC0` / `B2:0xC0`.
   - **Drive Mode RX Proven (`0x478` + `0x206`–`0x208`)**: `FUN_0004b384 case 0x94` proves **`0x478 B3:0xF0 [D4:0xF0]` (4b)** directly populates `mCurrentDrviceMode` (`SYS_DRIVE_MODE_DATA_M_RESP 0x8140`), while `0x208 B1:0xF0` is `mDriveModeType` and `0x206`/`0x207` carry Individual/My Drive feedback.
   - **`0x435` & Live Cluster Brightness Proven**: `0x435 B3:0xC0` is **`C_PpositionClutch`** (Park/Clutch interlock, NOT power state — ACC/IGN1/IGN3 in MICOM are hardwired GPIO; authoritative CAN EV Ready is **`0x036 B3:0x30`** on M-CAN & I-CAN!). Live cluster illumination level (1–21) is **`0x1AB B5:0xF8 [D6:0xF8]`** (`CLU_01_20ms_1` → `SYS_RHEOSTAT_M`), whereas `0x474 B7:0xC0` is `CLU_RhstaSwiSta` (rocker switch) and `0x474 B4:0x80..B7:0x01` is `Lamp_AutoLtSnsrHorVals` (ambient light sensor).
   - **SWRC `0x448`, AVN `0x651`/`0x652`, & RCCA/Blind-Spot `0x1E6`/`0x1E7` Decoded**: `FUN_000469a8` maps all 9 non-overlapping 2-bit slots on `0x448` to fixed SWRC key IDs (`2..8, 10, 11`, zero Hyundai/Kia branching); `FUN_000478e0` + `FUN_0004714c` map `0x651` rotary encoders + push buttons and all 14 active `0x652` bezel buttons; `FUN_0004b384` decodes M-CAN RCCA/rear-radar warnings on **`0x1E6 B4:0x0C/0x30`** & **`0x1E7 B1:0x03`** plus 8 PDW zones on **`0x166`/`0x171`**.

---

## Tier 1 — Broken, Colliding & Legacy Gen 2A Entities

### 1.1 Audio DSP / Meridian AMP & e-ASD (`0x630`–`0x639`, `0x658`, `0x60C`–`0x60F`, `0x61A`, `0x61D`)

| Entity / ID | Bus | Firmware Verdict | Exact Firmware Details |
| :--- | :--- | :--- | :--- |
| **`0x637` TX** (Vol/Bal/Fad/EQ) | **M-CAN (Bus 0)** | **100% Verified TX** | 6×8-bit signals (`FUN_00091f66`, `FUN_000926dc..92938`): **`B0 [D1]`** = Main Volume, **`B1 [D2]`** = Balance, **`B2 [D3]`** = Fader (`0x14 - val`), **`B3 [D4]`** = Treble, **`B4 [D5]`** = Bass, **`B5 [D6]`** = Mid. ROM `IlTxDefaultInitValue`: **`FF FF FF FF FF FF 00 00`** (confirmed by `FUN_0005aee8`). |
| **`0x631` TX** (Meridian Horizon / Intelli-Q / Mute / Quiet Mode / DSP) | **M-CAN (Bus 0)** | **100% Decoded TX** | All 12 signals decoded via `FUN_0009359e`, `FUN_000934fa`, `FUN_0009356c`, `FUN_00092d4c`, `FUN_00091658`, `FUN_00070aca`, and `0xB3598..0xB35FA` wrappers (see full `0x631`/`0x630`/`0x634` table below). ROM boot init: **`D0 FF F7 03 00 07 FC 00`**; `FUN_0005aee8` resets active fields to **`F8 FF FF 0F 00 07 FC 00`**. |
| **`0x630` & `0x634` TX** (SDVC / Navi-TTS Mix & Volume) | **M-CAN (Bus 0)** | **100% Decoded TX** | **`0x630 B1:0x0E [D2:0x0E]`** (3b, `FUN_00091ec2`) = **SDVC 4-Step** (`0=Off, 1=Low, 2=Mid, 3=High`); **`0x630 B0:0x30 [D1:0x30]`** (2b, `FUN_0009221e`/`92524`) = **Navi/TTS Active**; **`0x634 B0:0xFF [D1]`** (8b, `FUN_000923ac`) = **Navi/TTS Volume**; **`0x634 B6:0xC0 [D7:0xC0]`** (2b, `FUN_000b35f2`) = **Navi/TTS Priority** (`1=Priority Navi, 0=Priority AV/Same`). Completely replaces broken `audio_sdvc` (`0x60C`/`0x520`) and `audio_chime_nav_mix` (`0x60D`). |
| **`0x633`, `0x635`, `0x636`, `0x639`, `0x3AE`, `0x439` TX** | **M-CAN (Bus 0)** | **Verified TX** | Multi-channel voice/TTS/chime/gain frames (`FUN_0008f5f8`, `FUN_000929c8`, `FUN_00093148`, `FUN_000931f4`, `FUN_00093318`, `FUN_00093442`), initialized to all-`0xFF` by `FUN_0005aee8`. |
| **`0x60C` (`AMP_HU_PE_01`) & `0x60D` (`AMP_HU_PE_02`) RX** | **M-CAN (Bus 0)** | **Verified RX-Only (Key Bits Decoded)** | Subscribed in MICOM FullCAN RX (`0x60C`: DLC=8, 15 sigs; `0x60D`: DLC=7, 8 sigs). Verified consumers: **`0x60C B0:0x30 [D1:0x30]`** (`== 2`: AMP Ready/Init handshake, `FUN_0005abf0`/`FUN_00091658`), **`0x60C B1:0x38 [D2:0x38]`** (`1` or `7`: AMP Fault/Mute-hold, `FUN_00054dca`), **`0x60D B0:0xC0 [D1:0xC0]`** (`AMP_Mute` feedback, `FUN_00070aca`), **`0x60D B2:0xC0 [D3:0xC0]`** (`AMP_SPDIFMute` feedback, `FUN_00070aca`), **`0x60D B1:0x03`** (AMP diag/update ready, `FUN_00059efe`). Proves `0x60D` is AMP → HU RX only; `0x520` is **absent** from EV6 firmware. |
| **`0x60E` (`AMP_HU_PE_03`) & `0x60F` (`AMP_HU_PE_04`) RX** | **Not in MICOM** | **Needs Live Capture / AMP FW** | Named in `CanGEN3EV_CAN_ID_Map.csv`, but **neither `0x60E` nor `0x60F` is subscribed in `dec_micom_sw.bin`**. Head Unit MICOM ignores both IDs, so resolving `0x60E B1 [D2]` (Balance vs. Spatial) and `0x60F` diagnostics requires live bus capture (or AMP firmware). |
| **`audio_surround_sound` / `audio_sdvc` / Meridian Horizon / Intelli-Q** | **M-CAN (Bus 0)** | **100% Decoded TX (Meridian)** | Every EV6 Meridian/DSP control is decoded below. Note that legacy Harman/Lexicon/Bose wrappers (`FUN_000b35e2`/`e6`/`ea` VIP/QLS/Clari-Fi, `FUN_000b35ee` Bose/Bass, `FUN_000b35a6`/`d6`) are compiled to **NO-OP stubs (`return 0`)** in EV6 US firmware — EV6 uses **Meridian Horizon (`0x631 B3/B6`)**, **Meridian Intelli-Q (`0x631 B0:0x38`)**, and **SDVC (`0x630 B1:0x0E`)**. |
| **`active_sound_design_asd_profile` (`0x658` TX + `0x61A`/`0x61D` RX)** | **M-CAN (Bus 0)** | **100% Decoded (TX & RX!)** | `FUN_00051910` (`CID=0xCC, MID=0x57`) maps 1:1 to `ActiveSoundUtils.java` (`sendMicomData(-52, 87, 0, 87, sub, ...)`). **ROM Idle**: **`FF FF FF 01 00 00 00 00`**. See exact signal table below. |

#### Exact `0x631`, `0x630`, & `0x634` Audio DSP / Meridian / SDVC / Nav-Mix TX Map (Bus 0 M-CAN)

| Feature / `AudioSetup` Command | MICOM Handler / Wrapper | CAN ID & Bitfield (`B0..B7` / `[D1..D8]`) | Width | Values (Verified in `MicomAudioService` / `SoundSettings`) |
| :--- | :--- | :--- | :---: | :--- |
| **Meridian Intelli-Q** (`AUDIO_SET_INTELLIQ_MODE_C`) | `FUN_0009359e case 0x55` → `FUN_0009356c` (`sig 86`) | **`0x631 B0:0x38`** `[D1:0x38]` | 3b | `0` = Off, `1` = Soft, `2` = Normal, `3` = Strong (`JsonVariable.MeridianIntelliQ`) |
| **AMP Mute** (`AUDIO_SET_MUTE_CONTROL_C`) | `FUN_00091658`/`91900`, `FUN_000b35ba` (`sig 87`) | **`0x631 B0:0xC0`** `[D1:0xC0]` | 2b | `0` = Unmute/Release, `1` = Mute (RX echo: `0x60D B0:0xC0`) |
| **Audio Source / Mode + VEQ/Surround** (`AUDIO_SET_VEQ_n_SURROUND_C`) | `FUN_0009359e case 0x21`, `FUN_000b359e` (`sig 88`) | **`0x631 B1:0xFF`** `[D2:0xFF]` | 8b | `mode \| VEQ` (`0x00=Off, 0x40=Innocente, 0x80=Forza, 0xC0=Concerto`; `0xEE=Surround On`) |
| **AV / SPDIF Mute** (`AUDIO_SET_MUTE_CONTROL_C`) | `FUN_00091658`/`91900`/`92d4c`, `FUN_000b35c2` (`sig 90`) | **`0x631 B2:0x0C`** `[D3:0x0C]` | 2b | `0` = Unmute, `1` = Mute (RX echo: `0x60D B2:0xC0`) |
| **AMP Reset / Watchdog Recovery** | `FUN_00070aca` → `FUN_000b35ca` (`sig 91`) | **`0x631 B2:0x30`** `[D3:0x30]` | 2b | `0`/`1` internal AMP reset handshake |
| **Quiet Mode / Rear Sleep** (`AudioSetup.REAR_SLEEP`) | `FUN_0009359e case 0x3a` → `FUN_00092d4c` (`sig 92`) | **`0x631 B2:0xC0`** `[D3:0xC0]` | 2b | `1` = Quiet Mode ON (`sub=4`), `0` = OFF (`sub=5`; pre-pulsed with `3`) |
| **Meridian Horizon Mode** (`AUDIO_SET_MERIDIAN_MODE_C sub=0`) | `FUN_0009359e case 0x54` → `FUN_000934fa` (`sig 94`) | **`0x631 B3:0x0C`** `[D4:0x0C]` | 2b | **`0` = Authentic**, **`1` = Surround**, **`2` = Custom** (`AdvancedSoundEffectView`) |
| **Live Dynamic** (`AUDIO_SET_LIVE_DYNAMIC`) | `FUN_0009359e case 0x35` → `FUN_000b35da` (`sig 95`) | **`0x631 B5:0x07`** `[D6:0x07]` | 3b | `0` = Off, `2` = Natural, `3` = Concert (`AudioSetup.LIVE_DYNAMIC`) |
| **Meridian Custom Imaging** (`sub=1`, `mMeridianCustomStreo`) | `FUN_0009359e case 0x54` → `FUN_000934fa` (`sig 96`) | **`0x631 B6:0x1C`** `[D7:0x1C]` | 3b | Custom Imaging slider (`0..6`, `MeridianHorizonCustom`) |
| **Meridian Custom Immersion** (`sub=2`, `mMeridianCustomFocused`) | `FUN_0009359e case 0x54` → `FUN_000934fa` (`sig 97`) | **`0x631 B6:0xE0`** `[D7:0xE0]` | 3b | Custom Immersion slider (`0..6`, `MeridianHorizonCustom`) |
| **Navi / TTS Active Flag** (`AUDIO_SET_NAVI_TTS_MODE_C`) | `FUN_0009221e`/`FUN_00092524` (`sig 98`) | **`0x630 B0:0x30`** `[D1:0x30]` | 2b | `0` = Off (`param=1`), `1` = Active (`param=2`) |
| **SDVC 4-Step** (`AUDIO_SET_SDVC_STEP_C`) | `FUN_0009359e case 0x37` → `FUN_00091ec2` (`sig 100`) | **`0x630 B1:0x0E`** `[D2:0x0E]` | 3b | `0` = Off, `1` = Low, `2` = Mid, `3` = High (`AudioSetup.SVDC`) |
| **Navi / TTS Guidance Volume** (`AUDIO_SET_NAVI_TTS_VOLUME_C`) | `FUN_0009359e case 0x0e/0x56` → `FUN_000923ac` (`sig 77`) | **`0x634 B0:0xFF`** `[D1:0xFF]` | 8b | `0..35` (`0x23`) for Kia (`DAT_4000bc1d == 'K'`), `0..15` otherwise |
| **Navi / TTS Audio Priority** (`AUDIO_SET_NAVI_TTS_MODE_C`) | `FUN_00092524` → `FUN_000b35f2` (`sig 78`) | **`0x634 B6:0xC0`** `[D7:0xC0]` | 2b | `1` = Priority Navi (`NAVI_TTS.PRIORITY_NAVI`), `0` = Priority AV / Same |

#### Exact `0x658` (e-ASD TX) & `0x61A` / `0x61D` (e-ASD RX) Layout (Bus 0 M-CAN)

| `ActiveSoundUtils` Signal | Sub-cmd | TX `0x658` Bitfield (`0`-based / `[1`-based`]`) | Idle Val | RX Frame & Bitfield (Bus 0 M-CAN) |
| :--- | :---: | :--- | :---: | :--- |
| `ADP_IL_C_HU_ADP_ASD_MASTER_VOLUME` | `1` | `B0:0x80, B1:0x03` `[D1:0x80, D2:0x03]` (3b) | `7` (`0x7`) | `0x61A B0:0xE0` `[D1:0xE0]` (3b) |
| `ADP_IL_C_HU_ADP_EV_ASD_MODE` | `10` | `B0:0x7C` `[D1:0x7C]` (5b) | `31` (`0x1F`) | `0x61A B5:0xC0, B6:0x07` `[D6..D7]` (via `FUN_000cfd7c`) |
| `ADP_IL_C_HU_ADP_EV_ASD_CUSTOM_MODE` | `11` | `B1:0x7C` `[D2:0x7C]` (5b) | `31` (`0x1F`) | `0x61A B1:0xE0, B2:0x03` `[D2..D3]` (via `FUN_000cfd40`) |
| `ADP_IL_C_HU_ADP_EV_ASD_CUSTOM_RESET` | `12` | `B2:0x80, B3:0x01` `[D3:0x80, D4:0x01]` (2b) | `3` (`0x3`) | *(command pulse)* |
| `ADP_IL_C_HU_ADP_EV_ASD_CUSTOM_VOLUME` | `13` | `B1:0x80, B2:0x0F` `[D2:0x80, D3:0x0F]` (5b) | `31` (`0x1F`) | `0x61A B1:0x1F` `[D2:0x1F]` (5b) |
| `ADP_IL_C_HU_ADP_EV_ASD_APS` | `14` | `B2:0x70` `[D3:0x70]` (3b) | `7` (`0x7`) | `0x61A B2:0x1C` `[D3:0x1C]` (3b) |
| `ADP_IL_M_ADP_MAKER_ID` / Support | `0` (RX) | *(unused `B0:0x03` idle=`3`)* | `3` | `0x61D B0:0x0F` `[D1:0x0F]` (4b) & `B0:0xC0, B1:0x07` |

*(Unpacking the catalog's hardcoded `0x658` payload `8B 8B AF 00`: `B0:0x03=3` (idle), `EV_ASD_MODE=2`, `MASTER_VOL=7` (idle), `CUSTOM_MODE=2`, `CUSTOM_VOL=31` (idle), `APS=2`, `CUSTOM_RESET=1`. That confirms the catalog bytes were a real captured e-ASD snapshot — and now both exact fields and `0x61A` RX state are known.)*

---

### 1.2 USM Settings, `0x410` / `0x542` Replacements, i-Pedal & Tier 4 USM/ROA

**Negative proofs (100% firmware-verified)**:
- **`0x542` (`HU_USM_E_02`)**: Completely absent from `dec_micom_sw.bin` and `CanGEN3EV_CAN_ID_Map.csv`.
- **`0x410` (`ICU_10_200ms`)**: RX-only in MICOM. On Bus 0 M-CAN, MICOM reads only **1 signal** (`B2:0xFF [D3:0xFF]` = `Batt_SoC`, 12V IBS SOC in `FUN_00049f0c case 5` byte `0x1b`). Therefore **`ipedal_one_pedal_driving` TX `0x410`**, **`cgw_smart_proximity_trunk` RX `0x410 B4`**, and **`cgw_welcome_mirror_light` RX `0x410 B2`** are all invalid on `0x410`.

#### Complete Firmware-Verified USM TX & RX Table (All Bus 0 M-CAN)
Traced end-to-end from `USMService.java` → `FUN_0007fa1e` (IPC `0x11xx` router + `0xFA` RX reader) → `extra_usm_handlers_decompiled.c` (`FUN_000696d6..FUN_0006b3f8`). Note: MICOM pulses each USM field with its all-1s mask (`3`/`7`/`0xF`) before writing the value, then resets to `0` (except `0x4FF B6:0x0F`, `0x4FF B7:0x0E`, and `0x4AA` 5-bit HUD sliders, which reset to all-1s).

| Feature / Catalog Entity | `USMService` Call | MICOM TX (`B0..B7` / `[D1..D8]`) | Reset Val | MICOM RX (`B0..B7` / `[D1..D8]`) |
| :--- | :--- | :--- | :---: | :--- |
| **i-Pedal (`ipedal_one_pedal_driving`)** | `sendEcoVehicle(10)` (`0x111B`) | **`0x0C7 B2:0x0C`** `[D3:0x0C]` (2b) | `0` | **`0x2E3 B5:0x80, B6:0x01`** `[D6:0x80, D7:0x01]` (2b, `VCU_03_100ms_3`) |
| **Smart Regen** | `sendEcoVehicle(4)` | **`0x43C B1:0x0C`** `[D2:0x0C]` (2b) | `0` | **`0x2E2 B2:0x03`** `[D3:0x03]` (2b, `VCU_03_100ms_2`) |
| **Charging Connector Lock** | `sendEcoVehicle(5)` | **`0x43C B2:0xE0`** `[D3:0xE0]` (3b) | `0` | **`0x485 B0:0x38`** `[D1:0x38]` (3b) |
| **VESS Control** | `sendEcoVehicle(6)` | **`0x43C B0:0xE0`** `[D1:0xE0]` (3b) | `0` | **`0x485 B1:0xE0`** `[D2:0xE0]` (3b) |
| **Charging Voice Prompts** | `sendEcoVehicle(7)` | **`0x4FF B7:0x0E`** `[D8:0x0E]` (3b) | **`7` (`0x0E`)** | `0x485` (Bus 0) |
| **Tow Weight** | `sendEcoVehicle(11)` | **`0x2A3 B4:0x0F`** `[D5:0x0F]` (4b) | `0` | **`0x2E4 B0:0x0F`** `[D1:0x0F]` (4b, `VCU_03_100ms_4`) |
| **Auto-Lock** (was `0x542`) | `sendDoor(1)` (`0x1109`) | **`0x4A9 B0:0xE0`** `[D1:0xE0]` (3b) | `0` | **`0x394 B2:0x07`** `[D3:0x07]` (3b) |
| **Auto-Unlock** (was `0x542`) | `sendDoor(2)` | **`0x4A9 B0:0x1C`** `[D1:0x1C]` (3b) | `0` | **`0x394 B2:0x38`** `[D3:0x38]` (3b) |
| **Power Tailgate** | `sendDoor(3)` | **`0x4A9 B0:0x03`** `[D1:0x03]` (2b) | `0` | **`0x3A6 B2:0x30`** `[D3:0x30]` (2b, `PTGM_01_200ms`) |
| **Smart Tailgate (`cgw_smart_proximity_trunk`)** | `sendDoor(4)` | **`0x4A9 B1:0xE0`** `[D2:0xE0]` (3b) | `0` | **`0x445 B6:0x07`** `[D7:0x07]` (3b) |
| **Power Tailgate Speed** | `sendDoor(5)` | **`0x4A9 B4:0x03`** `[D5:0x03]` (2b) | `0` | **`0x3A6 B1:0x0F`** `[D2:0x0F]` (4b) |
| **Two-Press Unlock** | `sendDoor(6)` | **`0x4A9 B4:0xC0`** `[D5:0xC0]` (2b) | `0` *(init `3`)* | **`0x394 B3:0x03`** `[D4:0x03]` (2b) |
| **Walk-Away Lock** | `sendDoor(7)` | **`0x4A9 B6:0xC0`** `[D7:0xC0]` (2b) | `0` | — |
| **Approach Unlock** | `sendDoor(8)` | **`0x4A9 B7:0x03`** `[D8:0x03]` (2b) | `0` | **`0x495 B0:0x03`** `[D1:0x03]` (2b) |
| **Tailgate Opening Height** | `sendDoor(10)` | **`0x4C2 B1:0xE0`** `[D2:0xE0]` (3b) | `0` | **`0x3A6 B4:0x07`** `[D5:0x07]` (3b) |
| **One-Touch Turn Signal** (was `0x542`) | `sendLights(1)` (`0x110D`) | **`0x4A9 B2:0xE0`** `[D3:0xE0]` (3b) | `0` | **`0x414 B4:0x1C`** `[D5:0x1C]` (3b) |
| **Headlight Delay** | `sendLights(3)` | **`0x4A9 B1:0x03`** `[D2:0x03]` (2b) | `0` | **`0x432 B2:0x07`** `[D3:0x07]` (3b, `BCM_11_200ms`) |
| **Travel Mode** | `sendLights(4)` | **`0x4A9 B2:0x06`** `[D3:0x06]` (2b) | `0` | **`0x4CF B1:0x03`** `[D2:0x03]` (2b, `IFS_01_200ms`) |
| **High Beam Assist (HBA)** | `sendLights(6)` | **`0x4AD B5:0x03`** `[D6:0x03]` (2b) | `0` | **`0x11B B4:0x0C`** `[D5:0x0C]` (2b, `FR_CMR_01_10ms_1`) |
| **Ambient Bright / Dim / Drive Link** | `sendLights(8..11)` + `0x1132` | **`0x4AD B0..B6`** (`B5:0x3C`, `B5:0xC0`, `B6:0x03`, `B7:0x18`) & **`0x43C B2:0x07`** | `0` *(RGB `0x200`)* | **`0x455`** (`B0`, `B4:0xC0`) & **`0x2DB B6:0x03`** |
| **Seat Easy Access** | `sendConvenienceEtc(2)` (`0x110F`) | **`0x4A9 B1:0x1C`** `[D2:0x1C]` (3b) | `0` | **`0x386 B0:0x07`** `[D1:0x07]` (3b) |
| **ROA USM Toggle (Legacy)** | `sendConvenienceEtc(3)` | **`0x4C2 B2:0xC0`** `[D3:0xC0]` (2b) | `0` | **`0x432 B6:0x07`** `[D7:0x07]` (3b, `BCM_11_200ms`) |
| **ROA USM Toggle (New / Sensor)** | `sendConvenienceEtcAdd(0/1)` (`0x112B`) | **`0x4FF B5:0xC0`** (On/Off) & **`0x4C2 B2:0xC0`** (Sensor) | `0` | **`0x394 B1:0x07`** (On/Off) & **`0x3C0 B2:0x38`** (Sensor) |
| **ROA Active Alarm Status (RX)** | `BODY case 5` (`mROA_RrStRmndAlrm`) | *(Dismiss TX: `0x4F1 B1:0x08` `[D2:0x08]`)* | `0` | **`0x3C0 B2:0x07`** `[D3:0x07]` (3b, Bus 0 M-CAN) |
| **Welcome Mirror/Light — Door Unlock** | `sendConvenienceEtc(4)` | **`0x4A9 B3:0x30`** `[D4:0x30]` (2b) | `0` | **`0x432 B4:0x07`** `[D5:0x07]` (3b, `BCM_11_200ms`) |
| **Welcome Mirror/Light — Approach** | `sendConvenienceEtc(5)` | **`0x4A9 B3:0xC0`** `[D4:0xC0]` (2b) | `0` | **`0x432 B4:0x38`** `[D5:0x38]` (3b, `BCM_11_200ms`) |
| **Wireless Charger (Front)** | `sendConvenienceEtc(6)` | **`0x4A9 B3:0x03`** `[D4:0x03]` (2b) | `0` | **`0x44B B0:0x03`** `[D1:0x03]` (2b) |
| **Auto Rear Wiper** | `sendConvenienceEtc(12)` | **`0x4A9 B3:0x0C`** `[D4:0x0C]` (2b) | `0` | **`0x432 B2:0x38`** `[D3:0x38]` (3b) |
| **Secondary Battery Saver** | `sendConvenienceEtc(14)` | **`0x43C B1:0x30`** `[D2:0x30]` (2b) | `0` | — |
| **Power Auto-Off Time** | `sendConvenienceEtc(15)` | **`0x4AD B7:0xE0`** `[D8:0xE0]` (3b) | `0` | **`0x432 B1:0x07`** `[D2:0x07]` (3b) |
| **HUD Height / Rotation / Brightness / Content** | `sendHUD*` (`0x1101`–`0x1104`) | **`0x4AA`**: `B0:0xC0` (Enable), `B4:0xC0` (CtrlState), `B4:0x3E` (Height, 5b), `B5:0xE0+B6:0x03` (Rotation, 5b), `B5:0x1F` (Brightness, 5b), `B1..B3`/`B6..B7` (Content/Speed) | `0` *(5b sliders reset `0x1F`)* | **`0x660`** & `DAT_4001642E` (`0x4AA` feedback) |
| **Cluster Theme / Content / Welcome Sound** | `sendClusterContent` (`0x110C`) | **`0x4AB`** (`B0..B3`, `B7`) & **`0x4AC B7`** (`0x03`, `0x1C`, `0xE0`) | `0` | Cluster RX |
| **ADAS / Parking / SVM / PDW Safety** | `sendDriverAssist`/`Safety`/`Warn` (`0x1105`–`0x1108`) | **`0x4A8`** (21 signals), **`0x4AD`** (`B6:0x0C/0x30/0xC0`), **`0x4AE B7`**, **`0x4D9 B0:0x0F`**, **`0x1D6 B1:0x0C`**, **`0x0C8 B6:0x1C`** | `0` | `0x4A8` feedback on `DAT_4001643C..68` |

---

### 1.3 Scheduled Charging, Departure Climate, V2L & Utility Mode (`0x4EE`, `0x4EF`, `0x4EB`, `0x0C7`, `0x321`–`0x324`)

- **Negative proofs**: `0x450` (`EV_CP2`) is **absent** from EV6 firmware. `0x321`–`0x324` (`VCMS_03_100ms_1..4`) are **I-CAN (Bus 1) RX-only**, never HU TX.
- **Verified Scheduled Charging & Departure Climate TX (all Bus 0 M-CAN, `FUN_000758b8` + `HEVService.java` Gen 3 `mCanDBGenerationInfo >= 2`)**:
  - **`0x4EE` (`EV_HU_EV_P_01_C`, `case 5`, `setEconomicChargeTime`, DLC=8, active bytes `B0, B1, B4`)** — Off-Peak Tariff Window:
    - `B0 [D1]` = `(start_hour & 0x1F) << 3 | (start_min10 & 0x07)` (5b hour, 3b 10-min increments)
    - `B1 [D2]` = `(end_hour & 0x1F) << 3 | (end_min10 & 0x07)`
    - `B4:0xC0 [D5:0xC0]` = `(tariff_priority_mode & 0x03) << 6` (2b)
  - **`0x4EF` (`EV_HU_EV_P_02_C`, `case 6`, `setDepartTimeNClimateSet`, DLC=8, active bytes `B0..B6`)** — Scheduled Departure + Cabin Preheat:
    - `B0 [D1]` = `(depart1_hour & 0x1F) << 3 | (depart1_min10 & 0x07)`
    - `B1 [D2]` = Departure 1 weekday/enable bitmask (`departNclimate[2..9]` packed MSB→LSB `[7..0]`)
    - `B2 [D3]` = `(depart2_hour & 0x1F) << 3 | (depart2_min10 & 0x07)`
    - `B3 [D4]` = Departure 2 weekday/enable bitmask (`departNclimate[12..19]` packed MSB→LSB `[7..0]`)
    - `B4 [D5]` = `(clim1_en & 1) << 7 | (clim1_temp & 0x3F) << 1 | (clim1_defrost & 1)`
    - `B5 [D6]` = `(clim2_en & 1) << 7 | (clim2_flag & 1) << 6 | (clim2_temp & 0x3F)`
    - `B6 [D7]` = `(flag26 & 1) << 7 | (flag27 & 1) << 6`
  - **`0x4EB` (`EV_HU_GW_P_05_C`, `case 9`, `reqChargingTimeInfo`, DLC=8, active bytes `B0..B4`)** — Current Clock Sync to VCMS/OBC:
    - `B0 [D1]` = Weekday bitmask (Sun=bit0, Sat=bit1, ..., Mon=bit6), `B1 [D2]` = `(hour & 0x1F) << 3`, `B2 [D3]` = `min`, `B3 [D4]` = `sec`, `B4 [D5]` = `0x80` (valid flag).
  - *(Note: `0x4E9`, `0x4EA`, `0x4EC`, `0x4ED` are navigation eco-route RoadType / DrvDistance / Preconditioning Route Distance & Remaining Time, not charging schedules.)*
- **Verified Utility Mode & V2L (`0x0C7` TX on M-CAN; `0x322`/`0x324`/`0x30E` RX)**:
  - **Utility Mode TX**: **`0x0C7 B2:0xC0 [D3:0xC0]`** (2b, `EV_HU_UTILMODESETREQ_C`, `HEVService.setUtilModeSet` pulses value then resets to `0` after 120ms). **RX status**: `HEV.java` defines `VCU_UTILMODUSMSTA` / `VCU_UTILMODWRNMSGSTA` (needs live verification on VCU M-CAN RX, e.g. `0x2AD`/`0x2AE`/`0x2E2`).
  - **V2L Mode TX**: **`0x0C7 B0:0x07 [D1:0x07]`** (3b, `EV_VCMS_V2LMODESET_C`, pulses value then resets to `0` after 120ms).
  - **V2L Min SOC TX**: **`0x0C7 B1:0xFF [D2:0xFF]`** (8b, `EV_HU_V2XDISCHRGLIMSOCVALSET_C`, resets to **`0xFF`** after 120ms).
  - **V2L Active Status & Remaining Time RX (I-CAN Bus 1 only — `CanGEN3CsmEv.java`)**:
    - **`0x322` (`VCMS_03_100ms_2`)**: `VCMS_V2XDisOpFlag = B5 & 0x03 [D6:0x03]` (2b).
    - **`0x324` (`VCMS_03_100ms_4`)**: `VCMS_V2LEstDischgRmnTime = (B7 << 8) | B6 [D8..D7]` (16b).
    - **`0x30E` (`VCMS_02_100ms_4`, Bus 0 + Bus 1)**: `VCMS_EvsePwrDis = ((B7 & 1) << 8) | B6 [D8..D7]` (9b; note MICOM Bus 0 only consumes `B3..B4`, `DLC=5`).

---

### 1.4 Legacy Gen 2A ADAS, Body, Chassis, Smart Key & Telematics IDs

All 12 legacy IDs in Tier 1.4 (`0x340`, `0x420`, `0x421`, `0x38D`, `0x203`, `0x1BA`, `0x1FA`, `0x541`, `0x553`, `0x584`, `0x220`, `0x587`) are **100% absent** from EV6 MICOM & `CanGEN3EV_CAN_ID_Map.csv`. Verified Gen 3 E-GMP replacements from `CanGEN3EV_CAN_ID_Map.csv`, `CanGEN3CsmEv.java`, and MICOM RX tables:

| Subsystem | Legacy ID (Dead) | Gen 3 E-GMP Replacement(s) | Bus in MICOM | Exact Firmware-Verified Signals (`B0..B7` / `[D1..D8]`) |
| :--- | :---: | :--- | :--- | :--- |
| **ADAS / SCC / LKA / LFA** | `0x340`, `0x420`, `0x421`, `0x38D`, `0x203` | `0x161` (`ADAS_CMD_10_20ms_1`), `0x1A2`/`0x1A3` (`ADAS_CMD_20_20ms_2/3`), `0x200` (`ADAS_CMD_21_50ms`), `0x1E1` (`ADAS_CMD_31_50ms_1`), `0x11B` (`FR_CMR_01_10ms_1`) | `0x1A3`, `0x200`, `0x11B` on **M-CAN + I-CAN**; `0x161`, `0x1A2`, `0x1E1` on **I-CAN** | `0x161 B3:0x38 [D4]` (`CF_VSM_Warn`); `0x1A2 B0:0x03 [D1]` (`SCC12_ACCFailInfo`); `0x1E1 B4:0x07 [D5]` (`CF_Lkas_LdwsSysState`); `0x11B B7:0x38 [D8]` (`CF_Lkas_AAWarn`, plus 15 Bus 0 signals); `0x1A3` has 7 Bus 0 signals; `0x200` has 4 Bus 0 signals (`B3:0x03/0xE0`, `B4:0x07/0x38`). |
| **Blind Spot / Rear Radar / PDW / Speed Sign** | `0x1BA`, `0x1FA` | **`0x1E6`/`0x1E7`** (`RR_C_RDR_01_50ms_1/2`), **`0x166`/`0x171`** (`ADAS_PRK_10/20`), `0x1B6`–`0x1B9` (`FR_CMR_03`), `0x1FB`–`0x1FE` (`FR_CMR_02`) | **`0x1E6`/`0x1E7`/`0x166`/`0x171` on M-CAN (Bus 0)**; `FR_CMR_02..05` on **I-CAN** | `FUN_0004b384` decodes M-CAN Rear Corner Radar / RCCA warnings directly: **`0x1E6 B4:0x0C [D5:0x0C]`** (`DAT_40016cb0` = RCCA/Rear-Radar Warn LH), **`0x1E6 B4:0x30 [D5:0x30]`** (`DAT_40016cb1` = RCCA/Rear-Radar Warn RH, `SYS_VEHICLE_WARNING_M type=6`), **`0x1E7 B1:0x03 [D2:0x03]`** (`DAT_40016cb2`, `type=8`), plus 6×3-bit PDW zones on **`0x166 B5..B7`** and 2×3-bit zones on **`0x171 B3:0x70, B4:0x07`**. Exact ISLA speed-sign bits on `FR_CMR_02..05` still need live capture. |
| **Wipers / Washer / Lamps** | `0x541` (`CGW1`) | `0x411` (`ICU_02_200ms`), `0x414`, `0x416` (`ICU_06`), `0x418` (`ICU_08`) | **M-CAN + I-CAN** | `0x411 B7:0xC0 [D8:0xC0]` = `CF_Gway_WasherFluidSw` (`FUN_00048454` also decodes `0x411` door/lock/hood/brake-fluid switches and `0x414` DrvUnlock/Trunk/DefoggerRly). Exact front wiper speed bit is not parsed by MICOM (verify on `0x411`/`0x414` live). |
| **Smart Key / Digital Key** | `0x553` (`CGW2`) | **`0x445`** (FOB Battery), **`0x434`** (`IAU_16_200ms`, 8 Bus 0 sigs), `0x4E3` (`IAU_13`), `0x0D2` (`IAU_26`) | **`0x445` & `0x434` on M-CAN (Bus 0)** | `FUN_00048454 case 0x0f0` proves **`0x445 B3:0x03 [D4:0x03]`** = **`C_FOBBatteryStatusInfo`** (Smart Key FOB battery status on M-CAN!). `0x434` (`B0:0x03`, `B1:0x03/0x3C`, `B2:0x0F/0xF0`, `B3:0x03/0x0C/0x30`) is the Gen 3 Digital Key / IAU frame. |
| **Active Air Flaps** | `0x584` (`AAF11`) | **None in HU/Telematics** | **Not on M-CAN or I-CAN** | 0 AAF messages in `dec_micom_sw.bin` or `CanGEN3EV_CAN_ID_Map.csv` — confirmed powertrain/P-CAN only. |
| **Brake Pressure / ESC** | `0x220` (`ESP12`) | `0x061`–`0x064` (`ESC_01_10ms_1..4`), `0x066`–`0x069` (`IEB_01_10ms_1..4`), `0x06F` (`ABS_ESC_01`) | `0x064` (`B3:0x70`) on **M-CAN + I-CAN**; `0x061`–`0x063` on **I-CAN only** | `CanGEN3CsmEv` reads `TCS_CTL`/`ESP_CTL` (`0x062`) and lamps (`0x061`/`0x06F`), not raw bar pressure; check `0x061`–`0x064` / `0x066`–`0x069` on I-CAN for master cylinder pressure. |
| **Telematics Remote Locks** | `0x587` (`TMU1`) | **`0x39B`** (`TMU_01_200ms`) on **I-CAN**; **`0x4A2`** on **M-CAN** | **`0x39B` = I-CAN (Bus 1) TX**; `0x4A2` = **M-CAN (Bus 0) TX** | `FUN_00047f1e` drives `0x39B` (17 TX signals, plus `case 0x11` raw 8-byte copy from `TM_HSCANServiceEV`). On M-CAN, `BCMService.lockDoor()` uses **`0x4A2 B6:0x30/0xC0 [D7]`** and `requestTailHazardLampCmd()` uses **`0x3E3 B6:0x0C/0x03`** (plus `0x4A2 B6:0x03` hazard). |

---

## Tier 2 — `0x4A2` / `0x4F2` / Seats & ROM Shared-Frame Idle Baselines

### 2.5 Complete `0x4A2` Signal Map, `0x4F2`, and Seat Comfort RX (`0x496`, `0x475`, `0x438`, `0x453`)

#### Complete `0x4A2` TX Bitfield Map (Bus 0 M-CAN — Jump Table @ `0x06C01E` + `FUN_0006ad34` + `0x6B9A0`)
**ROM Boot Init (`0x109AC8`)**: `00 03 F0 00 00 00 00 00` | **Post-Pulse Idle Baseline (`0x6C1C6..0x6C22E`)**: **`00 03 FC F0 FF FF FF 00`** (all active fields reset to all-1s; `FF FF FF FF FF FF FF FF` is safe because `B0`/`B7` and unused bits have no callers).

| `0x4A2` Bitfield (`0`-based / `[1`-based`]`) | Width | Verified Firmware Signal | Caller(s) | Reset / Idle |
| :--- | :---: | :--- | :--- | :---: |
| `B0:0x02/0x08/0x20/0x80` `[D1]` | 4×1b | **DEAD / UNCALLED** (legacy IMS/window slots — 0 callers in ROM) | None | `0` |
| `B1:0x03` `[D2:0x03]` | 2b | `C_TeleHeatingCmdIBOX` (`BODY case 6` & `ALL_HU_GW_E_02`) | `0x6C04C` | `3` |
| `B2:0x0C` `[D3:0x0C]` | 2b | `ALL_HU_GW_E_02` `profileId` (`BODY case 0x16`) | `0x6C05A` | `3` |
| `B2:0x30` `[D3:0x30]` | 2b | `C_TeleStrgWhlHeatingCmdIBOX` (`BODY case 0x0F`) | `0x6C068` | `3` |
| `B2:0xC0` `[D3:0xC0]` | 2b | `C_TeleDefoggerHeatingCmdIBOX` (`BODY case 0x0E`) | `0x6C076` | `3` |
| **`B3:0x30` `[D4:0x30]`** | 2b | **`HU_CDMOpenCmd` (Charge Port Door)** (`BODY case 0x18`: `1=Close/0x10`, `2=Open/0x20`, `3=Idle/0x30`) | `0x6C102` | `3` (`0x30`) |
| `B3:0xC0` `[D4:0xC0]` | 2b | `C_PreCrankReq` (`BODY case 7`, sent prior to MMCAN lock/window/hazard) | `0x6C084` | `3` (`0xC0`) |
| **`B4:0xF0` `[D5:0xF0]`** | 4b | **Driver Seat Heat/Vent** (`C_TeleDrvSeatOpCmdIBOX` + `USM_Front_Seat_Heat`) | `0x6C0A0`, `0x6B9F8` | `0xF` |
| **`B4:0x0F` `[D5:0x0F]`** | 4b | **Passenger Seat Heat/Vent** (`C_TeleAstSeatOpCmdIBOX` + `USM_Front_Seat_Heat`) | `0x6C092`, `0x6BA06` | `0xF` |
| **`B5:0xF0` `[D6:0xF0]`** | 4b | **Rear Left Seat Heat** (`C_TeleRLSeatOpCmdIBOX` + `FUN_0006ad34`) | `0x6C0BC`, `0x6AD86` | `0xF` |
| **`B5:0x0F` `[D6:0x0F]`** | 4b | **Rear Right Seat Heat** (`C_TeleRRSeatOpCmdIBOX` + `FUN_0006ad34`) | `0x6C0AE`, `0x6AD94` | `0xF` |
| `B6:0x03` `[D7:0x03]` | 2b | `C_HazardFromIBOX` (`BODY case 1`) | `0x6C0CA` | `3` |
| `B6:0x0C` `[D7:0x0C]` | 2b | `C_PanicFromIBOX` (`BODY case 2`) | `0x6C0D8` | `3` |
| **`B6:0x30` `[D7:0x30]`** | 2b | **`C_CtrlDrUnlockRlyIBOX` (Door Unlock)** (`BODY case 3`) | `0x6C0E6` | `3` |
| **`B6:0xC0` `[D7:0xC0]`** | 2b | **`C_CtrlDrLockRlyIBOX` (Door Lock)** (`BODY case 4`) | `0x6C0F4` | `3` |

- **Charge Port Door RX (Bus 0 M-CAN, `BODY case 5`)**: **`0x3AA B4:0x06 [D5:0x06]`** (`CDM_HS_OpnClsState`, `(B4 >> 1) & 3`), with option type `B4:0xC0` and warn msg `B4:0x30`.
- **Seat Comfort RX (All 4 on Bus 0 M-CAN, `DLC=1`, `BODY case 5`)**:
  - Driver: **`0x496`** | Passenger: **`0x475`** *(replaces I-CAN-only `0x49C` on M-CAN!)* | Rear Left: **`0x438`** | Rear Right: **`0x453`**.
  - Exact bitmasks for all 4 frames: **State = `B0:0x78 [D1:0x78]`** (`(B0 >> 3) & 0xF`), **Option = `B0:0x07 [D1:0x07]`**.
- **IMS Driver Seat Memory RX (Bus 0 M-CAN — `FUN_0004b384`, `FUN_00048454`, `FUN_00066b0a`)**: Although HU has **no IMS recall TX** on `0x4A2`, MICOM receives complete IMS / Power Seat Module state into `SYS_IMS_DATA_M_RESP (0x814B)` from **`0x4CB` (`PSM_01_00ms`, M-CAN FullCAN)** (`B0:0x03/0x0C/0xC0`, `B1:0x03/0x0C/0xC0`, `B5:0xC0`, `B6:0x38`), **`0x386 B1:0x03 [D2:0x03]`** (`C_IMSOption`), and **`0x2A6 B0:0x07 [D1:0x07]`**.
- **`0x4F2` (`comfort_profile_seats_wheel`)**: Confirmed **NOT** seat/wheel comfort! `FUN_0004dd7e case 0x11` + `UNIClusterProtocol` prove `0x4F2` is **`All_HU_CLU_PE_05`** (`B0=HU_LanguageInfo`, `B2:0x03=HU_WelcomeReady`, `B2:0x30=HU_NaviStatus`, `B2:0xC0=HU_NaviDisp`, `B4=HU_NaviCamSettingStatus`, `B5:0x03=EV_HU_EVSUPPORT_C`, **`B6:0xC0+B7:0xFF [D7..D8]` = 10-bit HU Auto-Brightness Backlight PWM `0..1000`** from `FUN_0006d87e`, ROM init `FF FF CC FF FF 03 00 00`).

---

### 2.6 Shared-Frame ROM Idle Baselines (`IlTxDefaultInitValue` @ `0x109AC8`) & Partial-Byte TX Checks

| CAN ID | Bus | ROM Boot Init (`0x109AC8`) | Active Bit Mask (`0x109C40`) | True Runtime Idle Baseline | Catalog Bug / Fix |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **`0x0C7`** | M-CAN | `00 00 00 00 00 00 00 00` | `3F FF FF FF 1F 3F 00 00` | **`00 FF 00 E0 07 00 00 00`** | `HEVService` resets `B1 [D2]` (`V2XDischrgLimSoc`) to `0xFF` and `B3:0xE0 / B4:0x07 [D4:0xE0 / D5:0x07]` (`NAVI_PRECOND_EVSTATTION_C`) to `{7, 7}` after 120ms; all other fields reset to `0`. Sending zeros in `B3/B4` **actively cancels battery preconditioning** — all `0x0C7` entities MUST preserve `B1=0xFF, B3:0xE0=0xE0, B4:0x07=0x07`! |
| **`0x4C5`** | M-CAN | **`00 00 C0 00 FF FF 00 00`** | `00 38 C0 00 FF FF 00 00` | **`00 00 C0 00 FF FF 00 00`** | `FUN_000758b8 case 0x18` (`setTargetSOC`) fills all 8 bytes with `0xFF` before setting `B2:0xC0`, `B4=AC_SOC`, `B5=DC_SOC`. Sending zeros in unspecified bytes clears `B2:0xC0` and overwrites the sibling AC/DC limit to `0%`! Also `0x1F9` (`BMS_08_100ms_4`) Bus 0 RX signals are `B0..B1` (16b), `B2:0xFF` (8b), `B4:0xFC` (6b). |
| **`0x4FF`** | M-CAN | `00 00 00 00 00 00 00 00` | `FF FF 00 00 00 C0 0F 0E` | **`00 00 00 00 00 00 0F 0E`** | `FUN_0006b03a` resets `B6:0x0F [D7]` to `0x0F` and `FUN_0006ab70` resets `B7:0x0E [D8]` to `0x0E` (never `0`). Smart Regen sending `00 00` in `B6/B7` clobbers Charging Voice Prompts & sibling USM! Preserve `B6=0x0F, B7=0x0E`. |
| **`0x4A2`** | M-CAN | `00 03 F0 00 00 00 00 00` | `AA 03 FC F0 FF FF FF 00` | **`00 03 FC F0 FF FF FF 00`** (or all `FF`) | Every active signal resets to all-1s (`3` / `0xF`). Never send `00` in sibling nibbles (`B4`/`B5` seats or `B3`/`B6` door/charge port). |
| **`0x4A1`** | M-CAN | **`FF F3 00 FF FC 00 00 00`** | `FF F3 00 FF FC 00 00 00` | **`FF F3 00 FF FC 00 00 00`** (or all `FF`) | Already verified all-`0xFF` idle. |
| **`0x4D9`** (SVM) | M-CAN | **`FF FF FF FF 7F FE FF FF`** | `FF FF FF FF 7F FE FF FF` | **`FF FF FF FF 7F FE FF FF`** | Real HU SVM view/zoom/top-view/off command frame (`FUN_0004f320` + `UNICameraProtocol`): `B0:0xF0` (`Cal_Cmd`), `B2:0x30` (`SelectedZoom`), `B2:0xC0` (`SelectedMode`), `B4:0x70` (`TopView_Option`), `B5:0x06` (`CameraOff`), **`B5:0xF8` (`HU_AVM_SelectedMenu`, 5b)**, `B6:0x0F` (`Option2`), `B6:0xF0` (`Option`), `B7:0x0F` (`FrontView_Option`), `B7:0xF0` (`RearView_Option`). |
| **`0x476`** / **`0x477`** | M-CAN (`0x477` + I-CAN) | *RX-only in MICOM* | N/A | External ECU sender | `FUN_0004f320 case 0` + `UNICameraProtocol` decode both 1:1: **`0x476`** is **RX-only** SVM status (`B1/B3/B4/B5` = `SVM_TopViewInfoA..D`, **`B2:0x07/0x38/0xC0 [D3]`** = `SVM_FrViewBtn_Sta`/`RrViewBtn_Sta`/`DRVViewBtn_Sta`, `B7` = `SVM_Typ3`); **`0x477`** (`SVM_02_600ms`) is **RX-only** (**`B0:0x1F [D1:0x1F]`** = 5-bit `AVM_View`, `B0:0xE0` = `TopView_Option`, `B1` = `Display_Message`, `B3:0x0F` = `Option2`, `B4:0x0F` = `FrontBtn_Type`, `B4:0x30` = `Version`, `B5:0x0F/0xF0` = Rear/Front view options). Native view-switching TX is **`0x4D9`**, not `0x476`. |
| **`0x474`** & **`0x1AB`** | M-CAN | *RX-only in MICOM* | N/A | External ECU sender | **Live Cluster Illumination Level (1–21)** is **`0x1AB B5:0xF8 [D6:0xF8]`** (5b, `CLU_01_20ms_1`, `FUN_0004b384 idx=0x324` → `DAT_40016caf` → `SYS_RHEOSTAT_M 0x8145`)! **`0x474`** (`CLU_BRIGHT_CTRL`) is **RX-only**: `B4:0x80..B7:0x01` (18b) = `Lamp_AutoLtSnsrHorVals` (ambient light sensor), `B7:0x3E [D8:0x3E]` (5b, `case 0xb1`) = forwarded cluster illum step, **`B7:0xC0 [D8:0xC0]`** (2b, `case 0xb2`) = **`CLU_RhstaSwiSta`** (rheostat Up/Down rocker switch, NOT absolute brightness). Injecting `0x474 D8=0x4A/0x8A/0x0A` spoofs the rocker switch rather than acting as HU TX. |
| **`0x4A8`/`0x4A9`/`0x4AA`/`0x4AD`/`0x43C`/`0x4C2`** | M-CAN | `4A8`: all `00`; `4A9`: `B4=C0`; `4AA`: `00 00 00 00 3E FF 03 07`; `4AD`: `00 02 08 20 00 00 00 00`; `43C`: all `00`; `4C2`: `B6=03` | See `0x109C40` | Match boot init (plus `4AA` 5b sliders = `0x1F`) | Use these exact defaults when pulsing any single USM bitfield. |
| **`0x4F1`** | M-CAN | **`00 F0 00 00 00 00 00 00`** | `00 F8 00 00 00 00 00 00` | **`00 F0 00 00 00 00 00 00`** | Preserve `B1:0xF0 = 0xF0` (`EV_PHEV_IG3_CHANGE_C_REQ` + `HU_TeleVehicleStatusReq`) when pulsing ROA dismiss `B1:0x08 [D2:0x08]`. |

---

## Tier 3 — Cockpit Switches & Powertrain / Drive Mode / Climate / BMS

### 3.7 Steering Wheel, Console & AVN Switches

| Entity / ID | Bus | Firmware Verdict | Exact Firmware Findings |
| :--- | :--- | :--- | :--- |
| **`0x448`** (`sw_speak`, `sw_seek`, `sw_volume`, `sw_star`, `sw_mode`, `sw_menu`) | **M-CAN (Bus 0)** | **100% Decoded in `FUN_000469a8` (9×2-bit)** | `FUN_000469a8` (`cases 0xE6..0xEE`, **zero Hyundai/Kia variant branching** in EV6 MICOM; every slot uses `0=release, 1=press, 2=hold` on SWRC panel `0x10`) maps **9 independent, non-overlapping 2-bit slots**:<br>• `B2:0x03 [D3:0x03]` → SWRC key `0x08` | `B2:0x0C [D3:0x0C]` → key `0x0A` | `B2:0xC0 [D3:0xC0]` → key `0x04`<br>• `B3:0x03 [D4:0x03]` → key `0x05` *(live EV6: **Mute**)* | `B3:0x0C [D4:0x0C]` → key `0x03` | `B3:0x30 [D4:0x30]` → key `0x02` *(live EV6: **Vol Up**)* | `B3:0xC0 [D4:0xC0]` → key `0x07` *(live EV6: **Vol Down**)*<br>• `B4:0x03 [D5:0x03]` → key `0x06` | `B5:0x30 [D6:0x30]` → key `0x0B` *(SWRC Custom/Star)*.<br>Proves the catalog collision on `[D4]` is a catalog bug (each 2-bit pair is a distinct switch!). |
| **`0x1CF`** (`steering_paddles`, `sw_cruise_cluster`, `cond_aux_12v_battery`) | **Absent** | **100% Invalid on EV6** | **0 presence** in MICOM Bus 0/1 or `CanGEN3EV_CAN_ID_Map.csv`. Gen 3 MFSW/cruise switches are **`0x3C1` (`MFSW_01_200ms`)**, **`0x3C2` (`MFSW_02_200ms`)**, **`0x489` (`IBU_MFSW_02_200ms`)** — all **I-CAN (Bus 1) only**. 12V battery SOC on M-CAN is **`0x410 B2:0xFF [D3]`** (`Batt_SoC`, `FUN_00048454 case 0x141`). |
| **`0x3C1`** (`blinker_stalks`) | **I-CAN (Bus 1) only** | **Confirmed Bus 1 Only** | `MFSW_01_200ms` is subscribed ONLY on Bus 1 (I-CAN), explaining 0 packets on Bus 0 M-CAN. |
| **`0x130`** (`gear_shifter_dial`) | **Absent** | **100% Invalid (Legacy `YRS11`)** | Absent from EV6 MICOM & Gen 3 map. Authoritative Gen 3 gear position is **`0x036 B4:0x0F [D5:0x0F]`** (`VCU_01_10ms_1`, decoded on **M-CAN Bus 0** in `FUN_0004b384 case 0x3d7` → `DAT_4000051e` / `Camera TransSelectedGear` AND on **I-CAN** in `CanGEN3CsmEv.java:L1035`). |
| **`0x47F`** (`hvac_touch_buttons`) | **Not in MICOM** | **Cannot Validate in HU FW** | Completely absent from `dec_micom_sw.bin` & `CanGEN3EV_CAN_ID_Map.csv`. Live M-CAN packets are ECU-to-ECU (switchable touch strip ↔ DATC/CLU) ignored by MICOM. |
| **`0x651`** (`avn_knob_buttons`) | **M-CAN (Bus 0)** | **100% Decoded (`FUN_000478e0` + `FUN_0004714c`)** | Subscribed in MICOM Bus 0 BasicCAN (`DLC=5`): **`B0 [D1]`** = **Volume/Left Rotary Encoder** (`tag 0x4800`, bit 7 `0x80` = direction, bits `[6:0]` = delta steps clamped to 15); **`B2 [D3]`** = **Tune/Right Rotary Encoder** (`tag 0x4000`, same format); **`B1:0xC0 [D2:0xC0]`** (`idx=0x2B`) = Left Knob push (`panel 0x00, key 1`, Power/Mute; combo with `0x652 B0:0x0C` triggers Force Update in `FUN_000703e0`); **`B3:0xC0 [D4:0xC0]`** (`idx=0x2D`) = Right Knob push (`panel 0x08, key 1`). Event-driven on turn/press, explaining 0 pkts in idle logs. |
| **`0x652`** (`avn_star`, `avn_dash_media_buttons`) | **M-CAN (Bus 0)** | **100% Decoded (`FUN_0004714c`)** | Subscribed in MICOM Bus 0 BasicCAN (`DLC=4`, `cases 0x1A..0x27`; `B3:0x30` unused): **14 active 2-bit button slots** mapped to front panels `0x00` & `0x08`, keys `2..8` — `B0 [D1]`: `0x03→(08,3)`, `0x0C→(08,2)`, `0x30→(00,5)`, `0xC0→(00,4)`; `B1 [D2]`: `0x03→(08,5)`, `0x0C→(08,4)`, `0x30→(00,3)`, `0xC0→(00,2)`; `B2 [D3]`: `0x03→(00,8)`, `0x0C→(00,7)`, `0x30→(08,6)`, `0xC0→(00,6)`; `B3 [D4]`: `0x03→(08,7)`, `0x0C→(08,8)`. |

---

### 3.8 Powertrain, Drive Mode, Climate Redundancies, BMS & §25.2 Charging Candidates

| Entity / ID | Bus | Firmware Verdict | Exact Firmware Findings |
| :--- | :--- | :--- | :--- |
| **`drive_mode_state` (`0x478` + `0x206`–`0x208`)** | **M-CAN (Bus 0)** | **100% Proven in `FUN_0004b384` + `FUN_00066558`** | **`0x478` (`DLC=7`, Bus 0 FullCAN h=29) IS Drive Mode!** `FUN_0004b384` decodes all 4 signals:<br>• **`0x478 B3:0xF0 [D4:0xF0]` (4b, `case 0x94`)** → `DAT_40000548` → `SYS_DRIVE_MODE_DATA_M_RESP (0x8140) data[2]` = **`mCurrentDrviceMode`**!<br>• `0x478 B4:0x18` (`case 0x95`) & `B4:0x60` (`case 0x96`) = ADAS USM Safety/Warn feedback (`FUN_0007fa1e cases 7/8`).<br>• `0x478 B6:0x03` (`case 0x97`) = `CF_CLU_WelcomeStartReq` (`CLUSTER MID=0xCD func=1`).<br>• Companion M-CAN frames: **`0x208 B1:0xF0 [D2:0xF0]`** (`ICSC_02_100ms_3`, `case 0x2b6`) = **`mDriveModeType`**; **`0x206 B6:0xF0/B7:0xF0`** & **`0x207 B4:0xF0`** = **`mIndividualModeFeedback`** (My Drive/Custom). *(0 pkts in idle audit because `0x478` is event-driven / IGN1-gated.)* |
| **`power_state` (`0x435`)** | **M-CAN (Bus 0)** | **100% Proven Wrong (`C_PpositionClutch`)** | `FUN_00048454 case 0x101` + `BODY.Bcan.TE_RX_IL` prove **`0x435 B3:0xC0 [D4:0xC0]` (2b, `DLC=4`)** is **`C_PpositionClutch`** (Park Position / Clutch Interlock), NOT power state (`D8=0x00/0xFF` in catalog is past `DLC=4`). In MICOM, ACC/IGN1/IGN3 (`SYS_IGN_STATUS_M`/`SYS_IGN3_STATUS_M`) come from **hardwired GPIO pins** (`FUN_00062d94`, `FUN_00063e68`, `FUN_0007405a`). On CAN, use **`0x036 B3:0x30 [D4:0x30]`** (EV Ready, M-CAN + I-CAN), **`0x444 B7:0x03 [D8:0x03]`** (`C_SMKTeleEngineRunning`, M-CAN), **`0x48F B1:0x03`** (`IGN Auto-Off Warn`, M-CAN), and **`0x2AC B6:0xF0` / `0x2AE B4:0xC0`** (`IG3RlyMd` / `IG3Only`). |
| **`car_ready_state` / `ev_system_ready` (`0x038` vs `0x036`)** | **M-CAN (Bus 0) + I-CAN (Bus 1)** | **100% Proven (`0x036`, not `0x038`)** | `0x038` (`VCU_01_10ms_3`) is I-CAN only and unused. **`0x036` (`VCU_01_10ms_1`) IS subscribed on M-CAN Bus 0 too!** `FUN_0004b384 case 0x3d6` reads **`0x036 B3:0x30 [D4:0x30]`** (`CF_Vcu_Ev_Rdy`) directly into `uRam40016cae` (driving `FUN_00063d62` `SYS_IGN2/READY 0x810B` + `HEVService sub=0x2B`), alongside `B3:0x03` (`case 0x3d5`) and **`B4:0x0F [D5:0x0F]`** (`case 0x3d7` = Gear Position). Merge the two duplicate entities onto **`0x036 B3:0x30`**! |
| **`remote_climate_state` (`0x384` vs `0x2AD` & `0x444`)** | **M-CAN + I-CAN** | **100% Proven Bug — Move to `0x2AD` / `0x444`** | `CanGEN3CsmEv.java:L856` proves `0x384 B3:0x0F [D4:0x0F]` is **`FATC6_CR_Fatc_FrontBlwDisp`** (blower speed/Auto), NOT remote climate (and `FUN_0004b384 case 0x1ea` only reads `0x384 B4:0x0C` for `HEVService sub=0x0D`). Authoritative states: **`0x2AD` (`VCU_04_100ms_3`, M-CAN + I-CAN)**: **`B0:0x0C [D1:0x0C]`** = `CF_Vcu_Aircon_Ctr` (Remote/VCU climate control), **`B0:0x30 [D1:0x30]`** = `CF_Vcu_NormalAirconCtr`, **`B3:0x30 [D4:0x30]`** = `CF_Vcu_Aircon_Finish`, **`B1:0x30 [D2:0x30]`** = `VCU_BattCondIndSta` (Battery Precond Active); plus M-CAN **`0x444 B7:0x03 [D8:0x03]`** = **`C_SMKTeleEngineRunning`** (`FUN_00048454 case 0x0f3`). |
| **`climate_fan_active` & `climate_fan_speed_level` (`0x31B`)** | **M-CAN + I-CAN** | **In CanRxInd, Unconsumed by `0x4B384`** | `CanRxInd_0x31B_h118` monitors both nibbles of `0x31B B3 [D4]` (`B3:0x0F` & `B3:0xF0`), setting `ilRxIndicationFlags` `DAT_40017378/79`, though neither `FUN_00048454` nor `FUN_0004b384` has `case 0x227..0x22d` (meaning DATC reads `0x31B` via direct `DATCService` buffer polling or `0x384` is the primary HU blower display source). Confirm `0x31B B3:0xF0` vs. `0x384 B3:0x0F` on car. |
| **Passive HV Current, Voltage & Power (`0x2FC`, `0x237`, `0x2B7`, `0x152`, `0x2FB`)** | **I-CAN (Bus 1)** (`0x2FC`/`0x237` also on Bus 0) | **Passive HV Current & Voltage FOUND!** | **`CanGEN3CsmEv.java` decodes passive HV pack current & voltage directly (no UDS `0x7EC` polling needed on I-CAN!)**:<br>• **`0x2FC` (`BMS_02_100ms_2`)**: `CR_Bms_BatI_A = int16_le(B0, B1) * 0.1 A` `[D1..D2]`; `CR_Bms_Soc_Pc = B7 * 0.5 %` `[D8]`.<br>• **`0x237` (`BMS_01_100ms_2`)**: `CR_Bms_BatTotV_V = int16_le(B5, B6) * 0.1 V` `[D6..D7]`.<br>• **`0x2B7` (`VCU_05_100ms_2`, M-CAN + I-CAN)**: `CR_Vcu_DistEmpty_km = ((B1 & 7) << 8) | B0` `[D1..D2]` (replaces `0x200`).<br>• *Note for M-CAN-only taps*: MICOM Bus 0 subscribes to `0x2FC` (`DLC=8`, reading `B2` & `B7`) and `0x237` (`DLC=5`, reading `B3` & `B4`) — live Bus 0 check needed to confirm whether CGW forwards `0x2FC B0..B1` and `0x237 B5..B6` unmasked on M-CAN. `0x5D6`/`0x5D7` are confirmed absent. |
| **§25.2 Charging Started Candidates (`0x25C`, `0x25D`, `0x2AD`, `0x30B`)** | **M-CAN + I-CAN** | **100% Decoded in `CanGEN3CsmEv`** | • **`0x25C` (`BMS_04_100ms_2`)**: `B0:0x30 [D1:0x30]` (`(B0 >> 4) & 3`) = **`CF_Bms_FstCha`** (DC Fast Charge state — triggers `onConnectToEVCable()` & `onChangedChargeMode()`); `B2..B3 [D3..D4]` = `CR_Bms_QcChgRemainedTime_min`.<br>• **`0x25D` (`BMS_04_100ms_3`)**: `B3:0xFF [D4:0xFF]` = **`CF_Bms_ChgFinished`**.<br>• **`0x2AD` (`VCU_04_100ms_3`)**: Aircon control (`B0:0x0C/0x30`), Aircon Finish (`B3:0x30`), Battery Precond Indicator (`B1:0x30`) — **not** charging started.<br>• **Authoritative AC/DC Charging Active**: **`0x30B` (`VCMS_02_100ms_1`, Bus 0 + Bus 1)**: `B3:0x0C` = `CF_OBC_PD_Stat` (Plug Detect), `B4:0x0C` = `VCMS_Rdy`, `B6:0x0C` = `CF_OBC_DCChargingStat`, `B6:0x30` = `CF_OBC_ACChargingStat`, `B7:0x30` = `CR_OBC_EVSE_RDY_STATE`; plus `0x326` (`BMS_06_100ms_1`, I-CAN): `B3:0x0C` = `CF_Bms_StdCha`, `B4:0x03` = `CF_Bms_ChsSts`. |

---

## Summary: What Still Needs Live Vehicle Testing (vs. Done in Firmware)

| Category | Items | Why Live Car / Extra FW Needed |
| :--- | :--- | :--- |
| **Ready to fix directly in `can_do_catalog.json`** | **Audio/Meridian**: `0x631` (Horizon Mode `B3:0x0C`, Custom Imaging `B6:0x1C`, Immersion `B6:0xE0`, Intelli-Q `B0:0x38`, Quiet Mode `B2:0xC0`, Live Dynamic `B5:0x07`, Mute `B0:0xC0`/`B2:0x0C`), `0x630` (SDVC `B1:0x0E`, Navi Active `B0:0x30`), `0x634` (Navi Vol `B0`, Priority `B6:0xC0`), `0x637` (Vol/Bal/Fad/EQ), `0x60D` (Mute RX `B0:0xC0`/`B2:0xC0`), `0x658`/`0x61A`/`0x61D` (e-ASD); **Body/Seats/USM**: `0x4A2` (charge port, door locks, rear seats, remove IMS TX, idle), `0x4CB`/`0x386`/`0x2A6` (IMS RX), `0x475` (passenger seat M-CAN + `0x78` masks on all 4 seats), `0x4F2` (remove bogus comfort profile), `0x4A9`/`0x4C2`/`0x432`/`0x445`/`0x414`/`0x44B`/`0x394`/`0x3C0` (USM + ROA + FOB battery); **EV/Charging/Climate/Power**: `0x0C7` (`00 FF 00 E0 07 00 00 00` idle + i-Pedal `B2:0x0C` + Utility Mode `B2:0xC0` + V2L `B0:0x07`), `0x4C5` (`00 00 C0 00 FF FF 00 00` idle), `0x4FF` (`00 00 00 00 00 00 0F 0E` idle), `0x2E3` (i-Pedal RX), `0x4EE`/`0x4EF`/`0x4EB` (EV schedules), `0x2AD`/`0x444`/`0x25C`/`0x25D`/`0x30B`/`0x036`/`0x2FC`/`0x237`/`0x2B7`, **`0x478 B3:0xF0` + `0x206`–`0x208`** (Drive Mode), **`0x1AB B5:0xF8`** (live cluster brightness 1–21), remove `0x435` as power state (it is `C_PpositionClutch`); **Cockpit/ADAS/SVM**: `0x448` (all 9 non-overlapping SWRC slots), `0x651`/`0x652` (knobs + 14 bezel keys), `0x4D9`/`0x476`/`0x477` (SVM), **`0x1E6`/`0x1E7`** (RCCA/Rear-Radar warnings), **`0x166`/`0x171`** (PDW zones) | 100% proven from `dec_micom_sw.bin` (Ghidra passes 1–3) & Gen5W APKs (note: TX acceptance by target ECUs still needs on-car smoke test). |
| **Ghidra follow-up remaining** | **None!** All MICOM functions targeted in the follow-up list are now completely decoded (`followup_decompiled.c`, `followup2_decompiled.c`, `followup3_decompiled.c`). | — |
| **Cannot be solved in HU firmware (needs live car)** | `0x60E`/`0x60F` Meridian AMP RX, `0x47F` HVAC capacitive strip, AAF (P-CAN only), raw ESC brake pressure (`0x061`–`0x069`), ISLA speed-sign & BCW-mirror-LED bits (`0x1B6`–`0x1FE`), exact front wiper stalk speed bit (`0x411`/`0x414`), exact `0x448` button labels for the 6 non-volume SWRC key IDs (`3, 4, 6, 8, 10, 11`), `0x478 B3:0xF0` numeric Drive Mode enum table (Eco/Normal/Sport/Snow/My Drive), M-CAN gateway masking check on `0x2FC`/`0x237`, Hyundai/Genesis `0x448` variants, and target ECU acceptance of injected TX frames | Outside MICOM/Gen5W Head Unit RX scope or runtime gateway/ECU behavior. |
