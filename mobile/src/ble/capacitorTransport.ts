import { BleClient, type ScanResult } from '@capacitor-community/bluetooth-le';
import { GATT_SERVICE_UUID, parseAdvFlags, type ScannedCanDoDevice } from './protocol';
import type { BleTransport } from './transport';

function dataViewToBytes(dv: DataView): Uint8Array {
  return new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
}

function bytesToDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function extractMfgBytes(result: ScanResult): Uint8Array | null {
  const mfgMap = result.manufacturerData;
  if (!mfgMap) return null;
  const candidate = mfgMap['65535'] ?? mfgMap['0xffff'] ?? mfgMap['ffff'] ?? Object.values(mfgMap)[0];
  if (!candidate) return null;
  return dataViewToBytes(candidate);
}

export class CapacitorBleTransport implements BleTransport {
  readonly isMock = false;
  private initialized = false;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectCallbacks = new Map<string, () => void>();

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await BleClient.initialize({ androidNeverForLocation: true });
    this.initialized = true;
  }

  async scan(onDevice: (device: ScannedCanDoDevice) => void, timeoutMs = 10_000): Promise<void> {
    await this.initialize();
    await this.stopScan();

    await BleClient.requestLEScan(
      {
        services: [GATT_SERVICE_UUID],
        allowDuplicates: true,
      },
      (result) => {
        const name = result.localName || result.device.name || 'CAN Do';
        const advFlags = parseAdvFlags(extractMfgBytes(result));
        onDevice({
          bleDeviceId: result.device.deviceId,
          name,
          rssi: result.rssi ?? -70,
          advFlags,
          lastSeenMs: Date.now(),
        });
      }
    );

    if (timeoutMs > 0) {
      this.scanTimer = setTimeout(() => {
        this.stopScan().catch(() => {});
      }, timeoutMs);
    }
  }

  async stopScan(): Promise<void> {
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    try {
      await BleClient.stopLEScan();
    } catch {
      // Ignore if scan was not active
    }
  }

  async connect(bleDeviceId: string, onDisconnect?: () => void): Promise<void> {
    await this.initialize();
    if (onDisconnect) {
      this.disconnectCallbacks.set(bleDeviceId, onDisconnect);
    } else {
      this.disconnectCallbacks.delete(bleDeviceId);
    }
    try {
      await BleClient.connect(bleDeviceId, () => {
        const cb = this.disconnectCallbacks.get(bleDeviceId);
        this.disconnectCallbacks.delete(bleDeviceId);
        cb?.();
      });
    } catch (err) {
      this.disconnectCallbacks.delete(bleDeviceId);
      throw err;
    }
  }

  async disconnect(bleDeviceId: string): Promise<void> {
    // Clear callback before calling BleClient.disconnect so intentional disconnects
    // (such as background PaaK handoff) never trigger unexpected-disconnect listeners.
    this.disconnectCallbacks.delete(bleDeviceId);
    try {
      await BleClient.disconnect(bleDeviceId);
    } catch {
      // Ignore already disconnected
    }
  }

  async requestMtu(bleDeviceId: string, _mtu: number): Promise<number> {
    try {
      // @capacitor-community/bluetooth-le negotiates MTU automatically on connect; query negotiated MTU
      const negotiated = await BleClient.getMtu(bleDeviceId);
      return typeof negotiated === 'number' && negotiated >= 23 ? negotiated : 247;
    } catch {
      return 247;
    }
  }

  async read(bleDeviceId: string, charUuid: string): Promise<Uint8Array> {
    const dv = await BleClient.read(bleDeviceId, GATT_SERVICE_UUID, charUuid);
    return dataViewToBytes(dv);
  }

  async write(bleDeviceId: string, charUuid: string, data: Uint8Array): Promise<void> {
    await BleClient.write(bleDeviceId, GATT_SERVICE_UUID, charUuid, bytesToDataView(data));
  }

  async startNotifications(
    bleDeviceId: string,
    charUuid: string,
    callback: (data: Uint8Array) => void
  ): Promise<void> {
    await BleClient.startNotifications(bleDeviceId, GATT_SERVICE_UUID, charUuid, (dv) => {
      callback(dataViewToBytes(dv));
    });
  }

  async stopNotifications(bleDeviceId: string, charUuid: string): Promise<void> {
    try {
      await BleClient.stopNotifications(bleDeviceId, GATT_SERVICE_UUID, charUuid);
    } catch {
      // Ignore if already unsubscribed or disconnected
    }
  }
}
