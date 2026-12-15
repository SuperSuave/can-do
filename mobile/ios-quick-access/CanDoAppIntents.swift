import AppIntents
import Foundation
import WidgetKit

/// iOS 16+ / 17+ App Intents powering Siri Shortcuts, Action Button, Spotlight,
/// and interactive iOS 17+ Lock Screen & Home Screen widgets.
@available(iOS 16.0, *)
public struct LockVehicleIntent: AppIntent {
    public static var title: LocalizedStringResource = "Lock Vehicle"
    public static var description = IntentDescription("Lock all doors via offline CAN Do Bluetooth.")
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        let res = await CanDoBleQuickCommand.sendCommand(entity: "door_locks", command: "lock")
        if res.ok {
            CanDoSharedStore.shared.updateOptimistic(action: "lock", statusMessage: "Doors Locked")
            WidgetCenter.shared.reloadAllTimelines()
            return .result(dialog: "Doors locked.")
        }
        return .result(dialog: "\(res.message)")
    }
}

@available(iOS 16.0, *)
public struct UnlockVehicleIntent: AppIntent {
    public static var title: LocalizedStringResource = "Unlock Vehicle"
    public static var description = IntentDescription("Unlock vehicle doors via offline CAN Do Bluetooth.")
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        let res = await CanDoBleQuickCommand.sendCommand(entity: "door_locks", command: "unlock")
        if res.ok {
            CanDoSharedStore.shared.updateOptimistic(action: "unlock", statusMessage: "Doors Unlocked")
            WidgetCenter.shared.reloadAllTimelines()
            return .result(dialog: "Doors unlocked.")
        }
        return .result(dialog: "\(res.message)")
    }
}

@available(iOS 16.0, *)
public struct ToggleClimateIntent: AppIntent {
    public static var title: LocalizedStringResource = "Toggle Remote Climate"
    public static var description = IntentDescription("Start or stop Remote Climate using your saved CAN Do preset.")
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        let snap = CanDoSharedStore.shared.loadSnapshot()
        let starting = !snap.climateActive
        let cmd: String
        if starting {
            let body: [String: Any] = [
                "action": "start",
                "temp": snap.climateTempC,
                "defrost": snap.climateFrontDefrost,
                "rear_defrost": snap.climateRearDefrost,
                "steering_heat": snap.climateSteeringHeat,
                "duration": snap.climateDurationMin * 60,
            ]
            let data = (try? JSONSerialization.data(withJSONObject: body)) ?? Data()
            cmd = String(data: data, encoding: .utf8) ?? "{\"action\":\"start\",\"temp\":22,\"duration\":900}"
        } else {
            cmd = "{\"action\":\"stop\"}"
        }

        let res = await CanDoBleQuickCommand.sendCommand(entity: "remote_climate_tmu", command: cmd)
        if res.ok {
            CanDoSharedStore.shared.updateOptimistic(
                action: starting ? "climate_start" : "climate_stop",
                statusMessage: starting ? "Climate Started" : "Climate Off"
            )
            WidgetCenter.shared.reloadAllTimelines()
            return .result(dialog: starting ? "Remote climate started at \(snap.formattedClimateTemp)." : "Remote climate stopped.")
        }
        return .result(dialog: "\(res.message)")
    }
}

@available(iOS 16.0, *)
public struct TogglePreconditioningIntent: AppIntent {
    public static var title: LocalizedStringResource = "Toggle Battery Preconditioning"
    public static var description = IntentDescription("Start or stop HV battery preconditioning via CAN Do.")
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        let snap = CanDoSharedStore.shared.loadSnapshot()
        let starting = !snap.preconActive
        let cmd = starting
            ? "{\"mode\":\"persistent\",\"action\":\"start\"}"
            : "{\"mode\":\"cancel\",\"action\":\"stop\"}"
        let res = await CanDoBleQuickCommand.sendCommand(entity: "battery_preconditioning", command: cmd)
        if res.ok {
            CanDoSharedStore.shared.updateOptimistic(
                action: starting ? "precon_start" : "precon_stop",
                statusMessage: starting ? "Preconditioning On" : "Preconditioning Off"
            )
            WidgetCenter.shared.reloadAllTimelines()
            return .result(dialog: starting ? "Battery preconditioning started." : "Battery preconditioning stopped.")
        }
        return .result(dialog: "\(res.message)")
    }
}

@available(iOS 16.0, *)
public struct RefreshVehicleStatusIntent: AppIntent {
    public static var title: LocalizedStringResource = "Refresh Vehicle Status"
    public static var description = IntentDescription("Sync latest SoC, lock, climate, and preconditioning status.")
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        let res = await CanDoBleQuickCommand.syncState()
        if res.ok, let states = res.states {
            CanDoSharedStore.shared.applySyncedStates(states)
            WidgetCenter.shared.reloadAllTimelines()
            let snap = CanDoSharedStore.shared.loadSnapshot()
            return .result(dialog: "\(snap.vehicleTitle) is at \(snap.socText), \(snap.isLocked ? "locked" : "unlocked").")
        }
        return .result(dialog: "\(res.message)")
    }
}

@available(iOS 16.0, *)
public struct CanDoShortcutsProvider: AppShortcutsProvider {
    public static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: LockVehicleIntent(),
            phrases: [
                "Lock my car with \(.applicationName)",
                "Lock vehicle in \(.applicationName)",
            ],
            shortTitle: "Lock Car",
            systemImageName: "lock.fill"
        )
        AppShortcut(
            intent: UnlockVehicleIntent(),
            phrases: [
                "Unlock my car with \(.applicationName)",
                "Unlock vehicle in \(.applicationName)",
            ],
            shortTitle: "Unlock Car",
            systemImageName: "lock.open.fill"
        )
        AppShortcut(
            intent: ToggleClimateIntent(),
            phrases: [
                "Start climate in \(.applicationName)",
                "Toggle climate in \(.applicationName)",
            ],
            shortTitle: "Remote Climate",
            systemImageName: "snowflake"
        )
        AppShortcut(
            intent: TogglePreconditioningIntent(),
            phrases: [
                "Start preconditioning in \(.applicationName)",
                "Toggle battery preconditioning in \(.applicationName)",
            ],
            shortTitle: "Preconditioning",
            systemImageName: "flame.fill"
        )
    }
}
