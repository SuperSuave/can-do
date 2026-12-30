import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import type { CanPortBusId, Catalog, Command, Vehicle, VehicleBusId } from '@frontend/types/catalog';
import { normalizeCanTopology, type CanTopologyConfig } from '@frontend/types/settings';
import { isMitmActive, isVehicleBusId } from '@frontend/utils/busTopology';
import type { CatalogSummaryEntity, DeviceInfo } from '../ble/protocol';

function collectValidBuses(raw: unknown): VehicleBusId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<VehicleBusId>();
  for (const item of raw) {
    if (typeof item === 'string' && isVehicleBusId(item)) {
      seen.add(item.toLowerCase() as VehicleBusId);
    }
  }
  return [...seen];
}

export function buildCatalogFromSummary(
  version: string,
  vehicles: Vehicle[],
  summary: CatalogSummaryEntity[]
): Catalog {
  const commands: Command[] = summary.map((ent) => {
    const rxBuses = collectValidBuses(ent.rx_buses);
    const txBuses = collectValidBuses(ent.tx_buses);
    const hasBusMetadata = rxBuses.length > 0 || txBuses.length > 0;
    return {
      id: ent.id,
      name: ent.name || ent.id,
      category: ent.category || 'General',
      roles: ent.controllable ? ['action', 'trigger'] : ['trigger'],
      ha_metadata: {
        name: ent.name || ent.id,
        domain: ent.domain || undefined,
      },
      ha_domain: ent.domain || undefined,
      options: (ent.options ?? []).map((label) => ({ label })),
      ...(ent.requires_feature ? { requires_feature: ent.requires_feature } : {}),
      ...(hasBusMetadata
        ? {
            network: {
              ...(rxBuses.length > 0 ? { rx_buses: rxBuses } : {}),
              ...(txBuses.length > 0 ? { tx_buses: txBuses } : {}),
            },
          }
        : {}),
    };
  });

  return {
    can_do_version: version || 'unknown',
    vehicles,
    commands,
  };
}

export const PRIMARY_DASHBOARD_ENTITY_IDS = {
  socPrimary: 'bms_display_soc',
  socFallback: 'cond_hv_battery_soc',
  vbatState: 'cond_aux_12v_battery',
  doorLocks: 'door_locks',
  remoteClimateCmd: 'remote_climate_tmu',
  remoteClimateState: 'remote_climate_state',
  chargePort: 'charge_port_door',
  preconditioningCmd: 'battery_preconditioning',
  preconditioningState: 'battery_preconditioning_state',
  driverSeat: 'drivers_seat_comfort',
  passengerSeat: 'passengers_seat_comfort',
  heatedWheel: 'heated_steering_wheel_toggle',
} as const;

export const PRIMARY_ENTITY_ID_SET = new Set<string>(Object.values(PRIMARY_DASHBOARD_ENTITY_IDS));

/**
 * Curated cockpit, Quick Access, and ABRP entity IDs synced over BLE state_sync
 * in compact batches so every displayed live metric arrives reliably without
 * hitting ESP32's single-response byte cap.
 */
