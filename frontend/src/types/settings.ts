/**
 * User Preferences & Update Configuration Data Structures
 */

import { resolveDeviceBaseUrl } from '../utils/hostUtils';
import {
  createPreferencesSyncScheduler,
  type PreferencesSyncCallback,
} from '../utils/preferencesSync';
import { detectBrowserTimezone, normalizeTimezoneId } from '../utils/timezone';
import { CanPortBusId, CANONICAL_VEHICLE_BUS_IDS, VehicleBusId } from './catalog';

export type UpdatePolicy = 'auto' | 'prompt' | 'manual';

export type CanPhyModeOverride = 'auto' | 'classic_500k' | 'can_fd_500k_2m';

export interface CanPhyOverrideConfig {
  can0: CanPhyModeOverride;
  can1: CanPhyModeOverride;
}

export interface RemoteBusBindingConfig {
  /** 12-char lowercase hex relay id (base eFuse MAC) */
  relay_id: string;
  /** Port on the relay (0 or 1) */
  port: 0 | 1;
}

export type RemoteBusesConfig = Partial<Record<VehicleBusId, RemoteBusBindingConfig>>;

export interface CanTopologyConfig {
  can0: CanPortBusId;
  can1: CanPortBusId;
  mitm_vehicle_port: 0 | 1;
  phy_override: CanPhyOverrideConfig;
  /** Logical buses carried by paired BLE relays (local can0/can1 always win). Omitted when empty. */
  remote_buses?: RemoteBusesConfig;
}

export interface FeatureOverridesConfig {
  add: string[];
  remove: string[];
}

export interface UpdateComponentSelection {
  firmware: boolean;
  catalog: boolean;
  frontend: boolean;
  relays?: boolean;
}

export interface UpdateScheduleConfig {
  enabled: boolean;
  time: string; // "HH:MM", e.g. "03:00"
}

export interface RemoteClimateHandoffPreferences {
  enabled: boolean;
  temperature: boolean;
  steering_heat: boolean;
  seats: boolean;
  rear_defrost: boolean;
  front_defrost: boolean;
}

export const DEFAULT_REMOTE_CLIMATE_HANDOFF: RemoteClimateHandoffPreferences = {
  enabled: false,
  temperature: true,
  steering_heat: true,
  seats: true,
  rear_defrost: true,
  front_defrost: false,
};

export function normalizeRemoteClimateHandoff(
  raw?: Partial<RemoteClimateHandoffPreferences> | null
): RemoteClimateHandoffPreferences {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_REMOTE_CLIMATE_HANDOFF.enabled,
    temperature: typeof src.temperature === 'boolean' ? src.temperature : DEFAULT_REMOTE_CLIMATE_HANDOFF.temperature,
    steering_heat:
      typeof src.steering_heat === 'boolean' ? src.steering_heat : DEFAULT_REMOTE_CLIMATE_HANDOFF.steering_heat,
    seats: typeof src.seats === 'boolean' ? src.seats : DEFAULT_REMOTE_CLIMATE_HANDOFF.seats,
    rear_defrost:
      typeof src.rear_defrost === 'boolean' ? src.rear_defrost : DEFAULT_REMOTE_CLIMATE_HANDOFF.rear_defrost,
    front_defrost:
      typeof src.front_defrost === 'boolean' ? src.front_defrost : DEFAULT_REMOTE_CLIMATE_HANDOFF.front_defrost,
  };
}

export interface UserPreferences {
  theme?: 'light' | 'dark';
  onboarding_completed: boolean;
  vehicle_id: string;
  unit_system: 'imperial' | 'metric';
  timezone?: string;
  update_policy: UpdatePolicy;
  update_components: UpdateComponentSelection;
  update_schedule: UpdateScheduleConfig;
  ha_prompt_dismissed: boolean;
  last_update_check?: string;
  min_12v_gate_enabled?: boolean;
  min_12v_gate_voltage?: number;
  low_vbat_cutoff_volts?: number;
  quiet_hours_enabled?: boolean;
  quiet_hours_start?: string;
  quiet_hours_end?: string;
  uds_sleep_delay_sec?: number;
  uds_awake_interval_sec?: number;
  demo_telemetry_enabled?: boolean;
  can_topology?: CanTopologyConfig;
  mitm_bridge_enabled?: boolean;
  feature_overrides?: FeatureOverridesConfig;
  remote_climate_handoff?: RemoteClimateHandoffPreferences;
}

export const STORAGE_KEY_USER_PREFERENCES = 'can_do_user_preferences';

const VALID_PORT_BUS_IDS = new Set<string>([...CANONICAL_VEHICLE_BUS_IDS, 'none']);
const VALID_PHY_OVERRIDES = new Set<string>(['auto', 'classic_500k', 'can_fd_500k_2m']);

