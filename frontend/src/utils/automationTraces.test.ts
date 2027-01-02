import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendRuleTrace,
  buildDiagnosticsFallbackTrace,
  buildLiveDeviceRunTrace,
  buildManualRunTrace,
  clearRuleTraces,
  formatDurationMs,
  mergeRuleTraces,
  parseDeviceTracesResponse,
} from './automationTraces.ts';
import type { AutomationRule } from '../types/automation.ts';
import type { Catalog } from '../types/catalog.ts';

const TEST_CATALOG: Catalog = {
  can_do_version: 'test',
  vehicles: [],
  commands: [
    {
      id: 'driver_seat_heat',
      name: 'Driver Seat Heat',
      category: 'Climate',
      type: 'select',
      roles: ['action', 'condition'],
      network: { bus: 0, state_can_id: '0x4A2', action_can_id: '0x4A2' },
      options: [
        { label: 'Off', payload: { D1: '0x00' }, match: { D1: '0x00' }, mask: '0x0F' },
        { label: 'High', payload: { D1: '0x03' }, match: { D1: '0x03' }, mask: '0x0F' },
      ],
    },
    {
      id: 'gear_position',
      name: 'Gear Position',
      category: 'Vehicle State',
      type: 'select',
      roles: ['condition'],
      network: { bus: 0, state_can_id: '0x130' },
      options: [
        { label: 'Park', match: { D5: '0x00' }, mask: '0x0F' },
        { label: 'Drive', match: { D5: '0x05' }, mask: '0x0F' },
      ],
    },
  ],
};

const TEST_RULE: AutomationRule = {
  id: 'rule_warm_seat',
  name: 'Warm Driver Seat',
  enabled: true,
  ha_expose: true,
  ha_icon: 'mdi:car-seat-heater',
  exec_mode: 'one_shot',
  cooldown_ms: 500,
  triggers: [
    {
      id: 'trig_1',
      source: 'can',
      type: 'byte_transition',
      can_id: '0x200',
      bus: 0,
      name: 'Steering Wheel Star Button',
    },
  ],
  conditions: [
    {
      id: 'cond_park',
      type: 'can_state',
      can_id: '0x130',
      byte: 'D5',
      mask: '0x0F',
      value: '0x00',
      source_command_id: 'gear_position',
      option_label: 'Park',
    },
  ],
  actions: [
    {
      id: 'act_1',
      type: 'can_tx',
      can_id: '0x4A2',
      bus: 0,
      source_command_id: 'driver_seat_heat',
      option_label: 'High',
      payload: { D1: '0x03' },
    },
    {
      id: 'act_2',
      type: 'delay',
      delay_ms: 250,
    },
    {
      id: 'act_3',
      type: 'track_popup',
      level: 'info',
      text: 'Seat heater set to High',
    },
  ],
};

