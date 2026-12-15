import Foundation
import Security

/// Shared App Group (`group.io.cando.companion`) state & Keychain helper used by both
/// the main iOS app target and the CAN Do WidgetKit / App Intents extension.
public struct CanDoQuickSnapshot: Codable, Equatable {
    public var deviceId: String
    public var bleDeviceId: String
    public var vehicleTitle: String
    public var socText: String
    public var vbatVolts: Double
    public var doorLockState: String // "locked" | "unlocked" | "unknown"
    public var climateActive: Bool
    public var preconActive: Bool
    public var unitSystem: String // "imperial" | "metric"
    public var climateTempC: Double
    public var climateFrontDefrost: Bool
    public var climateRearDefrost: Bool
    public var climateSteeringHeat: Bool
    public var climateDurationMin: Int
    public var updatedAtMs: Double
    public var statusMessage: String

    public static let placeholder = CanDoQuickSnapshot(
        deviceId: "",
        bleDeviceId: "",
        vehicleTitle: "CAN Do",
        socText: "--%",
        vbatVolts: 0,
        doorLockState: "unknown",
        climateActive: false,
        preconActive: false,
        unitSystem: "imperial",
        climateTempC: 22.0,
        climateFrontDefrost: false,
        climateRearDefrost: false,
        climateSteeringHeat: false,
        climateDurationMin: 15,
        updatedAtMs: 0,
        statusMessage: ""
    )

    public var isLocked: Bool { doorLockState == "locked" }

    public var formattedClimateTemp: String {
        if unitSystem == "metric" {
            return climateTempC.truncatingRemainder(dividingBy: 1) == 0
                ? String(format: "%.0f°C", climateTempC)
                : String(format: "%.1f°C", climateTempC)
        }
        let tempF = Int((climateTempC * 9.0 / 5.0 + 32.0).rounded())
        return "\(tempF)°F"
    }
}

public struct CanDoBleCredentials {
    public let deviceId: String
    public let bleDeviceId: String
    public let phoneId: String
    public let keyHex: String

    public var isValid: Bool {
        !bleDeviceId.isEmpty && !phoneId.isEmpty && keyHex.count == 64
    }
}

public final class CanDoSharedStore {
    public static let shared = CanDoSharedStore()

    public static let appGroupId = "group.io.cando.companion"
    private let snapshotKey = "io.cando.companion.quick_snapshot_v1"
    private let credPrefix = "io.cando.companion.paak."
    private let keychainService = "io.cando.companion.paak.key"

    private var defaults: UserDefaults {
        UserDefaults(suiteName: Self.appGroupId) ?? .standard
    }

    private init() {}

    public func saveSnapshot(_ snapshot: CanDoQuickSnapshot) {
        if let data = try? JSONEncoder().encode(snapshot) {
            defaults.set(data, forKey: snapshotKey)
        }
    }

    public func loadSnapshot() -> CanDoQuickSnapshot {
        guard let data = defaults.data(forKey: snapshotKey),
              let snap = try? JSONDecoder().decode(CanDoQuickSnapshot.self, from: data) else {
            return .placeholder
        }
        return snap
    }

    public func saveCredentials(deviceId: String, bleDeviceId: String, phoneId: String, keyHex: String) {
        defaults.set(deviceId, forKey: credPrefix + "deviceId")
        defaults.set(bleDeviceId, forKey: credPrefix + "bleDeviceId")
        defaults.set(phoneId, forKey: credPrefix + "phoneId")
        saveKeyToSharedKeychain(keyHex)
    }

    public func loadCredentials() -> CanDoBleCredentials {
        let deviceId = defaults.string(forKey: credPrefix + "deviceId") ?? ""
        let bleDeviceId = defaults.string(forKey: credPrefix + "bleDeviceId") ?? ""
        let phoneId = defaults.string(forKey: credPrefix + "phoneId") ?? ""
        let keyHex = loadKeyFromSharedKeychain() ?? ""
        return CanDoBleCredentials(
            deviceId: deviceId,
            bleDeviceId: bleDeviceId,
            phoneId: phoneId,
            keyHex: keyHex
        )
    }

    public func updateOptimistic(action: String, statusMessage: String) {
        var snap = loadSnapshot()
        switch action {
        case "lock":
            snap.doorLockState = "locked"
        case "unlock":
            snap.doorLockState = "unlocked"
        case "climate_start":
            snap.climateActive = true
        case "climate_stop":
            snap.climateActive = false
        case "precon_start":
            snap.preconActive = true
        case "precon_stop":
            snap.preconActive = false
        default:
            break
        }
        snap.statusMessage = statusMessage
        snap.updatedAtMs = Date().timeIntervalSince1970 * 1000.0
        saveSnapshot(snap)
    }

    public func applySyncedStates(_ states: [String: String]) {
        var snap = loadSnapshot()
        if let lock = states["door_locks"]?.lowercased() {
            if lock.contains("unlock") {
                snap.doorLockState = "unlocked"
            } else if lock.contains("lock") {
                snap.doorLockState = "locked"
            }
        }
        if let climate = states["remote_climate_state"]?.lowercased() {
            snap.climateActive = climate.contains("active") && !climate.contains("off")
        }
        if let precon = states["battery_preconditioning_state"]?.lowercased() {
            snap.preconActive = precon.contains("active") || precon.contains("heating") || precon.contains("starting")
        }
        let socRaw = states["bms_display_soc"] ?? states["cond_hv_battery_soc"]
        if let socRaw, let pct = Self.parsePercent(socRaw) {
            snap.socText = "\(pct)%"
        }
        snap.updatedAtMs = Date().timeIntervalSince1970 * 1000.0
        saveSnapshot(snap)
    }

    private static func parsePercent(_ raw: String) -> Int? {
        let filtered = raw.prefix { $0.isNumber || $0 == "." }
        guard let val = Double(filtered) else { return nil }
        return max(0, min(100, Int(val.rounded())))
    }

    private func saveKeyToSharedKeychain(_ hex: String) {
        guard let data = hex.data(using: .utf8) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: "paak_key",
        ]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    private func loadKeyFromSharedKeychain() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: "paak_key",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
