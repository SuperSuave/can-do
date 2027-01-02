import type { CanPortBusId } from '../types/catalog';
import {
  CanTopologyConfig,
  RemoteBusesConfig,
  RemoteClimateHandoffPreferences,
  normalizeRemoteBuses,
} from '../types/settings';
import { getEffectiveTopology, isVehicleBusId } from './busTopology';

export interface CanBusStatusSnapshot {
  online: boolean;
  driver: string;
  fd_capable?: boolean;
  assigned_bus?: string;
  mode?: string;
  listen_only?: boolean;
  tec: number;
  rec: number;
  bus_off: boolean;
  tx_fail?: number;
  rx_overflow?: number;
  last_rx_age_ms?: number | null;
}

export interface SystemStatusSnapshot {
  device?: string;
  target?: string;
  dual_can?: boolean;
  can0?: CanBusStatusSnapshot;
  can1?: CanBusStatusSnapshot;
  device_id: string;
  automations_enabled: boolean;
  sniffer_mode: boolean;
  hardware_listen_only: boolean;
  mitm_bridge_enabled?: boolean;
  gvret_clients: number;
  power_tier?: 'active' | 'standby' | 'deep_sleep' | string;
  min_12v_gate_enabled?: boolean;
  min_12v_gate_voltage?: number;
  low_vbat_cutoff_volts?: number;
  vbat_volts?: number;
  car_on_volts?: number;
  car_on_active?: boolean;
  twai_state: string;
  tx_error_counter: number;
  rx_error_counter: number;
  rx_missed_count: number;
  rx_overrun_count: number;
  bus_error_count: number;
  can_do_version?: string;
  free_heap?: number;
  internal_free_heap?: number;
  psram_free_heap?: number;
  uptime_sec?: number;
  time_synced?: boolean;
  time_source?: 'can_gps' | 'ntp' | 'http' | 'rtc' | 'none' | string;
  system_time?: string;
  epoch_time?: number;
  ntp_server?: string;
  timezone?: string;
  nvs_encrypted?: boolean;
  nvs_hw_encryption_supported?: boolean;
  efuse_free_key_slots?: number;
  nvs_hmac_key_slot?: number | null;
  relays?: {
    paired_count: number;
    ready_count: number;
    remote_buses?: Record<string, { relay_id: string; port: number; ready: boolean }>;
  };
  remote_climate_handoff?: RemoteClimateHandoffPreferences;
}

/**
 * Threshold (ms) after which a connected CAN bus with no RX frames is treated as asleep.
 */
export const BUS_ASLEEP_STALE_MS = 15_000;

/**
 * Minimum voltage reading considered a real vehicle 12V battery measurement
 * (matches firmware uds_engine.cpp guard `vbat > 5.0f` so USB-powered bench units at ~0V aren't falsely flagged).
 */
export const MIN_VALID_VBAT_READING_VOLTS = 5.0;

export type PowerTierNormalized = 'active' | 'standby' | 'deep_sleep';

export interface PowerGateStatus {
  vbatVolts: number | null;
  hasValid12vReading: boolean;
  minGateVoltage: number;
  is12vGateEnabled: boolean;
  is12vGated: boolean;
  powerTier: PowerTierNormalized;
  powerTierLabel: string;
  isLowPowerTier: boolean;
  isGated: boolean;
  badgeText: string | null;
  shortBadgeText: string | null;
}

export function normalizePowerTier(tier?: string | null): PowerTierNormalized {
  const lower = (tier || '').toLowerCase();
  if (lower === 'deep_sleep' || lower === 'deepsleep') return 'deep_sleep';
  if (lower === 'standby' || lower === 'sleep' || lower === 'modem_sleep') return 'standby';
  return 'active';
}

export function getPowerTierLabel(tier: PowerTierNormalized): string {
  switch (tier) {
    case 'deep_sleep':
      return 'Deep Sleep';
    case 'standby':
      return 'Standby';
    default:
      return 'Active';
  }
}

export function getTimeSyncSourceLabel(
  status?: Pick<SystemStatusSnapshot, 'time_source' | 'ntp_server'> | null
): string {
  switch ((status?.time_source || '').toLowerCase()) {
    case 'can_gps':
      return 'Vehicle GPS (0x4F0)';
    case 'ntp':
      return `NTP (${status?.ntp_server || 'pool.ntp.org'})`;
    case 'http':
      return 'Browser / Manual';
    case 'rtc':
      return 'RTC Memory';
    default:
      return status?.ntp_server || 'pool.ntp.org';
  }
}

