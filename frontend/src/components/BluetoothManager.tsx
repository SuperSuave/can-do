import React, { useState, useEffect, useRef } from 'react';
import { Spinner } from '@heroui/react';
import {
  Bluetooth,
  Radio,
  RefreshCw,
  Search,
  Smartphone,
  Keyboard,
  Volume2,
  VolumeX,
  Play,
  SkipForward,
  SkipBack,
  Camera,
  Plus,
  Trash2,
  Signal,
  SignalHigh,
  SignalMedium,
  SignalLow,
  ExternalLink,
  Zap,
  Info
} from 'lucide-react';
import {
  BleStatus,
  BleDeviceInfo,
  BleButtonEvent,
  BeaconTarget,
  DiscoveredBeacon
} from '../types/ble';
import { AutomationTrigger } from '../types/automation';
import { DraftNumberInput } from './DraftNumberInput';
import { deviceWs } from '../services/deviceWs';

interface BluetoothManagerProps {
  deviceHost: string;
  onSelectTriggerForAutomation?: (trigger: AutomationTrigger) => void;
}

export const BluetoothManager: React.FC<BluetoothManagerProps> = ({
  deviceHost,
  onSelectTriggerForAutomation
}) => {
  const [status, setStatus] = useState<BleStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanSecondsLeft, setScanSecondsLeft] = useState(0);
  const [recentEvents, setRecentEvents] = useState<BleButtonEvent[]>([]);
  const [activePressedButton, setActivePressedButton] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  const maxClearedTimestampRef = useRef<number>(0);
  const isClearedRef = useRef<boolean>(false);

  // Beacon & Phone Proximity state
  const [beaconName, setBeaconName] = useState('My Phone');
  const [beaconUuid, setBeaconUuid] = useState('');
  const [beaconEnterRssi, setBeaconEnterRssi] = useState(-75);
  const [beaconExitTimeout, setBeaconExitTimeout] = useState(45);
  const [savingBeacon, setSavingBeacon] = useState(false);

  const resolveUrl = (path: string) => {
    const cleanHost = (deviceHost === 'auto' || !deviceHost)
      ? (typeof window !== 'undefined' ? window.location.origin : 'http://192.168.4.1')
      : deviceHost.replace(/\/+$/, '');
    return `${cleanHost}${path.startsWith('/') ? path : `/${path}`}`;
  };

  const showNotice = (message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setNotice({ message, type });
    setTimeout(() => setNotice(null), 5000);
  };

  // Poll BLE status
  const fetchStatus = async () => {
    try {
      const res = await fetch(resolveUrl('/api/ble/status'));
      if (res.ok) {
        const data: BleStatus = await res.json();
        setStatus(data);
        if (data.scanning) {
          setScanning(true);
        }
        if (data.recent_events && data.recent_events.length > 0) {
          let events = data.recent_events;
          if (isClearedRef.current) {
            events = events.filter(ev => (ev.timestamp_ms || 0) > maxClearedTimestampRef.current);
            if (events.length > 0) {
              // Fresh events arrived since clear was pressed
              isClearedRef.current = false;
              maxClearedTimestampRef.current = 0;
            }
          }
          // Sort descending: most recent event at index 0 (top of the stream)
          const sorted = [...events].sort((a, b) => (b.timestamp_ms || 0) - (a.timestamp_ms || 0));
          setRecentEvents(sorted);
        } else if (data.recent_events && data.recent_events.length === 0) {
          isClearedRef.current = false;
          maxClearedTimestampRef.current = 0;
          setRecentEvents([]);
        } else if (data.last_event) {
          if (!isClearedRef.current || (data.last_event.timestamp_ms || 0) > maxClearedTimestampRef.current) {
            isClearedRef.current = false;
            maxClearedTimestampRef.current = 0;
            setRecentEvents(prev => {
              if (prev.length === 0 || prev[0].timestamp_ms !== data.last_event?.timestamp_ms) {
                return [data.last_event!, ...prev.slice(0, 49)];
              }
              return prev;
            });
          }
        }
      }
    } catch {
      // Offline / not reachable
    }
  };

  // Subscribe to real-time WebSocket events from CAN Do hardware
  useEffect(() => {
    const unsub = deviceWs.subscribe((msg: any) => {
      if (msg && msg.type === 'ble_event') {
        const btn = msg.combo || msg.button_name || msg.button || 'button';
        const act = (msg.action || 'press') as string;
        if (act === 'press' || act.startsWith('hold')) {
          setActivePressedButton(btn);
          setTimeout(() => setActivePressedButton(null), 600);
        }
        const eventItem: BleButtonEvent = {
          button_name: btn,
          action: act,
          combo: msg.combo,
          hold_seconds: msg.hold_seconds,
          device_name: msg.device_name || msg.name || status?.connected_device?.name || 'Bluetooth device',
          device_address: msg.address || status?.connected_device?.address || '',
          timestamp_ms: typeof msg.timestamp_ms === 'number' ? msg.timestamp_ms : Date.now()
        };
        isClearedRef.current = false;
        maxClearedTimestampRef.current = 0;
        setRecentEvents(prev => [eventItem, ...prev.slice(0, 49)]);
      } else if (msg && msg.type === 'ble_beacon') {
        setStatus(prev => {
          if (!prev || !prev.beacon_targets) return prev;
          const updatedTargets = prev.beacon_targets.map(tgt => {
            const matchUuid = msg.uuid && tgt.uuid && tgt.uuid.toLowerCase() === msg.uuid.toLowerCase();
            const matchMac = msg.mac && tgt.mac && tgt.mac.toLowerCase() === msg.mac.toLowerCase();
            if (matchUuid || matchMac) {
              return {
                ...tgt,
                is_present: msg.event === 'enter' || msg.event === 'proximity',
                rssi: typeof msg.rssi === 'number' ? msg.rssi : tgt.rssi,
                mac: msg.mac || tgt.mac,
                major: msg.major || tgt.major,
                minor: msg.minor || tgt.minor,
                last_seen_ms: Date.now()
              };
            }
            return tgt;
          });
          return { ...prev, beacon_targets: updatedTargets };
        });
      }
    });
    return () => unsub();
  }, [status]);

  useEffect(() => {
    fetchStatus();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus();
    }, 3000);
    return () => clearInterval(interval);
  }, [deviceHost]);

  // Start BLE scan
  const handleStartScan = async () => {
    setScanning(true);
    setScanSecondsLeft(10);
    try {
      const res = await fetch(resolveUrl('/api/ble/scan?duration=10'), { method: 'POST' });
      if (res.ok) {
        showNotice('Scanning for nearby devices...', 'info');
      } else {
        showNotice('Could not start the Bluetooth scan', 'error');
      }
    } catch (e: any) {
      showNotice(`Scan error: ${e.message}`, 'error');
    }
  };

  // Scan countdown timer
  useEffect(() => {
    if (!scanning || scanSecondsLeft <= 0) {
      if (scanning && scanSecondsLeft <= 0) {
        setScanning(false);
        fetchStatus();
      }
      return;
    }
    const timer = setTimeout(() => {
      setScanSecondsLeft(prev => prev - 1);
      fetchStatus();
    }, 1000);
    return () => clearTimeout(timer);
  }, [scanning, scanSecondsLeft]);

  // Connect / Pair
  const handlePair = async (address: string) => {
    setLoading(true);
    try {
      const res = await fetch(resolveUrl('/api/ble/pair'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mac: address })
      });
      if (res.ok) {
        showNotice(`Connecting to ${address}...`, 'success');
        fetchStatus();
      } else {
        showNotice('Pairing failed', 'error');
      }
    } catch (e: any) {
      showNotice(`Pairing error: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Disconnect / Unpair
  const handleUnpair = async () => {
    setLoading(true);
    try {
      const res = await fetch(resolveUrl('/api/ble/unpair'), { method: 'POST' });
      if (res.ok) {
        showNotice('Bluetooth device disconnected', 'info');
        fetchStatus();
      }
    } catch (e: any) {
      showNotice(`Unpair error: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Test event injection directly into ESP32 engine
  const handleTestEvent = async (buttonName: string, action: 'press' | 'release' = 'press') => {
    setActivePressedButton(buttonName);
    setTimeout(() => setActivePressedButton(null), 600);

    // Add to local event log
    const eventItem: BleButtonEvent = {
      button_name: buttonName,
      action,
      device_name: status?.connected_device?.name || 'Virtual Simulator',
      device_address: status?.connected_device?.address || '00:00:00:00:00:00',
      timestamp_ms: Date.now()
    };
    isClearedRef.current = false;
    maxClearedTimestampRef.current = 0;
    setRecentEvents(prev => [eventItem, ...prev.slice(0, 49)]);

    try {
      await fetch(resolveUrl('/api/ble/test_event'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ button: buttonName, action })
      });
    } catch {
      // Ignored for simulation
    }
  };

  const handleClearLog = async () => {
    let maxTs = 0;
    for (const ev of recentEvents) {
      if (ev.timestamp_ms && ev.timestamp_ms > maxTs) {
        maxTs = ev.timestamp_ms;
      }
    }
    maxClearedTimestampRef.current = maxTs;
    isClearedRef.current = true;
    setRecentEvents([]);

    try {
      await fetch(resolveUrl('/api/ble/clear_events'), { method: 'POST' });
    } catch {
      // Ignored for simulation / offline
    }
  };

  const handleCreateAutomationForButton = (button: string) => {
    if (onSelectTriggerForAutomation) {
      onSelectTriggerForAutomation({
        id: `trig_ble_${button}_${Date.now().toString(36)}`,
        source: 'ble',
        type: 'ble_button',
        ble_button: button,
        ble_action: 'press',
        ble_device: status?.connected_device?.address || ''
      });
      showNotice(`Created trigger for button '${button}'! Switch to Automations tab to complete rule.`, 'success');
    }
  };

  const handleAddBeacon = async () => {
    if (!beaconUuid.trim()) {
      showNotice('Enter a beacon ID or MAC address', 'error');
      return;
    }
    setSavingBeacon(true);
    try {
      const isMac = /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/.test(beaconUuid.trim());
      const payload = {
        name: beaconName.trim() || 'Phone Beacon',
        uuid: isMac ? '' : beaconUuid.trim(),
        mac: isMac ? beaconUuid.trim() : '',
        enter_rssi: beaconEnterRssi,
        exit_timeout_s: beaconExitTimeout
      };
      const res = await fetch(resolveUrl('/api/ble/beacons'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        showNotice(`Beacon '${payload.name}' saved`, 'success');
        setBeaconUuid('');
        fetchStatus();
      } else {
        showNotice('Could not save the beacon', 'error');
      }
    } catch {
      showNotice('Could not reach the device', 'error');
    } finally {
      setSavingBeacon(false);
    }
  };

  const handleDeleteBeacon = async (uuid: string, mac: string) => {
    try {
      await fetch(resolveUrl('/api/ble/beacons'), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid, mac })
      });
      showNotice('Beacon removed', 'info');
      fetchStatus();
    } catch {
      showNotice('Could not remove the beacon', 'error');
    }
  };

  const handleCalibrateBeacon = async (beacon: BeaconTarget, newRssi: number) => {
    try {
      const payload = {
        name: beacon.name,
        uuid: beacon.uuid || '',
        mac: beacon.mac || '',
        enter_rssi: newRssi,
        exit_timeout_s: beacon.exit_timeout_s || 45
      };
      const res = await fetch(resolveUrl('/api/ble/beacons'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        showNotice(`Calibrated '${beacon.name}' threshold to ${newRssi} dBm!`, 'success');
        fetchStatus();
      } else {
        showNotice('Could not set the near level', 'error');
      }
    } catch {
      showNotice('Could not reach the device', 'error');
    }
  };

  const handleCreateAutomationForBeacon = (beacon: BeaconTarget) => {
    if (onSelectTriggerForAutomation) {
      onSelectTriggerForAutomation({
        id: `trig_beacon_${Date.now().toString(36)}`,
        source: 'ble',
        type: 'ble_beacon',
        ble_event: 'enter',
        beacon_uuid: beacon.uuid || beacon.mac,
        target_rssi: beacon.enter_rssi
      });
      showNotice(`Created proximity trigger for '${beacon.name}'! Switch to Automations tab to complete rule.`, 'success');
    }
  };

  const handleCreateAutomationForDevice = (device: BleDeviceInfo) => {
    if (onSelectTriggerForAutomation) {
      onSelectTriggerForAutomation({
        id: `trig_ble_${Date.now().toString(36)}`,
        source: 'ble',
        type: 'ble_presence',
        ble_event: 'connected',
        ble_device: device.address,
        target_rssi: device.rssi || -75
      });
      showNotice(`Created proximity trigger for '${device.name || device.address}' (${device.rssi || -75} dBm)!`, 'success');
    }
  };

  const handleCreateAutomationForDiscoveredBeacon = (beacon: DiscoveredBeacon) => {
    if (onSelectTriggerForAutomation) {
      onSelectTriggerForAutomation({
        id: `trig_beacon_${Date.now().toString(36)}`,
        source: 'ble',
        type: 'ble_beacon',
        ble_event: 'enter',
        beacon_uuid: beacon.uuid || beacon.mac,
        target_rssi: beacon.rssi || -75
      });
      showNotice(`Created a beacon trigger (${beacon.rssi} dBm). Open Automations to finish the rule.`, 'success');
    }
  };

  const getSignalIcon = (rssi?: number) => {
    if (!rssi) return <Signal className="w-3.5 h-3.5 text-muted" />;
    if (rssi >= -60) return <SignalHigh className="w-3.5 h-3.5 text-success" />;
    if (rssi >= -75) return <SignalMedium className="w-3.5 h-3.5 text-accent" />;
    return <SignalLow className="w-3.5 h-3.5 text-warning" />;
  };

  const mediaButtons = [
    { id: 'mute', label: 'Mute', icon: VolumeX },
    { id: 'volume_up', label: 'Volume Up (+)', icon: Volume2 },
    { id: 'volume_down', label: 'Volume Down (-)', icon: Volume2 },
    { id: 'prev_track', label: 'Prev Track (<<)', icon: SkipBack },
    { id: 'play_pause', label: 'Play / Pause', icon: Play },
    { id: 'next_track', label: 'Next Track (>>)', icon: SkipForward },
    { id: 'shutter', label: 'Camera Shutter (Enter)', icon: Camera }
  ];

  const keypadButtons = [
    { id: 'key_1', label: '1' },
    { id: 'key_2', label: '2' },
    { id: 'key_3', label: '3' },
    { id: 'key_4', label: '4' },
    { id: 'key_5', label: '5' },
    { id: 'key_6', label: '6' },
    { id: 'key_7', label: '7' },
    { id: 'key_8', label: '8' },
    { id: 'key_9', label: '9' },
    { id: 'key_0', label: '0' }
  ];

  const connectedDev = status?.connected_device;

  return (
    <div className="space-y-5 select-none">
      {/* Action Notification Banner */}
      {notice && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between transition ${
            notice.type === 'success'
              ? 'bg-success-soft border-success/40 text-success-soft-foreground'
              : notice.type === 'error'
              ? 'bg-danger-soft border-danger/40 text-danger-soft-foreground'
              : 'bg-accent-soft border-accent/40 text-accent-soft-foreground'
          }`}
        >
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-muted hover:text-foreground ml-2">✕</button>
        </div>
      )}

      {/* Header & Connection Status Deck */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
        {/* Status Card */}
        <div className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span className="font-semibold">Bluetooth</span>
            <Bluetooth className="w-4 h-4 text-accent" />
          </div>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="text-lg font-bold font-mono text-accent">
              {status?.enabled ? 'ACTIVE' : 'STARTING'}
            </span>
          </div>
          <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
            <span>Remotes &amp; beacons</span>
            <span className="font-mono text-[11px] font-semibold text-foreground">
              {status?.beacon_targets?.length || 0} beacon{(status?.beacon_targets?.length || 0) === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        {/* Connected Controller Card */}
        <div className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span className="font-semibold">Paired controller</span>
            <Radio className="w-4 h-4 text-accent" />
          </div>
          <div className="flex items-baseline gap-2 mt-1">
            <span
              className={`text-lg font-bold font-mono ${
                connectedDev ? 'text-success' : 'text-muted'
              }`}
            >
              {connectedDev ? (connectedDev.name || 'Connected') : 'None connected'}
            </span>
          </div>
          <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
            <span className="font-mono">{connectedDev?.address || 'Ready to pair'}</span>
            {connectedDev && (
              <button
                type="button"
                onClick={handleUnpair}
                disabled={loading}
                className="text-[11px] text-danger hover:opacity-80 font-semibold"
              >
                Disconnect
              </button>
            )}
          </div>
        </div>

        {/* Signal & Battery Card */}
        <div className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span className="font-semibold">Signal strength</span>
            {getSignalIcon(connectedDev?.rssi)}
          </div>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="text-lg font-bold font-mono text-foreground">
              {connectedDev && connectedDev.rssi ? `${connectedDev.rssi} dBm` : '--'}
            </span>
            {connectedDev?.battery_pct !== undefined && connectedDev.battery_pct >= 0 && (
              <span className="text-xs font-mono text-success">
                ({connectedDev.battery_pct}% batt)
              </span>
            )}
          </div>
          <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between flex-wrap gap-1">
            <span>Automations</span>
            {connectedDev && onSelectTriggerForAutomation ? (
              <button
                type="button"
                onClick={() => handleCreateAutomationForDevice(connectedDev)}
                className="text-violet-soft-foreground bg-violet-soft hover:bg-violet-soft-hover border border-violet/40 rounded px-1.5 py-0.5 text-[11px] font-semibold transition flex items-center gap-1 cursor-pointer"
                title="Create a rule that starts from this controller or keypad"
              >
                + Rule ({connectedDev.rssi || -75} dBm)
              </button>
            ) : (
              <span className="text-accent font-mono text-[11px]">Home Assistant ready</span>
            )}
          </div>
        </div>
      </div>

      {/* Device Discovery & Scanner Bar */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-xs font-bold text-muted uppercase tracking-wider flex items-center gap-2">
              <Search className="w-4 h-4 text-accent" />
              Find Bluetooth controllers
            </h2>
            <p className="text-xs text-muted mt-0.5">
              Put your steering wheel button, media remote, or keypad in pairing mode, then scan
            </p>
          </div>

          <button
            type="button"
            onClick={handleStartScan}
            disabled={scanning}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs shadow transition cursor-pointer"
          >
            {scanning ? <Spinner size="sm" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{scanning ? `Scanning (${scanSecondsLeft}s)...` : 'Scan'}</span>
          </button>
        </div>

        {/* Discovered Devices List */}
        {status?.discovered_devices && status.discovered_devices.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2">
            {status.discovered_devices.map(device => {
              const isCurrent = connectedDev?.address === device.address;
              return (
                <div
                  key={device.address}
                  className={`p-3 rounded-xl border flex items-center justify-between transition ${
                    isCurrent
                      ? 'bg-accent-soft border-accent/50 shadow-sm'
                      : 'bg-surface-secondary border-border hover:border-border-secondary'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-foreground truncate">
                        {device.name || `Bluetooth device [${device.address.slice(-8)}]`}
                      </span>
                      {getSignalIcon(device.rssi)}
                    </div>
                    <div className="text-[11px] font-mono text-muted mt-0.5">
                      {device.address} • {device.rssi} dBm
                    </div>
                  </div>

                  {isCurrent ? (
                    <span className="px-2 py-0.5 rounded bg-success-soft text-success-soft-foreground text-[11px] font-semibold border border-success/40">
                      Connected
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handlePair(device.address)}
                      disabled={loading}
                      className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-accent hover:bg-accent-hover text-accent-foreground transition"
                    >
                      Pair
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-surface-secondary border border-dashed border-border text-center text-xs text-muted">
            {scanning
              ? 'Scanning for Bluetooth devices...'
              : 'No Bluetooth devices found. Put your remote in pairing mode and click Scan.'}
          </div>
        )}
      </div>

      {/* Button Simulation & Live Testing Panel */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xs font-bold text-muted uppercase tracking-wider flex items-center gap-2">
              <Zap className="w-4 h-4 text-warning" />
              Test buttons
            </h2>
            <p className="text-xs text-muted mt-0.5">
              Press a button on your remote or click a button below to test your rules
            </p>
          </div>
        </div>

        {/* Media / Shutter Buttons */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">
            Media and steering buttons
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
            {mediaButtons.map(btn => {
              const Icon = btn.icon;
              const isPressed = activePressedButton === btn.id;
              return (
                <div key={btn.id} className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={() => handleTestEvent(btn.id, 'press')}
                    className={`p-2.5 rounded-xl border text-center flex flex-col items-center justify-center gap-1.5 transition cursor-pointer ${
                      isPressed
                        ? 'bg-accent text-accent-foreground border-accent scale-95 shadow-md ring-2 ring-focus/50'
                        : 'bg-surface-secondary text-foreground hover:bg-default-hover border-border'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${isPressed ? 'text-accent-foreground' : 'text-accent'}`} />
                    <span className="text-[11px] font-semibold leading-tight line-clamp-1">{btn.label}</span>
                  </button>

                  {onSelectTriggerForAutomation && (
                    <button
                      type="button"
                      onClick={() => handleCreateAutomationForButton(btn.id)}
                      className="text-[11px] text-muted hover:text-accent text-center transition"
                      title="Use in automation rule"
                    >
                      + Rule
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Macro Keypad (1 - 9) */}
        <div className="space-y-1.5 pt-4 border-t border-separator">
          <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">
            Keypad (keys 1–9)
          </span>
          <div className="grid grid-cols-3 sm:grid-cols-9 gap-2">
            {keypadButtons.map(btn => {
              const isPressed = activePressedButton === btn.id;
              return (
                <div key={btn.id} className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={() => handleTestEvent(btn.id, 'press')}
                    className={`py-2 px-1 rounded-xl border text-center font-mono font-bold text-sm transition cursor-pointer ${
                      isPressed
                        ? 'bg-warning text-warning-foreground border-warning scale-95 shadow-md ring-2 ring-warning/50'
                        : 'bg-surface-secondary text-foreground hover:bg-default-hover border-border'
                    }`}
                  >
                    {btn.label}
                  </button>
                  {onSelectTriggerForAutomation && (
                    <button
                      type="button"
                      onClick={() => handleCreateAutomationForButton(btn.id)}
                      className="text-[11px] text-muted hover:text-warning text-center transition"
                    >
                      + Rule
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* BLE Beacon & Phone Proximity Manager Card */}
      <div className="can-do-card p-4 sm:p-5 space-y-4 !border-violet/35">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-separator pb-4">
          <div className="flex items-center gap-2">
            <Radio className="w-5 h-5 text-violet-soft-foreground" />
            <div>
              <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                Bluetooth beacons and key fobs
              </h2>
              <p className="text-xs text-muted mt-0.5">
                Start rules when your phone or Bluetooth key fob comes close to the car or moves away. No pairing needed.
              </p>
            </div>
          </div>
        </div>

        {/* Add Beacon Target Form */}
        {(() => {
          const heardBeacon = beaconUuid.trim() ? (
            status?.discovered_beacons?.find(b =>
              (b.uuid && b.uuid.toLowerCase() === beaconUuid.trim().toLowerCase()) ||
              (b.mac && b.mac.toLowerCase() === beaconUuid.trim().toLowerCase())
            ) ||
            status?.beacon_targets?.find(t =>
              (t.uuid && t.uuid.toLowerCase() === beaconUuid.trim().toLowerCase()) ||
              (t.mac && t.mac.toLowerCase() === beaconUuid.trim().toLowerCase())
            ) ||
            status?.paired_devices?.find(d =>
              d.address && d.address.toLowerCase() === beaconUuid.trim().toLowerCase()
            ) ||
            (status?.connected_device && status.connected_device.address?.toLowerCase() === beaconUuid.trim().toLowerCase()
              ? status.connected_device
              : undefined)
          ) : undefined;
          const liveHeardRssi = heardBeacon?.rssi;

          return (
            <div className="p-3.5 rounded-xl bg-surface-secondary border border-border space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-xs font-bold text-violet-soft-foreground uppercase tracking-wider block">
                  Add or track a phone or key fob
                </span>
                {liveHeardRssi !== undefined && liveHeardRssi !== 0 && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-violet-soft text-violet-soft-foreground border border-violet/40 animate-pulse">
                    <Signal className="w-3 h-3 text-violet-soft-foreground" />
                    Live signal: {liveHeardRssi} dBm
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-muted mb-1">Name</label>
                  <input
                    type="text"
                    value={beaconName}
                    onChange={e => setBeaconName(e.target.value)}
                    placeholder="e.g. My iPhone"
                    className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-muted mb-1">
                    Beacon ID (UUID) for a phone, or address (MAC) for a key fob
                  </label>
                  <input
                    type="text"
                    value={beaconUuid}
                    onChange={e => setBeaconUuid(e.target.value)}
                    placeholder="e.g. 2F234454-CF6D-4A0F-ADF2-F4911BA9FFA6"
                    className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground font-mono text-[11px] placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] text-muted">Near threshold (signal)</label>
                    {liveHeardRssi !== undefined && liveHeardRssi !== 0 && (
                      <button
                        type="button"
                        onClick={() => setBeaconEnterRssi(liveHeardRssi)}
                        className="text-[11px] text-violet-soft-foreground hover:opacity-80 underline font-mono flex items-center gap-0.5 cursor-pointer"
                        title="Use the current signal"
                      >
                        📍 Use {liveHeardRssi} dBm
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <DraftNumberInput
                      integer
                      min={-120}
                      max={0}
                      fallback={-75}
                      value={beaconEnterRssi}
                      onCommit={val => setBeaconEnterRssi(val)}
                      className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground font-mono focus:outline-none focus:border-focus"
                    />
                    <button
                      type="button"
                      onClick={handleAddBeacon}
                      disabled={savingBeacon}
                      className="px-3 py-1.5 rounded-lg bg-violet hover:bg-violet/90 text-violet-foreground font-bold text-xs whitespace-nowrap transition cursor-pointer"
                    >
                      {savingBeacon ? 'Saving...' : 'Add'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Stand-and-Calibrate Banner */}
              {liveHeardRssi !== undefined && liveHeardRssi !== 0 && (
                <div className="p-2.5 rounded-lg bg-violet-soft border border-violet/40 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <Signal className="w-4 h-4 text-violet-soft-foreground animate-pulse shrink-0" />
                    <div>
                      <div className="text-purple-700 dark:text-purple-200 font-semibold text-[11px]">
                        Signal strength: <strong className="font-mono text-foreground text-xs">{liveHeardRssi} dBm</strong>
                      </div>
                      <div className="text-[11px] text-muted">
                        Stand where the rule should start, then click Use current.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBeaconEnterRssi(liveHeardRssi)}
                    className="px-3 py-1.5 rounded-lg bg-violet hover:bg-violet/90 active:scale-95 text-violet-foreground font-bold text-xs shrink-0 transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <span>📍 Use current</span>
                    <span className="font-mono text-[11px] opacity-90">({liveHeardRssi} dBm)</span>
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {/* Configured Target Beacons List */}
        <div className="space-y-2">
          <span className="text-xs font-bold text-muted uppercase tracking-wider block">
            Saved beacons ({status?.beacon_targets?.length || 0})
          </span>
          {(!status?.beacon_targets || status.beacon_targets.length === 0) ? (
            <div className="p-3 rounded-xl bg-surface-secondary border border-border text-muted text-xs italic text-center">
              No beacons saved yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {status.beacon_targets.map((tgt, i) => (
                <div key={i} className="p-3 rounded-xl bg-surface-secondary border border-border flex items-center justify-between gap-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-foreground truncate">{tgt.name}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold font-mono border ${
                        tgt.is_present
                          ? 'bg-success-soft text-success-soft-foreground border-success/40'
                          : 'bg-surface-tertiary text-muted border-border'
                      }`}>
                        {tgt.is_present ? 'NEAR CAR' : 'AWAY'}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-muted truncate">
                      {tgt.uuid ? `UUID: ${tgt.uuid}` : `MAC: ${tgt.mac}`}
                    </div>
                    <div className="text-[11px] text-muted flex items-center gap-2 flex-wrap">
                      <span>Near at: {tgt.enter_rssi} dBm</span>
                      {tgt.rssi && tgt.rssi !== -100 ? (
                        <span className={`font-bold flex items-center gap-1 font-mono ${
                          tgt.is_present ? 'text-success' : 'text-warning'
                        }`}>
                          <Signal className={`w-3 h-3 ${tgt.is_present ? 'animate-pulse' : ''}`} />
                          {tgt.is_present ? `Live: ${tgt.rssi} dBm` : `Last seen: ${tgt.rssi} dBm ${tgt.rssi < tgt.enter_rssi ? '(Too far)' : '(Timed out)'}`}
                        </span>
                      ) : (
                        <span className="text-muted italic">Not seen yet</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    {tgt.rssi && tgt.rssi !== -100 ? (
                      <button
                        type="button"
                        onClick={() => handleCalibrateBeacon(tgt, tgt.rssi!)}
                        className="px-2 py-1 rounded bg-violet-soft hover:bg-violet-soft-hover text-violet-soft-foreground border border-violet/40 text-[11px] font-bold transition flex items-center gap-1 cursor-pointer"
                        title="Set the near level from the current signal"
                      >
                        📍 Use current ({tgt.rssi} dBm)
                      </button>
                    ) : null}
                    {onSelectTriggerForAutomation && (
                      <button
                        type="button"
                        onClick={() => handleCreateAutomationForBeacon(tgt)}
                        className="px-2 py-1 rounded bg-surface-tertiary hover:bg-default-hover text-violet-soft-foreground border border-border text-[11px] font-semibold transition"
                        title="Create a rule for this beacon"
                      >
                        + Rule
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteBeacon(tgt.uuid, tgt.mac)}
                      className="p-1 text-muted hover:text-danger transition"
                      title="Remove beacon"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recently Discovered Beacons In Range */}
        {status?.discovered_beacons && status.discovered_beacons.length > 0 && (
          <div className="p-3 rounded-xl bg-violet-soft border border-violet/35 space-y-2">
            <span className="text-[11px] font-bold text-violet-soft-foreground flex items-center gap-1.5">
              <Signal className="w-3.5 h-3.5 text-violet-soft-foreground" />
              Nearby beacons (click Track):
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
              {status.discovered_beacons.map((b, idx) => (
                <div key={idx} className="p-2 rounded bg-surface-secondary border border-border flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-foreground text-[11px] truncate">{b.uuid}</div>
                    <div className="text-muted text-[11px] flex items-center gap-1.5">
                      <span className="text-violet-soft-foreground font-bold">Signal: {b.rssi} dBm</span>
                      {b.major ? <span>• Major: {b.major}</span> : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onSelectTriggerForAutomation && (
                      <button
                        type="button"
                        onClick={() => handleCreateAutomationForDiscoveredBeacon(b)}
                        className="px-2 py-1 rounded bg-surface-tertiary hover:bg-default-hover text-violet-soft-foreground border border-border font-sans text-[11px] font-bold transition cursor-pointer"
                        title="Create a rule for this beacon"
                      >
                        + Rule
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setBeaconUuid(b.uuid || b.mac);
                        setBeaconName(b.major ? `iBeacon ${b.major}` : 'Phone Beacon');
                        if (b.rssi) setBeaconEnterRssi(b.rssi);
                      }}
                      className="px-2 py-1 rounded bg-violet hover:bg-violet/90 text-violet-foreground font-sans text-[11px] font-bold shrink-0 transition flex items-center gap-1 cursor-pointer"
                      title={`Track with the current signal (${b.rssi} dBm)`}
                    >
                      <span>Track</span>
                      <span className="opacity-90 font-mono text-[11px]">({b.rssi} dBm)</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Live Event Log & Guides Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Live Event Feed */}
        <div className="can-do-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-muted uppercase tracking-wider">
              Recent button presses
            </span>
            <button
              type="button"
              onClick={handleClearLog}
              className="text-[11px] text-muted hover:text-danger transition inline-flex items-center gap-1 font-medium"
              aria-label="Clear button history"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          </div>

          <div className="h-44 overflow-y-auto bg-surface-secondary rounded-xl p-2.5 font-mono text-xs space-y-1.5 border border-border">
            {recentEvents.length === 0 ? (
              <div className="text-muted text-center pt-8 italic text-[11px]">
                No button presses yet. Press a button on your controller or use the test buttons above.
              </div>
            ) : (
              recentEvents.map((evt, idx) => (
                <div key={idx} className="flex items-center justify-between text-[11px] p-1 rounded hover:bg-surface-tertiary">
                  <div className="flex items-center gap-2">
                    <span className="text-accent font-bold">{evt.button_name}</span>
                    <span className="px-1 py-0.2 rounded bg-surface-tertiary text-foreground border border-border text-[11px]">
                      {evt.action}
                    </span>
                  </div>
                  <span className="text-muted text-[11px]">
                    {evt.timestamp_ms
                      ? evt.timestamp_ms > 1000000000000
                        ? new Date(evt.timestamp_ms).toLocaleTimeString()
                        : `${(evt.timestamp_ms / 1000).toFixed(1)}s`
                      : '--'}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Android Phone Testing Guide Card */}
        <div className="can-do-card p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-muted uppercase tracking-wider">
            <Smartphone className="w-4 h-4 text-success" />
            <span>Test with an Android phone</span>
          </div>

          <div className="text-xs text-foreground space-y-2 leading-relaxed">
            <p>
              You can test without a remote. An Android phone can act as a Bluetooth keyboard or remote:
            </p>
            <ol className="list-decimal list-inside space-y-1.5 text-[11px] text-muted">
              <li>
                Install a free Bluetooth keyboard app on Android (for example, <strong className="text-foreground">"Serverless Bluetooth Keyboard & Mouse"</strong>).
              </li>
              <li>
                Open the app and turn on Bluetooth. The app then shows up as a Bluetooth keyboard.
              </li>
              <li>
                Click <strong className="text-accent">"Scan"</strong> above, select your phone, and click <strong className="text-foreground">Pair</strong>.
              </li>
              <li>
                Press the volume keys or tap any number on the app. The device receives the key press and runs your automation.
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BluetoothManager;
