# iOS Live Activity for Charging Status

The phone app sends charging updates through the Capacitor plugin **ChargingStatus**.
On Android this uses an ongoing notification. On iOS (16.2 and later) it uses a Live Activity
shown on the Lock Screen and in the Dynamic Island.

These files are copied into the Xcode project by hand, in the same way as [`../ios-paak`](../ios-paak).

## Files

- `ChargingActivityAttributes.swift` — shared attributes and content state. Add it to **both** the `App` target and the widget extension target.
- `ChargingStatusPlugin.swift` — Capacitor plugin (`ChargingStatus`) with `update` and `clear`. Add it to the `App` target.
- `ChargingActivityWidget.swift` — WidgetKit Live Activity layout (Lock Screen + Dynamic Island). Add it to the **widget extension** target only.

## Setup steps

1. Run `npm run build`, `npm run cap:add:ios`, and `npm run cap:sync`.
2. Open `mobile/ios/App/App.xcworkspace` in Xcode.
3. Add `ChargingActivityAttributes.swift` and `ChargingStatusPlugin.swift` to the `App` target.
4. In Xcode choose **File → New → Target → Widget Extension**. Name it `ChargingWidget`, keep **Include Live Activity** checked, and do not add configuration intent code.
5. Replace the generated widget Swift file with `ChargingActivityWidget.swift`, and add `ChargingActivityAttributes.swift` to the `ChargingWidget` target as well.
6. In the `App` target's `Info.plist`, add `NSSupportsLiveActivities` with value `YES`.
7. Register the plugin in `AppDelegate.swift` if your Capacitor version needs manual registration: `ChargingStatusPlugin.register()` (most Capacitor 8 projects register plugins automatically through `CAPBridgedPlugin`).
8. Set the widget's deployment target to **iOS 16.2** or later.

The JS bridge (`mobile/src/ble/chargingStatusBridge.ts`) calls `ChargingStatus.update` and
`ChargingStatus.clear`. When the plugin or iOS version is not supported, it resolves with
`shown: false` and the app keeps working normally.
