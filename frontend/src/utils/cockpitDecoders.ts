import { CommandOption } from '../types/catalog';

export type CockpitSeatLevel =
  | 'off'
  | 'heat_low'
  | 'heat_med'
  | 'heat_high'
  | 'cool_low'
  | 'cool_med'
  | 'cool_high';

export type CockpitAirflowMode = 'auto' | 'face' | 'face_feet' | 'feet' | 'defrost';

export type CockpitAutoModeLevel = 'off' | 'low' | 'medium' | 'high';

export const AIRFLOW_MODE_COMMAND_LABELS: Record<CockpitAirflowMode, string> = {
  auto: 'Auto',
  face: 'Body / Face Vents',
  face_feet: 'Body & Legs',
  feet: 'Legs / Floor Vents',
  defrost: 'Legs & Windshield Defrost',
};

const KM_TO_MI = 0.621371192;

const NEGATIVE_STATE_RE =
  /\b(inactive|not\s+charging|disconnected|unplugged|off|false|no|none|unknown|disabled|released|closed|stop|stopped)\b/;
const CHARGING_POSITIVE_RE = /\b(true|on|active|charging|plugged)\b/;
const BOOLEAN_POSITIVE_RE = /\b(true|on|active|engaged|start|started|high|low|med|medium)\b/;

/**
 * Normalizes a hex CAN ID string (e.g. "0x0326" -> "326") without decimal coercion.
 */
export function normalizeHexCanId(canId: string | undefined | null): string {
  if (!canId) return '';
  return canId.trim().toLowerCase().replace(/^0x/, '').replace(/^0+(?=[0-9a-f])/, '');
}

/**
 * Parses a live entity state string for boolean-like cockpit switches and indicators,
 * checking negative tokens before positive tokens so "Inactive" or "Stopped" never evaluate true.
 */
export function parseBooleanEntityState(stateStr: string): boolean {
  const norm = stateStr.trim().toLowerCase();
  if (!norm || norm === '0' || NEGATIVE_STATE_RE.test(norm)) {
    return false;
  }
  if (norm === '1') {
    return true;
  }
  return BOOLEAN_POSITIVE_RE.test(norm);
}

/**
 * Parses a live entity state string for `cond_charging`, ensuring "Inactive",
 * "Not Charging / Disconnected", and "Unplugged" evaluate to false.
 */
export function parseChargingEntityState(stateStr: string): boolean {
  const norm = stateStr.trim().toLowerCase();
  if (!norm || norm === '0' || NEGATIVE_STATE_RE.test(norm)) {
    return false;
  }
  if (norm === '1') {
    return true;
  }
  return CHARGING_POSITIVE_RE.test(norm);
}

const PLUGGED_NEGATIVE_RE =
  /\b(unplugged|not\s+plugged|disconnected|not\s+connected|inactive|off|false|no|none|unknown)\b/;
const PLUGGED_POSITIVE_RE = /\b(plugged|connected|active|on|true|yes)\b/;

/**
 * Parses a live `ev_charge_cable_connected` state. "Unplugged", "Not Plugged",
 * and "Disconnected" evaluate to false before positive "plugged" matching.
 */
export function parsePluggedInEntityState(stateStr: string): boolean {
  const norm = stateStr.trim().toLowerCase();
  if (!norm || norm === '0' || PLUGGED_NEGATIVE_RE.test(norm)) {
    return false;
  }
  if (norm === '1') {
    return true;
  }
  return PLUGGED_POSITIVE_RE.test(norm);
}

/**
 * Checks whether a raw CAN payload satisfies a catalog option's 1-based D1..D8 match and mask.
 */
export function matchesCatalogByteSpec(bytes: number[], opt: CommandOption): boolean {
  if (!opt.match || typeof opt.match !== 'object') return false;
  const entries = Object.entries(opt.match);
  if (entries.length === 0) return false;

  for (const [dKey, rawTarget] of entries) {
    const matchKey = dKey.match(/^D(\d+)$/i);
    if (!matchKey) return false;
    const idx = parseInt(matchKey[1], 10) - 1;
    if (idx < 0 || idx >= bytes.length) return false;

    const targetStr = String(rawTarget).trim();
    const negated = targetStr.startsWith('!');
    const targetVal = parseInt(negated ? targetStr.slice(1) : targetStr, 16);
    if (Number.isNaN(targetVal)) return false;

    let maskVal = 0xFF;
    if (typeof opt.mask === 'string') {
      const parsed = parseInt(opt.mask, 16);
      if (!Number.isNaN(parsed)) maskVal = parsed;
    } else if (opt.mask && typeof opt.mask === 'object') {
      const byteMask = (opt.mask as Record<string, string>)[dKey];
      if (byteMask !== undefined) {
        const parsed = parseInt(String(byteMask), 16);
        if (!Number.isNaN(parsed)) maskVal = parsed;
      }
    }

    const matches = (bytes[idx] & maskVal) === (targetVal & maskVal);
    if (negated ? matches : !matches) return false;
  }
  return true;
}

