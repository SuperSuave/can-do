import React, { useEffect, useRef, useState } from 'react';
import type { VehicleBusId } from '../../types/catalog';
import type { CanTopologyConfig } from '../../types/settings';
import {
  describeRelayHw,
  relayControl,
  relayPortSupportsFd,
  type DiscoveredRelay,
} from '../../services/relayStore';
import { assignRelayPortBus, getRelayPortBusOptions } from '../../utils/relayBindings';
import { useRelays } from './useRelays';

export interface RelayPairDialogProps {
  /** Relay to pair; null keeps the dialog closed. */
  relay: DiscoveredRelay | null;
  topology: CanTopologyConfig;
  onChangeTopology: (next: CanTopologyConfig) => void;
  onClose: () => void;
}

type Phase = 'choose' | 'pairing' | 'paired' | 'error';

/**
 * Modal that pairs a discovered relay and (optionally) assigns each of its CAN ports to a vehicle bus.
 * Assignments are applied once the relay shows up as paired, so nothing is persisted for a failed pairing.
 */
export const RelayPairDialog: React.FC<RelayPairDialogProps> = ({
  relay,
  topology,
  onChangeTopology,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const snapshot = useRelays();
  const [phase, setPhase] = useState<Phase>('choose');
  const [message, setMessage] = useState('');
  const [assignments, setAssignments] = useState<Record<number, VehicleBusId | 'none'>>({});
  const priorPairedIds = useRef<Set<string>>(new Set());
  const sawPairingOpen = useRef(false);
  const relayId = relay?.relay_id ?? null;

  // Open / close the native modal in step with the `relay` prop.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (relay && !dialog.open) {
      setPhase('choose');
      setMessage('');
      setAssignments({});
      sawPairingOpen.current = false;
      dialog.showModal();
    } else if (!relay && dialog.open) {
      dialog.close();
    }
    // Only react to the relay being selected/cleared, not to every beacon refresh of the same relay
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relayId]);

  // Detect completion of pairing: a new paired relay whose id ends with the beacon's mac suffix.
  useEffect(() => {
    if (phase !== 'pairing' || !relay || !snapshot) return;
    const suffix = relay.relay_id.slice(-4);
    const fresh = snapshot.paired_relays.find(
      r => !priorPairedIds.current.has(r.relay_id) && r.relay_id.endsWith(suffix)
    );
    if (fresh) {
      let next = topology;
      for (const [portStr, bus] of Object.entries(assignments)) {
        if (bus && bus !== 'none') {
          next = assignRelayPortBus(next, fresh.relay_id, Number(portStr) as 0 | 1, bus);
        }
      }
      if (next !== topology) onChangeTopology(next);
      setPhase('paired');
      setMessage(`${fresh.name} paired.`);
      return;
    }
    if (snapshot.pairing_active) {
      sawPairingOpen.current = true;
    } else if (sawPairingOpen.current) {
      setPhase('error');
      setMessage('The pairing window closed before the relay connected. Power-cycle the relay and try again.');
    }
  }, [snapshot, phase, relay, assignments, topology, onChangeTopology]);

  const startPairing = async () => {
    if (!relay) return;
    priorPairedIds.current = new Set((snapshot?.paired_relays ?? []).map(r => r.relay_id));
    sawPairingOpen.current = false;
    setPhase('pairing');
    setMessage('');
    const res = await relayControl({ action: 'pair', relay_id: relay.relay_id });
    if (!res.ok) {
      setPhase('error');
      setMessage(res.message || 'Could not start pairing');
    }
  };

  const handleClose = () => {
    if (phase === 'pairing') void relayControl({ action: 'cancel_pair' });
    onClose();
  };

  const ports = relay ? Array.from({ length: relay.ports }, (_, i) => i) : [];
  const title = relay ? relay.name : 'CAN Do relay';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="relay-pair-title"
      onClose={handleClose}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-5 text-foreground shadow-xl overscroll-contain backdrop:bg-black/50 backdrop:overflow-hidden backdrop:overscroll-contain"
    >
      <h1 id="relay-pair-title" className="text-base font-semibold">
        Pair {title}
      </h1>
      {relay && (
        <p className="mt-1 text-xs text-muted">
          {describeRelayHw(relay.hw_type, relay.ports, relay.fd_mask)} · {relay.rssi} dBm
        </p>
      )}

      {relay && (phase === 'choose' || phase === 'pairing') && (
        <fieldset className="mt-4 space-y-3" disabled={phase === 'pairing'}>
          <legend className="text-xs font-medium text-muted">
            Which vehicle bus is each relay port wired to? (You can change this later.)
          </legend>
          {ports.map(port => {
            const options = getRelayPortBusOptions(topology, relayPortSupportsFd(relay.fd_mask, port));
            const id = `relay-pair-port-${port}`;
            return (
              <div key={port} className="space-y-1">
                <label htmlFor={id} className="block text-[11px] font-medium text-muted">
                  Port {port} {relayPortSupportsFd(relay.fd_mask, port) ? '(CAN FD)' : '(Classic)'}
                </label>
                <select
                  id={id}
                  value={assignments[port] ?? 'none'}
                  onChange={e =>
                    setAssignments(prev => ({ ...prev, [port]: e.target.value as VehicleBusId | 'none' }))
                  }
                  className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                >
                  <option value="none">Not assigned yet</option>
                  {options.map(o => (
                    <option key={o.bus.id} value={o.bus.id} disabled={o.disabled}>
                      {o.bus.label}
                      {o.reason ? ` — ${o.reason}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </fieldset>
      )}

      <p
        role={phase === 'error' ? 'alert' : 'status'}
        className={`mt-4 min-h-[1.25rem] text-xs ${phase === 'error' ? 'text-danger' : 'text-muted'}`}
      >
        {phase === 'pairing' && 'Waiting for the relay to connect (up to 60 s). Keep it powered and close by.'}
        {(phase === 'paired' || phase === 'error') && message}
      </p>

      <form method="dialog" className="mt-4 flex justify-end gap-2">
        {phase === 'paired' ? (
          <button
            value="done"
            autoFocus
            className="px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-medium"
          >
            Done
          </button>
        ) : (
          <>
            <button
              value="cancel"
              autoFocus
              className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium"
            >
              {phase === 'pairing' ? 'Cancel pairing' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={() => void startPairing()}
              disabled={phase === 'pairing'}
              className="px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-medium disabled:opacity-50"
            >
              {phase === 'error' ? 'Try again' : 'Pair'}
            </button>
          </>
        )}
      </form>
    </dialog>
  );
};
