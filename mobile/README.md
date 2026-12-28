# CAN Do Companion App (`mobile/`)

Cross-platform **iOS + Android** companion app for CAN Do ESP32-S3 modules, built with **Capacitor 8 + React 19 + TypeScript + Tailwind 4**, reusing the shared [`VehicleDashboard`](../frontend/src/components/VehicleDashboard.tsx) over BLE GATT (`CA11D000-0001-4E47-4D50-43414E444F00`).

## Quick Commands (from repo root)

```bash
npm run mobile:dev     # Browser preview on http://localhost:3001 (with Mock ESP32-S3 simulator)
npm run mobile:lint    # TypeScript type check (tsc --noEmit)
npm run mobile:test    # Protocol & BLE client integration tests (tsx --test)
npm run mobile:build   # Production bundle -> mobile/dist
```

---

## Background Phone-as-a-Key (PaaK) Architecture

- **Silent Background Auth (Standby-Far Power Preservation):** On background reconnect, the native service/manager subscribes **only** to `AUTH` (`CA11D000-0003-4E47-4D50-43414E444F00`), reads the 16-byte nonce, and completes HMAC-SHA256 authentication within the ESP32's 5-second `AUTH_TIMEOUT_MS` **without** subscribing to `EVENT_STATE`. This keeps `s_gatt_interactive_clients == 0` so the ESP32 stays in `POWER_TIER_STANDBY` / `ConnParamProfile::STANDBY_FAR` (~18 mA) until RSSI crosses the calibrated `enter_rssi` (`NEAR`) threshold.
- **Standby vs. Deep Sleep:**
  - `POWER_TIER_STANDBY` (~18 mA): Normal parked state. PaaK remains active and unlocks automatically on approach.
  - `POWER_TIER_DEEP_SLEEP` (<1 mA): Emergency 12V battery protection (default cutoff **11.5 V** sustained for 60 s) or Quiet Hours. BLE is powered off, so PaaK pauses until the car wakes via CAN activity or the 30-minute voltage check recovers.

---

## Installing on Android