/**
 * Decodes EV charging status from a raw CAN frame.
 * - E-GMP Gen 3 (0x326 BMS_06_100ms_1): D5 (bytes[4]) bits 0:1 (mask 0x03) === 0x01
 * - Catalog-driven options when `mappedChargingCanId` matches the frame ID
 * Returns `null` if the frame ID does not match charging telemetry or lacks required bytes.
 */
export function decodeChargingCanFrame(
  canId: string,
  bytes: number[],
  catalogOptions?: CommandOption[],
  mappedChargingCanId?: string
): boolean | null {
  const normId = normalizeHexCanId(canId);
  const mappedNorm = normalizeHexCanId(mappedChargingCanId);
  if (!normId) return null;

  const isKnownChargingId =
    normId === '326' || (mappedNorm !== '' && normId === mappedNorm);
  if (!isKnownChargingId) return null;

  if (normId === mappedNorm && catalogOptions && catalogOptions.length > 0) {
    for (const opt of catalogOptions) {
      if (matchesCatalogByteSpec(bytes, opt)) {
        return parseChargingEntityState(opt.label || '');
      }
    }
  }

  if (normId === '326') {
    if (bytes.length < 5) return null;
    return (bytes[4] & 0x03) === 0x01;
  }

  return null;
}

/**
 * Parses an odometer entity state string (firmware emits km without units) into kilometers.
 */
export function parseOdometerStateToKm(stateStr: string): number | null {
  const cleaned = stateStr.replace(/,/g, '');
  const match = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = parseFloat(match[1]);
  if (Number.isNaN(val) || val < 0) return null;
  if (/\bmi\b|\bmiles?\b/i.test(stateStr)) {
    return val / KM_TO_MI;
  }
  return val;
}

/**
 * Formats an odometer kilometer reading for imperial (mi) or metric (km) display.
 */
export function formatOdometerFromKm(km: number, unitSystem: 'imperial' | 'metric'): number {
  return unitSystem === 'metric' ? Math.round(km) : Math.round(km * KM_TO_MI);
}

/**
 * Converts a Fahrenheit cabin setpoint to display units ('F' or nearest 0.5 'C').
 */
export function fahrenheitToDisplayTemp(tempF: number, tempUnit: 'F' | 'C'): number {
  if (tempUnit === 'C') {
    return Math.round(((tempF - 32) / 1.8) * 2) / 2;
  }
  return Math.round(tempF);
}

/**
 * Converts a displayed cabin setpoint ('F' or 'C') back to Fahrenheit integer.
 */
export function displayTempToFahrenheit(val: number, tempUnit: 'F' | 'C'): number {
  return tempUnit === 'C' ? Math.round(val * 1.8 + 32) : Math.round(val);
}

function parseTempTokenToF(token: string, unitHint: string): number | null {
  const num = parseFloat(token);
  if (Number.isNaN(num)) return null;
  const hasExplicitC = /°?\s*c\b/i.test(unitHint);
  const hasExplicitF = /°?\s*f\b/i.test(unitHint);
  if (hasExplicitC || (!hasExplicitF && num <= 40)) {
    return Math.round(num * 1.8 + 32);
  }
  return Math.round(num);
}

/**
 * Parses a single cabin setpoint state string (e.g. "72°F", "22°C", or "72") into Fahrenheit.
 */
export function parseSingleCabinTempToF(stateStr: string): number | null {
  const match = stateStr.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  return parseTempTokenToF(match[1], stateStr);
}

/**
 * Parses a dual cabin setpoint state string (e.g. "72 / 72" emitted by firmware 0x380 decoder) into Fahrenheit.
 */
export function parseDualCabinTempToF(
  stateStr: string
): { driverF: number | null; passengerF: number | null } {
  const parts = stateStr.split('/');
  if (parts.length >= 2) {
    return {
      driverF: parseSingleCabinTempToF(parts[0]),
      passengerF: parseSingleCabinTempToF(parts[1]),
    };
  }
  const single = parseSingleCabinTempToF(stateStr);
  return { driverF: single, passengerF: null };
}

