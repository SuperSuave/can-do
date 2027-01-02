import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUS_ASLEEP_STALE_MS,
  deriveGlobalBlockingStates,
  evaluatePowerGateStatus,
  extractWiringFromSystemStatus,
  isAllConnectedBusesAsleep,
  isCanTransmitEnabled,
  isCommandSendingEnabled,
  SystemStatusSnapshot,
  toHardwareListenOnly,
  toSnifferMode,
} from './systemStatus.ts';
import type { CanTopologyConfig } from '../types/settings.ts';

const AUTO_PHY = { can0: 'auto' as const, can1: 'auto' as const };
const TOPO_M_ONLY: CanTopologyConfig = { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY };

function makeHealthyStatus(overrides: Partial<SystemStatusSnapshot> = {}): SystemStatusSnapshot {
  return {
    device: 'WiCAN-EB-S3 (Dual CAN FD)',
    target: 'esp32s3',
    dual_can: true,
    device_id: 'can-do-test',
    automations_enabled: true,
    sniffer_mode: false,
    hardware_listen_only: false,
    mitm_bridge_enabled: false,
    gvret_clients: 0,
    power_tier: 'active',
    low_vbat_cutoff_volts: 11.8,
    vbat_volts: 12.6,
    twai_state: 'running',
    tx_error_counter: 0,
    rx_error_counter: 0,
    rx_missed_count: 0,
    rx_overrun_count: 0,
    bus_error_count: 0,
    can0: {
      online: true,
      driver: 'twai',
      fd_capable: false,
      assigned_bus: 'm_can',
      tec: 0,
      rec: 0,
      bus_off: false,
      last_rx_age_ms: 120,
    },
    can1: {
      online: true,
      driver: 'mcp2518fd',
      fd_capable: true,
      assigned_bus: 'none',
      tec: 0,
      rec: 0,
      bus_off: false,
      last_rx_age_ms: null,
    },
    ...overrides,
  };
}

