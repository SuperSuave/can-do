/**
 * Remote MQTT-over-WebSockets (WSS) client for CAN Do.
 * Allows external/static hosts (e.g. GitHub Pages PWA) to subscribe to retained
 * vehicle entity states (`cando/<deviceId>/state/+`) and send commands
 * (`cando/<deviceId>/set/<entity>`) through a TLS MQTT broker without local LAN access.
 */

import mqtt, { type MqttClient } from 'mqtt';
import type { CanPortBusId } from '../types/catalog';
import { normalizeRemoteBuses, type RemoteBusesConfig } from '../types/settings';
import { isVehicleBusId } from '../utils/busTopology';
import { buildDeviceWiringSignature } from '../utils/systemStatus';

export const REMOTE_MQTT_STORAGE_KEY = 'cando_remote_mqtt_config';
const MQTT_BASE_TOPIC = 'cando';

export interface RemoteMqttConfig {
  wsUrl: string;
  deviceId: string;
  user: string;
  pass: string;
  autoConnect: boolean;
}

export interface RemoteMqttDeviceWiring {
  can0: CanPortBusId;
  can1: CanPortBusId;
  mitm_bridge_enabled?: boolean;
  remote_buses?: RemoteBusesConfig;
  signature: string;
}

export interface RemoteMqttSnapshot {
  brokerConnected: boolean;
  connecting: boolean;
  deviceOnline: boolean | null;
  lastError: string | null;
  wsUrl: string;
  deviceId: string;
  deviceWiring?: RemoteMqttDeviceWiring | null;
}

export const DEFAULT_REMOTE_MQTT_CONFIG: RemoteMqttConfig = {
  wsUrl: '',
  deviceId: '',
  user: '',
  pass: '',
  autoConnect: false,
};

export function normalizeRemoteDeviceId(raw: string): string {
  return (raw || '').trim().replace(/^\/+|\/+$/g, '');
}

export function normalizeRemoteMqttWsUrl(
  raw: string,
  pageProtocol?: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Broker WebSocket URL is required (e.g. wss://broker:8884/mqtt)' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid WebSocket URL format (expected wss://host:port/mqtt)' };
  }

  if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    return { ok: false, error: 'Broker URL must start with wss:// (or ws:// on local HTTP)' };
  }

  const effectiveProto =
    pageProtocol ?? (typeof window !== 'undefined' ? window.location.protocol : undefined);
  if (effectiveProto === 'https:' && parsed.protocol === 'ws:') {
    return {
      ok: false,
      error: 'HTTPS pages require a secure wss:// broker URL (browsers block ws://)',
    };
  }

  return { ok: true, url: parsed.toString() };
}

export type ParsedRemoteMqttTopic =
  | { kind: 'status' }
  | { kind: 'status_info' }
  | { kind: 'state'; entity: string };

export function parseRemoteMqttTopic(
  topic: string,
  deviceId: string
): ParsedRemoteMqttTopic | null {
  const cleanId = normalizeRemoteDeviceId(deviceId);
  if (!cleanId || !topic) return null;

  const prefix = `${MQTT_BASE_TOPIC}/${cleanId}/`;
  if (!topic.startsWith(prefix)) return null;

  const rest = topic.slice(prefix.length);
  if (rest === 'status') {
    return { kind: 'status' };
  }
  if (rest === 'status/info') {
    return { kind: 'status_info' };
  }
  if (rest.startsWith('state/')) {
    const entity = rest.slice('state/'.length);
    // Skip raw hex CAN frame topics (e.g. cando/<id>/state/0x1BB)
    if (!entity || entity.includes('/') || /^0x[0-9a-f]+$/i.test(entity)) {
      return null;
    }
    return { kind: 'state', entity };
  }
  return null;
}

export function parseRemoteMqttStatusInfo(payload: string): RemoteMqttDeviceWiring | null {
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const parseBus = (v: unknown): CanPortBusId | undefined => {
      if (typeof v !== 'string') return undefined;
      const norm = v.trim().toLowerCase();
      if (norm === 'none') return 'none';
      return isVehicleBusId(norm) ? norm : undefined;
    };
    const can0 = parseBus(parsed.can0);
    const can1 = parseBus(parsed.can1);
    if (!can0 || !can1) return null;
    const mitm_bridge_enabled =
      typeof parsed.mitm_bridge_enabled === 'boolean' ? parsed.mitm_bridge_enabled : undefined;
    const rawRemote =
      'remote_buses' in parsed &&
      parsed.remote_buses !== null &&
      typeof parsed.remote_buses === 'object' &&
      !Array.isArray(parsed.remote_buses)
        ? parsed.remote_buses
        : undefined;
    const remote_buses = rawRemote ? normalizeRemoteBuses(rawRemote) : undefined;
    return {
      can0,
      can1,
      ...(mitm_bridge_enabled !== undefined ? { mitm_bridge_enabled } : {}),
      ...(remote_buses !== undefined ? { remote_buses } : {}),
      signature: buildDeviceWiringSignature(can0, can1, mitm_bridge_enabled, remote_buses),
    };
  } catch {
    return null;
  }
}

