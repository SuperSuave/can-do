import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PHONE_LOCATION_HEARTBEAT_MS,
  buildParkedMapLinks,
  buildPhoneLocationCommand,
  buildPhoneLocationRestPayload,
  formatCoordinate,
  formatParkedAge,
  isValidParkedLocation,
  isValidPhoneLocationFix,
  isVehicleMovingForLocation,
  isVehicleParkedForLocation,
  parseGearState,
  parseSpeedKph,
  pickFindMyCarCommand,
  shouldPushPhoneLocation,
  trackParkForLocationPush,
} from './parkedLocation';

test('isValidParkedLocation accepts real coordinates and rejects bad input', () => {
  assert.equal(isValidParkedLocation({ lat: 37.5, lon: -122.1, parkedAtMs: 1700000000000 }), true);
  assert.equal(
    isValidParkedLocation({ lat: 37.5, lon: -122.1, accuracyM: 12, parkedAtMs: 1700000000000 }),
    true
  );
  assert.equal(isValidParkedLocation({ lat: 91, lon: 0, parkedAtMs: 1 }), false);
  assert.equal(isValidParkedLocation({ lat: 0, lon: 181, parkedAtMs: 1 }), false);
  assert.equal(isValidParkedLocation({ lat: 0, lon: 0, parkedAtMs: 0 }), false);
  assert.equal(isValidParkedLocation({ lat: Number.NaN, lon: 0, parkedAtMs: 1 }), false);
  assert.equal(
    isValidParkedLocation({ lat: 0, lon: 0, accuracyM: -1, parkedAtMs: 1 }),
    false
  );
  assert.equal(isValidParkedLocation(null), false);
});

test('parseGearState and parseSpeedKph decode catalog labels', () => {
  assert.equal(parseGearState('P'), 'P');
  assert.equal(parseGearState('Park'), 'P');
  assert.equal(parseGearState('Reverse'), 'R');
  assert.equal(parseGearState('Neutral'), 'N');
  assert.equal(parseGearState('Drive'), 'D');
  assert.equal(parseGearState('D'), 'D');
  assert.equal(parseGearState('unknown'), null);
  assert.equal(parseGearState(''), null);

  assert.equal(parseSpeedKph('Vehicle Stopped (0 kph)'), 0);
  assert.equal(parseSpeedKph('Vehicle In Motion (> 0 kph)'), 1);
  assert.equal(parseSpeedKph('City Speed (> 40 kph / ~25 mph)'), 40);
  assert.equal(parseSpeedKph('Highway Speed (> 100 kph / ~62 mph)'), 100);
  assert.equal(parseSpeedKph('12.5'), 12.5);
  assert.ok(Math.abs((parseSpeedKph('35 mph') ?? 0) - 35 * 1.609344) < 0.001);
  assert.equal(parseSpeedKph('unknown'), null);
  assert.equal(parseSpeedKph(''), null);
});

test('parked and moving detection covers gear and walking speed', () => {
  assert.equal(isVehicleParkedForLocation({ gear: 'P', speedKph: 0 }), true);
  assert.equal(isVehicleParkedForLocation({ gear: 'P', speedKph: null }), true);
  assert.equal(isVehicleParkedForLocation({ gear: 'D', speedKph: 0 }), false);
  assert.equal(isVehicleParkedForLocation({ gear: 'P', speedKph: 4 }), false);

  assert.equal(isVehicleMovingForLocation({ gear: 'D', speedKph: 0 }), true);
  assert.equal(isVehicleMovingForLocation({ gear: 'R', speedKph: 0 }), true);
  assert.equal(isVehicleMovingForLocation({ gear: 'P', speedKph: 6 }), true);
  assert.equal(isVehicleMovingForLocation({ gear: 'P', speedKph: 0 }), false);
  assert.equal(isVehicleMovingForLocation({ gear: null, speedKph: null }), false);
});

