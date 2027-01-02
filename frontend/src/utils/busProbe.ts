import { CanPortBusId, Catalog, VehicleBusId } from '../types/catalog';
import { CanTopologyConfig } from '../types/settings';
import {
  getBusLabel,
  getCommandRxBuses,
  getCommandTxBuses,
  getCommandVehicleBus,
  isVehicleBusId,
} from './busTopology';

export interface BusProbePortData {
  online?: boolean;
  fd_capable?: boolean;
  assigned_bus?: string;
  last_rx_age_ms?: number | null;
  recent_frames?: number;
  recent_ids?: string[];
}

export type BusProbePopupOutcome =
  | 'none'
  | 'pending'
  | 'ack'
  | 'trigger_timeout'
  | 'isotp_failed';

export interface BusProbePopupStatus {
  seq?: number;
  outcome?: BusProbePopupOutcome;
  cluster_ack?: boolean;
  hud_ack?: boolean;
  cluster_tx_id?: string;
  cluster_fc_id?: string;
}

export interface BusProbeResponse {
  window_ms?: number;
  mitm_bridge_enabled?: boolean;
  can0?: BusProbePortData;
  can1?: BusProbePortData;
  popup_status?: BusProbePopupStatus;
}

export interface WiringToastPlan {
  shouldSend: boolean;
  title: string;
  subtitle: string;
  mcanMatched: boolean;
  icanAssigned: boolean;
  icanMatched: boolean;
}

export type PortVerificationStatus =
  | 'match'
  | 'mismatch'
  | 'traffic_unknown'
  | 'no_traffic'
  | 'unassigned'
  | 'offline';

export interface PortWiringVerification {
  port: 0 | 1;
  assignedBus: CanPortBusId;
  status: PortVerificationStatus;
  headline: string;
  detail: string;
  detectedBus?: VehicleBusId;
  matchedCount: number;
  totalRecentIds: number;
  matchedIds: string[];
  recentFrames: number;
  lastRxAgeMs: number | null;
}

export interface BusWiringVerificationReport {
  windowMs: number;
  can0: PortWiringVerification;
  can1: PortWiringVerification;
}

export interface CatalogBusIdIndex {
  idsByBus: Map<VehicleBusId, Set<string>>;
  busesById: Map<string, Set<VehicleBusId>>;
}

export function normalizeProbeCanId(raw?: string | number | null): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return `0x${Math.trunc(raw).toString(16).toUpperCase().padStart(3, '0')}`;
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) return null;
  const parsed = parseInt(cleaned, 16);
  if (Number.isNaN(parsed) || parsed < 0) return null;
  return `0x${parsed.toString(16).toUpperCase().padStart(3, '0')}`;
}

/**
 * Builds a lookup index mapping each E-GMP logical bus to its known CAN IDs
 * directly from `can_do_catalog.json` (Single Source of Truth).
 */
export function buildCatalogBusIdIndex(catalog?: Catalog | null): CatalogBusIdIndex {
  const idsByBus = new Map<VehicleBusId, Set<string>>();
  const busesById = new Map<string, Set<VehicleBusId>>();

  const addId = (bus: VehicleBusId, rawId?: string | number | null) => {
    const norm = normalizeProbeCanId(rawId);
    if (!norm) return;
    if (!idsByBus.has(bus)) idsByBus.set(bus, new Set());
    idsByBus.get(bus)!.add(norm);
    if (!busesById.has(norm)) busesById.set(norm, new Set());
    busesById.get(norm)!.add(bus);
  };

  for (const cmd of catalog?.commands || []) {
    const rxBuses = getCommandRxBuses(cmd);
    const txBuses = getCommandTxBuses(cmd);
    const fallbackBus = getCommandVehicleBus(cmd);
    const effectiveRx = rxBuses.length > 0 ? rxBuses : [fallbackBus];
    const effectiveTx = txBuses.length > 0 ? txBuses : [fallbackBus];

    const stateId = cmd.network?.state_can_id ?? cmd.state_can_id;
    const actionId = cmd.network?.action_can_id ?? cmd.action_can_id;

    for (const b of effectiveRx) {
      addId(b, stateId);
    }
    for (const b of effectiveTx) {
      addId(b, actionId);
    }
    for (const opt of cmd.options || []) {
      for (const step of opt.steps || []) {
        const stepId = step.can_id ?? step.action_can_id;
        if (!stepId) continue;
        // Multi-bus commands (e.g. remote_charging_tmu on I-CAN) may include
        // companion M-CAN wake frames explicitly tagged with bus: 0.
        if ((step as { bus?: number }).bus === 0) {
          addId('m_can', stepId);
        } else {
          for (const b of effectiveTx) {
            addId(b, stepId);
          }
        }
      }
    }
  }

  return { idsByBus, busesById };
}