export const DASHBOARD_SYNC_ENTITY_IDS: readonly string[] = [
  // Core hero & battery
  'bms_display_soc',
  'cond_hv_battery_soc',
  'cond_aux_12v_battery',
  'vehicle_gear_state',
  'cluster_vehicle_speed',
  'vehicle_odometer',
  'power_state',
  'ev_system_ready',
  'car_ready_state',
  // Closures & security
  'door_locks',
  'doors_status',
  'trunk',
  'hood',
  'charge_port_door',
  'front_windows',
  'driver_window',
  'passenger_window',
  'sunroof',
  'sunroof_blind',
  // Charging & BMS telemetry
  'cond_charging',
  'ev_charge_type_active',
  'ev_charge_cable_connected',
  'ev_charging_power',
  'remaining_charge_time_ac',
  'remaining_charge_time_dc',
  'remaining_charge_time_120v',
  'ev_distance_to_empty',
  'ac_charging_limit',
  'dc_charging_limit',
  'ac_charging_current_limit',
  'battery_preconditioning',
  'battery_preconditioning_state',
  'bms_hv_power_kw',
  'bms_hv_voltage',
  'bms_hv_current',
  'bms_cell_delta_mv',
  'bms_temp_min_c',
  'bms_temp_max_c',
  // Climate & comfort
  'remote_climate_state',
  'remote_climate_tmu',
  'climate_power',
  'climate_driver_temp',
  'climate_passenger_temp',
  'climate_blower_fan_status',
  'climate_blower_speed_direct',
  'climate_fan_speed_level',
  'climate_auto_mode',
  'climate_airflow_direction',
  'climate_driver_only_toggle',
  'climate_heat_toggle',
  'climate_ac_toggle',
  'climate_recirc_on',
  'climate_sync_toggle',
  'climate_rear_defrost',
  'climate_front_defrost',
  'climate_smart_ventilation',
  'climate_auto_defrost',
  'climate_after_blow',
  'drivers_seat_comfort',
  'passengers_seat_comfort',
  'rear_left_seat_comfort',
  'rear_right_seat_comfort',
  'heated_steering_wheel_toggle',
  // Environment, tires & lighting
  'outdoor_temperature',
  'tpms_pressure_fl',
  'tpms_pressure_fr',
  'tpms_pressure_rl',
  'tpms_pressure_rr',
  'headlight_mode',
  'hazard_lights',
  'ambient_light_colors',
  'ambient_light_brightness',
];

export function parsePercentValue(raw?: string): number | null {
  if (!raw) return null;
  const match = raw.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  if (Number.isNaN(val)) return null;
  return Math.max(0, Math.min(100, val));
}

export interface Device12vGateConfig {
  min12vGateEnabled: boolean;
  min12vGateVoltage: number;
  lowVbatCutoffVolts: number;
}

export const DEFAULT_MIN_12V_GATE_VOLTAGE = 12.2;
export const DEFAULT_LOW_VBAT_CUTOFF_VOLTS = 11.5;

/**
 * Resolves the active 12V protection cut-off settings reported by the CAN Do device.
 * Falls back cleanly to firmware defaults on older firmware that omits these fields,
 * and infers disabled state when older firmware reports low_vbat_cutoff_volts === 0
 * or min_12v_gate_voltage <= 0.
 */
export function resolveDevice12vGateConfig(
  info?: Pick<
    DeviceInfo,
    'min_12v_gate_enabled' | 'min_12v_gate_voltage' | 'low_vbat_cutoff_volts'
  > | null
): Device12vGateConfig {
  const rawVoltage =
    typeof info?.min_12v_gate_voltage === 'number' && Number.isFinite(info.min_12v_gate_voltage)
      ? info.min_12v_gate_voltage
      : undefined;
  const rawLowCutoff =
    typeof info?.low_vbat_cutoff_volts === 'number' && Number.isFinite(info.low_vbat_cutoff_volts)
      ? info.low_vbat_cutoff_volts
      : undefined;

  const min12vGateEnabled =
    typeof info?.min_12v_gate_enabled === 'boolean'
      ? info.min_12v_gate_enabled
      : rawVoltage !== undefined && rawVoltage <= 0
        ? false
        : rawLowCutoff !== undefined
          ? rawLowCutoff > 0
          : true;

  const min12vGateVoltage =
    rawVoltage !== undefined && rawVoltage > 0 ? rawVoltage : DEFAULT_MIN_12V_GATE_VOLTAGE;

  const lowVbatCutoffVolts = !min12vGateEnabled
    ? 0
    : rawLowCutoff !== undefined && rawLowCutoff >= 0
      ? rawLowCutoff
      : DEFAULT_LOW_VBAT_CUTOFF_VOLTS;

  return {
    min12vGateEnabled,
    min12vGateVoltage,
    lowVbatCutoffVolts,
  };
}