test('formatParkedAge, formatCoordinate, and map links are well formed', () => {
  const now = new Date(2026, 11, 22, 12, 0, 0).getTime();
  assert.equal(formatParkedAge(now - 20_000, now), 'Parked just now');
  assert.equal(formatParkedAge(now - 12 * 60_000, now), 'Parked 12 min ago');
  assert.equal(formatParkedAge(now - 2 * 3600_000, now), 'Parked 2 hr ago');
  assert.equal(formatParkedAge(now - 3 * 86_400_000, now), 'Parked 3 days ago');
  assert.equal(formatParkedAge(0, now), 'Parked time unknown');

  assert.equal(formatCoordinate(37.123456, -122.54321), '37.12346, -122.54321');

  const links = buildParkedMapLinks({ lat: 37.5, lon: -122.25, parkedAtMs: now });
  assert.ok(links.osmEmbedUrl.startsWith('https://www.openstreetmap.org/export/embed.html?bbox='));
  assert.ok(links.osmEmbedUrl.includes('marker=37.50000%2C-122.25000'));
  assert.ok(links.osmUrl.includes('mlat=37.50000'));
  assert.equal(links.googleUrl, 'https://www.google.com/maps/search/?api=1&query=37.50000,-122.25000');
  assert.ok(links.appleUrl.includes('ll=37.50000,-122.25000'));
  assert.ok(links.geoUrl.startsWith('geo:37.50000,-122.25000?q=37.50000,-122.25000(Parked%20car)'));
});

test('pickFindMyCarCommand prefers telematics flash, then hazard flash pulse', () => {
  const telematics = pickFindMyCarCommand([
    {
      id: 'telematics_remote_door_locks',
      controllable: true,
      options: ['Lock Doors', 'Unlock Doors', 'Flash Hazards & Honk Horn'],
    },
  ]);
  assert.deepEqual(telematics, {
    entity: 'telematics_remote_door_locks',
    command: 'Flash Hazards & Honk Horn',
    label: 'Flash lights',
  });

  const hazards = pickFindMyCarCommand([
    {
      id: 'hazard_lights',
      controllable: true,
      options: [
        'Flash Pulse (Lamps Dark)',
        'Flash Pulse (Lamps Lit)',
        'Turned ON / Active',
        'Turned OFF / Inactive',
      ],
    },
  ]);
  assert.deepEqual(hazards, {
    entity: 'hazard_lights',
    command: 'Flash Pulse (Lamps Lit)',
    label: 'Flash lights',
  });

  // Prefer telematics when both exist.
  assert.equal(
    pickFindMyCarCommand([
      { id: 'hazard_lights', controllable: true, options: ['Flash Pulse (Lamps Lit)'] },
      {
        id: 'telematics_remote_door_locks',
        controllable: true,
        options: ['Flash Hazards & Honk Horn'],
      },
    ])?.entity,
    'telematics_remote_door_locks'
  );

  assert.equal(pickFindMyCarCommand([]), null);
  assert.equal(
    pickFindMyCarCommand([{ id: 'hazard_lights', controllable: false, options: ['Flash Pulse (Lamps Lit)'] }]),
    null
  );
  assert.equal(
    pickFindMyCarCommand([{ id: 'hazard_lights', controllable: true, options: ['Turned ON / Active'] }]),
    null
  );
});

test('isValidPhoneLocationFix validates coordinates, accuracy, and timestamp', () => {
  assert.equal(isValidPhoneLocationFix({ lat: 37.5, lon: -122.1 }), true);
  assert.equal(isValidPhoneLocationFix({ lat: 37.5, lon: -122.1, accuracyM: 12, timestampMs: 1000 }), true);
  assert.equal(isValidPhoneLocationFix({ lat: 91, lon: 0 }), false);
  assert.equal(isValidPhoneLocationFix({ lat: 0, lon: 181 }), false);
  assert.equal(isValidPhoneLocationFix({ lat: 0, lon: 0, accuracyM: -1 }), false);
  assert.equal(isValidPhoneLocationFix({ lat: 0, lon: 0, timestampMs: 0 }), false);
});