describe('automationTraces pure execution trace engine', () => {
  it('builds a manual run trace that marks conditions bypassed and records executed actions', () => {
    const trace = buildManualRunTrace({
      rule: TEST_RULE,
      startedAtMs: 1_700_000_000_000,
      finishedAtMs: 1_700_000_000_042,
      executedOn: 'local',
      actionResults: [
        { ok: true, startedOffsetMs: 2, durationMs: 15 },
        { ok: true, startedOffsetMs: 17, durationMs: 10 },
        { ok: true, startedOffsetMs: 27, durationMs: 15 },
      ],
      context: { catalog: TEST_CATALOG },
    });

    assert.equal(trace.triggerSource, 'manual');
    assert.equal(trace.outcome, 'completed');
    assert.equal(trace.durationMs, 42);
    assert.equal(trace.steps[0].phase, 'trigger');
    assert.equal(trace.steps[0].status, 'executed');

    const condStep = trace.steps.find(s => s.phase === 'condition');
    assert.ok(condStep, 'should include condition step');
    assert.equal(condStep.status, 'bypassed');

    const actionSteps = trace.steps.filter(s => s.phase === 'action');
    assert.equal(actionSteps.length, 3);
    assert.ok(actionSteps.every(s => s.status === 'executed'));
    assert.match(actionSteps[0].title, /Driver Seat Heat/);
    assert.equal(actionSteps[0].metadata?.['CAN ID'], '0x4A2');
  });

  it('stops at failing action and marks remaining actions skipped', () => {
    const trace = buildManualRunTrace({
      rule: TEST_RULE,
      startedAtMs: 1_700_000_001_000,
      finishedAtMs: 1_700_000_001_030,
      executedOn: 'local',
      actionResults: [
        { ok: true, startedOffsetMs: 1, durationMs: 10 },
        { ok: false, error: 'CAN TX timeout', startedOffsetMs: 11, durationMs: 19 },
      ],
      context: { catalog: TEST_CATALOG },
    });

    assert.equal(trace.outcome, 'failed');
    const actionSteps = trace.steps.filter(s => s.phase === 'action');
    assert.equal(actionSteps[0].status, 'executed');
    assert.equal(actionSteps[1].status, 'failed');
    assert.equal(actionSteps[2].status, 'skipped');
    assert.equal(trace.steps[trace.steps.length - 1].status, 'failed');
  });

  it('records branching if_then path accurately during live device WS event', () => {
    const branchRule: AutomationRule = {
      ...TEST_RULE,
      id: 'rule_branch',
      actions: [
        {
          id: 'if_1',
          type: 'if_then',
          conditions: [
            {
              id: 'c_park',
              type: 'can_state',
              can_id: '0x130',
              byte: 'D5',
              mask: '0x0F',
              value: '0x00',
              source_command_id: 'gear_position',
              option_label: 'Park',
            },
          ],
          then: [
            {
              id: 'a_then',
              type: 'track_popup',
              text: 'In Park',
              level: 'info',
            },
          ],
          else: [
            {
              id: 'a_else',
              type: 'track_popup',
              text: 'Not in Park',
              level: 'warning',
            },
          ],
        },
      ],
    };

    const trace = buildLiveDeviceRunTrace({
      rule: branchRule,
      firedAtMs: 1_700_000_010_000,
      firedTriggerId: 'trig_1',
      context: {
        catalog: TEST_CATALOG,
        entityStates: new Map([['gear_position', 'Park']]),
      },
    });

    assert.equal(trace.triggerSource, 'device_ws');
    assert.equal(trace.outcome, 'completed');
    assert.ok(trace.steps.some(s => s.phase === 'branch' && s.branchKind === 'then'));
    assert.ok(trace.steps.some(s => s.phase === 'action' && s.title.includes('In Park') && s.indent === 1));
    assert.ok(!trace.steps.some(s => s.title.includes('Not in Park')));
  });

  it('synthesizes diagnostics fallback trace and deduplicates when a rich trace already covers it', () => {
    const diagTrace = buildDiagnosticsFallbackTrace({
      rule: TEST_RULE,
      diagnostic: {
        fetchedAtMs: 1_700_000_050_000,
        lastExecAgeMs: 20_000,
        allConditionsPassed: true,
        conditions: [{ passed: true }],
      },
      nowMs: 1_700_000_055_000,
      catalog: TEST_CATALOG,
    });

    assert.ok(diagTrace);
    assert.equal(diagTrace.triggerSource, 'device_diagnostics');
    assert.equal(diagTrace.outcome, 'device_recorded');
    assert.equal(diagTrace.startedAtMs, 1_700_000_030_000);

    // When no local traces exist, fallback appears
    const mergedWithFallback = mergeRuleTraces([], [], diagTrace);
    assert.equal(mergedWithFallback.length, 1);

    // When a rich local trace exists within 15s of the diagnostics timestamp, fallback is suppressed
    const richLocal = buildManualRunTrace({
      rule: TEST_RULE,
      startedAtMs: 1_700_000_032_000,
      finishedAtMs: 1_700_000_032_020,
      executedOn: 'device',
      context: { catalog: TEST_CATALOG },
    });
    const mergedDeduped = mergeRuleTraces([richLocal], [], diagTrace);
    assert.equal(mergedDeduped.length, 1);
    assert.equal(mergedDeduped[0].triggerSource, 'manual');
  });

  it('appends traces newest-first, deduplicates WS echo of manual run, and clears cleanly', () => {
    const manual = buildManualRunTrace({
      rule: TEST_RULE,
      startedAtMs: 1_700_000_100_000,
      finishedAtMs: 1_700_000_100_025,
      executedOn: 'device',
      context: { catalog: TEST_CATALOG },
    });
    const wsEcho = buildLiveDeviceRunTrace({
      rule: TEST_RULE,
      firedAtMs: 1_700_000_100_300, // 300ms echo of the manual run
      context: { catalog: TEST_CATALOG },
    });
    const laterRun = buildLiveDeviceRunTrace({
      rule: TEST_RULE,
      firedAtMs: 1_700_000_200_000,
      context: { catalog: TEST_CATALOG },
    });

    let map = appendRuleTrace({}, manual);
    map = appendRuleTrace(map, wsEcho);
    assert.equal(map[TEST_RULE.id].length, 1, 'WS echo within 1.5s of manual run should be deduplicated');

    map = appendRuleTrace(map, laterRun);
    assert.equal(map[TEST_RULE.id].length, 2);
    assert.equal(map[TEST_RULE.id][0].runId, laterRun.runId);

    map = clearRuleTraces(map, TEST_RULE.id);
    assert.equal(map[TEST_RULE.id], undefined);
  });

  it('parses optional device-native traces payload and formats durations cleanly', () => {
    const parsed = parseDeviceTracesResponse(
      {
        traces: [
          {
            run_id: 'esp_run_1',
            rule_id: TEST_RULE.id,
            started_at_ms: 1_700_000_300_000,
            duration_ms: 18,
            outcome: 'completed',
            trigger_label: 'CAN 0x200 D1=0x04',
            summary: 'Sent 1 frame in 18 ms',
            steps: [
              { id: 'trigger', phase: 'trigger', status: 'executed', title: 'CAN 0x200 matched', offset_ms: 0 },
              { id: 'action/0', phase: 'action', status: 'executed', title: 'TX 0x4A2', offset_ms: 4 },
            ],
          },
        ],
      },
      TEST_RULE
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].triggerSource, 'device_trace');
    assert.equal(parsed[0].steps.length, 2);
    assert.equal(formatDurationMs(18), '18 ms');
    assert.equal(formatDurationMs(1450), '1.45 s');
  });

  it('produces deterministic diagnostics runId across polling jitter when lastExecMs is present', () => {
    const firstPoll = buildDiagnosticsFallbackTrace({
      rule: TEST_RULE,
      diagnostic: {
        fetchedAtMs: 1_700_000_050_000,
        lastExecMs: 123456,
        lastExecAgeMs: 20_050,
        conditions: [{ passed: true }],
      },
      catalog: TEST_CATALOG,
    });
    const secondPoll = buildDiagnosticsFallbackTrace({
      rule: TEST_RULE,
      diagnostic: {
        fetchedAtMs: 1_700_000_065_400,
        lastExecMs: 123456,
        lastExecAgeMs: 35_300,
        conditions: [{ passed: true }],
      },
      catalog: TEST_CATALOG,
    });

    assert.ok(firstPoll && secondPoll);
    assert.equal(firstPoll.runId, 'diag_rule_warm_seat_123456');
    assert.equal(secondPoll.runId, firstPoll.runId);
  });

  it('traces repeat_until inner sequence actions and halts cleanly on compound block failure', () => {
    const repeatRule: AutomationRule = {
      ...TEST_RULE,
      id: 'rule_repeat',
      actions: [
        {
          id: 'rep_1',
          type: 'repeat_until',
          timeout_ms: 5000,
          interval_ms: 500,
          sequence: [
            {
              id: 'rep_act_1',
              type: 'track_popup',
              text: 'Polling step',
              level: 'info',
            },
          ],
        },
        {
          id: 'after_rep',
          type: 'delay',
          delay_ms: 100,
        },
      ],
    };

    const okTrace = buildManualRunTrace({
      rule: repeatRule,
      startedAtMs: 1_700_000_400_000,
      finishedAtMs: 1_700_000_400_200,
      executedOn: 'local',
      actionResults: [
        { ok: true, startedOffsetMs: 0, durationMs: 100 },
        { ok: true, startedOffsetMs: 100, durationMs: 100 },
      ],
      context: { catalog: TEST_CATALOG },
    });

    assert.equal(okTrace.outcome, 'completed');
    assert.ok(okTrace.steps.some(s => s.phase === 'branch' && s.branchKind === 'repeat'));
    assert.ok(okTrace.steps.some(s => s.phase === 'action' && s.title.includes('Polling step') && s.indent === 1));

    const failTrace = buildManualRunTrace({
      rule: repeatRule,
      startedAtMs: 1_700_000_500_000,
      finishedAtMs: 1_700_000_500_050,
      executedOn: 'local',
      actionResults: [
        { ok: false, error: 'Loop step rejected', startedOffsetMs: 0, durationMs: 50 },
      ],
      context: { catalog: TEST_CATALOG },
    });

    assert.equal(failTrace.outcome, 'failed');
    assert.ok(failTrace.steps.some(s => s.phase === 'branch' && s.status === 'failed'));
    assert.ok(failTrace.steps.some(s => s.phase === 'action' && s.status === 'skipped'));
  });

  it('parses ESP32 hardware trace branch_kind, context snapshot, and prefers device_trace over browser estimates', () => {
    const baseTime = 1_700_000_600_000;
    const hwTraces = parseDeviceTracesResponse(
      {
        traces: [
          {
            run_id: 'esp_7_rule_warm_seat',
            rule_id: TEST_RULE.id,
            rule_name: TEST_RULE.name,
            trigger_id: 'trig_1',
            trigger_source: 'device_trace',
            trigger_label: 'CAN 0x200 D1&0xFF=0x04 (Bus 0)',
            outcome: 'completed',
            summary: 'Ran 1 action on ESP32 in 12 ms',
            started_at_ms: baseTime,
            age_ms: 250,
            duration_ms: 12,
            context: {
              executed_on: 'device',
              voltage: '14.21',
              wifi_connected: true,
              wifi_ssid: 'GarageWiFi',
            },
            steps: [
              { id: 'trigger', phase: 'trigger', status: 'executed', title: 'CAN 0x200 D1&0xFF=0x04', offset_ms: 0, indent: 0 },
              { id: 'branch/0', phase: 'branch', status: 'passed', title: 'If / Then -> Took THEN branch', offset_ms: 1, indent: 0, branch_kind: 'then' },
              { id: 'action/0', phase: 'action', status: 'executed', title: 'TX 0x4A2 (Bus 0)', offset_ms: 2, duration_ms: 5, indent: 1 },
              { id: 'result', phase: 'result', status: 'passed', title: 'Finished on ESP32', offset_ms: 12, indent: 0 },
            ],
          },
          {
            run_id: 'esp_6_rule_warm_seat',
            rule_id: TEST_RULE.id,
            rule_name: TEST_RULE.name,
            trigger_source: 'device_trace',
            trigger_label: 'CAN 0x200 D1&0xFF=0x04 (Bus 0)',
            outcome: 'stopped_condition',
            summary: 'Stopped — guard condition not met',
            started_at_ms: baseTime - 30_000,
            age_ms: 30_250,
            duration_ms: 0,
            context: { executed_on: 'device', voltage: '12.50', wifi_connected: false },
            steps: [
              { id: 'trigger', phase: 'trigger', status: 'executed', title: 'CAN 0x200 matched', offset_ms: 0, indent: 0 },
              { id: 'condition/0', phase: 'condition', status: 'failed', title: 'CAN 0x130 D5&0x0F == 0x00', detail: 'Actual D5=0x05', offset_ms: 0, indent: 0 },
              { id: 'result', phase: 'result', status: 'skipped', title: 'Stopped at guard condition', offset_ms: 0, indent: 0 },
            ],
          },
        ],
      },
      TEST_RULE
    );

    assert.equal(hwTraces.length, 2);
    assert.equal(hwTraces[0].steps[1].branchKind, 'then');
    assert.equal(hwTraces[0].contextSnapshot?.executedOn, 'device');
    assert.equal(hwTraces[0].contextSnapshot?.voltage, '14.21');
    assert.equal(hwTraces[0].contextSnapshot?.wifiConnected, true);
    assert.equal(hwTraces[0].contextSnapshot?.wifiSsid, 'GarageWiFi');
    assert.equal(hwTraces[1].outcome, 'stopped_condition');

    // A browser WS estimate 600ms away from the real ESP32 hardware trace should be suppressed in favor of device_trace
    const wsEstimate = buildLiveDeviceRunTrace({
      rule: TEST_RULE,
      firedAtMs: baseTime + 600,
      firedTriggerId: 'trig_1',
      context: { catalog: TEST_CATALOG },
    });
    const manualOptimistic = buildManualRunTrace({
      rule: TEST_RULE,
      startedAtMs: baseTime - 400,
      finishedAtMs: baseTime - 380,
      executedOn: 'device',
      context: { catalog: TEST_CATALOG },
    });

    const merged = mergeRuleTraces([wsEstimate, manualOptimistic], hwTraces, null);
    assert.equal(merged.length, 2, 'Authoritative device_trace should replace nearby browser WS/manual estimates');
    assert.equal(merged[0].runId, 'esp_7_rule_warm_seat');
    assert.equal(merged[1].runId, 'esp_6_rule_warm_seat');
  });

  it('preserves rapid back-to-back ESP32 device_trace runs with distinct runIds within 1.5s', () => {
    const baseTime = 1_700_000_700_000;
    const rapidHwTraces = parseDeviceTracesResponse(
      {
        traces: [
          {
            run_id: 'esp_12_rule_warm_seat',
            rule_id: TEST_RULE.id,
            rule_name: TEST_RULE.name,
            trigger_source: 'device_trace',
            trigger_label: 'CAN 0x200 D1=0x04 (Bus 0)',
            outcome: 'completed',
            summary: 'Ran 1 action on ESP32 in 9 ms',
            started_at_ms: baseTime + 700,
            age_ms: 100,
            duration_ms: 9,
            steps: [
              { id: 'trigger', phase: 'trigger', status: 'executed', title: 'Triggered', offset_ms: 0 },
              { id: 'result', phase: 'result', status: 'passed', title: 'Finished on ESP32', offset_ms: 9 },
            ],
          },
          {
            run_id: 'esp_11_rule_warm_seat',
            rule_id: TEST_RULE.id,
            rule_name: TEST_RULE.name,
            trigger_source: 'device_trace',
            trigger_label: 'CAN 0x200 D1=0x04 (Bus 0)',
            outcome: 'stopped_condition',
            summary: 'Stopped at guard condition #1',
            started_at_ms: baseTime,
            age_ms: 800,
            duration_ms: 0,
            steps: [
              { id: 'trigger', phase: 'trigger', status: 'executed', title: 'Triggered', offset_ms: 0 },
              { id: 'condition/0', phase: 'condition', status: 'failed', title: 'Guard failed', offset_ms: 0 },
              { id: 'result', phase: 'result', status: 'skipped', title: 'Stopped', offset_ms: 0 },
            ],
          },
        ],
      },
      TEST_RULE
    );

    const wsEcho = buildLiveDeviceRunTrace({
      rule: TEST_RULE,
      firedAtMs: baseTime + 750,
      context: { catalog: TEST_CATALOG },
    });

    const merged = mergeRuleTraces([wsEcho], rapidHwTraces, null);
    assert.equal(merged.length, 2, 'Both distinct ESP32 device_trace runs 700ms apart must be kept');
    assert.equal(merged[0].runId, 'esp_12_rule_warm_seat');
    assert.equal(merged[0].outcome, 'completed');
    assert.equal(merged[1].runId, 'esp_11_rule_warm_seat');
    assert.equal(merged[1].outcome, 'stopped_condition');
  });
});

