/**
 * Shared store for the BLE relay state served by the device (`GET /api/relays`, `POST /api/relays/control`)
 * and pushed over the `/ws` events `relay_status` and `relay_discovered`.
 * See docs/relay_architecture.md §9.
 */

import { resolveDeviceBaseUrl } from '../utils/hostUtils';
import { deviceWs } from './deviceWs';

export interface RelayPortStatus {
  port: number;
  assigned_bus: string;
  state: string;
  tec: number;
  rec: number;
  bus_off: boolean;
  tx_ok?: number;
  tx_fail?: number;
}

export interface PairedRelay {
  relay_id: string;
  name: string;
  hw_type: string;
  fw_target?: string;
  state: 'ready' | 'connecting' | 'offline' | string;
  ports: number;
  fd_mask: number;
  rssi: number;
  vbat_volts: number;
  fw_version: string;
  ota_supported?: boolean;
  update_available?: boolean;
  last_status_age_ms: number;
  port_status: RelayPortStatus[];
}

export interface RelayOtaStatus {
  in_progress: boolean;
  relay_id: string;
  stage:
    | 'idle'
    | 'downloading'
    | 'validating'
    | 'transferring'
    | 'verifying'
    | 'rebooting'
    | 'complete'
    | 'error'
    | string;
  progress: number;
  bytes_sent: number;
  total_bytes: number;
  target_version: string;
  message: string;
  error: string;
}

export interface DiscoveredRelay {
  relay_id: string;
  name: string;
  hw_type: string;
  ports: number;
  fd_mask: number;
  rssi: number;
  button_pressed: boolean;
  last_seen_age_ms?: number;
}

export interface RelaysSnapshot {
  pairing_active: boolean;
  pairing_target_id: string;
  pairing_remaining_s: number;
  primary_version?: string;
  latest_relay_version?: string;
  ota?: RelayOtaStatus;
  paired_relays: PairedRelay[];
  discovered_relays: DiscoveredRelay[];
}

export type RelayControlAction =
  | 'pair'
  | 'cancel_pair'
  | 'unpair'
  | 'rename'
  | 'identify'
  | 'dismiss'
  | 'scan'
  | 'ota_cloud'
  | 'ota_abort';

export interface RelayControlRequest {
  action: RelayControlAction;
  relay_id?: string;
  name?: string;
  url?: string;
}

export interface RelayControlResult {
  ok: boolean;
  message?: string;
}

export const RELAY_HW_LABELS: Record<string, string> = {
  wican_obd_c3: 'WiCAN-OBD (C3)',
  wican_eb_s3: 'WiCAN-EB-S3',
  s3_devkit: 'S3 DevKit 2-CH',
  s3_devkit_2ch: 'S3 DevKit 2-CH',
  generic_c3: 'Generic C3',
  generic_s3: 'Generic S3',
};

export function describeRelayHw(hwType: string, ports: number, fdMask: number): string {
  const label = RELAY_HW_LABELS[hwType] ?? (hwType && hwType !== 'unknown' ? hwType : 'Relay');
  const fdPorts = [0, 1].filter(p => p < ports && (fdMask & (1 << p)) !== 0).length;
  const portText = `${ports}-Port ${fdPorts > 0 ? (fdPorts === ports ? 'CAN FD' : 'Classic + FD') : 'Classic'}`;
  return `${label} · ${portText}`;
}

export function relayPortSupportsFd(fdMask: number, port: number): boolean {
  return (fdMask & (1 << port)) !== 0;
}

function toArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function normalizeOtaStatus(raw: any): RelayOtaStatus | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  return {
    in_progress: Boolean(raw.in_progress),
    relay_id: typeof raw.relay_id === 'string' ? raw.relay_id : '',
    stage: typeof raw.stage === 'string' ? raw.stage : 'idle',
    progress: Math.max(0, Math.min(100, Number(raw.progress) || 0)),
    bytes_sent: Number(raw.bytes_sent) || 0,
    total_bytes: Number(raw.total_bytes) || 0,
    target_version: typeof raw.target_version === 'string' ? raw.target_version : '',
    message: typeof raw.message === 'string' ? raw.message : '',
    error: typeof raw.error === 'string' ? raw.error : '',
  };
}

export function normalizeRelaysSnapshot(raw: any): RelaysSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    pairing_active: Boolean(raw.pairing_active),
    pairing_target_id: typeof raw.pairing_target_id === 'string' ? raw.pairing_target_id : '',
    pairing_remaining_s: Number(raw.pairing_remaining_s) || 0,
    primary_version: typeof raw.primary_version === 'string' ? raw.primary_version : undefined,
    latest_relay_version: typeof raw.latest_relay_version === 'string' ? raw.latest_relay_version : undefined,
    ota: normalizeOtaStatus(raw.ota),
    paired_relays: toArray<PairedRelay>(raw.paired_relays).map(r => ({
      ...r,
      port_status: toArray<RelayPortStatus>((r as any).port_status),
    })),
    discovered_relays: toArray<DiscoveredRelay>(raw.discovered_relays),
  };
}

