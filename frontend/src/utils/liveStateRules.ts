/**
 * Display rules for live entity states in the Catalog UI.
 *
 * The device already publishes a state for every catalog entity, but some
 * entities have no meaningful current state (action-only commands, one-shot
 * domains) or change too fast to read on a card. These helpers decide which
 * catalog commands show a live state, and which state-table row is active.
 */

import type { Command, CommandOption } from '../types/catalog';

export const EXCLUDED_LIVE_STATE_DOMAINS: readonly string[] = ['event', 'button', 'notify'];

/** Entity IDs that change too often or hold JSON blobs; skip them in the catalog UI. */
export const NOISY_LIVE_STATE_IDS: ReadonlySet<string> = new Set([
  'cluster_vehicle_speed',
  'outdoor_temperature',
  'camera_speed_limit_sign',
  'hv_battery_temperatures',
  'system_time',
  'ambient_light_colors',
  'remote_climate_handoff',
  'cond_aux_12v_battery',
  'remaining_charge_time_ac',
  'remaining_charge_time_dc',
  'remaining_charge_time_120v',
  'v2l_discharge_remaining_time',
  'vehicle_gps_time_sync',
  'vehicle_gps_clock_status',
]);

/** Families of noisy entities (clock/calendar, BMS telemetry, phone GPS). */
export const NOISY_LIVE_STATE_PREFIXES: readonly string[] = [
  'vehicle_clock_',
  'vehicle_calendar_',
  'bms_',
  'phone_',
];

export function normalizeLiveStateValue(state?: string | null): string {
  return String(state ?? '').trim();
}

export function isValidLiveState(state?: string | null): boolean {
  const value = normalizeLiveStateValue(state);
  return value.length > 0 && value.toLowerCase() !== 'unknown';
}

export function isActionOnlyCommand(
  command: Pick<Command, 'roles' | 'state_can_id' | 'network'> | null | undefined
): boolean {
  const roles: string[] = (command?.roles ?? []).map(role => String(role).toLowerCase());
  if (!roles.includes('action')) return false;
  if (
    roles.includes('trigger') ||
    roles.includes('condition') ||
    roles.includes('sensor') ||
    roles.includes('state')
  ) {
    return false;
  }
  if (command?.state_can_id || command?.network?.state_can_id) {
    return false;
  }
  return true;
}

export function getCommandHaDomain(command: Command | null | undefined): string {
  if (!command) return '';
  return String(command.ha_domain || command.ha_metadata?.domain || '').toLowerCase();
}

export function isNoisyLiveStateEntity(entityId: string | null | undefined): boolean {
  const id = String(entityId || '').trim().toLowerCase();
  if (!id) return true;
  if (NOISY_LIVE_STATE_IDS.has(id)) return true;
  return NOISY_LIVE_STATE_PREFIXES.some(prefix => id.startsWith(prefix));
}

export function canShowLiveState(command: Command | null | undefined): boolean {
  if (!command?.id) return false;
  if (isActionOnlyCommand(command)) return false;
  if (EXCLUDED_LIVE_STATE_DOMAINS.includes(getCommandHaDomain(command))) return false;
  if (isNoisyLiveStateEntity(command.id)) return false;
  return true;
}

export function shouldDisplayLiveState(
  command: Command | null | undefined,
  state?: string | null
): boolean {
  return canShowLiveState(command) && isValidLiveState(state);
}

function normalizeForMatch(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Index of the option whose label matches the live state, or -1 when none matches. */
export function findActiveOptionIndex(
  options: CommandOption[] | undefined,
  state?: string | null
): number {
  if (!options?.length || !isValidLiveState(state)) return -1;
  const target = normalizeForMatch(String(state));
  return options.findIndex(option => normalizeForMatch(String(option?.label ?? '')) === target);
}

/** Single-line label for chips. Truncates long decoded label strings. */
export function formatLiveStateLabel(state: string, maxLength = 28): string {
  const clean = normalizeLiveStateValue(state).replace(/\s+/g, ' ');
  if (maxLength <= 1) return clean.slice(0, Math.max(0, maxLength));
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}
