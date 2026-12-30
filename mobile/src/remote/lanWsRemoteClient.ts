import { normalizeRemoteBuses } from '@frontend/types/settings';
import {
  buildPhoneLocationRestPayload,
  isValidPhoneLocationFix,
  type PhoneLocationFix,
} from '../ble/parkedLocation';
import {
  normalizeLanBaseUrl,
  type RemoteConnectionStatus,
  type RemoteDeviceMeta,
  type RemoteStateListener,
  type RemoteStatusListener,
  type RemoteTransportClient,
} from './types';

export interface WebSocketLike {
  readyState: number;
  onopen: ((ev?: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  close(): void;
}

export type WebSocketCtorLike = new (url: string) => WebSocketLike;

export interface LanWsRemoteClientOptions {
  baseUrl: string;
  fallbackDeviceId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  WebSocketCtor?: WebSocketCtorLike;
}

export class LanWsRemoteClient implements RemoteTransportClient {
  readonly mode = 'lan' as const;
  readonly label = 'Local Wi-Fi (LAN)';

  private readonly rawBaseUrl: string;
  private readonly fallbackDeviceId: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly WebSocketCtor: WebSocketCtorLike | null;

  private httpUrl = '';
  private wsUrl = '';
  private ws: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs = 2_000;
  private disposed = true;

  private isConnected = false;
  private isConnecting = false;
  private lastError: string | null = null;

  private meta: RemoteDeviceMeta | null = null;
  private entityStates: Record<string, string> = {};
  private stateListeners = new Set<RemoteStateListener>();
  private statusListeners = new Set<RemoteStatusListener>();
  private metaListeners = new Set<(meta: RemoteDeviceMeta) => void>();

  constructor(opts: LanWsRemoteClientOptions) {
    this.rawBaseUrl = opts.baseUrl.trim();
    this.fallbackDeviceId = (opts.fallbackDeviceId ?? '').trim();
    this.timeoutMs = opts.timeoutMs ?? 6_000;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.WebSocketCtor =
      opts.WebSocketCtor ??
      (typeof globalThis.WebSocket !== 'undefined'
        ? (globalThis.WebSocket as unknown as WebSocketCtorLike)
        : null);
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get deviceOnline(): boolean {
    return this.isConnected;
  }

  getStates(): Record<string, string> {
    return { ...this.entityStates };
  }

  getDeviceMeta(): RemoteDeviceMeta | null {
    return this.meta ? { ...this.meta } : null;
  }

  private emitMeta(): void {
    if (!this.meta) return;
    for (const cb of this.metaListeners) {
      try {
        cb({ ...this.meta });
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private emitStatus(): void {
    const snap: RemoteConnectionStatus = {
      connected: this.isConnected,
      deviceOnline: this.isConnected,
      connecting: this.isConnecting,
      error: this.lastError,
      label: this.label,
      mode: this.mode,
    };
    for (const cb of this.statusListeners) {
      try {
        cb(snap);
      } catch {
        // Ignore
      }
    }
  }

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async connect(): Promise<void> {
    const norm = normalizeLanBaseUrl(this.rawBaseUrl);
    if (!norm.httpUrl || !norm.wsUrl) {
      throw new Error(norm.error || 'Invalid Local Wi-Fi URL');
    }

    await this.disconnect();
    this.disposed = false;
    this.httpUrl = norm.httpUrl;
    this.wsUrl = norm.wsUrl;
    this.isConnecting = true;
    this.lastError = null;
    this.reconnectDelayMs = 2_000;
    this.emitStatus();

    try {
      const [statusData, statesData] = await Promise.all([
        this.fetchJson<Record<string, unknown>>(`${this.httpUrl}/api/system/status`).catch(() => null),
        this.fetchJson<Array<{ entity?: string; state?: string }>>(`${this.httpUrl}/api/states`),
      ]);

      const host = new URL(this.httpUrl).hostname;
      const readAssignedBus = (value: unknown): string | undefined => {
        if (!value || typeof value !== 'object') return undefined;
        const bus = (value as { assigned_bus?: unknown }).assigned_bus;
        return typeof bus === 'string' ? bus : undefined;
      };
      const can0 = readAssignedBus(statusData?.can0);
      const can1 = readAssignedBus(statusData?.can1);
      const mitmBridgeEnabled =
        typeof statusData?.mitm_bridge_enabled === 'boolean'
          ? statusData.mitm_bridge_enabled
          : undefined;
      const rawRemoteBuses =
        statusData?.relays && typeof statusData.relays === 'object'
          ? (statusData.relays as { remote_buses?: unknown }).remote_buses
          : undefined;
      const remoteBuses =
        rawRemoteBuses && typeof rawRemoteBuses === 'object' && !Array.isArray(rawRemoteBuses)
          ? normalizeRemoteBuses(rawRemoteBuses)
          : undefined;
      const readFiniteNumber = (value: unknown): number | undefined =>
        typeof value === 'number' && Number.isFinite(value) ? value : undefined;
      let min12vGateEnabled =
        typeof statusData?.min_12v_gate_enabled === 'boolean'
          ? statusData.min_12v_gate_enabled
          : undefined;
      let min12vGateVoltage = readFiniteNumber(statusData?.min_12v_gate_voltage);
      let lowVbatCutoffVolts = readFiniteNumber(statusData?.low_vbat_cutoff_volts);

      // Older firmware exposes low_vbat_cutoff_volts on /api/system/status but keeps
      // min_12v_gate_enabled and min_12v_gate_voltage exclusively in /api/preferences.
      if (min12vGateEnabled === undefined || min12vGateVoltage === undefined) {
        const prefsData = await this.fetchJson<Record<string, unknown>>(
          `${this.httpUrl}/api/preferences`
        ).catch(() => null);
        if (prefsData) {
          if (min12vGateEnabled === undefined && typeof prefsData.min_12v_gate_enabled === 'boolean') {
            min12vGateEnabled = prefsData.min_12v_gate_enabled;
          }
          if (min12vGateVoltage === undefined) {
            min12vGateVoltage = readFiniteNumber(prefsData.min_12v_gate_voltage);
          }
          if (lowVbatCutoffVolts === undefined) {
            lowVbatCutoffVolts = readFiniteNumber(prefsData.low_vbat_cutoff_volts);
          }
        }
      }

      this.meta = {
        deviceId:
          (typeof statusData?.device_id === 'string' && statusData.device_id) ||
          this.fallbackDeviceId ||
          host,
        fw: typeof statusData?.firmware_version === 'string' ? statusData.firmware_version : 'LAN',
        catVer: typeof statusData?.can_do_version === 'string' ? statusData.can_do_version : '',
        vbat: typeof statusData?.vbat_volts === 'number' ? statusData.vbat_volts : 0,
        ...(min12vGateEnabled !== undefined ? { min_12v_gate_enabled: min12vGateEnabled } : {}),
        ...(min12vGateVoltage !== undefined ? { min_12v_gate_voltage: min12vGateVoltage } : {}),
        ...(lowVbatCutoffVolts !== undefined ? { low_vbat_cutoff_volts: lowVbatCutoffVolts } : {}),
        ip: host,
        mdns: host.endsWith('.local') ? host : '',
        ...(can0 ? { can0 } : {}),
        ...(can1 ? { can1 } : {}),
        ...(mitmBridgeEnabled !== undefined ? { mitm_bridge_enabled: mitmBridgeEnabled } : {}),
        ...(remoteBuses !== undefined ? { remote_buses: remoteBuses } : {}),
      };
      this.emitMeta();

      const nextStates: Record<string, string> = {};
      if (Array.isArray(statesData)) {
        for (const item of statesData) {
          if (item && typeof item.entity === 'string' && typeof item.state === 'string') {
            nextStates[item.entity] = item.state;
          }
        }
      }
      this.entityStates = nextStates;
      this.isConnected = true;
      this.isConnecting = false;
      this.emitStatus();

      this.openWebSocket();
    } catch (err) {
      this.isConnected = false;
      this.isConnecting = false;
      this.lastError = err instanceof Error ? err.message : 'Failed to reach CAN Do over Local Wi-Fi';
      this.emitStatus();
      throw err instanceof Error ? err : new Error(this.lastError);
    }
  }

  private openWebSocket(): void {
    if (this.disposed || !this.WebSocketCtor || !this.wsUrl) return;
    try {
      const ws = new this.WebSocketCtor(this.wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.disposed) return;
        this.reconnectDelayMs = 2_000;
        this.isConnected = true;
        this.lastError = null;
        this.emitStatus();
      };

      ws.onmessage = (ev) => {
        if (this.disposed || typeof ev.data !== 'string') return;
        try {
          const msg = JSON.parse(ev.data) as { type?: string; entity?: string; state?: string };
          if (msg.type === 'state' && typeof msg.entity === 'string' && typeof msg.state === 'string') {
            this.entityStates = { ...this.entityStates, [msg.entity]: msg.state };
            for (const cb of this.stateListeners) {
              try {
                cb(msg.entity, msg.state, { ...this.entityStates });
              } catch {
                // Ignore
              }
            }
          }
        } catch {
          // Ignore non-JSON frames
        }
      };

      ws.onerror = () => {
        // onclose handles reconnect
      };

      ws.onclose = () => {
        if (this.disposed) return;
        this.ws = null;
        this.scheduleReconnect();
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(15_000, this.reconnectDelayMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openWebSocket();
    }, delay);
  }

  async disconnect(): Promise<void> {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.isConnected = false;
    this.isConnecting = false;
    this.emitStatus();
  }

  async refreshStates(): Promise<Record<string, string>> {
    if (!this.httpUrl) return { ...this.entityStates };
    const statesData = await this.fetchJson<Array<{ entity?: string; state?: string }>>(
      `${this.httpUrl}/api/states`
    );
    const nextStates: Record<string, string> = { ...this.entityStates };
    if (Array.isArray(statesData)) {
      for (const item of statesData) {
        if (item && typeof item.entity === 'string' && typeof item.state === 'string') {
          nextStates[item.entity] = item.state;
        }
      }
    }
    this.entityStates = nextStates;
    for (const [entity, state] of Object.entries(nextStates)) {
      for (const cb of this.stateListeners) {
        try {
          cb(entity, state, { ...nextStates });
        } catch {
          // Ignore
        }
      }
    }
    return { ...nextStates };
  }

  async sendCommand(entity: string, command: string): Promise<boolean> {
    if (!this.httpUrl || !entity.trim()) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.httpUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity: entity.trim(), command }),
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async sendLocation(fix: PhoneLocationFix): Promise<boolean> {
    if (!this.httpUrl || !isValidPhoneLocationFix(fix)) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.httpUrl}/api/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPhoneLocationRestPayload(fix)),
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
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