export const DEFAULT_CAN_TOPOLOGY: CanTopologyConfig = {
  can0: 'm_can',
  can1: 'none',
  mitm_vehicle_port: 0,
  phy_override: {
    can0: 'auto',
    can1: 'auto',
  },
};

export function normalizeRemoteBuses(raw: unknown): RemoteBusesConfig {
  const out: RemoteBusesConfig = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const busId of CANONICAL_VEHICLE_BUS_IDS) {
    const entry = (raw as Record<string, unknown>)[busId];
    if (!entry || typeof entry !== 'object') continue;
    const { relay_id, port } = entry as { relay_id?: unknown; port?: unknown };
    if (typeof relay_id !== 'string' || !/^[0-9a-fA-F]{12}$/.test(relay_id)) continue;
    if (port !== 0 && port !== 1) continue;
    out[busId] = { relay_id: relay_id.toLowerCase(), port };
  }
  return out;
}

function withRemoteBuses(topology: CanTopologyConfig, rawRemote: unknown): CanTopologyConfig {
  const remote = normalizeRemoteBuses(rawRemote);
  return Object.keys(remote).length > 0 ? { ...topology, remote_buses: remote } : topology;
}

export function normalizeCanTopology(
  rawTopology?: Partial<CanTopologyConfig> | null,
  mitmBridgeEnabled?: boolean
): CanTopologyConfig {
  if (!rawTopology || typeof rawTopology !== 'object') {
    return {
      can0: 'm_can',
      can1: mitmBridgeEnabled ? 'm_can' : 'none',
      mitm_vehicle_port: 0,
      phy_override: { can0: 'auto', can1: 'auto' },
    };
  }
  const can0 =
    typeof rawTopology.can0 === 'string' && VALID_PORT_BUS_IDS.has(rawTopology.can0)
      ? (rawTopology.can0 as CanPortBusId)
      : 'm_can';
  const defaultCan1: CanPortBusId = mitmBridgeEnabled ? 'm_can' : 'none';
  const can1 =
    typeof rawTopology.can1 === 'string' && VALID_PORT_BUS_IDS.has(rawTopology.can1)
      ? (rawTopology.can1 as CanPortBusId)
      : defaultCan1;
  const mitm_vehicle_port: 0 | 1 = rawTopology.mitm_vehicle_port === 1 ? 1 : 0;
  const rawPhy = rawTopology.phy_override;
  const phyCan0: CanPhyModeOverride =
    rawPhy && typeof rawPhy.can0 === 'string' && VALID_PHY_OVERRIDES.has(rawPhy.can0)
      ? (rawPhy.can0 as CanPhyModeOverride)
      : 'auto';
  const phyCan1: CanPhyModeOverride =
    rawPhy && typeof rawPhy.can1 === 'string' && VALID_PHY_OVERRIDES.has(rawPhy.can1)
      ? (rawPhy.can1 as CanPhyModeOverride)
      : 'auto';

  return withRemoteBuses(
    {
      can0,
      can1,
      mitm_vehicle_port,
      phy_override: {
        can0: phyCan0,
        can1: phyCan1,
      },
    },
    rawTopology.remote_buses
  );
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  onboarding_completed: false,
  vehicle_id: 'ev6_gtline',
  unit_system: 'imperial',
  timezone: detectBrowserTimezone(),
  update_policy: 'prompt', // Prompt user when updates are detected by default
  update_components: {
    firmware: true,
    catalog: true,
    frontend: true,
    relays: true,
  },
  update_schedule: {
    enabled: false,
    time: '03:00',
  },
  ha_prompt_dismissed: false,
  min_12v_gate_enabled: true,
  min_12v_gate_voltage: 12.2,
  low_vbat_cutoff_volts: 11.5,
  quiet_hours_enabled: false,
  quiet_hours_start: '22:00',
  quiet_hours_end: '07:00',
  uds_sleep_delay_sec: 10,
  uds_awake_interval_sec: 15,
  demo_telemetry_enabled: false,
  can_topology: DEFAULT_CAN_TOPOLOGY,
  mitm_bridge_enabled: false,
  feature_overrides: {
    add: [],
    remove: [],
  },
  remote_climate_handoff: { ...DEFAULT_REMOTE_CLIMATE_HANDOFF },
};

