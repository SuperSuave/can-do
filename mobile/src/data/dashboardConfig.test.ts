import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCanTopology } from '@frontend/types/settings';
import { getCommandAvailability, isBusConnected } from '@frontend/utils/busTopology';
import { computeQuickDockVisibility } from '@frontend/utils/apertureControls';
import { evaluatePowerGateStatus } from '@frontend/utils/systemStatus';
import type { Command } from '@frontend/types/catalog';
import type { CatalogSummaryEntity } from '../ble/protocol';
import {
  DASHBOARD_SYNC_ENTITY_IDS,
  buildCanTopologyFromDeviceInfo,
  buildCatalogFromSummary,
  buildMitmBridgeEnabledFromDeviceInfo,
  getVbatHealth,
  resolveDevice12vGateConfig,
} from './dashboardConfig';

const SUMMARY: CatalogSummaryEntity[] = [
  {
    id: 'remote_climate_tmu',
    name: 'Remote Climate',
    category: 'Climate',
    domain: 'switch',
    controllable: true,
    options: ['Remote Climate On', 'Remote Climate Off'],
    rx_buses: ['i_can'],
    tx_buses: ['i_can'],
  },
  {
    id: 'sunroof',
    name: 'Sunroof',
    category: 'Body',
    domain: 'cover',
    controllable: true,
    rx_buses: ['m_can'],
    tx_buses: ['m_can'],
    requires_feature: 'sunroof',
  },
  {
    id: 'door_locks',
    name: 'Door Locks',
    category: 'Security',
    domain: 'lock',
    controllable: true,
  },
];

test('dashboard sync list includes the EV plug-state and live-verified HVAC/seat entities', () => {
  assert.ok(DASHBOARD_SYNC_ENTITY_IDS.includes('ev_charge_cable_connected'));
  assert.ok(DASHBOARD_SYNC_ENTITY_IDS.includes('cond_charging'));
  for (const id of [
    'climate_front_defrost',
    'climate_recirc_on',
    'climate_power',
    'climate_auto_mode',
    'climate_blower_fan_status',
    'climate_blower_speed_direct',
    'climate_smart_ventilation',
    'climate_auto_defrost',
    'climate_after_blow',
    'rear_left_seat_comfort',
    'rear_right_seat_comfort',
    'tpms_pressure_fl',
    'tpms_pressure_fr',
    'tpms_pressure_rl',
    'tpms_pressure_rr',
  ]) {
    assert.ok(DASHBOARD_SYNC_ENTITY_IDS.includes(id), `Expected ${id} in DASHBOARD_SYNC_ENTITY_IDS`);
  }
  assert.equal(DASHBOARD_SYNC_ENTITY_IDS.includes('front_defrost'), false);
  assert.equal(DASHBOARD_SYNC_ENTITY_IDS.includes('rear_seats_comfort'), false);
  assert.equal(DASHBOARD_SYNC_ENTITY_IDS.includes('tpms_tire_pressures'), false);
});

test('buildCatalogFromSummary maps bus and feature metadata from newer firmware', () => {
  const catalog = buildCatalogFromSummary('2026.12.22-r001', [], SUMMARY);
  const climate = catalog.commands.find((c) => c.id === 'remote_climate_tmu');
  assert.ok(climate);
  assert.deepEqual(climate.network?.rx_buses, ['i_can']);
  assert.deepEqual(climate.network?.tx_buses, ['i_can']);
  assert.equal(climate.requires_feature, undefined);

  const sunroof = catalog.commands.find((c) => c.id === 'sunroof');
  assert.ok(sunroof);
  assert.deepEqual(sunroof.network?.tx_buses, ['m_can']);
  assert.equal(sunroof.requires_feature, 'sunroof');

  // Older firmware / summary entries without bus data keep the old shape.
  const locks = catalog.commands.find((c) => c.id === 'door_locks');
  assert.ok(locks);
  assert.equal(locks.network, undefined);
  assert.deepEqual(locks.roles, ['action', 'trigger']);
  assert.deepEqual(locks.options, []);
});

test('summary bus metadata grays out controls when the needed CAN bus is not wired', () => {
  const catalog = buildCatalogFromSummary('v', [], SUMMARY);
  const climate = catalog.commands.find((c) => c.id === 'remote_climate_tmu');
  assert.ok(climate);

  const mCanOnly = normalizeCanTopology({ can0: 'm_can', can1: 'none' });
  const unavailable = getCommandAvailability(climate, mCanOnly, false, new Set());
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.txAvailable, false);
  assert.match(unavailable.dimmedReason ?? '', /I-CAN/);

  const withICan = normalizeCanTopology({ can0: 'm_can', can1: 'i_can' });
  const available = getCommandAvailability(climate, withICan, false, new Set());
  assert.equal(available.available, true);
  assert.equal(available.txAvailable, true);
  assert.equal(available.matchedTxBus, 'i_can');
});