Android background PaaK is pre-configured in `mobile/android/`:
- `PaakBackgroundService` (`foregroundServiceType="connectedDevice"`) with `autoConnect=true` GATT reconnect and silent HMAC-SHA256 authentication.
- `PaakBackgroundPlugin` registered in `MainActivity.java` with in-app battery optimization exemption prompt (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`).

### Option 1: One-Command USB Build & Install (Fastest — no Android Studio required)
With `D:\Android\SDK` and `D:\Android\jdk-21` installed and your Android phone connected via USB Debugging:

```bash
npm run mobile:android:install
```

*(Alternatively, if you prefer the Android Studio GUI, run `npm run mobile:build`, then `cd mobile && npx cap sync android && npx cap open android` and click **Run ▶**.)*

### Option 2: GitHub Actions Cloud APK (Zero local Android SDK)
1. Push your branch to `main`/`master` or open **Actions → Build Mobile Companion (Android APK) → Run workflow**.
2. Download the `can-do-companion-android-apk` artifact (`can-do-companion-debug.apk`).
3. Install directly on your phone (or via `adb install -r can-do-companion-debug.apk`).

---

## Building for iOS (requires macOS + Xcode)

From `mobile/`:

```bash
npm run build
npm run cap:add:ios       # Generate mobile/ios/ (once)
npm run cap:sync          # Sync dist/ and native plugins
npx cap open ios
```

Then enable Background PaaK in Xcode:
1. Copy [`ios-paak/PaakBackgroundManager.swift`](ios-paak/PaakBackgroundManager.swift) and [`ios-paak/PaakBackgroundPlugin.swift`](ios-paak/PaakBackgroundPlugin.swift) into the `App` target in `mobile/ios/App/App/`.
2. Merge the keys from [`ios-paak/Info.plist.paak.xml`](ios-paak/Info.plist.paak.xml) into `mobile/ios/App/App/Info.plist` (`UIBackgroundModes` → `bluetooth-central`, `NSBluetoothAlwaysUsageDescription`, `NSLocalNetworkUsageDescription`).
3. In `AppDelegate.swift`, register `PaakBackgroundPlugin` (or instantiate `PaakBackgroundManager.shared` in `application(_:didFinishLaunchingWithOptions:)` so CoreBluetooth state restoration runs immediately on background launch).

## Background Monitoring (Android, Bluetooth or Remote)

When Bluetooth, LAN, or MQTT is connected, `PaakBackgroundService` keeps monitoring car state while the app is in the background. In Bluetooth mode it starts when any background feature is on: Phone-as-a-Key, driving extras, **Find my car**, or **Charging status**. In Remote mode (LAN or MQTT) it starts when **Find my car** or **Charging status** is on.

- **Park-time phone location**: When the gear changes into Park, the service gets a fresh phone location and sends it to the dongle. In Bluetooth mode it sends over Bluetooth. In LAN mode it posts to `/api/location`. In MQTT mode it publishes to `<prefix>/<deviceId>/set/phone_location`. This needs location permission for CAN Do (the same permission the foreground location feature asks for). If the phone has no recent location or the permission is denied, the push is skipped. The native service sends location to the car only; the **Find my car** spot saved on the phone is updated while the app is open.
- **Charging status and finish alert**: If **Charging status** is on, the service updates the ongoing charging notification. If **Alert me when charging ends** is on, it posts a notification when charging changes from active to not charging. It uses the same notification permission as the foreground feature. In Remote mode, link loss clears the ongoing charging notification and charging state so a later reconnect cannot post a stale finish alert.
- **Remote mode**: LAN mode polls `/api/states` every 10 seconds while charging or driving, and every 30 seconds while parked. MQTT mode subscribes to the device state and status topics and waits for the device status to be online. The MQTT password is stored encrypted with an Android Keystore key. In Remote mode the app disconnects its foreground session while the native service runs, then reconnects when it returns to the foreground.
- **iPhone**: Background monitoring is not implemented for iPhone. The background PaaK helper only authenticates over Bluetooth; charging and park updates wait until the app runs again.

The service uses a foreground notification (required by Android) and polls every 10 seconds while charging or driving, and every 30 seconds while parked and idle. Battery optimization exemption is still recommended.

## Charging Status Outside the App

Turn on **Charging status** in Companion settings to show an ongoing status card with charge level, charging power, and time to finish while the car is charging. An optional finish alert is sent when charging stops after it was active. Both are off by default. On Android with Bluetooth or Remote connected, these keep updating in the background. On iPhone, they wait until the app runs again.

- **Android**: `ChargingStatusPlugin` is already registered in `MainActivity.java`. It posts an ongoing notification with a progress bar and uses the `POST_NOTIFICATIONS` permission. `PaakBackgroundService` updates the same ongoing and finish notifications while the app is in the background.
- **iOS**: Live Activity (Lock Screen + Dynamic Island, iOS 16.2+) needs manual Xcode setup. Copy the Swift files from [`ios-charging/`](ios-charging/README.md) and follow that README.

## Companion Feature Notes

- **Departure schedules** are saved per car and run inside the app (timer + app foreground tick) while the Bluetooth or Remote link is connected. They are not stored on the dongle as automations, so keep the app open at the scheduled time. Schedules pause while the car is driving.
- **Find my car** is opt-in. The phone location is saved when the car is parked, stored only on the phone, and can be deleted at any time. The map uses OpenStreetMap; the lights flash command is offered only when the catalog provides one.
- **Firmware update** checks the latest GitHub release and compares it with the device firmware and catalog version. Phone-side install needs the device to be reachable on the local network.
- **Driving-safe mode** blocks opening the tailgate or charge port while the car is in Drive or Reverse, or moving at 5 kph (3 mph) or more. Closing actions and all other controls (including sunroof, windows, and door locks) stay available.
- **Offline state** shows the last known values with their age and turns off commands until the link is back.
