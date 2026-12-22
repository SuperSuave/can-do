import ActivityKit
import Capacitor
import Foundation

/**
 * Capacitor plugin that mirrors the Android ongoing charging notification
 * with an iOS Live Activity (Lock Screen card and Dynamic Island).
 */
@objc(ChargingStatusPlugin)
public class ChargingStatusPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ChargingStatusPlugin"
    public let jsName = "ChargingStatus"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]

    private let activityIdKey = "cando_charging_activity_id"

    @objc func update(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "Charging"
        let body = call.getString("body") ?? ""
        let charging = call.getBool("charging") ?? false
        let socRaw = call.getDouble("socPercent")
        let socPercent = socRaw.map { Int($0.rounded()) }

        guard charging else {
            endActivities()
            call.resolve(["shown": false])
            return
        }

        guard #available(iOS 16.2, *) else {
            call.resolve(["shown": false, "error": "live_activities_unsupported"])
            return
        }

        let state = ChargingActivityAttributes.ContentState(
            title: title,
            body: body,
            socPercent: socPercent
        )
        let content = ActivityContent(
            state: state,
            staleDate: Date().addingTimeInterval(60)
        )

        Task {
            if let id = UserDefaults.standard.string(forKey: activityIdKey),
               let existing = Activity<ChargingActivityAttributes>.activities.first(where: { $0.id == id }) {
                await existing.update(content)
                call.resolve(["shown": true])
                return
            }
            do {
                let activity = try Activity<ChargingActivityAttributes>.request(
                    attributes: ChargingActivityAttributes(),
                    content: content,
                    pushType: nil
                )
                UserDefaults.standard.set(activity.id, forKey: activityIdKey)
                call.resolve(["shown": true])
            } catch {
                call.resolve(["shown": false, "error": error.localizedDescription])
            }
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        endActivities()
        call.resolve(["cleared": true])
    }

    private func endActivities() {
        UserDefaults.standard.removeObject(forKey: activityIdKey)
        guard #available(iOS 16.2, *) else { return }
        Task {
            for activity in Activity<ChargingActivityAttributes>.activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
}