export function buildRemoteCommandTopic(deviceId: string, entity: string): string {
  const cleanId = normalizeRemoteDeviceId(deviceId);
  const cleanEntity = (entity || '').trim().replace(/^\/+|\/+$/g, '');
  return `${MQTT_BASE_TOPIC}/${cleanId}/set/${cleanEntity}`;
}

export function loadRemoteMqttConfig(): RemoteMqttConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_REMOTE_MQTT_CONFIG };
    const raw = localStorage.getItem(REMOTE_MQTT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_REMOTE_MQTT_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      wsUrl: typeof parsed?.wsUrl === 'string' ? parsed.wsUrl : '',
      deviceId: typeof parsed?.deviceId === 'string' ? parsed.deviceId : '',
      user: typeof parsed?.user === 'string' ? parsed.user : '',
      pass: typeof parsed?.pass === 'string' ? parsed.pass : '',
      autoConnect: Boolean(parsed?.autoConnect),
    };
  } catch {
    return { ...DEFAULT_REMOTE_MQTT_CONFIG };
  }
}

export function saveRemoteMqttConfig(patch: Partial<RemoteMqttConfig>): RemoteMqttConfig {
  const next: RemoteMqttConfig = {
    ...loadRemoteMqttConfig(),
    ...patch,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(REMOTE_MQTT_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return next;
}

type StatusListener = (snap: RemoteMqttSnapshot) => void;
type EntityStateListener = (entity: string, state: string) => void;

class RemoteMqttService {
  private client: MqttClient | null = null;
  private config: RemoteMqttConfig = loadRemoteMqttConfig();
  private snapshot: RemoteMqttSnapshot = {
    brokerConnected: false,
    connecting: false,
    deviceOnline: null,
    lastError: null,
    wsUrl: this.config.wsUrl,
    deviceId: this.config.deviceId,
    deviceWiring: null,
  };
  private stateCache: Map<string, string> = new Map();
  private statusListeners: Set<StatusListener> = new Set();
  private stateListeners: Set<EntityStateListener> = new Set();
  private autoConnectAttempted = false;

  public getConfig(): RemoteMqttConfig {
    return { ...this.config };
  }

  public getSnapshot(): RemoteMqttSnapshot {
    return { ...this.snapshot };
  }

  public isBrokerConnected(): boolean {
    return this.snapshot.brokerConnected;
  }

  public getCachedStates(): Array<{ entity: string; state: string }> {
    const out: Array<{ entity: string; state: string }> = [];
    this.stateCache.forEach((state, entity) => {
      out.push({ entity, state });
    });
    return out;
  }

  public ensureAutoConnect(): void {
    if (this.autoConnectAttempted) return;
    this.autoConnectAttempted = true;
    const saved = loadRemoteMqttConfig();
    this.config = saved;
    if (saved.autoConnect && saved.wsUrl.trim() && saved.deviceId.trim()) {
      this.connect(saved);
    }
  }

  public connect(override?: Partial<RemoteMqttConfig>): { ok: boolean; error?: string } {
    const nextCfg = saveRemoteMqttConfig({
      ...override,
      autoConnect: override?.autoConnect ?? true,
    });
    this.config = nextCfg;

    const cleanId = normalizeRemoteDeviceId(nextCfg.deviceId);
    if (!cleanId) {
      const err = 'Device ID is required (e.g. can-do-9560)';
      this.updateSnapshot({
        brokerConnected: false,
        connecting: false,
        deviceOnline: null,
        lastError: err,
        wsUrl: nextCfg.wsUrl,
        deviceId: '',
      });
      return { ok: false, error: err };
    }

    const urlRes = normalizeRemoteMqttWsUrl(nextCfg.wsUrl);
    if ('error' in urlRes) {
      this.updateSnapshot({
        brokerConnected: false,
        connecting: false,
        deviceOnline: null,
        lastError: urlRes.error,
        wsUrl: nextCfg.wsUrl,
        deviceId: cleanId,
      });
      return { ok: false, error: urlRes.error };
    }

    this.teardownClient();
    this.stateCache.clear();
    this.updateSnapshot({
      brokerConnected: false,
      connecting: true,
      deviceOnline: null,
      lastError: null,
      wsUrl: urlRes.url,
      deviceId: cleanId,
      deviceWiring: null,
    });

    try {
      const client = mqtt.connect(urlRes.url, {
        username: nextCfg.user || undefined,
        password: nextCfg.pass || undefined,
        connectTimeout: 8000,
        reconnectPeriod: 5000,
      });
      this.client = client;

      client.on('connect', () => {
        if (this.client !== client) return;
        this.updateSnapshot({
          brokerConnected: true,
          connecting: false,
          lastError: null,
        });
        const statusTopic = `${MQTT_BASE_TOPIC}/${cleanId}/status`;
        const statusInfoTopic = `${MQTT_BASE_TOPIC}/${cleanId}/status/info`;
        const stateTopic = `${MQTT_BASE_TOPIC}/${cleanId}/state/+`;
        client.subscribe([statusTopic, statusInfoTopic, stateTopic], { qos: 0 }, (err) => {
          if (err && this.client === client) {
            this.updateSnapshot({ lastError: `Subscribe failed: ${err.message}` });
          }
        });
      });

      client.on('reconnect', () => {
        if (this.client !== client) return;
        this.updateSnapshot({ brokerConnected: false, connecting: true });
      });

      client.on('close', () => {
        if (this.client !== client) return;
        this.updateSnapshot({ brokerConnected: false, connecting: false });
      });

      client.on('error', (err) => {
        if (this.client !== client) return;
        this.updateSnapshot({
          brokerConnected: false,
          connecting: false,
          lastError: err?.message || 'MQTT connection error',
        });
      });

      client.on('message', (topic, payloadBuf) => {
        if (this.client !== client) return;
        const parsed = parseRemoteMqttTopic(topic, cleanId);
        if (!parsed) return;
        const payload = payloadBuf.toString().trim();

        if (parsed.kind === 'status') {
          const online = payload.toLowerCase() === 'online';
          this.updateSnapshot({ deviceOnline: online });
        } else if (parsed.kind === 'status_info') {
          const wiring = parseRemoteMqttStatusInfo(payload);
          if (wiring) {
            this.updateSnapshot({ deviceWiring: wiring });
          }
        } else if (parsed.kind === 'state') {
          this.stateCache.set(parsed.entity, payload);
          this.stateListeners.forEach((cb) => {
            try {
              cb(parsed.entity, payload);
            } catch {
              // Isolate subscriber errors
            }
          });
        }
      });

      return { ok: true };
    } catch (err: any) {
      const msg = err?.message || 'Failed to initialize MQTT client';
      this.updateSnapshot({
        brokerConnected: false,
        connecting: false,
        deviceOnline: null,
        lastError: msg,
      });
      return { ok: false, error: msg };
    }
  }

  public disconnect(disableAutoConnect = true): void {
    if (disableAutoConnect) {
      this.config = saveRemoteMqttConfig({ autoConnect: false });
    }
    this.teardownClient();
    this.stateCache.clear();
    this.updateSnapshot({
      brokerConnected: false,
      connecting: false,
      deviceOnline: null,
      lastError: null,
      deviceWiring: null,
    });
  }

  public publishEntityCommand(entity: string, command: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.snapshot.brokerConnected) {
        reject(new Error('Remote MQTT broker is not connected'));
        return;
      }
      const cleanId = normalizeRemoteDeviceId(this.snapshot.deviceId);
      if (!cleanId) {
        reject(new Error('Remote MQTT device ID is missing'));
        return;
      }
      const topic = buildRemoteCommandTopic(cleanId, entity);
      this.client.publish(topic, command, { qos: 0, retain: false }, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  public onStatusChange(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    cb(this.getSnapshot());
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  public onEntityState(cb: EntityStateListener): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  private teardownClient(): void {
    if (this.client) {
      const prev = this.client;
      this.client = null;
      try {
        prev.removeAllListeners();
        prev.end(true);
      } catch {
        // Ignore teardown errors
      }
    }
  }

  private updateSnapshot(patch: Partial<RemoteMqttSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    const snap = this.getSnapshot();
    this.statusListeners.forEach((cb) => {
      try {
        cb(snap);
      } catch {
        // Isolate subscriber errors
      }
    });
  }
}

export const remoteMqtt = new RemoteMqttService();
