import Capacitor
import Foundation

@objc(PaakBackgroundPlugin)
public class PaakBackgroundPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PaakBackgroundPlugin"
    public let jsName = "PaakBackground"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isIgnoringBatteryOptimizations", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestBatteryOptimizationExemption", returnType: CAPPluginReturnPromise),
    ]

    @objc func configure(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let deviceId = call.getString("deviceId") ?? ""
        let bleDeviceId = call.getString("bleDeviceId") ?? ""
        let phoneId = call.getString("phoneId") ?? ""
        let keyHex = call.getString("keyHex") ?? ""

        PaakBackgroundManager.shared.configure(
            enabled: enabled,
            deviceId: deviceId,
            bleDeviceId: bleDeviceId,
            phoneId: phoneId,
            keyHex: keyHex
        )
        call.resolve(["configured": true])
    }

    @objc func start(_ call: CAPPluginCall) {
        PaakBackgroundManager.shared.start()
        call.resolve(["running": true])
    }

    @objc func stop(_ call: CAPPluginCall) {
        PaakBackgroundManager.shared.stop()
        call.resolve(["running": false])
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        let mgr = PaakBackgroundManager.shared
        call.resolve([
            "supported": true,
            "running": mgr.isRunning,
            "connected": mgr.isConnected,
            "authenticated": mgr.isAuthenticated,
            "ignoringBatteryOptimizations": true,
            "platform": "ios",
        ])
    }

    @objc func isIgnoringBatteryOptimizations(_ call: CAPPluginCall) {
        call.resolve(["ignoring": true])
    }

    @objc func requestBatteryOptimizationExemption(_ call: CAPPluginCall) {
        call.resolve(["requested": false])
    }
}
