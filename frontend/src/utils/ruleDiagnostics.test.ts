import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConditionDiagnosticChips,
  formatLastRanCompact,
  parseDiagnosticsResponse,
  resolveEffectiveLastRunAgeMs,
} from './ruleDiagnostics.ts';
import type { AutomationRule } from '../types/automation.ts';
import type { Catalog } from '../types/catalog.ts';

const SAMPLE_CATALOG: Catalog = {
  can_do_version: 'test',
  vehicles: [],
  commands: [
    {
      id: 'gear_position',
      name: 'Gear Position',
      category: 'Vehicle State',
      type: 'select',
      roles: ['condition'],
      ha_metadata: { name: 'Gear Position', domain: 'sensor' },
      network: { bus: 0, state_can_id: '0x130' },
      options: [
        { label: 'Park', match: { D5: '0x00' }, mask: '0x0F' },
        { label: 'Drive', match: { D5: '0x05' }, mask: '0x0F' },
      ],
    },
  ],
};

const SAMPLE_RULE: AutomationRule = {
  id: 'rule_auto_hold',
  name: 'Auto Hold Helper',
  enabled: true,
  ha_expose: false,
  ha_icon: 'mdi:car',
  exec_mode: 'one_shot',
  cooldown_ms: 0,
  triggers: [],
  conditions: [
    {
      id: 'c_gear',
      type: 'can_state',
      can_id: '0x130',
      byte: 'D5',
      mask: '0x0F',
      value: '0x00',
      source_command_id: 'gear_position',
      option_label: 'Park',
    },
    {
      id: 'c_time',
      type: 'time_condition',
      start_time: '06:00',
      end_time: '22:00',
    },
  ],
  actions: [],
};

describe('ruleDiagnostics formatting and inline condition chips', () => {
  it('formats last_exec_age_ms compactly', () => {
    assert.equal(formatLastRanCompact(null), null);
    assert.equal(formatLastRanCompact(-1), null);
    assert.equal(formatLastRanCompact(2000), 'Just now');
    assert.equal(formatLastRanCompact(45_000), '45s ago');
    assert.equal(formatLastRanCompact(180_000), '3m ago');
    assert.equal(formatLastRanCompact(7_200_000), '2h ago');
  });

  it('parses last_exec_age_ms and falls back to last_exec_sec_ago when absent', () => {
    const parsed = parseDiagnosticsResponse(
      {
        automations_enabled: true,
        rules: [
          { id: 'r1', last_exec_age_ms: 12_500, last_exec_sec_ago: 12, conditions: [] },
          { id: 'r2', last_exec_sec_ago: 90, conditions: [] },
          { id: 'r3', last_exec_age_ms: null, last_exec_sec_ago: -1, conditions: [] },
        ],
      },
      1_000_000
    );

    assert.equal(parsed.r1.lastExecAgeMs, 12_500);
    assert.equal(parsed.r2.lastExecAgeMs, 90_000);
    assert.equal(parsed.r3.lastExecAgeMs, null);

    // Advances smoothly as nowMs progresses
    assert.equal(resolveEffectiveLastRunAgeMs(parsed.r1, undefined, 1_005_000), 17_500);
    // Prefers fresher session WS fire record
    assert.equal(resolveEffectiveLastRunAgeMs(parsed.r1, 1_003_000, 1_005_000), 2_000);
  });

  it('builds compact inline pass/fail condition chips with actual live detail on failure', () => {
    const parsed = parseDiagnosticsResponse(
      {
        rules: [
          {
            id: 'rule_auto_hold',
            last_exec_age_ms: 30_000,
            all_conditions_passed: false,
            conditions: [
              {
                type: 'can_state',
                passed: false,
                can_id: '0x130',
                byte_name: 'D5',
                byte_mask: '0x0F',
                frame_seen: true,
                current_byte: '0x05',
              },
              {
                type: 'time_condition',
                passed: true,
                start_time: '06:00',
                end_time: '22:00',
              },
            ],
          },
        ],
      },
      500_000
    );

    const chips = buildConditionDiagnosticChips(
      SAMPLE_RULE,
      parsed.rule_auto_hold,
      SAMPLE_CATALOG
    );

    assert.equal(chips.length, 2);
    assert.equal(chips[0].status, 'fail');
    assert.equal(chips[0].label, 'Gear: Park');
    assert.equal(chips[0].actualDetail, 'Drive');

    assert.equal(chips[1].status, 'pass');
    assert.equal(chips[1].label, 'Time Window');
  });
});
