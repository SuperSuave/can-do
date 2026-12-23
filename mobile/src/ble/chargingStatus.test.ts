import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChargingNotification,
  buildChargingStatusSnapshot,
  formatChargingDuration,
  parseRemainingMinutes,
  shouldNotifyChargingComplete,
  shouldShowChargingOngoing,
} from './chargingStatus';

test('buildChargingStatusSnapshot parses active DC charging with power, SoC, and time', () => {
  const snap = buildChargingStatusSnapshot({
    cond_charging: 'Charging In Progress',
    ev_charge_type_active: 'DC Fast Charging (CCS / 800V)',
    ev_charging_power: '142.5 kW',
    remaining_charge_time_dc: 'Under 30 Minutes',
    remaining_charge_time_ac: 'Under 1 Hour',
    bms_display_soc: '64.4%',
  });

  assert.equal(snap.charging, true);
  assert.equal(snap.chargeType, 'dc');
  assert.equal(snap.powerKw, 142.5);
  assert.equal(snap.socPercent, 64.4);
  assert.equal(snap.minutesRemaining, 30);
});

test('buildChargingStatusSnapshot uses AC time and slow 120V fallback when power is low', () => {
  const ac = buildChargingStatusSnapshot({
    cond_charging: 'Charging In Progress',
    ev_charge_type_active: 'Standard AC Charging (Level 2)',
    ev_charging_power: '10.8 kW',
    remaining_charge_time_ac: 'Under 1 Hour',
  });
  assert.equal(ac.chargeType, 'ac');
  assert.equal(ac.minutesRemaining, 60);

  const slow = buildChargingStatusSnapshot({
    cond_charging: 'Charging In Progress',
    ev_charge_type_active: 'Standard AC Charging (Level 2)',
    ev_charging_power: '1.4 kW',
    remaining_charge_time_ac: 'Not Charging / Inactive',
    remaining_charge_time_120v: 'Over 2 Hours',
    cond_hv_battery_soc: '58%',
  });
  assert.equal(slow.minutesRemaining, 120);
  assert.equal(slow.socPercent, 58);
});

test('buildChargingStatusSnapshot reports not charging when cond_charging is negative', () => {
  const snap = buildChargingStatusSnapshot({
    cond_charging: 'Not Charging / Disconnected',
    ev_charge_type_active: 'Not Charging / Disconnected',
    ev_charging_power: '0 kW',
    remaining_charge_time_ac: 'Under 1 Hour',
    bms_display_soc: '80%',
  });
  assert.equal(snap.charging, false);
  assert.equal(snap.chargeType, null);
  assert.equal(snap.powerKw, null);
  assert.equal(snap.minutesRemaining, null);
  assert.equal(snap.socPercent, 80);
  assert.equal(shouldShowChargingOngoing(snap), false);
  assert.equal(buildChargingNotification(snap, { vehicleTitle: 'Kia EV6', unitSystem: 'imperial' }), null);
});

test('parseRemainingMinutes handles numeric minutes, words, and negative labels', () => {
  assert.equal(parseRemainingMinutes('45'), 45);
  assert.equal(parseRemainingMinutes('22 min'), 22);
  assert.equal(parseRemainingMinutes('Under 30 Minutes'), 30);
  assert.equal(parseRemainingMinutes('Under 1 Hour'), 60);
  assert.equal(parseRemainingMinutes('Over 2 Hours'), 120);
  assert.equal(parseRemainingMinutes('1.5 hours'), 90);
  assert.equal(parseRemainingMinutes('Not Charging / Inactive'), null);
  assert.equal(parseRemainingMinutes(''), null);
});

test('formatChargingDuration formats minutes and hours compactly', () => {
  assert.equal(formatChargingDuration(22), '22 min');
  assert.equal(formatChargingDuration(60), '1 hr');
  assert.equal(formatChargingDuration(80), '1 hr 20 min');
  assert.equal(formatChargingDuration(0), '');
  assert.equal(formatChargingDuration(Number.NaN), '');
});

test('buildChargingNotification includes SoC, power, and time left', () => {
  const snap = buildChargingStatusSnapshot({
    cond_charging: 'Charging In Progress',
    ev_charge_type_active: 'Standard AC Charging (Level 2)',
    ev_charging_power: '11 kW',
    remaining_charge_time_ac: '22',
    bms_display_soc: '64%',
  });
  const notification = buildChargingNotification(snap, {
    vehicleTitle: 'Kia EV6',
    unitSystem: 'imperial',
  });
  assert.deepEqual(notification, {
    title: 'Charging · 64%',
    body: 'Kia EV6 · +11 kW · 22 min left',
    ongoing: true,
  });

  const noSoc = buildChargingNotification(
    buildChargingStatusSnapshot({
      cond_charging: 'Charging In Progress',
      ev_charge_type_active: 'DC Fast Charging (CCS / 800V)',
    }),
    { vehicleTitle: '', unitSystem: 'metric' }
  );
  assert.deepEqual(noSoc, {
    title: 'Charging',
    body: 'DC fast charger',
    ongoing: true,
  });
});

test('shouldNotifyChargingComplete fires only on the charging -> not charging edge', () => {
  const charging = buildChargingStatusSnapshot({ cond_charging: 'Charging In Progress' });
  const done = buildChargingStatusSnapshot({ cond_charging: 'Not Charging / Disconnected' });

  assert.equal(shouldNotifyChargingComplete(charging, done), true);
  assert.equal(shouldNotifyChargingComplete(done, done), false);
  assert.equal(shouldNotifyChargingComplete(null, done), false);
  assert.equal(shouldNotifyChargingComplete(charging, charging), false);
});
