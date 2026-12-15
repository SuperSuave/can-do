import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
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
    return {
      deviceId: this.deviceId,
      fw: 'MQTT',
      catVer: '',
      vbat: 0,
      ip: '',
      mdns: '',
    };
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
        client.subscribe([stateFilter, statusTopic], { qos: 0 }, (err?: Error | null) => {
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
        if (topic === statusTopic) {
          this.isDeviceOnline = text.trim().toLowerCase() === 'online';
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
}