export function getUserPreferences(): UserPreferences {
  if (typeof window === 'undefined') return DEFAULT_USER_PREFERENCES;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USER_PREFERENCES);
    if (!raw) return DEFAULT_USER_PREFERENCES;
    const parsed = JSON.parse(raw);
    const mitmEnabled = Boolean(parsed.mitm_bridge_enabled ?? DEFAULT_USER_PREFERENCES.mitm_bridge_enabled);
    const canTopology = normalizeCanTopology(parsed.can_topology, mitmEnabled);
    const min12vGateEnabled =
      typeof parsed.min_12v_gate_enabled === 'boolean'
        ? parsed.min_12v_gate_enabled
        : parsed.low_vbat_cutoff_volts !== 0;
    return {
      ...DEFAULT_USER_PREFERENCES,
      ...parsed,
      min_12v_gate_enabled: min12vGateEnabled,
      can_topology: canTopology,
      mitm_bridge_enabled: mitmEnabled && canTopology.can0 !== 'none' && canTopology.can0 === canTopology.can1,
      feature_overrides: {
        add: Array.isArray(parsed.feature_overrides?.add) ? parsed.feature_overrides.add : [],
        remove: Array.isArray(parsed.feature_overrides?.remove) ? parsed.feature_overrides.remove : [],
      },
      update_components: {
        ...DEFAULT_USER_PREFERENCES.update_components,
        ...(parsed.update_components || {}),
      },
      update_schedule: {
        ...DEFAULT_USER_PREFERENCES.update_schedule,
        ...(parsed.update_schedule || {}),
      },
      remote_climate_handoff: normalizeRemoteClimateHandoff(parsed.remote_climate_handoff),
    };
  } catch (e) {
    console.error('Failed to parse user preferences from localStorage', e);
    return DEFAULT_USER_PREFERENCES;
  }
}

export async function fetchDevicePreferences(
  targetHost?: string | null
): Promise<UserPreferences | null> {
  if (typeof window === 'undefined') return null;
  try {
    const baseUrl = resolveDeviceBaseUrl(targetHost);
    if (window.location.protocol === 'https:' && baseUrl.startsWith('http://')) {
      return null;
    }
    const res = await fetch(`${baseUrl}/api/preferences`, { cache: 'no-store' });
    if (!res.ok) return null;

    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') return null;

    // If preferences.json doesn't yet have a timezone, check live /api/system/status so
    // the browser reflects the device's real timezone instead of masking it with a default.
    let resolvedTz = normalizeTimezoneId(
      typeof data.timezone === 'string' ? data.timezone : undefined
    );
    if (!resolvedTz) {
      try {
        const statusRes = await fetch(`${baseUrl}/api/system/status`, { cache: 'no-store' });
        if (statusRes.ok) {
          const statusData = await statusRes.json().catch(() => null);
          resolvedTz = normalizeTimezoneId(
            typeof statusData?.timezone === 'string' ? statusData.timezone : undefined
          );
        }
      } catch {
        // Ignore status fallback errors
      }
    }

    if (Object.keys(data).length > 0 || resolvedTz) {
      const basePrefs = Object.keys(data).length > 0 ? DEFAULT_USER_PREFERENCES : getUserPreferences();
      const mitmEnabled = Boolean(data.mitm_bridge_enabled ?? basePrefs.mitm_bridge_enabled);
      const canTopology = normalizeCanTopology(data.can_topology ?? basePrefs.can_topology, mitmEnabled);
      const min12vGateEnabled =
        typeof data.min_12v_gate_enabled === 'boolean'
          ? data.min_12v_gate_enabled
          : data.low_vbat_cutoff_volts !== undefined
          ? data.low_vbat_cutoff_volts !== 0
          : basePrefs.min_12v_gate_enabled;
      const merged: UserPreferences = {
        ...basePrefs,
        ...data,
        ...(resolvedTz ? { timezone: resolvedTz } : {}),
        min_12v_gate_enabled: min12vGateEnabled,
        can_topology: canTopology,
        mitm_bridge_enabled: mitmEnabled && canTopology.can0 !== 'none' && canTopology.can0 === canTopology.can1,
        feature_overrides: {
          add: Array.isArray(data.feature_overrides?.add)
            ? data.feature_overrides.add
            : basePrefs.feature_overrides?.add || [],
          remove: Array.isArray(data.feature_overrides?.remove)
            ? data.feature_overrides.remove
            : basePrefs.feature_overrides?.remove || [],
        },
        update_components: {
          ...DEFAULT_USER_PREFERENCES.update_components,
          ...(basePrefs.update_components || {}),
          ...(data.update_components || {}),
        },
        update_schedule: {
          ...DEFAULT_USER_PREFERENCES.update_schedule,
          ...(basePrefs.update_schedule || {}),
          ...(data.update_schedule || {}),
        },
        remote_climate_handoff: normalizeRemoteClimateHandoff(
          data.remote_climate_handoff ?? basePrefs.remote_climate_handoff
        ),
      };
      try {
        localStorage.setItem(STORAGE_KEY_USER_PREFERENCES, JSON.stringify(merged));
      } catch {
        // Ignore localStorage quota errors
      }
      return merged;
    }
  } catch {
    // Offline / device not currently reachable
  }
  return null;
}

