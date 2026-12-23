import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  ChevronLeft,
  Loader2,
  Minus,
  Pencil,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  formatRemoteClimateTemp,
  stepRemoteClimateTempC,
} from '@frontend/utils/remoteClimateConfig';
import {
  DEPARTURE_CHARGE_TARGETS,
  DEPARTURE_DURATIONS,
  WEEKDAY_LABELS,
  createDepartureSchedule,
  describeScheduleSummary,
  formatScheduleDays,
  formatScheduleTime,
  getNextScheduleRun,
  type DepartureDuration,
  type DepartureSchedule,
} from '../ble/departureSchedules';
import { ModalDialog } from './ModalDialog';

interface DepartureSchedulesModalProps {
  open: boolean;
  schedules: DepartureSchedule[];
  unitSystem: 'imperial' | 'metric';
  connected: boolean;
  onChange: (next: DepartureSchedule[]) => void;
  onRunNow: (schedule: DepartureSchedule) => Promise<{ ok: boolean; message: string }>;
  onClose: () => void;
}

const EDIT_TOGGLES: Array<{
  key: 'frontDefrost' | 'rearDefrost' | 'steeringHeat' | 'driverSeatHeat';
  label: string;
  hint: string;
}> = [
  { key: 'frontDefrost', label: 'Front defrost', hint: 'Clear the windshield' },
  { key: 'rearDefrost', label: 'Rear defrost', hint: 'Clear the rear window' },
  { key: 'steeringHeat', label: 'Heated wheel', hint: 'Warm the steering wheel' },
  { key: 'driverSeatHeat', label: 'Driver seat heat', hint: 'Set driver seat to high heat' },
];

function Toggle({
  checked,
  label,
  disabled,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50"
      style={{ backgroundColor: checked ? 'var(--success)' : 'var(--border)' }}
    >
      <span
        className="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform"
        style={{ transform: checked ? 'translateX(24px)' : 'translateX(4px)' }}
      />
    </button>
  );
}

function nextRunLabel(schedule: DepartureSchedule, unitSystem: 'imperial' | 'metric'): string {
  const next = getNextScheduleRun(schedule, Date.now());
  if (next === null) {
    return schedule.enabled ? 'No run days selected' : 'Off';
  }
  const date = new Date(next);
  const day = WEEKDAY_LABELS[date.getDay()];
  return `Next: ${day} ${formatScheduleTime(
    `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`,
    unitSystem
  )}`;
}

