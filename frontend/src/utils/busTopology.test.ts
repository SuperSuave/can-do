import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIC_EGMP_BUSES,
  EGMP_BUSES,
  FD_EGMP_BUSES,
  areBusListsEqual,
  commandMatchesBusFilter,
  formatBusListLabel,
  getAutomationActionAvailability,
  getAutomationReadAvailability,
  getBusLabel,
  getChannelChipSummary,
  getCommandAvailability,
  getCommandMitmBus,
  getCommandRxBuses,
  getCommandTxBuses,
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

  it('resolves command availability across bus wiring, MITM required/recommended/none, and features', () => {
    const topoMOnly: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoMitmM: CanTopologyConfig = { can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoMitmB: CanTopologyConfig = { can0: 'b_can', can1: 'b_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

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
    assert.equal(resB.dimmedReason, 'Needs B-CAN');

    const hudCmd: Command = {
      id: 'hud_turn_by_turn_maneuver',
      name: 'HUD Guidance',
      category: 'cluster',
      type: 'action',
      roles: ['action'],
      network: {
        rx_buses: ['m_can'],
        tx_buses: ['m_can'],
        mitm: { mode: 'on_demand', bus: 'm_can', direction: 'module_to_vehicle', requirement: 'required' },
      },
    };
    const resHudNoMitm = getCommandAvailability(hudCmd, topoMOnly, false);
    assert.equal(resHudNoMitm.available, false);
    assert.equal(resHudNoMitm.dimmedReason, 'Needs M-CAN in-line bridge');

    // MITM active on B-CAN must NOT satisfy an M-CAN MITM requirement
    const resHudWrongMitmBus = getCommandAvailability(hudCmd, topoMitmB, true);
    assert.equal(resHudWrongMitmBus.txAvailable, false);
    assert.equal(resHudWrongMitmBus.mitmSatisfied, false);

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
    assert.equal(resPopup.warningBadge, 'M-CAN in-line bridge recommended');

    // requirement: 'none' should not dim or warn
    const optMitmCmd: Command = {
      id: 'optional_mitm_cmd',
      name: 'Optional MITM',
      category: 'cluster',
      type: 'action',
      roles: ['action'],
      network: { rx_buses: ['m_can'], tx_buses: ['m_can'], mitm: { mode: 'on_demand', bus: 'm_can', requirement: 'none' } },
    };
    const resOptMitm = getCommandAvailability(optMitmCmd, topoMOnly, false);
    assert.equal(resOptMitm.txAvailable, true);
    assert.equal(resOptMitm.warningBadge, undefined);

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
    assert.equal(resNoFeat.dimmedReason, 'Needs HUD');
  });

  it('handles asymmetric rx_buses/tx_buses, RX-only tx_buses: [], and first-wired-match resolution', () => {
    const topoMOnly: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoBOnly: CanTopologyConfig = { can0: 'b_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoBoth: CanTopologyConfig = { can0: 'm_can', can1: 'b_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

    // Hybrid command: readable on M-CAN & B-CAN, transmittable ONLY on B-CAN
    const hybridCmd: Command = {
      id: 'door_locks',
      name: 'Door Locks',
      category: 'body',
      type: 'can_rx_tx',
      roles: ['trigger', 'condition', 'action'],
      network: {
        state_can_id: '0x381',
        action_can_id: '0x381',
        rx_buses: ['m_can', 'b_can'],
        tx_buses: ['b_can'],
      },
    };
    assert.deepEqual(getCommandRxBuses(hybridCmd), ['m_can', 'b_can']);
    assert.deepEqual(getCommandTxBuses(hybridCmd), ['b_can']);
    assert.equal(areBusListsEqual(getCommandRxBuses(hybridCmd), getCommandTxBuses(hybridCmd)), false);
    assert.equal(formatBusListLabel(getCommandRxBuses(hybridCmd)), 'M-CAN / B-CAN');
    assert.equal(getCommandMitmBus(hybridCmd), 'b_can');

    // On M-CAN only: RX works, TX dimmed with "TX requires B-CAN"
    const mOnlyAvail = getCommandAvailability(hybridCmd, topoMOnly, false);
    assert.equal(mOnlyAvail.rxAvailable, true);
    assert.equal(mOnlyAvail.matchedRxBus, 'm_can');
    assert.equal(mOnlyAvail.txAvailable, false);
    assert.equal(mOnlyAvail.txDimmedReason, 'Needs B-CAN to send');
    assert.equal(mOnlyAvail.available, false);
    assert.equal(mOnlyAvail.dimmedReason, 'Needs B-CAN to send');

    // On M-CAN + B-CAN: both RX and TX available
    const bothAvail = getCommandAvailability(hybridCmd, topoBoth, false);
    assert.equal(bothAvail.rxAvailable, true);
    assert.equal(bothAvail.matchedRxBus, 'm_can');
    assert.equal(bothAvail.txAvailable, true);
    assert.equal(bothAvail.matchedTxBus, 'b_can');

    // Multi-bus TX fallback prefers first wired bus in tx_buses order
    const multiTxCmd: Command = {
      id: 'multi_tx',
      name: 'Multi TX',
      category: 'body',
      roles: ['action'],
      network: {
        rx_buses: ['m_can', 'b_can'],
        tx_buses: ['m_can', 'b_can'],
      },
    };
    const bFallback = getCommandAvailability(multiTxCmd, topoBOnly, false);
    assert.equal(bFallback.txAvailable, true);
    assert.equal(bFallback.matchedTxBus, 'b_can');

    // RX-only command returns empty tx_buses even if tx_buses is omitted or []
    const rxOnlyOmitted: Command = {
      id: 'wheel_speed',
      name: 'Wheel Speed',
      category: 'telemetry',
      roles: ['trigger', 'condition'],
      network: { rx_buses: ['m_can', 'c_can'] },
    };
    assert.deepEqual(getCommandTxBuses(rxOnlyOmitted), []);
    const rxOnlyExplicitEmpty: Command = {
      ...rxOnlyOmitted,
      network: { rx_buses: ['m_can', 'c_can'], tx_buses: [] },
    };
    assert.deepEqual(getCommandTxBuses(rxOnlyExplicitEmpty), []);
    const rxOnlyAvail = getCommandAvailability(rxOnlyOmitted, topoMOnly, false);
    assert.equal(rxOnlyAvail.rxAvailable, true);
    assert.equal(rxOnlyAvail.txAvailable, false);
  });

  it('filters catalog commands by bus in a role-aware manner', () => {
    const topoMOnly: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const hybridCmd: Command = {
      id: 'door_locks',
      name: 'Door Locks',
      category: 'body',
      roles: ['trigger', 'condition', 'action'],
      network: { rx_buses: ['m_can'], tx_buses: ['b_can'] },
    };

    assert.equal(commandMatchesBusFilter(hybridCmd, 'all', 'all', topoMOnly), true);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'm_can', 'all', topoMOnly), true);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'b_can', 'all', topoMOnly), true);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'c_can', 'all', topoMOnly), false);

    // Role = trigger / condition checks rx_buses only
    assert.equal(commandMatchesBusFilter(hybridCmd, 'm_can', 'trigger', topoMOnly), true);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'b_can', 'trigger', topoMOnly), false);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'connected', 'condition', topoMOnly), true);

    // Role = action checks tx_buses only
    assert.equal(commandMatchesBusFilter(hybridCmd, 'b_can', 'action', topoMOnly), true);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'm_can', 'action', topoMOnly), false);
    assert.equal(commandMatchesBusFilter(hybridCmd, 'connected', 'action', topoMOnly), false);
  });

  it('evaluates automation read and action availability for built-in and catalog items', () => {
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
        {
          id: 'b_can_sensor',
          name: 'B-CAN Sensor',
          category: 'body',
          roles: ['trigger', 'condition'],
          network: { rx_buses: ['b_can'], state_can_id: '0x501' },
        },
        {
          id: 'remote_climate_tmu',
          name: 'Remote Climate',
          category: 'Climate & Comfort',
          roles: ['action'],
          network: {
            vehicle_bus: 'i_can',
            rx_buses: ['i_can'],
            tx_buses: ['i_can'],
            required_tx_buses: ['m_can', 'i_can'],
            state_can_id: '0x39B',
            action_can_id: '0x39B',
          },
        },
      ],
    };

    const topoMOnly: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoIOnly: CanTopologyConfig = { can0: 'i_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoMAndB: CanTopologyConfig = { can0: 'm_can', can1: 'b_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoMAndI: CanTopologyConfig = { can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };
    const topoIAndM: CanTopologyConfig = { can0: 'i_can', can1: 'm_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

    const delayRes = getAutomationActionAvailability({ type: 'delay', delay_ms: 500 }, catalog, topoMOnly, false);
    assert.equal(delayRes, null);

    const hudRes = getAutomationActionAvailability({ type: 'hud_nav' }, catalog, topoMOnly, false);
    assert.equal(hudRes?.available, false);
    assert.equal(hudRes?.dimmedReason, 'Needs M-CAN in-line bridge');

    const bmsRes = getAutomationActionAvailability(
      { type: 'can_tx', source_command_id: 'bms_poll' },
      catalog,
      topoMOnly,
      false
    );
    assert.equal(bmsRes?.available, false);
    assert.equal(bmsRes?.dimmedReason, 'Needs D-CAN');

    // Read availability for non-CAN triggers returns null
    const bleRead = getAutomationReadAvailability({ type: 'ble_button' }, catalog, topoMOnly);
    assert.equal(bleRead, null);

    // Read availability for unwired B-CAN trigger/condition reports Requires B-CAN
    const bReadBlocked = getAutomationReadAvailability(
      { source: 'can', source_command_id: 'b_can_sensor' },
      catalog,
      topoMOnly
    );
    assert.equal(bReadBlocked?.available, false);
    assert.equal(bReadBlocked?.dimmedReason, 'Needs B-CAN');

    const bReadWired = getAutomationReadAvailability(
      { source: 'can', source_command_id: 'b_can_sensor' },
      catalog,
      topoMAndB
    );
    assert.equal(bReadWired?.available, true);

    // Remote climate start/stop requires both M-CAN and I-CAN (in either port order)
    const climateBlocked = getAutomationActionAvailability({ type: 'climate_target' }, catalog, topoMOnly, false);
    assert.equal(climateBlocked?.available, false);
    assert.equal(climateBlocked?.dimmedReason, 'Needs I-CAN');

    const climateMissingM = getAutomationActionAvailability({ type: 'climate_target' }, catalog, topoIOnly, false);
    assert.equal(climateMissingM?.available, false);
    assert.equal(climateMissingM?.dimmedReason, 'Needs M-CAN to send');

    const climateWired = getAutomationActionAvailability({ type: 'climate_target' }, catalog, topoMAndI, false);
    assert.equal(climateWired?.available, true);

    const climateWiredSwapped = getAutomationActionAvailability({ type: 'climate_target' }, catalog, topoIAndM, false);
    assert.equal(climateWiredSwapped?.available, true);
  });
});
