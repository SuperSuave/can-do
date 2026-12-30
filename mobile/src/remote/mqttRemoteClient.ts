import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import { normalizeRemoteBuses } from '@frontend/types/settings';
import {
  buildPhoneLocationRestPayload,
  isValidPhoneLocationFix,
  type PhoneLocationFix,
} from '../ble/parkedLocation';
import {
  normalizeMqttWsUrl,
  type RemoteConnectionStatus,
  type RemoteDeviceMeta,
  type RemoteStateListener,
  type RemoteStatusListener,
  type RemoteTransportClient,
} from './types';

export interface MqttLikeClient {
  connected?: boolean;
  on(event: string, listener: (...args: any[]) => void): this;
  once(event: string, listener: (...args: any[]) => void): this;
  removeAllListeners?(): this;
  subscribe(
    topic: string | string[],
    opts?: { qos?: 0 | 1 | 2 },
    cb?: (err?: Error | null) => void
  ): unknown;
  publish(
    topic: string,
    message: string,
    opts?: { qos?: 0 | 1 | 2; retain?: boolean },
    cb?: (err?: Error | null) => void
  ): unknown;
  end(force?: boolean, opts?: Record<string, unknown>, cb?: () => void): unknown;
}

export type MqttConnectFn = (url: string, opts: IClientOptions) => MqttLikeClient;

export interface MqttRemoteClientOptions {
  brokerUrl: string;
  deviceId: string;
  username?: string;
  password?: string;
  topicPrefix?: string;
  connectTimeoutMs?: number;
  connectFn?: MqttConnectFn;
}

export class MqttRemoteClient implements RemoteTransportClient {
  readonly mode = 'mqtt' as const;
  readonly label = 'MQTT';

  private readonly brokerUrl: string;
  private readonly deviceId: string;
  private readonly username: string;
  private readonly password: string;
  private readonly prefix: string;
  private readonly connectTimeoutMs: number;
  private readonly connectFn: MqttConnectFn;

  private client: MqttLikeClient | null = null;
  private isConnected = false;
  private isDeviceOnline = false;
  private isConnecting = false;
  private lastError: string | null = null;

  private entityStates: Record<string, string> = {};
  private stateListeners = new Set<RemoteStateListener>();
  private statusListeners = new Set<RemoteStatusListener>();
  private metaListeners = new Set<(meta: RemoteDeviceMeta) => void>();
  private meta: RemoteDeviceMeta | null = null;

