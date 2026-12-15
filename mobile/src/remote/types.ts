import type { CatalogSummaryEntity } from '../ble/protocol';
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
  ip: string;
  mdns: string;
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
  getStates(): Record<string, string>;
  getDeviceMeta(): RemoteDeviceMeta | null;
  onStateUpdate(cb: RemoteStateListener): () => void;
  onStatusChange(cb: RemoteStatusListener): () => void;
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
    esp32Hint: 'ESP32 uses mqtts://<cluster>.s1.eu.hivemq.cloud:8883',
  },
  {
    id: 'emqx',
    label: 'EMQX Cloud',
    url: 'wss://<broker>.emqxsl.com:8084/mqtt',
    esp32Hint: 'ESP32 uses mqtts://<broker>.emqxsl.com:8883',
  },
  {
    id: 'mosquitto',
    label: 'Self-Hosted WS',
    url: 'ws://<lan-or-tailscale-ip>:9001',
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
    return { url: null, error: 'Enter a WebSocket MQTT broker URL (wss:// or ws://).' };
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('mqtts://') || lower.startsWith('ssl://') || lower.startsWith('tls://')) {
    const hostPart = trimmed.replace(/^[a-z]+:\/\//i, '').replace(/:\d+.*$/, '');
    return {
      url: null,
      error: 'Mobile WebViews require WebSocket MQTT (wss://), not raw TCP mqtts://.',
      hint: hostPart
        ? `Keep mqtts://${hostPart}:8883 on the ESP32, and use wss://${hostPart}:8884/mqtt here.`
        : 'Keep mqtts://...:8883 on the ESP32, and use the broker WebSocket port (wss://...:8884/mqtt) here.',
    };
  }
  if (lower.startsWith('mqtt://') || lower.startsWith('tcp://')) {
    const hostPart = trimmed.replace(/^[a-z]+:\/\//i, '').replace(/:\d+.*$/, '');
    return {
      url: null,
      error: 'Mobile WebViews require WebSocket MQTT (ws:// or wss://), not raw TCP mqtt://.',
      hint: hostPart
        ? `Keep mqtt://${hostPart}:1883 on the ESP32, and use ws://${hostPart}:9001 here.`
        : 'Keep mqtt://...:1883 on the ESP32, and use your broker WebSocket port (e.g., ws://...:9001) here.',
    };
  }
  if (!lower.startsWith('ws://') && !lower.startsWith('wss://')) {
    return { url: null, error: 'Broker URL must start with wss:// or ws://.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) {
      return { url: null, error: 'Broker URL is missing a hostname.' };
    }
    return { url: trimmed };
  } catch {
    return { url: null, error: 'Invalid broker URL format.' };
  }
}

export function normalizeLanBaseUrl(raw: string): {
  httpUrl: string | null;
  wsUrl: string | null;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { httpUrl: null, wsUrl: null, error: 'Enter your ESP32 LAN IP, .local host, or Tailscale URL.' };
  }
  let candidate = trimmed;
  if (!/^[a-z]+:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { httpUrl: null, wsUrl: null, error: 'LAN / Tailscale URL must use http:// or https://.' };
    }
    if (!parsed.hostname) {
      return { httpUrl: null, wsUrl: null, error: 'URL is missing a hostname or IP address.' };
    }
    const basePath = parsed.pathname.replace(/\/+$/, '');
    const httpUrl = `${parsed.protocol}//${parsed.host}${basePath}`;
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${parsed.host}${basePath}/ws`;
    return { httpUrl, wsUrl };
  } catch {
    return { httpUrl: null, wsUrl: null, error: 'Invalid LAN / Tailscale URL.' };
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
