import React from 'react';
import { Button } from '@heroui/react';
import {
  Lock,
  RefreshCw,
  SignalHigh,
  SignalLow,
  SignalMedium,
  SignalZero,
  Unlock,
  Wifi,
} from 'lucide-react';
import { DraftNumberInput } from '../DraftNumberInput';
import type { KnownNetwork, WifiScanResult, WifiStatus } from '../DeviceDashboard';

export interface WifiSettingsViewProps {
  wifi: WifiStatus | null;
  networks: KnownNetwork[];
  scanResults: WifiScanResult[];
  scanning: boolean;
  newSsid: string;
  newPassword: string;
  newPriority: number;
  connectNowOnSave: boolean;
  onChangeNewSsid: (val: string) => void;
  onChangeNewPassword: (val: string) => void;
  onChangeNewPriority: (val: number) => void;
  onChangeConnectNowOnSave: (val: boolean) => void;
  onAddNetwork: (e: React.FormEvent) => void;
  onConnectNetwork: (ssid: string) => void;
  onDeleteNetwork: (ssid: string) => void;
  onScanWifi: () => void;
}

const getSignalIcon = (rssi: number) => {
  if (rssi >= -60) return <SignalHigh className="w-3.5 h-3.5 text-success" />;
  if (rssi >= -75) return <SignalMedium className="w-3.5 h-3.5 text-accent" />;
  if (rssi >= -85) return <SignalLow className="w-3.5 h-3.5 text-warning" />;
  return <SignalZero className="w-3.5 h-3.5 text-danger" />;
};

