import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_ACTIVITY_ENTRIES,
  appendActivityEntry,
  createActivityEntry,
  getConfirmationTarget,
  isCommandConfirmed,
  sanitizeActivityLog,
  updateActivityEntry,
} from './activityLog';
import {
  SNAPSHOT_CORE_ENTITY_IDS,
  buildLastKnownSnapshot,
  pickSnapshotStates,
  sanitizeLastKnownSnapshot,
  summarizeSnapshot,
} from './snapshots';

test('activity log entries are capped, updatable, and sanitized', () => {
  let entries = [] as ReturnType<typeof appendActivityEntry>;
  for (let i = 0; i < MAX_ACTIVITY_ENTRIES + 5; i++) {
    entries = appendActivityEntry(
      entries,
      createActivityEntry({
        id: `id_${i}`,
        atMs: 1_700_000_000_000 + i,
        label: 'Lock doors',
        entity: 'door_locks',
        command: 'Lock',
        source: 'phone',
      })
    );
  }
  assert.equal(entries.length, MAX_ACTIVITY_ENTRIES);
  assert.equal(entries[0].id, `id_${MAX_ACTIVITY_ENTRIES + 4}`);
  assert.equal(entries[0].status, 'sending');

  const updated = updateActivityEntry(entries, 'id_10', {
    status: 'confirmed',
    doneAtMs: 1_700_000_010_000,
    detail: 'Car state confirmed',
  });
  assert.equal(updated.find((e) => e.id === 'id_10')?.status, 'confirmed');
  assert.equal(updated.find((e) => e.id === 'id_10')?.detail, 'Car state confirmed');
  assert.equal(updated.length, MAX_ACTIVITY_ENTRIES);

  const sanitized = sanitizeActivityLog([
    { id: 'a', atMs: 10, label: 'L', entity: 'e', command: 'c', source: 'widget', status: 'confirmed' },
    { id: 'b', atMs: 20, label: 'Bad', entity: 'e', command: 'c', source: 'nope', status: 'nope' },
    { id: 123, atMs: 30, label: 'Invalid', entity: 'e', command: 'c' },
    null,
  ]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].source, 'widget');
  assert.equal(sanitized[1].source, 'phone');
  assert.equal(sanitized[1].status, 'acked');
  assert.deepEqual(sanitizeActivityLog('not-array'), []);
});

