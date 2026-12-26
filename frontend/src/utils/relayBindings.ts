import type { VehicleBusId } from '../types/catalog';
import type { CanTopologyConfig, RemoteBusBindingConfig, RemoteBusesConfig } from '../types/settings';
import { EGMP_BUSES, isFdBus, type BusDefinition } from './busTopology';

function withBindings(topology: CanTopologyConfig, remote: RemoteBusesConfig): CanTopologyConfig {
  const { remote_buses: _drop, ...rest } = topology;
  // Always send remote_buses (even empty) so the device and preference merge clear removed bindings.
  return { ...rest, remote_buses: remote };
}

/** Logical bus currently bound to a relay port, if any. */
export function getBusForRelayPort(
  topology: CanTopologyConfig | null | undefined,
  relayId: string,
  port: number
): VehicleBusId | null {
  const remote = topology?.remote_buses ?? {};
  for (const bus of Object.keys(remote) as VehicleBusId[]) {
    const b = remote[bus];
    if (b && b.relay_id === relayId && b.port === port) return bus;
  }
  return null;
}

/** Binds `bus` to relay port (or clears the port when bus is 'none'); one binding per bus and per port. */
export function assignRelayPortBus(
  topology: CanTopologyConfig,
  relayId: string,
  port: 0 | 1,
  bus: VehicleBusId | 'none'
): CanTopologyConfig {
  const next: RemoteBusesConfig = {};
  for (const [k, v] of Object.entries(topology.remote_buses ?? {})) {
    const binding = v as RemoteBusBindingConfig | undefined;
    if (!binding) continue;
    if (binding.relay_id === relayId && binding.port === port) continue; // Port is being re-assigned
    next[k as VehicleBusId] = binding;
  }
  if (bus !== 'none') next[bus] = { relay_id: relayId, port };
  return withBindings(topology, next);
}

/** Removes every binding that points at a relay (used after unpair). */
export function stripRelayBindings(topology: CanTopologyConfig, relayId: string): CanTopologyConfig {
  const next: RemoteBusesConfig = {};
  for (const [k, v] of Object.entries(topology.remote_buses ?? {})) {
    const binding = v as RemoteBusBindingConfig | undefined;
    if (binding && binding.relay_id !== relayId) next[k as VehicleBusId] = binding;
  }
  return withBindings(topology, next);
}

export interface RelayPortBusOption {
  bus: BusDefinition;
  disabled: boolean;
  reason?: string;
}

/** Bus choices for a relay port: FD buses need an FD-capable port; locally wired buses are inert. */
export function getRelayPortBusOptions(
  topology: CanTopologyConfig | null | undefined,
  portSupportsFd: boolean
): RelayPortBusOption[] {
  return EGMP_BUSES.map(bus => {
    if (isFdBus(bus.id) && !portSupportsFd) {
      return { bus, disabled: true, reason: 'needs an FD-capable port' };
    }
    if (topology && (topology.can0 === bus.id || topology.can1 === bus.id)) {
      return { bus, disabled: true, reason: 'wired to a local port' };
    }
    return { bus, disabled: false };
  });
}
