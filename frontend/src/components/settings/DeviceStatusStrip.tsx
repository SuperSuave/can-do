import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react';
import {
  Battery,
  BatteryWarning,
  ChevronDown,
  Clock,
  Download,
  Globe,
  Moon,
  Radio,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import type { PowerGateStatus, SystemStatusSnapshot } from '../../utils/systemStatus';
import { getTimezoneLabel } from '../../utils/timezone';

export interface DeviceStatusStripProps {
  deviceMacSuffix?: string;
  connected: boolean;
  wsConnected: boolean;
  lastPingMs: number | null;
  status: SystemStatusSnapshot | null;
  powerGate: PowerGateStatus;
  timezone?: string;
  deviceHost: string;
  currentWsUrl: string;
  presetEndpoints: ReadonlyArray<{ label: string; value: string }>;
  onChangeDeviceHost: (nextHost: string) => void;
  onReconnect: () => void;
  onSyncTime: () => void;
  onDownloadLogs: () => void;
  onManualReboot: () => void;
}

const formatUptime = (sec?: number) => {
  if (sec === undefined || sec === null) return '--';
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hrs = Math.floor(min / 60);
  return `${hrs}h ${min % 60}m`;
};

const formatHeap = (bytes?: number) => {
  if (!bytes) return '--';
  return `${Math.round(bytes / 1024)} KB free`;
};

export const DeviceStatusStrip: React.FC<DeviceStatusStripProps> = ({
  deviceMacSuffix,
  connected,
  wsConnected,
  lastPingMs,
  status,
  powerGate,
  timezone,
  deviceHost,
  currentWsUrl,
  presetEndpoints,
  onChangeDeviceHost,
  onReconnect,
  onSyncTime,
  onDownloadLogs,
  onManualReboot,
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const stripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (stripRef.current && !stripRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [popoverOpen]);

  const isCustomHost =
    deviceHost !== 'auto' &&
    deviceHost !== (typeof window !== 'undefined' ? window.location.origin : '');

  const selectValue =
    deviceHost === 'auto' ||
    deviceHost === (typeof window !== 'undefined' ? window.location.origin : '')
      ? 'auto'
      : presetEndpoints.some(p => p.value === deviceHost)
      ? deviceHost
      : 'custom';

  return (
    <div
      ref={stripRef}
      className="relative w-full min-w-0 rounded-xl bg-surface border border-border px-3.5 py-2.5 sm:px-4 sm:py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {/* Identity & Live Connection */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-lg bg-accent-soft border border-accent/25 text-accent flex items-center justify-center shrink-0">
            <Radio className="w-3.5 h-3.5" />
          </div>
          <span className="font-bold text-sm text-foreground tracking-tight whitespace-nowrap truncate">
            {deviceMacSuffix ? `CAN Do ${deviceMacSuffix}` : 'CAN Do'}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
              connected ? 'text-success' : 'text-danger'
            }`}
            title={
              wsConnected
                ? `Live connection active (${currentWsUrl})`
                : connected
                ? 'Connected over HTTP. Live connection pending.'
                : 'Device not reachable'
            }
          >
            <span className={`status-dot ${connected ? 'green' : 'red'}`} />
            <span>{connected ? (wsConnected ? 'Online' : 'HTTP') : 'Offline'}</span>
          </span>
        </div>

        {/* Right Controls (stays on row 1 on mobile, far right on lg+) */}
        <div className="flex items-center gap-1.5 shrink-0 lg:order-3">
          <button
            type="button"
            onClick={() => setPopoverOpen(prev => !prev)}
            aria-expanded={popoverOpen}
            aria-haspopup="dialog"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition cursor-pointer whitespace-nowrap min-h-[34px] ${
              popoverOpen || isCustomHost
                ? 'bg-accent-soft/70 border-accent/40 text-foreground'
                : 'bg-surface-secondary border-border text-foreground hover:bg-default-hover'
            }`}
          >
            <Globe className="w-3.5 h-3.5 text-muted shrink-0" />
            <span className="sm:hidden">{isCustomHost ? 'Host' : 'Connect'}</span>
            <span className="hidden sm:inline">
              {isCustomHost ? 'Custom Host' : 'Connection'}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-muted transition-transform ${
                popoverOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          <Button
            variant="outline"
            size="sm"
            onPress={onManualReboot}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-foreground text-xs font-medium border border-border whitespace-nowrap min-h-[34px]"
            aria-label="Restart CAN Do hardware processor"
          >
            <RotateCcw className="w-3.5 h-3.5 text-warning" />
            <span className="hidden sm:inline">Reboot</span>
          </Button>
        </div>

        {/* Inline Telemetry Metadata (row 2 on mobile, inline middle on lg+) */}
        <div className="w-full lg:w-auto lg:flex-1 lg:order-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted font-mono tabular-nums pt-2 border-t border-separator/70 lg:pt-0 lg:border-t-0 min-w-0">
          {lastPingMs !== null && (
            <>
              <span aria-hidden="true" className="text-border hidden lg:inline">·</span>
              <span>{lastPingMs} ms</span>
            </>
          )}

          {powerGate.hasValid12vReading && powerGate.vbatVolts !== null && (
            <>
              <span aria-hidden="true" className="text-border">·</span>
              <span
                className={`inline-flex items-center gap-1 font-semibold ${
                  powerGate.is12vGated ? 'text-danger' : 'text-success'
                }`}
                title={
                  powerGate.badgeText ||
                  `12V Aux Battery: ${powerGate.vbatVolts.toFixed(1)}V (Gate: ${powerGate.minGateVoltage.toFixed(1)}V)`
                }
              >
                {powerGate.is12vGated ? (
                  <BatteryWarning className="w-3 h-3 shrink-0" />
                ) : (
                  <Battery className="w-3 h-3 shrink-0" />
                )}
                <span>{powerGate.vbatVolts.toFixed(1)}V</span>
              </span>
            </>
          )}

          {status?.power_tier && (
            <>
              <span aria-hidden="true" className="text-border">·</span>
              <span
                className={`inline-flex items-center gap-1 font-sans font-medium ${
                  powerGate.isLowPowerTier ? 'text-warning' : 'text-muted'
                }`}
                title={powerGate.badgeText || `Power Tier: ${powerGate.powerTierLabel}`}
              >
                {powerGate.isLowPowerTier && <Moon className="w-3 h-3 shrink-0" />}
                <span>{powerGate.powerTierLabel}</span>
              </span>
            </>
          )}

          {status?.free_heap !== undefined && (
            <>
              <span aria-hidden="true" className="text-border">·</span>
              <span>{formatHeap(status.free_heap)}</span>
            </>
          )}

          {status?.uptime_sec !== undefined && (
            <>
              <span aria-hidden="true" className="text-border hidden sm:inline">·</span>
              <span className="hidden sm:inline">Up {formatUptime(status.uptime_sec)}</span>
            </>
          )}

          {status?.gvret_clients !== undefined && status.gvret_clients > 0 && (
            <>
              <span aria-hidden="true" className="text-border">·</span>
              <span className="text-warning font-semibold">SavvyCAN: {status.gvret_clients}</span>
            </>
          )}

          {(lastPingMs !== null ||
            (powerGate.hasValid12vReading && powerGate.vbatVolts !== null) ||
            status?.power_tier ||
            status?.free_heap !== undefined) && (
            <span aria-hidden="true" className="text-border">·</span>
          )}
          <button
            type="button"
            onClick={onSyncTime}
            className="inline-flex items-center gap-1 hover:text-foreground transition cursor-pointer"
            title={
              status?.time_synced
                ? `Synchronized (${status?.ntp_server || 'pool.ntp.org'})\nTimezone: ${getTimezoneLabel(status?.timezone || timezone)}\nClick to re-sync from browser`
                : `Timezone: ${getTimezoneLabel(status?.timezone || timezone)}\nClick to sync clock from browser`
            }
          >
            <Clock
              className={`w-3 h-3 shrink-0 ${status?.time_synced ? 'text-success' : 'text-warning'}`}
            />
            <span className={status?.time_synced ? 'text-foreground/90' : 'text-warning font-semibold'}>
              {status?.time_synced
                ? status?.system_time || 'Synced'
                : status?.time_synced === false
                ? 'Time sync pending'
                : 'Sync Clock'}
            </span>
          </button>
        </div>
      </div>

      {/* Connection Popover anchored cleanly to the strip — full width on mobile, right-aligned 320px on sm+ */}
      {popoverOpen && (
        <div
          role="dialog"
          aria-label="Device connection settings"
          className="absolute left-0 right-0 sm:left-auto sm:right-3 top-full mt-2 sm:w-80 rounded-xl bg-overlay border border-border shadow-lg p-4 z-40 space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-separator">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">Device connection</div>
              <div className="text-[11px] text-muted font-mono truncate">
                {status?.device_id || 'esp32-node'}
              </div>
            </div>
            <span
              className={`text-[11px] font-mono font-semibold shrink-0 ${
                wsConnected ? 'text-success' : 'text-warning'
              }`}
            >
              {wsConnected ? 'Live' : connected ? 'HTTP only' : 'Disconnected'}
            </span>
          </div>

          <div className="space-y-2.5">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-muted">Saved address</label>
              <select
                value={selectValue}
                onChange={e => {
                  const val = e.target.value;
                  if (val === 'auto') {
                    onChangeDeviceHost('auto');
                  } else if (val !== 'custom') {
                    onChangeDeviceHost(val);
                  }
                }}
                className="w-full px-2.5 py-2 rounded-lg bg-surface-secondary border border-border text-xs font-mono text-foreground focus:outline-none focus:border-focus cursor-pointer"
              >
                <option value="auto" className="bg-surface text-foreground">
                  Auto (Current Host)
                </option>
                <option value="http://192.168.4.1" className="bg-surface text-foreground">
                  CAN Do hotspot (192.168.4.1)
                </option>
                <option value="custom" className="bg-surface text-foreground">
                  Custom address...
                </option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-muted">Device address or IP</label>
              <input
                type="text"
                value={
                  deviceHost === 'auto'
                    ? typeof window !== 'undefined'
                      ? window.location.origin
                      : 'auto'
                    : deviceHost
                }
                onChange={e => onChangeDeviceHost(e.target.value)}
                placeholder="http://192.168.4.1"
                className="w-full px-2.5 py-2 rounded-lg bg-surface-secondary border border-border text-foreground font-mono text-xs focus:outline-none focus:border-focus"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button
              variant="primary"
              size="sm"
              onPress={() => {
                onReconnect();
                setPopoverOpen(false);
              }}
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-semibold"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reconnect</span>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onPress={() => {
                onDownloadLogs();
                setPopoverOpen(false);
              }}
              className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-foreground text-xs font-medium"
            >
              <Download className="w-3.5 h-3.5 text-muted" />
              <span>Logs (.txt)</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
