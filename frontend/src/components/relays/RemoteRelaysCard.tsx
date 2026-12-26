import React, { useState } from 'react';
import { Bluetooth, Radar } from 'lucide-react';
import type { VehicleBusId } from '../../types/catalog';
import type { CanTopologyConfig } from '../../types/settings';
import {
  describeRelayHw,
  relayControl,
  relayPortSupportsFd,
  type DiscoveredRelay,
  type PairedRelay,
} from '../../services/relayStore';
import {
  assignRelayPortBus,
  getBusForRelayPort,
  getRelayPortBusOptions,
  stripRelayBindings,
} from '../../utils/relayBindings';
import { getBusLabel } from '../../utils/busTopology';
import { RelayPairDialog } from './RelayPairDialog';
import { useRelays } from './useRelays';

export interface RemoteRelaysCardProps {
  topology: CanTopologyConfig;
  onChangeTopology: (next: CanTopologyConfig) => void;
}

const STATE_STYLES: Record<string, string> = {
  ready: 'text-success bg-success-soft border-success/30',
  connecting: 'text-warning bg-warning-soft border-warning/30',
  offline: 'text-muted bg-surface-secondary border-border',
};

const btn = 'px-2.5 py-1 rounded-lg border border-border text-[11px] font-medium hover:bg-surface-secondary disabled:opacity-50';