test('buildPhoneLocationCommand builds a BLE location op payload', () => {
  const cmd = buildPhoneLocationCommand(7, {
    lat: 37.1234567,
    lon: -122.9876543,
    accuracyM: 12.6,
    timestampMs: 1700000000123,
  });
  assert.deepEqual(cmd, {
    op: 'location',
    id: 7,
    lat: 37.123457,
    lon: -122.987654,
    accuracy: 13,
    timestamp: 1700000000123,
  });
  const noAcc = buildPhoneLocationCommand(8, { lat: 1, lon: 2, timestampMs: 1000 });
  assert.equal('accuracy' in noAcc, false);
});

test('buildPhoneLocationRestPayload builds LAN/MQTT JSON', () => {
  const payload = buildPhoneLocationRestPayload({
    lat: 51.5,
    lon: -0.12,
    accuracyM: 8.2,
    timestampMs: 1700000000000,
  });
  assert.deepEqual(payload, {
    lat: 51.5,
    lon: -0.12,
    accuracy: 8,
    timestamp: 1700000000000,
  });
});

test('shouldPushPhoneLocation throttles by time, movement, and device', () => {
  const base = { lat: 37.5, lon: -122.0, timestampMs: 1000 };
  const now = 10_000_000;
  assert.equal(shouldPushPhoneLocation(null, base, now, 'ble:dev1'), true);
  const prev = { lat: 37.5, lon: -122.0, sentAtMs: now, deviceId: 'ble:dev1' };
  assert.equal(shouldPushPhoneLocation(prev, base, now + 1000, 'ble:dev1'), false);
  assert.equal(
    shouldPushPhoneLocation(prev, { lat: 37.5003, lon: -122.0, timestampMs: 1001 }, now + 1000, 'ble:dev1'),
    false
  );
  assert.equal(
    shouldPushPhoneLocation(prev, { lat: 37.5003, lon: -122.0, timestampMs: 1001 }, now + 6000, 'ble:dev1'),
    true
  );
  assert.equal(shouldPushPhoneLocation(prev, base, now + 6000, 'ble:dev1'), false);
  assert.equal(shouldPushPhoneLocation(prev, base, now + 1000, 'ble:dev1', true), true);
  assert.equal(
    shouldPushPhoneLocation(prev, base, now + PHONE_LOCATION_HEARTBEAT_MS, 'ble:dev1'),
    true
  );
  assert.equal(shouldPushPhoneLocation(prev, base, now + 1000, 'ble:dev2'), true);
  assert.equal(shouldPushPhoneLocation(prev, { lat: 999, lon: 0 }, now + 1000, 'ble:dev1'), false);
});

test('trackParkForLocationPush sends once when the car settles in Park', () => {
  // Gear reaches P before speed settles: hold the request until the car is parked.
  let state = trackParkForLocationPush({ lastGear: 'D', pending: false }, 'P', false);
  assert.equal(state.lastGear, 'P');
  assert.equal(state.pending, true);
  assert.equal(state.shouldPush, false);
  state = trackParkForLocationPush(state, 'P', true);
  assert.equal(state.shouldPush, true);
  assert.equal(state.pending, false);
  // Repeated telemetry while parked does not resend.
  state = trackParkForLocationPush(state, 'P', true);
  assert.equal(state.shouldPush, false);
  // P -> N -> P sends again.
  state = trackParkForLocationPush(state, 'N', true);
  assert.equal(state.shouldPush, false);
  state = trackParkForLocationPush(state, 'P', true);
  assert.equal(state.shouldPush, true);
  // First observation already in P does not count as putting the car in Park.
  state = trackParkForLocationPush({ lastGear: null, pending: false }, 'P', true);
  assert.equal(state.shouldPush, false);
  assert.equal(state.pending, false);
  // Moving between non-Park gears never queues a push.
  state = trackParkForLocationPush({ lastGear: 'N', pending: false }, 'D', false);
  assert.equal(state.pending, false);
});
