import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_SETTINGS_ITEMS,
  SETTINGS_NAV_GROUPS,
  normalizeSavedSettingsSection,
} from './settingsNav';

test('Companion App is a dedicated section under Connectivity', () => {
  const connectivity = SETTINGS_NAV_GROUPS.find(g => g.id === 'connectivity');
  assert.ok(connectivity, 'Connectivity nav group exists');
  const ids = connectivity.items.map(i => i.id);
  assert.deepEqual(ids, ['wifi', 'mqtt', 'companion', 'bluetooth']);

  const companion = connectivity.items.find(i => i.id === 'companion');
  assert.equal(companion?.label, 'Companion App');
});

test('normalizeSavedSettingsSection preserves companion, bluetooth, and legacy aliases', () => {
  assert.equal(normalizeSavedSettingsSection('companion'), 'companion');
  assert.equal(normalizeSavedSettingsSection('bluetooth'), 'bluetooth');
  assert.equal(normalizeSavedSettingsSection('automations'), 'overview');
  assert.equal(normalizeSavedSettingsSection('ota'), 'updates');
  assert.equal(normalizeSavedSettingsSection('unknown-tab'), 'overview');
  assert.equal(normalizeSavedSettingsSection(null), 'overview');
});

test('ALL_SETTINGS_ITEMS contains unique section IDs including companion', () => {
  const ids = ALL_SETTINGS_ITEMS.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('companion'));
});