/**
 * Decodes front or rear seat comfort text labels ("Off", "Low Heat", "High Cool", etc.).
 */
export function decodeSeatLevel(stateStr: string): CockpitSeatLevel {
  const norm = stateStr.trim().toLowerCase();
  if (norm.includes('high heat')) return 'heat_high';
  if (norm.includes('medium heat') || norm.includes('med heat')) return 'heat_med';
  if (norm.includes('low heat')) return 'heat_low';
  if (norm.includes('high cool')) return 'cool_high';
  if (norm.includes('medium cool') || norm.includes('med cool')) return 'cool_med';
  if (norm.includes('low cool')) return 'cool_low';
  return 'off';
}

/**
 * Decodes front seat comfort from raw 0x496 (driver) or 0x475 (M-CAN) / 0x49C (I-CAN) passenger byte D1.
 * Uses D1 & 0x78 (state bits [6:3], option bits [2:0] masked out) while keeping legacy unmasked codes.
 */
export function decodeSeatComfortByte(byte0: number): CockpitSeatLevel {
  if (byte0 === 0x02) return 'heat_high';
  if (byte0 === 0x0a) return 'heat_med';
  if (byte0 === 0x0e) return 'heat_low';
  if (byte0 === 0x10) return 'cool_high';
  if (byte0 === 0x12) return 'cool_med';
  if (byte0 === 0x14) return 'cool_low';
  switch (byte0 & 0x78) {
    case 0x40: return 'heat_high';
    case 0x48: return 'heat_med';
    case 0x30: return 'heat_low';
    case 0x28: return 'cool_high';
    case 0x20: return 'cool_med';
    case 0x18: return 'cool_low';
    default: return 'off';
  }
}

/**
 * Routes rear seat entity updates so left and right states never clobber each other.
 */
export function decodeRearSeatEntityUpdate(
  entity: string,
  stateStr: string
): { left?: CockpitSeatLevel; right?: CockpitSeatLevel } {
  const lvl = decodeSeatLevel(stateStr);
  const normEntity = entity.trim().toLowerCase();
  if (normEntity === 'rear_left_seat_comfort') {
    return { left: lvl };
  }
  if (normEntity === 'rear_right_seat_comfort') {
    return { right: lvl };
  }
  const normState = stateStr.toLowerCase();
  if (normState.includes('rear left')) return { left: lvl };
  if (normState.includes('rear right')) return { right: lvl };
  return {};
}

/**
 * Decodes charge port door open/closed state from catalog options or 0x3AA Byte D4 (bytes[3]).
 */
export function decodeChargePortCanFrame(
  canId: string,
  bytes: number[],
  catalogOptions?: CommandOption[],
  mappedChargePortCanId?: string
): boolean | null {
  const normId = normalizeHexCanId(canId);
  const mappedNorm = normalizeHexCanId(mappedChargePortCanId);
  if (!normId || (normId !== '3aa' && (!mappedNorm || normId !== mappedNorm))) {
    return null;
  }

  if (catalogOptions && catalogOptions.length > 0) {
    for (const opt of catalogOptions) {
      if (matchesCatalogByteSpec(bytes, opt)) {
        const lbl = (opt.label || '').toLowerCase();
        return lbl.includes('open') && !lbl.includes('close') && !lbl.includes('shut');
      }
    }
  }

  if (bytes.length >= 5) {
    const cdmState = bytes[4] & 0x06;
    if (cdmState === 0x02) return true;
    if (cdmState === 0x04) return false;
  }
  if (bytes.length < 4) return null;
  if (bytes[3] === 0x01) return true;
  if (bytes[3] === 0x02) return false;
  return null;
}

/**
 * Decodes HVAC vent airflow mode from live-verified 0x382 Byte D4 low nibble (mask 0x0F).
 * 0x01=Face, 0x02=Face+Floor, 0x03=Floor, 0x04=Floor+Defrost, 0x05=Defrost, 0x08=Auto (0x00=Off -> null).
 */
export function decodeAirflow382CanByte(d4Byte: number): CockpitAirflowMode | null {
  switch (d4Byte & 0x0F) {
    case 0x01: return 'face';
    case 0x02: return 'face_feet';
    case 0x03: return 'feet';
    case 0x04: return 'defrost';
    case 0x05: return 'defrost';
    case 0x08: return 'auto';
    default: return null;
  }
}

/**
 * Decodes HVAC vent airflow mode from legacy 0x31B Byte D4 (high nibble).
 */
