import type { RemoteBusesConfig } from '@frontend/types/settings';
import type { CatalogSummaryEntity } from '../ble/protocol';
import type { PhoneLocationFix } from '../ble/parkedLocation';
import type { RemoteAccessSettings, RemoteTransportMode } from '../ble/storage';
import { PRIMARY_DASHBOARD_ENTITY_IDS } from '../data/dashboardConfig';

export interface RemoteConnectionStatus {
  connected: boolean;
  deviceOnline: boolean;
  connecting: boolean;
  error: string | null;
  label: string;
  mode: RemoteTransportMode;
}

export interface RemoteDeviceMeta {
  deviceId: string;
  fw: string;
  catVer: string;
  vbat: number;
  /** Whether the device's 12V battery protection cut-off is enabled (omitted when unknown). */
  min_12v_gate_enabled?: boolean;
  /** Configured 12V gate threshold in volts (omitted when unknown). */
  min_12v_gate_voltage?: number;
  /** Configured emergency deep-sleep 12V cut-off in volts (0 when disabled; omitted when unknown). */
  low_vbat_cutoff_volts?: number;
  ip: string;
  mdns: string;
  /** Logical bus on CAN 0 (reported by LAN status and MQTT status/info; omitted when unknown). */
  can0?: string;
  /** Logical bus on CAN 1 (reported by LAN status and MQTT status/info; omitted when unknown). */
  can1?: string;
  /** Whether the dual-CAN in-line MITM bridge is active (omitted when unknown). */
  mitm_bridge_enabled?: boolean;
  /** Logical buses carried by paired BLE CAN relays (omitted when unknown). */
  remote_buses?: RemoteBusesConfig;
}

export type RemoteStateListener = (
  entityId: string,
  value: string,
  allStates: Record<string, string>
) => void;

export type RemoteStatusListener = (status: RemoteConnectionStatus) => void;

export interface RemoteTransportClient {
  readonly mode: RemoteTransportMode;
  readonly label: string;
  readonly connected: boolean;
  readonly deviceOnline: boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  refreshStates(): Promise<Record<string, string>>;
  sendCommand(entity: string, command: string): Promise<boolean>;
  /** Push the phone's current GPS location to the dongle for automations. */
  sendLocation?(fix: PhoneLocationFix): Promise<boolean>;
  getStates(): Record<string, string>;
  getDeviceMeta(): RemoteDeviceMeta | null;
  onStateUpdate(cb: RemoteStateListener): () => void;
  onStatusChange(cb: RemoteStatusListener): () => void;
  /** Optional: fires when device metadata (firmware, vbat, CAN wiring) arrives or changes. */
  onDeviceMetaChange?(cb: (meta: RemoteDeviceMeta) => void): () => void;
}

export interface MqttBrokerPreset {
  id: string;
  label: string;
  url: string;
  esp32Hint: string;
}

export const MQTT_BROKER_PRESETS: readonly MqttBrokerPreset[] = [
  {
    id: 'hivemq',
    label: 'HiveMQ Cloud',
    url: 'wss://<cluster>.s1.eu.hivemq.cloud:8884/mqtt',
    esp32Hint: 'The CAN Do device uses mqtts://<cluster>.s1.eu.hivemq.cloud:8883',
  },
  {
    id: 'emqx',
    label: 'EMQX Cloud',
    url: 'wss://<broker>.emqxsl.com:8084/mqtt',
    esp32Hint: 'The CAN Do device uses mqtts://<broker>.emqxsl.com:8883',
  },
  {
    id: 'mosquitto',
    label: 'Self-Hosted WS',
    url: 'ws://<local-ip>:9001',
    esp32Hint: 'Enable listener 9001 / protocol websockets in mosquitto.conf',
  },
];

