/**
 * Pure parsers for charging telemetry shared by the in-app charging card,
 * the Android ongoing notification, and the iOS Live Activity bridge.
 */

export interface ChargingStatusSnapshot {
  charging: boolean;
  socPercent: number | null;
  powerKw: number | null;
  minutesRemaining: number | null;
  chargeType: 'ac' | 'dc' | 'unknown' | null;
}

export interface ChargingNotificationOptions {
  vehicleTitle: string;
  unitSystem: 'imperial' | 'metric';
}

export interface ChargingNotificationContent {
  title: string;
  body: string;
  ongoing: boolean;
}

const NEGATIVE_STATE_RE =
  /\b(inactive|not\s+charging|disconnected|unplugged|off|false|no|none|unknown|disabled|stopped|idle)\b/;

function parseChargingFlag(raw?: string | null): boolean | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === '--' || norm === 'unknown') return null;
  if (norm === '0' || NEGATIVE_STATE_RE.test(norm)) return false;
  if (norm === '1') return true;
  if (/\b(charging|active|plugged|in\s+progress|on|true)\b/.test(norm)) return true;
  return false;
}

function parseChargeType(raw?: string | null): 'ac' | 'dc' | null | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === '--' || norm === 'unknown') return undefined;
  if (/\b(not\s+charging|disconnected|unplugged|inactive|off)\b/.test(norm)) return null;
  if (/\b(dc|fast|ccs)\b/.test(norm)) return 'dc';
  if (/\b(ac|level|standard|slow)\b/.test(norm)) return 'ac';
  return undefined;
}

function parsePercent(raw?: string | null): number | null {
  if (!raw) return null;
  const match = raw.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  if (!Number.isFinite(val)) return null;
  return Math.max(0, Math.min(100, val));
}

function parsePowerKw(raw?: string | null): number | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === '--' || NEGATIVE_STATE_RE.test(norm)) return null;
  const match = norm.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  if (!Number.isFinite(val) || val < 0 || val > 400) return null;
  return val;
}

/**
 * Parses a remaining-charge-time entity into minutes.
 * Supports raw minute values and catalog words such as
 * "Under 30 Minutes", "Under 1 Hour", and "Over 2 Hours".
 */
export function parseRemainingMinutes(raw?: string | null): number | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === '--' || NEGATIVE_STATE_RE.test(norm)) return null;

  const hours = norm.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
  if (hours) {
    const val = Number.parseFloat(hours[1]);
    if (Number.isFinite(val) && val > 0) return Math.round(val * 60);
  }
  const minutes = norm.match(/(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b/);
  if (minutes) {
    const val = Number.parseFloat(minutes[1]);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  const plain = norm.match(/^(\d+(?:\.\d+)?)$/);
  if (plain) {
    const val = Number.parseFloat(plain[1]);
    if (Number.isFinite(val) && val > 0 && val < 65535) return Math.round(val);
  }
  return null;
}

function pickRemainingMinutes(
  states: Record<string, string>,
  chargeType: 'ac' | 'dc' | 'unknown' | null,
  powerKw: number | null
): number | null {
  const ac = parseRemainingMinutes(states.remaining_charge_time_ac);
  const dc = parseRemainingMinutes(states.remaining_charge_time_dc);
  const slow = parseRemainingMinutes(states.remaining_charge_time_120v);

  if (chargeType === 'dc') return dc ?? ac ?? slow;
  if (chargeType === 'ac') {
    if (ac !== null) return ac;
    if (powerKw !== null && powerKw > 0 && powerKw <= 2.0 && slow !== null) return slow;
    return dc ?? slow;
  }
  return ac ?? dc ?? slow;
}

export function buildChargingStatusSnapshot(states: Record<string, string>): ChargingStatusSnapshot {
  const condRaw = states.cond_charging;
  const typeRaw = states.ev_charge_type_active;
  const powerKw = parsePowerKw(states.ev_charging_power);

  const condFlag = parseChargingFlag(condRaw);
  const typeFlag = parseChargingFlag(typeRaw);
  const typeParsed = parseChargeType(typeRaw);

  let charging: boolean;
  if (condFlag !== null) {
    charging = condFlag || typeFlag === true;
  } else if (typeParsed !== undefined) {
    charging = typeFlag === true;
  } else {
    charging = powerKw !== null && powerKw > 0.1;
  }

  const socPercent =
    parsePercent(states.bms_display_soc) ?? parsePercent(states.cond_hv_battery_soc);

  let chargeType: ChargingStatusSnapshot['chargeType'] = null;
  if (charging) {
    chargeType = typeParsed === 'ac' || typeParsed === 'dc' ? typeParsed : 'unknown';
  }

  const minutesRemaining = charging ? pickRemainingMinutes(states, chargeType, powerKw) : null;

  return {
    charging,
    socPercent,
    powerKw: charging ? powerKw : null,
    minutesRemaining,
    chargeType,
  };
}

export function formatChargingDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h <= 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

export function shouldShowChargingOngoing(snapshot: ChargingStatusSnapshot): boolean {
  return snapshot.charging;
}

export function shouldNotifyChargingComplete(
  previous: ChargingStatusSnapshot | null,
  next: ChargingStatusSnapshot
): boolean {
  return previous?.charging === true && next.charging === false;
}

function formatPower(powerKw: number): string {
  const rounded = Math.round(powerKw * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} kW`;
}

export function buildChargingNotification(
  snapshot: ChargingStatusSnapshot,
  opts: ChargingNotificationOptions
): ChargingNotificationContent | null {
  if (!snapshot.charging) return null;

  const titleParts = ['Charging'];
  if (snapshot.socPercent !== null) {
    titleParts.push(`${Math.round(snapshot.socPercent)}%`);
  }
  const title = titleParts.join(' · ');

  const bodyParts: string[] = [];
  if (snapshot.powerKw !== null && snapshot.powerKw > 0) {
    bodyParts.push(`+${formatPower(snapshot.powerKw)}`);
  } else if (snapshot.chargeType === 'dc') {
    bodyParts.push('DC fast charger');
  } else if (snapshot.chargeType === 'ac') {
    bodyParts.push('AC charger');
  }
  if (snapshot.minutesRemaining !== null && snapshot.minutesRemaining > 0) {
    bodyParts.push(`${formatChargingDuration(snapshot.minutesRemaining)} left`);
  }
  if (bodyParts.length === 0) {
    bodyParts.push('Estimating time to finish');
  }

  const vehicleTitle = opts.vehicleTitle.trim();
  const body = vehicleTitle ? `${vehicleTitle} · ${bodyParts.join(' · ')}` : bodyParts.join(' · ');

  return { title, body, ongoing: true };
}