/** relay_id -> READY map used to show "<bus> relay offline" warnings. Null until first load. */
export function buildRelayReadyMap(snapshot: RelaysSnapshot | null): Record<string, boolean> | null {
  if (!snapshot) return null;
  const map: Record<string, boolean> = {};
  for (const r of snapshot.paired_relays) map[r.relay_id] = r.state === 'ready';
  return map;
}

function readyMapsEqual(a: Record<string, boolean> | null, b: Record<string, boolean> | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------
let snapshot: RelaysSnapshot | null = null;
let readyMap: Record<string, boolean> | null = null;
let scanRevision = 0;
const listeners = new Set<() => void>();
let unsubWs: (() => void) | null = null;
let unsubConn: (() => void) | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

function emit() {
  listeners.forEach(cb => {
    try {
      cb();
    } catch {
      /* ignore listener errors */
    }
  });
}

function setSnapshot(next: RelaysSnapshot | null) {
  snapshot = next;
  const nextReady = buildRelayReadyMap(next);
  if (!readyMapsEqual(readyMap, nextReady)) {
    readyMap = nextReady;
  }
  emit();
}

export function getRelaySnapshot(): RelaysSnapshot | null {
  return snapshot;
}

export function getRelayReadyMap(): Record<string, boolean> | null {
  return readyMap;
}

export function getRelayScanRevision(): number {
  return scanRevision;
}

function deviceBaseUrl(): string | null {
  try {
    const host = typeof localStorage !== 'undefined' ? localStorage.getItem('cando_device_host') : null;
    const base = resolveDeviceBaseUrl(host);
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && base.startsWith('http://')) {
      return null; // Mixed content is blocked by the browser
    }
    return base;
  } catch {
    return null;
  }
}

export async function refreshRelays(): Promise<RelaysSnapshot | null> {
  const base = deviceBaseUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/relays`, { cache: 'no-store' });
    if (!res.ok) return null;
    const next = normalizeRelaysSnapshot(await res.json().catch(() => null));
    if (next) setSnapshot(next);
    return next;
  } catch {
    return null;
  }
}

export async function relayControl(req: RelayControlRequest): Promise<RelayControlResult> {
  const base = deviceBaseUrl();
  if (!base) return { ok: false, message: 'Device is not reachable from this page' };
  try {
    const res = await fetch(`${base}/api/relays/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.status !== 'error' && req.action === 'scan') {
      scanRevision += 1;
      emit();
    }
    void refreshRelays();
    if (!res.ok || body?.status === 'error') {
      return { ok: false, message: body?.message || `Device returned ${res.status}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, message: e?.message || 'Request failed' };
  }
}

export async function uploadRelayOta(relayId: string, file: File): Promise<RelayControlResult> {
  const base = deviceBaseUrl();
  if (!base) return { ok: false, message: 'Device is not reachable from this page' };
  try {
    const res = await fetch(`${base}/api/relays/ota?relay_id=${encodeURIComponent(relayId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const body = await res.json().catch(() => null);
    void refreshRelays();
    if (!res.ok || body?.status === 'error') {
      return { ok: false, message: body?.message || `Device returned ${res.status}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, message: e?.message || 'Upload failed' };
  }
}

function syncPolling() {
  const shouldPoll =
    listeners.size > 0 && Boolean(snapshot?.pairing_active || snapshot?.ota?.in_progress);
  if (shouldPoll && !pollTimer) {
    pollTimer = setInterval(() => void refreshRelays(), 1500);
  } else if (!shouldPoll && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function start() {
  unsubWs = deviceWs.subscribe(msg => {
    if (msg.type === 'relay_status') {
      const next = normalizeRelaysSnapshot(msg);
      if (next) setSnapshot(next);
    } else if (msg.type === 'relay_discovered') {
      // Beacon info is partial; merge it immediately, then fetch the authoritative list.
      const base = snapshot ?? {
        pairing_active: false,
        pairing_target_id: '',
        pairing_remaining_s: 0,
        paired_relays: [],
        discovered_relays: [],
      };
      if (typeof msg.relay_id === 'string' && !base.discovered_relays.some(d => d.relay_id === msg.relay_id)) {
        setSnapshot({
          ...base,
          discovered_relays: [...base.discovered_relays, msg as unknown as DiscoveredRelay],
        });
      }
      void refreshRelays();
    }
  });
  unsubConn = deviceWs.onConnectionChange(connected => {
    if (connected) void refreshRelays();
  });
  listeners.add(syncPolling);
  void refreshRelays();
}

function stop() {
  listeners.delete(syncPolling);
  unsubWs?.();
  unsubConn?.();
  unsubWs = null;
  unsubConn = null;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Subscribe to store changes. The first subscriber starts the WS listener and initial fetch. */
export function subscribeRelays(cb: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(cb);
  if (wasEmpty) start();
  return () => {
    listeners.delete(cb);
    // Only the internal polling hook is left
    if (listeners.size === 1 && listeners.has(syncPolling)) stop();
  };
}
