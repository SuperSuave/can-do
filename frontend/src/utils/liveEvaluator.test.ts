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
