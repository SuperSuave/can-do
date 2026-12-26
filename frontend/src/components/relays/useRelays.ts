import { useSyncExternalStore } from 'react';
import { getRelaySnapshot, subscribeRelays, type RelaysSnapshot } from '../../services/relayStore';

/** Live relay snapshot (REST + `/ws` relay_status / relay_discovered). Null until the first fetch succeeds. */
export function useRelays(): RelaysSnapshot | null {
  return useSyncExternalStore(subscribeRelays, getRelaySnapshot, () => null);
}
