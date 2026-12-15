# iOS Lock Screen Widgets & Siri Shortcuts Integration Guide

After running `npm run cap:add:ios` on macOS and opening `mobile/ios/App/App.xcworkspace` in Xcode:

1. **Enable Shared Capabilities** (on **both** the `App` target and a new **Widget Extension** target):
   - Add **App Groups** → `group.io.cando.companion`.
   - Add **Keychain Sharing** → `$(AppIdentifierPrefix)group.io.cando.companion` (see `Entitlements.quickaccess.plist`).
   - Add `NSBluetoothAlwaysUsageDescription` to both targets' `Info.plist` (see `../ios-paak/Info.plist.paak.xml`).
2. **Add Swift Files to Targets**:
   - **App target**: `CanDoSharedStore.swift`, `CanDoBleQuickCommand.swift`, `CanDoAppIntents.swift`, `QuickAccessPlugin.swift`.
   - **Widget Extension target**: `CanDoSharedStore.swift`, `CanDoBleQuickCommand.swift`, `CanDoAppIntents.swift`, `CanDoWidgets.swift` (and register `CanDoQuickAccessWidget()` in your `@main struct CanDoWidgetBundle: WidgetBundle`).
3. **Sync Paired Credentials to Shared Store**:
   - In `PaakBackgroundManager.configure(...)` (from `../ios-paak/PaakBackgroundManager.swift`), also call `CanDoSharedStore.shared.saveCredentials(deviceId:bleDeviceId:phoneId:keyHex:)` so the Widget Extension and Siri Shortcuts can authenticate over BLE.
4. **Supported Surfaces**:
   - **Lock Screen Widgets**: `accessoryCircular`, `accessoryRectangular`, `accessoryInline`.
   - **Home Screen Widgets**: `systemSmall`, `systemMedium` (interactive one-tap `Button(intent:)` on iOS 17+, deep-link fallback `io.cando.companion://quick-action?action=...` on iOS 16).
   - **Siri & Shortcuts**: Automatically registered via `CanDoShortcutsProvider` (`"Hey Siri, lock my car with CAN Do"`, `"Hey Siri, start climate in CAN Do"`, `"Hey Siri, start preconditioning in CAN Do"`).
