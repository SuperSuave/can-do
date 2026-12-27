import React, { useState, useEffect, useId } from 'react';
import { Bluetooth, Radio, Smartphone, ChevronDown, Check, Edit3 } from 'lucide-react';
import { BleStatus, BleDeviceInfo, BeaconTarget, DiscoveredBeacon } from '../types/ble';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';
import { useAutomationLanEnabled } from './automation/AutomationLanContext';

// Global cache to avoid redundant API polling across multiple cards
let cachedBleStatus: BleStatus | null = null;
let lastFetchTime = 0;
const statusListeners: Array<(s: BleStatus) => void> = [];

export function useBleStatus() {
  const lanEnabled = useAutomationLanEnabled();
  const [status, setStatus] = useState<BleStatus | null>(cachedBleStatus);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!lanEnabled) return;
    let mounted = true;

    const listener = (s: BleStatus) => {
      if (mounted) setStatus(s);
    };
    statusListeners.push(listener);

    const fetchStatus = async () => {
      const now = Date.now();
      // Cache for 3 seconds unless forced
      if (cachedBleStatus && now - lastFetchTime < 3000) {
        setStatus(cachedBleStatus);
        return;
      }
      try {
        setLoading(true);
        const baseUrl = resolveDeviceBaseUrl();
        const res = await fetch(`${baseUrl}/api/ble/status`);
        if (res.ok) {
          const data: BleStatus = await res.json();
          cachedBleStatus = data;
          lastFetchTime = Date.now();
          statusListeners.forEach(fn => fn(data));
        }
      } catch {
        // Device offline or simulator
      } finally {
        if (mounted) setLoading(false);
      }
    };

    fetchStatus();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus();
    }, 4000);

    return () => {
      mounted = false;
      const idx = statusListeners.indexOf(listener);
      if (idx !== -1) statusListeners.splice(idx, 1);
      clearInterval(interval);
    };
  }, [lanEnabled]);

  return { status, loading };
}

interface BleDeviceSelectProps {
  value: string;
  onChange: (value: string, name?: string) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}

export const BleDeviceSelect: React.FC<BleDeviceSelectProps> = ({
  value,
  onChange,
  label = 'Device Filter (Optional)',
  placeholder = 'Any Bluetooth Device',
  className = ''
}) => {
  const { status } = useBleStatus();
  const [isManual, setIsManual] = useState(false);

  // Collect paired and discovered devices
  const pairedDevices = status?.paired_devices || [];
  const connectedDevice = status?.connected_device;
  const discoveredDevices = (status?.discovered_devices || []).filter(
    d => !pairedDevices.some(p => p.address.toLowerCase() === d.address.toLowerCase())
  );

  // If currently connected device isn't in paired list, merge it
  const allKnownDevices: BleDeviceInfo[] = [...pairedDevices];
  if (connectedDevice && !allKnownDevices.some(d => d.address.toLowerCase() === connectedDevice.address.toLowerCase())) {
    allKnownDevices.unshift(connectedDevice);
  }

  // Check if current value matches a known device address or name
  const isKnownMatch = !value || allKnownDevices.some(
    d => d.address.toLowerCase() === value.toLowerCase() || d.name.toLowerCase() === value.toLowerCase()
  );

  // If value is a custom string not in known devices, default to manual mode if not explicitly set
  useEffect(() => {
    if (value && !isKnownMatch && !isManual) {
      setIsManual(true);
    }
  }, [value, isKnownMatch]);

  return (
    <div className={`space-y-1 font-sans ${className}`}>
      <div className="flex items-center justify-between">
        <label className="block text-[11px] text-muted font-medium truncate">{label}</label>
        <button
          type="button"
          onClick={() => setIsManual(!isManual)}
          className="text-[11px] text-accent hover:opacity-80 font-mono transition flex items-center gap-0.5"
          title={isManual ? 'Pick from found devices' : 'Enter a custom address'}
        >
          {isManual ? 'Choose list' : 'Custom address'}
        </button>
      </div>

      {isManual ? (
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="e.g. D1:01:B1:F6:8C:34 or MK321BT"
          className="w-full h-8 bg-surface-secondary border border-border rounded px-2.5 text-xs text-foreground font-mono focus:border-focus focus:outline-none box-border"
        />
      ) : (
        <select
          value={value}
          onChange={e => {
            const val = e.target.value;
            if (val === '__custom__') {
              setIsManual(true);
            } else {
              const matched = allKnownDevices.find(d => d.address.toLowerCase() === val.toLowerCase());
              onChange(val, matched?.name);
            }
          }}
          className="w-full h-8 bg-surface-secondary border border-border rounded px-2 text-xs text-foreground font-mono focus:border-focus focus:outline-none box-border"
        >
          <option value="">{placeholder} (no filter)</option>

          {allKnownDevices.length > 0 && (
            <optgroup label="Paired and connected devices">
              {allKnownDevices.map(d => {
                const isConn = connectedDevice?.address.toLowerCase() === d.address.toLowerCase();
                return (
                  <option key={d.address} value={d.address}>
                    {d.name ? `${d.name} (${d.address})` : d.address} {isConn ? '• Connected' : ''}
                  </option>
                );
              })}
            </optgroup>
          )}

          {discoveredDevices.length > 0 && (
            <optgroup label="Nearby devices">
              {discoveredDevices.map(d => (
                <option key={d.address} value={d.address}>
                  {d.name || 'Unknown'} ({d.address}) • {d.rssi} dBm
                </option>
              ))}
            </optgroup>
          )}

          <option value="__custom__">Custom address or name...</option>
        </select>
      )}
    </div>
  );
};

