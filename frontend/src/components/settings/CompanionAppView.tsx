import React, { useEffect, useRef, useState } from 'react';
import { Spinner } from '@heroui/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  MapPin,
  ShieldCheck,
  Signal,
  SignalHigh,
  SignalLow,
  SignalMedium,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { BleGattEnrolledPhone, BleStatus } from '../../types/ble';
import { DraftNumberInput } from '../DraftNumberInput';
import {
  VehicleLocation,
  buildExternalMapsUrl,
  formatCoordinates,
  formatLocationAge,
  isLocationFresh,
  parseLocationApiResponse,
} from '../../utils/vehicleLocation';

export interface CompanionAppViewProps {
  deviceHost: string;
}

const getSignalIcon = (rssi?: number) => {
  if (!rssi) return <Signal className="w-3.5 h-3.5 text-muted" />;
  if (rssi >= -60) return <SignalHigh className="w-3.5 h-3.5 text-success" />;
  if (rssi >= -75) return <SignalMedium className="w-3.5 h-3.5 text-accent" />;
  return <SignalLow className="w-3.5 h-3.5 text-warning" />;
};

const formatCountdown = (sec: number) => {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

export const CompanionAppView: React.FC<CompanionAppViewProps> = ({ deviceHost }) => {
  const [status, setStatus] = useState<BleStatus | null>(null);
  const [location, setLocation] = useState<VehicleLocation | null>(null);
  const [locationCopied, setLocationCopied] = useState(false);
  const [notice, setNotice] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingSecondsLeft, setPairingSecondsLeft] = useState(0);
  const [pairingLiveMsg, setPairingLiveMsg] = useState('');

  const [editingPhoneId, setEditingPhoneId] = useState<string | null>(null);
  const [editPhoneName, setEditPhoneName] = useState('');
  const [editPaakEnabled, setEditPaakEnabled] = useState(true);
  const [editAutoLock, setEditAutoLock] = useState(true);
  const [editAutoUnlock, setEditAutoUnlock] = useState(false);
  const [editDriverProfile, setEditDriverProfile] = useState<'none' | 'guest' | 'driver_1' | 'driver_2'>('none');
  const [editEnterRssi, setEditEnterRssi] = useState(-64);
  const [editExitRssi, setEditExitRssi] = useState(-82);
  const [editExitTimeout, setEditExitTimeout] = useState(10);
  const [savingPhoneId, setSavingPhoneId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingPhoneId, setRevokingPhoneId] = useState<string | null>(null);

  const prevPairingOpenRef = useRef<boolean>(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resolveUrl = (path: string) => {
    const cleanHost = (deviceHost === 'auto' || !deviceHost)
      ? (typeof window !== 'undefined' ? window.location.origin : 'http://192.168.4.1')
      : deviceHost.replace(/\/+$/, '');
    return `${cleanHost}${path.startsWith('/') ? path : `/${path}`}`;
  };

  const showNotice = (message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setNotice({ message, type });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 5000);
  };

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const fetchLocation = async () => {
    try {
      const res = await fetch(resolveUrl('/api/location'));
      if (res.ok) {
        const data = await res.json();
        setLocation(parseLocationApiResponse(data));
      }
    } catch {
      // Offline / older firmware without GET /api/location
    }
  };

  const handleCopyCoords = async () => {
    if (!location) return;
    const text = formatCoordinates(location.lat, location.lon, 6);
    try {
      await navigator.clipboard.writeText(text);
      setLocationCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setLocationCopied(false), 2000);
    } catch {
      showNotice(`Coordinates: ${text}`, 'info');
    }
  };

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
            setPairingLiveMsg(isOpen ? 'Phone pairing is open.' : 'Phone pairing is closed.');
          }
        }
      }
    } catch {
      // Offline / not reachable
    }
  };

  useEffect(() => {
    fetchStatus();
    fetchLocation();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus();
      fetchLocation();
    }, 3000);
    return () => clearInterval(interval);
  }, [deviceHost]);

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
        body: JSON.stringify({ duration_s }),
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
        showNotice('Could not change phone pairing mode', 'error');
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
    setEditDriverProfile(phone.driver_profile ?? 'none');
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
          driver_profile: editDriverProfile,
          enter_rssi: editEnterRssi,
          exit_rssi: editExitRssi,
          exit_timeout_s: editExitTimeout,
        }),
      });
      if (res.ok) {
        showNotice(`Saved tuning for '${editPhoneName.trim() || phoneId}'`, 'success');
        setEditingPhoneId(null);
        await fetchStatus();
      } else {
        showNotice('Could not save phone settings', 'error');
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
        body: JSON.stringify({ phone_id: phoneId }),
      });
      if (res.ok) {
        showNotice(`Removed phone '${phoneName}'`, 'info');
        if (editingPhoneId === phoneId) setEditingPhoneId(null);
        setConfirmRevokeId(null);
        await fetchStatus();
      } else {
        showNotice('Could not remove the phone', 'error');
      }
    } catch (err: any) {
      showNotice(`Could not remove the phone: ${err.message}`, 'error');
    } finally {
      setRevokingPhoneId(null);
    }
  };

  const gatt = status?.gatt;
  const enrolledPhones = gatt?.enrolled_phones || [];
  const connectedPhones = gatt?.connected_phones || [];
  const authenticatedCount = connectedPhones.filter(c => c.authenticated).length;
  const pendingConns = connectedPhones.filter(c => !c.authenticated);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="pb-4 border-b border-separator flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Companion App
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Pair your phone for BLE vehicle control, Wi-Fi setup, and proximity auto lock and unlock.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {gatt?.pairing_mode ? (
            <button
              type="button"
              onClick={() => handleSetPairingMode(0)}
              disabled={pairingBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-surface-tertiary hover:bg-default-hover border border-border text-foreground font-semibold text-xs transition cursor-pointer disabled:opacity-50"
            >
              <XCircle className="w-3.5 h-3.5 text-danger" aria-hidden="true" />
              <span>Close pairing</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleSetPairingMode(120)}
              disabled={pairingBusy || !gatt?.enabled}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs shadow transition cursor-pointer"
            >
              {pairingBusy ? <Spinner size="sm" /> : <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />}
              <span>Pair a phone</span>
            </button>
          )}
        </div>
      </div>

      {/* Screen-reader polite status announcement for pairing mode state changes */}
      <div role="status" aria-live="polite" className="sr-only">
        {pairingLiveMsg}
      </div>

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
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
            className="text-muted hover:text-foreground ml-2 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Companion Status Strip */}
      <section className="rounded-xl bg-surface border border-border grid grid-cols-1 sm:grid-cols-3 overflow-hidden text-xs">
        <div className="p-3.5 sm:p-4 space-y-1 border-b sm:border-b-0 sm:border-r border-separator min-w-0">
          <div className="text-[11px] text-muted">Phone service</div>
          <div className={`text-sm font-bold font-mono truncate ${
            gatt?.enabled
              ? gatt.pairing_mode
                ? 'text-warning'
                : gatt.advertising
                ? 'text-success'
                : 'text-foreground'
              : 'text-muted'
          }`}>
            {gatt?.enabled
              ? gatt.pairing_mode
                ? 'Pairing open'
                : gatt.advertising
                ? 'Ready for phone'
                : 'Waiting'
              : 'Not available'}
          </div>
          <div className="text-[11px] text-muted truncate">
            {gatt?.enabled ? 'Encrypted BLE phone link active' : 'Waiting for device Bluetooth service'}
          </div>
        </div>

        <div className="p-3.5 sm:p-4 space-y-1 border-b sm:border-b-0 sm:border-r border-separator min-w-0">
          <div className="text-[11px] text-muted">Paired phones</div>
          <div className="text-sm font-bold font-mono tabular-nums text-foreground truncate">
            {enrolledPhones.length} {enrolledPhones.length === 1 ? 'phone' : 'phones'}
          </div>
          <div className={`text-[11px] font-mono truncate ${authenticatedCount > 0 ? 'text-success font-semibold' : 'text-muted'}`}>
            {authenticatedCount > 0 ? `${authenticatedCount} connected now` : 'None connected'}
          </div>
        </div>

        <div className="p-3.5 sm:p-4 space-y-1 min-w-0">
          <div className="text-[11px] text-muted">Pairing window</div>
          <div className={`text-sm font-bold font-mono tabular-nums truncate ${
            gatt?.pairing_mode ? 'text-warning' : 'text-foreground'
          }`}>
            {gatt?.pairing_mode
              ? pairingSecondsLeft > 0
                ? formatCountdown(pairingSecondsLeft)
                : 'Open'
              : 'Closed'}
          </div>
          <div className="text-[11px] text-muted truncate">
            {gatt?.pairing_mode
              ? 'Tap Connect in the CAN Do app'
              : 'Click Pair a phone to add a device'}
          </div>
        </div>
      </section>

      {/* Active Pairing Mode Countdown Banner */}
      {gatt?.pairing_mode && (
        <div className="p-3.5 rounded-xl bg-warning-soft border border-warning/40 text-warning-soft-foreground text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="space-y-0.5">
            <div className="font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {pairingSecondsLeft > 0
                  ? `Pairing is open — ${formatCountdown(pairingSecondsLeft)} left`
                  : 'Pairing is open for the first phone'}
              </span>
            </div>
            <p className="text-xs opacity-90">
              Open the CAN Do app on your phone and tap Connect. Pairing closes by itself when done.
            </p>
          </div>
          {pairingSecondsLeft > 0 && (
            <span className="font-mono text-base font-bold px-2.5 py-1 rounded-lg bg-surface/70 border border-warning/40 self-start sm:self-center inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              {formatCountdown(pairingSecondsLeft)}
            </span>
          )}
        </div>
      )}

      {/* Unauthenticated handshake indicator */}
      {pendingConns.length > 0 && (
        <div className="px-3.5 py-2.5 rounded-xl bg-accent-soft border border-accent/30 text-accent-soft-foreground text-xs flex items-center gap-2">
          <Spinner size="sm" />
          <span>
            {pendingConns.length} phone{pendingConns.length > 1 ? 's' : ''} connecting...
          </span>
        </div>
      )}

      {/* Paired Phones Card */}
      <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">
              Paired Phones ({enrolledPhones.length})
            </h3>
          </div>
          {authenticatedCount > 0 && (
            <span className="text-[11px] font-mono text-success font-semibold">
              {authenticatedCount} connected
            </span>
          )}
        </div>

        {enrolledPhones.length === 0 ? (
          <div className="p-6 rounded-xl bg-surface-secondary border border-dashed border-border text-center space-y-1.5">
            <p className="text-xs font-medium text-foreground">No phones paired yet</p>
            <p className="text-xs text-muted">
              Click <strong className="text-foreground">Pair a phone</strong> above, then open the CAN Do Companion app on your phone and tap Connect.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5" role="list">
            {enrolledPhones.map(phone => {
              const liveConn = connectedPhones.find(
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
                  className={`p-3.5 rounded-xl border transition space-y-3 ${
                    liveConn
                      ? 'bg-surface-secondary border-success/40'
                      : 'bg-surface-secondary border-border'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-bold text-foreground truncate">{phone.name}</span>
                        <span className="text-[11px] font-mono text-muted">{phone.phone_id}</span>

                        {/* Connection badge */}
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] font-bold font-mono border inline-flex items-center gap-1 ${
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
                            className={`px-1.5 py-0.5 rounded text-[11px] font-bold font-mono border ${
                              paakState === 'near'
                                ? 'bg-success-soft text-success-soft-foreground border-success/40'
                                : paakState === 'far'
                                ? 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                                : 'bg-surface-tertiary text-muted border-border'
                            }`}
                          >
                            Proximity: {paakState.toUpperCase()}
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-surface-tertiary text-muted border border-border">
                            Proximity OFF
                          </span>
                        )}

                        {phone.paak_enabled && (phone.auto_lock ?? true) && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-accent-soft text-accent-soft-foreground border border-accent/30">
                            Auto-Lock
                          </span>
                        )}
                        {phone.paak_enabled && phone.auto_unlock && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-accent-soft text-accent-soft-foreground border border-accent/30">
                            Auto-Unlock
                          </span>
                        )}
                        {phone.driver_profile && phone.driver_profile !== 'none' && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-success-soft text-success-soft-foreground border border-success/30">
                            {phone.driver_profile === 'driver_1'
                              ? 'Driver 1'
                              : phone.driver_profile === 'driver_2'
                              ? 'Driver 2'
                              : 'Guest'}
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-muted flex items-center gap-3 flex-wrap">
                        {liveConn ? (
                          <span className="inline-flex items-center gap-1 font-mono text-foreground font-semibold">
                            {getSignalIcon(liveRssiValid ? liveConn.rssi : undefined)}
                            <span>{liveRssiValid ? `${liveConn.rssi} dBm` : 'Signal pending'}</span>
                          </span>
                        ) : null}
                        <span className="font-mono text-[11px]">
                          Near at ≥ {phone.enter_rssi} dBm • Far at ≤ {phone.exit_rssi} dBm • Wait {phone.exit_timeout_s}s
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      <button
                        type="button"
                        onClick={() => openPhoneTuning(phone)}
                        aria-expanded={isEditing}
                        aria-controls={panelId}
                        aria-label={`Adjust ${phone.name}`}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                          isEditing
                            ? 'bg-accent-soft text-accent-soft-foreground border-accent/40'
                            : 'bg-surface-tertiary hover:bg-default-hover text-foreground border-border'
                        }`}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isEditing ? 'Close' : 'Adjust'}</span>
                      </button>

                      {isConfirmingRevoke ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleRevokePhone(phone.phone_id, phone.name)}
                            disabled={revokingPhoneId === phone.phone_id}
                            aria-label={`Confirm remove ${phone.name}`}
                            className="px-2.5 py-1.5 rounded-lg bg-danger text-danger-foreground text-xs font-bold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                          >
                            {revokingPhoneId === phone.phone_id ? 'Removing...' : 'Confirm'}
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
                          aria-label={`Remove ${phone.name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-tertiary hover:bg-danger-soft text-muted hover:text-danger border border-border hover:border-danger/40 text-xs font-semibold transition cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Remove</span>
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
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 items-end gap-3 text-xs">
                        <div>
                          <label htmlFor={`phone-name-${phone.phone_id}`} className="block text-[11px] font-semibold text-muted mb-1">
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
                          <div className="flex items-center justify-between gap-1.5 mb-1">
                            <label htmlFor={`phone-enter-${phone.phone_id}`} className="block text-[11px] font-semibold text-muted truncate">
                              Near (-95 to -35 dBm)
                            </label>
                            {liveRssiValid && (
                              <button
                                type="button"
                                onClick={() => setEditEnterRssi(Math.max(-95, Math.min(-35, liveConn.rssi)))}
                                className="text-[11px] text-accent hover:opacity-80 underline font-mono shrink-0 whitespace-nowrap cursor-pointer"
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
                          <label htmlFor={`phone-exit-${phone.phone_id}`} className="block text-[11px] font-semibold text-muted mb-1">
                            Far (-100 to -45 dBm)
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
                          <label htmlFor={`phone-timeout-${phone.phone_id}`} className="block text-[11px] font-semibold text-muted mb-1">
                            Far timeout (3–120s)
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
                            The far signal ({editExitRssi} dBm) must be lower than the near signal ({editEnterRssi} dBm). This stops the state from switching too often.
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
                            Phone auto lock and unlock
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
                            <span className="font-medium text-foreground">Lock when I walk away</span>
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
                            <span className="font-medium text-foreground">Unlock when I come close</span>
                          </label>
                        </div>

                        <fieldset className="pt-1 space-y-1.5">
                          <legend className="text-xs font-semibold text-foreground">
                            Driving profile (closest phone wins at unlock / startup)
                          </legend>
                          <div className="flex flex-wrap items-center gap-3 text-xs">
                            {([
                              ['none', 'Off'],
                              ['driver_1', 'Driver 1'],
                              ['driver_2', 'Driver 2'],
                              ['guest', 'Guest'],
                            ] as const).map(([val, label]) => (
                              <label
                                key={val}
                                htmlFor={`phone-profile-${phone.phone_id}-${val}`}
                                className="inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <input
                                  id={`phone-profile-${phone.phone_id}-${val}`}
                                  name={`driver_profile_${phone.phone_id}`}
                                  type="radio"
                                  value={val}
                                  checked={editDriverProfile === val}
                                  onChange={() => setEditDriverProfile(val)}
                                  className="w-4 h-4 accent-accent cursor-pointer"
                                />
                                <span className="font-medium text-foreground">{label}</span>
                              </label>
                            ))}
                          </div>
                        </fieldset>

                        <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
                          <p className="text-xs text-muted">
                            Turn either off to lock or unlock with rules, beacons, or Home Assistant.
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
                              {savingPhoneId === phone.phone_id ? 'Saving...' : 'Save settings'}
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
      </section>

      {/* Last Known Vehicle Location Card (published by Companion App) */}
      <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">
              Last Known Location
            </h3>
            {location ? (
              isLocationFresh(location) ? (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-success-soft text-success-soft-foreground border border-success/40">
                  LIVE
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-surface-tertiary text-muted border border-border">
                  LAST KNOWN
                </span>
              )
            ) : null}
          </div>

          {location && (
            <span className="text-[11px] font-mono text-muted">
              {formatLocationAge(location)}
            </span>
          )}
        </div>

        {location ? (
          <div className="p-3.5 rounded-xl bg-surface-secondary border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="text-sm font-bold font-mono tabular-nums text-foreground break-all">
                {formatCoordinates(location.lat, location.lon, 5)}
              </div>
              <div className="text-[11px] text-muted flex items-center gap-2 flex-wrap">
                {location.accuracyM !== undefined && (
                  <span className="font-mono">Accuracy ±{location.accuracyM} m</span>
                )}
                <span>Used for offline geofence automations and retained across sleep</span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={handleCopyCoords}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-tertiary hover:bg-default-hover border border-border text-xs font-semibold text-foreground transition cursor-pointer"
              >
                {locationCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy</span>
                  </>
                )}
              </button>

              <a
                href={buildExternalMapsUrl(location.lat, location.lon)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-semibold shadow-xs transition"
              >
                <span>Open in Maps</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-surface-secondary border border-dashed border-border text-center space-y-1">
            <p className="text-xs font-medium text-foreground">No location received yet</p>
            <p className="text-xs text-muted">
              The Companion App automatically sends your car&apos;s location when connected or parked.
            </p>
          </div>
        )}
      </section>
    </div>
  );
};

export default CompanionAppView;