export function decodeAirflowCanByte(d4Byte: number): CockpitAirflowMode | null {
  const afRaw = d4Byte & 0xF0;
  switch (afRaw) {
    case 0x00: return 'auto';
    case 0x10: return 'face';
    case 0x20: return 'face_feet';
    case 0x30: return 'feet';
    case 0x40: return 'defrost';
    default: return null;
  }
}

/**
 * Decodes airflow mode from entity state text (e.g. "Body / Face Vents", "Body & Legs", "Defrost").
 */
export function decodeAirflowEntityState(stateStr: string): CockpitAirflowMode | null {
  const norm = stateStr.trim().toLowerCase();
  if (norm.includes('face_feet') || norm.includes('face / feet') || norm.includes('body & legs') || norm.includes('body / legs') || norm.includes('body&legs')) return 'face_feet';
  if (norm.includes('defrost') || norm.includes('defog')) return 'defrost';
  if (norm.includes('face') || norm.includes('body')) return 'face';
  if (norm.includes('feet') || norm.includes('legs')) return 'feet';
  if (norm.includes('auto')) return 'auto';
  return null;
}

/**
 * Decodes live-verified `climate_auto_mode` state text ("Off", "Auto Low", "Auto Medium", "Auto High").
 */
export function decodeAutoModeLevel(stateStr: string): CockpitAutoModeLevel | null {
  const norm = stateStr.trim().toLowerCase();
  if (!norm) return null;
  if (/\bhigh\b/.test(norm)) return 'high';
  if (/\b(medium|med)\b/.test(norm)) return 'medium';
  if (/\blow\b/.test(norm)) return 'low';
  if (norm === '0' || /\b(off|inactive|disabled|false)\b/.test(norm)) return 'off';
  return null;
}

/**
 * Decodes blower fan speed entity text from `climate_blower_fan_status`, `climate_blower_speed_direct`,
 * or `climate_fan_speed_level` ("Off", "Climate Off", "Auto", "Speed 1".."Speed 8 (Max)").
 */
export function decodeFanSpeedEntityState(
  stateStr: string
): { speed: number | null; isAuto: boolean } | null {
  const norm = stateStr.trim().toLowerCase();
  if (!norm || norm === 'unknown') return null;
  if (/\bauto\b/.test(norm)) return { speed: null, isAuto: true };
  if (norm === '0' || /\b(off|inactive)\b/.test(norm)) return { speed: 0, isAuto: false };
  const match = norm.match(/(\d+)/);
  if (match) {
    const val = parseInt(match[1], 10);
    if (val >= 0 && val <= 8) return { speed: val, isAuto: false };
  }
  return null;
}

/**
 * Decodes Driver-Only Climate Zone from live-verified 0x384 Byte D5 (mask 0x30: 0x10=On, 0x00=Off).
 */
export function decodeDriverOnly384CanFrame(bytes: number[]): boolean | null {
  if (bytes.length < 5) return null;
  const val = bytes[4] & 0x30;
  if (val === 0x10) return true;
  if (val === 0x00) return false;
  return null;
}

/**
 * Decodes Driver-Only Climate Zone from legacy 0x465 Byte D7.
 * 0x04 = Active / On, 0x0C = Inactive / Off.
 */
export function decodeDriverOnlyCanFrame(bytes: number[]): boolean | null {
  if (bytes.length < 7) return null;
  const val = bytes[6] & 0x0F;
  if (val === 0x04) return true;
  if (val === 0x0C) return false;
  return null;
}

export interface AmbientThemeOption {
  label: string;
  name: string;
  hex: string;
}

export const AMBIENT_LIGHT_THEMES: AmbientThemeOption[] = [
  { label: 'Blue Flight', name: 'Blue Flight', hex: '#4f8ac3' },
  { label: 'Peaceful Forest', name: 'Peaceful Forest', hex: '#7f9a7a' },
  { label: 'Dreamy Purple', name: 'Dreamy Purple', hex: '#6b5a95' },
  { label: 'Violet Cloud', name: 'Violet Cloud', hex: '#a7627f' },
  { label: 'Orange Delight', name: 'Orange Delight', hex: '#d07057' },
  { label: 'Golden Insight', name: 'Golden Insight', hex: '#d9ae5f' },
  { label: 'Refreshing Sea', name: 'Refreshing Sea', hex: '#329a9e' },
];

export interface AmbientPaletteOption {
  step: number;
  label: string;
  name: string;
  hex: string;
}

