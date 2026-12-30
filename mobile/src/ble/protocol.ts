import type { BleGattEnrolledPhone, BleGattStatus } from '@frontend/types/ble';
import type { Vehicle } from '@frontend/types/catalog';
import type { RemoteBusesConfig } from '@frontend/types/settings';

export type { BleGattEnrolledPhone, BleGattStatus, Vehicle };

// ============================================================================
// CAN Do BLE GATT Service & Characteristic UUIDs
// Mirrors firmware/main/net/ble_gatt_srv.cpp & tests/test_ble_gatt_phase{1,2}.py
// ============================================================================
export const GATT_SERVICE_UUID = 'ca11d000-0001-4e47-4d50-43414e444f00';
export const GATT_CHAR_INFO_UUID = 'ca11d000-0002-4e47-4d50-43414e444f00';
export const GATT_CHAR_AUTH_UUID = 'ca11d000-0003-4e47-4d50-43414e444f00';
export const GATT_CHAR_CMD_UUID = 'ca11d000-0004-4e47-4d50-43414e444f00';
export const GATT_CHAR_STATE_UUID = 'ca11d000-0005-4e47-4d50-43414e444f00';
export const GATT_CHAR_PROV_UUID = 'ca11d000-0006-4e47-4d50-43414e444f00';
export const GATT_CHAR_CATALOG_UUID = 'ca11d000-0007-4e47-4d50-43414e444f00';

export const GATT_PROTO_VER = 1;
export const CHUNK_FLAG_START = 0x01;
export const CHUNK_FLAG_END = 0x02;

export const ADV_FLAG_UNPROV = 0x01;
export const ADV_FLAG_PAIRING = 0x02;
export const ADV_FLAG_WIFI = 0x04;
export const ADV_FLAG_AWAKE = 0x08;

export interface AdvFlags {
  protoVer: number;
  raw: number;
  unprovisioned: boolean;
  pairingOpen: boolean;
  wifiConnected: boolean;
  vehicleAwake: boolean;
}

export interface ScannedCanDoDevice {
  bleDeviceId: string;
  name: string;
  rssi: number;
  advFlags: AdvFlags | null;
  lastSeenMs: number;
}

export interface DeviceInfo {
  v: number;
  fw: string;
  cat_ver: string;
  id: string;
  paired: boolean;
  pairing: boolean;
  unprov: boolean;
  wifi: boolean;
  ip: string;
  mdns: string;
  vbat: number;
  /** Whether the device's 12V battery protection cut-off is enabled. Missing on older firmware. */
  min_12v_gate_enabled?: boolean;
  /** Configured 12V UDS/command gate threshold in volts. Missing on older firmware. */
  min_12v_gate_voltage?: number;
  /** Configured emergency deep-sleep 12V cut-off in volts (0 when disabled). Missing on older firmware. */
  low_vbat_cutoff_volts?: number;
  /** Logical bus on CAN 0, reported by newer firmware. Missing on older firmware. */
  can0?: string;
  /** Logical bus on CAN 1, reported by newer firmware. Missing on older firmware. */
  can1?: string;
  /** Whether the dual-CAN in-line MITM bridge is active. Missing on older firmware. */
  mitm_bridge_enabled?: boolean;
  /** Logical buses carried by paired BLE CAN relays. Missing on older firmware. */
  remote_buses?: RemoteBusesConfig;
}

export type AuthChallenge =
  | { nonce: string; pairing: boolean; err?: undefined }
  | { err: string; nonce?: undefined; pairing?: undefined };

export type AuthNotifyMessage =
  | { t: 'pair_ok'; phone_id: string; key: string }
  | { t: 'pair_err'; reason: string }
  | { t: 'auth_ok'; phone_id: string; name: string }
  | { t: 'auth_err'; reason: string }
  | { t: 'unpair_ok'; phone_id: string }
  | { t: 'unpair_err'; phone_id: string };

export type StateNotifyMessage =
  | { t: 'ack'; id: number; ok: boolean }
  | { t: 'pong'; id: number; rssi: number; paak: 'near' | 'far' | 'away' | string }
  | { t: 'sync'; id: number; states: Record<string, string> }
  | { t: 'st'; e: string; v: string };

/** Mirrors OEM Navigation.DisplayType / hud_maneuver_icon_t in firmware/main/subsystems/hud_nav.h */
export const HudManeuverIcon = {
  NONE: 0x00,
  NO_INFO: 0x01,
  DIRECT_TO_DEST: 0x02,
  DESTINATION: 0x03,
  NEAR_DEST: 0x04,
  NO_ROUTE_COMPASS: 0x08,
  CALC_ROUTE: 0x09,
  RECALC_ROUTE: 0x0a,
  STRAIGHT: 0x0b,
  CHANGE_LANE: 0x0c,
  TURN: 0x0d,
  TURN_RIGHT: 0x0d,
  TURN_LEFT: 0x0d,
  TURN_ON_MAINROAD: 0x0e,
  EXIT_RIGHT: 0x11,
  OFFRAMP_RIGHT: 0x11,
  EXIT_LEFT: 0x12,
  OFFRAMP_LEFT: 0x12,
  FORK_2: 0x19,
  FORK_RIGHT: 0x19,
  FORK_3: 0x1a,
  FORK_LEFT: 0x1a,
  ROUNDABOUT_RIGHT: 0x1b,
  ROUNDABOUT_LEFT: 0x1c,
  UTURN: 0x1f,
  UTURN_LEFT: 0x1f,
  UTURN_RIGHT: 0x1f,
} as const;

