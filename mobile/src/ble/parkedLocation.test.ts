import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildParkedMapLinks,
  formatCoordinate,
  formatParkedAge,
  isValidParkedLocation,
  isVehicleMovingForLocation,
  isVehicleParkedForLocation,
  parseGearState,
  parseSpeedKph,
  pickFindMyCarCommand,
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