export function DepartureSchedulesModal({
  open,
  schedules,
  unitSystem,
  connected,
  onChange,
  onRunNow,
  onClose,
}: DepartureSchedulesModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DepartureSchedule | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const tempUnit = unitSystem === 'imperial' ? 'F' : 'C';

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setDraft(null);
      setStatusMsg(null);
      setBusyId(null);
    }
  }, [open]);

  const canSaveDraft = useMemo(() => {
    if (!draft) return false;
    return draft.days.length > 0 && /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time);
  }, [draft]);

  const startAdd = () => {
    setEditingId(null);
    setDraft(createDepartureSchedule({ label: 'Departure' }));
    setStatusMsg(null);
  };

  const startEdit = (schedule: DepartureSchedule) => {
    setEditingId(schedule.id);
    setDraft({ ...schedule, days: [...schedule.days] });
    setStatusMsg(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(null);
    setStatusMsg(null);
  };

  const saveDraft = () => {
    if (!draft) return;
    if (draft.days.length === 0) {
      setStatusMsg('Pick at least one day.');
      return;
    }
    const clean = createDepartureSchedule({
      ...draft,
      label: draft.label.trim() || 'Departure',
    });
    const next = editingId
      ? schedules.map((s) => (s.id === editingId ? clean : s))
      : [...schedules, clean];
    onChange(next);
    setEditingId(null);
    setDraft(null);
    setStatusMsg(editingId ? 'Schedule updated.' : 'Schedule saved.');
  };

  const toggleEnabled = (schedule: DepartureSchedule, enabled: boolean) => {
    onChange(schedules.map((s) => (s.id === schedule.id ? { ...s, enabled } : s)));
  };

  const deleteSchedule = (id: string) => {
    onChange(schedules.filter((s) => s.id !== id));
    if (editingId === id) {
      setEditingId(null);
      setDraft(null);
    }
    setStatusMsg('Schedule deleted.');
  };

  const runNow = async (schedule: DepartureSchedule) => {
    if (!connected) {
      setStatusMsg('Not connected. Connect over Bluetooth or Remote to run this schedule.');
      return;
    }
    setBusyId(schedule.id);
    setStatusMsg(null);
    try {
      const res = await onRunNow(schedule);
      setStatusMsg(res.message || (res.ok ? 'Schedule sent.' : 'Schedule failed.'));
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Schedule failed.');
    } finally {
      setBusyId(null);
    }
  };

  const updateDraft = (patch: Partial<DepartureSchedule>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const toggleDraftDay = (day: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const has = prev.days.includes(day);
      const nextDays = has
        ? prev.days.filter((d) => d !== day)
        : [...prev.days, day].sort((a, b) => a - b);
      return { ...prev, days: nextDays };
    });
  };

  return (
    <ModalDialog
      open={open}
      title="Departure schedules"
      subtitle="Warm or cool the cabin before you leave"
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        <div
          className="rounded-2xl p-3 border flex items-start gap-2 text-[11px] leading-snug"
          style={{
            backgroundColor: 'var(--surface-secondary)',
            borderColor: 'var(--border)',
            color: 'var(--muted)',
          }}
        >
          <CalendarClock className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
          <span>
            Schedules run while the app is open and the car link is connected over Bluetooth or
            Remote. Keep the app open at the scheduled time.
          </span>
        </div>

        {statusMsg && (
          <div
            role="status"
            className="rounded-xl p-2.5 text-xs border"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--accent) 10%, transparent)',
              borderColor: 'color-mix(in oklch, var(--accent) 30%, transparent)',
            }}
          >
            {statusMsg}
          </div>
        )}

        {draft ? (
          <div
            className="rounded-2xl border p-3.5 space-y-3"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">{editingId ? 'Edit schedule' : 'New schedule'}</p>
              <button
                type="button"
                onClick={cancelEdit}
                className="inline-flex min-h-10 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold"
                style={{ color: 'var(--muted)' }}
              >
                <ChevronLeft className="w-4 h-4" />
                Back
              </button>
            </div>

            <div>
              <label
                htmlFor="schedule-label"
                className="block text-xs font-medium mb-1"
                style={{ color: 'var(--muted)' }}
              >
                Name
              </label>
              <input
                id="schedule-label"
                type="text"
                maxLength={40}
                value={draft.label}
                onChange={(e) => updateDraft({ label: e.target.value })}
                placeholder="Departure"
                className="w-full min-h-11 px-3 rounded-xl text-sm border"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              />
            </div>

            <div>
              <label
                htmlFor="schedule-time"
                className="block text-xs font-medium mb-1"
                style={{ color: 'var(--muted)' }}
              >
                Leave time
              </label>
              <input
                id="schedule-time"
                type="time"
                value={draft.time}
                onChange={(e) => updateDraft({ time: e.target.value })}
                className="w-full min-h-11 px-3 rounded-xl text-sm border font-mono"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              />
            </div>

            <div>
              <p className="text-xs font-medium mb-1.5" style={{ color: 'var(--muted)' }}>
                Days
              </p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Schedule days">
                {WEEKDAY_LABELS.map((label, day) => {
                  const active = draft.days.includes(day);
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleDraftDay(day)}
                      className="min-h-10 min-w-10 px-2 rounded-xl text-xs font-semibold border transition-colors"
                      style={{
                        backgroundColor: active
                          ? 'var(--accent)'
                          : 'var(--surface)',
                        borderColor: active ? 'var(--accent)' : 'var(--border)',
                        color: active ? 'var(--accent-foreground)' : 'var(--foreground)',
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold">Cabin temperature</p>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
                  Starts climate before you leave
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-label="Cooler"
                  onClick={() =>
                    updateDraft({ tempC: stepRemoteClimateTempC(draft.tempC, -1, tempUnit) })
                  }
                  className="flex h-10 w-10 items-center justify-center rounded-xl border"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-16 text-center text-sm font-semibold tabular-nums">
                  {formatRemoteClimateTemp(draft.tempC, tempUnit)}
                </span>
                <button
                  type="button"
                  aria-label="Warmer"
                  onClick={() =>
                    updateDraft({ tempC: stepRemoteClimateTempC(draft.tempC, 1, tempUnit) })
                  }
                  className="flex h-10 w-10 items-center justify-center rounded-xl border"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="schedule-duration"
                className="block text-xs font-medium mb-1"
                style={{ color: 'var(--muted)' }}
              >
                Climate run time
              </label>
              <select
                id="schedule-duration"
                value={draft.durationMinutes}
                onChange={(e) =>
                  updateDraft({ durationMinutes: Number(e.target.value) as DepartureDuration })
                }
                className="w-full min-h-11 px-3 rounded-xl text-sm border"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {DEPARTURE_DURATIONS.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} minutes
                  </option>
                ))}
              </select>
            </div>

            <div
              className="rounded-xl border divide-y overflow-hidden"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              {EDIT_TOGGLES.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-3 px-3 py-2.5"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">{item.label}</p>
                    <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                      {item.hint}
                    </p>
                  </div>
                  <Toggle
                    checked={Boolean(draft[item.key])}
                    label={item.label}
                    onChange={(value) => updateDraft({ [item.key]: value })}
                  />
                </div>
              ))}
            </div>

            <div>
              <p className="text-xs font-medium mb-1.5" style={{ color: 'var(--muted)' }}>
                Charge target before leaving
              </p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Charge target">
                <button
                  type="button"
                  aria-pressed={draft.chargeTarget === null}
                  onClick={() => updateDraft({ chargeTarget: null })}
                  className="min-h-10 px-3 rounded-xl text-xs font-semibold border"
                  style={{
                    backgroundColor: draft.chargeTarget === null ? 'var(--accent)' : 'var(--surface)',
                    borderColor: draft.chargeTarget === null ? 'var(--accent)' : 'var(--border)',
                    color: draft.chargeTarget === null ? 'var(--accent-foreground)' : 'var(--foreground)',
                  }}
                >
                  Off
                </button>
                {DEPARTURE_CHARGE_TARGETS.map((target) => {
                  const active = draft.chargeTarget === target;
                  return (
                    <button
                      key={target}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateDraft({ chargeTarget: target })}
                      className="min-h-10 px-3 rounded-xl text-xs font-semibold border"
                      style={{
                        backgroundColor: active ? 'var(--accent)' : 'var(--surface)',
                        borderColor: active ? 'var(--accent)' : 'var(--border)',
                        color: active ? 'var(--accent-foreground)' : 'var(--foreground)',
                      }}
                    >
                      {target}%
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={cancelEdit}
                className="min-h-11 px-4 rounded-xl text-xs font-semibold border"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canSaveDraft}
                onClick={saveDraft}
                className="min-h-11 px-4 rounded-xl text-xs font-semibold text-white disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save schedule
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
                Saved schedules
              </p>
              <button
                type="button"
                onClick={startAdd}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Plus className="w-4 h-4" />
                Add schedule
              </button>
            </div>

            {schedules.length === 0 ? (
              <div
                className="rounded-2xl border p-6 text-center"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                <CalendarClock className="w-6 h-6 mx-auto mb-2" style={{ color: 'var(--accent)' }} />
                <p className="text-sm font-semibold">No departure schedules yet</p>
                <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
                  Add a weekday time and the car will warm up or cool down before you leave.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {schedules.map((schedule) => (
                  <div
                    key={schedule.id}
                    className="rounded-2xl border p-3.5 space-y-2"
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border)',
                      opacity: schedule.enabled ? 1 : 0.72,
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{schedule.label}</p>
                        <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                          {formatScheduleTime(schedule.time, unitSystem)} ·{' '}
                          {formatScheduleDays(schedule.days)}
                        </p>
                      </div>
                      <Toggle
                        checked={schedule.enabled}
                        label={`Enable ${schedule.label}`}
                        onChange={(value) => toggleEnabled(schedule, value)}
                      />
                    </div>
                    <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                      {describeScheduleSummary(schedule, unitSystem)}
                    </p>
                    <p className="text-[11px] font-medium" style={{ color: 'var(--accent)' }}>
                      {nextRunLabel(schedule, unitSystem)}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={!connected || busyId !== null}
                        onClick={() => void runNow(schedule)}
                        title={connected ? 'Send this schedule now' : 'Not connected'}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-white disabled:opacity-50"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        {busyId === schedule.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        {busyId === schedule.id ? 'Sending…' : 'Run now'}
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(schedule)}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold"
                        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSchedule(schedule.id)}
                        aria-label={`Delete ${schedule.label}`}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          color: 'var(--danger)',
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
