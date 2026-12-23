import { haversineMeters, isValidLatitude, isValidLongitude } from '@frontend/utils/geofence';

export interface ParkedLocation {
  lat: number;
  lon: number;
  accuracyM?: number;
  parkedAtMs: number;
}

export interface PhoneLocationFix {
  lat: number;
  lon: number;
  accuracyM?: number;
  timestampMs?: number;
}

export interface PhoneLocationPushState {
  lat: number;
  lon: number;
  sentAtMs: number;
  deviceId?: string;
}

export const PHONE_LOCATION_HEARTBEAT_MS = 60_000;
export const PHONE_LOCATION_MIN_INTERVAL_MS = 5_000;
export const PHONE_LOCATION_MIN_MOVE_M = 20;
export const PHONE_LOCATION_PARK_FALLBACK_MAX_AGE_MS = 60_000;

export interface ParkPushTracker {
  lastGear: 'P' | 'R' | 'N' | 'D' | null;
  pending: boolean;
}

/**
 * Tracks gear changes so a shift into Park sends one fresh location update.
 * The request stays pending while the car's speed has not yet settled to parked.
 */
export function trackParkForLocationPush(
  prev: ParkPushTracker,
  gear: ParkPushTracker['lastGear'],
  parked: boolean
): ParkPushTracker & { shouldPush: boolean } {
  let { lastGear, pending } = prev;
  if (gear !== null) {
    if (gear === 'P' && lastGear !== null && lastGear !== 'P') pending = true;
    lastGear = gear;
  }
  const shouldPush = parked && pending;
  if (shouldPush) pending = false;
  return { lastGear, pending, shouldPush };
}

export function isValidPhoneLocationFix(raw: unknown): raw is PhoneLocationFix {
  if (!raw || typeof raw !== 'object') return false;
  const src = raw as Record<string, unknown>;
  if (!isValidLatitude(src.lat) || !isValidLongitude(src.lon)) return false;
  if (src.accuracyM !== undefined) {
    if (typeof src.accuracyM !== 'number' || !Number.isFinite(src.accuracyM) || src.accuracyM < 0) {
      return false;
    }
  }
  if (src.timestampMs !== undefined) {
    if (typeof src.timestampMs !== 'number' || !Number.isFinite(src.timestampMs) || src.timestampMs <= 0) {
      return false;
    }
  }
  return true;
}

function normalizePhoneTimestamp(timestampMs?: number): number {
  if (typeof timestampMs === 'number' && Number.isFinite(timestampMs) && timestampMs > 0) {
    return Math.round(timestampMs);
  }
  return Date.now();
}

/** BLE command payload for op "location". */
export function buildPhoneLocationCommand(id: number, fix: PhoneLocationFix): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    op: 'location',
    id,
    lat: Number(fix.lat.toFixed(6)),
    lon: Number(fix.lon.toFixed(6)),
    timestamp: normalizePhoneTimestamp(fix.timestampMs),
  };
  if (typeof fix.accuracyM === 'number' && Number.isFinite(fix.accuracyM) && fix.accuracyM >= 0) {
    payload.accuracy = Math.round(fix.accuracyM);
  }
  return payload;
}

/** HTTP / MQTT payload for /api/location and set/phone_location. */
export function buildPhoneLocationRestPayload(fix: PhoneLocationFix): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    lat: Number(fix.lat.toFixed(6)),
    lon: Number(fix.lon.toFixed(6)),
    timestamp: normalizePhoneTimestamp(fix.timestampMs),
  };
  if (typeof fix.accuracyM === 'number' && Number.isFinite(fix.accuracyM) && fix.accuracyM >= 0) {
    payload.accuracy = Math.round(fix.accuracyM);
  }
  return payload;
}

export function shouldPushPhoneLocation(
  prev: PhoneLocationPushState | null,
  fix: PhoneLocationFix,
  nowMs = Date.now(),
  deviceId?: string,
  force = false
): boolean {
  if (!isValidPhoneLocationFix(fix)) return false;
  if (force) return true;
  if (!prev) return true;
  if (prev.deviceId && deviceId && prev.deviceId !== deviceId) return true;
  const elapsed = nowMs - prev.sentAtMs;
  if (elapsed >= PHONE_LOCATION_HEARTBEAT_MS || elapsed < 0) return true;
  if (elapsed < PHONE_LOCATION_MIN_INTERVAL_MS) return false;
  return haversineMeters(prev.lat, prev.lon, fix.lat, fix.lon) >= PHONE_LOCATION_MIN_MOVE_M;
}

export interface FindMyCarCommand {
  entity: string;
  command: string;
  label: string;
}

export interface ParkedMapLinks {
  osmEmbedUrl: string;
  osmUrl: string;
  googleUrl: string;
  appleUrl: string;
  geoUrl: string;
}

