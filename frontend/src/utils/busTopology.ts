import {
  CANONICAL_VEHICLE_BUS_IDS,
  Catalog,
  CanPortBusId,
  Command,
  MitmRequirement,
  VehicleBusId,
} from '../types/catalog';
import {
  CanTopologyConfig,
  DEFAULT_CAN_TOPOLOGY,
  normalizeCanTopology,
} from '../types/settings';
import { AutomationAction } from '../types/automation';

export type BusPhyMode = 'classic_500k' | 'can_fd_500k_2m';

export interface BusDefinition {
  id: VehicleBusId;
  label: string;
  shortLabel: string;
  isFd: boolean;
  defaultPhy: BusPhyMode;
  defaultPhyLabel: string;
  notes: string;
}

export const EGMP_BUSES: readonly BusDefinition[] = [
  {
    id: 'm_can',
    label: 'M-CAN',
    shortLabel: 'M-CAN',
    isFd: false,
    defaultPhy: 'classic_500k',
    defaultPhyLabel: 'Classic 500k',
    notes: 'Multimedia / Cluster / Climate (default)',
  },
  {
    id: 'b_can',
    label: 'B-CAN',
    shortLabel: 'B-CAN',
    isFd: false,
    defaultPhy: 'classic_500k',
    defaultPhyLabel: 'Classic 500k',
    notes: 'Body Control',
  },
  {
    id: 'i_can',
    label: 'I-CAN',
    shortLabel: 'I-CAN',
    isFd: false,
    defaultPhy: 'classic_500k',
    defaultPhyLabel: 'Classic 500k',
    notes: 'Interior',
  },
  {
    id: 'd_can',
    label: 'D-CAN (OBD-II Port)',
    shortLabel: 'D-CAN',
    isFd: false,
    defaultPhy: 'classic_500k',
    defaultPhyLabel: 'Classic 500k',
    notes: 'Diagnostic / OBD-II',
  },
  {
    id: 'c_can',
    label: 'C-CAN FD',
    shortLabel: 'C-CAN FD',
    isFd: true,
    defaultPhy: 'can_fd_500k_2m',
    defaultPhyLabel: 'CAN FD 500k/2M',
    notes: 'Chassis FD',
  },
  {
    id: 'e_can',
    label: 'E-CAN FD',
    shortLabel: 'E-CAN FD',
    isFd: true,
    defaultPhy: 'can_fd_500k_2m',
    defaultPhyLabel: 'CAN FD 500k/2M',
    notes: 'EV / ADAS FD',
  },
  {
    id: 'g_can',
    label: 'G-CAN FD',
    shortLabel: 'G-CAN FD',
    isFd: true,
    defaultPhy: 'can_fd_500k_2m',
    defaultPhyLabel: 'CAN FD 500k/2M',
    notes: 'Gateway FD',
  },
  {
    id: 'p_can',
    label: 'P-CAN FD',
    shortLabel: 'P-CAN FD',
    isFd: true,
    defaultPhy: 'can_fd_500k_2m',
    defaultPhyLabel: 'CAN FD 500k/2M',
    notes: 'Powertrain FD',
  },
] as const;

export const CLASSIC_EGMP_BUSES: readonly BusDefinition[] = EGMP_BUSES.filter(b => !b.isFd);
export const FD_EGMP_BUSES: readonly BusDefinition[] = EGMP_BUSES.filter(b => b.isFd);

export const NONE_BUS_OPTION = {
  id: 'none' as const,
  label: 'Not Connected',
  shortLabel: 'Not Connected',
  isFd: false,
  defaultPhyLabel: '—',
  notes: 'Unconnected channel',
};

export const BUS_BY_ID: Record<VehicleBusId, BusDefinition> = EGMP_BUSES.reduce(
  (acc, bus) => {
    acc[bus.id] = bus;
    return acc;
  },
  {} as Record<VehicleBusId, BusDefinition>
);

const VALID_VEHICLE_BUS_SET = new Set<string>(CANONICAL_VEHICLE_BUS_IDS);

export function isVehicleBusId(value?: string | null): value is VehicleBusId {
  return typeof value === 'string' && VALID_VEHICLE_BUS_SET.has(value.toLowerCase());
}

export function getBusDefinition(busId?: string | null): BusDefinition | null {
  if (!busId) return null;
  const key = busId.toLowerCase();
  return isVehicleBusId(key) ? BUS_BY_ID[key] : null;
}

export function getBusLabel(busId?: string | null, short = false): string {
  if (!busId || busId === 'none') return NONE_BUS_OPTION.label;
  const def = getBusDefinition(busId);
  if (!def) return String(busId).toUpperCase();
  return short ? def.shortLabel : def.label;
}

export function isFdBus(busId?: string | null): boolean {
  const def = getBusDefinition(busId);
  return def ? def.isFd : false;
}

