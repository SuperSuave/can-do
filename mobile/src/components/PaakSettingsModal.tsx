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
  UserRound,
  Vibrate,
} from 'lucide-react';
import type { PaakBackgroundStatus } from '../ble/paakBackground';
import { describeBackgroundServiceStatus } from '../ble/backgroundStatus';
import { DRIVER_PROFILE_OPTIONS, type DriverProfileId } from '../ble/protocol';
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
  onChangeDriverProfile: (profile: DriverProfileId) => void;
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
  onChangeDriverProfile,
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
      title="Phone auto lock and unlock"
      subtitle="Unlock as you walk up and lock as you walk away"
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
              Enable phone auto lock and unlock
            </p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
              Reconnects in the background without waking the car module from standby.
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
                Locks doors when the last phone leaves (car off, doors and trunk closed).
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
            Turn either one off to use Automations, Bluetooth beacons, or Home Assistant for lock and unlock instead.
          </p>
        </div>

        {/* Automatic Driver Profile Selection */}
        <fieldset
          className="rounded-2xl p-3.5 border space-y-2.5"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <legend className="sr-only">Driving profile for this phone</legend>
          <div>
            <p className="text-xs font-semibold flex items-center gap-1.5">
              <UserRound className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              Driving profile for this phone
            </p>
            <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
              When multiple paired phones are near the car at unlock or startup, the phone closest to the CAN Do module selects its driver profile before you tap Confirm.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {DRIVER_PROFILE_OPTIONS.map((opt) => {
              const selected = paak.driverProfile === opt.value;
              const inputId = `paak-driver-profile-${opt.value}`;
              return (
                <label
                  key={opt.value}
                  htmlFor={inputId}
                  className={`relative flex items-center gap-2 px-3 py-2.5 min-h-12 rounded-xl border transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 ${
                    busy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                  }`}
                  style={{
                    backgroundColor: selected
                      ? 'color-mix(in oklch, var(--accent) 14%, transparent)'
                      : 'var(--surface)',
                    borderColor: selected ? 'var(--accent)' : 'var(--border)',
                    outlineColor: 'var(--accent)',
                  }}
                >
                  <input
                    id={inputId}
                    type="radio"
                    name="paak_driver_profile"
                    value={opt.value}
                    checked={selected}
                    disabled={busy}
                    onChange={() => onChangeDriverProfile(opt.value)}
                    className="sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className="w-3.5 h-3.5 rounded-full border-2 shrink-0 flex items-center justify-center"
                    style={{
                      borderColor: selected ? 'var(--accent)' : 'var(--muted)',
                    }}
                  >
                    {selected && (
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ backgroundColor: 'var(--accent)' }}
                      />
                    )}
                  </span>
                  <span className="text-xs font-semibold truncate">{opt.shortLabel}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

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
                <p className="font-semibold">Battery saver is on</p>
                <p className="mt-0.5" style={{ color: 'var(--muted)' }}>
                  Android may pause Bluetooth in the background. Allow CAN Do to run without battery limits for instant unlock.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onRequestBatteryExemption}
              className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Allow background Bluetooth
            </button>
          </div>
        )}

        {/* Current Thresholds + Calibration Wizard Launch */}
        <div
          className="rounded-2xl p-3.5 border space-y-2.5"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Unlock and lock signal levels</span>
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
            {connected ? 'Open calibration' : 'Connect by Bluetooth to calibrate'}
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
                Background service ({bgStatus.platform})
              </span>
              <span className="font-mono font-semibold">
                {describeBackgroundServiceStatus(bgStatus)}
              </span>
            </div>
          )}
        </div>

        {/* Standby vs. deep sleep note */}
        <div
          className="rounded-2xl p-3.5 border space-y-1.5 text-xs"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <p className="font-semibold flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            Power modes &amp; 12V battery protection
          </p>
          <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
            <strong style={{ color: 'var(--foreground)' }}>Standby (~18 mA):</strong>{' '}
            The normal parked mode. Phone auto lock and unlock stays connected and uses little power. It unlocks when you walk up.
          </p>
          <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
            <strong style={{ color: 'var(--foreground)' }}>Deep sleep (&lt;1 mA):</strong>{' '}
            Turns on when the 12V battery drops below the cut-off (11.5 V by default for 60 seconds) or during quiet hours. Bluetooth turns off to protect the 12V battery, so phone auto lock and unlock pauses until the car wakes (key fob or door handle) or the 30-minute battery check passes.
          </p>
        </div>
      </div>
    </ModalDialog>
  );
}