function formatAgeBrief(ageMs: number): string {
  if (ageMs < 1000) return `${Math.max(0, Math.round(ageMs))}ms ago`;
  const sec = Math.floor(ageMs / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function formatSampleIds(ids: string[], limit = 4): string {
  if (ids.length === 0) return '';
  const shown = ids.slice(0, limit).join(', ');
  return ids.length > limit ? `${shown} +${ids.length - limit} more` : shown;
}

/**
 * Matches live per-port recent CAN IDs from `GET /api/can/bus_probe` against the
 * catalog's logical bus ID index and returns a clear wiring verification verdict.
 */
export function evaluateBusProbePort(
  port: 0 | 1,
  assignedBus: CanPortBusId,
  probePort: BusProbePortData | null | undefined,
  catalogOrIndex?: Catalog | CatalogBusIdIndex | null
): PortWiringVerification {
  const index: CatalogBusIdIndex =
    catalogOrIndex && 'idsByBus' in catalogOrIndex
      ? catalogOrIndex
      : buildCatalogBusIdIndex(catalogOrIndex as Catalog | null | undefined);

  const rawIds = Array.isArray(probePort?.recent_ids) ? probePort!.recent_ids! : [];
  const normalizedIds = Array.from(
    new Set(
      rawIds
        .map(id => normalizeProbeCanId(id))
        .filter((id): id is string => Boolean(id))
    )
  );
  const recentFrames =
    typeof probePort?.recent_frames === 'number' && Number.isFinite(probePort.recent_frames)
      ? Math.max(0, Math.trunc(probePort.recent_frames))
      : normalizedIds.length;
  const lastRxAgeMs =
    typeof probePort?.last_rx_age_ms === 'number' && Number.isFinite(probePort.last_rx_age_ms)
      ? probePort.last_rx_age_ms
      : null;

  // Score every logical bus present in the catalog against observed IDs
  const busScores: Array<{
    bus: VehicleBusId;
    matchedIds: string[];
    uniqueCount: number;
  }> = [];

  for (const [bus, busIdSet] of index.idsByBus.entries()) {
    const matchedIds: string[] = [];
    let uniqueCount = 0;
    for (const id of normalizedIds) {
      if (busIdSet.has(id)) {
        matchedIds.push(id);
        const ownerCount = index.busesById.get(id)?.size ?? 1;
        if (ownerCount === 1) uniqueCount++;
      }
    }
    if (matchedIds.length > 0) {
      busScores.push({ bus, matchedIds, uniqueCount });
    }
  }

  busScores.sort((a, b) => {
    if (b.uniqueCount !== a.uniqueCount) return b.uniqueCount - a.uniqueCount;
    if (b.matchedIds.length !== a.matchedIds.length) {
      return b.matchedIds.length - a.matchedIds.length;
    }
    // Prefer assignedBus on exact tie so we never report a false mismatch
    if (a.bus === assignedBus) return -1;
    if (b.bus === assignedBus) return 1;
    return a.bus.localeCompare(b.bus);
  });

  const bestScore = busScores[0];

  // Case 1: Port explicitly set to Not Connected
  if (assignedBus === 'none') {
    if (normalizedIds.length > 0 || recentFrames > 0) {
      if (bestScore) {
        const bestLabel = getBusLabel(bestScore.bus, true);
        return {
          port,
          assignedBus,
          status: 'mismatch',
          headline: `Traffic detected on CAN ${port} (looks like ${bestLabel}) — port is Not Connected`,
          detail: `Matched ${bestScore.matchedIds.length} of ${normalizedIds.length} live IDs (${formatSampleIds(bestScore.matchedIds)}). Assign CAN ${port} to ${bestLabel} if wired.`,
          detectedBus: bestScore.bus,
          matchedCount: bestScore.matchedIds.length,
          totalRecentIds: normalizedIds.length,
          matchedIds: bestScore.matchedIds,
          recentFrames,
          lastRxAgeMs,
        };
      }
      return {
        port,
        assignedBus,
        status: 'traffic_unknown',
        headline: `Traffic detected on CAN ${port} (${normalizedIds.length} IDs) — port is Not Connected`,
        detail: `Observed ${formatSampleIds(normalizedIds)}. Assign a vehicle bus if a harness is plugged into CAN ${port}.`,
        matchedCount: 0,
        totalRecentIds: normalizedIds.length,
        matchedIds: [],
        recentFrames,
        lastRxAgeMs,
      };
    }

    return {
      port,
      assignedBus,
      status: 'unassigned',
      headline: `CAN ${port} is Not Connected — no traffic heard`,
      detail: 'Unassigned port is quiet as expected.',
      matchedCount: 0,
      totalRecentIds: 0,
      matchedIds: [],
      recentFrames: 0,
      lastRxAgeMs,
    };
  }

  const assignedLabel = getBusLabel(assignedBus, true);

  // Case 2: Controller offline
  if (probePort && probePort.online === false) {
    return {
      port,
      assignedBus,
      status: 'offline',
      headline: `CAN ${port} controller is offline`,
      detail: `Assigned to ${assignedLabel}, but hardware transceiver is not initialized.`,
      matchedCount: 0,
      totalRecentIds: 0,
      matchedIds: [],
      recentFrames: 0,
      lastRxAgeMs,
    };
  }

  // Case 3: No recent traffic
  if (normalizedIds.length === 0 && recentFrames === 0) {
    return {
      port,
      assignedBus,
      status: 'no_traffic',
      headline: `No traffic heard on CAN ${port} — check harness or wake car`,
      detail:
        lastRxAgeMs !== null
          ? `Assigned to ${assignedLabel}. Last frame was ${formatAgeBrief(lastRxAgeMs)} (outside recent probe window).`
          : `Assigned to ${assignedLabel}. No CAN frames received on CAN ${port} yet.`,
      matchedCount: 0,
      totalRecentIds: 0,
      matchedIds: [],
      recentFrames: 0,
      lastRxAgeMs,
    };
  }

  // Case 4: Traffic detected on an assigned port
  const assignedScore = busScores.find(s => s.bus === assignedBus);
  const assignedMatches = assignedScore?.matchedIds.length ?? 0;

  if (
    assignedMatches > 0 &&
    (!bestScore || bestScore.bus === assignedBus || bestScore.matchedIds.length <= assignedMatches)
  ) {
    return {
      port,
      assignedBus,
      status: 'match',
      headline: `Traffic detected on CAN ${port} (matches ${assignedLabel})`,
      detail: `${assignedMatches} of ${normalizedIds.length} active IDs match ${assignedLabel} catalog signatures (${formatSampleIds(assignedScore!.matchedIds)}).`,
      detectedBus: isVehicleBusId(assignedBus) ? assignedBus : undefined,
      matchedCount: assignedMatches,
      totalRecentIds: normalizedIds.length,
      matchedIds: assignedScore!.matchedIds,
      recentFrames,
      lastRxAgeMs,
    };
  }

  if (bestScore && bestScore.bus !== assignedBus && bestScore.matchedIds.length > assignedMatches) {
    const bestLabel = getBusLabel(bestScore.bus, true);
    return {
      port,
      assignedBus,
      status: 'mismatch',
      headline: `Mismatch: CAN ${port} traffic looks like ${bestLabel}, not ${assignedLabel}`,
      detail: `Matched ${bestScore.matchedIds.length} ${bestLabel} catalog IDs (${formatSampleIds(bestScore.matchedIds)}) vs ${assignedMatches} for ${assignedLabel}.`,
      detectedBus: bestScore.bus,
      matchedCount: bestScore.matchedIds.length,
      totalRecentIds: normalizedIds.length,
      matchedIds: bestScore.matchedIds,
      recentFrames,
      lastRxAgeMs,
    };
  }

  // Traffic present, but no catalog IDs matched any bus (e.g. FD bus with no catalog signatures yet)
  const knownCountForAssigned = isVehicleBusId(assignedBus)
    ? index.idsByBus.get(assignedBus)?.size ?? 0
    : 0;
  return {
    port,
    assignedBus,
    status: 'traffic_unknown',
    headline: `Traffic detected on CAN ${port} (${normalizedIds.length} active IDs)`,
    detail:
      knownCountForAssigned === 0
        ? `Live frames heard (${formatSampleIds(normalizedIds)}), and the catalog has no ${assignedLabel} signature IDs yet to auto-confirm.`
        : `Live frames heard (${formatSampleIds(normalizedIds)}), but none matched known ${assignedLabel} catalog IDs — double-check wiring.`,
    matchedCount: 0,
    totalRecentIds: normalizedIds.length,
    matchedIds: [],
    recentFrames,
    lastRxAgeMs,
  };
}

export function evaluateBusProbeResponse(
  probe: BusProbeResponse,
  topology: CanTopologyConfig,
  catalog?: Catalog | null
): BusWiringVerificationReport {
  const index = buildCatalogBusIdIndex(catalog);
  return {
    windowMs: probe.window_ms ?? 5000,
    can0: evaluateBusProbePort(0, topology.can0, probe.can0, index),
    can1: evaluateBusProbePort(1, topology.can1, probe.can1, index),
  };
}

/**
 * Determines whether to send an active M-CAN cluster toast + chime after
 * passive bus probing, and chooses the confirmation copy based on M-CAN / I-CAN
 * verification status.
 */
export function planWiringToastVerification(
  report: BusWiringVerificationReport
): WiringToastPlan {
  const ports = [report.can0, report.can1];
  const mcanMatched = ports.some(p => p.assignedBus === 'm_can' && p.status === 'match');
  const icanAssigned = ports.some(p => p.assignedBus === 'i_can');
  const icanMatched = ports.some(p => p.assignedBus === 'i_can' && p.status === 'match');

  if (!mcanMatched) {
    return {
      shouldSend: false,
      title: '',
      subtitle: '',
      mcanMatched,
      icanAssigned,
      icanMatched,
    };
  }

  if (icanAssigned && icanMatched) {
    return {
      shouldSend: true,
      title: 'CAN Do Connected',
      subtitle: 'M-CAN & I-CAN OK',
      mcanMatched,
      icanAssigned,
      icanMatched,
    };
  }

  if (icanAssigned && !icanMatched) {
    return {
      shouldSend: true,
      title: 'M-CAN Verified',
      subtitle: 'Check I-CAN wiring',
      mcanMatched,
      icanAssigned,
      icanMatched,
    };
  }

  return {
    shouldSend: true,
    title: 'CAN Do Connected',
    subtitle: 'M-CAN Verified',
    mcanMatched,
    icanAssigned,
    icanMatched,
  };
}
