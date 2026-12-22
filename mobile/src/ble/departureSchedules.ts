import {
  buildRemoteClimateStartPayload,
  clampRemoteClimateTempC,
} from '@frontend/utils/remoteClimateConfig';

export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const DEPARTURE_DURATIONS = [10, 15, 20, 30] as const;
export const DEPARTURE_CHARGE_TARGETS = [50, 60, 70, 80, 90, 100] as const;

export type DepartureDuration = (typeof DEPARTURE_DURATIONS)[number];

export const DEFAULT_SCHEDULE_DAYS: readonly number[] = [1, 2, 3, 4, 5];
export const DEFAULT_SCHEDULE_TIME = '07:30';
export const DEFAULT_SCHEDULE_TEMP_C = 22;

export interface DepartureSchedule {
  id: string;
  /** Device this schedule belongs to (omitted on legacy schedules). */
  deviceId?: string;
  label: string;
  enabled: boolean;
  /** Local weekdays, 0 = Sunday .. 6 = Saturday. */
  days: number[];
  /** 24-hour local time, HH:MM. */
  time: string;
  tempC: number;
  frontDefrost: boolean;
  rearDefrost: boolean;
  steeringHeat: boolean;
  durationMinutes: DepartureDuration;
  driverSeatHeat: boolean;
  chargeTarget: number | null;
}

export interface DueDepartureSchedule {
  schedule: DepartureSchedule;
  occurrenceKey: string;
  runAtMs: number;
}

