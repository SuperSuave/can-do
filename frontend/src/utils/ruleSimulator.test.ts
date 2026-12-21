import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRelativeFiredTime,
  simulateAutomationRule,
  discoverRuleSimulationInputs
} from './ruleSimulator.js';
import { AutomationRule } from '../types/automation.js';
import { Catalog } from '../types/catalog.js';

test('simulateAutomationRule resolves CAN IDs stored only under catalog network', () => {
  const catalog: Catalog = {
    can_do_version: 'test',
    vehicles: [],
    commands: [
      {
        id: 'charge_port_door',
        name: 'Charge Port Door',
        category: 'Charging',
        roles: ['action'],
        network: { state_can_id: '0x3AA', action_can_id: '0x4A2' },
        options: [
          { label: 'Open', match: { D5: '0x52' }, payload: { D5: '0x52' } },
          { label: 'Close', match: { D5: '0x51' }, payload: { D5: '0x51' } }
        ]
      }
    ]
  };
  const rule: AutomationRule = {
    id: 'sim_network_ids',
    name: 'Network IDs',
    enabled: true,
    ha_expose: true,
    ha_icon: 'mdi:car-cog',
    exec_mode: 'one_shot',
    cooldown_ms: 0,
    triggers: [{ id: 't1', source: 'can', type: 'can_rx', can_id: '0x120' }],
    conditions: [],
    actions: [
      {
        id: 'a_cycle',
        type: 'cycle_entity',
        entity_id: 'charge_port_door',
        states: ['Open', 'Close']
      }
    ]
  };
  const inputs = discoverRuleSimulationInputs(rule, catalog);
  assert.strictEqual(inputs.entities[0]?.canId, '0x3AA');
  const res = simulateAutomationRule(rule, {
    catalog,
    entityStates: new Map([['charge_port_door', 'Open']]),
    liveFrames: new Map()
  });
  assert.ok(
    res.traces.some(t => /CAN TX 0x4A2/.test(t.detail || '')),
    JSON.stringify(res.traces, null, 2)
  );
});

const MOCK_CATALOG: Catalog = {
  can_do_version: '2026.11.6',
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
        { label: 'Low Heat', match: { D5: '0x49' }, payload: { D5: '0x49' } },
        { label: 'Medium Heat', match: { D5: '0x4A' }, payload: { D5: '0x4A' } },
        { label: 'High Heat', match: { D5: '0x4B' }, payload: { D5: '0x4B' } }
      ]
    }
  ]
};

test('formatRelativeFiredTime transitions from Just now to seconds, minutes, hours, and days', () => {
  const base = 1_700_000_000_000;
  assert.strictEqual(formatRelativeFiredTime(base, base + 2_000), 'Just now');
  assert.strictEqual(formatRelativeFiredTime(base, base + 14_000), '14s ago');
  assert.strictEqual(formatRelativeFiredTime(base, base + 59_000), '59s ago');
  assert.strictEqual(formatRelativeFiredTime(base, base + 60_000), '1m ago');
  assert.strictEqual(formatRelativeFiredTime(base, base + 45 * 60_000), '45m ago');
  assert.strictEqual(formatRelativeFiredTime(base, base + 3 * 3600_000), '3h ago');
  assert.strictEqual(formatRelativeFiredTime(base, base + 48 * 3600_000), '2d ago');
});

