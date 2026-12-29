export type RemoteClimateSeatLevel =
  | 'none'
  | 'heat_low'
  | 'heat_med'
  | 'heat_high'
  | 'cool_low'
  | 'cool_med'
  | 'cool_high';

export interface RemoteClimateFeatureOpts {
  hasHeatedWheel?: boolean;
  hasHeatedSeats?: boolean;
  hasVentilatedSeats?: boolean;
}

export interface RemoteClimateSettings {
  /** Target cabin temperature in Celsius (14.0..32.0 in 0.5°C steps; firmware encodes 2*T - 28). */
  tempC: number;
  frontDefrost: boolean;
  rearDefrost: boolean;
  steeringHeat: boolean;
  /** Optional seat comfort targets sent on M-CAN 0x4A2 D5/D6 at remote climate start. */
  driverSeat?: RemoteClimateSeatLevel;
  passengerSeat?: RemoteClimateSeatLevel;
  rearLeftSeat?: RemoteClimateSeatLevel;
  rearRightSeat?: RemoteClimateSeatLevel;
  /** Auto-stop duration in minutes (10 | 15 | 20 | 30). */
  durationMinutes: number;
}

export interface RemoteClimatePreset {
  id: 'cool' | 'warm' | 'winter';
  label: string;
  settings: RemoteClimateSettings;
}

export const REMOTE_CLIMATE_STORAGE_KEY = 'cando_remote_climate_settings_v1';
export const REMOTE_CLIMATE_DURATIONS = [10, 15, 20, 30] as const;

export const REMOTE_CLIMATE_RING_DELAY_MS = 180;
export const REMOTE_CLIMATE_TAP_MAX_MS = 320;
export const REMOTE_CLIMATE_HOLD_MS = 1200;

export const DEFAULT_REMOTE_CLIMATE_SETTINGS: RemoteClimateSettings = {
  tempC: 22,
  frontDefrost: false,
  rearDefrost: false,
  steeringHeat: false,
  durationMinutes: 15,
};

export const REMOTE_CLIMATE_PRESETS: readonly RemoteClimatePreset[] = [
  {
    id: 'cool',
    label: 'Quick Cool',
    settings: {
      tempC: 20,
      frontDefrost: false,
      rearDefrost: false,
      steeringHeat: false,
      durationMinutes: 15,
    },
  },
  {
    id: 'warm',
    label: 'Cozy Warm',
    settings: {
      tempC: 23,
      frontDefrost: false,
      rearDefrost: false,
      steeringHeat: true,
      durationMinutes: 15,
    },
  },
  {
    id: 'winter',
    label: 'Winter Defrost',
    settings: {
      tempC: 24.5,
      frontDefrost: true,
      rearDefrost: true,
      steeringHeat: true,
      durationMinutes: 20,
    },
  },
];

const VALID_DURATIONS = new Set<number>(REMOTE_CLIMATE_DURATIONS);
const VALID_FRONT_SEAT_LEVELS = new Set<RemoteClimateSeatLevel>([
  'none',
  'heat_low',
  'heat_med',
  'heat_high',
  'cool_low',
  'cool_med',
  'cool_high',
]);

export function sanitizeRemoteClimateSeatLevel(
  raw: unknown,
  opts?: { isRear?: boolean; hasHeatedSeats?: boolean; hasVentilatedSeats?: boolean }
): RemoteClimateSeatLevel {
  if (typeof raw !== 'string') return 'none';
  const norm = raw.trim().toLowerCase() as RemoteClimateSeatLevel;
  if (!VALID_FRONT_SEAT_LEVELS.has(norm) || norm === 'none') return 'none';

  const isHeat = norm.startsWith('heat_');
  const isCool = norm.startsWith('cool_');

  if (isHeat && opts?.hasHeatedSeats === false) return 'none';
  if (isCool && (opts?.isRear || opts?.hasVentilatedSeats === false)) return 'none';
  if (opts?.isRear && norm === 'heat_med') return 'heat_high';
  return norm;
}

export function cycleRemoteClimateSeatHeat(
  current: RemoteClimateSeatLevel | undefined,
  isRear = false
): RemoteClimateSeatLevel {
  if (isRear) {
    switch (current) {
      case 'heat_high':
      case 'heat_med':
        return 'heat_low';
      case 'heat_low':
        return 'none';
      default:
        return 'heat_high';
    }
  }
  switch (current) {
    case 'heat_high':
      return 'heat_med';
    case 'heat_med':
      return 'heat_low';
    case 'heat_low':
      return 'none';
    default:
      return 'heat_high';
  }
}