export interface HudNavPayload {
  action?: 'clear';
  icon?: number;
  direction?: number;
  distance?: number;
  unit?: 'metric' | 'imperial' | 'm' | 'km' | 'mi' | 'ft';
  bars?: number;
  speed_limit?: number;
  camera_alert?: boolean;
  street?: string;
  lanes?: number;
  lane_directions?: number[];
  lane_recommended?: number[];
  ar_horizon?: 'auto' | 'passthrough' | 'block';
}

export type ClusterNotifyLevel = 'none' | 'info' | 'warning' | 'error' | 'raw';

export interface WifiScanAp {
  ssid: string;
  rssi: number;
  auth: number;
  known: boolean;
}

export interface KnownWifiNetwork {
  ssid: string;
  priority: number;
}

export interface WifiStatusMessage {
  t: 'wifi_status';
  id: number;
  state: 'connecting' | 'connected' | 'failed' | 'disconnected' | string;
  ssid: string;
  ip: string;
  rssi: number;
  mdns: string;
  ap_active: boolean;
  ap_ssid: string;
  error?: string;
  known?: KnownWifiNetwork[];
}

export type DriverProfileId = 'none' | 'guest' | 'driver_1' | 'driver_2';

export const DRIVER_PROFILE_OPTIONS: ReadonlyArray<{
  value: DriverProfileId;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    value: 'none',
    label: "Don't auto-switch",
    shortLabel: 'Off',
    description: 'Leave the car profile unchanged',
  },
  {
    value: 'driver_1',
    label: 'Driver 1',
    shortLabel: 'Driver 1',
    description: 'Primary driver profile',
  },
  {
    value: 'driver_2',
    label: 'Driver 2',
    shortLabel: 'Driver 2',
    description: 'Secondary driver profile',
  },
  {
    value: 'guest',
    label: 'Guest',
    shortLabel: 'Guest',
    description: 'Guest profile',
  },
];

export function normalizeDriverProfile(raw: unknown): DriverProfileId {
  if (raw === 1 || raw === 'guest' || raw === 'Guest') return 'guest';
  if (raw === 2 || raw === 'driver_1' || raw === 'Driver 1') return 'driver_1';
  if (raw === 3 || raw === 'driver_2' || raw === 'Driver 2') return 'driver_2';
  return 'none';
}

export type ProvisionNotifyMessage =
  | { t: 'wifi_scan'; id: number; state: 'scanning' | 'error' | string; reason?: string }
  | { t: 'wifi_scan_result'; id: number; page: number; pages: number; done: boolean; networks: WifiScanAp[] }
  | WifiStatusMessage
  | { t: 'wifi_add_err'; id: number; reason: string }
  | { t: 'wifi_remove'; id: number; ok: boolean; ssid: string }
  | {
      t: 'paak_ok';
      id: number;
      phone_id: string;
      name: string;
      paak_enabled: boolean;
      auto_lock?: boolean;
      auto_unlock?: boolean;
      enter_rssi: number;
      exit_rssi: number;
      exit_timeout_s: number;
      driver_profile?: DriverProfileId;
    }
  | { t: 'paak_err'; id: number; reason: string }
  | { t: 'prov_err'; id: number; reason: string };

export type CatalogScope = 'dashboard' | 'controllable' | 'all';

export interface CatalogSummaryEntity {
  id: string;
  name: string;
  category: string;
  domain: string;
  controllable: boolean;
  options?: string[];
  /** Explicit RX logical buses reported by newer firmware (omitted on older firmware). */
  rx_buses?: string[];
  /** Explicit TX logical buses reported by newer firmware (omitted on older firmware). */
  tx_buses?: string[];
  /** Vehicle feature gate (e.g. "sunroof") reported by newer firmware. */
  requires_feature?: string;
}