export const WifiSettingsView: React.FC<WifiSettingsViewProps> = ({
  wifi,
  networks,
  scanResults,
  scanning,
  newSsid,
  newPassword,
  newPriority,
  connectNowOnSave,
  onChangeNewSsid,
  onChangeNewPassword,
  onChangeNewPriority,
  onChangeConnectNowOnSave,
  onAddNetwork,
  onConnectNetwork,
  onDeleteNetwork,
  onScanWifi,
}) => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="pb-4 border-b border-separator">
        <h2 className="text-lg font-semibold text-foreground tracking-tight">
          Wi-Fi & Access Point
        </h2>
        <p className="text-xs text-muted mt-0.5">
          Manage station roaming profiles, SoftAP fallback hotspot, and nearby Wi-Fi airwaves
        </p>
      </div>

      {/* Unified Active Network Interfaces Strip */}
      <section className="rounded-xl bg-surface border border-border grid grid-cols-2 lg:grid-cols-4 overflow-hidden text-xs">
        <div className="p-3.5 sm:p-4 space-y-1 border-b border-r lg:border-b-0 border-separator min-w-0">
          <div className="text-[11px] text-muted">Station Status</div>
          <div className="text-sm font-bold text-foreground font-mono truncate">
            {wifi?.sta_connected ? 'Connected' : 'Standalone'}
          </div>
          <div className="text-[11px] text-muted font-mono truncate">
            {wifi?.sta_ssid || 'No SSID'}
          </div>
        </div>

        <div className="p-3.5 sm:p-4 space-y-1 border-b lg:border-b-0 lg:border-r border-separator min-w-0">
          <div className="text-[11px] text-muted">Station IP</div>
          <div className="text-sm font-bold text-accent font-mono tabular-nums truncate">
            {wifi?.sta_ip || '--'}
          </div>
          <div className="text-[11px] text-muted font-mono tabular-nums truncate">
            GW: {wifi?.sta_gw || '--'}
          </div>
        </div>

        <div className="p-3.5 sm:p-4 space-y-1 border-r border-separator min-w-0">
          <div className="text-[11px] text-muted">SoftAP Hotspot</div>
          <div className="text-sm font-bold text-foreground font-mono truncate">
            {wifi?.ap_ssid || 'CAN Do'}
          </div>
          <div className="text-[11px] text-muted font-mono tabular-nums truncate">
            {wifi?.ap_ip || '192.168.4.1'}
          </div>
        </div>

        <div className="p-3.5 sm:p-4 space-y-1 min-w-0">
          <div className="text-[11px] text-muted">Signal & AP Clients</div>
          <div className="text-sm font-bold text-foreground font-mono tabular-nums flex items-center gap-1.5">
            {wifi?.sta_rssi ? (
              <>
                {getSignalIcon(wifi.sta_rssi)}
                <span>{wifi.sta_rssi} dBm</span>
              </>
            ) : (
              <span>--</span>
            )}
          </div>
          <div className="text-[11px] text-muted font-mono tabular-nums">
            {wifi?.ap_clients ?? 0} AP client{(wifi?.ap_clients ?? 0) === 1 ? '' : 's'}
          </div>
        </div>
      </section>

      {/* Add Known Network Form */}
      <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-3.5">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            Add Roaming Wi-Fi Network
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Higher priority numbers connect first when multiple saved networks are in range.
          </p>
        </div>

        <form onSubmit={onAddNetwork} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <input
            type="text"
            value={newSsid}
            onChange={e => onChangeNewSsid(e.target.value)}
            placeholder="Network SSID"
            required
            className="w-full min-w-0 px-3 py-2 rounded-lg bg-surface-secondary border border-border text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus transition"
          />
          <input
            type="password"
            value={newPassword}
            onChange={e => onChangeNewPassword(e.target.value)}
            placeholder="Password (optional if open)"
            className="w-full min-w-0 px-3 py-2 rounded-lg bg-surface-secondary border border-border text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus transition"
          />
          <DraftNumberInput
            integer
            min={1}
            max={100}
            fallback={10}
            value={newPriority}
            onCommit={val => onChangeNewPriority(val)}
            placeholder="Priority (1-100)"
            className="w-full min-w-0 px-3 py-2 rounded-lg bg-surface-secondary border border-border text-foreground placeholder:text-field-placeholder font-mono tabular-nums focus:outline-none focus:border-focus transition"
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground font-semibold text-xs whitespace-nowrap"
          >
            {connectNowOnSave ? 'Save & Connect' : 'Save Network'}
          </Button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none text-foreground">
            <input
              type="checkbox"
              checked={connectNowOnSave}
              onChange={e => onChangeConnectNowOnSave(e.target.checked)}
              className="rounded border-border accent-accent"
            />
            <span>Switch to this network immediately after saving</span>
          </label>
          <span className="text-[11px] text-muted">
            A network switch guide will track reconnection
          </span>
        </div>
      </section>

      {/* Saved Roaming Profiles */}
      <section className="rounded-xl bg-surface border border-border overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-separator flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">
            Saved Roaming Profiles
          </h3>
          <span className="text-xs font-mono tabular-nums text-muted">
            {Array.isArray(networks) ? networks.length : 0} saved
          </span>
        </div>

        <div className="divide-y divide-separator">
          {!Array.isArray(networks) || networks.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted">
              No saved roaming networks configured on device yet.
            </div>
          ) : (
            networks.map(net => {
              const isCurrentNet = Boolean(wifi?.sta_connected && wifi?.sta_ssid === net.ssid);
              return (
                <div
                  key={net.ssid}
                  className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs hover:bg-surface-secondary/40 transition-colors"
                >
                  <div className="flex items-center gap-x-2 gap-y-1 flex-wrap min-w-0">
                    <Wifi className={`w-4 h-4 shrink-0 ${isCurrentNet ? 'text-success' : 'text-muted'}`} />
                    <span className="font-semibold text-foreground break-all">{net.ssid}</span>
                    {isCurrentNet && (
                      <>
                        <span aria-hidden="true" className="text-border">·</span>
                        <span className="text-success font-semibold">Active</span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-border">·</span>
                    <span className="font-mono tabular-nums text-muted">Priority {net.priority}</span>
                    {net.has_password !== undefined && (
                      <>
                        <span aria-hidden="true" className="text-border">·</span>
                        <span
                          className="inline-flex items-center gap-1 text-muted"
                          title={net.has_password ? 'Password stored in NVS (cando_creds)' : 'Open Wi-Fi network'}
                        >
                          {net.has_password ? (
                            <>
                              <Lock className="w-3 h-3 text-success" />
                              <span>NVS Protected</span>
                            </>
                          ) : (
                            <>
                              <Unlock className="w-3 h-3 text-muted" />
                              <span>Open</span>
                            </>
                          )}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    {!isCurrentNet && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Connect to ${net.ssid}`}
                        onPress={() => onConnectNetwork(net.ssid)}
                        className="px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-foreground text-xs font-medium h-auto"
                      >
                        Connect
                      </Button>
                    )}
                    <Button
                      variant="danger-soft"
                      size="sm"
                      aria-label={`Delete ${net.ssid}`}
                      onPress={() => onDeleteNetwork(net.ssid)}
                      className="text-danger hover:opacity-80 text-xs font-semibold px-2.5 py-1.5 h-auto"
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Nearby Airwaves Scanner */}
      <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Nearby Wi-Fi Airwaves</h3>
            <p className="text-xs text-muted mt-0.5">
              Click any detected network to pre-fill the SSID field above.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            isDisabled={scanning}
            onPress={onScanWifi}
            className="px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-foreground text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Scanning...' : 'Scan Networks'}</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {!Array.isArray(scanResults) || scanResults.length === 0 ? (
            <div className="col-span-full p-5 text-center text-xs text-muted border border-dashed border-border rounded-xl">
              {scanning
                ? 'Scanning nearby 2.4 GHz channels...'
                : 'No networks scanned yet. Click "Scan Networks" to search nearby airwaves.'}
            </div>
          ) : (
            scanResults.map((res, i) => (
              <button
                key={`${res.ssid}-${i}`}
                type="button"
                onClick={() => onChangeNewSsid(res.ssid)}
                className="p-3 rounded-lg bg-surface-secondary/50 border border-border hover:border-accent cursor-pointer transition text-left text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {getSignalIcon(res.rssi)}
                    <span className="font-semibold text-foreground truncate">{res.ssid}</span>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-muted shrink-0">
                    {res.rssi} dBm
                  </span>
                </div>
                <div className="text-[11px] text-muted flex items-center justify-between">
                  <span>{res.authmode === 0 ? 'Open' : 'WPA2 / WPA3'}</span>
                  <span className="text-accent font-medium">Use SSID</span>
                </div>
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