test('summary feature metadata grays out controls when the vehicle lacks the feature', () => {
  const catalog = buildCatalogFromSummary('v', [], SUMMARY);
  const sunroof = catalog.commands.find((c) => c.id === 'sunroof');
  assert.ok(sunroof);
  const topology = normalizeCanTopology({ can0: 'm_can', can1: 'none' });

  const withoutFeature = getCommandAvailability(sunroof, topology, false, new Set(['heated_seats']));
  assert.equal(withoutFeature.available, false);
  assert.equal(withoutFeature.txDimmedReason, 'Needs Sunroof');
  assert.equal(withoutFeature.reasonKind, 'feature');

  const withFeature = getCommandAvailability(sunroof, topology, false, new Set(['sunroof']));
  assert.equal(withFeature.available, true);
});

test('buildCatalogFromSummary ignores invalid bus names and deduplicates', () => {
  const catalog = buildCatalogFromSummary(
    'v',
    [],
    [
      {
        id: 'mixed',
        name: 'Mixed',
        category: 'Test',
        domain: 'switch',
        controllable: true,
        rx_buses: ['M_CAN', 'bogus', 'm_can', 'b_can'],
        tx_buses: [],
      },
    ]
  );
  const cmd = catalog.commands[0];
  assert.deepEqual(cmd.network, { rx_buses: ['m_can', 'b_can'] });
});

test('MITM M-CAN + Relay I-CAN device info unlocks Remote Climate button and MITM catalog actions', () => {
  const info = {
    can0: 'm_can',
    can1: 'm_can',
    mitm_bridge_enabled: true,
    remote_buses: {
      i_can: { relay_id: 'aabbccddeeff', port: 0 as const },
    },
  };

  const topology = buildCanTopologyFromDeviceInfo(info);
  assert.ok(topology);
  assert.equal(topology.can0, 'm_can');
  assert.equal(topology.can1, 'm_can');
  assert.deepEqual(topology.remote_buses, { i_can: { relay_id: 'aabbccddeeff', port: 0 } });
  assert.equal(isBusConnected('i_can', topology), true);

  const mitmEnabled = buildMitmBridgeEnabledFromDeviceInfo(info, topology);
  assert.equal(mitmEnabled, true);

  // Remote Climate dock button is shown when parked with Relay I-CAN
  const dock = computeQuickDockVisibility({
    ignitionOn: false,
    gear: 'P',
    hasSunroof: false,
    hasICanWiring: isBusConnected('i_can', topology),
  });
  assert.equal(dock.showRemoteClimate, true);

  // Remote Climate command is available over M-CAN + Relay I-CAN
  const catalog = buildCatalogFromSummary('v', [], SUMMARY);
  const climate = catalog.commands.find((c) => c.id === 'remote_climate_tmu');
  const climateAvail = getCommandAvailability(climate, topology, mitmEnabled, new Set(), null);
  assert.equal(climateAvail.txAvailable, true);
  assert.equal(climateAvail.available, true);

  // MITM-required catalog entry (e.g. HUD Turn-by-Turn) is selectable when mitmEnabled is true
  const hudCmd = {
    id: 'hud_turn_by_turn_maneuver',
    name: 'HUD Turn-by-Turn',
    category: 'Navigation',
    roles: ['action'],
    network: {
      bus: 0,
      type: 'hud_nav',
      action_can_id: '0x4CC',
      mitm: { mode: 'on_demand', requirement: 'required' },
    },
  } as unknown as Command;
  const hudAvail = getCommandAvailability(hudCmd, topology, mitmEnabled, new Set(), null);
  assert.equal(hudAvail.mitmSatisfied, true);
  assert.equal(hudAvail.txAvailable, true);

  // Guard: mismatched ports or disabled MITM never report active MITM
  assert.equal(
    buildMitmBridgeEnabledFromDeviceInfo({ can0: 'm_can', can1: 'i_can', mitm_bridge_enabled: true }),
    false
  );
  assert.equal(
    buildMitmBridgeEnabledFromDeviceInfo({ can0: 'm_can', can1: 'm_can', mitm_bridge_enabled: false }),
    false
  );
  assert.equal(
    buildMitmBridgeEnabledFromDeviceInfo({ can0: 'm_can', can1: 'm_can' }),
    false
  );
});