export function evaluatePowerGateStatus(
  status?: Pick<SystemStatusSnapshot, 'vbat_volts' | 'power_tier' | 'low_vbat_cutoff_volts'> | null,
  min12vGateVoltage = 12.2,
  fallbackAux12v?: number | null,
  min12vGateEnabled = true
): PowerGateStatus {
  const gateCutoff =
    typeof min12vGateVoltage === 'number' && Number.isFinite(min12vGateVoltage)
      ? min12vGateVoltage
      : 12.2;
  const is12vGateEnabled = min12vGateEnabled !== false && gateCutoff > 0;

  const statusVbat =
    typeof status?.vbat_volts === 'number' && Number.isFinite(status.vbat_volts)
      ? status.vbat_volts
      : null;

  const auxFallback =
    typeof fallbackAux12v === 'number' && Number.isFinite(fallbackAux12v)
      ? fallbackAux12v
      : null;

  const vbatVolts =
    statusVbat !== null && statusVbat > MIN_VALID_VBAT_READING_VOLTS
      ? statusVbat
      : auxFallback !== null && auxFallback > MIN_VALID_VBAT_READING_VOLTS
      ? auxFallback
      : statusVbat;

  const hasValid12vReading = vbatVolts !== null && vbatVolts > MIN_VALID_VBAT_READING_VOLTS;
  const is12vGated = is12vGateEnabled && hasValid12vReading && vbatVolts < gateCutoff;

  const powerTier = normalizePowerTier(status?.power_tier);
  const powerTierLabel = getPowerTierLabel(powerTier);
  const isLowPowerTier = powerTier !== 'active';
  const isGated = is12vGated || isLowPowerTier;

  let badgeText: string | null = null;
  let shortBadgeText: string | null = null;

  if (is12vGated && vbatVolts !== null) {
    badgeText = `Paused — 12V battery at ${vbatVolts.toFixed(1)}V, below the ${gateCutoff.toFixed(1)}V cut-off`;
    shortBadgeText = `12V cut-off (${vbatVolts.toFixed(1)}V < ${gateCutoff.toFixed(1)}V)`;
  } else if (isLowPowerTier) {
    badgeText =
      powerTier === 'deep_sleep'
        ? 'Deep sleep — battery checks and remote climate paused'
        : 'Low-power standby — battery checks and remote climate paused';
    shortBadgeText = `${powerTierLabel} — sending and battery checks paused`;
  }

  return {
    vbatVolts,
    hasValid12vReading,
    minGateVoltage: gateCutoff,
    is12vGateEnabled,
    is12vGated,
    powerTier,
    powerTierLabel,
    isLowPowerTier,
    isGated,
    badgeText,
    shortBadgeText,
  };
}

export type BlockingBannerKind =
  | 'listen_only'
  | 'gvret'
  | 'automations_paused'
  | 'vbat_gate'
  | 'bus_asleep';

export interface GlobalBlockingBannerItem {
  kind: BlockingBannerKind;
  severity: 'danger' | 'warning' | 'info';
  message: string;
  actionLabel?: string;
}

/**
 * Check if all connected CAN channels reported in `/api/system/status` have stale/missing RX timestamps.
 */
export function isAllConnectedBusesAsleep(
  status?: SystemStatusSnapshot | null,
  topology?: CanTopologyConfig | null,
  staleThresholdMs = BUS_ASLEEP_STALE_MS
): boolean {
  if (!status) return false;
  const topo = getEffectiveTopology(topology, status.mitm_bridge_enabled);

  const channels: Array<{ ch?: CanBusStatusSnapshot; fallbackBus: string }> = [
    { ch: status.can0, fallbackBus: topo.can0 },
    { ch: status.can1, fallbackBus: topo.can1 },
  ];

  const connectedChannels = channels.filter(({ ch, fallbackBus }) => {
    if (!ch) return false;
    const assigned = ch.assigned_bus || fallbackBus;
    return assigned !== 'none' && ch.online !== false;
  });

  if (connectedChannels.length === 0) {
    // Fallback if firmware only reports power_tier without per-channel RX age
    return normalizePowerTier(status.power_tier) !== 'active';
  }

  const allStale = connectedChannels.every(({ ch }) => {
    const age = ch?.last_rx_age_ms;
    return age === null || age === undefined || age > staleThresholdMs;
  });

  return allStale;
}

/**
 * Derive all currently active blocking/advisory items for the Global Status Ribbon.
 * Returns an empty array when offline (`status === null`) or when all systems are normal.
 */
