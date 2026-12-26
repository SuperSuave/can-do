import React, { useEffect, useRef, useState } from 'react';
import { Cable, X } from 'lucide-react';
import type { CanTopologyConfig } from '../../types/settings';
import { describeRelayHw, relayControl, type DiscoveredRelay } from '../../services/relayStore';
import { RelayPairDialog } from './RelayPairDialog';
import { useRelays, useRelayScanRevision } from './useRelays';

export interface RelayDiscoveryPromptProps {
  topology: CanTopologyConfig;
  onChangeTopology: (next: CanTopologyConfig) => void;
}

/**
 * Global, non-intrusive "New CAN Do relay detected" toast (docs/relay_architecture.md §2.4).
 * The device never pairs on its own: the user must press "Pair & Assign Bus".
 * Persistent (popover="manual") so it stays until the user pairs or ignores the relay.
 */
export const RelayDiscoveryPrompt: React.FC<RelayDiscoveryPromptProps> = ({ topology, onChangeTopology }) => {
  const snapshot = useRelays();
  const scanRevision = useRelayScanRevision();
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [pairTarget, setPairTarget] = useState<DiscoveredRelay | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const announcedRef = useRef<string>('');

  useEffect(() => {
    if (scanRevision > 0) {
      setDismissed(new Set());
      announcedRef.current = '';
    }
  }, [scanRevision]);

  const candidates = (snapshot?.discovered_relays ?? []).filter(d => !dismissed.has(d.relay_id));
  const current = pairTarget ? null : candidates[0] ?? null; // No toast behind an open modal
  const currentId = current?.relay_id ?? null;

  // Promote the toast to the top layer. Feature-detect so browsers without Popover still see it inline.
  useEffect(() => {
    const el = toastRef.current;
    if (!el || !currentId) return;
    if (typeof el.showPopover === 'function' && !el.matches(':popover-open')) {
      try {
        el.showPopover();
      } catch {
        /* already open */
      }
    }
    return () => {
      if (typeof el.hidePopover === 'function' && el.matches(':popover-open')) {
        try {
          el.hidePopover();
        } catch {
          /* already hidden */
        }
      }
    };
  }, [currentId]);

  // Announce new relays to assistive tech once per relay.
  useEffect(() => {
    if (!current || announcedRef.current === current.relay_id) return;
    announcedRef.current = current.relay_id;
    const text = `New CAN Do relay detected: ${current.name}. Actions available.`;
    const ariaNotify = (document as Document & { ariaNotify?: (msg: string) => void }).ariaNotify;
    if (typeof ariaNotify === 'function') {
      ariaNotify.call(document, text);
    } else if (liveRef.current) {
      liveRef.current.textContent = text;
    }
  }, [current]);

  const ignore = (relay: DiscoveredRelay) => {
    setDismissed(prev => new Set(prev).add(relay.relay_id));
    void relayControl({ action: 'dismiss', relay_id: relay.relay_id });
  };

  return (
    <div role="region" aria-label="Notifications">
      <div ref={liveRef} aria-live="polite" className="sr-only" />
      {current && (
        <div
          ref={toastRef}
          popover="manual"
          className="m-0 inset-auto bottom-4 right-4 w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface p-3 text-foreground shadow-lg"
        >
          <div className="flex items-start gap-3">
            <Cable className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-xs">
                <strong className="font-semibold">New CAN Do relay detected:</strong>{' '}
                <span className="font-mono">{current.name}</span>
                <span className="block text-muted">
                  {describeRelayHw(current.hw_type, current.ports, current.fd_mask)} · {current.rssi} dBm
                  {current.button_pressed ? ' · button pressed' : ''}
                </span>
                {candidates.length > 1 && (
                  <span className="block text-muted">+{candidates.length - 1} more nearby</span>
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setPairTarget(current)}
                  className="px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-medium"
                >
                  Pair &amp; Assign Bus
                </button>
                <button
                  type="button"
                  onClick={() => ignore(current)}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium"
                >
                  Ignore
                </button>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close notification"
              onClick={() => setDismissed(prev => new Set(prev).add(current.relay_id))}
              className="shrink-0 rounded-md p-1 text-muted hover:text-foreground"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <RelayPairDialog
        relay={pairTarget}
        topology={topology}
        onChangeTopology={onChangeTopology}
        onClose={() => setPairTarget(null)}
      />
    </div>
  );
};
