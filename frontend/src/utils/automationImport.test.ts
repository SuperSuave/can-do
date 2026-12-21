import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeImportedCondition, sanitizeImportedAction, sanitizeImportedTrigger, normalizeImportedRule } from './automationImport.js';
import { DEFAULT_CATALOG } from '../data/defaultCatalog.js';

test('sanitizeImportedCondition keeps numeric voltage values and formats CAN byte values', () => {
  const voltage = sanitizeImportedCondition({
    id: 'c_volt',
    type: 'voltage',
    voltage_dir: 'above',
    voltage_val: '12',
    value: '12'
  });
  assert.strictEqual(voltage.value, '12');

  const can = sanitizeImportedCondition({
    id: 'c_can',
    type: 'can_state',
    can_id: '4a2',
    value: 'ff',
    mask: 'f0'
  });
  assert.strictEqual(can.value, '0xFF');
  assert.strictEqual(can.mask, '0xF0');
  assert.strictEqual(can.can_id, '0x4A2');
});

test('normalizeImportedRule preserves voltage thresholds and trigger_window_ms', () => {
  const raw = {
    id: 'import_window',
    name: 'Import Window',
    exec_mode: 'one_shot',
    trigger_mode: 'sequence',
    trigger_window_ms: 8000,
    cooldown_ms: 500,
    triggers: [{ id: 't1', source: 'ble', type: 'ble_button', ble_button: 'volume_up' }],
    conditions: [{ id: 'c1', type: 'voltage', voltage_dir: 'above', voltage_val: '12.1', value: '12.1' }],
    actions: [{ id: 'a1', type: 'delay', delay_ms: 100 }]
  };

  const rule = normalizeImportedRule(raw, 0, DEFAULT_CATALOG);
  assert.strictEqual(rule.trigger_window_ms, 8000);
  assert.strictEqual(rule.trigger_mode, 'sequence');
  const voltageCond = rule.conditions[0];
  assert.strictEqual(voltageCond.type, 'voltage');
  assert.strictEqual(String(voltageCond.value ?? voltageCond.voltage_val), '12.1');

  const clamped = normalizeImportedRule({ ...raw, trigger_window_ms: 100 }, 1, DEFAULT_CATALOG);
  assert.strictEqual(clamped.trigger_window_ms, 500);

  const missing = normalizeImportedRule({ ...raw, trigger_window_ms: undefined }, 2, DEFAULT_CATALOG);
  assert.strictEqual(missing.trigger_window_ms, undefined);
});

test('sanitizeImportedAction formats a single-object if condition', () => {
  const act = sanitizeImportedAction({
    id: 'a_if',
    type: 'if_then',
    if: { id: 'c_if', type: 'can_state', can_id: '4a2', value: 'ff', mask: 'f0' },
    then: []
  });
  const cond = (act as any).if;
  assert.strictEqual(cond.can_id, '0x4A2');
  assert.strictEqual(cond.value, '0xFF');
  assert.strictEqual(cond.mask, '0xF0');
});

test('sanitizeImportedTrigger formats CAN byte values but leaves non-CAN trigger values alone', () => {
  const canTrig = sanitizeImportedTrigger({
    id: 't_can',
    source: 'can',
    type: 'byte_transition',
    value: 'ff',
    evaluate: { byte: 'D1', operator: 'equal', value: '0a', mask: 'f0' }
  });
  assert.strictEqual(canTrig.value, '0xFF');
  assert.strictEqual(canTrig.evaluate?.value, '0x0A');
  assert.strictEqual(canTrig.evaluate?.mask, '0xF0');

  const bleTrig = sanitizeImportedTrigger({
    id: 't_ble',
    source: 'ble',
    type: 'ble_button',
    ble_button: 'volume_up',
    value: 'press'
  });
  assert.strictEqual(bleTrig.value, 'press');
});