describe('systemStatus power gate & global blocking ribbon derivation', () => {
  it('ignores bench USB 0V readings and flags 12V safety gate below cutoff with exact badge wording', () => {
    // Bench USB power (0.0V) -> not gated
    const usb = evaluatePowerGateStatus({ vbat_volts: 0.0, power_tier: 'active' }, 12.2);
    assert.equal(usb.hasValid12vReading, false);
    assert.equal(usb.is12vGated, false);
    assert.equal(usb.isGated, false);
    assert.equal(usb.badgeText, null);

    // Real low 12V battery reading (12.0V < 12.2V cutoff) -> gated
    const low12v = evaluatePowerGateStatus({ vbat_volts: 12.0, power_tier: 'active' }, 12.2);
    assert.equal(low12v.hasValid12vReading, true);
    assert.equal(low12v.is12vGated, true);
    assert.equal(low12v.isGated, true);
    assert.equal(low12v.badgeText, 'Paused — 12V battery at 12.0V, below the 12.2V cut-off');

    // Healthy 12.6V reading -> clear
    const healthy = evaluatePowerGateStatus({ vbat_volts: 12.6, power_tier: 'active' }, 12.2);
    assert.equal(healthy.is12vGated, false);
    assert.equal(healthy.isGated, false);

    // Standby / Deep Sleep power tier -> gated even if 12V is above cutoff
    const standby = evaluatePowerGateStatus({ vbat_volts: 12.5, power_tier: 'standby' }, 12.2);
    assert.equal(standby.is12vGated, false);
    assert.equal(standby.isLowPowerTier, true);
    assert.equal(standby.isGated, true);
    assert.match(standby.badgeText || '', /Standby/i);
  });

  it('returns empty blocking ribbon when offline or all systems healthy', () => {
    assert.deepEqual(deriveGlobalBlockingStates(null, TOPO_M_ONLY, 12.2), []);
    assert.deepEqual(deriveGlobalBlockingStates(makeHealthyStatus(), TOPO_M_ONLY, 12.2), []);
  });

  it('surfaces Listen-Only, GVRET, Automations-Paused, 12V Gate, and Bus-Asleep states with recovery actions', () => {
    // Listen-Only / Sniffer
    const sniffer = deriveGlobalBlockingStates(
      makeHealthyStatus({ sniffer_mode: true }),
      TOPO_M_ONLY,
      12.2
    );
    assert.equal(sniffer.length, 1);
    assert.equal(sniffer[0].kind, 'listen_only');
    assert.equal(sniffer[0].actionLabel, 'Disable');

    // GVRET connected pauses automations without duplicating automations_paused banner
    const gvret = deriveGlobalBlockingStates(
      makeHealthyStatus({ gvret_clients: 1, automations_enabled: false }),
      TOPO_M_ONLY,
      12.2
    );
    assert.equal(gvret.length, 1);
    assert.equal(gvret[0].kind, 'gvret');
    assert.equal(gvret[0].actionLabel, 'Disconnect');

    // Automations paused (without GVRET)
    const paused = deriveGlobalBlockingStates(
      makeHealthyStatus({ automations_enabled: false }),
      TOPO_M_ONLY,
      12.2
    );
    assert.equal(paused.length, 1);
    assert.equal(paused[0].kind, 'automations_paused');
    assert.equal(paused[0].actionLabel, 'Resume');

    // 12V Gate + Bus Asleep
    const asleepAndLow = deriveGlobalBlockingStates(
      makeHealthyStatus({
        vbat_volts: 11.9,
        can0: {
          online: true,
          driver: 'twai',
          assigned_bus: 'm_can',
          tec: 0,
          rec: 0,
          bus_off: false,
          last_rx_age_ms: BUS_ASLEEP_STALE_MS + 5000,
        },
      }),
      TOPO_M_ONLY,
      12.2
    );
    assert.deepEqual(
      asleepAndLow.map(i => i.kind),
      ['vbat_gate', 'bus_asleep']
    );
    assert.equal(asleepAndLow[0].actionLabel, 'Power Settings');
    assert.match(asleepAndLow[1].message, /Vehicle is asleep/);
  });

  it('detects bus asleep only when all connected buses are stale', () => {
    const oneActive = makeHealthyStatus({
      can0: {
        online: true,
        driver: 'twai',
        assigned_bus: 'm_can',
        tec: 0,
        rec: 0,
        bus_off: false,
        last_rx_age_ms: 45_000,
      },
      can1: {
        online: true,
        driver: 'mcp2518fd',
        assigned_bus: 'b_can',
        tec: 0,
        rec: 0,
        bus_off: false,
        last_rx_age_ms: 500,
      },
    });
    assert.equal(isAllConnectedBusesAsleep(oneActive), false);
  });

  it('completely disables 12V gating and blocking banners when min12vGateEnabled is false', () => {
    const lowStatus = makeHealthyStatus({ vbat_volts: 11.1, low_vbat_cutoff_volts: 0 });

    // Gate disabled -> never flags 12V gate even when voltage is well below threshold
    const disabled = evaluatePowerGateStatus(lowStatus, 12.2, undefined, false);
    assert.equal(disabled.hasValid12vReading, true);
    assert.equal(disabled.is12vGateEnabled, false);
    assert.equal(disabled.is12vGated, false);
    assert.equal(disabled.isGated, false);
    assert.equal(disabled.badgeText, null);

    // Global blocking ribbon should omit vbat_gate when disabled
    const banners = deriveGlobalBlockingStates(lowStatus, TOPO_M_ONLY, 12.2, false);
    assert.deepEqual(banners, []);

    // Re-enabling immediately restores gating for the same low-voltage reading
    const reenabled = evaluatePowerGateStatus(lowStatus, 12.2, undefined, true);
    assert.equal(reenabled.is12vGateEnabled, true);
    assert.equal(reenabled.is12vGated, true);
    assert.equal(reenabled.badgeText, 'Paused — 12V battery at 11.1V, below the 12.2V cut-off');

    const reenabledBanners = deriveGlobalBlockingStates(lowStatus, TOPO_M_ONLY, 12.2, true);
    assert.deepEqual(
      reenabledBanners.map(i => i.kind),
      ['vbat_gate']
    );
  });

  it('extracts MITM M-CAN + Relay I-CAN wiring from /api/system/status snapshots', () => {
    const status = makeHealthyStatus({
      mitm_bridge_enabled: true,
      can0: {
        online: true,
        driver: 'mcp2518fd',
        assigned_bus: 'm_can',
        tec: 0,
        rec: 0,
        bus_off: false,
      },
      can1: {
        online: true,
        driver: 'mcp2518fd',
        assigned_bus: 'm_can',
        tec: 0,
        rec: 0,
        bus_off: false,
      },
      relays: {
        paired_count: 1,
        ready_count: 1,
        remote_buses: {
          i_can: { relay_id: 'AABBCCDDEEFF', port: 0, ready: true },
        },
      },
    });

    const extracted = extractWiringFromSystemStatus(status);
    assert.ok(extracted);
    assert.equal(extracted.can0, 'm_can');
    assert.equal(extracted.can1, 'm_can');
    assert.equal(extracted.mitm_bridge_enabled, true);
    assert.deepEqual(extracted.remote_buses, {
      i_can: { relay_id: 'aabbccddeeff', port: 0 },
    });
    assert.equal(extracted.signature, 'm_can|m_can|1|i_can:aabbccddeeff:0');
  });

  it('maps CAN ports and Bus Protection toggles so ON means active/sending and OFF means listen-only/read-only', () => {
    // Offline preview (status === null)
    assert.equal(isCanTransmitEnabled(null), false);
    assert.equal(isCommandSendingEnabled(null), true);

    // Online normal operation (running / Send and receive)
    const normal = makeHealthyStatus({ hardware_listen_only: false, sniffer_mode: false });
    assert.equal(isCanTransmitEnabled(normal), true);
    assert.equal(isCommandSendingEnabled(normal), true);

    // Online listen-only / read-only
    const listenOnly = makeHealthyStatus({ hardware_listen_only: true, sniffer_mode: true });
    assert.equal(isCanTransmitEnabled(listenOnly), false);
    assert.equal(isCommandSendingEnabled(listenOnly), false);

    // UI switch -> firmware flag round-trip inversion
    assert.equal(toHardwareListenOnly(true), false);
    assert.equal(toHardwareListenOnly(false), true);
    assert.equal(toSnifferMode(true), false);
    assert.equal(toSnifferMode(false), true);
  });
});