interface BleBeaconSelectProps {
  value: string;
  onChange: (value: string, name?: string) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}

export const BleBeaconSelect: React.FC<BleBeaconSelectProps> = ({
  value,
  onChange,
  label = 'Beacon or phone filter',
  placeholder = 'Any saved beacon or phone',
  className = ''
}) => {
  const { status } = useBleStatus();
  const [isManual, setIsManual] = useState(false);

  const beaconTargets = status?.beacon_targets || [];
  const discoveredBeacons = status?.discovered_beacons || [];

  const isKnownMatch = !value || 
    beaconTargets.some(b => b.uuid.toLowerCase() === value.toLowerCase() || (b.mac && b.mac.toLowerCase() === value.toLowerCase())) ||
    discoveredBeacons.some(b => b.uuid.toLowerCase() === value.toLowerCase());

  useEffect(() => {
    if (value && !isKnownMatch && !isManual) {
      setIsManual(true);
    }
  }, [value, isKnownMatch]);

  return (
    <div className={`space-y-1 font-sans ${className}`}>
      <div className="flex items-center justify-between">
        <label className="block text-[11px] text-muted font-medium truncate">{label}</label>
        <button
          type="button"
          onClick={() => setIsManual(!isManual)}
          className="text-[11px] text-violet-soft-foreground hover:opacity-80 font-mono transition flex items-center gap-0.5"
          title={isManual ? 'Pick from found beacons' : 'Enter a custom ID or address'}
        >
          {isManual ? 'Choose list' : 'Custom ID'}
        </button>
      </div>

      {isManual ? (
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="e.g. 46bc57c2-8fb0-4c2c-a13e-30f00b387701"
          className="w-full h-8 bg-surface-secondary border border-border rounded px-2.5 text-xs text-violet-soft-foreground font-mono focus:border-violet focus:outline-none box-border"
        />
      ) : (
        <select
          value={value}
          onChange={e => {
            const val = e.target.value;
            if (val === '__custom__') {
              setIsManual(true);
            } else {
              const matched = beaconTargets.find(b => b.uuid.toLowerCase() === val.toLowerCase() || (b.mac && b.mac.toLowerCase() === val.toLowerCase()));
              onChange(val, matched?.name);
            }
          }}
          className="w-full h-8 bg-surface-secondary border border-border rounded px-2 text-xs text-violet-soft-foreground font-mono focus:border-violet focus:outline-none box-border"
        >
          <option value="">{placeholder} (no filter)</option>

          {beaconTargets.length > 0 && (
            <optgroup label="Saved beacons and phones">
              {beaconTargets.map(b => (
                <option key={b.uuid || b.mac} value={b.uuid || b.mac}>
                  {b.name || 'Phone Beacon'} ({b.uuid ? `${b.uuid.substring(0, 8)}...` : b.mac}) {b.is_present ? '• Present' : ''}
                </option>
              ))}
            </optgroup>
          )}

          {discoveredBeacons.length > 0 && (
            <optgroup label="Nearby beacons">
              {discoveredBeacons.map(b => (
                <option key={b.uuid} value={b.uuid}>
                  Beacon ({b.uuid.substring(0, 8)}...) • Signal {b.rssi} dBm
                </option>
              ))}
            </optgroup>
          )}

          <option value="__custom__">Custom beacon ID or address...</option>
        </select>
      )}
    </div>
  );
};

interface BleActionSelectProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

function parseHoldSeconds(action: string): number | null {
  const m = /^hold_(\d+)s$/i.exec((action || '').trim());
  if (!m) return null;
  const sec = parseInt(m[1], 10);
  return Number.isFinite(sec) && sec >= 1 ? sec : 1;
}