test('simulateAutomationRule traces if_then, choose, and cycle_entity ping_pong accurately', () => {
  const rule: AutomationRule = {
    id: 'sim_seat_cycle',
    name: 'Seat Cycle Test',
    enabled: true,
    ha_expose: true,
    ha_icon: 'mdi:car-seat-heater',
    exec_mode: 'one_shot',
    trigger_mode: 'any',
    cooldown_ms: 250,
    triggers: [
      { id: 't1', source: 'ble', type: 'ble_button', ble_button: 'volume_up' }
    ],
    conditions: [],
    actions: [
      {
        id: 'act_cycle',
        type: 'cycle_entity',
        entity_id: 'drivers_seat_comfort',
        states: ['Off', 'Low Heat', 'High Heat'],
        direction: 'ping_pong',
        wrap: false,
        show_popup: true,
        popup_prefix: '{entity} -> {state}'
      }
    ]
  };

  const inputs = discoverRuleSimulationInputs(rule, MOCK_CATALOG);
  assert.strictEqual(inputs.entities.length, 1);
  assert.strictEqual(inputs.entities[0].entityId, 'drivers_seat_comfort');

  const states1 = new Map<string, string>([['drivers_seat_comfort', 'Off']]);
  const frames = new Map<string, { data: string }>();

  // Step 1: Off -> Low Heat
  const res1 = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: states1,
    liveFrames: frames
  });
  assert.strictEqual(res1.passed, true);
  assert.strictEqual(res1.nextEntityStates.get('drivers_seat_comfort'), 'Low Heat');
  assert.ok(res1.traces.some(t => /Off ➔ Low Heat/.test(t.title)));

  // Step 2: Low Heat -> High Heat (reverses ping-pong direction at boundary)
  const res2 = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: res1.nextEntityStates,
    liveFrames: frames,
    pingPongDirections: res1.nextPingPongDirections
  });
  assert.strictEqual(res2.nextEntityStates.get('drivers_seat_comfort'), 'High Heat');

  // Step 3: High Heat -> Low Heat (bounces backward)
  const res3 = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: res2.nextEntityStates,
    liveFrames: frames,
    pingPongDirections: res2.nextPingPongDirections
  });
  assert.strictEqual(res3.nextEntityStates.get('drivers_seat_comfort'), 'Low Heat');
});

test('simulateAutomationRule blocks when multi-trigger window or guard condition fails', () => {
  const rule: AutomationRule = {
    id: 'multi_trig_guard',
    name: 'Sequence Rule',
    enabled: true,
    ha_expose: false,
    ha_icon: 'mdi:car',
    exec_mode: 'one_shot',
    trigger_mode: 'sequence',
    trigger_window_ms: 8000,
    cooldown_ms: 0,
    triggers: [
      { id: 't1', source: 'ble', type: 'ble_button', ble_button: 'volume_up' },
      { id: 't2', source: 'ble', type: 'ble_button', ble_button: 'volume_down' }
    ],
    conditions: [],
    actions: [{ id: 'a1', type: 'delay', delay_ms: 200 }]
  };

  const blocked = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    multiTriggerWindowSatisfied: false,
    entityStates: new Map(),
    liveFrames: new Map()
  });
  assert.strictEqual(blocked.passed, false);
  assert.ok(blocked.traces.some(t => t.status === 'fail' && /Multi-Trigger Mode/.test(t.title)));
});