export function getVbatHealth(
  vbat: number,
  gateConfig?: Partial<Pick<Device12vGateConfig, 'min12vGateEnabled' | 'min12vGateVoltage'>>
): {
  label: string;
  tone: 'success' | 'warning' | 'danger';
  gateWarning?: string;
} {
  if (!Number.isFinite(vbat) || vbat <= 0) {
    return { label: 'Reading…', tone: 'warning' };
  }
  const gateEnabled = gateConfig?.min12vGateEnabled !== false;
  const gateVoltage =
    typeof gateConfig?.min12vGateVoltage === 'number' &&
    Number.isFinite(gateConfig.min12vGateVoltage) &&
    gateConfig.min12vGateVoltage > 0
      ? gateConfig.min12vGateVoltage
      : DEFAULT_MIN_12V_GATE_VOLTAGE;
  const isGated = gateEnabled && vbat < gateVoltage;

  if (vbat >= 12.4 && !isGated) {
    return { label: 'Healthy', tone: 'success' };
  }
  if (vbat >= 12.0) {
    return {
      label: 'Caution',
      tone: 'warning',
      gateWarning: isGated
        ? `Below ${gateVoltage.toFixed(1)}V cut-off — battery checks and remote climate may pause`
        : undefined,
    };
  }
  return {
    label: 'Low 12V',
    tone: 'danger',
    gateWarning: isGated
      ? `Below ${gateVoltage.toFixed(1)}V cut-off — remote commands gated to protect starter battery`
      : undefined,
  };
}

export function findCatalogEntity(
  catalog: CatalogSummaryEntity[],
  ...ids: string[]
): CatalogSummaryEntity | undefined {
  for (const id of ids) {
    const found = catalog.find((e) => e.id === id);
    if (found) return found;
  }
  return undefined;
}

/**
 * Builds the dongle's CAN wiring from BLE/LAN/MQTT device info.
 * Returns undefined when the wiring is unknown (older firmware or MQTT without status/info),
 * so the dashboard keeps Remote Climate visible instead of hiding it.
 */
export function buildCanTopologyFromDeviceInfo(
  info: Pick<DeviceInfo, 'can0' | 'can1' | 'mitm_bridge_enabled' | 'remote_buses'> | null | undefined
): CanTopologyConfig | undefined {
  if (!info) return undefined;
  const { can0, can1 } = info;
  if (typeof can0 !== 'string' || typeof can1 !== 'string') return undefined;
  const validCan0 = can0 === 'none' || isVehicleBusId(can0);
  const validCan1 = can1 === 'none' || isVehicleBusId(can1);
  if (!validCan0 || !validCan1) return undefined;
  return normalizeCanTopology(
    {
      can0: can0 as CanPortBusId,
      can1: can1 as CanPortBusId,
      ...(info.remote_buses ? { remote_buses: info.remote_buses } : {}),
    },
    info.mitm_bridge_enabled
  );
}

/**
 * Resolves whether the dual-CAN MITM bridge is active from device info + topology.
 */
export function buildMitmBridgeEnabledFromDeviceInfo(
  info: Pick<DeviceInfo, 'can0' | 'can1' | 'mitm_bridge_enabled' | 'remote_buses'> | null | undefined,
  topology?: CanTopologyConfig | null
): boolean {
  if (!info || info.mitm_bridge_enabled !== true) return false;
  const resolved = topology ?? buildCanTopologyFromDeviceInfo(info);
  return isMitmActive(resolved, true);
}

export function buildWebUiUrl(info: DeviceInfo | null): string | null {
  if (!info) return null;
  const ip = info.ip?.trim();
  if (ip) {
    return ip.startsWith('http://') || ip.startsWith('https://') ? ip : `http://${ip}`;
  }
  const mdns = info.mdns?.trim();
  if (info.wifi && mdns) {
    const host = mdns.endsWith('.local') ? mdns : `${mdns}.local`;
    return `http://${host}`;
  }
  return null;
}

export async function openExternalWebUi(url: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url, presentationStyle: 'popover' });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function celsiusToFahrenheit(c: number): number {
  return Math.round((c * 9) / 5 + 32);
}

export function formatTemperature(c: number, unitSystem: 'imperial' | 'metric'): string {
  if (unitSystem === 'imperial') {
    return `${celsiusToFahrenheit(c)}°F`;
  }
  return `${c.toFixed(1)}°C`;
}

export function rssiToBars(rssi: number): 1 | 2 | 3 | 4 {
  if (rssi >= -60) return 4;
  if (rssi >= -70) return 3;
  if (rssi >= -82) return 2;
  return 1;
}
