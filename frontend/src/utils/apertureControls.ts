import {
  classifyRemoteClimateRelease,
  computeRemoteClimateHoldProgress,
  REMOTE_CLIMATE_HOLD_MS,
  REMOTE_CLIMATE_RING_DELAY_MS,
  REMOTE_CLIMATE_TAP_MAX_MS,
  type RemoteClimateReleaseOutcome,
} from './remoteClimateConfig';

export type WindowPreset = 'vent' | 'half' | 'full';
export type WindowPosition = 'closed' | WindowPreset;
export type CombinedWindowState = WindowPosition | 'mixed';

export type SunroofOpenMode = 'tilt' | 'slide';
export type SunroofState = 'closed' | SunroofOpenMode | 'moving';
export type SunroofBlindState = 'closed' | 'open' | 'moving';

export type QuickDockGear = 'P' | 'R' | 'N' | 'D';

export const WINDOW_DEFAULT_STORAGE_KEY = 'cando_window_default_preset_v1';
export const SUNROOF_DEFAULT_STORAGE_KEY = 'cando_sunroof_default_mode_v1';

export const APERTURE_HOLD_MS = REMOTE_CLIMATE_HOLD_MS;
export const APERTURE_RING_DELAY_MS = REMOTE_CLIMATE_RING_DELAY_MS;
export const APERTURE_TAP_MAX_MS = REMOTE_CLIMATE_TAP_MAX_MS;

export const classifyApertureRelease: (
  elapsedMs: number,
  alreadyTriggered: boolean
) => RemoteClimateReleaseOutcome = classifyRemoteClimateRelease;

export const computeApertureHoldProgress: (elapsedMs: number) => number =
  computeRemoteClimateHoldProgress;

export const WINDOW_PRESET_OPTIONS: ReadonlyArray<{
  value: WindowPreset;
  label: string;
  commandLabel: string;
}> = [
  { value: 'vent', label: 'Vent', commandLabel: 'Slightly Open' },
  { value: 'half', label: 'Half', commandLabel: 'Half Open' },
  { value: 'full', label: 'Full', commandLabel: 'Full Open' },
];

export const WINDOW_POSITION_OPTIONS: ReadonlyArray<{
  value: WindowPosition;
  label: string;
  commandLabel: string;
}> = [
  { value: 'closed', label: 'Closed', commandLabel: 'Closed' },
  ...WINDOW_PRESET_OPTIONS,
];

export const SUNROOF_OPEN_OPTIONS: ReadonlyArray<{
  value: SunroofOpenMode;
  label: string;
  commandLabel: string;
}> = [
  { value: 'tilt', label: 'Tilt', commandLabel: 'Tilt Open' },
  { value: 'slide', label: 'Slide', commandLabel: 'Open (Slide)' },
];

export const SUNROOF_POSITION_OPTIONS: ReadonlyArray<{
  value: 'closed' | SunroofOpenMode;
  label: string;
  commandLabel: string;
}> = [
  { value: 'closed', label: 'Closed', commandLabel: 'Closed' },
  ...SUNROOF_OPEN_OPTIONS,
];

export const SUNROOF_BLIND_OPTIONS: ReadonlyArray<{
  value: 'closed' | 'open';
  label: string;
  commandLabel: string;
}> = [
  { value: 'closed', label: 'Closed', commandLabel: 'Closed' },
  { value: 'open', label: 'Open', commandLabel: 'Open' },
];

export const DEFAULT_WINDOW_PRESET: WindowPreset = 'vent';
export const DEFAULT_SUNROOF_OPEN_MODE: SunroofOpenMode = 'tilt';

const VALID_WINDOW_PRESETS = new Set<string>(['vent', 'half', 'full']);
const VALID_SUNROOF_MODES = new Set<string>(['tilt', 'slide']);

export function sanitizeWindowPreset(raw: unknown): WindowPreset {
  return typeof raw === 'string' && VALID_WINDOW_PRESETS.has(raw)
    ? (raw as WindowPreset)
    : DEFAULT_WINDOW_PRESET;
}

export function sanitizeSunroofOpenMode(raw: unknown): SunroofOpenMode {
  return typeof raw === 'string' && VALID_SUNROOF_MODES.has(raw)
    ? (raw as SunroofOpenMode)
    : DEFAULT_SUNROOF_OPEN_MODE;
}

export function loadWindowDefaultPreset(
  storage?: Pick<Storage, 'getItem'> | null
): WindowPreset {
  try {
    const store =
      storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return DEFAULT_WINDOW_PRESET;
    const raw = store.getItem(WINDOW_DEFAULT_STORAGE_KEY);
    if (!raw) return DEFAULT_WINDOW_PRESET;
    const parsed = raw.startsWith('"') ? JSON.parse(raw) : raw;
    return sanitizeWindowPreset(parsed);
  } catch {
    return DEFAULT_WINDOW_PRESET;
  }
}

