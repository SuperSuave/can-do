import React from 'react';
import { Button, Slider, Switch } from '@heroui/react';
import {
  Battery,
  BatteryWarning,
  Clock,
  Moon,
  ShieldAlert,
} from 'lucide-react';
import type { UserPreferences } from '../../types/settings';
import type { PowerGateStatus, SystemStatusSnapshot } from '../../utils/systemStatus';
import { STANDARD_TIMEZONES, getTimezoneLabel } from '../../utils/timezone';

export interface PowerTimeViewProps {
  status: SystemStatusSnapshot | null;
  localPrefs: UserPreferences;
  powerGate: PowerGateStatus;
  getApiUrl: (endpoint: string) => string;
  onSavePreferences: (updated: Partial<UserPreferences>) => void;
  onSyncTime: () => void;
  onRefreshStatus: () => void;
}

export const PowerTimeView: React.FC<PowerTimeViewProps> = ({
  status,
  localPrefs,
  powerGate,
  getApiUrl,
  onSavePreferences,
  onSyncTime,
  onRefreshStatus,
}) => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-separator">
        <div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Power & Time
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Protect the 12V auxiliary battery, tune UDS sleep timers, and align device clock schedules
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs font-mono tabular-nums shrink-0">
          {powerGate.hasValid12vReading && powerGate.vbatVolts !== null && (
            <span
              className={`inline-flex items-center gap-1 font-semibold ${
                powerGate.is12vGated ? 'text-danger' : 'text-success'
              }`}
            >
              {powerGate.is12vGated ? <BatteryWarning className="w-3.5 h-3.5" /> : <Battery className="w-3.5 h-3.5" />}
              <span>{powerGate.vbatVolts.toFixed(1)}V</span>
            </span>
          )}
          {powerGate.hasValid12vReading && powerGate.vbatVolts !== null && (
            <span aria-hidden="true" className="text-border">·</span>
          )}
          <span className={`font-sans text-xs font-medium ${powerGate.isLowPowerTier ? 'text-warning' : 'text-muted'}`}>
            Tier: {powerGate.powerTierLabel}
          </span>
        </div>
      </div>

      {/* Section 1: Power Management & 12V Protection Gate */}
      <section
        id="power-management-card"
        className="rounded-xl bg-surface border border-border overflow-hidden"
      >
        <div className="p-4 sm:p-5 border-b border-separator space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Battery className={`w-4 h-4 ${powerGate.is12vGated ? 'text-danger' : 'text-success'}`} />
              <span>12V Battery Protection & Sleep Timers</span>
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Halts active UDS queries when 12V voltage drops or the vehicle enters sleep.
            </p>
          </div>

          {powerGate.isGated && powerGate.badgeText && (
            <div
              className={`p-3 rounded-lg border flex items-center gap-2.5 text-xs font-semibold ${
                powerGate.is12vGated
                  ? 'bg-danger-soft text-danger-soft-foreground border-danger/40'
                  : 'bg-warning-soft text-warning-soft-foreground border-warning/40'
              }`}
            >
              <BatteryWarning className={`w-4 h-4 shrink-0 ${powerGate.is12vGated ? 'text-danger' : 'text-warning'}`} />
              <span>{powerGate.badgeText}</span>
            </div>
          )}
        </div>

        {/* Hairline-divided 2x2 controls grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 divide-separator">
          {/* 12V Cutoff Gate */}
          <div className="p-4 sm:p-5 space-y-2.5 sm:border-r sm:border-b border-separator">
            {(() => {
              const is12vGateEnabled = localPrefs.min_12v_gate_enabled !== false;
              const hwCutoff =
                typeof status?.low_vbat_cutoff_volts === 'number' && status.low_vbat_cutoff_volts > 0
                  ? status.low_vbat_cutoff_volts
                  : 11.5;
              return (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldAlert
                        className={`w-4 h-4 shrink-0 ${
                          is12vGateEnabled ? 'text-warning' : 'text-danger'
                        }`}
                      />
                      <span className="text-xs font-semibold text-foreground">12V Cutoff Gate</span>
                    </div>
                    <Switch
                      isSelected={is12vGateEnabled}
                      onChange={isSelected =>
                        onSavePreferences({
                          min_12v_gate_enabled: isSelected,
                          low_vbat_cutoff_volts: isSelected ? 11.5 : 0,
                        })
                      }
                      size="sm"
                      aria-label="Enable 12V Cutoff Gate"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                        <span
                          className={`text-[11px] font-medium ${
                            is12vGateEnabled ? 'text-muted' : 'text-danger'
                          }`}
                        >
                          {is12vGateEnabled ? 'On' : 'Off'}
                        </span>
                      </Switch.Content>
                    </Switch>
                  </div>
                  <p className="text-[11px] text-muted leading-relaxed">
                    {is12vGateEnabled
                      ? `Halts active UDS requests below the gate threshold and triggers emergency deep sleep below ${hwCutoff.toFixed(1)}V.`
                      : 'Completely disabled — the hardware will never shut off into low-12V deep sleep and UDS polling will not pause on low voltage.'}
                  </p>
                  {is12vGateEnabled ? (
                    <div className="pt-1 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-muted font-medium">UDS Cutoff Threshold</span>
                        <span className="text-xs font-mono font-bold tabular-nums text-warning">
                          {(localPrefs.min_12v_gate_voltage ?? 12.2).toFixed(1)} V
                        </span>
                      </div>
                      <Slider
                        minValue={11.5}
                        maxValue={12.8}
                        step={0.1}
                        value={localPrefs.min_12v_gate_voltage ?? 12.2}
                        onChange={val => {
                          const num = typeof val === 'number' ? val : val[0];
                          onSavePreferences({ min_12v_gate_voltage: num });
                        }}
                        aria-label="12V Cutoff Gate Voltage"
                        className="w-full"
                      >
                        <Slider.Track className="h-1.5 bg-surface-tertiary rounded-full cursor-pointer relative">
                          <Slider.Fill className="bg-warning rounded-full h-full" />
                          <Slider.Thumb className="w-3.5 h-3.5 bg-warning border-2 border-surface rounded-full shadow cursor-grab active:cursor-grabbing focus:outline-none" />
                        </Slider.Track>
                      </Slider>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-danger/35 bg-danger-soft/80 px-3 py-2 text-[11px] text-danger-soft-foreground leading-relaxed">
                      Always-on override active. Extended parking without charging may drain the 12V auxiliary battery.
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {/* Quiet / Offline Hours */}
          <div className="p-4 sm:p-5 space-y-2.5 sm:border-b border-separator">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Moon className="w-4 h-4 text-accent shrink-0" />
                <span className="text-xs font-semibold text-foreground">Quiet / Offline Hours</span>
              </div>
              <Switch
                isSelected={localPrefs.quiet_hours_enabled}
                onChange={isSelected =>
                  onSavePreferences({ quiet_hours_enabled: isSelected })
                }
                size="sm"
                aria-label="Quiet / Offline Hours"
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  <span className="text-[11px] font-medium text-muted">
                    {localPrefs.quiet_hours_enabled ? 'On' : 'Off'}
                  </span>
                </Switch.Content>
              </Switch>
            </div>
            <p className="text-[11px] text-muted leading-relaxed">
              Suspends active vehicle polling overnight and engages low-power modem sleep using the device timezone below.
            </p>
            {localPrefs.quiet_hours_enabled && (
              <div className="flex flex-wrap items-center gap-2 pt-1 font-mono tabular-nums">
                <input
                  type="time"
                  value={localPrefs.quiet_hours_start || '22:00'}
                  onChange={e => onSavePreferences({ quiet_hours_start: e.target.value })}
                  className="px-2.5 py-1 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                />
                <span className="text-xs text-muted">to</span>
                <input
                  type="time"
                  value={localPrefs.quiet_hours_end || '07:00'}
                  onChange={e => onSavePreferences({ quiet_hours_end: e.target.value })}
                  className="px-2.5 py-1 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                />
              </div>
            )}
          </div>

          {/* Car-Off Sleep Timeout */}
          <div className="p-4 sm:p-5 space-y-2.5 sm:border-r border-separator">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">Car-Off Sleep Timeout</span>
              <span className="text-xs font-mono font-bold tabular-nums text-accent">
                {localPrefs.uds_sleep_delay_sec ?? 10}s
              </span>
            </div>
            <p className="text-[11px] text-muted leading-relaxed">
              Delay after CAN traffic stops before halting UDS queries and entering modem sleep.
            </p>
            <div className="pt-1">
              <input
                type="range"
                min="5"
                max="60"
                step="5"
                value={localPrefs.uds_sleep_delay_sec ?? 10}
                onChange={e =>
                  onSavePreferences({ uds_sleep_delay_sec: parseInt(e.target.value, 10) })
                }
                className="w-full accent-[var(--accent)] cursor-pointer h-1.5 bg-surface-tertiary rounded-lg"
              />
            </div>
          </div>

          {/* Awake Polling Interval */}
          <div className="p-4 sm:p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">Awake Polling Interval</span>
              <span className="text-xs font-mono font-bold tabular-nums text-accent">
                {localPrefs.uds_awake_interval_sec ?? 15}s
              </span>
            </div>
            <p className="text-[11px] text-muted leading-relaxed">
              Frequency of HV BMS UDS queries while parked (<code className="font-mono">0 km/h</code>) or charging; suppressed while driving.
            </p>
            <div className="pt-1">
              <input
                type="range"
                min="5"
                max="60"
                step="5"
                value={localPrefs.uds_awake_interval_sec ?? 15}
                onChange={e =>
                  onSavePreferences({ uds_awake_interval_sec: parseInt(e.target.value, 10) })
                }
                className="w-full accent-[var(--accent)] cursor-pointer h-1.5 bg-surface-tertiary rounded-lg"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: System Timezone & Clock */}
      <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-separator">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Clock className="w-4 h-4 text-accent" />
              <span>System Timezone & Clock</span>
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Drives scheduled automations, quiet hours evaluation, and live device timestamps.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onPress={onSyncTime}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-surface-secondary hover:bg-default-hover text-foreground border border-border whitespace-nowrap w-fit"
            aria-label="Synchronize time and timezone from your browser"
          >
            <Clock className="w-3.5 h-3.5 text-accent" />
            <span>Sync from Browser</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 items-start">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-foreground">Device Timezone</label>
            <select
              value={localPrefs.timezone || status?.timezone || 'US/Pacific'}
              onChange={e => {
                const newTz = e.target.value;
                onSavePreferences({ timezone: newTz });
                fetch(getApiUrl('/api/system/time'), {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ epoch: Math.floor(Date.now() / 1000), timezone: newTz }),
                }).then(() => onRefreshStatus());
              }}
              className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
            >
              {STANDARD_TIMEZONES.map(tz => (
                <option key={tz.id} value={tz.id}>
                  {tz.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted">
              Used on the ESP32 coprocessor for daylight saving transitions and local time rules.
            </p>
          </div>

          <div className="space-y-1.5 sm:pl-4 sm:border-l border-separator">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted font-medium">Current Device Clock</span>
              <span
                className={`text-[11px] font-semibold ${
                  status?.time_synced ? 'text-success' : 'text-warning'
                }`}
              >
                {status?.time_synced ? 'Synchronized' : 'Pending NTP'}
              </span>
            </div>
            <div className="font-mono tabular-nums text-base font-bold text-foreground">
              {status?.system_time || 'Unsynchronized'}
            </div>
            <div className="text-[11px] text-muted">
              Active zone: <span className="text-foreground font-medium">{getTimezoneLabel(status?.timezone || localPrefs.timezone)}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