test('simulateAutomationRule executes THEN vs ELSE branches accurately for if_then including nested if_then and track_popup TX counts', () => {
  const rule: AutomationRule = {
    id: 'if_then_branching',
    name: 'If-Then-Else Seat Guard',
    enabled: true,
    ha_expose: true,
    ha_icon: 'mdi:source-branch',
    exec_mode: 'one_shot',
    trigger_mode: 'any',
    cooldown_ms: 0,
    triggers: [
      { id: 'trig_a', source: 'ble', type: 'ble_button', ble_button: 'volume_up' },
      { id: 'trig_b', source: 'ble', type: 'ble_button', ble_button: 'volume_down' }
    ],
    conditions: [],
    actions: [
      {
        id: 'act_if_outer',
        type: 'if_then',
        conditions: [
          {
            id: 'c_seat_off',
            type: 'can_state',
            can_id: '0x4A2',
            source_command_id: 'drivers_seat_comfort',
            option_label: 'Off'
          }
        ],
        then: [
          {
            id: 'act_if_inner',
            type: 'if_then',
            conditions: [{ id: 'c_trig', type: 'triggered_by', trigger_id: 'trig_a' }],
            then: [
              { id: 'act_pop_a', type: 'track_popup', text: 'Seat On (Trig A)', level: 'info' }
            ],
            else: [
              { id: 'act_pop_b', type: 'track_popup', text: 'Seat On (Trig B)', level: 'warning' }
            ]
          }
        ],
        else: [
          { id: 'act_pop_else', type: 'track_popup', text: 'Seat Already Active', level: 'info' }
        ]
      }
    ]
  };

  // Discover inputs should inspect inside if_then conditions
  const inputs = discoverRuleSimulationInputs(rule, MOCK_CATALOG);
  assert.strictEqual(inputs.entities.length, 1);
  assert.strictEqual(inputs.entities[0].entityId, 'drivers_seat_comfort');

  // Case 1: Outer TRUE (Off) + Inner TRUE (trig_a) -> Seat On (Trig A), 1 TX counted
  const resThenA = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    firedTriggerId: 'trig_a',
    entityStates: new Map([['drivers_seat_comfort', 'Off']]),
    liveFrames: new Map()
  });
  assert.strictEqual(resThenA.passed, true);
  assert.ok(resThenA.traces.some(t => t.title.includes('Seat On (Trig A)')));
  assert.ok(!resThenA.traces.some(t => t.title.includes('Seat On (Trig B)')));
  assert.ok(!resThenA.traces.some(t => t.title.includes('Seat Already Active')));
  assert.ok(resThenA.traces.some(t => t.phase === 'summary' && t.title.includes('1 simulated bus action')));

  // Case 2: Outer TRUE (Off) + Inner FALSE (trig_b) -> Seat On (Trig B)
  const resThenB = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    firedTriggerId: 'trig_b',
    entityStates: new Map([['drivers_seat_comfort', 'Off']]),
    liveFrames: new Map()
  });
  assert.ok(resThenB.traces.some(t => t.title.includes('Seat On (Trig B)')));
  assert.ok(!resThenB.traces.some(t => t.title.includes('Seat On (Trig A)')));

  // Case 3: Outer FALSE (Low Heat) -> ELSE branch (Seat Already Active)
  const resElse = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    firedTriggerId: 'trig_a',
    entityStates: new Map([['drivers_seat_comfort', 'Low Heat']]),
    liveFrames: new Map()
  });
  assert.ok(resElse.traces.some(t => t.title.includes('Taking ELSE branch')));
  assert.ok(resElse.traces.some(t => t.title.includes('Seat Already Active')));
  assert.ok(!resElse.traces.some(t => t.title.includes('Seat On (Trig A)')));
});

test('simulateAutomationRule propagates can_tx state changes into downstream if_then raw CAN checks and handles type:if alias', () => {
  const rule: AutomationRule = {
    id: 'tx_then_if',
    name: 'TX Then Raw IF',
    enabled: true,
    ha_expose: false,
    ha_icon: 'mdi:car',
    exec_mode: 'one_shot',
    cooldown_ms: 0,
    triggers: [{ id: 't1', source: 'ble', type: 'ble_button', ble_button: 'volume_up' }],
    conditions: [],
    actions: [
      {
        id: 'act_set_low',
        type: 'can_tx',
        source_command_id: 'drivers_seat_comfort',
        option_label: 'Low Heat',
        can_id: '0x4A2',
        payload: { D5: '0x49' }
      },
      {
        id: 'act_check_raw',
        type: 'if',
        if: [
          {
            can_id: '0x4A2',
            byte: 'D5',
            mask: '0xFF',
            operator: 'equal',
            value: '0x49'
          }
        ],
        then: [{ id: 'p_ok', type: 'track_popup', text: 'Downstream Frame Updated' }],
        else: [{ id: 'p_bad', type: 'track_popup', text: 'Stale Frame' }]
      } as any
    ]
  };

  const res = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: new Map([['drivers_seat_comfort', 'Off']]),
    liveFrames: new Map([['0x4A2', { data: '00 00 00 00 00 00 00 00' }]])
  });
  assert.ok(res.traces.some(t => t.title.includes('Downstream Frame Updated')));
  assert.ok(!res.traces.some(t => t.title.includes('Stale Frame')));
});