export function saveWindowDefaultPreset(
  preset: WindowPreset,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store =
      storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return;
    store.setItem(WINDOW_DEFAULT_STORAGE_KEY, sanitizeWindowPreset(preset));
  } catch {
    // Ignore storage quota / private-browsing failures
  }
}

export function loadSunroofDefaultMode(
  storage?: Pick<Storage, 'getItem'> | null
): SunroofOpenMode {
  try {
    const store =
      storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return DEFAULT_SUNROOF_OPEN_MODE;
    const raw = store.getItem(SUNROOF_DEFAULT_STORAGE_KEY);
    if (!raw) return DEFAULT_SUNROOF_OPEN_MODE;
    const parsed = raw.startsWith('"') ? JSON.parse(raw) : raw;
    return sanitizeSunroofOpenMode(parsed);
  } catch {
    return DEFAULT_SUNROOF_OPEN_MODE;
  }
}

export function saveSunroofDefaultMode(
  mode: SunroofOpenMode,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store =
      storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return;
    store.setItem(SUNROOF_DEFAULT_STORAGE_KEY, sanitizeSunroofOpenMode(mode));
  } catch {
    // Ignore storage quota / private-browsing failures
  }
}

export function resolveWindowCommandLabel(pos: WindowPosition): string {
  switch (pos) {
    case 'vent':
      return 'Slightly Open';
    case 'half':
      return 'Half Open';
    case 'full':
      return 'Full Open';
    case 'closed':
    default:
      return 'Closed';
  }
}

export function resolveSunroofCommandLabel(pos: 'closed' | SunroofOpenMode): string {
  switch (pos) {
    case 'tilt':
      return 'Tilt Open';
    case 'slide':
      return 'Open (Slide)';
    case 'closed':
    default:
      return 'Closed';
  }
}

export function resolveSunroofBlindCommandLabel(pos: 'closed' | 'open'): string {
  return pos === 'open' ? 'Open' : 'Closed';
}

export function decodeWindowPositionState(stateStr: string): WindowPosition | null {
  const norm = stateStr.trim().toLowerCase();
  if (!norm) return null;
  if (norm.includes('slight') || norm.includes('vent') || norm.includes('crack')) return 'vent';
  if (norm.includes('half') || norm.includes('50')) return 'half';
  if (norm.includes('full') || norm.includes('100') || (norm.includes('open') && !norm.includes('close'))) {
    return 'full';
  }
  if (norm.includes('clos') || norm.includes('shut') || norm === '0') return 'closed';
  return null;
}

export function resolveCombinedWindowState(
  ...positions: WindowPosition[]
): CombinedWindowState {
  if (positions.length === 0) return 'closed';
  const first = positions[0];
  return positions.every((pos) => pos === first) ? first : 'mixed';
}

export function isAnyWindowOpen(...positions: WindowPosition[]): boolean {
  return positions.some((pos) => pos !== 'closed');
}

export function decodeSunroofState(stateStr: string): SunroofState | null {
  const norm = stateStr.trim().toLowerCase();
  if (!norm) return null;
  if (norm.includes('moving')) return 'moving';
  if (norm.includes('tilt')) return 'tilt';
  if (norm.includes('slide') || (norm.includes('open') && !norm.includes('close'))) return 'slide';
  if (norm.includes('clos') || norm.includes('shut')) return 'closed';
  return null;
}

export function decodeSunroofBlindState(stateStr: string): SunroofBlindState | null {
  const norm = stateStr.trim().toLowerCase();
  if (!norm) return null;
  if (norm.includes('moving')) return 'moving';
  if (norm.includes('open') && !norm.includes('close')) return 'open';
  if (norm.includes('clos') || norm.includes('shut')) return 'closed';
  return null;
}

/**
 * Decodes vehicle ignition / ready state from catalog entities.
 * Checks negative tokens before positive ones so "EV Not Ready" and
 * "Vehicle Awake Not Ready" evaluate strictly to false.
 */
export function decodeIgnitionEntityState(entity: string, stateStr: string): boolean | null {
  const norm = stateStr.trim().toLowerCase();
  if (!norm || norm === 'unknown' || norm === '--') return null;

  if (entity === 'power_state') {
    if (norm === '0' || norm === 'false' || /\b(off|asleep|sleep|inactive)\b/.test(norm)) {
      return false;
    }
    if (norm === '1' || norm === 'true' || /\b(on|ready|active)\b/.test(norm)) {
      return true;
    }
    return null;
  }

  if (entity === 'ev_system_ready' || entity === 'car_ready_state') {
    if (
      norm === '0' ||
      norm === 'false' ||
      /\b(not\s+ready|standby|off|asleep|inactive)\b/.test(norm)
    ) {
      return false;
    }
    if (norm === '1' || norm === 'true' || /\b(ready|drive\s+mode)\b/.test(norm)) {
      return true;
    }
    return null;
  }

  return null;
}

