import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Command } from '../types/catalog';
import { DEFAULT_CAN_TOPOLOGY, normalizeCanTopology, type CanTopologyConfig } from '../types/settings';
import {
  getCommandAvailability,
  getConnectedBuses,
  isRemoteBusOffline,
  isRemoteOnlyBus,
} from './busTopology';
import {
  assignRelayPortBus,
  getBusForRelayPort,
  getRelayPortBusOptions,
  stripRelayBindings,
} from './relayBindings';

const RELAY = 'aabbccddeeff';

const mitmTopo: CanTopologyConfig = {
  ...DEFAULT_CAN_TOPOLOGY,
  can0: 'm_can',
  can1: 'm_can',
  remote_buses: { i_can: { relay_id: RELAY, port: 0 } },
};

const icanCmd = {
  id: 'remote_charging_tmu',
  name: 'Remote Charging',
  category: 'test',
  type: 'action',
  roles: ['action'],
  network: { tx_buses: ['i_can'], required_tx_buses: ['i_can'] },
} as unknown as Command;

describe('remote_buses normalization', () => {
  it('keeps valid bindings and lowercases ids', () => {
    const t = normalizeCanTopology({
      ...DEFAULT_CAN_TOPOLOGY,
      remote_buses: { i_can: { relay_id: 'AABBCCDDEEFF', port: 0 } },
    });
    assert.deepEqual(t.remote_buses, { i_can: { relay_id: RELAY, port: 0 } });
  });

  it('drops malformed entries and omits the key when empty', () => {
    const t = normalizeCanTopology({
      ...DEFAULT_CAN_TOPOLOGY,
      remote_buses: {
        i_can: { relay_id: 'short', port: 0 },
        d_can: { relay_id: RELAY, port: 5 },
        bogus: { relay_id: RELAY, port: 0 },
      } as any,
    });
    assert.equal('remote_buses' in t, false);
  });
});

describe('remote buses in availability', () => {
  it('counts relay buses as connected without consuming local ports', () => {
    const connected = getConnectedBuses(mitmTopo);
    assert.ok(connected.has('m_can'));
    assert.ok(connected.has('i_can'));
    assert.equal(isRemoteOnlyBus('i_can', mitmTopo), true);
    assert.equal(isRemoteOnlyBus('m_can', mitmTopo), false);
  });

  it('unlocks I-CAN commands only once a relay is bound', () => {
    const local = { ...mitmTopo, remote_buses: undefined };
    assert.equal(getCommandAvailability(icanCmd, local, true, null, null).txAvailable, false);
    assert.equal(getCommandAvailability(icanCmd, mitmTopo, true, null, null).txAvailable, true);
  });

  it('shows "I-CAN relay offline" only when the relay is known not READY', () => {
    assert.equal(getCommandAvailability(icanCmd, mitmTopo, true, null, null).relayOfflineBadge, undefined);
    assert.equal(
      getCommandAvailability(icanCmd, mitmTopo, true, null, { [RELAY]: true }).relayOfflineBadge,
      undefined
    );
    const offline = getCommandAvailability(icanCmd, mitmTopo, true, null, { [RELAY]: false });
    assert.equal(offline.relayOfflineBadge, 'I-CAN relay offline');
    assert.equal(offline.warningBadge, 'I-CAN relay offline');
    assert.equal(offline.txAvailable, true);
    // Unknown relay id (not paired anymore) also counts as offline
    assert.equal(isRemoteBusOffline('i_can', mitmTopo, {}), true);
  });
});

describe('relay port assignment helpers', () => {
  it('assigns, reassigns and clears a relay port', () => {
    let t = assignRelayPortBus(DEFAULT_CAN_TOPOLOGY, RELAY, 0, 'i_can');
    assert.equal(getBusForRelayPort(t, RELAY, 0), 'i_can');
    t = assignRelayPortBus(t, RELAY, 0, 'd_can');
    assert.equal(getBusForRelayPort(t, RELAY, 0), 'd_can');
    assert.equal(t.remote_buses?.i_can, undefined);
    t = assignRelayPortBus(t, RELAY, 0, 'none');
    assert.deepEqual(t.remote_buses, {});
  });

  it('binds a bus to only one relay port', () => {
    let t = assignRelayPortBus(DEFAULT_CAN_TOPOLOGY, RELAY, 0, 'i_can');
    t = assignRelayPortBus(t, RELAY, 1, 'i_can');
    assert.equal(getBusForRelayPort(t, RELAY, 0), null);
    assert.equal(getBusForRelayPort(t, RELAY, 1), 'i_can');
  });

  it('strips all bindings of an unpaired relay and keeps others', () => {
    let t = assignRelayPortBus(DEFAULT_CAN_TOPOLOGY, RELAY, 0, 'i_can');
    t = assignRelayPortBus(t, '112233445566', 0, 'd_can');
    t = stripRelayBindings(t, RELAY);
    assert.deepEqual(t.remote_buses, { d_can: { relay_id: '112233445566', port: 0 } });
  });

  it('rejects FD buses on classic-only ports and locally wired buses', () => {
    const classic = getRelayPortBusOptions(mitmTopo, false);
    assert.equal(classic.find(o => o.bus.id === 'e_can')?.disabled, true);
    assert.equal(classic.find(o => o.bus.id === 'i_can')?.disabled, false);
    assert.equal(classic.find(o => o.bus.id === 'm_can')?.disabled, true);
    const fd = getRelayPortBusOptions(mitmTopo, true);
    assert.equal(fd.find(o => o.bus.id === 'e_can')?.disabled, false);
  });

  it('unlocks dual-bus remote_climate_tmu when M-CAN is local MITM and I-CAN is remote', () => {
    const climateCmd = {
      id: 'remote_climate_tmu',
      name: 'Remote Climate',
      category: 'Climate & Comfort',
      type: 'action',
      roles: ['action', 'sensor'],
      network: {
        vehicle_bus: 'i_can',
        rx_buses: ['i_can'],
        tx_buses: ['i_can'],
        required_tx_buses: ['m_can', 'i_can'],
      },
    } as unknown as Command;

    const noRelay = { ...mitmTopo, remote_buses: undefined };
    assert.equal(getCommandAvailability(climateCmd, noRelay, true, null, null).txAvailable, false);
    const ready = getCommandAvailability(climateCmd, mitmTopo, true, null, { [RELAY]: true });
    assert.equal(ready.txAvailable, true);
    assert.equal(ready.relayOfflineBadge, undefined);

    const offline = getCommandAvailability(climateCmd, mitmTopo, true, null, { [RELAY]: false });
    assert.equal(offline.txAvailable, true);
    assert.equal(offline.relayOfflineBadge, 'I-CAN relay offline');
    assert.equal(offline.warningBadge, 'I-CAN relay offline');
  });
});