export function hasTwaiFdConflict(busId?: string | null, fdCapable?: boolean): boolean {
  return fdCapable === false && isFdBus(busId);
}

export function getEffectiveTopology(
  topology?: CanTopologyConfig | null,
  mitmEnabled?: boolean
): CanTopologyConfig {
  return normalizeCanTopology(topology ?? DEFAULT_CAN_TOPOLOGY, mitmEnabled);
}

export function getConnectedBuses(topology?: CanTopologyConfig | null): Set<VehicleBusId> {
  const topo = getEffectiveTopology(topology);
  const connected = new Set<VehicleBusId>();
  if (topo.can0 !== 'none' && isVehicleBusId(topo.can0)) {
    connected.add(topo.can0);
  }
  if (topo.can1 !== 'none' && isVehicleBusId(topo.can1)) {
    connected.add(topo.can1);
  }
  return connected;
}

export function isBusConnected(busId: VehicleBusId, topology?: CanTopologyConfig | null): boolean {
  return getConnectedBuses(topology).has(busId);
}

export function getPortsForBus(busId: VehicleBusId, topology?: CanTopologyConfig | null): (0 | 1)[] {
  const topo = getEffectiveTopology(topology);
  const ports: (0 | 1)[] = [];
  if (topo.can0 === busId) ports.push(0);
  if (topo.can1 === busId) ports.push(1);
  return ports;
}

export function isMitmEligible(topology?: CanTopologyConfig | null): boolean {
  const topo = getEffectiveTopology(topology);
  return topo.can0 !== 'none' && topo.can0 === topo.can1;
}

export function isMitmActive(
  topology?: CanTopologyConfig | null,
  mitmEnabled?: boolean
): boolean {
  return Boolean(mitmEnabled) && isMitmEligible(topology);
}

export function isMitmActiveForBus(
  busId: VehicleBusId,
  topology?: CanTopologyConfig | null,
  mitmEnabled?: boolean
): boolean {
  const topo = getEffectiveTopology(topology, mitmEnabled);
  return Boolean(mitmEnabled) && topo.can0 === busId && topo.can1 === busId;
}

export interface ChannelStatusLike {
  assigned_bus?: string;
  online?: boolean;
  bus_off?: boolean;
  listen_only?: boolean;
  fd_capable?: boolean;
}

export interface ChannelChipSummary {
  can0Bus: CanPortBusId;
  can1Bus: CanPortBusId;
  isMitmPair: boolean;
  can0Side?: 'Vehicle' | 'Module';
  can1Side?: 'Vehicle' | 'Module';
  can0Label: string;
  can1Label: string;
  mitmBannerLabel?: string;
}

export function getChannelChipSummary(
  topology?: CanTopologyConfig | null,
  mitmEnabled?: boolean,
  can0Status?: ChannelStatusLike | null,
  can1Status?: ChannelStatusLike | null
): ChannelChipSummary {
  const topo = getEffectiveTopology(topology, mitmEnabled);
  const can0Bus: CanPortBusId =
    can0Status?.assigned_bus &&
    (can0Status.assigned_bus === 'none' || isVehicleBusId(can0Status.assigned_bus))
      ? (can0Status.assigned_bus as CanPortBusId)
      : topo.can0;
  const can1Bus: CanPortBusId =
    can1Status?.assigned_bus &&
    (can1Status.assigned_bus === 'none' || isVehicleBusId(can1Status.assigned_bus))
      ? (can1Status.assigned_bus as CanPortBusId)
      : topo.can1;

  const isMitmPair = Boolean(mitmEnabled) && can0Bus !== 'none' && can0Bus === can1Bus;
  const c0Short = getBusLabel(can0Bus, true);
  const c1Short = getBusLabel(can1Bus, true);

  if (isMitmPair) {
    const can0Side: 'Vehicle' | 'Module' = topo.mitm_vehicle_port === 1 ? 'Module' : 'Vehicle';
    const can1Side: 'Vehicle' | 'Module' = can0Side === 'Vehicle' ? 'Module' : 'Vehicle';
    const can0Label = `C0 · ${c0Short} (${can0Side})`;
    const can1Label = `C1 · ${c1Short} (${can1Side})`;
    return {
      can0Bus,
      can1Bus,
      isMitmPair: true,
      can0Side,
      can1Side,
      can0Label,
      can1Label,
      mitmBannerLabel: `${can0Label} ⇄ ${can1Label}`,
    };
  }

  return {
    can0Bus,
    can1Bus,
    isMitmPair: false,
    can0Label: `C0 · ${c0Short}`,
    can1Label: `C1 · ${c1Short}`,
  };
}

export function getCommandVehicleBus(cmd?: Command | null): VehicleBusId {
  const raw = cmd?.network?.vehicle_bus;
  if (isVehicleBusId(raw)) return raw;
  return 'm_can';
}