export function cycleRemoteClimateSeatCool(
  current: RemoteClimateSeatLevel | undefined
): RemoteClimateSeatLevel {
  switch (current) {
    case 'cool_high':
      return 'cool_med';
    case 'cool_med':
      return 'cool_low';
    case 'cool_low':
      return 'none';
    default:
      return 'cool_high';
  }
}

export function formatRemoteClimateSeatLevel(
  level: RemoteClimateSeatLevel | undefined,
  isRear = false
): string {
  switch (level) {
    case 'heat_high':
      return isRear ? 'High' : 'Heat 3';
    case 'heat_med':
      return isRear ? 'High' : 'Heat 2';
    case 'heat_low':
      return isRear ? 'Low' : 'Heat 1';
    case 'cool_high':
      return 'Cool 3';
    case 'cool_med':
      return 'Cool 2';
    case 'cool_low':
      return 'Cool 1';
    default:
      return 'Off';
  }
}

export function clampRemoteClimateTempC(tempC: number): number {
  if (!Number.isFinite(tempC)) return DEFAULT_REMOTE_CLIMATE_SETTINGS.tempC;
  const rounded = Math.round(tempC * 2) / 2;
  return Math.max(14, Math.min(32, rounded));
}

export function sanitizeRemoteClimateSettings(
  raw: Partial<RemoteClimateSettings> | null | undefined,
  opts?: RemoteClimateFeatureOpts
): RemoteClimateSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const tempC = clampRemoteClimateTempC(
    typeof src.tempC === 'number' ? src.tempC : DEFAULT_REMOTE_CLIMATE_SETTINGS.tempC
  );
  const durationMinutes =
    typeof src.durationMinutes === 'number' && VALID_DURATIONS.has(src.durationMinutes)
      ? src.durationMinutes
      : DEFAULT_REMOTE_CLIMATE_SETTINGS.durationMinutes;

  const driverSeat = sanitizeRemoteClimateSeatLevel(src.driverSeat, {
    isRear: false,
    hasHeatedSeats: opts?.hasHeatedSeats,
    hasVentilatedSeats: opts?.hasVentilatedSeats,
  });
  const passengerSeat = sanitizeRemoteClimateSeatLevel(src.passengerSeat, {
    isRear: false,
    hasHeatedSeats: opts?.hasHeatedSeats,
    hasVentilatedSeats: opts?.hasVentilatedSeats,
  });
  const rearLeftSeat = sanitizeRemoteClimateSeatLevel(src.rearLeftSeat, {
    isRear: true,
    hasHeatedSeats: opts?.hasHeatedSeats,
  });
  const rearRightSeat = sanitizeRemoteClimateSeatLevel(src.rearRightSeat, {
    isRear: true,
    hasHeatedSeats: opts?.hasHeatedSeats,
  });

  return {
    tempC,
    frontDefrost: Boolean(src.frontDefrost),
    rearDefrost: Boolean(src.rearDefrost),
    steeringHeat: opts?.hasHeatedWheel === false ? false : Boolean(src.steeringHeat),
    ...(driverSeat !== 'none' ? { driverSeat } : {}),
    ...(passengerSeat !== 'none' ? { passengerSeat } : {}),
    ...(rearLeftSeat !== 'none' ? { rearLeftSeat } : {}),
    ...(rearRightSeat !== 'none' ? { rearRightSeat } : {}),
    durationMinutes,
  };
}

export function loadRemoteClimateSettings(
  storage?: Pick<Storage, 'getItem'> | null
): RemoteClimateSettings {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return { ...DEFAULT_REMOTE_CLIMATE_SETTINGS };
    const raw = store.getItem(REMOTE_CLIMATE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_REMOTE_CLIMATE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<RemoteClimateSettings>;
    return sanitizeRemoteClimateSettings(parsed);
  } catch {
    return { ...DEFAULT_REMOTE_CLIMATE_SETTINGS };
  }
}

export function saveRemoteClimateSettings(
  settings: RemoteClimateSettings,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return;
    const clean = sanitizeRemoteClimateSettings(settings);
    store.setItem(REMOTE_CLIMATE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota / private-browsing failures
  }
}

export function formatRemoteClimateTemp(tempC: number, unit: 'F' | 'C'): string {
  const cleanC = clampRemoteClimateTempC(tempC);
  if (unit === 'F') {
    const tempF = Math.round((cleanC * 9) / 5 + 32);
    return `${tempF}°F`;
  }
  return `${Number.isInteger(cleanC) ? cleanC : cleanC.toFixed(1)}°C`;
}