export const AMBIENT_PALETTE_64: AmbientPaletteOption[] = [
  { step: 1, label: 'Color 1: Mint Whisper', name: 'Mint Whisper', hex: '#f6fff6' },
  { step: 2, label: 'Color 2: Soft Mint', name: 'Soft Mint', hex: '#e9ffdd' },
  { step: 3, label: 'Color 3: Lime / Mint Glow', name: 'Lime Glow', hex: '#dcffbc' },
  { step: 4, label: 'Color 4: Pastel Lime', name: 'Pastel Lime', hex: '#cafc93' },
  { step: 5, label: 'Color 5: Yellow Lime', name: 'Yellow Lime', hex: '#a6e25b' },
  { step: 6, label: 'Color 6: Spring Lime', name: 'Spring Lime', hex: '#a8f362' },
  { step: 7, label: 'Color 7: Chartreuse Green', name: 'Chartreuse', hex: '#95eb62' },
  { step: 8, label: 'Color 8: Fresh Grass', name: 'Fresh Grass', hex: '#84e562' },
  { step: 9, label: 'Color 9: Meadow Green', name: 'Meadow Green', hex: '#75df62' },
  { step: 10, label: 'Color 10: Leaf Green', name: 'Leaf Green', hex: '#68dd62' },
  { step: 11, label: 'Color 11: Emerald Green', name: 'Emerald Green', hex: '#5dde69' },
  { step: 12, label: 'Color 12: Bright Emerald', name: 'Bright Emerald', hex: '#51e176' },
  { step: 13, label: 'Color 13: Mint Green', name: 'Mint Green', hex: '#47e785' },
  { step: 14, label: 'Color 14: Seafoam Green', name: 'Seafoam Green', hex: '#3eee98' },
  { step: 15, label: 'Color 15: Pastel Mint', name: 'Pastel Mint', hex: '#35f5a9' },
  { step: 16, label: 'Color 16: Light Aqua', name: 'Light Aqua', hex: '#2cfabd' },
  { step: 17, label: 'Color 17: Bright Turquoise', name: 'Bright Turquoise', hex: '#25facf' },
  { step: 18, label: 'Color 18: Deep Turquoise', name: 'Deep Turquoise', hex: '#1efae1' },
  { step: 19, label: 'Color 19: Aqua Wave', name: 'Aqua Wave', hex: '#19faed' },
  { step: 20, label: 'Color 20: Pure Cyan', name: 'Pure Cyan', hex: '#14faf9' },
  { step: 21, label: 'Color 21: Electric Cyan', name: 'Electric Cyan', hex: '#10f4fc' },
  { step: 22, label: 'Color 22: Sky Blue Light', name: 'Sky Blue Light', hex: '#10e6fc' },
  { step: 23, label: 'Color 23: Sky Blue', name: 'Sky Blue', hex: '#10d2fc' },
  { step: 24, label: 'Color 24: Glacier Blue', name: 'Glacier Blue', hex: '#10bbfc' },
  { step: 25, label: 'Color 25: Cerulean', name: 'Cerulean', hex: '#10a3fc' },
  { step: 26, label: 'Color 26: Cobalt Light', name: 'Cobalt Light', hex: '#108afc' },
  { step: 27, label: 'Color 27: Pacific Blue', name: 'Pacific Blue', hex: '#106ffc' },
  { step: 28, label: 'Color 28: Electric Blue', name: 'Electric Blue', hex: '#1059f8' },
  { step: 29, label: 'Color 29: Royal Blue', name: 'Royal Blue', hex: '#1043f4' },
  { step: 30, label: 'Color 30: Sapphire Blue', name: 'Sapphire Blue', hex: '#102ef2' },
  { step: 31, label: 'Color 31: Deep Blue', name: 'Deep Blue', hex: '#1020ef' },
  { step: 32, label: 'Color 32: Cobalt Indigo', name: 'Cobalt Indigo', hex: '#211cef' },
  { step: 33, label: 'Color 33: Indigo Blue', name: 'Indigo Blue', hex: '#2f1cef' },
  { step: 34, label: 'Color 34: Blue Violet', name: 'Blue Violet', hex: '#401cef' },
  { step: 35, label: 'Color 35: Electric Indigo', name: 'Electric Indigo', hex: '#521cef' },
  { step: 36, label: 'Color 36: Lavender Violet', name: 'Lavender Violet', hex: '#641cef' },
  { step: 37, label: 'Color 37: Grape Purple', name: 'Grape Purple', hex: '#781cef' },
  { step: 38, label: 'Color 38: Electric Purple', name: 'Electric Purple', hex: '#881def' },
  { step: 39, label: 'Color 39: Bright Violet', name: 'Bright Violet', hex: '#9b21ef' },
  { step: 40, label: 'Color 40: Deep Purple / Violet', name: 'Deep Purple', hex: '#a923ef' },
  { step: 41, label: 'Color 41: Amethyst', name: 'Amethyst', hex: '#b723ea' },
  { step: 42, label: 'Color 42: Royal Purple', name: 'Royal Purple', hex: '#c121e0' },
  { step: 43, label: 'Color 43: Purple Orchid', name: 'Purple Orchid', hex: '#cc1fd2' },
  { step: 44, label: 'Color 44: Purple Magenta', name: 'Purple Magenta', hex: '#d51bc0' },
  { step: 45, label: 'Color 45: Bright Magenta', name: 'Bright Magenta', hex: '#dd17ae' },
  { step: 46, label: 'Color 46: Deep Fuchsia', name: 'Deep Fuchsia', hex: '#e41399' },
  { step: 47, label: 'Color 47: Hot Fuchsia', name: 'Hot Fuchsia', hex: '#eb0e99' },
  { step: 48, label: 'Color 48: Neon Pink', name: 'Neon Pink', hex: '#ef0a74' },
  { step: 49, label: 'Color 49: Deep Rose Pink', name: 'Deep Rose Pink', hex: '#f60660' },
  { step: 50, label: 'Color 50: Crimson Pink', name: 'Crimson Pink', hex: '#fa0451' },
  { step: 51, label: 'Color 51: Crimson Red', name: 'Crimson Red', hex: '#fe0145' },
  { step: 52, label: 'Color 52: Scarlet Red', name: 'Scarlet Red', hex: '#ff321d' },
  { step: 53, label: 'Color 53: Vermilion Red-Orange', name: 'Vermilion', hex: '#ff4423' },
  { step: 54, label: 'Color 54: Deep Orange', name: 'Deep Orange', hex: '#ff5027' },
  { step: 55, label: 'Color 55: Bright Orange', name: 'Bright Orange', hex: '#ff6930' },
  { step: 56, label: 'Color 56: Tangerine', name: 'Tangerine', hex: '#ff7835' },
  { step: 57, label: 'Color 57: Warm Sunset / Amber', name: 'Warm Sunset', hex: '#ff8f3e' },
  { step: 58, label: 'Color 58: Golden Orange', name: 'Golden Orange', hex: '#ffa646' },
  { step: 59, label: 'Color 59: Amber Gold', name: 'Amber Gold', hex: '#ffc358' },
  { step: 60, label: 'Color 60: Champagne Gold', name: 'Champagne Gold', hex: '#ffcd76' },
  { step: 61, label: 'Color 61: Peach Cream', name: 'Peach Cream', hex: '#ffda9e' },
  { step: 62, label: 'Color 62: Warm Ivory', name: 'Warm Ivory', hex: '#ffe8c8' },
  { step: 63, label: 'Color 63: Warm White', name: 'Warm White', hex: '#fef3e6' },
  { step: 64, label: 'Color 64: Pure White', name: 'Pure White', hex: '#ffffff' },
];