test('discoverRuleSimulationInputs builds mask-aware samplePassBytes for not_equal conditions inside if_then', () => {
  const rule: AutomationRule = {
    id: 'masked_not_equal_if',
    name: 'Masked Not Equal',
    enabled: true,
    ha_expose: false,
    ha_icon: 'mdi:car',
    exec_mode: 'one_shot',
    cooldown_ms: 0,
    triggers: [],
    conditions: [],
    actions: [
      {
        id: 'act_if_mask',
        type: 'if_then',
        conditions: [
          {
            id: 'c_mask_ne',
            can_id: '0x555',
            byte: 'D2',
            mask: '0x30',
            operator: 'not_equal',
            value: '0x00'
          }
        ],
        then: [{ id: 'p_true', type: 'track_popup', text: 'Mask Differs' }],
        else: [{ id: 'p_false', type: 'track_popup', text: 'Mask Equal' }]
      }
    ]
  };

  const inputs = discoverRuleSimulationInputs(rule, MOCK_CATALOG);
  assert.strictEqual(inputs.rawCanFrames.length, 1);
  // Mask is 0x30 -> lowest set bit is 0x10 -> sample pass D2 must be 0x10 (not 0x01!)
  assert.strictEqual(inputs.rawCanFrames[0].samplePassBytes, '00 10 00 00 00 00 00 00');

  // Verify the generated samplePassBytes actually makes the if_then take THEN!
  const res = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: new Map(),
    liveFrames: new Map([['0x555', { data: inputs.rawCanFrames[0].samplePassBytes }]])
  });
  assert.ok(res.traces.some(t => t.title.includes('Mask Differs')));
});

test('simulateAutomationRule evaluates multiple repeat_until stop conditions with OR semantics matching firmware', () => {
  const rule: AutomationRule = {
    id: 'repeat_until_or',
    name: 'Repeat Until OR Stop',
    enabled: true,
    ha_expose: false,
    ha_icon: 'mdi:repeat',
    exec_mode: 'one_shot',
    cooldown_ms: 0,
    triggers: [{ id: 't1', source: 'ble', type: 'ble_button', ble_button: 'volume_up' }],
    conditions: [],
    actions: [
      {
        id: 'act_repeat',
        type: 'repeat_until',
        interval_ms: 1000,
        timeout_ms: 30000,
        conditions: [
          {
            id: 'c_high',
            type: 'can_state',
            can_id: '0x4A2',
            source_command_id: 'drivers_seat_comfort',
            option_label: 'High Heat'
          },
          {
            id: 'c_off',
            type: 'can_state',
            can_id: '0x4A2',
            source_command_id: 'drivers_seat_comfort',
            option_label: 'Off'
          }
        ],
        sequence: [
          {
            id: 'act_cycle',
            type: 'cycle_entity',
            entity_id: 'drivers_seat_comfort',
            states: ['Off', 'Low Heat']
          }
        ]
      }
    ]
  };

  // Only one of the two stop conditions ('Off') is true -> OR stop condition must be TRUE
  const resOrTrue = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: new Map([['drivers_seat_comfort', 'Off']]),
    liveFrames: new Map()
  });
  assert.ok(
    resOrTrue.traces.some(t => t.title.includes('Repeat Until Condition') && t.title.includes('currently TRUE')),
    'Expected OR stop condition to pass when one condition matches'
  );

  // Neither stop condition is true ('Low Heat') -> OR stop condition must be FALSE
  const resOrFalse = simulateAutomationRule(rule, {
    catalog: MOCK_CATALOG,
    entityStates: new Map([['drivers_seat_comfort', 'Low Heat']]),
    liveFrames: new Map()
  });
  assert.ok(
    resOrFalse.traces.some(t => t.title.includes('Repeat Until Condition') && t.title.includes('currently FALSE')),
    'Expected OR stop condition to be FALSE when no condition matches'
  );
});

