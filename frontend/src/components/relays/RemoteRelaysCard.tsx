import React, { useState } from 'react';
import { Bluetooth, Download, Radar, Upload } from 'lucide-react';
import type { VehicleBusId } from '../../types/catalog';
import type { CanTopologyConfig } from '../../types/settings';
import {
  describeRelayHw,
  relayControl,
  relayPortSupportsFd,
  uploadRelayOta,
  type DiscoveredRelay,
  type PairedRelay,
  type RelayOtaStatus,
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

function isOtaStageIndeterminate(ota: RelayOtaStatus): boolean {
  return ota.stage === 'validating' || ota.stage === 'verifying' || ota.stage === 'rebooting';
}

/** Settings card: manage paired BLE relays and assign their CAN ports to vehicle buses. */
export const RemoteRelaysCard: React.FC<RemoteRelaysCardProps> = ({ topology, onChangeTopology }) => {
  const snapshot = useRelays();
  const [pairTarget, setPairTarget] = useState<DiscoveredRelay | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmUnpair, setConfirmUnpair] = useState<string | null>(null);
  const [uploadOpenFor, setUploadOpenFor] = useState<string | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const run = async (req: Parameters<typeof relayControl>[0], okText?: string) => {
    const res = await relayControl(req);
    setNotice(res.ok ? (okText ? { text: okText, error: false } : null) : { text: res.message || 'Failed', error: true });
    return res.ok;
  };

  const handleUploadBin = async (relay: PairedRelay, e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || uploading) return;
    setUploading(true);
    setNotice(null);
    const res = await uploadRelayOta(relay.relay_id, uploadFile);
    setUploading(false);
    if (res.ok) {
      setUploadFile(null);
      setUploadOpenFor(null);
      setNotice({ text: `Streaming ${uploadFile.name} to ${relay.name} over BLE…`, error: false });
    } else {
      setNotice({ text: res.message || 'Relay firmware upload failed', error: true });
    }
  };

  const unpair = async (relay: PairedRelay) => {
    setConfirmUnpair(null);
    if (await run({ action: 'unpair', relay_id: relay.relay_id }, `${relay.name} unpaired`)) {
      onChangeTopology(stripRelayBindings(topology, relay.relay_id));
    }
  };

  const paired = snapshot?.paired_relays ?? [];
  const discovered = snapshot?.discovered_relays ?? [];
  const ota = snapshot?.ota;
  const anyOtaRunning = Boolean(ota?.in_progress || uploading);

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
                  {describeRelayHw(relay.hw_type, relay.ports, relay.fd_mask)} · fw{' '}
                  <span className="font-mono">{relay.fw_version}</span>
                  {relay.update_available && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded-full bg-accent-soft text-accent border border-accent/30 text-[10px] font-semibold">
                      Update{snapshot?.latest_relay_version ? ` → ${snapshot.latest_relay_version}` : ' available'}
                    </span>
                  )}
                  {relay.state === 'ready' ? ` · ${relay.vbat_volts.toFixed(2)} V · ${relay.rssi} dBm` : ''}
                </p>
                {relay.state === 'ready' && relay.ota_supported === false && (
                  <p className="text-[11px] text-warning mt-0.5">
                    Flash once via USB ({relay.fw_target ? `relay-${relay.fw_target.replace(/^esp32/, '')}.bin` : 'relay .bin'}) to enable wireless BLE updates.
                  </p>
                )}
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

            {/* Active or finished BLE OTA status for this relay */}
            {ota && ota.relay_id === relay.relay_id && ota.stage !== 'idle' && (
              <div className="rounded-lg border border-accent/30 bg-accent-soft/40 p-2.5 space-y-2">
                {ota.in_progress ? (
                  <>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span id={`relay-ota-label-${relay.relay_id}`} className="font-medium text-foreground">
                        {ota.message || 'Updating relay firmware…'}
                        {ota.target_version ? ` (${ota.target_version})` : ''}
                      </span>
                      <span className="font-mono tabular-nums text-accent shrink-0">
                        {isOtaStageIndeterminate(ota) ? ota.stage : `${ota.progress}%`}
                      </span>
                    </div>
                    <progress
                      className="relay-ota-progress w-full h-2 block"
                      max={100}
                      value={isOtaStageIndeterminate(ota) ? undefined : ota.progress}
                      aria-labelledby={`relay-ota-label-${relay.relay_id}`}
                    />
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                      <span className="font-mono tabular-nums">
                        {ota.total_bytes > 0
                          ? `${Math.round(ota.bytes_sent / 1024)} / ${Math.round(ota.total_bytes / 1024)} KB`
                          : ota.stage}
                      </span>
                      <button
                        type="button"
                        className={`${btn} text-danger`}
                        aria-label={`Cancel firmware update for ${relay.name}`}
                        onClick={() => void run({ action: 'ota_abort' })}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <p
                    role={ota.stage === 'error' ? 'alert' : 'status'}
                    className={`text-xs ${ota.stage === 'error' ? 'text-danger' : 'text-success'}`}
                  >
                    {ota.stage === 'error' ? ota.error || ota.message || 'Relay update failed' : ota.message || 'Relay updated'}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {relay.ota_supported && (
                <>
                  <button
                    type="button"
                    className={`${btn} inline-flex items-center gap-1 ${
                      relay.update_available ? 'border-accent/50 text-accent bg-accent-soft/40' : ''
                    }`}
                    disabled={relay.state !== 'ready' || anyOtaRunning}
                    aria-label={`${relay.update_available ? 'Update' : 'Reinstall'} firmware for ${relay.name} over BLE`}
                    onClick={() => void run({ action: 'ota_cloud', relay_id: relay.relay_id })}
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    {relay.update_available ? 'Update firmware' : 'Reinstall firmware'}
                  </button>
                  <button
                    type="button"
                    className={`${btn} inline-flex items-center gap-1`}
                    disabled={relay.state !== 'ready' || anyOtaRunning}
                    aria-expanded={uploadOpenFor === relay.relay_id}
                    aria-label={`Upload firmware file for ${relay.name}`}
                    onClick={() => {
                      setUploadFile(null);
                      setUploadOpenFor(prev => (prev === relay.relay_id ? null : relay.relay_id));
                    }}
                  >
                    <Upload className="h-3 w-3" aria-hidden="true" />
                    Upload .bin
                  </button>
                </>
              )}
              <button
                type="button"
                className={btn}
                disabled={relay.state !== 'ready' || anyOtaRunning}
                aria-label={`Identify LED on ${relay.name}`}
                onClick={() => void run({ action: 'identify', relay_id: relay.relay_id }, 'Relay LED is blinking')}
              >
                Identify LED
              </button>
              <button
                type="button"
                className={btn}
                aria-label={`Rename ${relay.name}`}
                onClick={() => setRenaming({ id: relay.relay_id, name: relay.name })}
              >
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
                <button
                  type="button"
                  className={`${btn} text-danger`}
                  aria-label={`Unpair ${relay.name}`}
                  onClick={() => setConfirmUnpair(relay.relay_id)}
                >
                  Unpair
                </button>
              )}
            </div>

            {uploadOpenFor === relay.relay_id && relay.ota_supported && (
              <form
                onSubmit={e => void handleUploadBin(relay, e)}
                className="rounded-lg border border-border bg-surface p-2.5 space-y-2"
              >
                <div>
                  <label htmlFor={`relay-ota-file-${relay.relay_id}`} className="block text-[11px] font-medium text-foreground">
                    Relay firmware binary (.bin)
                  </label>
                  <p id={`relay-ota-hint-${relay.relay_id}`} className="text-[11px] text-muted">
                    Expected app binary:{' '}
                    <code className="font-mono">can-do-relay-{relay.fw_target || 'esp32c3'}.bin</code> (not merged).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id={`relay-ota-file-${relay.relay_id}`}
                    aria-describedby={`relay-ota-hint-${relay.relay_id}`}
                    type="file"
                    accept=".bin"
                    required
                    disabled={anyOtaRunning}
                    onChange={e => setUploadFile(e.target.files?.[0] ?? null)}
                    className="text-xs text-muted file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border file:border-border file:text-[11px] file:font-medium file:bg-surface-secondary file:text-foreground cursor-pointer"
                  />
                  <button
                    type="submit"
                    className={`${btn} border-accent/50 text-accent bg-accent-soft/40`}
                    disabled={!uploadFile || anyOtaRunning || relay.state !== 'ready'}
                  >
                    {uploading ? 'Uploading…' : 'Flash over BLE'}
                  </button>
                </div>
              </form>
            )}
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
