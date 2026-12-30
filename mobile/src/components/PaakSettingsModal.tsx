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
  min12vGateEnabled?: boolean;
  lowVbatCutoffVolts?: number;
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
  min12vGateEnabled = true,
  lowVbatCutoffVolts = 11.5,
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
  const isLowVbatCutoffEnabled =
    min12vGateEnabled !== false &&
    typeof lowVbatCutoffVolts === 'number' &&
    Number.isFinite(lowVbatCutoffVolts) &&
    lowVbatCutoffVolts > 0;

  return (
    <ModalDialog
      open={open}
      title="Phone auto lock and unlock"
      subtitle="Unlock as you walk up and lock as you walk away"
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Master PaaK Toggle */}
        <div className="dash-tactile-well flex items-center justify-between gap-3 p-3.5 rounded-2xl">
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
            className="mobile-switch"
          >
            <span className="mobile-switch-thumb" />
          </button>
        </div>

        {/* Built-in Auto-Lock / Auto-Unlock Toggles */}
        <div
          className="dash-tactile-well mobile-divide rounded-2xl"
          style={{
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
              className="mobile-switch mobile-switch--sm"
            >
              <span className="mobile-switch-thumb" />
            </button>
          </div>
          <div
            className="flex items-center justify-between gap-3 p-3"
            style={{ borderColor: 'color-mix(in oklab, var(--separator) 72%, transparent)' }}
          >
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
              className="mobile-switch mobile-switch--sm"
            >
              <span className="mobile-switch-thumb" />
            </button>
          </div>
          <p
            className="px-3 py-2 text-[11px] leading-snug"
            style={{
              borderColor: 'color-mix(in oklab, var(--separator) 72%, transparent)',
              color: 'var(--muted)',
            }}
          >
            Turn either one off to use Automations, Bluetooth beacons, or Home Assistant for lock and unlock instead.
          </p>
        </div>

        {/* Automatic Driver Profile Selection */}
        <fieldset className="dash-tactile-well rounded-2xl p-3.5 space-y-2.5">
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
                  } ${selected ? '' : 'dash-tactile-btn'}`}
                  style={
                    selected
                      ? {
                          backgroundColor: 'color-mix(in oklch, var(--accent) 14%, var(--tactile-card-bg))',
                          borderColor: 'var(--accent)',
                          outlineColor: 'var(--accent)',
                          boxShadow: 'var(--tactile-btn-shadow)',
                        }
                      : { outlineColor: 'var(--accent)' }
                  }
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
              className="mobile-primary-btn w-full py-2 px-3 rounded-xl text-xs font-semibold"
            >
              Allow background Bluetooth
            </button>
          </div>
        )}

        {/* Current Thresholds + Calibration Wizard Launch */}
        <div className="dash-tactile-well rounded-2xl p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <span className="text-xs font-semibold">Unlock and lock signal levels</span>
            <span className="text-[11px] font-mono whitespace-nowrap shrink-0" style={{ color: 'var(--muted)' }}>
              {paak.enterRssi} / {paak.exitRssi} dBm · {paak.exitTimeoutS}s
            </span>
          </div>
          <button
            type="button"
            disabled={!connected}
            onClick={onOpenCalibration}
            className="mobile-primary-btn w-full py-2.5 px-3 rounded-xl text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {connected ? 'Open calibration' : 'Connect by Bluetooth to calibrate'}
          </button>
        </div>

        {/* Local Push & Haptic Feedback Toggles */}
        <div className="dash-tactile-well mobile-divide rounded-2xl">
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
              className="mobile-switch mobile-switch--sm mobile-switch--accent"
            >
              <span className="mobile-switch-thumb" />
            </button>
          </div>
          <div
            className="flex items-center justify-between p-3"
            style={{ borderColor: 'color-mix(in oklab, var(--separator) 72%, transparent)' }}
          >
            <span className="text-xs font-medium flex items-center gap-2">
              <Vibrate className="w-3.5 h-3.5" style={{ color: 'var(--muted)' }} />
              Haptic Confirmation
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={paak.hapticFeedback}
              onClick={() => onToggleHaptics(!paak.hapticFeedback)}
              className="mobile-switch mobile-switch--sm mobile-switch--accent"
            >
              <span className="mobile-switch-thumb" />
            </button>
          </div>
          {bgStatus.supported && (
            <div
              className="flex items-center justify-between p-3 text-xs"
              style={{
                borderColor: 'color-mix(in oklab, var(--separator) 72%, transparent)',
                color: 'var(--muted)',
              }}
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
        <div className="dash-tactile-well rounded-2xl p-3.5 space-y-1.5 text-xs">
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
            {isLowVbatCutoffEnabled
              ? `Turns on when the 12V battery drops below the device cut-off (${lowVbatCutoffVolts.toFixed(1)} V for 60 seconds) or during quiet hours. Bluetooth turns off to protect the 12V battery, so phone auto lock and unlock pauses until the car wakes (key fob or door handle) or the 30-minute battery check passes.`
              : 'Turns on during quiet hours (12V low-voltage cut-off is currently disabled on this device). Bluetooth turns off during deep sleep, so phone auto lock and unlock pauses until the car wakes (key fob or door handle).'}
          </p>
        </div>
      </div>
    </ModalDialog>
  );
}
