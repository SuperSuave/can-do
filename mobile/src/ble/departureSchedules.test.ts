import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDepartureCommands,
  createDepartureSchedule,
  filterSchedulesForDevice,
  findDueSchedules,
  formatScheduleDays,
  formatScheduleTime,
  getNextScheduleRun,
  sanitizeDepartureSchedules,
  type DepartureSchedule,
} from './departureSchedules';

test('createDepartureSchedule and sanitizeDepartureSchedules normalize fields safely', () => {
  const created = createDepartureSchedule({ label: 'Morning', time: '06:45', tempC: 23.5 });
  assert.equal(created.label, 'Morning');
  assert.equal(created.time, '06:45');
  assert.equal(created.tempC, 23.5);
  assert.deepEqual(created.days, [1, 2, 3, 4, 5]);
  assert.equal(created.enabled, true);

  const cleaned = sanitizeDepartureSchedules([
    {
      id: 'a',
      label: '  Work  ',
      enabled: false,
      days: [5, 1, 1, 9, -1, '3'],
      time: '25:99',
      tempC: 99,
      durationMinutes: 99,
      chargeTarget: 85,
      frontDefrost: 1,
      steeringHeat: 'yes',
    },
    { id: 'a', time: '8:00' },
    null,
    'bad',
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].label, 'Work');
  assert.equal(cleaned[0].enabled, false);
  assert.deepEqual(cleaned[0].days, [1, 3, 5]);
  assert.equal(cleaned[0].time, '07:30');
  assert.equal(cleaned[0].tempC, 32);
  assert.equal(cleaned[0].durationMinutes, 15);
  assert.equal(cleaned[0].chargeTarget, null);
  assert.equal(cleaned[0].frontDefrost, true);
  assert.equal(cleaned[0].steeringHeat, true);
  assert.equal(cleaned[1].days.length, 5);
  assert.equal(cleaned[1].time, '07:30');
  assert.notEqual(cleaned[0].id, cleaned[1].id);
  assert.deepEqual(sanitizeDepartureSchedules('not an array'), []);
});

test('getNextScheduleRun matches weekdays and rolls over to next week', () => {
  // 2026-12-22 is a Tuesday (local time).
  const tuesdayMorning = new Date(2026, 11, 22, 6, 0, 0).getTime();
  const weekdays = createDepartureSchedule({
    id: 'wk',
    days: [1, 2, 3, 4, 5],
    time: '07:30',
    enabled: true,
  });
  const next = getNextScheduleRun(weekdays, tuesdayMorning);
  assert.equal(next, new Date(2026, 11, 22, 7, 30, 0).getTime());

  // After Tuesday 07:30, the next run is Wednesday 07:30.
  const tuesdayLater = new Date(2026, 11, 22, 8, 0, 0).getTime();
  assert.equal(getNextScheduleRun(weekdays, tuesdayLater), new Date(2026, 11, 23, 7, 30, 0).getTime());

  // Friday after the scheduled time rolls to Monday.
  const fridayLater = new Date(2026, 11, 25, 9, 0, 0).getTime();
  assert.equal(getNextScheduleRun(weekdays, fridayLater), new Date(2026, 11, 28, 7, 30, 0).getTime());

  const weekendOnly = createDepartureSchedule({ days: [0, 6], time: '09:00' });
  assert.equal(
    getNextScheduleRun(weekendOnly, tuesdayMorning),
    new Date(2026, 11, 26, 9, 0, 0).getTime()
  );

  assert.equal(getNextScheduleRun({ ...weekdays, enabled: false }, tuesdayMorning), null);
  assert.equal(getNextScheduleRun({ ...weekdays, days: [] }, tuesdayMorning), null);
});

