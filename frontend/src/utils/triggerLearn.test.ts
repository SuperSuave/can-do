import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRIGGER_LEARN_DURATION_MS,
  TRIGGER_LEARN_DURATION_SEC,
  isIdleOrReleaseState,
  isLearnableCanCommand,
  matchWsMessageToLearnedTrigger,
} from './triggerLearn.ts';
import type { Catalog, Command } from '../types/catalog.ts';
import type { AutomationTrigger } from '../types/automation.ts';

const TEST_COMMANDS: Command[] = [
  {
    id: 'sw_star',
    name: 'Star Button',
    category: 'Cockpit & Controls',
    type: 'event',
    roles: ['trigger'],
    ha_metadata: { name: 'Star Button', domain: 'event' },
    network: { bus: 0, state_can_id: '0x448' },
    match: { D6: '0x10' },
    mask: '0xF0',
  },
  {
    id: 'sw_volume',
    name: 'Volume Control',
    category: 'Cockpit & Controls',
    type: 'event',
    roles: ['trigger'],
    ha_metadata: { name: 'Volume Control', domain: 'event' },
    network: { bus: 0, state_can_id: '0x448' },
    options: [
      { label: 'Volume Up', match: { D5: '0x01' }, mask: '0x0F' },
      { label: 'Volume Down', match: { D5: '0x40' }, mask: '0xF0' },
    ],
  },
  {
    id: 'ambient_light_color',
    name: 'Ambient Light Color',
    category: 'Lighting',
    type: 'select',
    roles: ['action', 'condition'],
    ha_metadata: { name: 'Ambient Light Color', domain: 'select' },
    network: { bus: 0, state_can_id: '0x593' },
    options: [{ label: 'Blue', match: { D2: '0x01' }, mask: '0xFF' }],
  },
];

const TEST_CATALOG: Catalog = {
  can_do_version: 'test',
  vehicles: [],
  commands: TEST_COMMANDS,
};

