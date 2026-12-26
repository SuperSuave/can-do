import { useSyncExternalStore } from 'react';
import {
  getRelayReadyMap,
  getRelayScanRevision,
  getRelaySnapshot,
  subscribeRelays,
  type RelaysSnapshot,
} from '../../services/relayStore';

/** Live relay snapshot (REST + `/ws` relay_status / relay_discovered). Null until the first fetch succeeds. */
export function useRelays(): RelaysSnapshot | null {
  return useSyncExternalStore(subscribeRelays, getRelaySnapshot, () => null);
}

/** Referentially stable relay_id -> READY map; only triggers re-render when a relay's ready state changes. */
export function useRelayReadyMap(): Record<string, boolean> | null {
  return useSyncExternalStore(subscribeRelays, getRelayReadyMap, () => null);
}

/** Increments whenever the user requests "Show ignored relays again" (`action: 'scan'`). */
export function useRelayScanRevision(): number {
  return useSyncExternalStore(subscribeRelays, getRelayScanRevision, () => 0);
}