export const AMBIENT_QUICK_COLORS = [
  { label: 'Color 64: Pure White', name: 'White', hex: '#ffffff' },
  { label: 'Color 20: Pure Cyan', name: 'Cyan', hex: '#14faf9' },
  { label: 'Color 28: Electric Blue', name: 'Electric Blue', hex: '#1059f8' },
  { label: 'Color 40: Deep Purple / Violet', name: 'Deep Purple', hex: '#a923ef' },
  { label: 'Color 51: Crimson Red', name: 'Crimson Red', hex: '#fe0145' },
  { label: 'Color 57: Warm Sunset / Amber', name: 'Amber', hex: '#ff8f3e' },
  { label: 'Color 3: Lime / Mint Glow', name: 'Lime Mint', hex: '#dcffbc' },
];

export interface AmbientEffectOption {
  label: string;
  name: string;
  hex: string;
  description: string;
}

export const AMBIENT_DYNAMIC_EFFECTS: AmbientEffectOption[] = [
  { label: 'Rainbow Spectrum Wave', name: 'Rainbow Wave', hex: '#ff00ff', description: 'Smooth 64-color continuous spectrum sweep' },
  { label: '4th of July Patriotic Wave', name: 'Patriotic Wave', hex: '#0078ff', description: 'Rotating Red, Champagne White, and Electric Blue' },
  { label: 'Police Strobe', name: 'Police Strobe', hex: '#ff0000', description: 'Rapid Red and Electric Blue alternating strobe' },
  { label: 'Ocean Tide', name: 'Ocean Tide', hex: '#00d7ff', description: 'Slow surge across Cyan, Sky Blue, and Electric Blue' },
  { label: 'Sunset Glow', name: 'Sunset Glow', hex: '#ff8c00', description: 'Warm embers cycling Crimson, Amber, and Gold' },
  { label: 'Northern Lights Aurora', name: 'Aurora', hex: '#46ff46', description: 'Shifting Emerald Lime, Mint, and Pure Cyan hues' },
  { label: 'Ambient Breathe', name: 'Breathe', hex: '#00ffff', description: 'Smooth luminous intensity pulsing' },
];

