import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  QUICK_ACCESS_STATE_ENTITIES,
  buildQuickAccessSnapshot,
  parseClimateActive,
  parsePreconditioningActive,
  parseQuickActionDeepLink,
  resolveQuickActionCommand,
} from './quickAccess';

test('parseClimateActive and parsePreconditioningActive classify catalog state strings', () => {
  assert.equal(parseClimateActive('Remote Climate Active'), true);
  assert.equal(parseClimateActive('Remote Climate Off'), false);
  assert.equal(parseClimateActive(''), false);

  assert.equal(parsePreconditioningActive('Preconditioning Active / Heating Running'), true);
  assert.equal(parsePreconditioningActive('Preconditioning Starting / Handshake'), true);
  assert.equal(parsePreconditioningActive('Preconditioning Off / Idle'), false);
  assert.equal(parsePreconditioningActive('', 'Persistent'), true);
  assert.equal(parsePreconditioningActive('', 'Cancel / Off'), false);
});

test('buildQuickAccessSnapshot normalizes states, SoC fallback, and climate settings', () => {
  const snap1 = buildQuickAccessSnapshot({
    deviceInfo: { id: 'cando_ev6', vbat: 12.7 },
    bleDeviceId: 'AA:BB:CC:DD:EE:FF',
    vehicleTitle: 'Kia EV6',
    entityStates: {
      door_locks: 'Locked / Lock',
      remote_climate_state: 'Remote Climate Active',
      battery_preconditioning_state: 'Preconditioning Active / Heating Running',
      bms_display_soc: '78.6%',
    },
    unitSystem: 'imperial',
    climateSettings: {
      tempC: 23.5,
      frontDefrost: true,
      rearDefrost: false,
      steeringHeat: true,
      durationMinutes: 20,
    },
    nowMs: 1700000000000,
  });

  assert.equal(snap1.deviceId, 'cando_ev6');
  assert.equal(snap1.socText, '79%');
  assert.equal(snap1.doorLockState, 'locked');
  assert.equal(snap1.climateActive, true);
  assert.equal(snap1.preconActive, true);
  assert.equal(snap1.climateSettings.tempC, 23.5);
  assert.equal(snap1.climateSettings.durationMinutes, 20);

  // Fallback to cond_hv_battery_soc when bms_display_soc is absent
  const snap2 = buildQuickAccessSnapshot({
    deviceInfo: { id: 'cando_ev6', vbat: 12.5 },
    bleDeviceId: 'AA:BB:CC:DD:EE:FF',
    vehicleTitle: 'Kia EV6',
    entityStates: {
      door_locks: 'Unlocked / Unlock',
      remote_climate_state: 'Remote Climate Off',
      battery_preconditioning_state: 'Preconditioning Off / Idle',
      cond_hv_battery_soc: '64%',
    },
    unitSystem: 'metric',
    nowMs: 1700000000000,
  });

  assert.equal(snap2.socText, '64%');
  assert.equal(snap2.doorLockState, 'unlocked');
  assert.equal(snap2.climateActive, false);
  assert.equal(snap2.preconActive, false);
});

