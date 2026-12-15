import CoreBluetooth
import CryptoKit
import Foundation
import Security

/// Native iOS CoreBluetooth background Phone-as-a-Key (PaaK) manager.
///
/// Uses CBCentralManager state restoration (`io.cando.companion.paak.central`)
/// filtered strictly by the CAN Do primary service UUID
/// `CA11D000-0001-4E47-4D50-43414E444F00`.
///
/// On silent background reconnect, it subscribes ONLY to `AUTH`, reads the
/// 16-byte nonce, and completes HMAC-SHA256 authentication within the ESP32's
/// 5-second timeout without subscribing to `EVENT_STATE`, keeping the module
/// in low-power STANDBY_FAR (`POWER_TIER_STANDBY`) until RSSI reaches NEAR.
final class PaakBackgroundManager: NSObject {
    static let shared = PaakBackgroundManager()

    static let restoreIdentifier = "io.cando.companion.paak.central"
    static let serviceUUID = CBUUID(string: "CA11D000-0001-4E47-4D50-43414E444F00")
    static let authCharUUID = CBUUID(string: "CA11D000-0003-4E47-4D50-43414E444F00")

    private let defaultsPrefix = "io.cando.companion.paak."
    private let keychainService = "io.cando.companion.paak.key"
    private let queue = DispatchQueue(label: "io.cando.companion.paak.ble")

    private var central: CBCentralManager?
    private var targetPeripheral: CBPeripheral?
    private var authCharacteristic: CBCharacteristic?

    private(set) var isRunning = false
    private(set) var isConnected = false
    private(set) var isAuthenticated = false

    private var enabled = false
    private var deviceId = ""
    private var bleDeviceId = ""
    private var phoneId = ""
    private var keyHex = ""

    private override init() {
        super.init()
        loadConfig()
    }

    func configure(
        enabled: Bool,
        deviceId: String,
        bleDeviceId: String,
        phoneId: String,
        keyHex: String
    ) {
        queue.sync {
            self.enabled = enabled
            self.deviceId = deviceId
            self.bleDeviceId = bleDeviceId
            self.phoneId = phoneId
            self.keyHex = keyHex

            let ud = UserDefaults.standard
            ud.set(enabled, forKey: defaultsPrefix + "enabled")
            ud.set(deviceId, forKey: defaultsPrefix + "deviceId")
            ud.set(bleDeviceId, forKey: defaultsPrefix + "bleDeviceId")
            ud.set(phoneId, forKey: defaultsPrefix + "phoneId")
            if let sharedDefaults = UserDefaults(suiteName: "group.io.cando.companion") {
                sharedDefaults.set(enabled, forKey: defaultsPrefix + "enabled")
                sharedDefaults.set(deviceId, forKey: defaultsPrefix + "deviceId")
                sharedDefaults.set(bleDeviceId, forKey: defaultsPrefix + "bleDeviceId")
                sharedDefaults.set(phoneId, forKey: defaultsPrefix + "phoneId")
            }
            saveKeyToKeychain(keyHex)
        }
    }

    func start() {
        queue.async {
            self.loadConfig()
            guard self.enabled, !self.phoneId.isEmpty, self.keyHex.count == 64 else {
                self.stopLocked()
                return
            }
            self.isRunning = true
            if self.central == nil {
                self.central = CBCentralManager(
                    delegate: self,
                    queue: self.queue,
                    options: [
                        CBCentralManagerOptionRestoreIdentifierKey: Self.restoreIdentifier,
                        CBCentralManagerOptionShowPowerAlertKey: false,
                    ]
                )
            } else if self.central?.state == .poweredOn {
                self.reconnectOrScanLocked()
            }
        }
    }

    func stop() {
        queue.async {
            self.stopLocked()
        }
    }

    private func stopLocked() {
        isRunning = false
        isConnected = false
        isAuthenticated = false
        central?.stopScan()
        if let p = targetPeripheral {
            central?.cancelPeripheralConnection(p)
        }
        targetPeripheral = nil
        authCharacteristic = nil
    }

    private func loadConfig() {
        let ud = UserDefaults.standard
        enabled = ud.bool(forKey: defaultsPrefix + "enabled")
        deviceId = ud.string(forKey: defaultsPrefix + "deviceId") ?? ""
        bleDeviceId = ud.string(forKey: defaultsPrefix + "bleDeviceId") ?? ""
        phoneId = ud.string(forKey: defaultsPrefix + "phoneId") ?? ""
        keyHex = loadKeyFromKeychain() ?? ""
    }