export function normalizeMqttWsUrl(raw: string): {
  url: string | null;
  error?: string;
  hint?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { url: null, error: 'Enter the MQTT server URL (starts with wss:// or ws://).' };
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('mqtts://') || lower.startsWith('ssl://') || lower.startsWith('tls://')) {
    const hostPart = trimmed.replace(/^[a-z]+:\/\//i, '').replace(/:\d+.*$/, '');
    return {
      url: null,
      error: 'The phone app needs a WebSocket MQTT address (wss://), not a plain mqtts:// address.',
      hint: hostPart
        ? `Set the device to mqtts://${hostPart}:8883 and use wss://${hostPart}:8884/mqtt here.`
        : 'Set the device to mqtts://...:8883 and use the WebSocket port here (wss://...:8884/mqtt).',
    };
  }
  if (lower.startsWith('mqtt://') || lower.startsWith('tcp://')) {
    const hostPart = trimmed.replace(/^[a-z]+:\/\//i, '').replace(/:\d+.*$/, '');
    return {
      url: null,
      error: 'The phone app needs a WebSocket MQTT address (ws:// or wss://), not a plain mqtt:// address.',
      hint: hostPart
        ? `Set the device to mqtt://${hostPart}:1883 and use ws://${hostPart}:9001 here.`
        : 'Set the device to mqtt://...:1883 and use the WebSocket port here (for example, ws://...:9001).',
    };
  }
  if (!lower.startsWith('ws://') && !lower.startsWith('wss://')) {
    return { url: null, error: 'The MQTT server URL must start with wss:// or ws://.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) {
      return { url: null, error: 'The MQTT server URL needs a host name.' };
    }
    return { url: trimmed };
  } catch {
    return { url: null, error: 'The MQTT server URL is not valid.' };
  }
}

export function normalizeLanBaseUrl(raw: string): {
  httpUrl: string | null;
  wsUrl: string | null;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { httpUrl: null, wsUrl: null, error: 'Enter your CAN Do device address on your local network.' };
  }
  let candidate = trimmed;
  if (!/^[a-z]+:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { httpUrl: null, wsUrl: null, error: 'The device URL must start with http:// or https://.' };
    }
    if (!parsed.hostname) {
      return { httpUrl: null, wsUrl: null, error: 'The URL needs a host name or IP address.' };
    }
    const basePath = parsed.pathname.replace(/\/+$/, '');
    const httpUrl = `${parsed.protocol}//${parsed.host}${basePath}`;
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${parsed.host}${basePath}/ws`;
    return { httpUrl, wsUrl };
  } catch {
    return { httpUrl: null, wsUrl: null, error: 'The device URL is not valid.' };
  }
}

export function isRemoteConfigReady(cfg: RemoteAccessSettings): boolean {
  if (!cfg.enabled) return false;
  if (cfg.mode === 'mqtt') {
    if (!cfg.deviceId.trim()) return false;
    return normalizeMqttWsUrl(cfg.mqttBrokerUrl).url !== null;
  }
  return normalizeLanBaseUrl(cfg.lanBaseUrl).httpUrl !== null;
}

/**
 * Minimal fallback catalog summary using canonical catalog entity IDs so Remote Mode
 * still renders primary controls on a fresh device before its first BLE catalog sync.
 */
export function buildFallbackRemoteCatalog(): CatalogSummaryEntity[] {
  return [
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.socPrimary,
      name: 'BMS Display SoC',
      category: 'Battery',
      domain: 'sensor',
      controllable: false,
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.socFallback,
      name: 'HV Battery SoC',
      category: 'Battery',
      domain: 'sensor',
      controllable: false,
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.vbatState,
      name: '12V Aux Battery',
      category: 'Battery',
      domain: 'sensor',
      controllable: false,
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.doorLocks,
      name: 'Door Locks',
      category: 'Doors & Security',
      domain: 'lock',
      controllable: true,
      options: ['Unlocked / Unlock', 'Locked / Lock'],
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateCmd,
      name: 'Remote Climate',
      category: 'Climate',
      domain: 'switch',
      controllable: true,
      options: ['Remote Climate On', 'Remote Climate Off'],
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateState,
      name: 'Remote Climate State',
      category: 'Climate',
      domain: 'sensor',
      controllable: false,
      options: ['Remote Climate Active', 'Remote Climate Off'],
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.chargePort,
      name: 'Charge Port Door',
      category: 'Charging',
      domain: 'cover',
      controllable: true,
      options: ['Opened / Open', 'Closed / Shut'],
    },
    {
      id: 'remote_charging_tmu',
      name: 'Remote Charging',
      category: 'Charging',
      domain: 'switch',
      controllable: true,
      options: ['Start Charging', 'Stop Charging'],
      rx_buses: ['i_can'],
      tx_buses: ['i_can'],
    },
    {
      id: 'ev_charge_cable_connected',
      name: 'EV Charging Cable Plugged In',
      category: 'Charging',
      domain: 'binary_sensor',
      controllable: false,
      options: ['Plugged In', 'Unplugged'],
      rx_buses: ['m_can'],
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd,
      name: 'Battery Preconditioning',
      category: 'Battery',
      domain: 'select',
      controllable: true,
      options: ['Persistent', 'Continuous', 'Single Cycle', 'Cancel / Off'],
    },
    {
      id: PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningState,
      name: 'Battery Preconditioning State',
      category: 'Battery',
      domain: 'sensor',
      controllable: false,
      options: [
        'Preconditioning Off / Idle',
        'Preconditioning Starting / Handshake',
        'Preconditioning Active / Heating Running',
      ],
    },
  ];
}