  constructor(opts: MqttRemoteClientOptions) {
    this.brokerUrl = opts.brokerUrl.trim();
    this.deviceId = opts.deviceId.trim();
    this.username = (opts.username ?? '').trim();
    this.password = opts.password ?? '';
    const cleanedPrefix = (opts.topicPrefix ?? 'cando').trim().replace(/^\/+|\/+$/g, '');
    this.prefix = cleanedPrefix || 'cando';
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 8_000;
    this.connectFn = opts.connectFn ?? ((url, options) => mqtt.connect(url, options) as unknown as MqttClient);
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get deviceOnline(): boolean {
    return this.isDeviceOnline;
  }

  getStates(): Record<string, string> {
    return { ...this.entityStates };
  }

  getDeviceMeta(): RemoteDeviceMeta | null {
    if (!this.deviceId) return null;
    if (this.meta) return { ...this.meta };
    return {
      deviceId: this.deviceId,
      fw: 'MQTT',
      catVer: '',
      vbat: 0,
      ip: '',
      mdns: '',
    };
  }

  private emitMeta(): void {
    const meta = this.getDeviceMeta();
    if (!meta) return;
    for (const cb of this.metaListeners) {
      try {
        cb({ ...meta });
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  /** Merges firmware / CAN wiring / battery fields from status JSON into device metadata. */
  private applyMetaPatch(patch: Record<string, unknown>): void {
    const pickBus = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim() ? value.trim() : undefined;
    const can0 = pickBus(patch.can0);
    const can1 = pickBus(patch.can1);
    const mitmBridgeEnabled =
      typeof patch.mitm_bridge_enabled === 'boolean' ? patch.mitm_bridge_enabled : undefined;
    const rawRemoteBuses =
      'remote_buses' in patch &&
      patch.remote_buses !== null &&
      typeof patch.remote_buses === 'object' &&
      !Array.isArray(patch.remote_buses)
        ? patch.remote_buses
        : undefined;
    const remoteBuses = rawRemoteBuses ? normalizeRemoteBuses(rawRemoteBuses) : undefined;
    const fw =
      (typeof patch.fw === 'string' && patch.fw.trim()) ||
      (typeof patch.firmware === 'string' && patch.firmware.trim()) ||
      undefined;
    const catVerRaw =
      (typeof patch.cat_ver === 'string' && patch.cat_ver.trim()) ||
      (typeof patch.catVer === 'string' && patch.catVer.trim()) ||
      undefined;
    const vbatRaw = patch.vbat ?? patch.vbat_volts;
    const vbat = typeof vbatRaw === 'number' && Number.isFinite(vbatRaw) ? vbatRaw : undefined;
    const min12vGateEnabled =
      typeof patch.min_12v_gate_enabled === 'boolean' ? patch.min_12v_gate_enabled : undefined;
    const min12vGateVoltage =
      typeof patch.min_12v_gate_voltage === 'number' && Number.isFinite(patch.min_12v_gate_voltage)
        ? patch.min_12v_gate_voltage
        : undefined;
    const lowVbatCutoffVolts =
      typeof patch.low_vbat_cutoff_volts === 'number' && Number.isFinite(patch.low_vbat_cutoff_volts)
        ? patch.low_vbat_cutoff_volts
        : undefined;
    const deviceIdRaw = typeof patch.device_id === 'string' && patch.device_id.trim() ? patch.device_id.trim() : undefined;

    const base: RemoteDeviceMeta = this.meta ?? {
      deviceId: this.deviceId,
      fw: 'MQTT',
      catVer: '',
      vbat: 0,
      ip: '',
      mdns: '',
    };
    const next: RemoteDeviceMeta = {
      ...base,
      ...(deviceIdRaw ? { deviceId: deviceIdRaw } : {}),
      ...(fw ? { fw } : {}),
      ...(catVerRaw ? { catVer: catVerRaw } : {}),
      ...(vbat !== undefined ? { vbat } : {}),
      ...(min12vGateEnabled !== undefined ? { min_12v_gate_enabled: min12vGateEnabled } : {}),
      ...(min12vGateVoltage !== undefined ? { min_12v_gate_voltage: min12vGateVoltage } : {}),
      ...(lowVbatCutoffVolts !== undefined ? { low_vbat_cutoff_volts: lowVbatCutoffVolts } : {}),
      ...(can0 ? { can0 } : {}),
      ...(can1 ? { can1 } : {}),
      ...(mitmBridgeEnabled !== undefined ? { mitm_bridge_enabled: mitmBridgeEnabled } : {}),
      ...(remoteBuses !== undefined ? { remote_buses: remoteBuses } : {}),
    };
    this.meta = next;
    this.emitMeta();
  }

  private emitStatus(): void {
    const snap: RemoteConnectionStatus = {
      connected: this.isConnected,
      deviceOnline: this.isDeviceOnline,
      connecting: this.isConnecting,
      error: this.lastError,
      label: this.label,
      mode: this.mode,
    };
    for (const cb of this.statusListeners) {
      try {
        cb(snap);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  async connect(): Promise<void> {
    const norm = normalizeMqttWsUrl(this.brokerUrl);
    if (!norm.url) {
      throw new Error(norm.hint ? `${norm.error} ${norm.hint}` : norm.error || 'Invalid MQTT URL');
    }
    if (!this.deviceId) {
      throw new Error('Target CAN Do Device ID is required for MQTT remote control.');
    }

    await this.disconnect();
    this.isConnecting = true;
    this.lastError = null;
    this.emitStatus();

    const stateFilter = `${this.prefix}/${this.deviceId}/state/+`;
    const statusTopic = `${this.prefix}/${this.deviceId}/status`;
    const infoTopic = `${this.prefix}/${this.deviceId}/status/info`;
    const statePrefix = `${this.prefix}/${this.deviceId}/state/`;

    const clientId = `cando_mobile_${Math.random().toString(16).slice(2, 10)}`;
    const connectOpts: IClientOptions = {
      clientId,
      clean: true,
      reconnectPeriod: 4_000,
      connectTimeout: this.connectTimeoutMs,
      keepalive: 30,
      ...(this.username ? { username: this.username } : {}),
      ...(this.password ? { password: this.password } : {}),
    };

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.isConnecting = false;
        this.lastError = 'Timed out connecting to MQTT broker';
        this.emitStatus();
        void this.disconnect();
        reject(new Error(this.lastError));
      }, this.connectTimeoutMs + 1_000);

      const client = this.connectFn(norm.url!, connectOpts);
      this.client = client;

      client.on('connect', () => {
        this.isConnected = true;
        this.isConnecting = false;
        this.lastError = null;
        client.subscribe([stateFilter, statusTopic, infoTopic], { qos: 0 }, (err?: Error | null) => {
          if (err && !settled) {
            settled = true;
            clearTimeout(timer);
            this.lastError = `MQTT subscribe failed: ${err.message}`;
            this.emitStatus();
            reject(err);
            return;
          }
          this.emitStatus();
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        });
      });

      client.on('message', (topic: string, payload: Uint8Array | string) => {
        const text = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
        if (topic === infoTopic) {
          try {
            const info = JSON.parse(text) as Record<string, unknown>;
            this.applyMetaPatch(info);
          } catch {
            // Ignore malformed status info payloads
          }
          return;
        }
        if (topic === statusTopic) {
          const trimmed = text.trim();
          if (trimmed.startsWith('{')) {
            try {
              const parsed = JSON.parse(trimmed) as Record<string, unknown>;
              if (typeof parsed.online === 'boolean') {
                this.isDeviceOnline = parsed.online;
              } else if (typeof parsed.state === 'string') {
                this.isDeviceOnline = parsed.state.toLowerCase() === 'online';
              } else if (typeof parsed.status === 'string') {
                this.isDeviceOnline = parsed.status.toLowerCase() === 'online';
              }
              this.applyMetaPatch(parsed);
              this.emitStatus();
              return;
            } catch {
              // Fall through to plain text handling
            }
          }
          this.isDeviceOnline = trimmed.toLowerCase() === 'online';
          this.emitStatus();
          return;
        }
        if (topic.startsWith(statePrefix)) {
          const entityId = topic.slice(statePrefix.length);
          if (!entityId) return;
          this.entityStates = { ...this.entityStates, [entityId]: text };
          for (const cb of this.stateListeners) {
            try {
              cb(entityId, text, { ...this.entityStates });
            } catch {
              // Ignore listener errors
            }
          }
        }
      });

      client.on('offline', () => {
        this.isConnected = false;
        this.emitStatus();
      });

      client.on('close', () => {
        this.isConnected = false;
        this.emitStatus();
      });

      client.on('error', (err: Error) => {
        this.lastError = err?.message || 'MQTT connection error';
        this.emitStatus();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.isConnecting = false;
          void this.disconnect();
          reject(new Error(this.lastError));
        }
      });
    });
  }

  async disconnect(): Promise<void> {
    const active = this.client;
    this.client = null;
    this.isConnected = false;
    this.isConnecting = false;
    this.isDeviceOnline = false;
    this.meta = null;
    if (active) {
      try {
        active.removeAllListeners?.();
        active.end(true);
      } catch {
        // Ignore teardown errors
      }
    }
    this.emitStatus();
  }

  async refreshStates(): Promise<Record<string, string>> {
    // MQTT retained messages hydrate automatically on subscribe; return latest snapshot.
    return { ...this.entityStates };
  }

  async sendCommand(entity: string, command: string): Promise<boolean> {
    if (!this.client || !this.isConnected || !entity.trim()) {
      return false;
    }
    const topic = `${this.prefix}/${this.deviceId}/set/${entity.trim()}`;
    return new Promise<boolean>((resolve) => {
      try {
        this.client!.publish(topic, command, { qos: 0, retain: false }, (err?: Error | null) => {
          resolve(!err);
        });
      } catch {
        resolve(false);
      }
    });
  }

  async sendLocation(fix: PhoneLocationFix): Promise<boolean> {
    if (!this.client || !this.isConnected || !isValidPhoneLocationFix(fix)) {
      return false;
    }
    const topic = `${this.prefix}/${this.deviceId}/set/phone_location`;
    const payload = JSON.stringify(buildPhoneLocationRestPayload(fix));
    return new Promise<boolean>((resolve) => {
      try {
        this.client!.publish(topic, payload, { qos: 0, retain: false }, (err?: Error | null) => {
          resolve(!err);
        });
      } catch {
        resolve(false);
      }
    });
  }

  onStateUpdate(cb: RemoteStateListener): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  onStatusChange(cb: RemoteStatusListener): () => void {
    this.statusListeners.add(cb);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  onDeviceMetaChange(cb: (meta: RemoteDeviceMeta) => void): () => void {
    this.metaListeners.add(cb);
    return () => {
      this.metaListeners.delete(cb);
    };
  }
}
