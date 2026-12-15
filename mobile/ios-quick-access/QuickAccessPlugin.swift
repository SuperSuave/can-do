import Capacitor
import Foundation
import WidgetKit

@objc(QuickAccessPlugin)
public class QuickAccessPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "QuickAccessPlugin"
    public let jsName = "QuickAccess"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "syncSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setForegroundConnected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPinWidget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAddQuickTile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "completeForegroundAction", returnType: CAPPluginReturnPromise),
    ]

    @objc func syncSnapshot(_ call: CAPPluginCall) {
        let snap = CanDoQuickSnapshot(
            deviceId: call.getString("deviceId") ?? "",
            bleDeviceId: call.getString("bleDeviceId") ?? "",
            vehicleTitle: call.getString("vehicleTitle") ?? "CAN Do",
            socText: call.getString("socText") ?? "--%",
            vbatVolts: call.getDouble("vbatVolts") ?? 0,
            doorLockState: call.getString("doorLockState") ?? "unknown",
            climateActive: call.getBool("climateActive") ?? false,
            preconActive: call.getBool("preconActive") ?? false,
            unitSystem: call.getString("unitSystem") ?? "imperial",
            climateTempC: call.getDouble("climateTempC") ?? 22.0,
            climateFrontDefrost: call.getBool("climateFrontDefrost") ?? false,
            climateRearDefrost: call.getBool("climateRearDefrost") ?? false,
            climateSteeringHeat: call.getBool("climateSteeringHeat") ?? false,
            climateDurationMin: call.getInt("climateDurationMin") ?? 15,
            updatedAtMs: call.getDouble("updatedAtMs") ?? (Date().timeIntervalSince1970 * 1000.0),
            statusMessage: ""
        )
        CanDoSharedStore.shared.saveSnapshot(snap)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve(["synced": true])
    }

    @objc func setForegroundConnected(_ call: CAPPluginCall) {
        call.resolve(["connected": call.getBool("connected") ?? false])
    }

    @objc func getCapabilities(_ call: CAPPluginCall) {
        call.resolve([
            "platform": "ios",
            "supportsQuickTiles": false,
            "supportsPinTile": false,
            "supportsHomeWidget": true,
            "supportsPinWidget": false,
            "supportsSiriShortcuts": true,
        ])
    }

    @objc func requestPinWidget(_ call: CAPPluginCall) {
        call.resolve(["supported": false, "requested": false])
    }

    @objc func requestAddQuickTile(_ call: CAPPluginCall) {
        call.resolve(["supported": false, "requested": false])
    }

    @objc func completeForegroundAction(_ call: CAPPluginCall) {
        call.resolve(["completed": true])
    }
}