test('command confirmation maps common entities to expected car state', () => {
  assert.equal(getConfirmationTarget('door_locks').stateEntity, 'door_locks');
  assert.equal(getConfirmationTarget('remote_climate_tmu').stateEntity, 'remote_climate_state');
  assert.equal(getConfirmationTarget('remote_charging_tmu').stateEntity, 'cond_charging');
  assert.equal(getConfirmationTarget('charge_port_door').stateEntity, 'charge_port_door');

  // Door locks: "Unlocked / Unlock" must not match a lock command.
  assert.equal(isCommandConfirmed('door_locks', 'Lock', undefined, 'Locked / Lock'), true);
  assert.equal(isCommandConfirmed('door_locks', 'Lock', undefined, 'Unlocked / Unlock'), false);
  assert.equal(isCommandConfirmed('door_locks', 'Unlock', undefined, 'Unlocked / Unlock'), true);
  assert.equal(isCommandConfirmed('door_locks', 'Unlock', undefined, 'Locked / Lock'), false);

  // Remote climate start/stop payloads.
  const startPayload = JSON.stringify({ action: 'start', temp_c: 22 });
  const stopPayload = JSON.stringify({ action: 'stop' });
  assert.equal(isCommandConfirmed('remote_climate_tmu', startPayload, undefined, 'Remote Climate Active'), true);
  assert.equal(isCommandConfirmed('remote_climate_tmu', startPayload, undefined, 'Remote Climate Off'), false);
  assert.equal(isCommandConfirmed('remote_climate_tmu', stopPayload, undefined, 'Remote Climate Off'), true);
  assert.equal(isCommandConfirmed('remote_climate_tmu', stopPayload, undefined, 'Remote Climate Active'), false);

  // Remote charging confirms from cond_charging, not the command entity itself.
  assert.equal(isCommandConfirmed('remote_charging_tmu', 'Start Charging', undefined, 'Charging In Progress'), true);
  assert.equal(isCommandConfirmed('remote_charging_tmu', 'Start Charging', undefined, 'Not Charging / Disconnected'), false);
  assert.equal(isCommandConfirmed('remote_charging_tmu', 'Stop Charging', undefined, 'Not Charging / Disconnected'), true);
  assert.equal(isCommandConfirmed('remote_charging_tmu', 'Stop Charging', undefined, 'Charging In Progress'), false);

  // Windows: closing command expects closed state; opening expects open state.
  assert.equal(isCommandConfirmed('front_windows', 'Closed', undefined, 'Closed'), true);
  assert.equal(isCommandConfirmed('front_windows', 'Full Open', undefined, 'Closed'), false);
  assert.equal(isCommandConfirmed('front_windows', 'Full Open', undefined, 'Full Open'), true);

  // Generic entities confirm when their state changes.
  assert.equal(isCommandConfirmed('ambient_light_brightness', '5', '1', '1'), false);
  assert.equal(isCommandConfirmed('ambient_light_brightness', '5', '1', '5'), true);
  assert.equal(isCommandConfirmed('ambient_light_brightness', '5', undefined, '5'), true);
  assert.equal(isCommandConfirmed('ambient_light_brightness', '5', '1', undefined), false);

  // Re-sending a value that is already set confirms when the state text matches the command.
  assert.equal(isCommandConfirmed('ac_charging_limit', '80%', '80%', '80%'), true);
  assert.equal(isCommandConfirmed('ac_charging_limit', '80%', '70%', '70%'), false);
  assert.equal(isCommandConfirmed('ambient_light_brightness', '5', '1', '1'), false);

  // Live-verified HVAC controls confirm across both verbose catalog labels and ON/OFF MQTT payloads.
  assert.equal(isCommandConfirmed('climate_front_defrost', 'Front Defrost On', undefined, 'Front Defrost On'), true);
  assert.equal(isCommandConfirmed('climate_front_defrost', 'Front Defrost On', undefined, 'Front Defrost Off'), false);
  assert.equal(isCommandConfirmed('climate_recirc_on', 'Recirculation On', undefined, 'ON'), true);
  assert.equal(isCommandConfirmed('climate_recirc_on', 'Recirculation Off', undefined, 'OFF'), true);
  assert.equal(isCommandConfirmed('climate_recirc_on', 'Recirculation Off', undefined, 'ON'), false);
  assert.equal(isCommandConfirmed('climate_power', 'Climate Off', undefined, 'Climate Off'), true);
  assert.equal(isCommandConfirmed('climate_power', 'Climate On (Auto)', undefined, 'Climate On (Auto)'), true);
  assert.equal(isCommandConfirmed('climate_blower_speed_direct', 'Speed 4', undefined, 'Speed 4'), true);
  assert.equal(isCommandConfirmed('climate_blower_speed_direct', 'Speed 4', undefined, 'Speed 2'), false);
  assert.equal(isCommandConfirmed('climate_auto_mode', 'Auto Low', undefined, 'Auto Medium'), true);
  assert.equal(isCommandConfirmed('climate_auto_mode', 'Auto Low', undefined, 'Off'), false);
  assert.equal(isCommandConfirmed('climate_sync_toggle', 'Sync Passenger to Driver', undefined, 'Sync Passenger to Driver'), true);
  assert.equal(isCommandConfirmed('climate_sync_toggle', 'Dual Split / Sync Off', undefined, 'Dual Split / Sync Off'), true);
  assert.equal(isCommandConfirmed('climate_sync_toggle', 'Dual Split / Sync Off', undefined, 'Sync Passenger to Driver'), false);
  assert.equal(isCommandConfirmed('rear_left_seat_comfort', 'High Heat', undefined, 'High Heat'), true);
  assert.equal(isCommandConfirmed('rear_left_seat_comfort', 'High Heat', undefined, 'Off'), false);
});

test('last-known snapshots keep only known entities and summarize status', () => {
  assert.ok(SNAPSHOT_CORE_ENTITY_IDS.includes('ev_charge_cable_connected'));
  const states = {
    bms_display_soc: '78.6%',
    door_locks: 'Locked / Lock',
    cond_charging: 'Charging In Progress',
    secret_entity: 'should be dropped',
  };
  const picked = pickSnapshotStates(states, ['bms_display_soc', 'door_locks', 'cond_charging']);
  assert.deepEqual(Object.keys(picked).sort(), ['bms_display_soc', 'cond_charging', 'door_locks']);

  const snap = buildLastKnownSnapshot({
    deviceId: 'cando_ev6',
    updatedAtMs: 1_700_000_000_000,
    states,
    allowedIds: ['bms_display_soc', 'door_locks', 'cond_charging'],
    firmware: '2026.12.22-r001',
  });
  assert.equal(snap.deviceId, 'cando_ev6');
  assert.equal(snap.socText, '79%');
  assert.equal(snap.lockState, 'locked');
  assert.equal(snap.charging, true);
  assert.equal(snap.firmware, '2026.12.22-r001');
  assert.equal('secret_entity' in snap.states, false);
  assert.equal(summarizeSnapshot(snap), '79% · Locked · Charging');

  const clean = sanitizeLastKnownSnapshot({ ...snap, extra: 'x' });
  assert.ok(clean);
  assert.equal(clean?.deviceId, 'cando_ev6');
  assert.equal(clean?.socText, '79%');
  assert.equal(sanitizeLastKnownSnapshot({ deviceId: 'x' }), null);
  assert.equal(sanitizeLastKnownSnapshot(null), null);
  assert.equal(summarizeSnapshot(null), 'No saved status yet');
});