    private func reconnectOrScanLocked() {
        guard let central, central.state == .poweredOn, isRunning else { return }

        // 1. Prefer direct reconnect to known peripheral UUID (works reliably in iOS background)
        if let uuid = UUID(uuidString: bleDeviceId) {
            let known = central.retrievePeripherals(withIdentifiers: [uuid])
            if let p = known.first {
                targetPeripheral = p
                p.delegate = self
                central.connect(p, options: nil)
                return
            }
        }

        // 2. Check already-connected peripherals exposing CAN Do primary service
        let connected = central.retrieveConnectedPeripherals(withServices: [Self.serviceUUID])
        if let p = connected.first {
            targetPeripheral = p
            p.delegate = self
            central.connect(p, options: nil)
            return
        }

        // 3. Background-safe scan strictly filtered by CAN Do primary service UUID
        central.scanForPeripherals(
            withServices: [Self.serviceUUID],
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
        )
    }

    private func computeAuthMac(nonceHex: String) -> String? {
        guard let keyData = Data(hexString: keyHex),
              let nonceData = Data(hexString: nonceHex),
              keyData.count == 32,
              nonceData.count == 16 else {
            return nil
        }
        let symmetricKey = SymmetricKey(data: keyData)
        let signature = HMAC<SHA256>.authenticationCode(for: nonceData, using: symmetricKey)
        return signature.map { String(format: "%02x", $0) }.joined()
    }

    private func saveKeyToKeychain(_ hex: String) {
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

    private func loadKeyFromKeychain() -> String? {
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

extension PaakBackgroundManager: CBCentralManagerDelegate {
    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        loadConfig()
        isRunning = enabled
        if let peripherals = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral],
           let restored = peripherals.first {
            targetPeripheral = restored
            restored.delegate = self
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central.state == .poweredOn else {
            isConnected = false
            isAuthenticated = false
            return
        }
        if isRunning {
            reconnectOrScanLocked()
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        if !bleDeviceId.isEmpty && peripheral.identifier.uuidString.caseInsensitiveCompare(bleDeviceId) != .orderedSame {
            return
        }
        central.stopScan()
        targetPeripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        isConnected = true
        isAuthenticated = false
        peripheral.delegate = self
        // Discover ONLY CAN Do primary service
        peripheral.discoverServices([Self.serviceUUID])
    }

    func centralManager(
        _ central: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error: Error?
    ) {
        isConnected = false
        isAuthenticated = false
        authCharacteristic = nil
        if isRunning {
            // Re-arm pending connection so iOS wakes us when the ESP32 is back in range
            central.connect(peripheral, options: nil)
        }
    }
}

extension PaakBackgroundManager: CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.serviceUUID }) else {
            return
        }
        // Discover ONLY AUTH characteristic (intentionally omit EVENT_STATE for STANDBY_FAR)
        peripheral.discoverCharacteristics([Self.authCharUUID], for: service)
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: Error?
    ) {
        guard error == nil,
              let authChar = service.characteristics?.first(where: { $0.uuid == Self.authCharUUID }) else {
            return
        }
        authCharacteristic = authChar
        peripheral.setNotifyValue(true, for: authChar)
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateNotificationStateFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        guard error == nil, characteristic.uuid == Self.authCharUUID, characteristic.isNotifying else {
            return
        }
        // Immediately read AUTH nonce to authenticate within ESP32's 5s AUTH_TIMEOUT_MS
        peripheral.readValue(for: characteristic)
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        guard error == nil,
              characteristic.uuid == Self.authCharUUID,
              let data = characteristic.value,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return
        }

        // Response to AUTH read: {"nonce":"...","pairing":false}
        if let nonce = json["nonce"] as? String, !nonce.isEmpty {
            guard let mac = computeAuthMac(nonceHex: nonce) else { return }
            let req: [String: Any] = [
                "op": "auth",
                "phone_id": phoneId,
                "mac": mac,
            ]
            if let payload = try? JSONSerialization.data(withJSONObject: req) {
                peripheral.writeValue(payload, for: characteristic, type: .withResponse)
            }
            return
        }

        // Response to AUTH write notification: {"t":"auth_ok",...}
        if let type = json["t"] as? String {
            if type == "auth_ok" {
                isAuthenticated = true
            } else if type == "auth_err" {
                isAuthenticated = false
            }
        }
    }
}

private extension Data {
    init?(hexString: String) {
        let chars = Array(hexString)
        guard chars.count % 2 == 0 else { return nil }
        var bytes = [UInt8]()
        bytes.reserveCapacity(chars.count / 2)
        for i in stride(from: 0, to: chars.count, by: 2) {
            guard let b = UInt8(String(chars[i...i + 1]), radix: 16) else { return nil }
            bytes.append(b)
        }
        self.init(bytes)
    }
}
