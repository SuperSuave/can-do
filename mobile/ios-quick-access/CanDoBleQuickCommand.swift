import CoreBluetooth
import CryptoKit
import Foundation

/// Self-contained async/await CoreBluetooth one-shot command runner for iOS App Intents,
/// Siri Shortcuts, and iOS 17+ interactive Lock Screen / Home Screen widgets.
///
/// Protocol mirrors firmware/main/net/ble_gatt_srv.cpp:
///   1. Connect to paired CAN Do peripheral UUID (or scan by service UUID).
///   2. Subscribe to AUTH, read 16-byte nonce, compute HMAC-SHA256, send {"op":"auth",...}.
///   3. Subscribe to EVENT_STATE, write CMD JSON (cmd or state_sync).
///   4. Reassemble 2-byte [seq, flags] framed ack/sync notification and disconnect cleanly.
public final class CanDoBleQuickCommand: NSObject {
    public struct Result {
        public let ok: Bool
        public let message: String
        public let states: [String: String]?
    }

    private static let serviceUUID = CBUUID(string: "CA11D000-0001-4E47-4D50-43414E444F00")
    private static let authCharUUID = CBUUID(string: "CA11D000-0003-4E47-4D50-43414E444F00")
    private static let cmdCharUUID = CBUUID(string: "CA11D000-0004-4E47-4D50-43414E444F00")
    private static let stateCharUUID = CBUUID(string: "CA11D000-0005-4E47-4D50-43414E444F00")

    private let queue = DispatchQueue(label: "io.cando.companion.quickcmd.ble")
    private let creds: CanDoBleCredentials
    private let cmdJson: String
    private let reqId: Int
    private let expectSync: Bool

    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var authChar: CBCharacteristic?
    private var cmdChar: CBCharacteristic?
    private var stateChar: CBCharacteristic?
    private var continuation: CheckedContinuation<Result, Never>?
    private var timeoutWork: DispatchWorkItem?
    private var finished = false

    // 2-byte [seq, flags] framed notification reassembler
    private var activeSeq: UInt8?
    private var frameBuffer = Data()

    public static func sendCommand(entity: String, command: String) async -> Result {
        let reqId = Int.random(in: 100...9999)
        let payload: [String: Any] = [
            "op": "cmd",
            "id": reqId,
            "entity": entity,
            "command": command,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else {
            return Result(ok: false, message: "Invalid command payload", states: nil)
        }
        return await execute(cmdJson: json, reqId: reqId, expectSync: false)
    }

    public static func syncState() async -> Result {
        let reqId = Int.random(in: 100...9999)
        let payload: [String: Any] = [
            "op": "state_sync",
            "id": reqId,
            "entities": [
                "door_locks",
                "remote_climate_state",
                "battery_preconditioning_state",
                "battery_preconditioning",
                "bms_display_soc",
                "cond_hv_battery_soc",
                "cond_aux_12v_battery",
            ],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else {
            return Result(ok: false, message: "Invalid sync payload", states: nil)
        }
        return await execute(cmdJson: json, reqId: reqId, expectSync: true)
    }

    private static func execute(cmdJson: String, reqId: Int, expectSync: Bool) async -> Result {
        let creds = CanDoSharedStore.shared.loadCredentials()
        guard creds.isValid else {
            return Result(ok: false, message: "Open CAN Do to pair your module first.", states: nil)
        }
        let runner = CanDoBleQuickCommand(creds: creds, cmdJson: cmdJson, reqId: reqId, expectSync: expectSync)
        return await runner.run()
    }

    private init(creds: CanDoBleCredentials, cmdJson: String, reqId: Int, expectSync: Bool) {
        self.creds = creds
        self.cmdJson = cmdJson
        self.reqId = reqId
        self.expectSync = expectSync
        super.init()
    }

    private func run() async -> Result {
        await withCheckedContinuation { cont in
            queue.async {
                self.continuation = cont
                let work = DispatchWorkItem { [weak self] in
                    self?.complete(ok: false, message: "Vehicle out of Bluetooth range", states: nil)
                }
                self.timeoutWork = work
                self.queue.asyncAfter(deadline: .now() + 10.0, execute: work)
                self.central = CBCentralManager(delegate: self, queue: self.queue, options: [
                    CBCentralManagerOptionShowPowerAlertKey: false,
                ])
            }
        }
    }

    private func complete(ok: Bool, message: String, states: [String: String]?) {
        guard !finished else { return }
        finished = true
        timeoutWork?.cancel()
        timeoutWork = nil
        central?.stopScan()
        if let p = peripheral {
            central?.cancelPeripheralConnection(p)
        }
        peripheral = nil
        central = nil
        let cont = continuation
        continuation = nil
        cont?.resume(returning: Result(ok: ok, message: message, states: states))
    }

    private func computeMac(nonceHex: String) -> String? {
        guard let keyData = hexToData(creds.keyHex),
              let nonceData = hexToData(nonceHex),
              keyData.count == 32,
              nonceData.count == 16 else {
            return nil
        }
        let key = SymmetricKey(data: keyData)
        let sig = HMAC<SHA256>.authenticationCode(for: nonceData, using: key)
        return sig.map { String(format: "%02x", $0) }.joined()
    }

    private func hexToData(_ hex: String) -> Data? {
        guard hex.count % 2 == 0 else { return nil }
        var out = Data(capacity: hex.count / 2)
        var idx = hex.startIndex
        while idx < hex.endIndex {
            let next = hex.index(idx, offsetBy: 2)
            guard let byte = UInt8(hex[idx..<next], radix: 16) else { return nil }
            out.append(byte)
            idx = next
        }
        return out
    }

    private func feedFramed(_ data: Data) -> String? {
        guard data.count >= 2 else {
            activeSeq = nil
            frameBuffer.removeAll()
            return nil
        }
        let seq = data[0]
        let flags = data[1]
        let body = data.dropFirst(2)
        if (flags & 0x01) != 0 {
            activeSeq = seq
            frameBuffer.removeAll(keepingCapacity: true)
        } else if activeSeq != seq {
            activeSeq = nil
            frameBuffer.removeAll()
            return nil
        }
        frameBuffer.append(body)
        if (flags & 0x02) != 0 {
            let complete = String(data: frameBuffer, encoding: .utf8)
            activeSeq = nil
            frameBuffer.removeAll()
            return complete
        }
        return nil
    }
}

extension CanDoBleQuickCommand: CBCentralManagerDelegate, CBPeripheralDelegate {
    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard !finished else { return }
        guard central.state == .poweredOn else {
            if central.state == .poweredOff || central.state == .unauthorized || central.state == .unsupported {
                complete(ok: false, message: "Bluetooth unavailable", states: nil)
            }
            return
        }
        if let uuid = UUID(uuidString: creds.bleDeviceId),
           let known = central.retrievePeripherals(withIdentifiers: [uuid]).first {
            peripheral = known
            known.delegate = self
            central.connect(known, options: nil)
            return
        }
        if let connected = central.retrieveConnectedPeripherals(withServices: [Self.serviceUUID]).first {
            peripheral = connected
            connected.delegate = self
            central.connect(connected, options: nil)
            return
        }
        central.scanForPeripherals(withServices: [Self.serviceUUID], options: nil)
    }

    public func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard !finished else { return }
        central.stopScan()
        self.peripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard !finished else { return }
        peripheral.discoverServices([Self.serviceUUID])
    }

