import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateConditionState, isOptionCurrentlyValid } from '../components/automation/liveEvaluator.js';
import { AutomationCondition } from '../types/automation.js';
import { Catalog } from '../types/catalog.js';

const TEST_CATALOG: Catalog = {
  can_do_version: '2026.12.6',
  vehicles: [],
  commands: [
    {
      id: 'drivers_seat_comfort',
      name: 'Driver Seat Comfort',
      category: 'Climate',
      roles: ['condition', 'action'],
      state_can_id: '0x4A2',
      action_can_id: '0x4A2',
      options: [
        { label: 'Off', match: { D5: '0x00' }, payload: { D5: '0x00' } },
        { label: 'Auto Off', match: { D5: '0x10' }, payload: { D5: '0x10' } },
        { label: 'Low Heat', match: { D5: '0x49' }, payload: { D5: '0x49' } },
        { label: 'Medium Heat', match: { D5: '0x4A' }, payload: { D5: '0x4A' } },
        { label: 'High Heat', match: { D5: '0x4B' }, payload: { D5: '0x4B' } }
      ]
    }
  ]
};

test('evaluateConditionState supports shorthand { and }, { or }, and { not } groups', () => {
  const frames = new Map<string, { data: string }>([
    ['0x4A2', { data: '00 00 00 00 49 00 00 00' }],
    ['0x120', { data: '01 00 00 00 00 00 00 00' }]
  ]);

  const andPass: AutomationCondition = {
    id: 'g_and_pass',
    and: [
      { id: 'c1', can_id: '0x4A2', byte: 'D5', value: '0x49' },
      { id: 'c2', can_id: '0x120', byte: 'D1', value: '0x01' }
    ]
  };
  assert.strictEqual(evaluateConditionState(andPass, frames).state, 'valid');

  const andFail: AutomationCondition = {
    id: 'g_and_fail',
    and: [
      { id: 'c3', can_id: '0x4A2', byte: 'D5', value: '0x49' },
      { id: 'c4', can_id: '0x120', byte: 'D1', value: '0x02' }
    ]
  };
  assert.strictEqual(evaluateConditionState(andFail, frames).state, 'invalid');

  const orPass: AutomationCondition = {
    id: 'g_or_pass',
    or: [
      { id: 'c5', can_id: '0x4A2', byte: 'D5', value: '0x4A' },
      { id: 'c6', can_id: '0x120', byte: 'D1', value: '0x01' }
    ]
  };
  assert.strictEqual(evaluateConditionState(orPass, frames).state, 'valid');

  const notSingleObj: AutomationCondition = {
    id: 'g_not_obj',
    not: { id: 'c7', can_id: '0x4A2', byte: 'D5', value: '0x00' }
  };
  assert.strictEqual(evaluateConditionState(notSingleObj, frames).state, 'valid');

  const notArrayFail: AutomationCondition = {
    id: 'g_not_arr',
    not: [{ id: 'c8', can_id: '0x4A2', byte: 'D5', value: '0x49' }]
  };
  assert.strictEqual(evaluateConditionState(notArrayFail, frames).state, 'invalid');
});

test('evaluateConditionState avoids substring false positives like Off matching Auto Off', () => {
  const condOff: AutomationCondition = {
    id: 'c_off',
    type: 'can_state',
    can_id: '0x4A2',
    source_command_id: 'drivers_seat_comfort',
    option_label: 'Off'
  };

  assert.strictEqual(
    evaluateConditionState(condOff, undefined, new Map([['drivers_seat_comfort', 'Off']])).state,
    'valid'
  );
  assert.strictEqual(
    evaluateConditionState(condOff, undefined, new Map([['drivers_seat_comfort', 'Auto Off']])).state,
    'invalid'
  );

  // Parenthetical suffix normalization still matches cleanly
  const condParen: AutomationCondition = {
    id: 'c_paren',
    type: 'can_state',
    can_id: '0x4A2',
    source_command_id: 'drivers_seat_comfort',
    option_label: 'Low Heat (Level 1)'
  };
  assert.strictEqual(
    evaluateConditionState(condParen, undefined, new Map([['drivers_seat_comfort', 'Low Heat']])).state,
    'valid'
  );

  assert.strictEqual(
    isOptionCurrentlyValid(
      TEST_CATALOG.commands[0].options![0],
      '0x4A2',
      undefined,
      'drivers_seat_comfort',
      new Map([['drivers_seat_comfort', 'Auto Off']])
    ),
    false
  );
});