export type ChargePortActionMode = 'door' | 'start' | 'stop';

/**
 * Selects the hero charge-port quick action. A connected charging cable with
 * remote charge control available shows Start or Stop charging; otherwise the
 * button controls the charge port door.
 */
export function resolveChargePortAction(input: {
  pluggedIn: boolean;
  charging: boolean;
  remoteChargeAvailable: boolean;
}): ChargePortActionMode {
  if (!input.remoteChargeAvailable) return 'door';
  if (input.charging) return 'stop';
  return input.pluggedIn ? 'start' : 'door';
}

export interface QuickDockVisibility {
  showRemoteClimate: boolean;
  showChargePort: boolean;
  showWindows: boolean;
  showSunroof: boolean;
  isCarOn: boolean;
  isParked: boolean;
  visibleCount: number;
}

/**
 * Determines which quick-action controls appear on the main dashboard card
 * based on ignition state, current gear, sunroof equipment, and I-CAN wiring.
 * Remote Climate is hidden only when the wiring is known to lack I-CAN.
 * Unknown wiring (undefined) keeps the button visible.
 */
export function computeQuickDockVisibility(input: {
  ignitionOn: boolean;
  gear: QuickDockGear;
  hasSunroof: boolean;
  hasICanWiring?: boolean;
}): QuickDockVisibility {
  const isParked = input.gear === 'P';
  const isCarOn = input.ignitionOn || !isParked;
  const showRemoteClimate = !isCarOn && input.hasICanWiring !== false;
  const showChargePort = isParked;
  const showWindows = true;
  const showSunroof = isCarOn && input.hasSunroof;

  // Lock/Unlock and Liftgate are always present (2)
  const visibleCount =
    2 +
    (showRemoteClimate ? 1 : 0) +
    (showChargePort ? 1 : 0) +
    (showWindows ? 1 : 0) +
    (showSunroof ? 1 : 0);

  return {
    showRemoteClimate,
    showChargePort,
    showWindows,
    showSunroof,
    isCarOn,
    isParked,
    visibleCount,
  };
}

export function getWindowPresetLabel(preset: WindowPreset): string {
  switch (preset) {
    case 'vent':
      return 'Vent';
    case 'half':
      return 'Half';
    case 'full':
      return 'Full';
  }
}

export function getWindowStateLabel(state: CombinedWindowState): string {
  switch (state) {
    case 'closed':
      return 'Closed';
    case 'vent':
      return 'Vent';
    case 'half':
      return 'Half';
    case 'full':
      return 'Full';
    case 'mixed':
      return 'Mixed';
  }
}

export function getSunroofModeLabel(mode: SunroofOpenMode): string {
  return mode === 'tilt' ? 'Tilt' : 'Slide';
}

export function getSunroofStateLabel(state: SunroofState): string {
  switch (state) {
    case 'closed':
      return 'Closed';
    case 'tilt':
      return 'Tilt';
    case 'slide':
      return 'Open';
    case 'moving':
      return 'Moving';
  }
}

export function formatWindowButtonSublabel(
  combined: CombinedWindowState,
  defaultPreset: WindowPreset,
  isHolding: boolean,
  isAnyOpen: boolean
): string {
  if (isHolding) {
    return isAnyOpen ? 'Closing…' : 'Opening…';
  }
  if (combined !== 'closed') {
    return getWindowStateLabel(combined);
  }
  return getWindowPresetLabel(defaultPreset);
}

export function formatSunroofButtonSublabel(
  state: SunroofState,
  defaultMode: SunroofOpenMode,
  isHolding: boolean
): string {
  if (isHolding) {
    return state !== 'closed' ? 'Closing…' : 'Opening…';
  }
  if (state !== 'closed') {
    return getSunroofStateLabel(state);
  }
  return getSunroofModeLabel(defaultMode);
}

/**
 * US-market vehicles ignore the head-unit remote close command for the liftgate.
 * Other markets accept it, so only US trims are limited to remote open.
 */
export function supportsRemoteLiftgateClose(
  vehicle: { region?: string } | null | undefined
): boolean {
  return vehicle?.region?.toLowerCase() !== 'us';
}

export type LiftgateStatus = 'open' | 'closed' | 'opening' | 'closing' | 'latching';

/**
 * Classifies liftgate entity labels from the PTGM/telematics feed.
 * Closing and latching are motion states, not confirmed closed states.
 */
export function decodeLiftgateStatus(raw: string): LiftgateStatus | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === 'unknown' || s === '--') return null;
  if (s.includes('latch') || s.includes('cinch')) return 'latching';
  if (s.includes('closing')) return 'closing';
  if (s.includes('opening')) return 'opening';
  if (s.includes('open')) return 'open';
  if (s.includes('clos') || s.includes('shut')) return 'closed';
  return null;
}