export interface DepartureCommand {
  entity: string;
  command: string;
  label: string;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const VALID_DURATIONS = new Set<number>(DEPARTURE_DURATIONS);
const VALID_CHARGE_TARGETS = new Set<number>(DEPARTURE_CHARGE_TARGETS);

function makeScheduleId(): string {
  return `sched_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeDays(raw: unknown, fallback: readonly number[]): number[] {
  if (!Array.isArray(raw)) return [...fallback];
  const set = new Set<number>();
  for (const item of raw) {
    const n = typeof item === 'number' ? item : Number(item);
    if (Number.isInteger(n) && n >= 0 && n <= 6) {
      set.add(n);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function parseTime(time: string): { hours: number; minutes: number } | null {
  if (!TIME_RE.test(time)) return null;
  const [hours, minutes] = time.split(':').map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  return { hours, minutes };
}

function sanitizeOne(raw: unknown, index: number): DepartureSchedule | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const label =
    typeof src.label === 'string' && src.label.trim()
      ? src.label.trim().slice(0, 40)
      : 'Departure';
  const time =
    typeof src.time === 'string' && TIME_RE.test(src.time.trim())
      ? src.time.trim()
      : DEFAULT_SCHEDULE_TIME;
  const rawTemp = typeof src.tempC === 'number' && Number.isFinite(src.tempC)
    ? src.tempC
    : DEFAULT_SCHEDULE_TEMP_C;
  const duration =
    typeof src.durationMinutes === 'number' && VALID_DURATIONS.has(src.durationMinutes)
      ? (src.durationMinutes as DepartureDuration)
      : 15;
  const chargeTarget =
    typeof src.chargeTarget === 'number' && VALID_CHARGE_TARGETS.has(src.chargeTarget)
      ? src.chargeTarget
      : null;
  const id =
    typeof src.id === 'string' && src.id.trim()
      ? src.id.trim()
      : `sched_${index}_${Math.random().toString(36).slice(2, 7)}`;
  const deviceId =
    typeof src.deviceId === 'string' && src.deviceId.trim()
      ? src.deviceId.trim().slice(0, 64)
      : undefined;

  return {
    id,
    ...(deviceId ? { deviceId } : {}),
    label,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    days: sanitizeDays(src.days, DEFAULT_SCHEDULE_DAYS),
    time,
    tempC: clampRemoteClimateTempC(rawTemp),
    frontDefrost: Boolean(src.frontDefrost),
    rearDefrost: Boolean(src.rearDefrost),
    steeringHeat: Boolean(src.steeringHeat),
    durationMinutes: duration,
    driverSeatHeat: Boolean(src.driverSeatHeat),
    chargeTarget,
  };
}

export function sanitizeDepartureSchedules(raw: unknown): DepartureSchedule[] {
  if (!Array.isArray(raw)) return [];
  const out: DepartureSchedule[] = [];
  const seenIds = new Set<string>();
  raw.forEach((item, index) => {
    const clean = sanitizeOne(item, index);
    if (!clean) return;
    if (seenIds.has(clean.id)) {
      clean.id = makeScheduleId();
    }
    seenIds.add(clean.id);
    out.push(clean);
  });
  return out;
}

/**
 * Returns the schedules that belong to the given device. Legacy schedules without a
 * deviceId stay visible so they can be edited and claimed by the current car.
 */
export function filterSchedulesForDevice(
  schedules: readonly DepartureSchedule[],
  deviceId: string | undefined | null
): DepartureSchedule[] {
  if (!deviceId) return [...schedules];
  return schedules.filter((s) => !s.deviceId || s.deviceId === deviceId);
}

export function createDepartureSchedule(
  overrides: Partial<DepartureSchedule> = {}
): DepartureSchedule {
  const base: DepartureSchedule = {
    id: makeScheduleId(),
    label: 'Departure',
    enabled: true,
    days: [...DEFAULT_SCHEDULE_DAYS],
    time: DEFAULT_SCHEDULE_TIME,
    tempC: DEFAULT_SCHEDULE_TEMP_C,
    frontDefrost: false,
    rearDefrost: false,
    steeringHeat: false,
    durationMinutes: 15,
    driverSeatHeat: false,
    chargeTarget: null,
  };
  const merged = { ...base, ...overrides, id: overrides.id ?? base.id };
  return sanitizeOne(merged, 0) ?? base;
}

/**
 * Returns the next local run time (epoch ms) strictly after `fromMs`.
 * Returns null when the schedule is disabled or has no valid days.
 */
export function getNextScheduleRun(schedule: DepartureSchedule, fromMs: number): number | null {
  if (!schedule.enabled) return null;
  const days = sanitizeDays(schedule.days, []);
  if (days.length === 0) return null;
  const parsed = parseTime(schedule.time);
  if (!parsed) return null;

  const from = new Date(fromMs);
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(
      from.getFullYear(),
      from.getMonth(),
      from.getDate() + offset,
      parsed.hours,
      parsed.minutes,
      0,
      0
    );
    if (!days.includes(candidate.getDay())) continue;
    if (candidate.getTime() > fromMs) return candidate.getTime();
  }
  return null;
}

/**
 * Finds enabled schedules whose local occurrence is due now (within the grace window)
 * and has not already fired for that occurrence.
 */
export function findDueSchedules(
  schedules: readonly DepartureSchedule[],
  nowMs: number,
  lastRuns: Record<string, string>,
  graceMs = 5 * 60_000
): DueDepartureSchedule[] {
  const due: DueDepartureSchedule[] = [];
  const now = new Date(nowMs);
  const safeGrace = Math.max(0, graceMs);

  for (const schedule of schedules) {
    if (!schedule.enabled) continue;
    const days = sanitizeDays(schedule.days, []);
    if (days.length === 0) continue;
    const parsed = parseTime(schedule.time);
    if (!parsed) continue;

    for (let back = 0; back <= 1; back += 1) {
      const candidate = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - back,
        parsed.hours,
        parsed.minutes,
        0,
        0
      );
      if (!days.includes(candidate.getDay())) continue;
      const runAtMs = candidate.getTime();
      if (runAtMs > nowMs) continue;
      if (nowMs - runAtMs > safeGrace) continue;
      const occurrenceKey = `${schedule.id}|${runAtMs}`;
      if (lastRuns[schedule.id] === occurrenceKey) continue;
      due.push({ schedule, occurrenceKey, runAtMs });
      break;
    }
  }
  return due;
}

export function buildDepartureCommands(schedule: DepartureSchedule): DepartureCommand[] {
  const commands: DepartureCommand[] = [];
  if (schedule.chargeTarget !== null && VALID_CHARGE_TARGETS.has(schedule.chargeTarget)) {
    commands.push({
      entity: 'ac_charging_limit',
      command: `${schedule.chargeTarget}%`,
      label: `Charge limit ${schedule.chargeTarget}%`,
    });
  }
  commands.push({
    entity: 'remote_climate_tmu',
    command: buildRemoteClimateStartPayload({
      tempC: clampRemoteClimateTempC(schedule.tempC),
      frontDefrost: schedule.frontDefrost,
      rearDefrost: schedule.rearDefrost,
      steeringHeat: schedule.steeringHeat,
      durationMinutes: schedule.durationMinutes,
    }),
    label: `Departure climate: ${schedule.label}`,
  });
  if (schedule.driverSeatHeat) {
    commands.push({
      entity: 'drivers_seat_comfort',
      command: 'High Heat',
      label: 'Driver seat heat',
    });
  }
  return commands;
}

export function formatScheduleDays(days: readonly number[]): string {
  const clean = sanitizeDays(days, []);
  if (clean.length === 0) return 'No days';
  if (clean.length === 7) return 'Every day';
  if (clean.length === 5 && clean.every((d) => d >= 1 && d <= 5)) return 'Weekdays';
  if (clean.length === 2 && clean[0] === 0 && clean[1] === 6) return 'Weekends';
  return clean.map((d) => WEEKDAY_LABELS[d]).join(', ');
}

export function formatScheduleTime(
  time: string,
  unitSystem: 'imperial' | 'metric' = 'imperial'
): string {
  const parsed = parseTime(time);
  if (!parsed) return time;
  const hh = parsed.hours.toString().padStart(2, '0');
  const mm = parsed.minutes.toString().padStart(2, '0');
  if (unitSystem === 'metric') return `${hh}:${mm}`;
  const h12 = parsed.hours % 12 || 12;
  const suffix = parsed.hours < 12 ? 'AM' : 'PM';
  return `${h12}:${mm} ${suffix}`;
}

export function describeScheduleSummary(
  schedule: DepartureSchedule,
  unitSystem: 'imperial' | 'metric' = 'imperial'
): string {
  const temp =
    unitSystem === 'imperial'
      ? `${Math.round((schedule.tempC * 9) / 5 + 32)}°F`
      : `${schedule.tempC.toFixed(1)}°C`;
  const parts = [temp, `${schedule.durationMinutes} min`];
  if (schedule.frontDefrost) parts.push('Front defrost');
  if (schedule.rearDefrost) parts.push('Rear defrost');
  if (schedule.steeringHeat) parts.push('Wheel heat');
  if (schedule.driverSeatHeat) parts.push('Seat heat');
  if (schedule.chargeTarget !== null) parts.push(`Charge ${schedule.chargeTarget}%`);
  return parts.join(' · ');
}
