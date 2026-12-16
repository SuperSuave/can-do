import React, { useState, useEffect, useRef } from 'react';
import { Spinner } from '@heroui/react';
import {
  Bluetooth,
  Radio,
  RefreshCw,
  Search,
  CheckCircle2,
  XCircle,
  AlertTriangle,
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
  Info,
  ShieldCheck,
  SlidersHorizontal,
  Clock,
  UserPlus
} from 'lucide-react';
import {
  BleStatus,
  BleDeviceInfo,
  BleButtonEvent,
  BeaconTarget,
  DiscoveredBeacon,
  BleGattEnrolledPhone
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

  // Companion Phone (BLE GATT) state
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingSecondsLeft, setPairingSecondsLeft] = useState(0);
  const [pairingLiveMsg, setPairingLiveMsg] = useState('');
  const [editingPhoneId, setEditingPhoneId] = useState<string | null>(null);
  const [editPhoneName, setEditPhoneName] = useState('');
  const [editPaakEnabled, setEditPaakEnabled] = useState(true);
  const [editAutoLock, setEditAutoLock] = useState(true);
  const [editAutoUnlock, setEditAutoUnlock] = useState(false);
  const [editEnterRssi, setEditEnterRssi] = useState(-64);
  const [editExitRssi, setEditExitRssi] = useState(-82);
  const [editExitTimeout, setEditExitTimeout] = useState(10);
  const [savingPhoneId, setSavingPhoneId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingPhoneId, setRevokingPhoneId] = useState<string | null>(null);
  const prevPairingOpenRef = useRef<boolean>(false);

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
        if (data.gatt) {
          const isOpen = Boolean(data.gatt.pairing_mode);
          const rem = typeof data.gatt.pairing_remaining_s === 'number' ? data.gatt.pairing_remaining_s : 0;
          setPairingSecondsLeft(isOpen ? rem : 0);
          if (isOpen !== prevPairingOpenRef.current) {
            prevPairingOpenRef.current = isOpen;
            setPairingLiveMsg(isOpen ? 'Companion phone pairing mode is open.' : 'Companion phone pairing mode is closed.');
          }
        }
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
          device_name: msg.device_name || msg.name || status?.connected_device?.name || 'BLE Device',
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
        showNotice('Scanning for nearby Bluetooth buttons and keyboards...', 'info');
      } else {
        showNotice('Failed to initiate BLE scan', 'error');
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

  // Companion Phone Pairing Mode 1s local countdown + prompt refresh when pairing is open
  const isPairingOpen = Boolean(status?.gatt?.pairing_mode);
  useEffect(() => {
    if (!isPairingOpen) return;
    const tick = setInterval(() => {
      setPairingSecondsLeft(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus();
    }, 2000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [isPairingOpen, deviceHost]);

  const handleSetPairingMode = async (duration_s: number) => {
    setPairingBusy(true);
    try {
      const res = await fetch(resolveUrl('/api/ble/gatt/pairing_mode'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration_s })
      });
      if (res.ok) {
        if (duration_s > 0) {
          setPairingSecondsLeft(duration_s);
          showNotice(`Companion phone pairing mode opened for ${duration_s}s`, 'success');
        } else {
          setPairingSecondsLeft(0);
          showNotice('Companion phone pairing mode closed', 'info');
        }
        await fetchStatus();
      } else {
        showNotice('Failed to update companion phone pairing mode', 'error');
      }
    } catch (e: any) {
      showNotice(`Pairing mode error: ${e.message}`, 'error');
    } finally {
      setPairingBusy(false);
    }
  };

  const openPhoneTuning = (phone: BleGattEnrolledPhone) => {
    if (editingPhoneId === phone.phone_id) {
      setEditingPhoneId(null);
      return;
    }
    setEditingPhoneId(phone.phone_id);
    setEditPhoneName(phone.name);
    setEditPaakEnabled(phone.paak_enabled);
    setEditAutoLock(phone.auto_lock ?? true);
    setEditAutoUnlock(phone.auto_unlock ?? false);
    setEditEnterRssi(phone.enter_rssi);
    setEditExitRssi(phone.exit_rssi);
    setEditExitTimeout(phone.exit_timeout_s);
    setConfirmRevokeId(null);
  };

  const handleSavePhoneTuning = async (e: React.FormEvent, phoneId: string) => {
    e.preventDefault();
    setSavingPhoneId(phoneId);
    try {
      const res = await fetch(resolveUrl('/api/ble/gatt/phones'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone_id: phoneId,
          name: editPhoneName.trim() || 'Phone',
          paak_enabled: editPaakEnabled,
          auto_lock: editAutoLock,
          auto_unlock: editAutoUnlock,
          enter_rssi: editEnterRssi,
          exit_rssi: editExitRssi,
          exit_timeout_s: editExitTimeout
        })
      });
      if (res.ok) {
        showNotice(`Saved PaaK tuning for '${editPhoneName.trim() || phoneId}'`, 'success');
        setEditingPhoneId(null);
        await fetchStatus();
      } else {
        showNotice('Failed to save phone tuning', 'error');
      }
    } catch (err: any) {
      showNotice(`Save tuning error: ${err.message}`, 'error');
    } finally {
      setSavingPhoneId(null);
    }
  };

  const handleRevokePhone = async (phoneId: string, phoneName: string) => {
    setRevokingPhoneId(phoneId);
    try {
      const res = await fetch(resolveUrl('/api/ble/gatt/phones'), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone_id: phoneId })
      });
      if (res.ok) {
        showNotice(`Revoked companion phone '${phoneName}'`, 'info');
        if (editingPhoneId === phoneId) setEditingPhoneId(null);
        setConfirmRevokeId(null);
        await fetchStatus();
      } else {
        showNotice('Failed to revoke companion phone', 'error');
      }
    } catch (err: any) {
      showNotice(`Revoke error: ${err.message}`, 'error');
    } finally {
      setRevokingPhoneId(null);
    }
  };

  const formatCountdown = (sec: number) => {
    const clamped = Math.max(0, Math.floor(sec));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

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
      showNotice('Please enter a Beacon UUID or MAC address', 'error');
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
        showNotice(`Beacon target '${payload.name}' saved!`, 'success');
        setBeaconUuid('');
        fetchStatus();
      } else {
        showNotice('Failed to save beacon target', 'error');
      }
    } catch {
      showNotice('Error connecting to device', 'error');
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
      showNotice('Beacon target removed', 'info');
      fetchStatus();
    } catch {
      showNotice('Failed to delete beacon', 'error');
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
        showNotice('Failed to calibrate beacon threshold', 'error');
      }
    } catch {
      showNotice('Error connecting to device', 'error');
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
      showNotice(`Created proximity trigger for iBeacon (${beacon.rssi} dBm)! Switch to Automations tab to complete rule.`, 'success');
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
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between transition-all ${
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
              {status?.enabled
                ? (status.gatt?.enabled ? 'DUAL-ROLE ACTIVE' : 'CENTRAL ACTIVE')
                : 'INITIALIZING'}
            </span>
          </div>
          {status?.gatt?.enabled && (
            <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
              <span>Companion GATT</span>
              <span className={`font-mono text-[10px] font-semibold ${
                status.gatt.pairing_mode
                  ? 'text-warning'
                  : status.gatt.advertising
                  ? 'text-success'
                  : 'text-muted'
              }`}>
                {status.gatt.pairing_mode
                  ? 'PAIRING OPEN'
                  : status.gatt.advertising
                  ? 'ADVERTISING'
                  : 'IDLE'}
              </span>
            </div>
          )}
        </div>

        {/* Connected Controller Card */}
        <div className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span className="font-semibold">Paired Device</span>
            <Radio className="w-4 h-4 text-accent" />
          </div>
          <div className="flex items-baseline gap-2 mt-1">
            <span
              className={`text-lg font-bold font-mono ${
                connectedDev ? 'text-success' : 'text-muted'
              }`}
            >
              {connectedDev ? (connectedDev.name || 'CONNECTED') : 'NO DEVICE'}
            </span>
          </div>
          <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
            <span className="font-mono">{connectedDev?.address || 'Ready for pairing'}</span>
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
            <span className="font-semibold">Link Quality</span>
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
            <span>Automations Hook</span>
            {connectedDev && onSelectTriggerForAutomation ? (
              <button
                type="button"
                onClick={() => handleCreateAutomationForDevice(connectedDev)}
                className="text-purple-600 dark:text-purple-300 bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/40 rounded px-1.5 py-0.5 text-[10px] font-semibold transition flex items-center gap-1 cursor-pointer"
                title="Create an automation triggered by this connected controller / keypad"
              >
                + Proximity Rule ({connectedDev.rssi || -75} dBm)
              </button>
            ) : (
              <span className="text-accent font-mono text-[10px]">HA Auto-Discovery Ready</span>
            )}
          </div>
        </div>
      </div>

      {/* Companion Phones & Phone-as-a-Key (BLE GATT) */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-separator pb-4">
          <div className="flex items-start gap-2.5 min-w-0">
            <Smartphone className="w-5 h-5 text-accent shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2 flex-wrap">
                <span>Companion Phones &amp; Phone-as-a-Key (BLE GATT)</span>
                {status?.gatt?.enabled ? (
                  status.gatt.pairing_mode ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-warning-soft text-warning-soft-foreground border border-warning/40 inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" aria-hidden="true" />
                      {pairingSecondsLeft > 0 ? `PAIRING ${formatCountdown(pairingSecondsLeft)}` : 'FIRST-BOOT PAIRING OPEN'}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-success-soft text-success-soft-foreground border border-success/40">
                      {status.gatt.advertising ? 'GATT READY' : 'GATT STANDBY'}
                    </span>
                  )
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-surface-tertiary text-muted border border-border">
                    UNAVAILABLE
                  </span>
                )}
              </h3>
              <p className="text-[11px] text-muted mt-0.5">
                Enroll your phone for offline BLE vehicle control, Wi-Fi provisioning, and encrypted Phone-as-a-Key proximity
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {status?.gatt?.pairing_mode ? (
              <button
                type="button"
                onClick={() => handleSetPairingMode(0)}
                disabled={pairingBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-surface-tertiary hover:bg-default-hover border border-border text-foreground font-semibold text-xs transition cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5 text-danger" aria-hidden="true" />
                <span>Close Pairing</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleSetPairingMode(120)}
                disabled={pairingBusy || !status?.gatt?.enabled}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs shadow transition cursor-pointer"
              >
                {pairingBusy ? <Spinner size="sm" /> : <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>Pair Companion Phone</span>
              </button>
            )}
          </div>
        </div>

        {/* Screen-reader polite status announcement for pairing mode state changes */}
        <div role="status" aria-live="polite" className="sr-only">
          {pairingLiveMsg}
        </div>

        {/* Active Pairing Mode Countdown Banner */}
        {status?.gatt?.pairing_mode && (
          <div className="p-3 rounded-xl bg-warning-soft border border-warning/40 text-warning-soft-foreground text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  {pairingSecondsLeft > 0
                    ? `Pairing window open — ${formatCountdown(pairingSecondsLeft)} remaining`
                    : 'First-boot pairing window open until a companion phone enrolls'}
                </span>
              </div>
              <p className="text-[11px] opacity-90">
                Open the CAN Do Companion app on your phone and tap Connect. Pairing closes automatically once enrolled.
              </p>
            </div>
            {pairingSecondsLeft > 0 && (
              <span className="font-mono text-base font-bold px-2.5 py-1 rounded-lg bg-surface-primary/60 border border-warning/40 self-start sm:self-center">
                {formatCountdown(pairingSecondsLeft)}
              </span>
            )}
          </div>
        )}

        {/* Unauthenticated handshake indicator */}
        {(() => {
          const pendingConns = (status?.gatt?.connected_phones || []).filter(c => !c.authenticated);
          if (pendingConns.length === 0) return null;
          return (
            <div className="px-3 py-2 rounded-lg bg-accent-soft border border-accent/30 text-accent-soft-foreground text-[11px] flex items-center gap-2">
              <Spinner size="sm" />
              <span>
                {pendingConns.length} BLE client{pendingConns.length > 1 ? 's' : ''} negotiating encryption / authentication...
              </span>
            </div>
          );
        })()}

        {/* Enrolled Companion Phones List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-muted uppercase tracking-wider">
              Enrolled Companion Phones ({status?.gatt?.enrolled_phones?.length || 0})
            </h4>
            {status?.gatt?.connected_phones && status.gatt.connected_phones.some(c => c.authenticated) && (
              <span className="text-[10px] font-mono text-success font-semibold">
                {status.gatt.connected_phones.filter(c => c.authenticated).length} connected
              </span>
            )}
          </div>

          {(!status?.gatt?.enrolled_phones || status.gatt.enrolled_phones.length === 0) ? (
            <div className="p-4 rounded-xl bg-surface-secondary border border-dashed border-border text-center text-xs text-muted">
              No companion phones enrolled yet. Click <strong className="text-foreground">Pair Companion Phone</strong> above to enroll your phone.
            </div>
          ) : (
            <ul className="space-y-2.5" role="list">
              {status.gatt.enrolled_phones.map(phone => {
                const liveConn = status.gatt?.connected_phones?.find(
                  c => c.authenticated && c.phone_id === phone.phone_id
                );
                const isEditing = editingPhoneId === phone.phone_id;
                const isConfirmingRevoke = confirmRevokeId === phone.phone_id;
                const panelId = `gatt-phone-tune-${phone.phone_id}`;
                const hysteresisInvalid = isEditing && editExitRssi >= editEnterRssi;
                const liveRssiValid = liveConn && liveConn.rssi !== 0 && liveConn.rssi > -100;
                const paakState = liveConn?.paak_state || 'away';

                return (
                  <li
                    key={phone.phone_id}
                    className={`p-3.5 rounded-xl border transition-all space-y-3 ${
                      liveConn
                        ? 'bg-surface-secondary border-success/40'
                        : 'bg-surface-secondary border-border'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-foreground truncate">{phone.name}</span>
                          <span className="text-[10px] font-mono text-muted">{phone.phone_id}</span>

                          {/* Connection badge */}
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold font-mono border inline-flex items-center gap-1 ${
                              liveConn
                                ? 'bg-success-soft text-success-soft-foreground border-success/40'
                                : 'bg-surface-tertiary text-muted border-border'
                            }`}
                          >
                            {liveConn ? (
                              <>
                                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                <span>CONNECTED</span>
                              </>
                            ) : (
                              <span>OFFLINE</span>
                            )}
                          </span>

                          {/* PaaK state badge */}
                          {phone.paak_enabled ? (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold font-mono border ${
                                paakState === 'near'
                                  ? 'bg-success-soft text-success-soft-foreground border-success/40'
                                  : paakState === 'far'
                                  ? 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                                  : 'bg-surface-tertiary text-muted border-border'
                              }`}
                            >
                              PaaK: {paakState.toUpperCase()}
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-surface-tertiary text-muted border border-border">
                              PaaK OFF
                            </span>
                          )}

                          {phone.paak_enabled && (phone.auto_lock ?? true) && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-accent-soft text-accent-soft-foreground border border-accent/30">
                              Auto-Lock
                            </span>
                          )}
                          {phone.paak_enabled && phone.auto_unlock && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-accent-soft text-accent-soft-foreground border border-accent/30">
                              Auto-Unlock
                            </span>
                          )}
                        </div>

                        <div className="text-[11px] text-muted flex items-center gap-3 flex-wrap">
                          {liveConn ? (
                            <span className="inline-flex items-center gap-1 font-mono text-foreground font-semibold">
                              {getSignalIcon(liveRssiValid ? liveConn.rssi : undefined)}
                              <span>{liveRssiValid ? `${liveConn.rssi} dBm` : 'RSSI pending'}</span>
                            </span>
                          ) : null}
                          <span className="font-mono text-[10px]">
                            Enter ≥ {phone.enter_rssi} dBm • Exit ≤ {phone.exit_rssi} dBm • Timeout {phone.exit_timeout_s}s
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                        <button
                          type="button"
                          onClick={() => openPhoneTuning(phone)}
                          aria-expanded={isEditing}
                          aria-controls={panelId}
                          aria-label={`Tune ${phone.name}`}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                            isEditing
                              ? 'bg-accent-soft text-accent-soft-foreground border-accent/40'
                              : 'bg-surface-tertiary hover:bg-default-hover text-foreground border-border'
                          }`}
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{isEditing ? 'Close' : 'Tune'}</span>
                        </button>

                        {isConfirmingRevoke ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleRevokePhone(phone.phone_id, phone.name)}
                              disabled={revokingPhoneId === phone.phone_id}
                              aria-label={`Confirm revoke ${phone.name}`}
                              className="px-2.5 py-1.5 rounded-lg bg-danger text-danger-foreground text-xs font-bold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                            >
                              {revokingPhoneId === phone.phone_id ? 'Revoking...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(null)}
                              className="px-2 py-1.5 rounded-lg bg-surface-tertiary hover:bg-default-hover border border-border text-xs font-semibold text-foreground transition cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeId(phone.phone_id)}
                            aria-label={`Revoke ${phone.name}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-tertiary hover:bg-danger-soft text-muted hover:text-danger border border-border hover:border-danger/40 text-xs font-semibold transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Revoke</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Expandable Per-Phone RSSI & PaaK Tuning Form */}
                    {isEditing && (
                      <form
                        id={panelId}
                        onSubmit={e => handleSavePhoneTuning(e, phone.phone_id)}
                        className="pt-3 border-t border-separator space-y-3"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                          <div>
                            <label htmlFor={`phone-name-${phone.phone_id}`} className="block text-[10px] font-semibold text-muted mb-1">
                              Phone Name
                            </label>
                            <input
                              id={`phone-name-${phone.phone_id}`}
                              name="name"
                              type="text"
                              maxLength={32}
                              value={editPhoneName}
                              onChange={e => setEditPhoneName(e.target.value)}
                              className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <label htmlFor={`phone-enter-${phone.phone_id}`} className="block text-[10px] font-semibold text-muted">
                                Enter RSSI (-95 to -35 dBm)
                              </label>
                              {liveRssiValid && (
                                <button
                                  type="button"
                                  onClick={() => setEditEnterRssi(Math.max(-95, Math.min(-35, liveConn.rssi)))}
                                  className="text-[10px] text-accent hover:opacity-80 underline font-mono cursor-pointer"
                                >
                                  Use {liveConn.rssi}
                                </button>
                              )}
                            </div>
                            <DraftNumberInput
                              id={`phone-enter-${phone.phone_id}`}
                              name="enter_rssi"
                              integer
                              min={-95}
                              max={-35}
                              fallback={-64}
                              value={editEnterRssi}
                              onCommit={val => setEditEnterRssi(val)}
                              className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground font-mono focus:outline-none focus:border-focus"
                            />
                          </div>

                          <div>
                            <label htmlFor={`phone-exit-${phone.phone_id}`} className="block text-[10px] font-semibold text-muted mb-1">
                              Exit RSSI (-100 to -45 dBm)
                            </label>
                            <DraftNumberInput
                              id={`phone-exit-${phone.phone_id}`}
                              name="exit_rssi"
                              integer
                              min={-100}
                              max={-45}
                              fallback={-82}
                              aria-invalid={hysteresisInvalid ? 'true' : undefined}
                              aria-describedby={hysteresisInvalid ? `phone-hyst-err-${phone.phone_id}` : undefined}
                              value={editExitRssi}
                              onCommit={val => setEditExitRssi(val)}
                              className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground font-mono focus:outline-none focus:border-focus"
                            />
                          </div>

                          <div>
                            <label htmlFor={`phone-timeout-${phone.phone_id}`} className="block text-[10px] font-semibold text-muted mb-1">
                              Exit Timeout (3–120s)
                            </label>
                            <DraftNumberInput
                              id={`phone-timeout-${phone.phone_id}`}
                              name="exit_timeout_s"
                              integer
                              min={3}
                              max={120}
                              fallback={10}
                              value={editExitTimeout}
                              onCommit={val => setEditExitTimeout(val)}
                              className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground font-mono focus:outline-none focus:border-focus"
                            />
                          </div>
                        </div>

                        {hysteresisInvalid && (
                          <div
                            id={`phone-hyst-err-${phone.phone_id}`}
                            role="alert"
                            className="p-2 rounded-lg bg-warning-soft border border-warning/40 text-warning-soft-foreground text-[11px] flex items-center gap-1.5"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              Exit RSSI ({editExitRssi} dBm) should be lower than Enter RSSI ({editEnterRssi} dBm) for stable proximity hysteresis.
                            </span>
                          </div>
                        )}

                        <div className="space-y-2.5">
                          <div className="inline-flex items-center gap-2 text-xs">
                            <input
                              id={`phone-paak-${phone.phone_id}`}
                              name="paak_enabled"
                              type="checkbox"
                              checked={editPaakEnabled}
                              onChange={e => setEditPaakEnabled(e.target.checked)}
                              className="w-4 h-4 accent-accent rounded cursor-pointer"
                            />
                            <label htmlFor={`phone-paak-${phone.phone_id}`} className="font-semibold text-foreground cursor-pointer">
                              Enable Phone-as-a-Key (PaaK) proximity
                            </label>
                          </div>

                          <div className={`pl-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs ${editPaakEnabled ? '' : 'opacity-50'}`}>
                            <label htmlFor={`phone-autolock-${phone.phone_id}`} className="inline-flex items-center gap-2 cursor-pointer">
                              <input
                                id={`phone-autolock-${phone.phone_id}`}
                                name="auto_lock"
                                type="checkbox"
                                disabled={!editPaakEnabled}
                                checked={editAutoLock}
                                onChange={e => setEditAutoLock(e.target.checked)}
                                className="w-4 h-4 accent-accent rounded cursor-pointer disabled:cursor-not-allowed"
                              />
                              <span className="font-medium text-foreground">Walk-Away Auto-Lock</span>
                            </label>

                            <label htmlFor={`phone-autounlock-${phone.phone_id}`} className="inline-flex items-center gap-2 cursor-pointer">
                              <input
                                id={`phone-autounlock-${phone.phone_id}`}
                                name="auto_unlock"
                                type="checkbox"
                                disabled={!editPaakEnabled}
                                checked={editAutoUnlock}
                                onChange={e => setEditAutoUnlock(e.target.checked)}
                                className="w-4 h-4 accent-accent rounded cursor-pointer disabled:cursor-not-allowed"
                              />
                              <span className="font-medium text-foreground">Auto-Unlock on Approach</span>
                            </label>
                          </div>

                          <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
                            <p className="text-[11px] text-muted">
                              Turn either off to manage lock/unlock via custom Automations, iBeacon, or Home Assistant.
                            </p>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingPhoneId(null)}
                                className="px-3 py-1.5 rounded-lg bg-surface-tertiary hover:bg-default-hover border border-border text-xs font-semibold text-foreground transition cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={savingPhoneId === phone.phone_id}
                                className="px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground text-xs font-bold shadow transition cursor-pointer"
                              >
                                {savingPhoneId === phone.phone_id ? 'Saving...' : 'Save Tuning'}
                              </button>
                            </div>
                          </div>
                        </div>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Device Discovery & Scanner Bar */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-xs font-bold text-muted uppercase tracking-wider flex items-center gap-2">
              <Search className="w-4 h-4 text-accent" />
              Discover Nearby Bluetooth Controllers
            </h2>
            <p className="text-[11px] text-muted mt-0.5">
              Put your steering wheel button, macro keyboard, or phone in pairing mode and scan
            </p>
          </div>

          <button
            type="button"
            onClick={handleStartScan}
            disabled={scanning}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs shadow transition cursor-pointer"
          >
            {scanning ? <Spinner size="sm" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{scanning ? `Scanning (${scanSecondsLeft}s)...` : 'Scan for Devices'}</span>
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
                  className={`p-3 rounded-xl border flex items-center justify-between transition-all ${
                    isCurrent
                      ? 'bg-accent-soft border-accent/50 shadow-sm'
                      : 'bg-surface-secondary border-border hover:border-border-secondary'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-foreground truncate">
                        {device.name || `BLE Device [${device.address.slice(-8)}]`}
                      </span>
                      {getSignalIcon(device.rssi)}
                    </div>
                    <div className="text-[10px] font-mono text-muted mt-0.5">
                      {device.address} • {device.rssi} dBm
                    </div>
                  </div>

                  {isCurrent ? (
                    <span className="px-2 py-0.5 rounded bg-success-soft text-success-soft-foreground text-[10px] font-semibold border border-success/40">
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
              ? 'Listening for BLE advertisements...'
              : 'No Bluetooth devices detected in the last scan. Hold the pairing button on your remote and click Scan.'}
          </div>
        )}
      </div>

      {/* Button Simulation & Live Testing Panel */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xs font-bold text-muted uppercase tracking-wider flex items-center gap-2">
              <Zap className="w-4 h-4 text-warning" />
              Interactive Button Tester & Automation Creator
            </h2>
            <p className="text-[11px] text-muted mt-0.5">
              Press any button on your physical remote or click below to simulate triggering automations
            </p>
          </div>
        </div>

        {/* Media / Shutter Buttons */}
        <div className="space-y-1.5">
          <span className="text-[10px] font-semibold text-muted uppercase tracking-wider">
            Media & Steering Remote Buttons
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
                    className={`p-2.5 rounded-xl border text-center flex flex-col items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      isPressed
                        ? 'bg-accent text-accent-foreground border-accent scale-95 shadow-md ring-2 ring-focus/50'
                        : 'bg-surface-secondary text-foreground hover:bg-default-hover border-border'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${isPressed ? 'text-accent-foreground' : 'text-accent'}`} />
                    <span className="text-[10px] font-semibold leading-tight line-clamp-1">{btn.label}</span>
                  </button>

                  {onSelectTriggerForAutomation && (
                    <button
                      type="button"
                      onClick={() => handleCreateAutomationForButton(btn.id)}
                      className="text-[9px] text-muted hover:text-accent text-center transition"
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
          <span className="text-[10px] font-semibold text-muted uppercase tracking-wider">
            Macro Keyboard Keypad (Keys 1 - 9)
          </span>
          <div className="grid grid-cols-3 sm:grid-cols-9 gap-2">
            {keypadButtons.map(btn => {
              const isPressed = activePressedButton === btn.id;
              return (
                <div key={btn.id} className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={() => handleTestEvent(btn.id, 'press')}
                    className={`py-2 px-1 rounded-xl border text-center font-mono font-bold text-sm transition-all cursor-pointer ${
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
                      className="text-[9px] text-muted hover:text-warning text-center transition"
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
      <div className="can-do-card p-4 sm:p-5 space-y-4 !border-purple-500/35">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-separator pb-4">
          <div className="flex items-center gap-2">
            <Radio className="w-5 h-5 text-purple-600 dark:text-purple-400" />
            <div>
              <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                BLE Beacons & Phone Proximity (iBeacon / Key Fobs)
              </h2>
              <p className="text-[11px] text-muted mt-0.5">
                Automatically trigger automations when your phone or BLE key fob enters or leaves vehicle range without pairing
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
                <span className="text-xs font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wider block">
                  Add or Track a Phone Beacon / Key Fob
                </span>
                {liveHeardRssi !== undefined && liveHeardRssi !== 0 && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-purple-500/15 text-purple-600 dark:text-purple-300 border border-purple-500/40 animate-pulse">
                    <Signal className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                    Live Heard: {liveHeardRssi} dBm
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
                <div>
                  <label className="block text-[10px] text-muted mb-1">Friendly Name</label>
                  <input
                    type="text"
                    value={beaconName}
                    onChange={e => setBeaconName(e.target.value)}
                    placeholder="e.g. My iPhone"
                    className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[10px] text-muted mb-1">
                    iBeacon UUID (Phone) or BLE MAC (Fob)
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
                    <label className="block text-[10px] text-muted">Enter Threshold (RSSI)</label>
                    {liveHeardRssi !== undefined && liveHeardRssi !== 0 && (
                      <button
                        type="button"
                        onClick={() => setBeaconEnterRssi(liveHeardRssi)}
                        className="text-[10px] text-purple-600 dark:text-purple-400 hover:opacity-80 underline font-mono flex items-center gap-0.5 cursor-pointer"
                        title="Auto-fill with live RSSI"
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
                      className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs whitespace-nowrap transition cursor-pointer"
                    >
                      {savingBeacon ? 'Saving...' : 'Add'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Stand-and-Calibrate Banner */}
              {liveHeardRssi !== undefined && liveHeardRssi !== 0 && (
                <div className="p-2.5 rounded-lg bg-purple-500/15 border border-purple-500/40 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <Signal className="w-4 h-4 text-purple-600 dark:text-purple-400 animate-pulse shrink-0" />
                    <div>
                      <div className="text-purple-700 dark:text-purple-200 font-semibold text-[11px]">
                        Live Signal Strength: <strong className="font-mono text-foreground text-xs">{liveHeardRssi} dBm</strong>
                      </div>
                      <div className="text-[10px] text-muted">
                        Stand where you want the beacon to trigger, then click Auto-Populate.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBeaconEnterRssi(liveHeardRssi)}
                    className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 active:scale-95 text-white font-bold text-xs shrink-0 transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <span>📍 Auto-Populate</span>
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
            Configured Beacon Targets ({status?.beacon_targets?.length || 0})
          </span>
          {(!status?.beacon_targets || status.beacon_targets.length === 0) ? (
            <div className="p-3 rounded-xl bg-surface-secondary border border-border text-muted text-xs italic text-center">
              No beacon targets saved yet. Add your phone's Home Assistant UUID or click one of the detected beacons below.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {status.beacon_targets.map((tgt, i) => (
                <div key={i} className="p-3 rounded-xl bg-surface-secondary border border-border flex items-center justify-between gap-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-foreground truncate">{tgt.name}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold font-mono border ${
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
                    <div className="text-[10px] text-muted flex items-center gap-2 flex-wrap">
                      <span>Threshold: {tgt.enter_rssi} dBm</span>
                      {tgt.rssi && tgt.rssi !== -100 ? (
                        <span className={`font-bold flex items-center gap-1 font-mono ${
                          tgt.is_present ? 'text-success' : 'text-warning'
                        }`}>
                          <Signal className={`w-3 h-3 ${tgt.is_present ? 'animate-pulse' : ''}`} />
                          {tgt.is_present ? `Live: ${tgt.rssi} dBm` : `Last Heard: ${tgt.rssi} dBm ${tgt.rssi < tgt.enter_rssi ? '(Below Threshold)' : '(Timed Out)'}`}
                        </span>
                      ) : (
                        <span className="text-muted italic">Not heard yet</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    {tgt.rssi && tgt.rssi !== -100 ? (
                      <button
                        type="button"
                        onClick={() => handleCalibrateBeacon(tgt, tgt.rssi!)}
                        className="px-2 py-1 rounded bg-purple-500/15 hover:bg-purple-500/25 text-purple-600 dark:text-purple-300 border border-purple-500/40 text-[10px] font-bold transition flex items-center gap-1 cursor-pointer"
                        title="Calibrate threshold to current live distance"
                      >
                        📍 Set Current ({tgt.rssi} dBm)
                      </button>
                    ) : null}
                    {onSelectTriggerForAutomation && (
                      <button
                        type="button"
                        onClick={() => handleCreateAutomationForBeacon(tgt)}
                        className="px-2 py-1 rounded bg-surface-tertiary hover:bg-default-hover text-purple-600 dark:text-purple-400 border border-border text-[11px] font-semibold transition"
                        title="Create automation triggered by this beacon"
                      >
                        + Rule
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteBeacon(tgt.uuid, tgt.mac)}
                      className="p-1 text-muted hover:text-danger transition"
                      title="Remove beacon target"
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
          <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/35 space-y-2">
            <span className="text-[11px] font-bold text-purple-600 dark:text-purple-400 flex items-center gap-1.5">
              <Signal className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
              Nearby iBeacons Heard by Device (Click to Track):
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
              {status.discovered_beacons.map((b, idx) => (
                <div key={idx} className="p-2 rounded bg-surface-secondary border border-border flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-foreground text-[11px] truncate">{b.uuid}</div>
                    <div className="text-muted text-[10px] flex items-center gap-1.5">
                      <span className="text-purple-600 dark:text-purple-400 font-bold">RSSI: {b.rssi} dBm</span>
                      {b.major ? <span>• Major: {b.major}</span> : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onSelectTriggerForAutomation && (
                      <button
                        type="button"
                        onClick={() => handleCreateAutomationForDiscoveredBeacon(b)}
                        className="px-2 py-1 rounded bg-surface-tertiary hover:bg-default-hover text-purple-600 dark:text-purple-400 border border-border font-sans text-[10px] font-bold transition cursor-pointer"
                        title="Create automation rule with this beacon and live RSSI"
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
                      className="px-2 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white font-sans text-[10px] font-bold shrink-0 transition flex items-center gap-1 cursor-pointer"
                      title={`Track with current live RSSI (${b.rssi} dBm)`}
                    >
                      <span>Track</span>
                      <span className="opacity-90 font-mono text-[9px]">({b.rssi} dBm)</span>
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
              Real-Time Button Event Stream
            </span>
            <button
              type="button"
              onClick={handleClearLog}
              className="text-[10px] text-muted hover:text-danger transition inline-flex items-center gap-1 font-medium"
              aria-label="Clear Event Log"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear Log</span>
            </button>
          </div>

          <div className="h-44 overflow-y-auto bg-surface-secondary rounded-xl p-2.5 font-mono text-xs space-y-1.5 border border-border">
            {recentEvents.length === 0 ? (
              <div className="text-muted text-center pt-8 italic text-[11px]">
                No button events recorded yet. Press a button on your connected controller or use the test buttons above.
              </div>
            ) : (
              recentEvents.map((evt, idx) => (
                <div key={idx} className="flex items-center justify-between text-[11px] p-1 rounded hover:bg-surface-tertiary">
                  <div className="flex items-center gap-2">
                    <span className="text-accent font-bold">{evt.button_name}</span>
                    <span className="px-1 py-0.2 rounded bg-surface-tertiary text-foreground border border-border text-[10px]">
                      {evt.action}
                    </span>
                  </div>
                  <span className="text-muted text-[10px]">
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
            <span>How to test using your Android phone</span>
          </div>

          <div className="text-xs text-foreground space-y-2 leading-relaxed">
            <p>
              You don't need physical hardware to test right now! Android can act as a standard Bluetooth HID Keyboard/Remote:
            </p>
            <ol className="list-decimal list-inside space-y-1.5 text-[11px] text-muted">
              <li>
                Install any free Bluetooth HID app on Android (e.g. <strong className="text-foreground">"Serverless Bluetooth Keyboard & Mouse"</strong>).
              </li>
              <li>
                Open the app and turn on Bluetooth. It starts advertising as an HID device.
              </li>
              <li>
                Click <strong className="text-accent">"Scan for Devices"</strong> above, select your phone, and click <strong className="text-foreground">Pair</strong>.
              </li>
              <li>
                Press the volume keys or tap any number on the app. The ESP32 will receive the native keystroke and execute your automation!
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BluetoothManager;
