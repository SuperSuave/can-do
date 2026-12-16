import React from 'react';
import {
  BatteryWarning,
  Bell,
  Info,
  KeyRound,
  Lock,
  LockOpen,
  SlidersHorizontal,
  Smartphone,
  Vibrate,
} from 'lucide-react';
import type { PaakBackgroundStatus } from '../ble/paakBackground';
import type { PaakSettings } from '../ble/storage';
import { ModalDialog } from './ModalDialog';

interface PaakSettingsModalProps {
  open: boolean;
  paak: PaakSettings;
  bgStatus: PaakBackgroundStatus;
  connected: boolean;
  busy: boolean;
  error: string | null;
  onToggleEnabled: (enabled: boolean) => void;
  onToggleAutoLock: (enabled: boolean) => void;
  onToggleAutoUnlock: (enabled: boolean) => void;
  onToggleNotifications: (enabled: boolean) => void;
  onToggleHaptics: (enabled: boolean) => void;
  onOpenCalibration: () => void;
  onRequestBatteryExemption: () => void;
  onClose: () => void;
}

export function PaakSettingsModal({
  open,
  paak,
  bgStatus,
  connected,
  busy,
  error,
  onToggleEnabled,
  onToggleAutoLock,
  onToggleAutoUnlock,
  onToggleNotifications,
  onToggleHaptics,
  onOpenCalibration,
  onRequestBatteryExemption,
  onClose,
}: PaakSettingsModalProps) {
  const showAndroidBatteryPrompt =
    bgStatus.platform === 'android' && !bgStatus.ignoringBatteryOptimizations;

  return (
    <ModalDialog
      open={open}
      title="Phone-as-a-Key (PaaK)"
      subtitle="Hands-free proximity unlock & walk-away lock"
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Master PaaK Toggle */}
        <div
          className="flex items-center justify-between gap-3 p-3.5 rounded-2xl border"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <p className="font-semibold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              Enable Phone-as-a-Key
            </p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
              Auto-reconnect silently in background without waking the ESP32 out of Standby-Far.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={paak.enabled}
            disabled={busy}
            onClick={() => onToggleEnabled(!paak.enabled)}
            className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50"
            style={{
              backgroundColor: paak.enabled ? 'var(--success)' : 'var(--border)',
            }}
          >
            <span
              className="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform"
              style={{ transform: paak.enabled ? 'translateX(24px)' : 'translateX(4px)' }}
            />
          </button>
        </div>

        {/* Built-in Auto-Lock / Auto-Unlock Toggles */}
        <div
          className="rounded-2xl border divide-y"
          style={{
            backgroundColor: 'var(--surface-secondary)',
            borderColor: 'var(--border)',
            opacity: paak.enabled ? 1 : 0.6,
          }}
        >
          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                Walk-Away Auto-Lock
              </p>
              <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
                Locks doors when the last PaaK phone leaves (car off, doors &amp; trunk closed).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={paak.autoLock}
              disabled={busy || !paak.enabled}
              onClick={() => onToggleAutoLock(!paak.autoLock)}
              className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors disabled:opacity-50"
              style={{
                backgroundColor: paak.autoLock ? 'var(--success)' : 'var(--border)',
              }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform"
                style={{ transform: paak.autoLock ? 'translateX(20px)' : 'translateX(4px)' }}
              />
            </button>
          </div>
          <div className="flex items-center justify-between gap-3 p-3" style={{ borderColor: 'var(--border)' }}>
            <div className="min-w-0">
              <p className="text-xs font-semibold flex items-center gap-2">
                <LockOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                Auto-Unlock on Approach
              </p>
              <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
                Unlocks doors automatically when you walk up while parked.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={paak.autoUnlock}
              disabled={busy || !paak.enabled}
              onClick={() => onToggleAutoUnlock(!paak.autoUnlock)}
              className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors disabled:opacity-50"
              style={{
                backgroundColor: paak.autoUnlock ? 'var(--success)' : 'var(--border)',
              }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform"
                style={{ transform: paak.autoUnlock ? 'translateX(20px)' : 'translateX(4px)' }}
              />
            </button>
          </div>
          <p className="px-3 py-2 text-[11px] leading-snug" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
            Turn either off to manage lock/unlock via custom Automations, iBeacon, or Home Assistant instead.
          </p>
        </div>

        {error && (
          <p className="text-xs font-medium px-1" style={{ color: 'var(--danger)' }}>
            {error}
          </p>
        )}

        {/* Android Battery Optimization Exemption Prompt */}
        {showAndroidBatteryPrompt && (
          <div
            className="rounded-2xl p-3.5 border space-y-2.5"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--accent) 10%, transparent)',
              borderColor: 'color-mix(in oklch, var(--accent) 35%, transparent)',
            }}
          >
            <div className="flex items-start gap-2">
              <BatteryWarning className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
              <div className="text-xs">
                <p className="font-semibold">Battery Optimization Active</p>
                <p className="mt-0.5" style={{ color: 'var(--muted)' }}>
                  Android Doze may delay background BLE reconnects. Exempt CAN Do from battery
                  optimization for instant walk-up unlock.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onRequestBatteryExemption}
              className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Allow Unrestricted Background BLE
            </button>
          </div>
        )}

        {/* Current Thresholds + Calibration Wizard Launch */}
        <div
          className="rounded-2xl p-3.5 border space-y-2.5"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Calibrated Thresholds</span>
            <span className="text-[11px] font-mono" style={{ color: 'var(--muted)' }}>
              {paak.enterRssi} / {paak.exitRssi} dBm · {paak.exitTimeoutS}s
            </span>
          </div>
          <button
            type="button"
            disabled={!connected}
            onClick={onOpenCalibration}
            className="w-full py-2.5 px-3 rounded-xl text-xs font-semibold text-white disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {connected ? 'Open PaaK Calibration Wizard' : 'Connect via BLE to Calibrate'}
          </button>
        </div>

        {/* Local Push & Haptic Feedback Toggles */}
        <div
          className="rounded-2xl border divide-y"
          style={{
            backgroundColor: 'var(--surface-secondary)',
            borderColor: 'var(--border)',
          }}
        >
          <div className="flex items-center justify-between p-3">
            <span className="text-xs font-medium flex items-center gap-2">
              <Bell className="w-3.5 h-3.5" style={{ color: 'var(--muted)' }} />
              Lock / Unlock Push Notifications
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={paak.notifyLockUnlock}
              onClick={() => onToggleNotifications(!paak.notifyLockUnlock)}
              className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors"
              style={{
                backgroundColor: paak.notifyLockUnlock ? 'var(--accent)' : 'var(--border)',
              }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform"
                style={{ transform: paak.notifyLockUnlock ? 'translateX(20px)' : 'translateX(4px)' }}
              />
            </button>
          </div>
          <div className="flex items-center justify-between p-3" style={{ borderColor: 'var(--border)' }}>
            <span className="text-xs font-medium flex items-center gap-2">
              <Vibrate className="w-3.5 h-3.5" style={{ color: 'var(--muted)' }} />
              Haptic Confirmation
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={paak.hapticFeedback}
              onClick={() => onToggleHaptics(!paak.hapticFeedback)}
              className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors"
              style={{
                backgroundColor: paak.hapticFeedback ? 'var(--accent)' : 'var(--border)',
              }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform"
                style={{ transform: paak.hapticFeedback ? 'translateX(20px)' : 'translateX(4px)' }}
              />
            </button>
          </div>
          {bgStatus.supported && (
            <div
              className="flex items-center justify-between p-3 text-xs"
              style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
            >
              <span className="flex items-center gap-2">
                <Smartphone className="w-3.5 h-3.5" />
                Background Service ({bgStatus.platform})
              </span>
              <span className="font-mono font-semibold">
                {bgStatus.running ? (bgStatus.authenticated ? 'Standby-Far' : 'Listening') : 'Foreground'}
              </span>
            </div>
          )}
        </div>

        {/* POWER_TIER_STANDBY vs. POWER_TIER_DEEP_SLEEP Note */}
        <div
          className="rounded-2xl p-3.5 border space-y-1.5 text-xs"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <p className="font-semibold flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            Power Tiers &amp; 12V Battery Protection
          </p>
          <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
            <strong style={{ color: 'var(--foreground)' }}>Standby (POWER_TIER_STANDBY, ~18 mA):</strong>{' '}
            Normal parked state. Background PaaK stays connected in low-power Standby-Far mode and
            unlocks automatically on approach.
          </p>
          <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
            <strong style={{ color: 'var(--foreground)' }}>Deep Sleep (POWER_TIER_DEEP_SLEEP, &lt;1 mA):</strong>{' '}
            Triggered automatically if your 12V battery drops below the low-voltage cutoff (default
            11.5 V for 60 s) or during Quiet Hours. BLE powers off to protect the 12V battery, so
            PaaK pauses until the car wakes via CAN activity (key fob / door handle) or the 30-min
            voltage check recovers.
          </p>
        </div>
      </div>
    </ModalDialog>
  );
}
