import type { ScannedCanDoDevice } from './protocol';

export interface BleTransport {
  readonly isMock: boolean;
  initialize(): Promise<void>;
  scan(onDevice: (device: ScannedCanDoDevice) => void, timeoutMs?: number): Promise<void>;
  stopScan(): Promise<void>;
  connect(bleDeviceId: string, onDisconnect?: () => void): Promise<void>;
  disconnect(bleDeviceId: string): Promise<void>;
  requestMtu(bleDeviceId: string, mtu: number): Promise<number>;
  read(bleDeviceId: string, charUuid: string): Promise<Uint8Array>;
  write(bleDeviceId: string, charUuid: string, data: Uint8Array): Promise<void>;
  startNotifications(
    bleDeviceId: string,
    charUuid: string,
    callback: (data: Uint8Array) => void
  ): Promise<void>;
  stopNotifications(bleDeviceId: string, charUuid: string): Promise<void>;
}