export function deriveGlobalBlockingStates(
  status?: SystemStatusSnapshot | null,
  topology?: CanTopologyConfig | null,
  min12vGateVoltage = 12.2,
  min12vGateEnabled = true
): GlobalBlockingBannerItem[] {
  if (!status) return [];

  const items: GlobalBlockingBannerItem[] = [];

  // 1. Listen-Only / Sniffer mode active
  if (status.sniffer_mode || status.hardware_listen_only) {
    const label =
      status.hardware_listen_only && status.sniffer_mode
        ? 'Listen-only and sniffer mode on — CAN Do is not sending messages'
        : status.hardware_listen_only
        ? 'Hardware listen-only mode on — CAN Do is not sending messages'
        : 'Sniffer mode on — CAN Do is not sending messages';
    items.push({
      kind: 'listen_only',
      severity: 'warning',
      message: label,
      actionLabel: 'Disable',
    });
  }

  // 2. SavvyCAN (GVRET) connected
  const gvretCount = typeof status.gvret_clients === 'number' ? status.gvret_clients : 0;
  if (gvretCount > 0) {
    items.push({
      kind: 'gvret',
      severity: 'warning',
      message: `SavvyCAN connected (${gvretCount}) — automations paused`,
      actionLabel: 'Disconnect',
    });
  }

  // 3. Automations master switch OFF (only if not already paused by GVRET)
  if (status.automations_enabled === false && gvretCount === 0) {
    items.push({
      kind: 'automations_paused',
      severity: 'warning',
      message: 'Automations are paused — rules will not run',
      actionLabel: 'Resume',
    });
  }

  // 4. 12V safety-gate triggered
  const powerGate = evaluatePowerGateStatus(status, min12vGateVoltage, undefined, min12vGateEnabled);
  if (powerGate.is12vGated && powerGate.badgeText) {
    items.push({
      kind: 'vbat_gate',
      severity: 'danger',
      message: powerGate.badgeText,
      actionLabel: 'Power Settings',
    });
  }

  // 5. CAN bus asleep
  if (isAllConnectedBusesAsleep(status, topology)) {
    items.push({
      kind: 'bus_asleep',
      severity: 'info',
      message: 'Vehicle is asleep — wake the car to send commands',
    });
  }

  return items;
}

export interface LiveDeviceWiringPatch {
  can0: CanPortBusId;
  can1: CanPortBusId;
  mitm_bridge_enabled?: boolean;
  remote_buses?: RemoteBusesConfig;
  signature: string;
}

function parsePortBus(raw: unknown): CanPortBusId | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'none') return 'none';
  return isVehicleBusId(norm) ? norm : undefined;
}

export function buildDeviceWiringSignature(
  can0: CanPortBusId,
  can1: CanPortBusId,
  mitmBridgeEnabled?: boolean,
  remoteBuses?: RemoteBusesConfig
): string {
  const remoteSig =
    remoteBuses === undefined
      ? 'undef'
      : Object.entries(remoteBuses)
          .filter(([, b]) => Boolean(b))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([bus, b]) => `${bus}:${b!.relay_id}:${b!.port}`)
          .join(',');
  return `${can0}|${can1}|${mitmBridgeEnabled === undefined ? 'u' : mitmBridgeEnabled ? '1' : '0'}|${remoteSig}`;
}

/**
 * Extracts authoritative CAN bus wiring, MITM bridge state, and BLE relay bindings
 * from `/api/system/status`. Returns null when the status snapshot does not carry bus wiring.
 */
export function extractWiringFromSystemStatus(
  status?: SystemStatusSnapshot | null
): LiveDeviceWiringPatch | null {
  if (!status) return null;
  const can0 = parsePortBus(status.can0?.assigned_bus);
  const can1 = parsePortBus(status.can1?.assigned_bus);
  if (!can0 && !can1) return null;
  const resolvedCan0: CanPortBusId = can0 ?? 'm_can';
  const resolvedCan1: CanPortBusId = can1 ?? 'none';
  const mitm_bridge_enabled =
    typeof status.mitm_bridge_enabled === 'boolean'
      ? status.mitm_bridge_enabled
      : undefined;
  const rawRemote = status.relays?.remote_buses;
  const remote_buses =
    rawRemote && typeof rawRemote === 'object' && !Array.isArray(rawRemote)
      ? normalizeRemoteBuses(rawRemote)
      : undefined;
  return {
    can0: resolvedCan0,
    can1: resolvedCan1,
    ...(mitm_bridge_enabled !== undefined ? { mitm_bridge_enabled } : {}),
    ...(remote_buses !== undefined ? { remote_buses } : {}),
    signature: buildDeviceWiringSignature(resolvedCan0, resolvedCan1, mitm_bridge_enabled, remote_buses),
  };
}

/**
 * UI toggle state for the CAN ports card:
 * ON when the device is online and not in hardware listen-only mode (e.g. `running` / `Normal`),
 * OFF when in hardware listen-only mode or offline preview.
 */
export function isCanTransmitEnabled(
  status?: Pick<SystemStatusSnapshot, 'hardware_listen_only'> | null
): boolean {
  return Boolean(status && !status.hardware_listen_only);
}

/** Converts the CAN transmit UI switch value back into the firmware `hardware_listen_only` flag. */
export function toHardwareListenOnly(canTransmitEnabled: boolean): boolean {
  return !canTransmitEnabled;
}

/**
 * UI toggle state for the Bus Protection card:
 * ON when sending commands is enabled (`Send and receive` / `Sending commands is on`),
 * OFF when read-only sniffer mode is active (`Read-only (no send)`).
 */
export function isCommandSendingEnabled(
  status?: Pick<SystemStatusSnapshot, 'sniffer_mode'> | null
): boolean {
  return !(status?.sniffer_mode ?? false);
}

/** Converts the send-and-receive UI switch value back into the firmware `sniffer_mode` flag. */
export function toSnifferMode(commandSendingEnabled: boolean): boolean {
  return !commandSendingEnabled;
}

