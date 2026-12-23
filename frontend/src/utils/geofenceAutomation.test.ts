import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileAutomationRule,
  convertConditionToTrigger,
  convertTriggerToCondition,
  decompileAutomationRule,
} from './automationConverters';
import { evaluateConditionState } from '../components/automation/liveEvaluator';
import type { AutomationRule } from '../types/automation';

test('location trigger and condition round-trip through compile and decompile', () => {
  const rule = {
    id: 'r1',
    name: 'Arrive home',
    triggers: [
      {
        id: 't1',
        source: 'location',
        type: 'location',
        location_event: 'enter',
        lat: 37.5,
        lon: -122.1,
        radius_m: 200,
      },
    ],
    conditions: [
      {
        id: 'c1',
        type: 'location',
        target_bool: false,
        lat: 37.5,
        lon: -122.1,
        radius_m: 250,
      },
    ],
    actions: [],
  } as unknown as AutomationRule;

  const compiled = compileAutomationRule(rule);
  assert.equal(compiled.triggers[0].type, 'location');
  assert.equal(compiled.triggers[0].source, 'location');
  assert.equal(compiled.triggers[0].location_event, 'enter');
  assert.equal(compiled.triggers[0].radius_m, 200);
  assert.equal(compiled.triggers[0].lat, 37.5);
  assert.equal(compiled.conditions[0].type, 'location');
  assert.equal(compiled.conditions[0].target_bool, false);
  assert.equal(compiled.conditions[0].radius_m, 250);

  const back = decompileAutomationRule(compiled);
  assert.equal(back.triggers[0].source, 'location');
  assert.equal(back.triggers[0].location_event, 'enter');
  assert.equal(back.triggers[0].lat, 37.5);
  assert.equal(back.triggers[0].lon, -122.1);
  assert.equal(back.triggers[0].radius_m, 200);
  assert.equal(back.conditions?.[0].type, 'location');
  assert.equal(back.conditions?.[0].target_bool, false);
  assert.equal(back.conditions?.[0].radius_m, 250);
});

test('location trigger and condition convert to each other', () => {
  const cond = convertTriggerToCondition({
    id: 't1',
    source: 'location',
    type: 'location',
    location_event: 'exit',
    lat: 1,
    lon: 2,
    radius_m: 75,
  });
  assert.equal(cond.type, 'location');
  assert.equal(cond.target_bool, false);
  assert.equal(cond.lat, 1);
  assert.equal(cond.lon, 2);
  assert.equal(cond.radius_m, 75);

  const trig = convertConditionToTrigger({
    id: 'c1',
    type: 'location',
    target_bool: true,
    lat: 3,
    lon: 4,
    radius_m: 80,
  });
  assert.equal(trig.type, 'location');
  assert.equal(trig.source, 'location');
  assert.equal(trig.location_event, 'enter');
  assert.equal(trig.lat, 3);
  assert.equal(trig.lon, 4);
  assert.equal(trig.radius_m, 80);
});

test('location condition evaluates inside, outside, and missing phone location', () => {
  const frames = new Map<string, { data: string }>();
  const cond = { id: 'c1', type: 'location' as const, target_bool: true, lat: 37.5, lon: -122.0, radius_m: 150 };
  const insideStates = new Map([
    ['phone_latitude', '37.5005'],
    ['phone_longitude', '-122.0'],
  ]);
  const outsideStates = new Map([
    ['phone_latitude', '37.60'],
    ['phone_longitude', '-122.0'],
  ]);
  assert.equal(evaluateConditionState(cond, frames, insideStates).state, 'valid');
  assert.equal(evaluateConditionState(cond, frames, outsideStates).state, 'invalid');
  assert.equal(evaluateConditionState({ ...cond, target_bool: false }, frames, outsideStates).state, 'valid');
  assert.equal(evaluateConditionState({ ...cond, target_bool: false }, frames, new Map()).state, 'invalid');
});
