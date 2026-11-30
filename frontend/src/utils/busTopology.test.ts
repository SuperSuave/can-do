import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIC_EGMP_BUSES,
  EGMP_BUSES,
  FD_EGMP_BUSES,
  getAutomationActionAvailability,
  getBusLabel,
  getChannelChipSummary,
  getCommandAvailability,
  hasTwaiFdConflict,
  isFdBus,
  isMitmActive,
  isMitmEligible,
} from './busTopology.ts';
import type { Catalog, Command } from '../types/catalog.ts';
import type { CanTopologyConfig } from '../types/settings.ts';

const AUTO_PHY = { can0: 'auto' as const, can1: 'auto' as const };

describe('busTopology registry and availability resolver', () => {
  it('defines all 8 canonical E-GMP buses (4 Classic 500k + 4 CAN FD 500k/2M)', () => {
    assert.equal(EGMP_BUSES.length, 8);
    assert.deepEqual(
      CLASSIC_EGMP_BUSES.map(b => b.id),
      ['m_can', 'b_can', 'i_can', 'd_can']
    );
    assert.deepEqual(
      FD_EGMP_BUSES.map(b => b.id),
      ['c_can', 'e_can', 'g_can', 'p_can']
    );
    assert.equal(getBusLabel('d_can'), 'D-CAN (OBD-II Port)');
    assert.equal(getBusLabel('d_can', true), 'D-CAN');
    assert.equal(getBusLabel('none'), 'Not Connected');
    assert.equal(isFdBus('c_can'), true);
    assert.equal(isFdBus('m_can'), false);
  });

  it('flags TWAI FD conflict only when fd_capable is explicitly false', () => {
    assert.equal(hasTwaiFdConflict('p_can', false), true);
    assert.equal(hasTwaiFdConflict('m_can', false), false);
    assert.equal(hasTwaiFdConflict('p_can', true), false);
    assert.equal(hasTwaiFdConflict('p_can', undefined), false);
  });

  it('enforces MITM eligibility strictly when can0 === can1 and not none', () => {
    const dualSame: CanTopologyConfig = { can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const dualDiff: CanTopologyConfig = { can0: 'm_can', can1: 'b_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const bothNone: CanTopologyConfig = { can0: 'none', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

    assert.equal(isMitmEligible(dualSame), true);
    assert.equal(isMitmActive(dualSame, true), true);
    assert.equal(isMitmActive(dualSame, false), false);

    assert.equal(isMitmEligible(dualDiff), false);
    assert.equal(isMitmActive(dualDiff, true), false);

    assert.equal(isMitmEligible(bothNone), false);
    assert.equal(isMitmActive(bothNone, true), false);
  });

  it('formats channel chips for independent buses and swapped MITM bridge pairs', () => {
    const independent = getChannelChipSummary(
      { can0: 'm_can', can1: 'b_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY },
      false
    );
    assert.equal(independent.isMitmPair, false);
    assert.equal(independent.can0Label, 'C0 · M-CAN');
    assert.equal(independent.can1Label, 'C1 · B-CAN');

    const mitmDefault = getChannelChipSummary(
      { can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY },
      true
    );
    assert.equal(mitmDefault.isMitmPair, true);
    assert.equal(mitmDefault.mitmBannerLabel, 'C0 · M-CAN (Vehicle) ⇄ C1 · M-CAN (Module)');

    const mitmSwapped = getChannelChipSummary(
      { can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 1, phy_override: AUTO_PHY },
      true
    );
    assert.equal(mitmSwapped.mitmBannerLabel, 'C0 · M-CAN (Module) ⇄ C1 · M-CAN (Vehicle)');
  });

  it('resolves command availability across bus wiring, MITM required/recommended, and features', () => {
    const topoMOnly: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoMitmM: CanTopologyConfig = { can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

    const bCanCmd: Command = {
      id: 'body_cmd',
      name: 'Body Cmd',
      category: 'body',
      type: 'action',
      roles: ['action'],
      network: { vehicle_bus: 'b_can' },
    };
    const resB = getCommandAvailability(bCanCmd, topoMOnly, false);
    assert.equal(resB.available, false);
    assert.equal(resB.dimmedReason, 'Requires B-CAN');

    const hudCmd: Command = {
      id: 'hud_turn_by_turn_maneuver',
      name: 'HUD Guidance',
      category: 'cluster',
      type: 'action',
      roles: ['action'],
      network: { vehicle_bus: 'm_can', mitm: { mode: 'on_demand', requirement: 'required' } },
    };
    const resHudNoMitm = getCommandAvailability(hudCmd, topoMOnly, false);
    assert.equal(resHudNoMitm.available, false);
    assert.equal(resHudNoMitm.dimmedReason, 'Requires M-CAN MITM');

    const resHudWithMitm = getCommandAvailability(hudCmd, topoMitmM, true);
    assert.equal(resHudWithMitm.available, true);
    assert.equal(resHudWithMitm.dimmedReason, undefined);

    const popupCmd: Command = {
      id: 'cluster_track_popup_message',
      name: 'Cluster Popup',
      category: 'cluster',
      type: 'action',
      roles: ['action'],
      network: { vehicle_bus: 'm_can', mitm: { mode: 'on_demand', requirement: 'recommended' } },
    };
    const resPopup = getCommandAvailability(popupCmd, topoMOnly, false);
    assert.equal(resPopup.available, true);
    assert.equal(resPopup.warningBadge, 'M-CAN MITM recommended');

    const featureCmd: Command = {
      id: 'hud_cmd',
      name: 'HUD',
      category: 'cluster',
      type: 'action',
      roles: ['action'],
      requires_feature: 'hud',
      network: { vehicle_bus: 'm_can' },
    };
    const resNoFeat = getCommandAvailability(featureCmd, topoMOnly, false, new Set(['heat_pump']));
    assert.equal(resNoFeat.available, false);
    assert.equal(resNoFeat.dimmedReason, 'Requires HUD');
  });

  it('evaluates automation action availability for built-in and catalog actions', () => {
    const catalog: Catalog = {
      can_do_version: '1.0.0',
      vehicles: [],
      commands: [
        {
          id: 'hud_turn_by_turn_maneuver',
          name: 'HUD Turn-by-Turn',
          category: 'cluster',
          type: 'action',
          roles: ['action'],
          network: { vehicle_bus: 'm_can', mitm: { mode: 'on_demand', requirement: 'required' } },
        },
        {
          id: 'bms_poll',
          name: 'BMS Poll',
          category: 'battery',
          type: 'action',
          roles: ['action'],
          network: { vehicle_bus: 'd_can' },
        },
      ],
    };

    const topoMOnly: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

    const delayRes = getAutomationActionAvailability({ type: 'delay', delay_ms: 500 }, catalog, topoMOnly, false);
    assert.equal(delayRes, null);

    const hudRes = getAutomationActionAvailability({ type: 'hud_nav' }, catalog, topoMOnly, false);
    assert.equal(hudRes?.available, false);
    assert.equal(hudRes?.dimmedReason, 'Requires M-CAN MITM');

    const bmsRes = getAutomationActionAvailability(
      { type: 'can_tx', source_command_id: 'bms_poll' },
      catalog,
      topoMOnly,
      false
    );
    assert.equal(bmsRes?.available, false);
    assert.equal(bmsRes?.dimmedReason, 'Requires D-CAN');
  });
});