test('resolveDevice12vGateConfig respects device cut-off settings, disabled state, and older firmware defaults', () => {
  // Older firmware omitting fields falls back to firmware defaults (enabled, 12.2V / 11.5V)
  assert.deepEqual(resolveDevice12vGateConfig({}), {
    min12vGateEnabled: true,
    min12vGateVoltage: 12.2,
    lowVbatCutoffVolts: 11.5,
  });

  // Custom enabled cut-off from device
  assert.deepEqual(
    resolveDevice12vGateConfig({
      min_12v_gate_enabled: true,
      min_12v_gate_voltage: 11.8,
      low_vbat_cutoff_volts: 11.2,
    }),
    {
      min12vGateEnabled: true,
      min12vGateVoltage: 11.8,
      lowVbatCutoffVolts: 11.2,
    }
  );

  // Explicitly disabled on device -> zero deep-sleep cutoff and gate disabled
  assert.deepEqual(
    resolveDevice12vGateConfig({
      min_12v_gate_enabled: false,
      min_12v_gate_voltage: 12.2,
      low_vbat_cutoff_volts: 11.5,
    }),
    {
      min12vGateEnabled: false,
      min12vGateVoltage: 12.2,
      lowVbatCutoffVolts: 0,
    }
  );

  // Older firmware reporting low_vbat_cutoff_volts === 0 without explicit boolean implies disabled
  assert.deepEqual(resolveDevice12vGateConfig({ low_vbat_cutoff_volts: 0 }), {
    min12vGateEnabled: false,
    min12vGateVoltage: 12.2,
    lowVbatCutoffVolts: 0,
  });
});

test('getVbatHealth and evaluatePowerGateStatus honor device 12V cut-off settings instead of static 12.2V', () => {
  // Custom lower cut-off (11.8V): 12.0V is NOT gated
  const lowerCfg = resolveDevice12vGateConfig({
    min_12v_gate_enabled: true,
    min_12v_gate_voltage: 11.8,
    low_vbat_cutoff_volts: 11.2,
  });
  const at12v = getVbatHealth(12.0, lowerCfg);
  assert.equal(at12v.gateWarning, undefined);
  const gateAt12v = evaluatePowerGateStatus(
    { vbat_volts: 12.0, power_tier: 'active', low_vbat_cutoff_volts: lowerCfg.lowVbatCutoffVolts },
    lowerCfg.min12vGateVoltage,
    null,
    lowerCfg.min12vGateEnabled
  );
  assert.equal(gateAt12v.is12vGated, false);

  // Below custom 11.8V cut-off: gated with exact 11.8V message
  const at116v = getVbatHealth(11.6, lowerCfg);
  assert.match(at116v.gateWarning ?? '', /11\.8V/);
  const gateAt116v = evaluatePowerGateStatus(
    { vbat_volts: 11.6, power_tier: 'active', low_vbat_cutoff_volts: lowerCfg.lowVbatCutoffVolts },
    lowerCfg.min12vGateVoltage,
    null,
    lowerCfg.min12vGateEnabled
  );
  assert.equal(gateAt116v.is12vGated, true);
  assert.equal(gateAt116v.badgeText, 'Paused — 12V battery at 11.6V, below the 11.8V cut-off');

  // Custom higher cut-off (12.6V): 12.5V is gated even though >= 12.4V
  const higherCfg = resolveDevice12vGateConfig({
    min_12v_gate_enabled: true,
    min_12v_gate_voltage: 12.6,
    low_vbat_cutoff_volts: 11.8,
  });
  const at125v = getVbatHealth(12.5, higherCfg);
  assert.equal(at125v.tone, 'warning');
  assert.match(at125v.gateWarning ?? '', /12\.6V/);

  // Disabled gate: never flags gate warning even at 11.4V
  const disabledCfg = resolveDevice12vGateConfig({ min_12v_gate_enabled: false });
  assert.equal(getVbatHealth(11.4, disabledCfg).gateWarning, undefined);
  const gateDisabled = evaluatePowerGateStatus(
    { vbat_volts: 11.4, power_tier: 'active', low_vbat_cutoff_volts: disabledCfg.lowVbatCutoffVolts },
    disabledCfg.min12vGateVoltage,
    null,
    disabledCfg.min12vGateEnabled
  );
  assert.equal(gateDisabled.is12vGateEnabled, false);
  assert.equal(gateDisabled.is12vGated, false);
});