export const BleActionSelect: React.FC<BleActionSelectProps> = ({
  value,
  onChange,
  label = 'Button action'
}) => {
  const selectId = useId();
  const secId = useId();
  const holdSec = parseHoldSeconds(value);
  const selectVal = holdSec !== null ? '__hold_n__' : (value || 'press');

  return (
    <div className="space-y-1 font-sans">
      <label htmlFor={selectId} className="block text-[11px] font-sans text-muted">
        {label}
      </label>
      <div className="flex items-center gap-1.5">
        <select
          id={selectId}
          value={selectVal}
          onChange={e => {
            const next = e.target.value;
            if (next === '__hold_n__') {
              onChange(`hold_${holdSec ?? 2}s`);
            } else {
              onChange(next);
            }
          }}
          className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-xs text-foreground font-sans box-border focus:outline-none focus:border-focus"
        >
          <option value="press">Press (85 ms or combo)</option>
          <option value="tap">Short tap (release under 1 s)</option>
          <option value="release">Release (any length)</option>
          <option value="hold">Hold (repeat each second)</option>
          <option value="__hold_n__">Hold for a set time...</option>
          <option value="any">Any action</option>
        </select>
        {holdSec !== null && (
          <div className="flex items-center gap-1 shrink-0">
            <label htmlFor={secId} className="sr-only">Hold time in seconds</label>
            <input
              id={secId}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={String(holdSec)}
              onChange={e => {
                const digits = e.target.value.replace(/\D+/g, '');
                const parsed = digits ? Math.max(1, Math.min(60, parseInt(digits, 10))) : 1;
                onChange(`hold_${parsed}s`);
              }}
              aria-label="Hold time in seconds"
              className="w-12 h-8 bg-surface-tertiary border border-border rounded px-1.5 text-xs text-accent font-mono text-center box-border focus:outline-none focus:border-focus"
            />
            <span className="text-[11px] text-muted font-mono">sec</span>
          </div>
        )}
      </div>
    </div>
  );
};

interface PaakPhoneSelectProps {
  value: string;
  onChange: (value: string, name?: string) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}

export const PaakPhoneSelect: React.FC<PaakPhoneSelectProps> = ({
  value,
  onChange,
  label = 'Phone filter',
  placeholder = 'Any paired phone',
  className = ''
}) => {
  const { status } = useBleStatus();
  const [isManual, setIsManual] = useState(false);

  const enrolledPhones = status?.gatt?.enrolled_phones || [];
  const connectedPhones = status?.gatt?.connected_phones || [];

  const isKnownMatch =
    !value ||
    enrolledPhones.some(
      p =>
        p.phone_id.toLowerCase() === value.toLowerCase() ||
        p.name.toLowerCase() === value.toLowerCase()
    );

  useEffect(() => {
    if (value && !isKnownMatch && !isManual) {
      setIsManual(true);
    }
  }, [value, isKnownMatch]);

  return (
    <div className={`space-y-1 font-sans ${className}`}>
      <div className="flex items-center justify-between">
        <label className="block text-[11px] text-muted font-medium truncate">{label}</label>
        <button
          type="button"
          onClick={() => setIsManual(!isManual)}
          className="text-[11px] text-violet-soft-foreground hover:opacity-80 font-mono transition flex items-center gap-0.5"
          title={isManual ? 'Pick from paired phones' : 'Enter a custom phone ID or name'}
        >
          {isManual ? 'Choose list' : 'Custom ID'}
        </button>
      </div>

      {isManual ? (
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="Phone ID (e.g. a1b2c3d4e5f6) or Name"
          className="w-full h-8 bg-surface-secondary border border-border rounded px-2.5 text-xs text-foreground font-mono focus:border-violet focus:outline-none box-border"
        />
      ) : (
        <select
          value={value}
          onChange={e => {
            const val = e.target.value;
            if (val === '__custom__') {
              setIsManual(true);
            } else {
              const matched = enrolledPhones.find(
                p => p.phone_id.toLowerCase() === val.toLowerCase()
              );
              onChange(val, matched?.name);
            }
          }}
          className="w-full h-8 bg-surface-secondary border border-border rounded px-2 text-xs text-foreground font-mono focus:border-violet focus:outline-none box-border"
        >
          <option value="">{placeholder}</option>

          {enrolledPhones.length > 0 && (
            <optgroup label="Paired phones">
              {enrolledPhones.map(p => {
                const live = connectedPhones.find(
                  c => c.authenticated && c.phone_id.toLowerCase() === p.phone_id.toLowerCase()
                );
                const stateBadge = live
                  ? `• ${(live.paak_state || 'far').toUpperCase()} (${live.rssi} dBm)`
                  : '• Offline';
                return (
                  <option key={p.phone_id} value={p.phone_id}>
                    {p.name || 'Phone'} ({p.phone_id}) {stateBadge}
                  </option>
                );
              })}
            </optgroup>
          )}

          <option value="__custom__">✎ Enter Custom Phone ID / Name...</option>
        </select>
      )}
    </div>
  );
};
