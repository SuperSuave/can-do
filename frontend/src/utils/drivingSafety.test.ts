import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  drivingSafetyLabel,
  getDrivingBlockReason,
  isDrivingUnsafe,
  WALKING_SPEED_KPH,
} from './drivingSafety';

describe('drivingSafety', () => {
  it('treats Drive, Reverse, and walking speed or faster as unsafe', () => {
    assert.equal(isDrivingUnsafe({ gear: 'P', speedKph: 0 }), false);
    assert.equal(isDrivingUnsafe({ gear: 'N', speedKph: 0 }), false);
    assert.equal(isDrivingUnsafe({ gear: 'D', speedKph: 0 }), true);
    assert.equal(isDrivingUnsafe({ gear: 'R', speedKph: 0 }), true);
    assert.equal(isDrivingUnsafe({ gear: 'P', speedKph: WALKING_SPEED_KPH }), true);
    assert.equal(isDrivingUnsafe({ gear: 'P', speedKph: 3 }), false);
    assert.equal(drivingSafetyLabel({ gear: 'P', speedKph: 0 }), null);
    assert.ok(drivingSafetyLabel({ gear: 'D', speedKph: 20 })?.includes('Driving'));
  });

  it('blocks unlocking and opening commands while moving', () => {
    const driving = { gear: 'D', speedKph: 30 };
    assert.equal(getDrivingBlockReason('door_locks', 'unlock', driving), 'Unlock is disabled while driving');
    assert.equal(getDrivingBlockReason('door_locks', 'lock', driving), null);
    assert.equal(getDrivingBlockReason('telematics_remote_door_locks', 'Unlock Doors', driving), 'Unlock is disabled while driving');
    assert.equal(getDrivingBlockReason('telematics_remote_door_locks', 'Flash Hazards & Honk Horn', driving), null);

    assert.equal(getDrivingBlockReason('front_windows', 'Slightly Open', driving), 'Windows cannot open while driving');
    assert.equal(getDrivingBlockReason('front_windows', 'Closed', driving), null);
    assert.equal(getDrivingBlockReason('driver_window', 'Half Open', driving), 'Windows cannot open while driving');
    assert.equal(getDrivingBlockReason('passenger_window', 'Full Open', driving), 'Windows cannot open while driving');
    assert.equal(getDrivingBlockReason('passenger_window', 'Closed', driving), null);

    assert.equal(getDrivingBlockReason('sunroof', 'Tilt Open', driving), 'Sunroof cannot open while driving');
    assert.equal(getDrivingBlockReason('sunroof', 'Open (Slide)', driving), 'Sunroof cannot open while driving');
    assert.equal(getDrivingBlockReason('sunroof', 'Closed', driving), null);
    assert.equal(getDrivingBlockReason('sunroof_blind', 'Open', driving), null);

    assert.equal(getDrivingBlockReason('trunk', 'Opened / Open', driving), 'Liftgate is disabled while driving');
    assert.equal(getDrivingBlockReason('trunk', 'Closed / Shut', driving), 'Liftgate is disabled while driving');
    assert.equal(getDrivingBlockReason('hood', 'Opened / Open', driving), 'Hood cannot open while driving');
    assert.equal(getDrivingBlockReason('hood', 'Closed / Shut', driving), null);

    assert.equal(getDrivingBlockReason('charge_port_door', 'Opened / Open', driving), 'Charge port cannot open while driving');
    assert.equal(getDrivingBlockReason('charge_port_door', 'Closed / Shut', driving), null);

    assert.equal(
      getDrivingBlockReason('remote_climate_tmu', JSON.stringify({ action: 'start', temp: 22 }), driving),
      'Remote climate cannot start while driving'
    );
    assert.equal(getDrivingBlockReason('remote_climate_tmu', JSON.stringify({ action: 'stop' }), driving), null);

    assert.equal(
      getDrivingBlockReason('remote_charging_tmu', 'Start Charging', driving),
      'Charging cannot start while driving'
    );
    assert.equal(getDrivingBlockReason('remote_charging_tmu', 'Stop Charging', driving), null);

    // Unrelated controls stay allowed
    assert.equal(getDrivingBlockReason('hazard_lights', 'Turned ON / Active', driving), null);
    assert.equal(getDrivingBlockReason('climate_driver_temp', '72°F', driving), null);
  });

  it('allows everything when parked and stopped', () => {
    const parked = { gear: 'P', speedKph: 0 };
    assert.equal(getDrivingBlockReason('door_locks', 'unlock', parked), null);
    assert.equal(getDrivingBlockReason('trunk', 'Opened / Open', parked), null);
    assert.equal(getDrivingBlockReason('front_windows', 'Full Open', parked), null);
    assert.equal(getDrivingBlockReason('remote_climate_tmu', JSON.stringify({ action: 'start' }), parked), null);
    assert.equal(getDrivingBlockReason('remote_charging_tmu', 'Start Charging', parked), null);
    assert.equal(getDrivingBlockReason('charge_port_door', 'Opened / Open', parked), null);
  });
});
