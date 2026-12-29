import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Command } from '../types/catalog';
import {
  canShowLiveState,
  findActiveOptionIndex,
  formatLiveStateLabel,
  isActionOnlyCommand,
  isValidLiveState,
  shouldDisplayLiveState,
} from './liveStateRules';

function makeCommand(overrides: Partial<Command>): Command {
  return {
    id: 'drivers_seat_comfort',
    name: 'Driver Seat Comfort',
    category: 'Comfort',
    roles: ['condition', 'trigger', 'action'],
    ha_metadata: { domain: 'select' },
    ...overrides,
  } as Command;
}

describe('liveStateRules', () => {
  it('rejects empty and Unknown states', () => {
    assert.equal(isValidLiveState(''), false);
    assert.equal(isValidLiveState('   '), false);
    assert.equal(isValidLiveState('Unknown'), false);
    assert.equal(isValidLiveState('unknown'), false);
    assert.equal(isValidLiveState(undefined), false);
    assert.equal(isValidLiveState('Low Heat'), true);
  });

  it('skips action-only commands', () => {
    const actionOnly = makeCommand({ id: 'ipedal_one_pedal_driving', roles: ['action'] });
    assert.equal(isActionOnlyCommand(actionOnly), true);
    assert.equal(canShowLiveState(actionOnly), false);
    assert.equal(shouldDisplayLiveState(actionOnly, 'ON'), false);
  });

  it('skips event, button and notify domains', () => {
    for (const domain of ['event', 'button', 'notify']) {
      const cmd = makeCommand({ id: `some_${domain}`, ha_metadata: { domain } });
      assert.equal(canShowLiveState(cmd), false, `domain ${domain} must be skipped`);
    }
  });

  it('skips noisy telemetry like speed and clock entities', () => {
    const speed = makeCommand({ id: 'cluster_vehicle_speed', ha_metadata: { domain: 'sensor' } });
    const clockHour = makeCommand({ id: 'vehicle_clock_hour', ha_metadata: { domain: 'sensor' } });
    const bmsTemp = makeCommand({ id: 'bms_temp_max_c', ha_metadata: { domain: 'sensor' } });
    assert.equal(canShowLiveState(speed), false);
    assert.equal(canShowLiveState(clockHour), false);
    assert.equal(canShowLiveState(bmsTemp), false);
  });

  it('allows readable entities', () => {
    const seat = makeCommand({});
    const lock = makeCommand({ id: 'door_locks', roles: ['action', 'condition', 'trigger'], ha_metadata: { domain: 'lock' } });
    assert.equal(canShowLiveState(seat), true);
    assert.equal(canShowLiveState(lock), true);
    assert.equal(shouldDisplayLiveState(seat, 'Low Heat'), true);
    assert.equal(shouldDisplayLiveState(seat, 'Unknown'), false);
  });

  it('marks the active option row with a normalized label match', () => {
    const options = [{ label: 'Off' }, { label: 'Low  Heat' }, { label: 'High Heat' }];
    assert.equal(findActiveOptionIndex(options, 'low heat'), 1);
    assert.equal(findActiveOptionIndex(options, ' Off '), 0);
    assert.equal(findActiveOptionIndex(options, 'Unknown'), -1);
    assert.equal(findActiveOptionIndex(options, 'Medium Heat'), -1);
    assert.equal(findActiveOptionIndex(undefined, 'Off'), -1);
  });

  it('truncates long decoded labels for chips', () => {
    assert.equal(formatLiveStateLabel('Closed', 28), 'Closed');
    assert.equal(formatLiveStateLabel('Driver Door Opened, Passenger Door Closed', 20), 'Driver Door Opened,…');
  });
});
