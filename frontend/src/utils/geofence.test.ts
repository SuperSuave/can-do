import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GEOFENCE_RADIUS_M,
  MAX_GEOFENCE_RADIUS_M,
  MIN_GEOFENCE_RADIUS_M,
  formatGeofenceCenter,
  haversineMeters,
  isInsideGeofence,
  isValidLatitude,
  isValidLongitude,
  normalizeGeofenceRadiusM,
} from './geofence';

test('haversineMeters computes distance between nearby points', () => {
  const d = haversineMeters(37.5, -122.0, 37.501, -122.0);
  assert.ok(d > 100 && d < 120, `expected roughly 111 m, got ${d}`);
  assert.equal(haversineMeters(37.5, -122.0, 37.5, -122.0), 0);
});

test('isInsideGeofence compares distance to radius', () => {
  assert.equal(isInsideGeofence(37.5, -122.0, 37.5, -122.0, 150), true);
  assert.equal(isInsideGeofence(37.51, -122.0, 37.5, -122.0, 150), false);
});

test('normalizeGeofenceRadiusM clamps and defaults', () => {
  assert.equal(normalizeGeofenceRadiusM(undefined), DEFAULT_GEOFENCE_RADIUS_M);
  assert.equal(normalizeGeofenceRadiusM(5), MIN_GEOFENCE_RADIUS_M);
  assert.equal(normalizeGeofenceRadiusM(999999), MAX_GEOFENCE_RADIUS_M);
  assert.equal(normalizeGeofenceRadiusM('250.4'), 250);
});

test('coordinate validators reject out-of-range values', () => {
  assert.equal(isValidLatitude(0), true);
  assert.equal(isValidLatitude(90), true);
  assert.equal(isValidLatitude(91), false);
  assert.equal(isValidLatitude(Number.NaN), false);
  assert.equal(isValidLongitude(-180), true);
  assert.equal(isValidLongitude(181), false);
  assert.equal(formatGeofenceCenter(37.5, -122.25), '37.50000, -122.25000');
});