export function getCommandTxBuses(cmd?: Command | null): VehicleBusId[] {
  const txBuses = cmd?.network?.tx_buses;
  if (Array.isArray(txBuses) && txBuses.length > 0) {
    const valid = txBuses.filter((b): b is VehicleBusId => isVehicleBusId(b));
    if (valid.length > 0) return Array.from(new Set(valid));
  }
  return [getCommandVehicleBus(cmd)];
}

export interface CommandAvailability {
  available: boolean;
  dimmedReason?: string;
  warningBadge?: string;
  requiredBus: VehicleBusId;
  requiredBuses: VehicleBusId[];
  busWired: boolean;
  missingBuses: VehicleBusId[];
  mitmRequirement?: MitmRequirement;
  mitmSatisfied: boolean;
  reasonKind?: 'bus' | 'mitm' | 'feature';
}

function normalizeFeatureSet(
  equippedFeatures?: Set<string> | readonly string[] | null
): Set<string> | null {
  if (!equippedFeatures) return null;
  if (equippedFeatures instanceof Set) return equippedFeatures;
  return new Set(equippedFeatures);
}

export function getCommandAvailability(
  cmd: Command | null | undefined,
  topology?: CanTopologyConfig | null,
  mitmEnabled = false,
  equippedFeatures?: Set<string> | readonly string[] | null
): CommandAvailability {
  const requiredBus = getCommandVehicleBus(cmd);
  const requiredBuses = getCommandTxBuses(cmd);
  const connected = getConnectedBuses(topology);
  const missingBuses = requiredBuses.filter(bus => !connected.has(bus));
  const busWired = missingBuses.length === 0;

  const mitmRequirement: MitmRequirement | undefined = cmd?.network?.mitm?.requirement;
  const mitmSatisfied = !mitmRequirement || isMitmActiveForBus(requiredBus, topology, mitmEnabled);

  // 1. Optional equipped-feature check (used when vehicle trim features are supplied)
  const featureSet = normalizeFeatureSet(equippedFeatures);
  const reqFeature = cmd?.requires_feature;
  if (reqFeature && featureSet && !featureSet.has(reqFeature)) {
    const prettyFeature = reqFeature
      .split('_')
      .map(part => (part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
      .join(' ');
    return {
      available: false,
      dimmedReason: `Requires ${prettyFeature}`,
      requiredBus,
      requiredBuses,
      busWired,
      missingBuses,
      mitmRequirement,
      mitmSatisfied,
      reasonKind: 'feature',
    };
  }

  // 2. Bus wiring check
  if (!busWired) {
    const missingLabel = missingBuses.map(b => getBusLabel(b, true)).join(' + ');
    return {
      available: false,
      dimmedReason: `Requires ${missingLabel}`,
      requiredBus,
      requiredBuses,
      busWired: false,
      missingBuses,
      mitmRequirement,
      mitmSatisfied,
      reasonKind: 'bus',
    };
  }

  // 3. MITM requirement check
  if (mitmRequirement === 'required' && !mitmSatisfied) {
    return {
      available: false,
      dimmedReason: `Requires ${getBusLabel(requiredBus, true)} MITM`,
      requiredBus,
      requiredBuses,
      busWired: true,
      missingBuses: [],
      mitmRequirement,
      mitmSatisfied: false,
      reasonKind: 'mitm',
    };
  }

  if (mitmRequirement === 'recommended' && !mitmSatisfied) {
    return {
      available: true,
      warningBadge: `${getBusLabel(requiredBus, true)} MITM recommended`,
      requiredBus,
      requiredBuses,
      busWired: true,
      missingBuses: [],
      mitmRequirement,
      mitmSatisfied: false,
    };
  }

  return {
    available: true,
    requiredBus,
    requiredBuses,
    busWired: true,
    missingBuses: [],
    mitmRequirement,
    mitmSatisfied,
  };
}

export function resolveBuiltInActionCommandId(actionType?: string): string | null {
  switch (actionType) {
    case 'hud_nav':
    case 'nav':
      return 'hud_turn_by_turn_maneuver';
    case 'track_popup':
    case 'popup':
      return 'cluster_track_popup_message';
    case 'precondition':
      return 'battery_preconditioning';
    case 'climate_target':
    case 'remote_climate':
      return 'remote_climate_tmu';
    default:
      return null;
  }
}

export function findCommandById(
  catalog: Catalog | null | undefined,
  commandId?: string | null
): Command | undefined {
  if (!catalog || !commandId) return undefined;
  return catalog.commands.find(c => c.id === commandId);
}

function normalizeCanIdForLookup(id?: string | number | null): string {
  if (id === undefined || id === null) return '';
  if (typeof id === 'number') return `0x${id.toString(16).toUpperCase()}`;
  const trimmed = String(id).trim();
  if (!trimmed) return '';
  const cleaned = trimmed.replace(/^0x/i, '');
  const parsed = parseInt(cleaned, 16);
  if (Number.isNaN(parsed)) return trimmed.toUpperCase();
  return `0x${parsed.toString(16).toUpperCase()}`;
}

export type AutomationActionLike = Partial<AutomationAction> & { type: AutomationAction['type'] };

export function resolveCatalogCommandForAutomationAction(
  act: AutomationActionLike,
  catalog?: Catalog | null
): Command | undefined {
  if (!catalog) return undefined;

  const builtInId = resolveBuiltInActionCommandId(act.type);
  if (builtInId) {
    const found = findCommandById(catalog, builtInId);
    if (found) return found;
  }

  const directId = act.source_command_id || act.entity_id || act.target_command_id;
  if (directId) {
    const found = findCommandById(catalog, directId);
    if (found) return found;
  }

  if (act.can_id) {
    const targetHex = normalizeCanIdForLookup(act.can_id);
    if (targetHex) {
      const byCanId = catalog.commands.find(cmd => {
        const actionHex = normalizeCanIdForLookup(cmd.network?.action_can_id || cmd.action_can_id);
        const stateHex = normalizeCanIdForLookup(cmd.network?.state_can_id || cmd.state_can_id);
        return actionHex === targetHex || stateHex === targetHex;
      });
      if (byCanId) return byCanId;
    }
  }

  return undefined;
}

const NON_TX_ACTION_TYPES = new Set([
  'delay',
  'wait_for',
  'if_then',
  'choose',
  'repeat_until',
  'webhook',
]);

export function getAutomationActionAvailability(
  act: AutomationActionLike,
  catalog: Catalog | null | undefined,
  topology?: CanTopologyConfig | null,
  mitmEnabled = false,
  equippedFeatures?: Set<string> | readonly string[] | null
): CommandAvailability | null {
  if (!act || NON_TX_ACTION_TYPES.has(act.type)) return null;

  const matchedCmd = resolveCatalogCommandForAutomationAction(act, catalog);
  if (matchedCmd) {
    return getCommandAvailability(matchedCmd, topology, mitmEnabled, equippedFeatures);
  }

  // Fallback for built-in action types if catalog is not yet loaded
  const builtInId = resolveBuiltInActionCommandId(act.type);
  if (builtInId) {
    const synthCmd: Command = {
      id: builtInId,
      name: builtInId,
      category: 'built_in',
      type: 'action',
      roles: ['action'],
      network: {
        vehicle_bus: 'm_can',
        ...(builtInId === 'hud_turn_by_turn_maneuver'
          ? { mitm: { mode: 'on_demand', requirement: 'required' as MitmRequirement } }
          : builtInId === 'cluster_track_popup_message' || builtInId === 'battery_preconditioning'
          ? { mitm: { mode: 'on_demand', requirement: 'recommended' as MitmRequirement } }
          : {}),
      },
    };
    return getCommandAvailability(synthCmd, topology, mitmEnabled, equippedFeatures);
  }

  // Raw custom can_tx action: check whether the specified physical port (or any port) is connected
  if (act.type === 'can_tx' || act.type === 'entity_command' || act.type === 'transmit') {
    const topo = getEffectiveTopology(topology, mitmEnabled);
    const busPort = act.bus ?? 0;
    if (busPort === 0 && topo.can0 === 'none') {
      return {
        available: false,
        dimmedReason: 'CAN 0 is not connected',
        requiredBus: 'm_can',
        requiredBuses: ['m_can'],
        busWired: false,
        missingBuses: ['m_can'],
        mitmSatisfied: true,
        reasonKind: 'bus',
      };
    }
    if (busPort === 1 && topo.can1 === 'none') {
      return {
        available: false,
        dimmedReason: 'CAN 1 is not connected',
        requiredBus: 'm_can',
        requiredBuses: ['m_can'],
        busWired: false,
        missingBuses: ['m_can'],
        mitmSatisfied: true,
        reasonKind: 'bus',
      };
    }
    const assigned = busPort === 1 ? topo.can1 : topo.can0;
    const resolvedBus: VehicleBusId = isVehicleBusId(assigned) ? assigned : 'm_can';
    return {
      available: true,
      requiredBus: resolvedBus,
      requiredBuses: [resolvedBus],
      busWired: true,
      missingBuses: [],
      mitmSatisfied: true,
    };
  }

  return null;
}

export const MITM_MISMATCH_LOCK_REASON = 'MITM requires both ports inline on the same bus';
export const MITM_UNCUT_BUS_WARNING =
  'Only enable MITM Bridge if this bus is physically cut and wired inline through CAN 0 and CAN 1. Enabling on an uncut Y-tap echoes frames and can trigger bus errors.';