export async function savePreferencesToDevice(
  prefs: UserPreferences,
  targetHost?: string | null
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const baseUrl = resolveDeviceBaseUrl(targetHost);
    if (window.location.protocol === 'https:' && baseUrl.startsWith('http://')) {
      return false;
    }
    const res = await fetch(`${baseUrl}/api/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prefs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const preferencesSyncScheduler = createPreferencesSyncScheduler<UserPreferences>(
  savePreferencesToDevice,
  250
);

function mergeUserPreferences(current: UserPreferences, prefs: Partial<UserPreferences>): UserPreferences {
  const mergedTopology = prefs.can_topology
    ? normalizeCanTopology(
        {
          ...(current.can_topology || DEFAULT_CAN_TOPOLOGY),
          ...prefs.can_topology,
          // An explicit (possibly empty) remote_buses replaces; omitted keeps the current bindings.
          remote_buses:
            prefs.can_topology.remote_buses !== undefined
              ? prefs.can_topology.remote_buses
              : current.can_topology?.remote_buses,
          phy_override: {
            ...(current.can_topology?.phy_override || DEFAULT_CAN_TOPOLOGY.phy_override),
            ...(prefs.can_topology.phy_override || {}),
          },
        },
        prefs.mitm_bridge_enabled ?? current.mitm_bridge_enabled
      )
    : current.can_topology || DEFAULT_CAN_TOPOLOGY;
  const rawMitm = prefs.mitm_bridge_enabled ?? current.mitm_bridge_enabled ?? false;
  const effectiveMitm = rawMitm && mergedTopology.can0 !== 'none' && mergedTopology.can0 === mergedTopology.can1;
  const normalizedTz =
    prefs.timezone !== undefined
      ? normalizeTimezoneId(prefs.timezone) || prefs.timezone
      : current.timezone;
  return {
    ...current,
    ...prefs,
    timezone: normalizedTz,
    can_topology: mergedTopology,
    mitm_bridge_enabled: effectiveMitm,
    feature_overrides: prefs.feature_overrides
      ? {
          add: Array.isArray(prefs.feature_overrides.add) ? prefs.feature_overrides.add : (current.feature_overrides?.add || []),
          remove: Array.isArray(prefs.feature_overrides.remove) ? prefs.feature_overrides.remove : (current.feature_overrides?.remove || []),
        }
      : current.feature_overrides,
    update_components: {
      ...current.update_components,
      ...(prefs.update_components || {}),
    },
    update_schedule: {
      ...current.update_schedule,
      ...(prefs.update_schedule || {}),
    },
    remote_climate_handoff: normalizeRemoteClimateHandoff({
      ...(current.remote_climate_handoff || DEFAULT_REMOTE_CLIMATE_HANDOFF),
      ...(prefs.remote_climate_handoff || {}),
    }),
  };
}

/**
 * Updates cached browser preferences in localStorage WITHOUT pushing back to the device.
 * Used when reconciling authoritative state pulled from the ESP32 (e.g., /api/preferences or /api/system/status).
 */
export function saveUserPreferencesLocalOnly(prefs: Partial<UserPreferences>): UserPreferences {
  const updated = mergeUserPreferences(getUserPreferences(), prefs);
  try {
    localStorage.setItem(STORAGE_KEY_USER_PREFERENCES, JSON.stringify(updated));
  } catch (e) {
    console.error('Failed to save user preferences to localStorage', e);
  }
  return updated;
}

export function saveUserPreferences(
  prefs: Partial<UserPreferences>,
  targetHost?: string | null,
  onSyncResult?: PreferencesSyncCallback
): UserPreferences {
  const updated = saveUserPreferencesLocalOnly(prefs);

  // Debounce push to CAN Do hardware device flash/spiffs storage asynchronously (250ms)
  preferencesSyncScheduler.schedule(updated, targetHost, onSyncResult);

  return updated;
}

/**
 * Persists preferences locally and immediately flushes them to the ESP32
 * without waiting for the 250ms debounce timer. Used on onboarding completion
 * and timezone updates so preferences are committed to flash immediately.
 */
export async function saveUserPreferencesImmediate(
  prefs: Partial<UserPreferences>,
  targetHost?: string | null
): Promise<{ preferences: UserPreferences; syncedToDevice: boolean }> {
  preferencesSyncScheduler.cancel();
  const updated = saveUserPreferencesLocalOnly(prefs);
  const syncedToDevice = await savePreferencesToDevice(updated, targetHost);
  return { preferences: updated, syncedToDevice };
}