export function isAmbientDynamicEffect(label?: string | null): boolean {
  if (!label) return false;
  const norm = label.trim().toLowerCase();
  return AMBIENT_DYNAMIC_EFFECTS.some(
    (e) => e.label.toLowerCase() === norm || e.name.toLowerCase() === norm
  );
}

/**
 * Resolves a hex color code from an ambient light option label or partial name.
 */
export function getAmbientColorHex(label?: string | null): string {
  if (!label) return '#00ffff';
  const norm = label.trim().toLowerCase();
  for (const e of AMBIENT_DYNAMIC_EFFECTS) {
    if (e.label.toLowerCase() === norm || e.name.toLowerCase() === norm) {
      return e.hex;
    }
  }
  for (const t of AMBIENT_LIGHT_THEMES) {
    if (t.label.toLowerCase() === norm || t.name.toLowerCase() === norm || norm.includes(t.name.toLowerCase())) {
      return t.hex;
    }
  }
  for (const p of AMBIENT_PALETTE_64) {
    if (p.label.toLowerCase() === norm || norm === `color ${p.step}` || norm.startsWith(`color ${p.step}:`)) {
      return p.hex;
    }
  }
  if (norm.includes('white') || norm.includes('champagne')) return '#fff0dc';
  if (norm.includes('cyan') || norm.includes('aqua')) return '#00ffff';
  if (norm.includes('blue')) return '#0078ff';
  if (norm.includes('purple') || norm.includes('violet')) return '#b400ff';
  if (norm.includes('red') || norm.includes('rose') || norm.includes('ruby')) return '#ff0000';
  if (norm.includes('amber') || norm.includes('orange') || norm.includes('gold')) return '#ff8c00';
  if (norm.includes('green') || norm.includes('lime') || norm.includes('mint')) return '#46ff46';
  return '#00ffff';
}

/**
 * Decodes ambient mood lamp status from 0x455 CAN frame.
 * - Byte D1 (index 0): 0x41 = 0 (Off), 0x42..0x4B = 1..10
 * - Bytes D3..D6 (indices 2..5): 4-byte color matching signature
 */
export function decodeAmbientCanFrame(
  bytes: number[],
  catalogOptions?: CommandOption[]
): { brightness: number; activeOptionLabel?: string; hexColor?: string } | null {
  if (bytes.length < 6) return null;
  const rawLvl = (bytes[0] & 0x0F) - 1;
  const brightness = Math.max(0, Math.min(10, rawLvl));

  let activeOptionLabel: string | undefined;
  if (catalogOptions && catalogOptions.length > 0) {
    for (const opt of catalogOptions) {
      if (matchesCatalogByteSpec(bytes, opt)) {
        activeOptionLabel = opt.label;
        break;
      }
    }
  }

  const hexColor = activeOptionLabel ? getAmbientColorHex(activeOptionLabel) : undefined;
  return { brightness, activeOptionLabel, hexColor };
}

/**
 * Decodes an unsigned 8-bit integer byte into signed two's complement (-128..127).
 */
export function decodeSignedInt8(byteVal: number): number {
  const b = byteVal & 0xff;
  return b > 127 ? b - 256 : b;
}

/**
 * Compares two ambient color labels or palette names so catalog prefixes ("Color 8: Pure Cyan / Aqua Wave")
 * match simplified firmware/MQTT names ("Pure Cyan / Aqua Wave").
 */