describe('triggerLearn WebSocket matching', () => {
  it('uses a 10-second learn duration window', () => {
    assert.equal(TRIGGER_LEARN_DURATION_SEC, 10);
    assert.equal(TRIGGER_LEARN_DURATION_MS, 10_000);
  });

  it('filters catalog entities to trigger roles or event domain', () => {
    assert.equal(isLearnableCanCommand(TEST_COMMANDS[0]), true);
    assert.equal(isLearnableCanCommand(TEST_COMMANDS[1]), true);
    assert.equal(isLearnableCanCommand(TEST_COMMANDS[2]), false);
    assert.equal(isIdleOrReleaseState('Released'), true);
    assert.equal(isIdleOrReleaseState('Idle'), true);
    assert.equal(isIdleOrReleaseState('Volume Up'), false);
  });

  it('auto-populates a multi-option CAN trigger from a live /ws state event', () => {
    const existing: AutomationTrigger = {
      id: 'trig_existing',
      _clientId: 'client_1',
      type: 'byte_transition',
      source: 'can',
      can_id: '0x123',
      click_count: 2,
    };

    const res = matchWsMessageToLearnedTrigger(
      { type: 'state', entity: 'sw_volume', state: 'Volume Down' },
      'can',
      TEST_CATALOG,
      existing
    );

    assert.ok(res);
    assert.equal(res.kind, 'can');
    assert.equal(res.trigger.id, 'trig_existing');
    assert.equal(res.trigger._clientId, 'client_1');
    assert.equal(res.trigger.source_command_id, 'sw_volume');
    assert.equal(res.trigger.can_id, '0x448');
    assert.equal(res.trigger.byte, 'D5');
    assert.equal(res.trigger.to, '0x40');
    assert.equal(res.trigger.mask, '0xF0');
    assert.equal(res.trigger.option_label, 'Volume Down');
    assert.equal(res.trigger.click_count, 2);
  });

  it('drops BLE fields and click_count when re-learning a BLE trigger as CAN', () => {
    const existing: AutomationTrigger = {
      id: 'trig_ble_existing',
      _clientId: 'client_ble',
      type: 'ble_button',
      source: 'ble',
      ble_button: 'volume_up',
      ble_action: 'press',
      ble_device: 'AA:BB:CC:DD:EE:FF',
      click_count: 3,
    };

    const res = matchWsMessageToLearnedTrigger(
      { type: 'state', entity: 'sw_volume', state: 'Volume Up' },
      'can',
      TEST_CATALOG,
      existing
    );

    assert.ok(res);
    assert.equal(res.kind, 'can');
    assert.equal(res.trigger.id, 'trig_ble_existing');
    assert.equal(res.trigger.click_count, 1);
    assert.equal(res.trigger.ble_button, undefined);
    assert.equal(res.trigger.ble_action, undefined);
    assert.equal(res.trigger.ble_device, undefined);
  });

  it('auto-populates a single-match CAN button trigger without options', () => {
    const res = matchWsMessageToLearnedTrigger(
      { type: 'state', entity: 'sw_star', state: 'Pressed' },
      'any',
      TEST_CATALOG
    );

    assert.ok(res);
    assert.equal(res.kind, 'can');
    assert.equal(res.trigger.source_command_id, 'sw_star');
    assert.equal(res.trigger.can_id, '0x448');
    assert.equal(res.trigger.byte, 'D6');
    assert.equal(res.trigger.to, '0x10');
  });

  it('ignores non-trigger entities and release/idle states', () => {
    assert.equal(
      matchWsMessageToLearnedTrigger(
        { type: 'state', entity: 'ambient_light_color', state: 'Blue' },
        'can',
        TEST_CATALOG
      ),
      null
    );
    assert.equal(
      matchWsMessageToLearnedTrigger(
        { type: 'state', entity: 'sw_star', state: 'Idle' },
        'can',
        TEST_CATALOG
      ),
      null
    );
    assert.equal(
      matchWsMessageToLearnedTrigger(
        { type: 'state', entity: 'sw_volume', state: 'Volume Up' },
        'ble',
        TEST_CATALOG
      ),
      null
    );
  });

  it('auto-populates a BLE trigger from live /ws ble_event and ignores release', () => {
    assert.equal(
      matchWsMessageToLearnedTrigger(
        { type: 'ble_event', button: 'volume_up', action: 'release' },
        'ble',
        TEST_CATALOG
      ),
      null
    );

    const res = matchWsMessageToLearnedTrigger(
      {
        type: 'ble_event',
        button: 'volume_up',
        combo: 'mute+volume_up',
        action: 'hold_2s',
        address: 'AA:BB:CC:DD:EE:FF',
        device_name: 'Media Remote',
      },
      'ble',
      TEST_CATALOG
    );

    assert.ok(res);
    assert.equal(res.kind, 'ble');
    assert.equal(res.trigger.type, 'ble_button');
    assert.equal(res.trigger.ble_button, 'mute+volume_up');
    assert.equal(res.trigger.ble_action, 'hold_2s');
    assert.equal(res.trigger.ble_device, 'AA:BB:CC:DD:EE:FF');
    assert.equal(res.trigger.click_count, 1);
    assert.match(res.summary, /Mute \+ Vol \+/i);
  });

  it('re-learning a BLE button over an existing CAN trigger removes stale CAN fields', () => {
    const existingCan: AutomationTrigger = {
      id: 'trig_can',
      _clientId: 'client_can',
      type: 'byte_transition',
      source: 'can',
      can_id: '0x123',
      byte: 'D2',
      to: '0x01',
      option_label: 'Press',
      source_command_id: 'sw_star',
      click_count: 2,
    };

    const res = matchWsMessageToLearnedTrigger(
      {
        type: 'ble_event',
        button: 'volume_up',
        action: 'press',
        address: 'AA:BB:CC:DD:EE:FF',
      },
      'ble',
      TEST_CATALOG,
      existingCan
    );

    assert.ok(res);
    assert.equal(res.trigger.type, 'ble_button');
    assert.equal(res.trigger.source, 'ble');
    assert.equal(res.trigger.id, 'trig_can');
    assert.equal(res.trigger._clientId, 'client_can');
    assert.equal(res.trigger.ble_button, 'volume_up');
    assert.equal(res.trigger.can_id, undefined);
    assert.equal(res.trigger.byte, undefined);
    assert.equal(res.trigger.to, undefined);
    assert.equal(res.trigger.option_label, undefined);
    assert.equal(res.trigger.source_command_id, undefined);
    assert.equal(res.trigger.click_count, 1);
  });
});
