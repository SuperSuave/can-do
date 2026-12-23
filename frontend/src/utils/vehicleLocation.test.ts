import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExternalMapsUrl,
  computeLocationAgeSeconds,
  formatCoordinates,
  formatLocationAge,
  isLocationFresh,
  parseLocationApiResponse,
  parseLocationEntityState,
} from './vehicleLocation';

test('parseLocationApiResponse handles valid, unavailable, and invalid payloads', () => {
  const now = 1_735_000_000_000;
  assert.equal(parseLocationApiResponse({ available: false }, now), null);
  assert.equal(parseLocationApiResponse({ available: true, lat: 95, lon: 0 }, now), null);
  assert.equal(parseLocationApiResponse(null, now), null);

  const loc = parseLocationApiResponse(
    {
      available: true,
      fresh: true,
      lat: 37.774929,
      lon: -122.419416,
      accuracy_m: 11.6,
      timestamp_ms: now - 15_000,
      age_s: 15,
    },
    now
  );
  assert.ok(loc);
  assert.equal(loc.lat, 37.774929);
  assert.equal(loc.lon, -122.419416);
  assert.equal(loc.accuracyM, 12);
  assert.equal(loc.ageSeconds, 15);
  assert.equal(loc.fresh, true);
});

test('parseLocationEntityState parses firmware phone_location string', () => {
  const now = 1_735_000_000_000;
  const loc = parseLocationEntityState('37.77490,-122.41940', 8.4, now);
  assert.ok(loc);
  assert.equal(loc.lat, 37.7749);
  assert.equal(loc.lon, -122.4194);
  assert.equal(loc.accuracyM, 8);
  assert.equal(loc.fresh, true);

  assert.equal(parseLocationEntityState('unknown', undefined, now), null);
  assert.equal(parseLocationEntityState('999,0', undefined, now), null);
});

test('age calculation, freshness, and formatting handle live and stale fixes', () => {
  const base = 1_735_000_000_000;
  const freshLoc = parseLocationApiResponse(
    { available: true, fresh: true, lat: 37.7749, lon: -122.4194, age_s: 10 },
    base
  )!;
  assert.equal(computeLocationAgeSeconds(freshLoc, base + 12_000), 22);
  assert.equal(isLocationFresh(freshLoc, base + 12_000), true);
  assert.equal(formatLocationAge(freshLoc, base + 12_000), 'Just now');
  assert.equal(formatLocationAge(freshLoc, base + 35_000), '45s ago');

  // After 6 minutes, it stays available as last-known but is no longer live/fresh
  assert.equal(isLocationFresh(freshLoc, base + 360_000), false);
  assert.equal(formatLocationAge(freshLoc, base + 360_000), '6m ago');
  assert.equal(formatLocationAge(freshLoc, base + 3 * 3600 * 1000), '3h ago');

  // Unknown age restored across sleep without wall clock
  const sleepRestored = parseLocationApiResponse(
    { available: true, fresh: false, lat: 37.7749, lon: -122.4194 },
    base
  )!;
  assert.equal(isLocationFresh(sleepRestored, base), false);
  assert.equal(formatLocationAge(sleepRestored, base), 'Last known');
});

test('formatCoordinates and buildExternalMapsUrl format cleanly', () => {
  assert.equal(formatCoordinates(37.774929, -122.419416), '37.77493, -122.41942');
  assert.equal(
    buildExternalMapsUrl(37.774929, -122.419416),
    'https://www.google.com/maps/search/?api=1&query=37.774929%2C-122.419416'
  );
});