test('resolveQuickActionCommand maps all quick actions to verified firmware payloads', () => {
  const baseSnap = buildQuickAccessSnapshot({
    deviceInfo: { id: 'cando_ev6', vbat: 12.7 },
    bleDeviceId: 'AA:BB:CC:DD:EE:FF',
    vehicleTitle: 'Kia EV6',
    entityStates: {
      door_locks: 'Locked / Lock',
      remote_climate_state: 'Remote Climate Off',
      battery_preconditioning_state: 'Preconditioning Off / Idle',
    },
    unitSystem: 'imperial',
    climateSettings: {
      tempC: 22.5,
      frontDefrost: true,
      rearDefrost: false,
      steeringHeat: true,
      durationMinutes: 15,
    },
  });

  assert.equal(resolveQuickActionCommand('sync_state', baseSnap), null);
  assert.deepEqual(resolveQuickActionCommand('lock', baseSnap), {
    entity: 'door_locks',
    command: 'lock',
    resolvedAction: 'lock',
  });
  assert.deepEqual(resolveQuickActionCommand('unlock', baseSnap), {
    entity: 'door_locks',
    command: 'unlock',
    resolvedAction: 'unlock',
  });
  // Locked -> toggle_lock resolves to unlock
  assert.deepEqual(resolveQuickActionCommand('toggle_lock', baseSnap), {
    entity: 'door_locks',
    command: 'unlock',
    resolvedAction: 'unlock',
  });

  // Climate off -> toggle_climate resolves to climate_start with custom JSON
  const climateStart = resolveQuickActionCommand('toggle_climate', baseSnap);
  assert.ok(climateStart);
  assert.equal(climateStart.entity, 'remote_climate_tmu');
  assert.equal(climateStart.resolvedAction, 'climate_start');
  assert.deepEqual(JSON.parse(climateStart.command), {
    action: 'start',
    temp: 22.5,
    defrost: true,
    rear_defrost: false,
    steering_heat: true,
    duration: 900,
  });

  // Climate on -> toggle_climate resolves to climate_stop
  const climateStop = resolveQuickActionCommand('toggle_climate', { ...baseSnap, climateActive: true });
  assert.ok(climateStop);
  assert.equal(climateStop.entity, 'remote_climate_tmu');
  assert.equal(climateStop.resolvedAction, 'climate_stop');
  assert.deepEqual(JSON.parse(climateStop.command), { action: 'stop' });

  // Preconditioning off -> toggle_precon resolves to precon_start
  const preconStart = resolveQuickActionCommand('toggle_precon', baseSnap);
  assert.ok(preconStart);
  assert.equal(preconStart.entity, 'battery_preconditioning');
  assert.equal(preconStart.resolvedAction, 'precon_start');
  assert.deepEqual(JSON.parse(preconStart.command), { mode: 'persistent', action: 'start' });

  // Preconditioning on -> toggle_precon resolves to precon_stop
  const preconStop = resolveQuickActionCommand('toggle_precon', { ...baseSnap, preconActive: true });
  assert.ok(preconStop);
  assert.equal(preconStop.entity, 'battery_preconditioning');
  assert.equal(preconStop.resolvedAction, 'precon_stop');
  assert.deepEqual(JSON.parse(preconStop.command), { mode: 'cancel', action: 'stop' });

  // Android Auto Comfort Warmers preset toggle
  assert.deepEqual(resolveQuickActionCommand('comfort_warmers', baseSnap), {
    entity: 'comfort_profile_seats_wheel',
    command: 'Driver Seat Level 2 + Heated Wheel On',
    resolvedAction: 'comfort_warmers',
  });
  assert.deepEqual(resolveQuickActionCommand('comfort_warmers', { ...baseSnap, comfortActive: true }), {
    entity: 'comfort_profile_seats_wheel',
    command: 'All Warmers Off',
    resolvedAction: 'comfort_warmers',
  });
});

test('parseQuickActionDeepLink validates scheme, host, and action allowlist', () => {
  assert.equal(parseQuickActionDeepLink('io.cando.companion://quick-action?action=lock'), 'lock');
  assert.equal(parseQuickActionDeepLink('io.cando.companion://quick-action?action=toggle_climate'), 'toggle_climate');
  assert.equal(parseQuickActionDeepLink('io.cando.companion://quick-action?action=sync_state'), 'sync_state');
  assert.equal(parseQuickActionDeepLink('io.cando.companion://quick-action?action=invalid_cmd'), null);
  assert.equal(parseQuickActionDeepLink('https://example.com/quick-action?action=lock'), null);
  assert.equal(parseQuickActionDeepLink('not-a-url'), null);
});

test('All Quick Access entity IDs exist in canonical catalog/can_do_catalog.json', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const catalogPath = path.resolve(here, '../../../catalog/can_do_catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as {
    commands?: Array<{ id?: string }>;
  };
  const catalogIds = new Set((catalog.commands ?? []).map((c) => c.id).filter(Boolean));

  const requiredEntities = [
    ...QUICK_ACCESS_STATE_ENTITIES,
    'remote_climate_tmu',
  ];
  for (const id of requiredEntities) {
    assert.ok(catalogIds.has(id), `Expected canonical catalog to contain entity '${id}'`);
  }
});
