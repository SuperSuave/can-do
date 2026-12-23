export const LOCATION_FRESH_MS = 5 * 60 * 1000;

export interface VehicleLocation {
  lat: number;
  lon: number;
  accuracyM?: number;
  timestampMs?: number;
  ageSeconds?: number;
  fresh?: boolean;
  /** Client-side epoch ms when this reading was observed or fetched. */
  observedAtMs?: number;
}

export function isValidLatLon(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

/**
 * Parse GET /api/location response into a normalized VehicleLocation, or null
 * when unavailable or invalid.
 */
export function parseLocationApiResponse(
  raw: unknown,
  nowMs: number = Date.now()
): VehicleLocation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.available === false) return null;

  const lat = typeof obj.lat === 'number' ? obj.lat : obj.latitude;
  const lon = typeof obj.lon === 'number'
    ? obj.lon
    : typeof obj.lng === 'number'
    ? obj.lng
    : obj.longitude;
  if (!isValidLatLon(lat, lon)) return null;

  const accRaw = typeof obj.accuracy_m === 'number' ? obj.accuracy_m : obj.accuracy;
  const accuracyM =
    typeof accRaw === 'number' && Number.isFinite(accRaw) && accRaw >= 0
      ? Math.round(accRaw)
      : undefined;

  const tsRaw = typeof obj.timestamp_ms === 'number' ? obj.timestamp_ms : obj.timestamp;
  let timestampMs: number | undefined;
  if (typeof tsRaw === 'number' && Number.isFinite(tsRaw) && tsRaw > 0) {
    timestampMs = tsRaw < 1e12 ? Math.round(tsRaw * 1000) : Math.round(tsRaw);
  }

  const ageRaw = obj.age_s;
  const ageSeconds =
    typeof ageRaw === 'number' && Number.isFinite(ageRaw) && ageRaw >= 0
      ? Math.floor(ageRaw)
      : undefined;

  const fresh = typeof obj.fresh === 'boolean' ? obj.fresh : undefined;

  return {
    lat: lat as number,
    lon: lon as number,
    accuracyM,
    timestampMs,
    ageSeconds,
    fresh,
    observedAtMs: nowMs,
  };
}

/**
 * Parse live entity state string emitted by firmware `phone_location` ("lat,lon").
 */
export function parseLocationEntityState(
  stateStr: string,
  accuracyM?: number,
  nowMs: number = Date.now()
): VehicleLocation | null {
  if (!stateStr || typeof stateStr !== 'string') return null;
  const parts = stateStr.split(',').map(p => p.trim());
  if (parts.length !== 2) return null;
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (!isValidLatLon(lat, lon)) return null;
  return {
    lat,
    lon,
    accuracyM:
      typeof accuracyM === 'number' && Number.isFinite(accuracyM) && accuracyM >= 0
        ? Math.round(accuracyM)
        : undefined,
    timestampMs: nowMs,
    ageSeconds: 0,
    fresh: true,
    observedAtMs: nowMs,
  };
}

/**
 * Compute effective age in seconds, advancing smoothly from either `ageSeconds`
 * (measured at `observedAtMs`) or `timestampMs`.
 */
export function computeLocationAgeSeconds(
  loc: VehicleLocation,
  nowMs: number = Date.now()
): number | null {
  if (typeof loc.ageSeconds === 'number' && Number.isFinite(loc.ageSeconds) && loc.ageSeconds >= 0) {
    const elapsedSinceFetchS =
      typeof loc.observedAtMs === 'number' && nowMs >= loc.observedAtMs
        ? Math.floor((nowMs - loc.observedAtMs) / 1000)
        : 0;
    return loc.ageSeconds + elapsedSinceFetchS;
  }
  if (typeof loc.timestampMs === 'number' && Number.isFinite(loc.timestampMs) && loc.timestampMs > 0) {
    const deltaS = Math.floor((nowMs - loc.timestampMs) / 1000);
    return deltaS >= 0 ? deltaS : 0;
  }
  return null;
}

export function isLocationFresh(
  loc: VehicleLocation,
  nowMs: number = Date.now()
): boolean {
  const ageS = computeLocationAgeSeconds(loc, nowMs);
  if (ageS !== null) {
    return ageS * 1000 <= LOCATION_FRESH_MS;
  }
  return Boolean(loc.fresh);
}

export function formatCoordinates(lat: number, lon: number, decimals = 5): string {
  return `${lat.toFixed(decimals)}, ${lon.toFixed(decimals)}`;
}

export function formatLocationAge(
  loc: VehicleLocation,
  nowMs: number = Date.now()
): string {
  const ageS = computeLocationAgeSeconds(loc, nowMs);
  if (ageS === null) return 'Last known';
  if (ageS < 30) return 'Just now';
  if (ageS < 60) return `${ageS}s ago`;
  const mins = Math.floor(ageS / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Standard external maps URL — zero bundled map JS/tiles, opens native maps
 * on iOS/Android and Google Maps on desktop.
 */
export function buildExternalMapsUrl(lat: number, lon: number): string {
  const query = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