export type CatalogNotifyMessage =
  | {
      t: 'catalog_meta';
      id: number;
      can_do_version: string;
      total: number;
      controllable: number;
      all: number;
    }
  | {
      t: 'catalog_not_modified';
      id: number;
      can_do_version: string;
      scope: CatalogScope | string;
      total: number;
    }
  | {
      t: 'catalog_page';
      id: number;
      can_do_version: string;
      scope: CatalogScope | string;
      page: number;
      page_size: number;
      total: number;
      total_pages: number;
      done: boolean;
      entities: CatalogSummaryEntity[];
    }
  | { t: 'catalog_err'; id: number; reason: string };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8Encode(text: string): Uint8Array {
  return textEncoder.encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function hexToBytes(hex: string, expectedLen?: number): Uint8Array {
  const clean = hex.trim();
  if (clean.length === 0 || clean.length % 2 !== 0) {
    throw new Error('Hex string must have an even non-zero length');
  }
  const len = clean.length / 2;
  if (expectedLen !== undefined && len !== expectedLen) {
    throw new Error(`Expected ${expectedLen} bytes (${expectedLen * 2} hex chars), got ${len}`);
  }
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) {
      throw new Error(`Invalid hex characters at offset ${i * 2}`);
    }
    out[i] = byte;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Parses CAN Do Scan Response manufacturer data:
 * Firmware sends [0xFF, 0xFF, protoVer, flags].
 * Capacitor/OS BLE stacks may strip the 2-byte 0xFFFF company ID, leaving [protoVer, flags].
 */
export function parseAdvFlags(mfgBytes?: Uint8Array | null): AdvFlags | null {
  if (!mfgBytes || mfgBytes.length < 2) return null;
  let protoVer: number;
  let raw: number;
  if (mfgBytes.length >= 4 && mfgBytes[0] === 0xff && mfgBytes[1] === 0xff) {
    protoVer = mfgBytes[2];
    raw = mfgBytes[3];
  } else {
    protoVer = mfgBytes[0];
    raw = mfgBytes[1];
  }
  return {
    protoVer,
    raw,
    unprovisioned: (raw & ADV_FLAG_UNPROV) !== 0,
    pairingOpen: (raw & ADV_FLAG_PAIRING) !== 0,
    wifiConnected: (raw & ADV_FLAG_WIFI) !== 0,
    vehicleAwake: (raw & ADV_FLAG_AWAKE) !== 0,
  };
}

/**
 * Computes firmware-compatible HMAC-SHA256(key, nonce) as a 64-char lowercase hex string.
 * Works natively via WebCrypto in iOS WKWebView, Android WebView, desktop browsers, and Node 24.
 */
export async function computeAuthMac(keyHex: string, nonceHex: string): Promise<string> {
  const keyBytes = hexToBytes(keyHex, 32);
  const nonceBytes = hexToBytes(nonceHex, 16);

  const keyBuf = keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer;
  const nonceBuf = nonceBytes.buffer.slice(
    nonceBytes.byteOffset,
    nonceBytes.byteOffset + nonceBytes.byteLength
  ) as ArrayBuffer;

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, nonceBuf);
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Mirrors firmware send_framed_notify() 2-byte [seq, flags] chunk framing.
 */
export function encodeFramedChunks(payload: Uint8Array, seq: number, mtu = 247): Uint8Array[] {
  if (payload.length === 0) return [];
  const maxChunk = Math.min(mtu > 23 ? mtu - 5 : 18, 246);
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < payload.length) {
    const take = Math.min(maxChunk, payload.length - offset);
    let flags = 0;
    if (offset === 0) flags |= CHUNK_FLAG_START;
    if (offset + take >= payload.length) flags |= CHUNK_FLAG_END;
    const pkt = new Uint8Array(take + 2);
    pkt[0] = seq & 0xff;
    pkt[1] = flags;
    pkt.set(payload.subarray(offset, offset + take), 2);
    chunks.push(pkt);
    offset += take;
  }
  return chunks;
}

/**
 * Reassembles 2-byte [seq, flags] framed notifications on a single GATT characteristic.
 * IMPORTANT: Use a separate instance per framed characteristic (EVENT_STATE, PROVISION, CATALOG_SUMMARY).
 */
export class FramedNotificationReassembler {
  private activeSeq: number | null = null;
  private chunks: Uint8Array[] = [];
  private totalLen = 0;

  reset(): void {
    this.activeSeq = null;
    this.chunks = [];
    this.totalLen = 0;
  }

  feed(packet: Uint8Array): Uint8Array | null {
    if (packet.length < 2) {
      this.reset();
      throw new Error('Packet shorter than 2-byte chunk header');
    }
    const seq = packet[0];
    const flags = packet[1];
    const body = packet.subarray(2);

    if ((flags & CHUNK_FLAG_START) !== 0) {
      this.activeSeq = seq;
      this.chunks = [body.slice()];
      this.totalLen = body.length;
    } else {
      if (this.activeSeq === null || seq !== this.activeSeq) {
        const expected = this.activeSeq;
        this.reset();
        throw new Error(`Unexpected continuation chunk seq=${seq} (active=${expected})`);
      }
      this.chunks.push(body.slice());
      this.totalLen += body.length;
    }

    if ((flags & CHUNK_FLAG_END) !== 0) {
      const merged = new Uint8Array(this.totalLen);
      let offset = 0;
      for (const c of this.chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      this.reset();
      return merged;
    }
    return null;
  }
}

export function decodeFramedJson<T>(bytes: Uint8Array): T {
  return JSON.parse(utf8Decode(bytes)) as T;
}