export function stepRemoteClimateTempC(tempC: number, delta: -1 | 1, unit: 'F' | 'C'): number {
  const cleanC = clampRemoteClimateTempC(tempC);
  if (unit === 'F') {
    const currentF = Math.round((cleanC * 9) / 5 + 32);
    const nextF = Math.max(58, Math.min(90, currentF + delta));
    return clampRemoteClimateTempC(((nextF - 32) * 5) / 9);
  }
  return clampRemoteClimateTempC(cleanC + delta * 0.5);
}

export function buildRemoteClimateStartPayload(
  settings: RemoteClimateSettings,
  opts?: RemoteClimateFeatureOpts
): string {
  const clean = sanitizeRemoteClimateSettings(settings, opts);
  const payload: Record<string, unknown> = {
    action: 'start',
    temp: clean.tempC,
    defrost: clean.frontDefrost,
    rear_defrost: clean.rearDefrost,
    steering_heat: clean.steeringHeat,
    duration: clean.durationMinutes * 60,
  };
  if (clean.driverSeat && clean.driverSeat !== 'none') payload.driver_seat = clean.driverSeat;
  if (clean.passengerSeat && clean.passengerSeat !== 'none') payload.passenger_seat = clean.passengerSeat;
  if (clean.rearLeftSeat && clean.rearLeftSeat !== 'none') payload.rear_left_seat = clean.rearLeftSeat;
  if (clean.rearRightSeat && clean.rearRightSeat !== 'none') payload.rear_right_seat = clean.rearRightSeat;
  return JSON.stringify(payload);
}

export function buildRemoteClimateStopPayload(): string {
  return JSON.stringify({ action: 'stop' });
}

export function formatRemoteClimateSummary(
  settings: RemoteClimateSettings,
  unit: 'F' | 'C',
  opts?: RemoteClimateFeatureOpts
): string {
  const clean = sanitizeRemoteClimateSettings(settings, opts);
  const tempLabel = formatRemoteClimateTemp(clean.tempC, unit);
  const extras: string[] = [];
  if (clean.frontDefrost) {
    extras.push('Defrost');
  } else if (clean.rearDefrost) {
    extras.push('Rear');
  }
  if (clean.steeringHeat) {
    extras.push('Wheel');
  }
  const hasAnySeat =
    Boolean(clean.driverSeat && clean.driverSeat !== 'none') ||
    Boolean(clean.passengerSeat && clean.passengerSeat !== 'none') ||
    Boolean(clean.rearLeftSeat && clean.rearLeftSeat !== 'none') ||
    Boolean(clean.rearRightSeat && clean.rearRightSeat !== 'none');
  if (hasAnySeat) {
    extras.push('Seats');
  }
  if (extras.length === 0) {
    return `${tempLabel} · ${clean.durationMinutes}m`;
  }
  return [tempLabel, ...extras].join(' · ');
}

export function matchesRemoteClimatePreset(
  current: RemoteClimateSettings,
  preset: RemoteClimateSettings,
  opts?: RemoteClimateFeatureOpts
): boolean {
  const a = sanitizeRemoteClimateSettings(current, opts);
  const b = sanitizeRemoteClimateSettings(preset, opts);
  return (
    a.tempC === b.tempC &&
    a.frontDefrost === b.frontDefrost &&
    a.rearDefrost === b.rearDefrost &&
    a.steeringHeat === b.steeringHeat &&
    (a.driverSeat ?? 'none') === (b.driverSeat ?? 'none') &&
    (a.passengerSeat ?? 'none') === (b.passengerSeat ?? 'none') &&
    (a.rearLeftSeat ?? 'none') === (b.rearLeftSeat ?? 'none') &&
    (a.rearRightSeat ?? 'none') === (b.rearRightSeat ?? 'none') &&
    a.durationMinutes === b.durationMinutes
  );
}

export type RemoteClimateReleaseOutcome = 'ignore' | 'tap' | 'aborted_hold';

export function classifyRemoteClimateRelease(
  elapsedMs: number,
  alreadyTriggered: boolean
): RemoteClimateReleaseOutcome {
  if (alreadyTriggered || elapsedMs < 0 || !Number.isFinite(elapsedMs)) {
    return 'ignore';
  }
  if (elapsedMs < REMOTE_CLIMATE_TAP_MAX_MS) {
    return 'tap';
  }
  return 'aborted_hold';
}

export function computeRemoteClimateHoldProgress(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < REMOTE_CLIMATE_RING_DELAY_MS) {
    return 0;
  }
  const span = REMOTE_CLIMATE_HOLD_MS - REMOTE_CLIMATE_RING_DELAY_MS;
  if (span <= 0) return 100;
  const pct = ((elapsedMs - REMOTE_CLIMATE_RING_DELAY_MS) / span) * 100;
  return Math.max(0, Math.min(100, pct));
}

export function formatRemainingCountdown(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(remainingSec) ? remainingSec : 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