test('evaluateConditionState evaluates multi-select selected_options via entityStates and liveFrames', () => {
  const multiCond: AutomationCondition = {
    id: 'c_multi',
    type: 'can_state',
    can_id: '0x4A2',
    source_command_id: 'drivers_seat_comfort',
    option_label: 'Low Heat, Medium Heat',
    selected_options: ['Low Heat', 'Medium Heat']
  };

  // Via entityStates
  assert.strictEqual(
    evaluateConditionState(multiCond, undefined, new Map([['drivers_seat_comfort', 'Medium Heat']]), undefined, TEST_CATALOG).state,
    'valid'
  );
  assert.strictEqual(
    evaluateConditionState(multiCond, undefined, new Map([['drivers_seat_comfort', 'High Heat']]), undefined, TEST_CATALOG).state,
    'invalid'
  );

  // Via liveFrames only (no entityStates)
  const medFrame = new Map([['0x4A2', { data: '00 00 00 00 4A 00 00 00' }]]);
  const offFrame = new Map([['0x4A2', { data: '00 00 00 00 00 00 00 00' }]]);
  assert.strictEqual(
    evaluateConditionState(multiCond, medFrame, undefined, undefined, TEST_CATALOG).state,
    'valid'
  );
  assert.strictEqual(
    evaluateConditionState(multiCond, offFrame, undefined, undefined, TEST_CATALOG).state,
    'invalid'
  );

  // Negated multi-select (NOT Low Heat and NOT Medium Heat)
  const negatedMulti: AutomationCondition = { ...multiCond, operator: 'not_equal', invert: true };
  assert.strictEqual(
    evaluateConditionState(negatedMulti, medFrame, undefined, undefined, TEST_CATALOG).state,
    'invalid'
  );
  assert.strictEqual(
    evaluateConditionState(negatedMulti, offFrame, undefined, undefined, TEST_CATALOG).state,
    'valid'
  );
});

test('evaluateConditionState respects not_equal and invert on multi-byte match (De Morgan law)', () => {
  const allDoorsClosedNotEqual: AutomationCondition = {
    id: 'c_doors_not',
    type: 'can_state',
    can_id: '0x226',
    match: { D1: '0x00', D2: '0x00' },
    mask: { D1: '0x0F', D2: '0x0F' },
    operator: 'not_equal'
  };

  // Both bytes match 0x00 -> NOT(all match) is FALSE (invalid)
  assert.strictEqual(
    evaluateConditionState(allDoorsClosedNotEqual, new Map([['0x226', { data: '00 00 00 00 00 00 00 00' }]])).state,
    'invalid'
  );

  // Only D1 differs -> NOT(all match) is TRUE (valid)
  assert.strictEqual(
    evaluateConditionState(allDoorsClosedNotEqual, new Map([['0x226', { data: '01 00 00 00 00 00 00 00' }]])).state,
    'valid'
  );

  // Both differ -> TRUE (valid)
  assert.strictEqual(
    evaluateConditionState(allDoorsClosedNotEqual, new Map([['0x226', { data: '01 02 00 00 00 00 00 00' }]])).state,
    'valid'
  );
});

