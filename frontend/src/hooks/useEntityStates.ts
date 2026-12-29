/**
 * Shared live entity state store for the Catalog UI.
 *
 * One store feeds all cards and modals:
 *  - loads the initial snapshot from `GET /api/states` on first use,
 *  - applies `{type:"state"}` messages from the singleton `deviceWs` socket,
 *  - falls back to remote MQTT entity states when the broker is connected.
 *
 * Incoming updates are buffered and flushed at most every
 * `LIVE_STATE_FLUSH_INTERVAL_MS` ms (render throttling). Updates are not
 * flushed while the document is hidden; the pending buffer flushes when the
 * tab becomes visible again.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { deviceWs } from '../services/deviceWs';
import { remoteMqtt } from '../services/remoteMqtt';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';

export const LIVE_STATE_FLUSH_INTERVAL_MS = 250;

type EntityListener = () => void;

export interface LiveEntityStateStoreOptions {
  flushIntervalMs?: number;
  fetchImpl?: typeof fetch;
  /** Start the network/WS/MQTT sources on first subscribe. Set false in tests. */
  startSources?: boolean;
  isHidden?: () => boolean;
}

export class LiveEntityStateStore {
  private readonly states = new Map<string, string>();
  private readonly pending = new Map<string, string>();
  private readonly listeners = new Map<string, Set<EntityListener>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private readonly flushIntervalMs: number;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly startSources: boolean;
  private readonly isHidden: () => boolean;
  private visibilityBound = false;

  constructor(options: LiveEntityStateStoreOptions = {}) {
    this.flushIntervalMs = options.flushIntervalMs ?? LIVE_STATE_FLUSH_INTERVAL_MS;
    this.fetchImpl = options.fetchImpl;
    this.startSources = options.startSources !== false;
    this.isHidden =
      options.isHidden ??
      (() => typeof document !== 'undefined' && document.hidden === true);
  }

  public getSnapshot(entityId: string): string | undefined {
    return this.states.get(entityId);
  }

  public subscribeEntity(entityId: string, listener: EntityListener): () => void {
    if (!entityId) return () => {};
    let set = this.listeners.get(entityId);
    if (!set) {
      set = new Set();
      this.listeners.set(entityId, set);
    }
    set.add(listener);
    this.start();
    return () => {
      const current = this.listeners.get(entityId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(entityId);
    };
  }

  /** Buffer a state update from any source. Applied on the next flush. */
  public ingest(entityId: string | null | undefined, state: string | null | undefined): void {
    const id = String(entityId || '').trim();
    if (!id || state === undefined || state === null) return;
    if (this.listeners.size === 0) return;
    const nextState = String(state);
    if (this.states.get(id) === nextState && !this.pending.has(id)) return;
    if (this.pending.get(id) === nextState) return;
    this.pending.set(id, nextState);
    this.scheduleFlush();
  }

  /** Apply all pending updates immediately. Also used by tests. */
  public flushNow(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush();
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    if (!this.startSources) return;

    deviceWs.subscribe(msg => {
      if (msg && msg.type === 'state') {
        const stateMsg = msg as { entity?: string; state?: string };
        this.ingest(stateMsg.entity, stateMsg.state);
      }
    });

    remoteMqtt.onEntityState((entity, state) => {
      this.ingest(entity, state);
    });

    if (typeof document !== 'undefined' && !this.visibilityBound) {
      this.visibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.scheduleFlush();
      });
    }

    void this.loadInitialStates();
  }

  private async loadInitialStates(): Promise<void> {
    try {
      const fetchFn = this.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
      if (!fetchFn) return;
      const host =
        typeof localStorage !== 'undefined' ? localStorage.getItem('cando_device_host') : null;
      const baseUrl = resolveDeviceBaseUrl(host);
      const res = await fetchFn(`${baseUrl}/api/states`);
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data)) return;
      data.forEach((item: { entity?: unknown; state?: unknown }) => {
        if (item && item.entity && item.state !== undefined && item.state !== null) {
          this.ingest(String(item.entity), String(item.state));
        }
      });
    } catch {
      // Device offline or standalone preview: WS/MQTT updates still apply.
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.pending.size === 0) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.flushIntervalMs);
  }

  private flush(): void {
    if (this.pending.size === 0) return;
    if (this.isHidden()) return; // Keep pending buffer; visibilitychange reschedules.
    const changed: string[] = [];
    for (const [entityId, state] of this.pending) {
      if (this.states.get(entityId) === state) continue;
      this.states.set(entityId, state);
      changed.push(entityId);
    }
    this.pending.clear();
    for (const entityId of changed) {
      const set = this.listeners.get(entityId);
      if (!set) continue;
      set.forEach(listener => {
        try {
          listener();
        } catch {
          // Isolate subscriber errors.
        }
      });
    }
  }
}

export const liveEntityStateStore = new LiveEntityStateStore();

/**
 * Subscribe to the live state of one catalog entity.
 * Pass `enabled = false` to skip subscribing (for example, skipped commands).
 */
export function useEntityState(entityId: string | undefined, enabled = true): string | undefined {
  const id = enabled ? entityId || '' : '';
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      id ? liveEntityStateStore.subscribeEntity(id, onStoreChange) : () => {},
    [id]
  );
  const getSnapshot = useCallback(
    () => (id ? liveEntityStateStore.getSnapshot(id) : undefined),
    [id]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