test('findDueSchedules finds one due occurrence, honors grace window and lastRuns', () => {
  const schedule: DepartureSchedule = createDepartureSchedule({
    id: 's1',
    days: [2],
    time: '07:30',
  });
  const runAt = new Date(2026, 11, 22, 7, 30, 0).getTime(); // Tuesday
  const key = `s1|${runAt}`;

  // Due 2 minutes after the scheduled time.
  const due = findDueSchedules([schedule], runAt + 2 * 60_000, {});
  assert.equal(due.length, 1);
  assert.equal(due[0].occurrenceKey, key);
  assert.equal(due[0].runAtMs, runAt);

  // Already fired for this occurrence.
  assert.equal(findDueSchedules([schedule], runAt + 2 * 60_000, { s1: key }).length, 0);

  // Too early.
  assert.equal(findDueSchedules([schedule], runAt - 1_000, {}).length, 0);

  // Outside the grace window.
  assert.equal(findDueSchedules([schedule], runAt + 6 * 60_000, {}).length, 0);

  // Disabled schedules are skipped.
  assert.equal(findDueSchedules([{ ...schedule, enabled: false }], runAt, {}).length, 0);

  // Midnight rollover: schedule at 23:58 on Monday, checked Tuesday 00:01.
  const late: DepartureSchedule = createDepartureSchedule({ id: 'late', days: [1], time: '23:58' });
  const lateRun = new Date(2026, 11, 21, 23, 58, 0).getTime(); // Monday
  const afterMidnight = new Date(2026, 11, 22, 0, 1, 0).getTime(); // Tuesday
  const lateDue = findDueSchedules([late], afterMidnight, {});
  assert.equal(lateDue.length, 1);
  assert.equal(lateDue[0].occurrenceKey, `late|${lateRun}`);
});

test('buildDepartureCommands builds climate, charge target, and seat heat commands', () => {
  const schedule = createDepartureSchedule({
    label: 'Work',
    tempC: 23.5,
    frontDefrost: true,
    rearDefrost: false,
    steeringHeat: true,
    durationMinutes: 20,
    driverSeatHeat: true,
    chargeTarget: 80,
  });
  const commands = buildDepartureCommands(schedule);
  assert.equal(commands.length, 3);
  assert.deepEqual(commands[0], {
    entity: 'ac_charging_limit',
    command: '80%',
    label: 'Charge limit 80%',
  });
  assert.equal(commands[1].entity, 'remote_climate_tmu');
  assert.equal(commands[1].label, 'Departure climate: Work');
  assert.deepEqual(JSON.parse(commands[1].command), {
    action: 'start',
    temp: 23.5,
    defrost: true,
    rear_defrost: false,
    steering_heat: true,
    duration: 1200,
  });
  assert.deepEqual(commands[2], {
    entity: 'drivers_seat_comfort',
    command: 'High Heat',
    label: 'Driver seat heat',
  });

  const minimal = buildDepartureCommands(
    createDepartureSchedule({ chargeTarget: null, driverSeatHeat: false })
  );
  assert.equal(minimal.length, 1);
  assert.equal(minimal[0].entity, 'remote_climate_tmu');
});

test('formatScheduleDays and formatScheduleTime produce readable labels', () => {
  assert.equal(formatScheduleDays([1, 2, 3, 4, 5]), 'Weekdays');
  assert.equal(formatScheduleDays([0, 6]), 'Weekends');
  assert.equal(formatScheduleDays([0, 1, 2, 3, 4, 5, 6]), 'Every day');
  assert.equal(formatScheduleDays([1, 3, 5]), 'Mon, Wed, Fri');
  assert.equal(formatScheduleDays([]), 'No days');

  assert.equal(formatScheduleTime('07:30', 'imperial'), '7:30 AM');
  assert.equal(formatScheduleTime('00:05', 'imperial'), '12:05 AM');
  assert.equal(formatScheduleTime('19:05', 'imperial'), '7:05 PM');
  assert.equal(formatScheduleTime('07:30', 'metric'), '07:30');
  assert.equal(formatScheduleTime('bad'), 'bad');
});

test('schedules keep their deviceId and filter per car', () => {
  const carA = createDepartureSchedule({ label: 'A', deviceId: 'car-a' });
  const carB = createDepartureSchedule({ label: 'B', deviceId: 'car-b' });
  const legacy = createDepartureSchedule({ label: 'Legacy' });
  const cleaned = sanitizeDepartureSchedules([carA, carB, { ...legacy, deviceId: '  ' }]);
  assert.equal(cleaned[0].deviceId, 'car-a');
  assert.equal(cleaned[1].deviceId, 'car-b');
  assert.equal(cleaned[2].deviceId, undefined);

  const forA = filterSchedulesForDevice(cleaned, 'car-a');
  assert.deepEqual(forA.map((s) => s.label), ['A', 'Legacy']);
  const forB = filterSchedulesForDevice(cleaned, 'car-b');
  assert.deepEqual(forB.map((s) => s.label), ['B', 'Legacy']);
  assert.equal(filterSchedulesForDevice(cleaned, undefined).length, 3);
});