export function isValidParkedLocation(raw: unknown): raw is ParkedLocation {
  if (!raw || typeof raw !== 'object') return false;
  const src = raw as Record<string, unknown>;
  if (typeof src.lat !== 'number' || !Number.isFinite(src.lat)) return false;
  if (typeof src.lon !== 'number' || !Number.isFinite(src.lon)) return false;
  if (src.lat < -90 || src.lat > 90 || src.lon < -180 || src.lon > 180) return false;
  if (typeof src.parkedAtMs !== 'number' || !Number.isFinite(src.parkedAtMs) || src.parkedAtMs <= 0) {
    return false;
  }
  if (src.accuracyM !== undefined) {
    if (typeof src.accuracyM !== 'number' || !Number.isFinite(src.accuracyM) || src.accuracyM < 0) {
      return false;
    }
  }
  return true;
}

export function parseGearState(raw?: string | null): 'P' | 'R' | 'N' | 'D' | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === 'unknown' || norm === '--') return null;
  if (norm === 'p' || /\bpark(?:ed)?\b/.test(norm) || norm.includes('(p)')) return 'P';
  if (norm === 'r' || /\breverse\b/.test(norm) || norm.includes('(r)')) return 'R';
  if (norm === 'n' || /\bneutral\b/.test(norm) || norm.includes('(n)')) return 'N';
  if (norm === 'd' || /\bdrive\b/.test(norm) || norm.includes('(d)')) return 'D';
  return null;
}

/**
 * Parses speed labels from the catalog (e.g. "Vehicle Stopped (0 kph)",
 * "City Speed (> 40 kph / ~25 mph)", "35 mph", "12") into km/h.
 */
export function parseSpeedKph(raw?: string | null): number | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === 'unknown' || norm === '--') return null;
  if (/\bstopped\b/.test(norm)) return 0;
  if (/\bin motion\b/.test(norm)) return 1;
  const kph = norm.match(/(\d+(?:\.\d+)?)\s*(?:km\/h|kph)\b/);
  if (kph) return Number.parseFloat(kph[1]);
  const mph = norm.match(/(\d+(?:\.\d+)?)\s*mph\b/);
  if (mph) return Number.parseFloat(mph[1]) * 1.609344;
  const plain = norm.match(/^(\d+(?:\.\d+)?)$/);
  if (plain) return Number.parseFloat(plain[1]);
  return null;
}

export function isVehicleParkedForLocation(input: {
  gear: string | null;
  speedKph: number | null;
}): boolean {
  if (input.gear !== 'P') return false;
  return input.speedKph === null || input.speedKph <= 1;
}

export function isVehicleMovingForLocation(input: {
  gear: string | null;
  speedKph: number | null;
}): boolean {
  if (input.gear === 'R' || input.gear === 'D') return true;
  return input.speedKph !== null && input.speedKph >= 5;
}

export function formatParkedAge(parkedAtMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(parkedAtMs) || parkedAtMs <= 0) return 'Parked time unknown';
  const diffMs = Math.max(0, nowMs - parkedAtMs);
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'Parked just now';
  if (min < 60) return `Parked ${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `Parked ${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `Parked ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export function formatCoordinate(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

export function buildParkedMapLinks(
  location: ParkedLocation,
  label = 'Parked car'
): ParkedMapLinks {
  const lat = location.lat;
  const lon = location.lon;
  const latText = lat.toFixed(5);
  const lonText = lon.toFixed(5);
  const dLat = 0.003;
  const dLon = 0.004;
  const bbox = `${(lon - dLon).toFixed(5)},${(lat - dLat).toFixed(5)},${(lon + dLon).toFixed(5)},${(lat + dLat).toFixed(5)}`;
  const marker = `${latText},${lonText}`;

  return {
    osmEmbedUrl: `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(marker)}`,
    osmUrl: `https://www.openstreetmap.org/?mlat=${latText}&mlon=${lonText}#map=17/${latText}/${lonText}`,
    googleUrl: `https://www.google.com/maps/search/?api=1&query=${latText},${lonText}`,
    appleUrl: `https://maps.apple.com/?ll=${latText},${lonText}&q=${encodeURIComponent(label)}`,
    geoUrl: `geo:${latText},${lonText}?q=${latText},${lonText}(${encodeURIComponent(label)})`,
  };
}

export function pickFindMyCarCommand(
  catalog: ReadonlyArray<{ id: string; controllable?: boolean; options?: string[] }>
): FindMyCarCommand | null {
  const telematics = catalog.find((e) => e.id === 'telematics_remote_door_locks');
  if (telematics && telematics.controllable && Array.isArray(telematics.options)) {
    const flash = telematics.options.find((opt) => /flash|hazard/i.test(opt));
    if (flash) {
      return { entity: 'telematics_remote_door_locks', command: flash, label: 'Flash lights' };
    }
  }

  const hazards = catalog.find((e) => e.id === 'hazard_lights');
  if (hazards && hazards.controllable && Array.isArray(hazards.options)) {
    const flashOptions = hazards.options.filter((opt) => /flash/i.test(opt));
    if (flashOptions.length > 0) {
      const lit = flashOptions.find((opt) => /lit\b/i.test(opt)) ?? flashOptions[0];
      return { entity: 'hazard_lights', command: lit, label: 'Flash lights' };
    }
  }

  return null;
}
