import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  deriveRuleRequirements,
  evaluateRuleCompatibility,
} from './ruleCompatibility.ts';
import type { AutomationRule } from '../types/automation.ts';
import type { Catalog } from '../types/catalog.ts';
import type { CanTopologyConfig } from '../types/settings.ts';

const AUTO_PHY = { can0: 'auto' as const, can1: 'auto' as const };
const TOPO_M_ONLY: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
const TOPO_M_MITM: CanTopologyConfig = { can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
const TOPO_M_AND_B: CanTopologyConfig = { can0: 'm_can', can1: 'b_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

const SYNTHETIC_CATALOG: Catalog = {
  can_do_version: '2026.9.6',
  vehicles: [],
  commands: [
    {
      id: 'sw_menu',
      name: 'Menu / OK Button',
      category: 'controls',
      roles: ['trigger'],
      network: { vehicle_bus: 'm_can', state_can_id: '0x448' },
    },
    {
      id: 'seat_comfort',
      name: 'Driver Seat Comfort',
      category: 'climate',
      roles: ['action', 'condition'],
      requires_feature: 'heated_seats',
      network: { vehicle_bus: 'm_can', action_can_id: '0x4A2', state_can_id: '0x4A2' },
      options: [
        { label: 'High Heat', requires_feature: 'heated_seats' },
        { label: 'High Cool', requires_feature: 'ventilated_seats' },
      ],
    },
    {
      id: 'hud_nav_override',
      name: 'HUD Navigation',
      category: 'display',
      roles: ['action'],
      requires_feature: 'hud',
      network: {
        vehicle_bus: 'm_can',
        action_can_id: '0x2B0',
        mitm: { mode: 'on_demand', requirement: 'required' },
      },
    },
    {
      id: 'cluster_popup',
      name: 'Cluster Track Popup',
      category: 'display',
      roles: ['action'],
      network: {
        vehicle_bus: 'm_can',
        action_can_id: '0x270',
        mitm: { mode: 'on_demand', requirement: 'recommended' },
      },
    },
    {
      id: 'b_can_door_lock',
      name: 'Door Lock (B-CAN)',
      category: 'body',
      roles: ['condition', 'action'],
      network: { vehicle_bus: 'b_can', state_can_id: '0x501', action_can_id: '0x501' },
    },
  ],
};

function makeBaseRule(overrides: Partial<AutomationRule>): AutomationRule {
  return {
    id: 'test_rule',
    name: 'Test Rule',
    enabled: true,
    ha_expose: false,
    ha_icon: 'mdi:car-cog',
    exec_mode: 'one_shot',
    trigger_mode: 'any',
    cooldown_ms: 0,
    timeout_reset_ms: 0,
    triggers: [],
    conditions: [],
    actions: [],
    ...overrides,
  };
}

describe('ruleCompatibility dynamic catalog derivation', () => {
  it('derives required buses, MITM requirements, and option-level features recursively', () => {
    const rule = makeBaseRule({
      triggers: [
        { id: 't1', source: 'can', source_command_id: 'sw_menu', can_id: '0x448', bus: 0 },
      ],
      conditions: [
        {
          id: 'c_group',
          type: 'and',
          conditions: [
            { id: 'c1', type: 'can_state', source_command_id: 'b_can_door_lock' },
          ],
        },
      ],
      actions: [
        {
          id: 'a_if',
          type: 'if_then',
          then: [
            {
              id: 'a1',
              type: 'can_tx',
              source_command_id: 'seat_comfort',
              option_label: 'High Cool',
            },
          ],
          else: [
            {
              id: 'a2',
              type: 'can_tx',
              source_command_id: 'hud_nav_override',
            },
          ],
        },
      ],
    });

    const req = deriveRuleRequirements(rule, SYNTHETIC_CATALOG);
    assert.deepEqual(req.requiredBuses, ['m_can', 'b_can']);
    assert.deepEqual(req.mitmRequiredBuses, ['m_can']);
    assert.deepEqual(req.mitmRecommendedBuses, []);
    assert.deepEqual(req.requiredFeatures, ['heated_seats', 'hud', 'ventilated_seats']);
  });

  it('evaluates blocked, warning, and ready states accurately', () => {
    const hudRule = makeBaseRule({
      triggers: [{ id: 't1', source: 'can', source_command_id: 'sw_menu' }],
      actions: [{ id: 'a1', type: 'can_tx', source_command_id: 'hud_nav_override' }],
    });

    // Missing MITM + missing HUD feature -> blocked
    const blockedRes = evaluateRuleCompatibility(
      hudRule,
      SYNTHETIC_CATALOG,
      TOPO_M_ONLY,
      false,
      new Set(['heated_seats'])
    );
    assert.equal(blockedRes.status, 'blocked');
    assert.equal(blockedRes.ready, false);
    assert.deepEqual(blockedRes.missingMitmRequiredBuses, ['m_can']);
    assert.deepEqual(blockedRes.missingFeatures, ['hud']);
    assert.ok(blockedRes.reasons.some(r => r.label === 'Needs M-CAN in-line bridge'));
    assert.ok(blockedRes.reasons.some(r => r.label === 'Needs Head-Up Display (HUD)'));

    // With M-CAN MITM active + HUD feature equipped -> ready
    const readyRes = evaluateRuleCompatibility(
      hudRule,
      SYNTHETIC_CATALOG,
      TOPO_M_MITM,
      true,
      new Set(['hud'])
    );
    assert.equal(readyRes.status, 'ready');
    assert.equal(readyRes.ready, true);
    assert.equal(readyRes.reasons.length, 0);

    // MITM recommended only -> warning (not blocked)
    const popupRule = makeBaseRule({
      actions: [{ id: 'a1', type: 'can_tx', source_command_id: 'cluster_popup' }],
    });
    const warnRes = evaluateRuleCompatibility(popupRule, SYNTHETIC_CATALOG, TOPO_M_ONLY, false);
    assert.equal(warnRes.status, 'warning');
    assert.equal(warnRes.ready, false);
    assert.ok(warnRes.reasons.some(r => r.label === 'M-CAN in-line bridge recommended'));

    // Missing B-CAN wiring -> blocked
    const bCanRule = makeBaseRule({
      conditions: [{ id: 'c1', type: 'can_state', source_command_id: 'b_can_door_lock' }],
    });
    const missingBusRes = evaluateRuleCompatibility(bCanRule, SYNTHETIC_CATALOG, TOPO_M_ONLY, false);
    assert.equal(missingBusRes.status, 'blocked');
    assert.deepEqual(missingBusRes.missingBuses, ['b_can']);
    assert.ok(missingBusRes.reasons.some(r => r.label === 'Needs B-CAN'));

    // Wired M-CAN + B-CAN -> ready
    const wiredRes = evaluateRuleCompatibility(bCanRule, SYNTHETIC_CATALOG, TOPO_M_AND_B, false);
    assert.equal(wiredRes.status, 'ready');
    assert.equal(wiredRes.ready, true);
  });

  it('evaluates all real community automations in catalog/can_do_catalog.json without manual flags', () => {
    const catalogPath = path.resolve(process.cwd(), '../catalog/can_do_catalog.json');
    const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as Catalog & {
      automations?: AutomationRule[];
    };

    const communityRules = rawCatalog.automations || [];
    assert.ok(communityRules.length > 0, 'Expected community automations in catalog');

    for (const rule of communityRules) {
      const req = deriveRuleRequirements(rule, rawCatalog);
      assert.ok(Array.isArray(req.requiredBuses));
      assert.ok(req.requiredBuses.length > 0, `Expected derived bus requirements for rule ${rule.id}`);

      const res = evaluateRuleCompatibility(
        rule,
        rawCatalog,
        TOPO_M_MITM,
        true,
        new Set(rawCatalog.vehicles.flatMap(v => v.features || []))
      );
      assert.equal(res.missingFeatures.length, 0);
    }
  });

  it('satisfies gateway-mirrored multi-bus rx_buses when ANY bus in the group is wired', () => {
    const multiBusCatalog: Catalog = {
      can_do_version: '2026.9.6',
      vehicles: [],
      commands: [
        {
          id: 'mirrored_door',
          name: 'Mirrored Door Lock',
          category: 'body',
          roles: ['trigger', 'condition', 'action'],
          network: {
            state_can_id: '0x381',
            action_can_id: '0x381',
            rx_buses: ['m_can', 'b_can'],
            tx_buses: ['b_can'],
          },
        },
      ],
    };

    // Condition only -> satisfied by M-CAN alone (any bus in rx_buses)
    const condOnlyRule = makeBaseRule({
      conditions: [{ id: 'c1', type: 'can_state', source_command_id: 'mirrored_door' }],
    });
    const condEval = evaluateRuleCompatibility(condOnlyRule, multiBusCatalog, TOPO_M_ONLY, false);
    assert.equal(condEval.status, 'ready');
    assert.equal(condEval.missingBuses.length, 0);

    // Action -> requires B-CAN, so blocked on M-CAN only
    const actRule = makeBaseRule({
      actions: [{ id: 'a1', type: 'can_tx', source_command_id: 'mirrored_door' }],
    });
    const actEval = evaluateRuleCompatibility(actRule, multiBusCatalog, TOPO_M_ONLY, false);
    assert.equal(actEval.status, 'blocked');
    assert.deepEqual(actEval.missingBuses, ['b_can']);
  });

  it('recommends MITM only when a trigger opts into mitm_block (steering wheel buttons & avn_star)', () => {
    const catalogPath = path.resolve(process.cwd(), '../catalog/can_do_catalog.json');
    const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as Catalog;

    for (const id of ['sw_star', 'sw_mode', 'sw_speak', 'sw_call', 'sw_page', 'sw_volume', 'sw_seek', 'sw_menu', 'avn_star']) {
      const cmd = rawCatalog.commands.find(c => c.id === id);
      assert.equal(cmd?.network?.mitm?.direction, 'vehicle_to_module', `Expected vehicle_to_module MITM on ${id}`);
    }

    const unblockedRule = makeBaseRule({
      triggers: [{ id: 't1', source: 'preset', source_command_id: 'sw_star', can_id: '0x448' }],
    });
    const unblockedEval = evaluateRuleCompatibility(unblockedRule, rawCatalog, TOPO_M_ONLY, false);
    assert.equal(unblockedEval.status, 'ready');
    assert.deepEqual(unblockedEval.missingMitmRecommendedBuses, []);

    const blockedRule = makeBaseRule({
      triggers: [{ id: 't1', source: 'preset', source_command_id: 'sw_star', can_id: '0x448', mitm_block: true }],
    });
    const blockedNoMitm = evaluateRuleCompatibility(blockedRule, rawCatalog, TOPO_M_ONLY, false);
    assert.equal(blockedNoMitm.status, 'warning');
    assert.deepEqual(blockedNoMitm.missingMitmRecommendedBuses, ['m_can']);

    const blockedWithMitm = evaluateRuleCompatibility(blockedRule, rawCatalog, TOPO_M_MITM, true);
    assert.equal(blockedWithMitm.status, 'ready');
    assert.deepEqual(blockedWithMitm.missingMitmRecommendedBuses, []);
  });
});