test('evaluateConditionState evaluates hotspot client conditions (ap_client_connected / ap_client_rssi)', () => {
  const wifi = {
    sta_connected: false,
    sta_ssid: '',
    sta_rssi: -70,
    ap_active: true,
    ap_clients: 1,
    ap_stations: [{ mac: 'AA:BB:CC:DD:EE:FF', rssi: -58 }]
  };
  const connected: AutomationCondition = {
    id: 'ap_conn',
    type: 'device_state',
    device_property: 'ap_client_connected',
    target_string: 'aa:bb:cc:dd:ee:ff',
    target_bool: true
  };
  assert.strictEqual(evaluateConditionState(connected, undefined, undefined, undefined, undefined, wifi).state, 'valid');
  // MAC matching ignores separators and case, like the firmware mac_matches()
  assert.strictEqual(
    evaluateConditionState({ ...connected, target_string: 'aabbccddeeff' }, undefined, undefined, undefined, undefined, wifi).state,
    'valid'
  );
  assert.strictEqual(
    evaluateConditionState(
      { ...connected, target_string: '11:22:33:44:55:66' },
      undefined,
      undefined,
      undefined,
      undefined,
      wifi
    ).state,
    'invalid'
  );

  // Without the station list, a MAC-less check still uses the client count
  const noMac: AutomationCondition = {
    id: 'ap_any',
    type: 'device_state',
    device_property: 'ap_client_connected',
    target_bool: true
  };
  assert.strictEqual(
    evaluateConditionState(noMac, undefined, undefined, undefined, undefined, { ...wifi, ap_stations: undefined }).state,
    'valid'
  );
  assert.strictEqual(
    evaluateConditionState(
      { ...noMac, target_bool: false },
      undefined,
      undefined,
      undefined,
      undefined,
      { ...wifi, ap_stations: undefined, ap_clients: 0 }
    ).state,
    'valid'
  );

  const rssiCond: AutomationCondition = {
    id: 'ap_rssi',
    type: 'device_state',
    device_property: 'ap_client_rssi',
    target_string: 'AA:BB:CC:DD:EE:FF',
    operator: 'greater_than',
    target_rssi: -65
  };
  assert.strictEqual(evaluateConditionState(rssiCond, undefined, undefined, undefined, undefined, wifi).state, 'valid');
  assert.strictEqual(
    evaluateConditionState({ ...rssiCond, target_rssi: -50 }, undefined, undefined, undefined, undefined, wifi).state,
    'invalid'
  );
  assert.strictEqual(
    evaluateConditionState(rssiCond, undefined, undefined, undefined, undefined, { ...wifi, ap_stations: undefined }).state,
    'unknown'
  );

  // Without a MAC filter, the firmware checks the first connected station only.
  const multiWifi = {
    ...wifi,
    ap_clients: 2,
    ap_stations: [
      { mac: 'AA:BB:CC:DD:EE:FF', rssi: -70 },
      { mac: '11:22:33:44:55:66', rssi: -50 }
    ]
  };
  const anyRssi: AutomationCondition = {
    id: 'ap_rssi_any',
    type: 'device_state',
    device_property: 'ap_client_rssi',
    operator: 'greater_than',
    target_rssi: -65
  };
  assert.strictEqual(
    evaluateConditionState(anyRssi, undefined, undefined, undefined, undefined, multiWifi).state,
    'invalid'
  );
});

test('evaluateConditionState evaluates time windows in the device timezone, not the browser timezone', () => {
  // UTC+14 and UTC-10 are always exactly 24 hours apart, so their weekdays always differ.
  const weekdayInGmtMinus14 = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Etc/GMT-14',
    weekday: 'short'
  })
    .format(new Date())
    .slice(0, 3)
    .toLowerCase();
  const cond: AutomationCondition = {
    id: 'tz_cond',
    type: 'time_condition',
    days: [weekdayInGmtMinus14],
    start_time: '00:00',
    end_time: '23:59'
  };
  assert.strictEqual(
    evaluateConditionState(cond, undefined, undefined, undefined, undefined, undefined, undefined, 'Etc/GMT-14').state,
    'valid'
  );
  assert.strictEqual(
    evaluateConditionState(cond, undefined, undefined, undefined, undefined, undefined, undefined, 'Etc/GMT+10').state,
    'invalid'
  );
});

test('evaluateConditionState resolves a catalog condition CAN ID from network.state_can_id', () => {
  const catalog: Catalog = {
    can_do_version: 'test',
    vehicles: [],
    commands: [
      {
        id: 'charge_port_door',
        name: 'Charge Port Door',
        category: 'Charging',
        roles: ['condition'],
        network: { state_can_id: '0x3AA', action_can_id: '0x4A2' }
      }
    ]
  };
  const cond: AutomationCondition = {
    id: 'cpd',
    type: 'can_state',
    source_command_id: 'charge_port_door',
    byte: 'D5',
    value: '0x52'
  };
  const res = evaluateConditionState(
    cond,
    new Map([['0x3AA', { data: '00 00 00 00 52 00 00 00' }]]),
    undefined,
    undefined,
    catalog
  );
  assert.strictEqual(res.state, 'valid');
});
