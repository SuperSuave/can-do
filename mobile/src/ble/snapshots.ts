import { parseDoorLockState } from './feedback';
import { parsePercentValue } from '../data/dashboardConfig';

export interface LastKnownSnapshot {
  deviceId: string;
  updatedAtMs: number;
  states: Record<string, string>;
  firmware?: string;
  catalogVersion?: string;
  socText?: string;
  lockState?: 'locked' | 'unlocked' | 'unknown';
  charging?: boolean;
}

export const SNAPSHOT_CORE_ENTITY_IDS: readonly string[] = [
  'bms_display_soc',
  'cond_hv_battery_soc',
  'cond_aux_12v_battery',
  'door_locks',
  'vehicle_gear_state',
  'cluster_vehicle_speed',
  'cond_charging',
  'ev_charge_type_active',
  'ev_charge_cable_connected',
  'ev_charging_power',
  'remaining_charge_time_ac',
  'remaining_charge_time_dc',
  'remaining_charge_time_120v',
  'remote_climate_state',
  'battery_preconditioning_state',
  'charge_port_door',
  'trunk',
  'front_windows',
  'driver_window',
  'passenger_window',
  'sunroof',
];

/** Keeps only the entity ids the dashboard cares about, with short string values. */
export function pickSnapshotStates(
  states: Record<string, string> | null | undefined,
  allowedIds?: readonly string[]
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!states || typeof states !== 'object') return out;
  const allow = allowedIds && allowedIds.length > 0 ? new Set(allowedIds) : null;
  for (const [key, value] of Object.entries(states)) {
    if (typeof value !== 'string') continue;
    if (allow && !allow.has(key)) continue;
    if (value.length > 160) continue;
    out[key] = value;
  }
  return out;
}

export function buildLastKnownSnapshot(input: {
  deviceId: string;
  updatedAtMs?: number;
  states: Record<string, string>;
  allowedIds?: readonly string[];
  firmware?: string;
  catalogVersion?: string;
}): LastKnownSnapshot {
  const updatedAtMs =
    typeof input.updatedAtMs === 'number' && Number.isFinite(input.updatedAtMs)
      ? input.updatedAtMs
      : Date.now();
  const states = pickSnapshotStates(input.states, input.allowedIds);
  const socVal =
    parsePercentValue(states.bms_display_soc) ?? parsePercentValue(states.cond_hv_battery_soc);
  const lockParsed = parseDoorLockState(states.door_locks);
  const chargingRaw = (states.cond_charging ?? states.ev_charge_type_active ?? '').toLowerCase();
  const charging = Boolean(chargingRaw) && !chargingRaw.includes('not charging') && (
    chargingRaw.includes('charging in progress') ||
    chargingRaw.includes('charging') && !chargingRaw.includes('disconnected')
  );
  return {
    deviceId: input.deviceId,
    updatedAtMs,
    states,
    ...(input.firmware ? { firmware: input.firmware } : {}),
    ...(input.catalogVersion ? { catalogVersion: input.catalogVersion } : {}),
    ...(socVal !== null ? { socText: `${Math.round(socVal)}%` } : {}),
    lockState: lockParsed ?? 'unknown',
    charging,
  };
}

export function sanitizeLastKnownSnapshot(raw: unknown): LastKnownSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Partial<LastKnownSnapshot>;
  if (typeof src.deviceId !== 'string' || !src.deviceId) return null;
  if (typeof src.updatedAtMs !== 'number' || !Number.isFinite(src.updatedAtMs)) return null;
  const states = pickSnapshotStates(src.states);
  return {
    deviceId: src.deviceId,
    updatedAtMs: src.updatedAtMs,
    states,
    ...(typeof src.firmware === 'string' ? { firmware: src.firmware } : {}),
    ...(typeof src.catalogVersion === 'string' ? { catalogVersion: src.catalogVersion } : {}),
    ...(typeof src.socText === 'string' ? { socText: src.socText } : {}),
    ...(src.lockState === 'locked' || src.lockState === 'unlocked' || src.lockState === 'unknown'
      ? { lockState: src.lockState }
      : {}),
    ...(typeof src.charging === 'boolean' ? { charging: src.charging } : {}),
  };
}

/** Short one-line status for the garage list, e.g. "64% · Locked · Charging". */
export function summarizeSnapshot(
  snapshot: Pick<LastKnownSnapshot, 'socText' | 'lockState' | 'charging'> | null | undefined
): string {
  if (!snapshot) return 'No saved status yet';
  const parts: string[] = [];
  if (snapshot.socText) parts.push(snapshot.socText);
  if (snapshot.lockState === 'locked') parts.push('Locked');
  else if (snapshot.lockState === 'unlocked') parts.push('Unlocked');
  if (snapshot.charging) parts.push('Charging');
  return parts.length > 0 ? parts.join(' · ') : 'No saved status yet';
}
