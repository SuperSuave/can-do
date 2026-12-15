import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import type { Catalog, Command, Vehicle } from '@frontend/types/catalog';
import type { CatalogSummaryEntity, DeviceInfo } from '../ble/protocol';

export function buildCatalogFromSummary(
  version: string,
  vehicles: Vehicle[],
  summary: CatalogSummaryEntity[]
): Catalog {
  const commands: Command[] = summary.map((ent) => ({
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
  }));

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
  doorLocksFallback: 'telematics_remote_door_locks',
  remoteClimateCmd: 'remote_climate_tmu',
  remoteClimateState: 'remote_climate_state',
  chargePort: 'charge_port_door',
  preconditioningCmd: 'battery_preconditioning',
  preconditioningState: 'battery_preconditioning_state',
  driverSeat: 'drivers_seat_comfort',
  passengerSeat: 'passengers_seat_comfort',
  comfortProfile: 'comfort_profile_seats_wheel',
} as const;

export const PRIMARY_ENTITY_ID_SET = new Set<string>(Object.values(PRIMARY_DASHBOARD_ENTITY_IDS));

export function parsePercentValue(raw?: string): number | null {
  if (!raw) return null;
  const match = raw.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  if (Number.isNaN(val)) return null;
  return Math.max(0, Math.min(100, val));
}

export function getVbatHealth(vbat: number): {
  label: string;
  tone: 'success' | 'warning' | 'danger';
  gateWarning?: string;
} {
  if (!Number.isFinite(vbat) || vbat <= 0) {
    return { label: 'Reading…', tone: 'warning' };
  }
  if (vbat >= 12.4) {
    return { label: 'Healthy', tone: 'success' };
  }
  if (vbat >= 12.0) {
    return {
      label: 'Caution',
      tone: 'warning',
      gateWarning: vbat < 12.2 ? 'Below 12.2V safety gate — UDS/remote climate may pause' : undefined,
    };
  }
  return {
    label: 'Low 12V',
    tone: 'danger',
    gateWarning: '12V battery low — remote commands gated to protect starter battery',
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
