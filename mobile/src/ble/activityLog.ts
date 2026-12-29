import {
  decodeAutoModeLevel,
  decodeFanSpeedEntityState,
  parseBooleanEntityState,
  parseChargingEntityState,
} from '@frontend/utils/cockpitDecoders';
import { parseDoorLockState } from './feedback';

export type ActivitySource = 'phone' | 'remote' | 'widget' | 'schedule';

export type ActivityStatus = 'sending' | 'acked' | 'confirmed' | 'unconfirmed' | 'failed';

export interface ActivityEntry {
  id: string;
  atMs: number;
  label: string;
  entity: string;
  command: string;
  source: ActivitySource;
  status: ActivityStatus;
  detail?: string;
  doneAtMs?: number;
}

export const MAX_ACTIVITY_ENTRIES = 40;

export const ACTIVITY_SOURCE_LABELS: Record<ActivitySource, string> = {
  phone: 'Phone',
  remote: 'Remote',
  widget: 'Widget',
  schedule: 'Schedule',
};

export const ACTIVITY_STATUS_LABELS: Record<ActivityStatus, string> = {
  sending: 'Sending',
  acked: 'Sent',
  confirmed: 'Confirmed',
  unconfirmed: 'No response',
  failed: 'Failed',
};

const VALID_SOURCES = new Set<string>(['phone', 'remote', 'widget', 'schedule']);
const VALID_STATUSES = new Set<string>(['sending', 'acked', 'confirmed', 'unconfirmed', 'failed']);

