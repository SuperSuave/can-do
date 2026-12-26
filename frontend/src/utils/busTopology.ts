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
import { getRelayReadyMap } from '../services/relayStore';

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
  for (const bus of Object.keys(topo.remote_buses ?? {})) {
    if (isVehicleBusId(bus)) connected.add(bus);
  }
  return connected;
}

/** True when the bus is carried only by a BLE relay (no local CAN port is wired to it). */
export function isRemoteOnlyBus(busId: VehicleBusId, topology?: CanTopologyConfig | null): boolean {
  const topo = getEffectiveTopology(topology);
  return topo.can0 !== busId && topo.can1 !== busId && Boolean(topo.remote_buses?.[busId]);
}

/**
 * True when `busId` is relay-only and its relay is known not to be READY.
 * `relayReady` is the relay_id -> READY map; null/undefined (not loaded yet) never reports offline.
 */
export function isRemoteBusOffline(
  busId: VehicleBusId,
  topology?: CanTopologyConfig | null,
  relayReady?: Record<string, boolean> | null
): boolean {
  if (!relayReady || !isRemoteOnlyBus(busId, topology)) return false;
  const binding = getEffectiveTopology(topology).remote_buses?.[busId];
  return Boolean(binding) && relayReady[binding!.relay_id] !== true;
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

export function isCommandTxCapable(cmd?: Command | null): boolean {
  if (!cmd) return false;
  if (Array.isArray(cmd.roles) && cmd.roles.includes('action')) return true;
  if (cmd.network?.action_can_id || cmd.action_can_id) return true;
  if (Array.isArray(cmd.network?.tx_buses) && cmd.network.tx_buses.length > 0) return true;
  const nt = cmd.network?.type;
  return (
    nt === 'can_tx' ||
    nt === 'can_rx_tx' ||
    nt === 'hud_nav' ||
    nt === 'track_popup' ||
    nt === 'precondition'
  );
}

export function isCommandRxCapable(cmd?: Command | null): boolean {
  if (!cmd) return false;
  if (Array.isArray(cmd.network?.rx_buses) && cmd.network.rx_buses.length > 0) return true;
  if (cmd.network?.state_can_id || cmd.state_can_id || (cmd as any).can_id) return true;
  if (
    Array.isArray(cmd.roles) &&
    cmd.roles.some(r => r === 'trigger' || r === 'condition' || (r as string) === 'state' || (r as string) === 'sensor')
  ) {
    return true;
  }
  const nt = cmd.network?.type;
  if (nt === 'can_rx' || nt === 'can_rx_tx') return true;
  return !isCommandTxCapable(cmd);
}

export function getCommandVehicleBus(cmd?: Command | null): VehicleBusId {
  const rxArr = cmd?.network?.rx_buses;
  if (Array.isArray(rxArr)) {
    const firstRx = rxArr.find((b): b is VehicleBusId => isVehicleBusId(b));
    if (firstRx) return firstRx;
  }
  const raw = cmd?.network?.vehicle_bus;
  if (isVehicleBusId(raw)) return raw;
  const txArr = cmd?.network?.tx_buses;
  if (Array.isArray(txArr)) {
    const firstTx = txArr.find((b): b is VehicleBusId => isVehicleBusId(b));
    if (firstTx) return firstTx;
  }
  return 'm_can';
}

export function getCommandRxBuses(cmd?: Command | null): VehicleBusId[] {
  const rxBuses = cmd?.network?.rx_buses;
  if (Array.isArray(rxBuses) && rxBuses.length > 0) {
    const valid = rxBuses.filter((b): b is VehicleBusId => isVehicleBusId(b));
    if (valid.length > 0) return Array.from(new Set(valid));
  }
  if (cmd && !isCommandRxCapable(cmd)) {
    return [];
  }
  return [getCommandVehicleBus(cmd)];
}

export function getCommandTxBuses(cmd?: Command | null): VehicleBusId[] {
  const txBuses = cmd?.network?.tx_buses;
  if (Array.isArray(txBuses)) {
    if (txBuses.length === 0) return [];
    const valid = txBuses.filter((b): b is VehicleBusId => isVehicleBusId(b));
    if (valid.length > 0) return Array.from(new Set(valid));
    return [];
  }
  if (cmd && !isCommandTxCapable(cmd)) {
    return [];
  }
  return [getCommandVehicleBus(cmd)];
}

export function getCommandRequiredTxBuses(cmd?: Command | null): VehicleBusId[] {
  const req = cmd?.network?.required_tx_buses;
  if (Array.isArray(req) && req.length > 0) {
    const valid = req.filter((b): b is VehicleBusId => isVehicleBusId(b));
    if (valid.length > 0) return Array.from(new Set(valid));
  }
  return [];
}

export function getCommandMitmBus(cmd?: Command | null): VehicleBusId {
  const rawMitmBus = cmd?.network?.mitm?.bus;
  if (isVehicleBusId(rawMitmBus)) return rawMitmBus;
  const tx = getCommandTxBuses(cmd);
  if (tx.length > 0) return tx[0];
  const rx = getCommandRxBuses(cmd);
  if (rx.length > 0) return rx[0];
  return getCommandVehicleBus(cmd);
}

export function formatBusListLabel(buses: readonly VehicleBusId[], separator = ' / '): string {
  if (!buses || buses.length === 0) return '—';
  return buses.map(b => getBusLabel(b, true)).join(separator);
}

export function areBusListsEqual(a: readonly VehicleBusId[], b: readonly VehicleBusId[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

export type CatalogBusFilterValue = 'all' | 'connected' | VehicleBusId;

/**
 * Role-aware Catalog bus filter matcher:
 * - Trigger / Condition -> checks `rx_buses`
 * - Action -> checks `tx_buses`
 * - All -> checks `rx_buses ∪ tx_buses`
 */
export function commandMatchesBusFilter(
  cmd: Command,
  busFilter: CatalogBusFilterValue,
  role: 'all' | 'trigger' | 'condition' | 'action',
  topology?: CanTopologyConfig | null
): boolean {
  if (!busFilter || busFilter === 'all') return true;
  const rx = getCommandRxBuses(cmd);
  const tx = getCommandTxBuses(cmd);
  const relevant: VehicleBusId[] =
    role === 'trigger' || role === 'condition'
      ? rx
      : role === 'action'
      ? tx
      : Array.from(new Set([...rx, ...tx]));

  if (relevant.length === 0) return false;

  if (busFilter === 'connected') {
    const connected = getConnectedBuses(topology);
    return relevant.some(b => connected.has(b));
  }
  return relevant.includes(busFilter);
}

export interface CommandAvailability {
  /** Backward-compatible overall availability (txAvailable when TX-capable, else rxAvailable). */
  available: boolean;
  /** Role-aware availability for RX roles (live sensors, Triggers, Conditions). */
  rxAvailable: boolean;
  /** Role-aware availability for TX roles (Actions, Dashboard controls). */
  txAvailable: boolean;
  /** First wired logical bus matching `rx_buses` (undefined if unwired or TX-only). */
  matchedRxBus?: VehicleBusId;
  /** First wired logical bus matching `tx_buses` (undefined if unwired or RX-only). */
  matchedTxBus?: VehicleBusId;
  /** All logical buses where state/RX frames are readable. */
  rxBuses: VehicleBusId[];
  /** Ordered logical buses where action/TX frames are accepted (empty for RX-only). */
  txBuses: VehicleBusId[];
  dimmedReason?: string;
  rxDimmedReason?: string;
  txDimmedReason?: string;
  warningBadge?: string;
  /** Set when the command works over a relay-carried bus whose relay is not READY (e.g. "I-CAN relay offline"). */
  relayOfflineBadge?: string;
  requiredBus: VehicleBusId;
  requiredBuses: VehicleBusId[];
  busWired: boolean;
  rxBusWired: boolean;
  txBusWired: boolean;
  missingBuses: VehicleBusId[];
  mitmBus?: VehicleBusId;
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

function formatPrettyFeature(reqFeature: string): string {
  return reqFeature
    .split('_')
    .map(part => (part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(' ');
}

export function getCommandAvailability(
  cmd: Command | null | undefined,
  topology?: CanTopologyConfig | null,
  mitmEnabled = false,
  equippedFeatures?: Set<string> | readonly string[] | null,
  relayReady: Record<string, boolean> | null | undefined = getRelayReadyMap()
): CommandAvailability {
  const rxBuses = getCommandRxBuses(cmd);
  const txBuses = getCommandTxBuses(cmd);
  const reqTxBuses = getCommandRequiredTxBuses(cmd);
  const isTxCapable = txBuses.length > 0 || reqTxBuses.length > 0;
  const isRxCapable = rxBuses.length > 0;
  const requiredBus = (reqTxBuses[0] ?? txBuses[0] ?? rxBuses[0]) ?? getCommandVehicleBus(cmd);
  const requiredBuses = isTxCapable ? (reqTxBuses.length > 0 ? reqTxBuses : txBuses) : rxBuses;

  const connected = getConnectedBuses(topology);
  const matchedRxBus = rxBuses.find(b => connected.has(b));
  const matchedTxBus = (txBuses.length > 0 ? txBuses : reqTxBuses).find(b => connected.has(b));
  const rxBusWired = isRxCapable ? Boolean(matchedRxBus) : true;
  const txBusWired = isTxCapable
    ? (reqTxBuses.length > 0 ? reqTxBuses.every(b => connected.has(b)) : Boolean(matchedTxBus))
    : false;
  const busWired = isTxCapable ? txBusWired : rxBusWired;
  const missingBuses = busWired ? [] : requiredBuses.filter(b => !connected.has(b));

  const rawMitmReq = cmd?.network?.mitm?.requirement;
  const mitmRequirement: MitmRequirement | undefined =
    rawMitmReq === 'required' || rawMitmReq === 'recommended' ? rawMitmReq : undefined;
  const mitmBus = mitmRequirement ? getCommandMitmBus(cmd) : undefined;
  const mitmSatisfied = !mitmRequirement || !mitmBus || isMitmActiveForBus(mitmBus, topology, mitmEnabled);

  const featureSet = normalizeFeatureSet(equippedFeatures);
  const reqFeature = cmd?.requires_feature;
  const featureMissing = Boolean(reqFeature && featureSet && !featureSet.has(reqFeature));
  const featureReason = featureMissing && reqFeature ? `Needs ${formatPrettyFeature(reqFeature)}` : undefined;

  const rxAvailable = !featureMissing && isRxCapable && rxBusWired;
  const txAvailable =
    !featureMissing &&
    isTxCapable &&
    txBusWired &&
    !(mitmRequirement === 'required' && !mitmSatisfied);

  let rxDimmedReason: string | undefined;
  if (featureReason) {
    rxDimmedReason = featureReason;
  } else if (isRxCapable && !rxBusWired) {
    rxDimmedReason = `Needs ${formatBusListLabel(rxBuses, ' or ')}`;
  }

  let txDimmedReason: string | undefined;
  let txReasonKind: CommandAvailability['reasonKind'] | undefined;
  if (featureReason) {
    txDimmedReason = featureReason;
    txReasonKind = 'feature';
  } else if (isTxCapable && !txBusWired) {
    const label = reqTxBuses.length > 0
      ? formatBusListLabel(missingBuses, ' + ')
      : formatBusListLabel(txBuses, ' or ');
    txDimmedReason = isRxCapable && rxBusWired ? `Needs ${label} to send` : `Needs ${label}`;
    txReasonKind = 'bus';
  } else if (isTxCapable && mitmRequirement === 'required' && !mitmSatisfied && mitmBus) {
    txDimmedReason = `Needs ${getBusLabel(mitmBus, true)} in-line bridge`;
    txReasonKind = 'mitm';
  }

  const warningBadge =
    isTxCapable && txAvailable && mitmRequirement === 'recommended' && !mitmSatisfied && mitmBus
      ? `${getBusLabel(mitmBus, true)} in-line bridge recommended`
      : undefined;

  const available = isTxCapable ? txAvailable : rxAvailable;
  const relayBuses: VehicleBusId[] = isTxCapable
    ? (reqTxBuses.length > 0 ? reqTxBuses : matchedTxBus ? [matchedTxBus] : [])
    : matchedRxBus
    ? [matchedRxBus]
    : [];
  const offlineRelayBus = available
    ? relayBuses.find(b => isRemoteBusOffline(b, topology, relayReady))
    : undefined;
  const relayOfflineBadge = offlineRelayBus ? `${getBusLabel(offlineRelayBus, true)} relay offline` : undefined;
  const dimmedReason = isTxCapable ? txDimmedReason : rxDimmedReason;
  const reasonKind: CommandAvailability['reasonKind'] | undefined = isTxCapable
    ? txReasonKind
    : featureMissing
    ? 'feature'
    : !rxBusWired
    ? 'bus'
    : undefined;

  return {
    available,
    rxAvailable,
    txAvailable,
    matchedRxBus,
    matchedTxBus,
    rxBuses,
    txBuses,
    dimmedReason,
    rxDimmedReason,
    txDimmedReason,
    warningBadge: warningBadge ?? relayOfflineBadge,
    relayOfflineBadge,
    requiredBus,
    requiredBuses,
    busWired,
    rxBusWired,
    txBusWired,
    missingBuses,
    mitmBus,
    mitmRequirement,
    mitmSatisfied,
    reasonKind,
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

export interface AutomationReadLike {
  source?: string;
  type?: string;
  source_command_id?: string;
  target_entity_id?: string;
  can_id?: string | number;
  bus?: number;
}

const NON_CAN_READ_SOURCES = new Set(['time', 'voltage', 'mqtt', 'ble', 'wifi', 'device', 'location']);
const NON_CAN_READ_TYPES = new Set([
  'time',
  'time_condition',
  'time_schedule',
  'voltage',
  'location',
  'triggered_by',
  'trigger',
  'device_state',
  'wifi',
  'wifi_condition',
  'wifi_event',
  'ble_button',
  'ble_key',
  'ble_device',
  'ble_beacon',
  'beacon',
  'ble_presence',
  'ble',
  'mqtt',
  'and',
  'or',
  'not',
]);

/**
 * Role-aware RX availability resolver for Automation Triggers & Conditions.
 * Evaluates strictly against `rx_buses` (never blocked by unwired `tx_buses` or TX MITM requirements).
 */
export function getAutomationReadAvailability(
  item: AutomationReadLike | null | undefined,
  catalog: Catalog | null | undefined,
  topology?: CanTopologyConfig | null,
  equippedFeatures?: Set<string> | readonly string[] | null
): CommandAvailability | null {
  if (!item) return null;
  if (item.source && NON_CAN_READ_SOURCES.has(item.source)) return null;
  if (item.type && NON_CAN_READ_TYPES.has(item.type)) return null;

  let matchedCmd = findCommandById(catalog, item.source_command_id || item.target_entity_id);
  if (!matchedCmd && item.can_id && catalog) {
    const targetHex = normalizeCanIdForLookup(item.can_id);
    if (targetHex) {
      matchedCmd = catalog.commands.find(cmd => {
        const stateHex = normalizeCanIdForLookup(cmd.network?.state_can_id || cmd.state_can_id || (cmd as any).can_id);
        return stateHex === targetHex;
      });
    }
  }

  if (matchedCmd) {
    const avail = getCommandAvailability(matchedCmd, topology, false, equippedFeatures);
    return {
      ...avail,
      available: avail.rxAvailable,
      dimmedReason: avail.rxDimmedReason,
      busWired: avail.rxBusWired,
      reasonKind: avail.rxAvailable ? undefined : avail.reasonKind === 'feature' ? 'feature' : 'bus',
    };
  }

  if (item.can_id) {
    const topo = getEffectiveTopology(topology);
    const busPort = item.bus ?? 0;
    const assigned = busPort === 1 ? topo.can1 : topo.can0;
    if (assigned === 'none') {
      return {
        available: false,
        rxAvailable: false,
        txAvailable: false,
        rxBuses: ['m_can'],
        txBuses: [],
        dimmedReason: `CAN ${busPort} is not connected`,
        rxDimmedReason: `CAN ${busPort} is not connected`,
        requiredBus: 'm_can',
        requiredBuses: ['m_can'],
        busWired: false,
        rxBusWired: false,
        txBusWired: false,
        missingBuses: ['m_can'],
        mitmSatisfied: true,
        reasonKind: 'bus',
      };
    }
    const resolvedBus: VehicleBusId = isVehicleBusId(assigned) ? assigned : 'm_can';
    return {
      available: true,
      rxAvailable: true,
      txAvailable: false,
      matchedRxBus: resolvedBus,
      rxBuses: [resolvedBus],
      txBuses: [],
      requiredBus: resolvedBus,
      requiredBuses: [resolvedBus],
      busWired: true,
      rxBusWired: true,
      txBusWired: false,
      missingBuses: [],
      mitmSatisfied: true,
    };
  }

  return null;
}

const NON_TX_ACTION_TYPES = new Set([
  'delay',
  'wait_for',
  'if_then',
  'if',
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
        tx_buses: ['m_can'],
        ...(builtInId === 'hud_turn_by_turn_maneuver'
          ? { mitm: { mode: 'on_demand', bus: 'm_can', direction: 'module_to_vehicle', requirement: 'required' as MitmRequirement } }
          : builtInId === 'cluster_track_popup_message' || builtInId === 'battery_preconditioning'
          ? { mitm: { mode: 'on_demand', bus: 'm_can', direction: 'module_to_vehicle', requirement: 'recommended' as MitmRequirement } }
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
        rxAvailable: false,
        txAvailable: false,
        rxBuses: [],
        txBuses: ['m_can'],
        dimmedReason: 'CAN 0 is not connected',
        txDimmedReason: 'CAN 0 is not connected',
        requiredBus: 'm_can',
        requiredBuses: ['m_can'],
        busWired: false,
        rxBusWired: false,
        txBusWired: false,
        missingBuses: ['m_can'],
        mitmSatisfied: true,
        reasonKind: 'bus',
      };
    }
    if (busPort === 1 && topo.can1 === 'none') {
      return {
        available: false,
        rxAvailable: false,
        txAvailable: false,
        rxBuses: [],
        txBuses: ['m_can'],
        dimmedReason: 'CAN 1 is not connected',
        txDimmedReason: 'CAN 1 is not connected',
        requiredBus: 'm_can',
        requiredBuses: ['m_can'],
        busWired: false,
        rxBusWired: false,
        txBusWired: false,
        missingBuses: ['m_can'],
        mitmSatisfied: true,
        reasonKind: 'bus',
      };
    }
    const assigned = busPort === 1 ? topo.can1 : topo.can0;
    const resolvedBus: VehicleBusId = isVehicleBusId(assigned) ? assigned : 'm_can';
    return {
      available: true,
      rxAvailable: false,
      txAvailable: true,
      matchedTxBus: resolvedBus,
      rxBuses: [],
      txBuses: [resolvedBus],
      requiredBus: resolvedBus,
      requiredBuses: [resolvedBus],
      busWired: true,
      rxBusWired: false,
      txBusWired: true,
      missingBuses: [],
      mitmSatisfied: true,
    };
  }

  return null;
}

export const MITM_MISMATCH_LOCK_REASON = 'The in-line bridge needs both ports on the same bus';
export const MITM_UNCUT_BUS_WARNING =
  'Turn on the in-line bridge (MITM) only if this bus is cut and wired in-line through CAN 0 and CAN 1. On an uncut Y-tap, it repeats messages and can cause bus errors.';