    public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        complete(ok: false, message: "BLE connection failed", states: nil)
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard !finished, error == nil,
              let svc = peripheral.services?.first(where: { $0.uuid == Self.serviceUUID }) else {
            complete(ok: false, message: "CAN Do service not found", states: nil)
            return
        }
        peripheral.discoverCharacteristics([Self.authCharUUID, Self.cmdCharUUID, Self.stateCharUUID], for: svc)
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard !finished, error == nil else {
            complete(ok: false, message: "Characteristics unavailable", states: nil)
            return
        }
        authChar = service.characteristics?.first(where: { $0.uuid == Self.authCharUUID })
        cmdChar = service.characteristics?.first(where: { $0.uuid == Self.cmdCharUUID })
        stateChar = service.characteristics?.first(where: { $0.uuid == Self.stateCharUUID })
        guard let authChar, cmdChar != nil, stateChar != nil else {
            complete(ok: false, message: "Missing CAN Do characteristics", states: nil)
            return
        }
        peripheral.setNotifyValue(true, for: authChar)
    }

    public func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard !finished, error == nil else { return }
        if characteristic.uuid == Self.authCharUUID && characteristic.isNotifying {
            peripheral.readValue(for: characteristic)
        } else if characteristic.uuid == Self.stateCharUUID && characteristic.isNotifying,
                  let cmdChar,
                  let data = cmdJson.data(using: .utf8) {
            peripheral.writeValue(data, for: cmdChar, type: .withResponse)
        }
    }

    public func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !finished, error == nil, let data = characteristic.value else { return }
        if characteristic.uuid == Self.authCharUUID {
            guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            if let nonce = json["nonce"] as? String, !nonce.isEmpty {
                guard let mac = computeMac(nonceHex: nonce) else {
                    complete(ok: false, message: "Auth HMAC failed", states: nil)
                    return
                }
                let req: [String: Any] = ["op": "auth", "phone_id": creds.phoneId, "mac": mac]
                if let payload = try? JSONSerialization.data(withJSONObject: req), let authChar {
                    peripheral.writeValue(payload, for: authChar, type: .withResponse)
                }
            } else if let t = json["t"] as? String {
                if t == "auth_ok", let stateChar {
                    peripheral.setNotifyValue(true, for: stateChar)
                } else if t == "auth_err" {
                    complete(ok: false, message: "Key rejected — re-pair in app", states: nil)
                }
            }
            return
        }

        if characteristic.uuid == Self.stateCharUUID {
            guard let full = feedFramed(data),
                  let rawData = full.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: rawData) as? [String: Any] else {
                return
            }
            let t = json["t"] as? String ?? ""
            let id = json["id"] as? Int ?? -1
            if expectSync && t == "sync" && (id == reqId || id == -1) {
                let states = json["states"] as? [String: String]
                complete(ok: true, message: "Status updated", states: states)
            } else if !expectSync && t == "ack" && (id == reqId || id == -1) {
                let ok = json["ok"] as? Bool ?? false
                complete(ok: ok, message: ok ? "Command sent" : "Command rejected", states: nil)
            }
        }
    }
}