export function createActivityEntry(input: {
  id?: string;
  atMs?: number;
  label: string;
  entity: string;
  command: string;
  source: ActivitySource;
  status?: ActivityStatus;
}): ActivityEntry {
  const atMs = typeof input.atMs === 'number' && Number.isFinite(input.atMs) ? input.atMs : Date.now();
  const id =
    input.id ||
    `act_${atMs.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    atMs,
    label: (input.label || input.entity || 'Command').trim().slice(0, 80),
    entity: input.entity,
    command: input.command,
    source: input.source,
    status: input.status ?? 'sending',
  };
}

/** Adds an entry at the top (newest first) and caps the list length. */
export function appendActivityEntry(
  entries: readonly ActivityEntry[],
  entry: ActivityEntry
): ActivityEntry[] {
  return [entry, ...entries].slice(0, MAX_ACTIVITY_ENTRIES);
}

export function updateActivityEntry(
  entries: readonly ActivityEntry[],
  id: string,
  patch: Partial<ActivityEntry>
): ActivityEntry[] {
  return entries.map((entry) => (entry.id === id ? { ...entry, ...patch, id: entry.id } : entry));
}

export function sanitizeActivityLog(raw: unknown): ActivityEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ActivityEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const src = item as Partial<ActivityEntry>;
    if (
      typeof src.id !== 'string' ||
      typeof src.label !== 'string' ||
      typeof src.entity !== 'string' ||
      typeof src.command !== 'string' ||
      typeof src.atMs !== 'number' ||
      !Number.isFinite(src.atMs)
    ) {
      continue;
    }
    const source = typeof src.source === 'string' && VALID_SOURCES.has(src.source)
      ? (src.source as ActivitySource)
      : 'phone';
    const status = typeof src.status === 'string' && VALID_STATUSES.has(src.status)
      ? (src.status as ActivityStatus)
      : 'acked';
    out.push({
      id: src.id,
      atMs: src.atMs,
      label: src.label.slice(0, 80),
      entity: src.entity,
      command: src.command,
      source,
      status,
      ...(typeof src.detail === 'string' ? { detail: src.detail } : {}),
      ...(typeof src.doneAtMs === 'number' && Number.isFinite(src.doneAtMs)
        ? { doneAtMs: src.doneAtMs }
        : {}),
    });
    if (out.length >= MAX_ACTIVITY_ENTRIES) break;
  }
  return out;
}

export interface ConfirmationTarget {
  /** Entity whose state proves the command reached the car. */
  stateEntity: string;
  /** Optional expected-state matcher. Without it, any state change confirms. */
  matches?: (state: string, command: string) => boolean;
}

function isClimateActive(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  if (!s) return false;
  if (s.includes('off') || s.includes('inactive') || s === 'false' || s === '0') return false;
  return s.includes('active') || s.includes('on') || s.includes('running') || s === 'true' || s === '1';
}

function isClimateStopCommand(command: string): boolean {
  const c = command.trim().toLowerCase();
  return c.includes('stop') || c.includes('"action":"stop"') || /"action"\s*:\s*"stop"/.test(c);
}

function isClosingCommand(command: string): boolean {
  const c = command.trim().toLowerCase();
  return c.includes('clos') || c.includes('shut');
}

/**
 * Maps a command entity to the state entity that shows whether the car
 * actually did what was asked. Unmapped entities fall back to watching
 * their own state value for a change.
 */
export function getConfirmationTarget(entity: string): ConfirmationTarget {
  const ent = (entity || '').trim();
  switch (ent) {
    case 'door_locks':
    case 'telematics_remote_door_locks':
      return {
        stateEntity: 'door_locks',
        matches: (state, command) => {
          const c = command.toLowerCase();
          const parsed = parseDoorLockState(state);
          if (!parsed) return false;
          if (c.includes('unlock')) return parsed === 'unlocked';
          if (c.includes('lock')) return parsed === 'locked';
          // Flash/horn commands have no lock state to match.
          return true;
        },
      };
    case 'remote_climate_tmu':
      return {
        stateEntity: 'remote_climate_state',
        matches: (state, command) =>
          isClimateStopCommand(command) ? !isClimateActive(state) : isClimateActive(state),
      };
    case 'remote_charging_tmu':
      return {
        stateEntity: 'cond_charging',
        matches: (state, command) => {
          const charging = parseChargingEntityState(state);
          return command.toLowerCase().includes('stop') ? !charging : charging;
        },
      };
    case 'battery_preconditioning':
      return {
        stateEntity: 'battery_preconditioning_state',
        matches: (state, command) => {
          const s = state.trim().toLowerCase();
          const stop = /cancel|stop/.test(command.toLowerCase());
          if (stop) return s.includes('off') || s.includes('idle') || s.includes('cancel');
          return s.includes('active') || s.includes('heating') || s.includes('starting') || s.includes('handshake');
        },
      };
    case 'charge_port_door':
      return {
        stateEntity: 'charge_port_door',
        matches: (state, command) => {
          const s = state.toLowerCase();
          return isClosingCommand(command) ? s.includes('clos') || s.includes('shut') : s.includes('open');
        },
      };
    case 'trunk':
      return {
        stateEntity: 'trunk',
        matches: (state, command) => {
          const s = state.toLowerCase();
          return isClosingCommand(command) ? s.includes('clos') || s.includes('shut') : s.includes('open');
        },
      };
    case 'sunroof':
      return {
        stateEntity: 'sunroof',
        matches: (state, command) => {
          const s = state.toLowerCase();
          const c = command.toLowerCase();
          if (isClosingCommand(c)) return s.includes('clos') || s.includes('shut');
          if (c.includes('tilt')) return s.includes('tilt');
          if (c.includes('slide')) return s.includes('slide');
          return s.includes('open') || s.includes('tilt') || s.includes('slide');
        },
      };
    case 'front_windows':
    case 'driver_window':
    case 'passenger_window':
      return {
        stateEntity: ent,
        matches: (state, command) => {
          const s = state.toLowerCase();
          const c = command.toLowerCase();
          if (isClosingCommand(c)) return s.includes('clos') || s.includes('shut');
          if (c.includes('slight') || c.includes('vent')) return s.includes('slight') || s.includes('vent');
          if (c.includes('half')) return s.includes('half') || s.includes('50');
          if (c.includes('full') || c.includes('open')) {
            return (s.includes('full') || s.includes('100') || s.includes('open')) && !s.includes('clos');
          }
          return false;
        },
      };
    case 'drivers_seat_comfort':
    case 'passengers_seat_comfort':
    case 'rear_left_seat_comfort':
    case 'rear_right_seat_comfort':
      return {
        stateEntity: ent,
        matches: (state, command) => {
          const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
          const c = norm(command);
          const s = norm(state);
          if (!c) return false;
          return s.includes(c) || c.includes(s);
        },
      };
    case 'climate_front_defrost':
    case 'climate_rear_defrost':
    case 'climate_recirc_on':
    case 'climate_power':
    case 'climate_ac_toggle':
    case 'climate_heat_toggle':
    case 'climate_driver_only_toggle':
    case 'climate_smart_ventilation':
    case 'climate_auto_defrost':
    case 'climate_after_blow':
    case 'heated_steering_wheel_toggle':
      return {
        stateEntity: ent,
        matches: (state, command) =>
          parseBooleanEntityState(state) === parseBooleanEntityState(command),
      };
    case 'climate_sync_toggle':
      return {
        stateEntity: ent,
        matches: (state, command) => {
          const s = state.trim().toLowerCase();
          const c = command.trim().toLowerCase();
          if (!s || !c) return false;
          const wantSync = !c.includes('off') && !c.includes('split');
          const isSync = !s.includes('off') && !s.includes('split');
          return wantSync === isSync;
        },
      };
    case 'climate_blower_speed_direct':
      return {
        stateEntity: ent,
        matches: (state, command) => {
          const s = decodeFanSpeedEntityState(state);
          const c = decodeFanSpeedEntityState(command);
          if (!s || !c) return false;
          return s.speed === c.speed && s.isAuto === c.isAuto;
        },
      };
    case 'climate_auto_mode':
      return {
        stateEntity: ent,
        matches: (state, command) => {
          const s = decodeAutoModeLevel(state);
          const c = decodeAutoModeLevel(command);
          if (!s) return false;
          if (c === 'off') return s === 'off';
          // 0x49F D5=0x7F cycles Auto Low -> Med -> High; any active Auto level confirms the press.
          return s !== 'off';
        },
      };
    default:
      return { stateEntity: ent };
  }
}

/**
 * Returns true when the observed state proves the command took effect.
 * Returns false when the car has not reported the expected state yet.
 */
export function isCommandConfirmed(
  entity: string,
  command: string,
  beforeState: string | undefined,
  afterState: string | undefined
): boolean {
  if (afterState === undefined || afterState === null || afterState === '') return false;
  const target = getConfirmationTarget(entity);
  if (target.matches) {
    return target.matches(afterState, command);
  }
  if (beforeState === undefined) return true;
  if (beforeState !== afterState) return true;
  // Generic state targets: re-sending a value that is already set (for example an
  // 80% charge limit) confirms when the reported state text matches the command.
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9.%]/g, '');
  const c = norm(command);
  const s = norm(afterState);
  return Boolean(c) && Boolean(s) && (s === c || s.includes(c) || c.includes(s));
}
