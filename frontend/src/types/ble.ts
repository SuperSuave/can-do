export interface BleDeviceInfo {
  name: string;
  address: string;
  rssi: number;
  connected: boolean;
  bonded: boolean;
  battery_pct?: number;
  last_seen_ms?: number;
}

export interface BeaconTarget {
  uuid: string;
  mac: string;
  name: string;
  enter_rssi: number;
  exit_timeout_s: number;
  is_present?: boolean;
  rssi?: number;
  major?: number;
  minor?: number;
  last_seen_ms?: number;
}

export interface DiscoveredBeacon {
  uuid: string;
  mac: string;
  rssi: number;
  major?: number;
  minor?: number;
  last_seen_ms?: number;
}

export type BleDriverProfile = 'none' | 'guest' | 'driver_1' | 'driver_2';

export interface BleGattConnectedPhone {
  handle: number;
  address: string;
  authenticated: boolean;
  phone_id: string;
  name: string;
  mtu: number;
  rssi: number;
  paak_state: 'near' | 'far' | 'away' | string;
  state_subscribed: boolean;
  driver_profile?: BleDriverProfile;
}

export interface BleGattEnrolledPhone {
  phone_id: string;
  name: string;
  paak_enabled: boolean;
  auto_lock?: boolean;
  auto_unlock?: boolean;
  enter_rssi: number;
  exit_rssi: number;
  exit_timeout_s: number;
  driver_profile?: BleDriverProfile;
}

export interface BleGattStatus {
  enabled: boolean;
  service_uuid?: string;
  advertising: boolean;
  pairing_mode: boolean;
  pairing_remaining_s: number;
  connected_phones: BleGattConnectedPhone[];
  enrolled_phones: BleGattEnrolledPhone[];
}

export interface BleStatus {
  enabled: boolean;
  scanning: boolean;
  connected_device: BleDeviceInfo | null;
  paired_devices: BleDeviceInfo[];
  discovered_devices?: BleDeviceInfo[];
  last_event?: BleButtonEvent | null;
  recent_events?: BleButtonEvent[];
  beacon_targets?: BeaconTarget[];
  discovered_beacons?: DiscoveredBeacon[];
  gatt?: BleGattStatus;
}

export interface BleButtonEvent {
  device_address: string;
  device_name: string;
  button_name: string;
  action: 'press' | 'tap' | 'release' | 'hold' | string;
  combo?: string;
  hold_seconds?: number;
  key_code?: number;
  modifiers?: number;
  timestamp_ms?: number;
}