export function isSameAmbientColor(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (na === nb) return true;
  const effA = AMBIENT_DYNAMIC_EFFECTS.find(
    (e) => e.label.toLowerCase() === na || e.name.toLowerCase() === na
  );
  const effB = AMBIENT_DYNAMIC_EFFECTS.find(
    (e) => e.label.toLowerCase() === nb || e.name.toLowerCase() === nb
  );
  if (effA && effB) return effA.label === effB.label;
  const themeA = AMBIENT_LIGHT_THEMES.find(
    (t) => t.label.toLowerCase() === na || t.name.toLowerCase() === na
  );
  const themeB = AMBIENT_LIGHT_THEMES.find(
    (t) => t.label.toLowerCase() === nb || t.name.toLowerCase() === nb
  );
  if (themeA && themeB) return themeA.label === themeB.label;
  const stripPrefix = (s: string) => s.replace(/^color\s+\d+\s*:\s*/i, '').trim();
  if (stripPrefix(na) === stripPrefix(nb)) return true;
  const matchA = AMBIENT_PALETTE_64.find(
    (p) => p.label.toLowerCase() === na || `color ${p.step}` === na || p.name.toLowerCase() === stripPrefix(na)
  );
  const matchB = AMBIENT_PALETTE_64.find(
    (p) => p.label.toLowerCase() === nb || `color ${p.step}` === nb || p.name.toLowerCase() === stripPrefix(nb)
  );
  return Boolean(matchA && matchB && matchA.step === matchB.step);
}

/**
 * Tracks short-lived optimistic holds after dispatching cockpit commands so periodic CAN frames
 * (e.g. 200ms 0x496 seat state) do not revert the UI mid-cycle before TX completes.
 */
export class OptimisticHoldTracker {
  private holds = new Map<string, { value: string; untilMs: number }>();

  setHold(key: string, expectedValue: string, ttlMs = 1800, nowMs = Date.now()): void {
    this.holds.set(key, { value: expectedValue, untilMs: nowMs + ttlMs });
  }

  extendHold(key: string, ttlMs = 1800, nowMs = Date.now()): void {
    const existing = this.holds.get(key);
    if (existing) {
      existing.untilMs = Math.max(existing.untilMs, nowMs + ttlMs);
    }
  }

  clearHold(key: string): void {
    this.holds.delete(key);
  }

  shouldAccept(key: string, incomingValue: string, nowMs = Date.now()): boolean {
    const entry = this.holds.get(key);
    if (!entry) return true;
    if (nowMs >= entry.untilMs) {
      this.holds.delete(key);
      return true;
    }
    if (entry.value === incomingValue) {
      // Car confirmed the commanded state; release hold immediately.
      this.holds.delete(key);
      return true;
    }
    return false;
  }
}

/**
 * Decodes E-GMP outdoor ambient temperature in °C from 0x31C (primary DATC_31_1000ms_2)
 * or 0x227 (CLU_02_100ms_2 °F) / 0x226 (CLU_02_100ms_1 °C) fallbacks.
 */
export interface SpeedSmootherState {
  valueKph: number;
  atMs: number;
}

const SPEED_SMOOTH_TAU_MS = 500;
const SPEED_SMOOTH_MAX_GAP_MS = 2000;

/**
 * Time-based low-pass filter for live vehicle speed (km/h).
 * - Snaps on the first sample and after a long gap so it never lags stale data.
 * - Snaps to 0 below 1 km/h so a stopped car reads 0 right away.
 * - Otherwise blends toward each new sample over about 0.5 s, at any update rate.
 */
export function smoothSpeedKph(
  prev: SpeedSmootherState | null,
  rawKph: number,
  nowMs: number,
  tauMs = SPEED_SMOOTH_TAU_MS
): number {
  const raw = Math.min(300, Math.max(0, rawKph));
  if (raw < 1) return 0;
  if (!prev) return raw;
  const dt = nowMs - prev.atMs;
  if (dt <= 0) return prev.valueKph;
  if (dt > SPEED_SMOOTH_MAX_GAP_MS) return raw;
  const alpha = 1 - Math.exp(-dt / tauMs);
  return prev.valueKph + alpha * (raw - prev.valueKph);
}

export function decodeOutdoorTempCanFrame(normId: string, bytes: number[]): number | null {
  const id = normId.toLowerCase().replace(/^0x/, '');
  if (id === '31c' && bytes.length >= 1) {
    const raw = bytes[0];
    if (raw >= 2 && raw <= 202) {
      return raw * 0.5 - 41;
    }
    return null;
  }
  if (id === '227' && bytes.length >= 8) {
    const rawF = ((bytes[7] & 0x07) << 5) | ((bytes[6] >> 3) & 0x1F);
    if (rawF > 0 && rawF <= 180) {
      return Math.round((((rawF - 40) - 32) / 1.8) * 10) / 10;
    }
    return null;
  }
  if (id === '226' && bytes.length >= 4) {
    const rawC = bytes[3];
    if (rawC > 0 && rawC <= 100) {
      return rawC - 40;
    }
    return null;
  }
  return null;
}
