import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  KeyRound,
  Minus,
  Plus,
  Radio,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import type { CanDoBleClient } from '../ble/client';
import { triggerCalibrationHaptic } from '../ble/feedback';
import type { MockBleTransport } from '../ble/mockTransport';
import type { PaakSettings } from '../ble/storage';
import { ModalDialog } from './ModalDialog';

type CalStep = 'unlock' | 'lock' | 'review';

interface PaakCalibrationWizardProps {
  open: boolean;
  client: CanDoBleClient;
  mockTransport?: MockBleTransport | null;
  initialSettings: PaakSettings;
  onSaved: (updated: PaakSettings) => Promise<void> | void;
  onClose: () => void;
}

const RSSI_MIN = -100;
const RSSI_MAX = -35;
const EMA_ALPHA = 0.35; // Matches firmware ble_gatt_srv.cpp (0.35 * raw + 0.65 * prev)
const MIN_HYSTERESIS_DBM = 6;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function rssiToPercent(rssi: number): number {
  const clamped = Math.max(RSSI_MIN, Math.min(RSSI_MAX, rssi));
  return ((clamped - RSSI_MIN) / (RSSI_MAX - RSSI_MIN)) * 100;
}

export function PaakCalibrationWizard({
  open,
  client,
  mockTransport,
  initialSettings,
  onSaved,
  onClose,
}: PaakCalibrationWizardProps) {
  const [step, setStep] = useState<CalStep>('unlock');
  const [rawRssi, setRawRssi] = useState<number | null>(null);
  const [smoothedRssi, setSmoothedRssi] = useState<number | null>(null);
  const [paakState, setPaakState] = useState<string>('far');
  const [sampleCount, setSampleCount] = useState(0);
  const [pingError, setPingError] = useState<string | null>(null);

  const [enterRssi, setEnterRssi] = useState<number>(initialSettings.enterRssi);
  const [exitRssi, setExitRssi] = useState<number>(initialSettings.exitRssi);
  const [exitTimeoutS, setExitTimeoutS] = useState<number>(initialSettings.exitTimeoutS);
  const [capturedUnlock, setCapturedUnlock] = useState(false);
  const [capturedLock, setCapturedLock] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [mockSliderRssi, setMockSliderRssi] = useState<number>(-60);

  const smoothedRef = useRef<number | null>(null);

  // Reset state whenever modal opens
  useEffect(() => {
    if (!open) return;
    setStep('unlock');
    setEnterRssi(initialSettings.enterRssi);
    setExitRssi(initialSettings.exitRssi);
    setExitTimeoutS(initialSettings.exitTimeoutS);
    setCapturedUnlock(false);
    setCapturedLock(false);
    setSaveError(null);
    setPingError(null);
    setSampleCount(0);
    setRawRssi(null);
    setSmoothedRssi(null);
    smoothedRef.current = null;
  }, [open, initialSettings.enterRssi, initialSettings.exitRssi, initialSettings.exitTimeoutS]);

  // Live RSSI polling via ping
  useEffect(() => {
    if (!open || !client.isAuthenticated) return;
    let cancelled = false;
    let inFlight = false;

    const pollOnce = async () => {
      if (cancelled || inFlight || !client.isAuthenticated) return;
      inFlight = true;
      try {
        const res = await client.ping();
        if (cancelled) return;
        setRawRssi(res.rssi);
        setPaakState(res.paak);
        setPingError(null);
        const nextSmooth =
          smoothedRef.current === null
            ? res.rssi
            : EMA_ALPHA * res.rssi + (1 - EMA_ALPHA) * smoothedRef.current;
        smoothedRef.current = nextSmooth;
        setSmoothedRssi(nextSmooth);
        setSampleCount((n) => n + 1);
      } catch (err) {
        if (!cancelled) {
          setPingError(err instanceof Error ? err.message : 'Unable to read RSSI');
        }
      } finally {
        inFlight = false;
      }
    };

    void pollOnce();
    const interval = setInterval(() => {
      void pollOnce();
    }, 650);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [open, client]);

  const hysteresisGap = enterRssi - exitRssi;
  const hysteresisTooNarrow = hysteresisGap < MIN_HYSTERESIS_DBM;

  const stateBadgeStyle = useMemo(() => {
    if (paakState === 'near') {
      return {
        backgroundColor: 'color-mix(in oklch, var(--success) 16%, transparent)',
        color: 'var(--success)',
      };
    }
    if (paakState === 'far') {
      return {
        backgroundColor: 'color-mix(in oklch, var(--accent) 16%, transparent)',
        color: 'var(--accent)',
      };
    }
    return {
      backgroundColor: 'var(--surface-secondary)',
      color: 'var(--muted)',
    };
  }, [paakState]);

  const handleCaptureUnlock = () => {
    const basis = smoothedRef.current ?? rawRssi;
    if (basis === null) return;
    // Slight -2 dBm margin below door-side reading for reliable pocket unlock
    const nextEnter = clamp(basis - 2, -95, -35);
    setEnterRssi(nextEnter);
    if (exitRssi > nextEnter - MIN_HYSTERESIS_DBM) {
      setExitRssi(clamp(nextEnter - 12, -100, -45));
    }
    setCapturedUnlock(true);
    void triggerCalibrationHaptic(initialSettings.hapticFeedback);
  };

  const handleCaptureLock = () => {
    const basis = smoothedRef.current ?? rawRssi;
    if (basis === null) return;
    const maxAllowedExit = Math.min(-45, enterRssi - MIN_HYSTERESIS_DBM);
    const nextExit = clamp(basis, -100, maxAllowedExit);
    setExitRssi(nextExit);
    setCapturedLock(true);
    void triggerCalibrationHaptic(initialSettings.hapticFeedback);
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const safeExit = Math.min(exitRssi, enterRssi - MIN_HYSTERESIS_DBM);
      const res = await client.setPaakConfig({
        paakEnabled: true,
        enterRssi,
        exitRssi: safeExit,
        exitTimeoutS,
      });
      await onSaved({
        ...initialSettings,
        enabled: res.paakEnabled,
        autoLock: res.autoLock,
        autoUnlock: res.autoUnlock,
        enterRssi: res.enterRssi,
        exitRssi: res.exitRssi,
        exitTimeoutS: res.exitTimeoutS,
      });
      void triggerCalibrationHaptic(initialSettings.hapticFeedback);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save PaaK calibration');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title="PaaK Calibration Wizard"
      subtitle="Tune approach unlock & walk-away lock thresholds"
      onClose={onClose}
    >
      <div className="space-y-4">
        {/* Live RSSI Meter */}
        <div
          className="rounded-2xl p-3.5 border space-y-3"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              Live BLE Signal
            </span>
            <span
              className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
              style={stateBadgeStyle}
            >
              {paakState}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div
              className="rounded-xl p-2.5 border"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Raw RSSI
              </p>
              <p className="text-lg font-bold font-mono">
                {rawRssi !== null ? `${rawRssi} dBm` : '—'}
              </p>
            </div>
            <div
              className="rounded-xl p-2.5 border"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Smoothed (EMA)
              </p>
              <p className="text-lg font-bold font-mono" style={{ color: 'var(--accent)' }}>
                {smoothedRssi !== null ? `${smoothedRssi.toFixed(1)} dBm` : '—'}
              </p>
            </div>
          </div>

          {/* Signal Bar with Lock / Unlock Threshold Markers */}
          <div className="space-y-1">
            <div
              className="relative h-3.5 rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--surface)' }}
            >
              {smoothedRssi !== null && (
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${rssiToPercent(smoothedRssi)}%`,
                    backgroundColor:
                      smoothedRssi >= enterRssi
                        ? 'var(--success)'
                        : smoothedRssi <= exitRssi
                          ? 'var(--danger)'
                          : 'var(--accent)',
                  }}
                />
              )}
              {/* Lock threshold marker */}
              <div
                title={`Lock threshold: ${exitRssi} dBm`}
                className="absolute top-0 bottom-0 w-0.5"
                style={{
                  left: `${rssiToPercent(exitRssi)}%`,
                  backgroundColor: 'var(--danger)',
                }}
              />
              {/* Unlock threshold marker */}
              <div
                title={`Unlock threshold: ${enterRssi} dBm`}
                className="absolute top-0 bottom-0 w-0.5"
                style={{
                  left: `${rssiToPercent(enterRssi)}%`,
                  backgroundColor: 'var(--success)',
                }}
              />
            </div>
            <div className="flex justify-between text-[10px] font-mono" style={{ color: 'var(--muted)' }}>
              <span>-100 dBm (Far)</span>
              <span style={{ color: 'var(--danger)' }}>Lock ≤ {exitRssi}</span>
              <span style={{ color: 'var(--success)' }}>Unlock ≥ {enterRssi}</span>
              <span>-35</span>
            </div>
          </div>

          {pingError && (
            <p className="text-xs" style={{ color: 'var(--danger)' }}>
              {pingError}
            </p>
          )}

          {/* Browser Preview Mock Distance Simulator */}
          {client.isMock && mockTransport && (
            <div
              className="pt-2 border-t space-y-1"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
                <span>Preview Distance Simulator</span>
                <span className="font-mono">{mockSliderRssi} dBm</span>
              </div>
              <input
                type="range"
                min={-96}
                max={-42}
                value={mockSliderRssi}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setMockSliderRssi(v);
                  mockTransport.setSimulatedRssi(v);
                }}
                className="w-full accent-blue-500"
              />
            </div>
          )}
        </div>

        {/* Step Indicator */}
        <div className="grid grid-cols-3 gap-1.5 text-[11px] font-semibold text-center">
          {(
            [
              { id: 'unlock', label: '1. Door Unlock' },
              { id: 'lock', label: '2. 15 ft Lock' },
              { id: 'review', label: '3. Save' },
            ] as const
          ).map((item) => {
            const active = step === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className="py-1.5 px-2 rounded-xl border transition-colors"
                style={{
                  backgroundColor: active
                    ? 'color-mix(in oklch, var(--accent) 16%, transparent)'
                    : 'var(--surface-secondary)',
                  borderColor: active ? 'var(--accent)' : 'var(--border)',
                  color: active ? 'var(--accent)' : 'var(--muted)',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Step 1: Stand at Driver Door */}
        {step === 'unlock' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <KeyRound className="w-4 h-4" style={{ color: 'var(--success)' }} />
                Stand at Driver Door
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                Stand right beside the driver door with your phone where you normally carry it
                (pocket or hand). Wait for 2–3 samples, then capture your Unlock threshold.
              </p>
            </div>

            <button
              type="button"
              disabled={smoothedRssi === null || sampleCount < 1}
              onClick={handleCaptureUnlock}
              className="w-full py-2.5 px-4 rounded-xl text-sm font-semibold text-white disabled:opacity-50 inline-flex items-center justify-center gap-2"
              style={{ backgroundColor: 'var(--success)' }}
            >
              {capturedUnlock ? <Check className="w-4 h-4" /> : <Radio className="w-4 h-4" />}
              {capturedUnlock
                ? `Captured Unlock Threshold (${enterRssi} dBm)`
                : 'Capture Unlock Threshold'}
            </button>

            <div
              className="flex items-center justify-between p-3 rounded-xl border"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <div>
                <p className="text-xs font-semibold">Unlock Threshold (enter_rssi)</p>
                <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                  Unlocks when smoothed RSSI ≥ {enterRssi} dBm
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Decrease unlock threshold"
                  onClick={() => setEnterRssi((v) => clamp(v - 1, -95, -35))}
                  className="p-1.5 rounded-lg border"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-xs font-bold w-14 text-center">{enterRssi} dBm</span>
                <button
                  type="button"
                  aria-label="Increase unlock threshold"
                  onClick={() => setEnterRssi((v) => clamp(v + 1, -95, -35))}
                  className="p-1.5 rounded-lg border"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setStep('lock')}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Next: Walk 15 ft Away
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Step 2: Walk 15 ft Away */}
        {step === 'lock' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <SlidersHorizontal className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                Walk ~15 ft (5 m) Away
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                Walk about 15 feet away from the car to the distance where you want the doors to
                auto-lock, then capture your Lock threshold.
              </p>
            </div>

            <button
              type="button"
              disabled={smoothedRssi === null || sampleCount < 1}
              onClick={handleCaptureLock}
              className="w-full py-2.5 px-4 rounded-xl text-sm font-semibold text-white disabled:opacity-50 inline-flex items-center justify-center gap-2"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {capturedLock ? <Check className="w-4 h-4" /> : <Radio className="w-4 h-4" />}
              {capturedLock
                ? `Captured Lock Threshold (${exitRssi} dBm)`
                : 'Capture Lock Threshold'}
            </button>

            <div
              className="space-y-2.5 p-3 rounded-xl border"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold">Lock Threshold (exit_rssi)</p>
                  <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    Locks when RSSI ≤ {exitRssi} dBm
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Decrease lock threshold"
                    onClick={() => setExitRssi((v) => clamp(v - 1, -100, -45))}
                    className="p-1.5 rounded-lg border"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-xs font-bold w-14 text-center">{exitRssi} dBm</span>
                  <button
                    type="button"
                    aria-label="Increase lock threshold"
                    onClick={() => setExitRssi((v) => clamp(v + 1, -100, -45))}
                    className="p-1.5 rounded-lg border"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div
                className="flex items-center justify-between pt-2 border-t"
                style={{ borderColor: 'var(--border)' }}
              >
                <div>
                  <p className="text-xs font-semibold">Walk-Away Delay</p>
                  <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    Sustained time below Lock threshold
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Decrease walk-away delay"
                    onClick={() => setExitTimeoutS((v) => clamp(v - 1, 3, 120))}
                    className="p-1.5 rounded-lg border"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-xs font-bold w-14 text-center">{exitTimeoutS} s</span>
                  <button
                    type="button"
                    aria-label="Increase walk-away delay"
                    onClick={() => setExitTimeoutS((v) => clamp(v + 1, 3, 120))}
                    className="p-1.5 rounded-lg border"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {hysteresisTooNarrow && (
              <div
                className="rounded-xl p-2.5 text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'color-mix(in oklch, var(--danger) 12%, transparent)',
                  borderColor: 'color-mix(in oklch, var(--danger) 35%, transparent)',
                  color: 'var(--danger)',
                }}
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Unlock and Lock thresholds are only {hysteresisGap} dBm apart. Keep at least{' '}
                  {MIN_HYSTERESIS_DBM} dBm separation to prevent lock/unlock bouncing.
                </span>
              </div>
            )}

            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setStep('unlock')}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </button>
              <button
                type="button"
                onClick={() => setStep('review')}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Review & Save
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Review & Write to ESP32 */}
        {step === 'review' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--success)' }} />
                Confirm PaaK Thresholds
              </h3>
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                These values are saved directly to your CAN Do module&apos;s NVS over BLE{' '}
                <span className="font-mono">PROVISION (set_paak)</span>.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div
                className="rounded-xl p-3 border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <p style={{ color: 'var(--muted)' }}>Approach Unlock</p>
                <p className="text-base font-bold font-mono mt-0.5" style={{ color: 'var(--success)' }}>
                  ≥ {enterRssi} dBm
                </p>
              </div>
              <div
                className="rounded-xl p-3 border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <p style={{ color: 'var(--muted)' }}>Walk-Away Lock</p>
                <p className="text-base font-bold font-mono mt-0.5" style={{ color: 'var(--danger)' }}>
                  ≤ {Math.min(exitRssi, enterRssi - MIN_HYSTERESIS_DBM)} dBm
                </p>
              </div>
              <div
                className="rounded-xl p-3 border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <p style={{ color: 'var(--muted)' }}>Hysteresis Gap</p>
                <p className="text-sm font-bold font-mono mt-0.5">
                  {Math.max(MIN_HYSTERESIS_DBM, enterRssi - exitRssi)} dBm
                </p>
              </div>
              <div
                className="rounded-xl p-3 border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <p style={{ color: 'var(--muted)' }}>Walk-Away Delay</p>
                <p className="text-sm font-bold font-mono mt-0.5">{exitTimeoutS} seconds</p>
              </div>
            </div>

            {saveError && (
              <p className="text-xs font-medium" style={{ color: 'var(--danger)' }}>
                {saveError}
              </p>
            )}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => setStep('lock')}
                disabled={saving}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </button>
              <button
                type="button"
                disabled={saving || !client.isAuthenticated}
                onClick={() => void handleSave()}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold text-white disabled:opacity-50 inline-flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--success)' }}
              >
                <Check className="w-4 h-4" />
                {saving ? 'Saving to ESP32…' : 'Save to CAN Do'}
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