/** Settings card: manage paired BLE relays and assign their CAN ports to vehicle buses. */
export const RemoteRelaysCard: React.FC<RemoteRelaysCardProps> = ({ topology, onChangeTopology }) => {
  const snapshot = useRelays();
  const [pairTarget, setPairTarget] = useState<DiscoveredRelay | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmUnpair, setConfirmUnpair] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const run = async (req: Parameters<typeof relayControl>[0], okText?: string) => {
    const res = await relayControl(req);
    setNotice(res.ok ? (okText ? { text: okText, error: false } : null) : { text: res.message || 'Failed', error: true });
    return res.ok;
  };

  const unpair = async (relay: PairedRelay) => {
    setConfirmUnpair(null);
    if (await run({ action: 'unpair', relay_id: relay.relay_id }, `${relay.name} unpaired`)) {
      onChangeTopology(stripRelayBindings(topology, relay.relay_id));
    }
  };

  const paired = snapshot?.paired_relays ?? [];
  const discovered = snapshot?.discovered_relays ?? [];

  return (
    <div className="space-y-4">
      {snapshot === null && (
        <p className="text-xs text-muted">Relay status is unavailable (device not reachable).</p>
      )}

      {snapshot?.pairing_active && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
          <span>Pairing window open for {snapshot.pairing_remaining_s}s…</span>
          <button type="button" className={btn} onClick={() => void run({ action: 'cancel_pair' })}>
            Cancel
          </button>
        </div>
      )}

      {notice && (
        <p role={notice.error ? 'alert' : 'status'} className={`text-xs ${notice.error ? 'text-danger' : 'text-muted'}`}>
          {notice.text}
        </p>
      )}

      {/* Paired relays */}
      {paired.length === 0 && snapshot !== null && (
        <p className="text-xs text-muted">No relays paired. Power on a relay near the device to discover it.</p>
      )}
      <ul className="space-y-3">
        {paired.map(relay => (
          <li key={relay.relay_id} className="rounded-xl border border-border bg-surface-secondary/40 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                {renaming?.id === relay.relay_id ? (
                  <form
                    className="flex items-center gap-2"
                    onSubmit={async e => {
                      e.preventDefault();
                      const name = renaming.name.trim();
                      setRenaming(null);
                      if (name) await run({ action: 'rename', relay_id: relay.relay_id, name });
                    }}
                  >
                    <input
                      aria-label="Relay name"
                      autoFocus
                      maxLength={32}
                      value={renaming.name}
                      onChange={e => setRenaming({ id: relay.relay_id, name: e.target.value })}
                      className="px-2 py-1 rounded-lg bg-surface border border-border text-xs"
                    />
                    <button className={btn}>Save</button>
                  </form>
                ) : (
                  <h4 className="text-sm font-semibold text-foreground truncate">{relay.name}</h4>
                )}
                <p className="text-[11px] text-muted">
                  {describeRelayHw(relay.hw_type, relay.ports, relay.fd_mask)} · fw {relay.fw_version}
                  {relay.state === 'ready' ? ` · ${relay.vbat_volts.toFixed(2)} V · ${relay.rssi} dBm` : ''}
                </p>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${STATE_STYLES[relay.state] ?? STATE_STYLES.offline}`}
              >
                {relay.state}
              </span>
            </div>

            <div className="space-y-2">
              {Array.from({ length: relay.ports }, (_, port) => {
                const status = relay.port_status.find(p => p.port === port);
                const current = getBusForRelayPort(topology, relay.relay_id, port) ?? 'none';
                const options = getRelayPortBusOptions(topology, relayPortSupportsFd(relay.fd_mask, port));
                const id = `relay-${relay.relay_id}-port-${port}`;
                return (
                  <div key={port} className="grid grid-cols-1 sm:grid-cols-[8rem_1fr_auto] items-center gap-2">
                    <label htmlFor={id} className="text-[11px] font-medium text-muted">
                      Port {port} {relayPortSupportsFd(relay.fd_mask, port) ? '(FD)' : '(Classic)'}
                    </label>
                    <select
                      id={id}
                      value={current}
                      onChange={e =>
                        onChangeTopology(
                          assignRelayPortBus(topology, relay.relay_id, port as 0 | 1, e.target.value as VehicleBusId | 'none')
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                    >
                      <option value="none">Not connected</option>
                      {options.map(o => (
                        <option
                          key={o.bus.id}
                          value={o.bus.id}
                          // Keep the saved choice selectable even if it became locally wired
                          disabled={o.disabled && o.bus.id !== current}
                        >
                          {o.bus.label}
                          {o.reason ? ` — ${o.reason}` : ''}
                        </option>
                      ))}
                    </select>
                    <span className="text-[11px] font-mono text-muted">
                      {status
                        ? `${status.bus_off ? 'BUS-OFF' : status.state} · TEC ${status.tec} / REC ${status.rec}`
                        : current !== 'none'
                        ? getBusLabel(current, true)
                        : '—'}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={btn}
                disabled={relay.state !== 'ready'}
                onClick={() => void run({ action: 'identify', relay_id: relay.relay_id }, 'Relay LED is blinking')}
              >
                Identify LED
              </button>
              <button type="button" className={btn} onClick={() => setRenaming({ id: relay.relay_id, name: relay.name })}>
                Rename
              </button>
              {confirmUnpair === relay.relay_id ? (
                <>
                  <button type="button" className={`${btn} text-danger border-danger/40`} onClick={() => void unpair(relay)}>
                    Confirm unpair
                  </button>
                  <button type="button" className={btn} onClick={() => setConfirmUnpair(null)}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" className={`${btn} text-danger`} onClick={() => setConfirmUnpair(relay.relay_id)}>
                  Unpair
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {/* Discovered, unpaired relays */}
      {discovered.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-foreground">Nearby, not paired</h4>
          <ul className="space-y-2">
            {discovered.map(d => (
              <li key={d.relay_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-mono text-foreground">{d.name}</p>
                  <p className="text-[11px] text-muted">
                    {describeRelayHw(d.hw_type, d.ports, d.fd_mask)} · {d.rssi} dBm
                    {d.button_pressed ? ' · button pressed' : ''}
                  </p>
                </div>
                <button type="button" className={btn} onClick={() => setPairTarget(d)}>
                  Pair…
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button type="button" className={`${btn} inline-flex items-center gap-1.5`} onClick={() => void run({ action: 'scan' })}>
        <Radar className="h-3.5 w-3.5" aria-hidden="true" />
        Show ignored relays again
      </button>

      <RelayPairDialog
        relay={pairTarget}
        topology={topology}
        onChangeTopology={onChangeTopology}
        onClose={() => setPairTarget(null)}
      />
    </div>
  );
};

export const RemoteRelaysHeading: React.FC = () => (
  <div>
    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
      <Bluetooth className="w-4 h-4 text-accent" aria-hidden="true" />
      <span>Remote relays (BLE)</span>
    </h3>
    <p className="text-xs text-muted mt-0.5">
      Add CAN buses beyond the two local ports (for example I-CAN) with a paired CAN Do relay. A bus wired to a local
      port always takes priority.
    </p>
  </div>
);
