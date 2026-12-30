import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import type { AutomationRule, AutomationSettings } from '@frontend/types/automation';
import { DEFAULT_AUTOMATION_SETTINGS } from '@frontend/data/defaultAutomations';
import type { CatalogScope, CatalogSummaryEntity, DriverProfileId } from './protocol';
import { sanitizeActivityLog, type ActivityEntry } from './activityLog';
import { sanitizeDepartureSchedules, type DepartureSchedule } from './departureSchedules';
import { isValidParkedLocation, type ParkedLocation } from './parkedLocation';
import { sanitizeLastKnownSnapshot, type LastKnownSnapshot } from './snapshots';

export interface PairedCredential {
  deviceId: string;
  bleDeviceId: string;
  phoneId: string;
  keyHex: string;
  phoneName: string;
  pairedAt: string;
}

export interface CredentialStore {
  get(deviceId: string): Promise<PairedCredential | null>;
  set(cred: PairedCredential): Promise<void>;
  remove(deviceId: string): Promise<void>;
  listDeviceIds(): Promise<string[]>;
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  removeSecret(key: string): Promise<void>;
}

export type RemoteTransportMode = 'mqtt' | 'lan';

export interface RemoteAccessSettings {
  enabled: boolean;
  mode: RemoteTransportMode;
  autoFallback: boolean;
  deviceId: string;
  mqttBrokerUrl: string;
  mqttUsername: string;
  mqttTopicPrefix: string;
  lanBaseUrl: string;
}

export const REMOTE_MQTT_PASSWORD_SECRET_KEY = 'remote_mqtt_password';

export const DEFAULT_REMOTE_ACCESS_SETTINGS: RemoteAccessSettings = {
  enabled: false,
  mode: 'mqtt',
  autoFallback: true,
  deviceId: '',
  mqttBrokerUrl: '',
  mqttUsername: '',
  mqttTopicPrefix: 'cando',
  lanBaseUrl: '',
};

export interface PaakSettings {
  enabled: boolean;
  autoLock: boolean;
  autoUnlock: boolean;
  driverProfile: DriverProfileId;
  enterRssi: number;
  exitRssi: number;
  exitTimeoutS: number;
  notifyLockUnlock: boolean;
  hapticFeedback: boolean;
}

export interface DrivingExtrasSettings {
  navForwardingEnabled: boolean;
  mediaPopupEnabled: boolean;
  alertPopupEnabled: boolean;
  abrpEnabled: boolean;
  abrpIntervalSec: 5 | 10 | 15;
  abrpIncludeGps: boolean;
}

export const ABRP_TOKEN_SECRET_KEY = 'abrp_user_token';
export const ABRP_API_KEY_SECRET_KEY = 'abrp_api_key';

export const DEFAULT_DRIVING_EXTRAS_SETTINGS: DrivingExtrasSettings = {
  navForwardingEnabled: false,
  mediaPopupEnabled: false,
  alertPopupEnabled: false,
  abrpEnabled: false,
  abrpIntervalSec: 5,
  abrpIncludeGps: true,
};

export interface ChargingStatusSettings {
  enabled: boolean;
  notifyComplete: boolean;
}

export const DEFAULT_CHARGING_STATUS_SETTINGS: ChargingStatusSettings = {
  enabled: false,
  notifyComplete: false,
};

export interface GarageVehicleSettings {
  vehicleId: string;
  label?: string;
}

export interface MobileSettings {
  lastDeviceId?: string;
  lastBleDeviceId?: string;
  vehicleId: string;
  unitSystem: 'imperial' | 'metric';
  onboardingCompletedDevices: string[];
  paak: PaakSettings;
  remote: RemoteAccessSettings;
  driving: DrivingExtrasSettings;
  chargingStatus: ChargingStatusSettings;
  findMyCarEnabled: boolean;
  parkedLocations: Record<string, ParkedLocation>;
  schedules: DepartureSchedule[];
  scheduleRuns: Record<string, string>;
  garageVehicles: Record<string, GarageVehicleSettings>;
}

export const DEFAULT_PAAK_SETTINGS: PaakSettings = {
  enabled: true,
  autoLock: true,
  autoUnlock: false,
  driverProfile: 'none',
  enterRssi: -64,
  exitRssi: -82,
  exitTimeoutS: 10,
  notifyLockUnlock: true,
  hapticFeedback: true,
};

export interface CachedCatalogSummary {
  version: string;
  scope: CatalogScope;
  fetchedAt: string;
  entities: CatalogSummaryEntity[];
}

export interface SavedAutomationWorkspace {
  rules: AutomationRule[];
  settings: AutomationSettings;
  lastSyncedJson?: string;
  updatedAtMs: number;
}

export function sanitizeAutomationWorkspace(raw: unknown): SavedAutomationWorkspace | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Partial<SavedAutomationWorkspace>;
  if (!Array.isArray(src.rules)) return null;
  const rules = src.rules.filter(
    (r): r is AutomationRule => Boolean(r && typeof r === 'object' && typeof (r as AutomationRule).id === 'string')
  );
  const rawSettings = src.settings && typeof src.settings === 'object' ? src.settings : {};
  const settings: AutomationSettings = {
    ...DEFAULT_AUTOMATION_SETTINGS,
    ...rawSettings,
  };
  return {
    rules,
    settings,
    ...(typeof src.lastSyncedJson === 'string' ? { lastSyncedJson: src.lastSyncedJson } : {}),
    updatedAtMs: typeof src.updatedAtMs === 'number' && Number.isFinite(src.updatedAtMs) ? src.updatedAtMs : Date.now(),
  };
}

export interface AppStateStore {
  getSettings(): Promise<MobileSettings>;
  saveSettings(patch: Partial<MobileSettings>): Promise<MobileSettings>;
  getCatalogCache(deviceId: string, scope: CatalogScope): Promise<CachedCatalogSummary | null>;
  setCatalogCache(deviceId: string, cache: CachedCatalogSummary): Promise<void>;
  getActivityLog(deviceId: string): Promise<ActivityEntry[]>;
  setActivityLog(deviceId: string, entries: ActivityEntry[]): Promise<void>;
  getLastSnapshot(deviceId: string): Promise<LastKnownSnapshot | null>;
  setLastSnapshot(deviceId: string, snapshot: LastKnownSnapshot): Promise<void>;
  getAutomationWorkspace(deviceId: string): Promise<SavedAutomationWorkspace | null>;
  setAutomationWorkspace(deviceId: string, workspace: SavedAutomationWorkspace): Promise<void>;
}

export const DEFAULT_MOBILE_SETTINGS: MobileSettings = {
  vehicleId: 'ev6_gtline',
  unitSystem: 'imperial',
  onboardingCompletedDevices: [],
  paak: { ...DEFAULT_PAAK_SETTINGS },
  remote: { ...DEFAULT_REMOTE_ACCESS_SETTINGS },
  driving: { ...DEFAULT_DRIVING_EXTRAS_SETTINGS },
  chargingStatus: { ...DEFAULT_CHARGING_STATUS_SETTINGS },
  findMyCarEnabled: false,
  parkedLocations: {},
  schedules: [],
  scheduleRuns: {},
  garageVehicles: {},
};

const SEC_CRED_PREFIX = 'cando_ble_cred_';
const SEC_SECRET_PREFIX = 'cando_sec_';
const SEC_INDEX_KEY = 'cando_ble_cred_index';
const PREF_SETTINGS_KEY = 'cando_mobile_settings';
const PREF_CATALOG_PREFIX = 'cando_catalog_cache_';
const PREF_ACTIVITY_PREFIX = 'cando_activity_log_';
const PREF_SNAPSHOT_PREFIX = 'cando_last_snapshot_';
const PREF_AUTOMATIONS_PREFIX = 'cando_automations_workspace_';

function sanitizeGarageVehicles(raw: unknown): Record<string, GarageVehicleSettings> {
  const out: Record<string, GarageVehicleSettings> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [deviceId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!deviceId || !value || typeof value !== 'object') continue;
    const item = value as Partial<GarageVehicleSettings>;
    if (typeof item.vehicleId !== 'string' || !item.vehicleId.trim()) continue;
    out[deviceId] = {
      vehicleId: item.vehicleId,
      ...(typeof item.label === 'string' && item.label.trim()
        ? { label: item.label.trim().slice(0, 40) }
        : {}),
    };
  }
  return out;
}

function sanitizeParkedLocations(raw: unknown): Record<string, ParkedLocation> {
  const out: Record<string, ParkedLocation> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [deviceId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!deviceId) continue;
    if (isValidParkedLocation(value)) {
      out[deviceId] = {
        lat: value.lat,
        lon: value.lon,
        ...(typeof value.accuracyM === 'number' ? { accuracyM: value.accuracyM } : {}),
        parkedAtMs: value.parkedAtMs,
      };
    }
  }
  return out;
}

function sanitizeScheduleRuns(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function normalizeMobileSettings(parsed: Partial<MobileSettings> | null | undefined): MobileSettings {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    ...DEFAULT_MOBILE_SETTINGS,
    ...src,
    onboardingCompletedDevices: Array.isArray(src.onboardingCompletedDevices)
      ? src.onboardingCompletedDevices.filter((x): x is string => typeof x === 'string')
      : [],
    paak: {
      ...DEFAULT_PAAK_SETTINGS,
      ...(src.paak && typeof src.paak === 'object' ? src.paak : {}),
    },
    remote: {
      ...DEFAULT_REMOTE_ACCESS_SETTINGS,
      ...(src.remote && typeof src.remote === 'object' ? src.remote : {}),
    },
    driving: {
      ...DEFAULT_DRIVING_EXTRAS_SETTINGS,
      ...(src.driving && typeof src.driving === 'object' ? src.driving : {}),
    },
    chargingStatus: {
      ...DEFAULT_CHARGING_STATUS_SETTINGS,
      ...(src.chargingStatus && typeof src.chargingStatus === 'object' ? src.chargingStatus : {}),
    },
    findMyCarEnabled: Boolean(src.findMyCarEnabled),
    parkedLocations: sanitizeParkedLocations(src.parkedLocations),
    schedules: sanitizeDepartureSchedules(src.schedules),
    scheduleRuns: sanitizeScheduleRuns(src.scheduleRuns),
    garageVehicles: sanitizeGarageVehicles(src.garageVehicles),
  };
}

function hasLocalStorage(): boolean {
  try {
    return typeof globalThis.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

/**
 * Stores BLE phone_id + 32-byte key in iOS Keychain / Android Keystore via
 * @aparajita/capacitor-secure-storage on native platforms, falling back to
 * localStorage only in desktop browser dev preview.
 */
export class NativeSecureCredentialStore implements CredentialStore {
  private readonly isNative: boolean;

  constructor(isNative = Capacitor.isNativePlatform()) {
    this.isNative = isNative;
  }

  private credKey(deviceId: string): string {
    return `${SEC_CRED_PREFIX}${deviceId}`;
  }

  private async readRaw(key: string): Promise<string | null> {
    if (this.isNative) {
      const val = await SecureStorage.get(key);
      return typeof val === 'string' ? val : null;
    }
    if (!hasLocalStorage()) return null;
    return globalThis.localStorage.getItem(key);
  }

  private async writeRaw(key: string, value: string): Promise<void> {
    if (this.isNative) {
      await SecureStorage.set(key, value);
      return;
    }
    if (hasLocalStorage()) {
      globalThis.localStorage.setItem(key, value);
    }
  }

  private async deleteRaw(key: string): Promise<void> {
    if (this.isNative) {
      await SecureStorage.remove(key);
      return;
    }
    if (hasLocalStorage()) {
      globalThis.localStorage.removeItem(key);
    }
  }

  async get(deviceId: string): Promise<PairedCredential | null> {
    try {
      const raw = await this.readRaw(this.credKey(deviceId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PairedCredential>;
      if (!parsed.phoneId || !parsed.keyHex || !parsed.deviceId) return null;
      return {
        deviceId: parsed.deviceId,
        bleDeviceId: parsed.bleDeviceId ?? '',
        phoneId: parsed.phoneId,
        keyHex: parsed.keyHex,
        phoneName: parsed.phoneName ?? 'Phone',
        pairedAt: parsed.pairedAt ?? '',
      };
    } catch {
      return null;
    }
  }

  async set(cred: PairedCredential): Promise<void> {
    await this.writeRaw(this.credKey(cred.deviceId), JSON.stringify(cred));
    const existing = await this.listDeviceIds();
    if (!existing.includes(cred.deviceId)) {
      await this.writeRaw(SEC_INDEX_KEY, JSON.stringify([...existing, cred.deviceId]));
    }
  }

  async remove(deviceId: string): Promise<void> {
    await this.deleteRaw(this.credKey(deviceId));
    const existing = await this.listDeviceIds();
    const next = existing.filter((id) => id !== deviceId);
    await this.writeRaw(SEC_INDEX_KEY, JSON.stringify(next));
  }

  async listDeviceIds(): Promise<string[]> {
    try {
      const raw = await this.readRaw(SEC_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  async getSecret(key: string): Promise<string | null> {
    try {
      return await this.readRaw(`${SEC_SECRET_PREFIX}${key}`);
    } catch {
      return null;
    }
  }

  async setSecret(key: string, value: string): Promise<void> {
    await this.writeRaw(`${SEC_SECRET_PREFIX}${key}`, value);
  }

  async removeSecret(key: string): Promise<void> {
    await this.deleteRaw(`${SEC_SECRET_PREFIX}${key}`);
  }
}

export class CapacitorAppStateStore implements AppStateStore {
  private readonly isNative: boolean;
  private settingsWriteChain: Promise<unknown> = Promise.resolve();

  constructor(isNative = Capacitor.isNativePlatform()) {
    this.isNative = isNative;
  }

  protected async readPref(key: string): Promise<string | null> {
    if (this.isNative) {
      const { value } = await Preferences.get({ key });
      return value;
    }
    if (!hasLocalStorage()) return null;
    return globalThis.localStorage.getItem(key);
  }

  protected async writePref(key: string, value: string): Promise<void> {
    if (this.isNative) {
      await Preferences.set({ key, value });
      return;
    }
    if (hasLocalStorage()) {
      globalThis.localStorage.setItem(key, value);
    }
  }

  async getSettings(): Promise<MobileSettings> {
    try {
      const raw = await this.readPref(PREF_SETTINGS_KEY);
      if (!raw) return normalizeMobileSettings(null);
      return normalizeMobileSettings(JSON.parse(raw) as Partial<MobileSettings>);
    } catch {
      return normalizeMobileSettings(null);
    }
  }

  async saveSettings(patch: Partial<MobileSettings>): Promise<MobileSettings> {
    const run = async (): Promise<MobileSettings> => {
      const current = await this.getSettings();
      const merged: MobileSettings = {
        ...current,
        ...patch,
        onboardingCompletedDevices: patch.onboardingCompletedDevices ?? current.onboardingCompletedDevices,
        paak: patch.paak ? { ...current.paak, ...patch.paak } : { ...current.paak },
        remote: patch.remote ? { ...current.remote, ...patch.remote } : { ...current.remote },
        driving: patch.driving ? { ...current.driving, ...patch.driving } : { ...current.driving },
        chargingStatus: patch.chargingStatus
          ? { ...current.chargingStatus, ...patch.chargingStatus }
          : { ...current.chargingStatus },
      };
      await this.writePref(PREF_SETTINGS_KEY, JSON.stringify(merged));
      return merged;
    };
    const next = this.settingsWriteChain.then(run, run);
    this.settingsWriteChain = next.catch(() => undefined);
    return next;
  }

  async getCatalogCache(deviceId: string, scope: CatalogScope): Promise<CachedCatalogSummary | null> {
    try {
      const raw = await this.readPref(`${PREF_CATALOG_PREFIX}${deviceId}_${scope}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedCatalogSummary>;
      if (!parsed.version || !Array.isArray(parsed.entities)) return null;
      return {
        version: parsed.version,
        scope: (parsed.scope as CatalogScope) ?? scope,
        fetchedAt: parsed.fetchedAt ?? '',
        entities: parsed.entities,
      };
    } catch {
      return null;
    }
  }

  async setCatalogCache(deviceId: string, cache: CachedCatalogSummary): Promise<void> {
    await this.writePref(`${PREF_CATALOG_PREFIX}${deviceId}_${cache.scope}`, JSON.stringify(cache));
  }

  async getActivityLog(deviceId: string): Promise<ActivityEntry[]> {
    if (!deviceId) return [];
    try {
      const raw = await this.readPref(`${PREF_ACTIVITY_PREFIX}${deviceId}`);
      if (!raw) return [];
      return sanitizeActivityLog(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  async setActivityLog(deviceId: string, entries: ActivityEntry[]): Promise<void> {
    if (!deviceId) return;
    try {
      await this.writePref(
        `${PREF_ACTIVITY_PREFIX}${deviceId}`,
        JSON.stringify(sanitizeActivityLog(entries))
      );
    } catch {
      // Ignore storage quota / private-browsing failures
    }
  }

  async getLastSnapshot(deviceId: string): Promise<LastKnownSnapshot | null> {
    if (!deviceId) return null;
    try {
      const raw = await this.readPref(`${PREF_SNAPSHOT_PREFIX}${deviceId}`);
      if (!raw) return null;
      return sanitizeLastKnownSnapshot(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async setLastSnapshot(deviceId: string, snapshot: LastKnownSnapshot): Promise<void> {
    if (!deviceId) return;
    try {
      const clean = sanitizeLastKnownSnapshot(snapshot);
      if (!clean) return;
      await this.writePref(`${PREF_SNAPSHOT_PREFIX}${deviceId}`, JSON.stringify(clean));
    } catch {
      // Ignore storage quota / private-browsing failures
    }
  }

  async getAutomationWorkspace(deviceId: string): Promise<SavedAutomationWorkspace | null> {
    if (!deviceId) return null;
    try {
      const raw = await this.readPref(`${PREF_AUTOMATIONS_PREFIX}${deviceId}`);
      if (!raw) return null;
      return sanitizeAutomationWorkspace(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async setAutomationWorkspace(deviceId: string, workspace: SavedAutomationWorkspace): Promise<void> {
    if (!deviceId) return;
    try {
      const clean = sanitizeAutomationWorkspace(workspace);
      if (!clean) return;
      await this.writePref(`${PREF_AUTOMATIONS_PREFIX}${deviceId}`, JSON.stringify(clean));
    } catch {
      // Ignore storage quota / private-browsing failures
    }
  }
}

/**
 * In-memory stores for deterministic unit & integration tests.
 */
export class MemoryCredentialStore implements CredentialStore {
  private readonly map = new Map<string, PairedCredential>();
  private readonly secrets = new Map<string, string>();

  async get(deviceId: string): Promise<PairedCredential | null> {
    return this.map.get(deviceId) ?? null;
  }

  async set(cred: PairedCredential): Promise<void> {
    this.map.set(cred.deviceId, { ...cred });
  }

  async remove(deviceId: string): Promise<void> {
    this.map.delete(deviceId);
  }

  async listDeviceIds(): Promise<string[]> {
    return [...this.map.keys()];
  }

  async getSecret(key: string): Promise<string | null> {
    return this.secrets.get(key) ?? null;
  }

  async setSecret(key: string, value: string): Promise<void> {
    this.secrets.set(key, value);
  }

  async removeSecret(key: string): Promise<void> {
    this.secrets.delete(key);
  }
}

export class MemoryAppStateStore implements AppStateStore {
  private settings: MobileSettings = normalizeMobileSettings(null);
  private readonly catalogs = new Map<string, CachedCatalogSummary>();
  private readonly activityLogs = new Map<string, ActivityEntry[]>();
  private readonly snapshots = new Map<string, LastKnownSnapshot>();
  private readonly automationWorkspaces = new Map<string, SavedAutomationWorkspace>();

  async getSettings(): Promise<MobileSettings> {
    return {
      ...this.settings,
      onboardingCompletedDevices: [...this.settings.onboardingCompletedDevices],
      paak: { ...this.settings.paak },
      remote: { ...this.settings.remote },
      driving: { ...this.settings.driving },
      chargingStatus: { ...this.settings.chargingStatus },
      parkedLocations: { ...this.settings.parkedLocations },
      schedules: this.settings.schedules.map((s) => ({ ...s, days: [...s.days] })),
      scheduleRuns: { ...this.settings.scheduleRuns },
      garageVehicles: { ...this.settings.garageVehicles },
    };
  }

  async saveSettings(patch: Partial<MobileSettings>): Promise<MobileSettings> {
    this.settings = {
      ...this.settings,
      ...patch,
      onboardingCompletedDevices: patch.onboardingCompletedDevices
        ? [...patch.onboardingCompletedDevices]
        : [...this.settings.onboardingCompletedDevices],
      paak: patch.paak ? { ...this.settings.paak, ...patch.paak } : { ...this.settings.paak },
      remote: patch.remote ? { ...this.settings.remote, ...patch.remote } : { ...this.settings.remote },
      driving: patch.driving ? { ...this.settings.driving, ...patch.driving } : { ...this.settings.driving },
      chargingStatus: patch.chargingStatus
        ? { ...this.settings.chargingStatus, ...patch.chargingStatus }
        : { ...this.settings.chargingStatus },
      parkedLocations: patch.parkedLocations
        ? { ...patch.parkedLocations }
        : { ...this.settings.parkedLocations },
      schedules: patch.schedules
        ? patch.schedules.map((s) => ({ ...s, days: [...s.days] }))
        : this.settings.schedules.map((s) => ({ ...s, days: [...s.days] })),
      scheduleRuns: patch.scheduleRuns
        ? { ...patch.scheduleRuns }
        : { ...this.settings.scheduleRuns },
      garageVehicles: patch.garageVehicles
        ? { ...patch.garageVehicles }
        : { ...this.settings.garageVehicles },
    };
    return this.getSettings();
  }

  async getCatalogCache(deviceId: string, scope: CatalogScope): Promise<CachedCatalogSummary | null> {
    return this.catalogs.get(`${deviceId}:${scope}`) ?? null;
  }

  async setCatalogCache(deviceId: string, cache: CachedCatalogSummary): Promise<void> {
    this.catalogs.set(`${deviceId}:${cache.scope}`, {
      ...cache,
      entities: [...cache.entities],
    });
  }

  async getActivityLog(deviceId: string): Promise<ActivityEntry[]> {
    return (this.activityLogs.get(deviceId) ?? []).map((e) => ({ ...e }));
  }

  async setActivityLog(deviceId: string, entries: ActivityEntry[]): Promise<void> {
    this.activityLogs.set(deviceId, entries.map((e) => ({ ...e })));
  }

  async getLastSnapshot(deviceId: string): Promise<LastKnownSnapshot | null> {
    const snap = this.snapshots.get(deviceId);
    return snap ? { ...snap, states: { ...snap.states } } : null;
  }

  async setLastSnapshot(deviceId: string, snapshot: LastKnownSnapshot): Promise<void> {
    const clean = sanitizeLastKnownSnapshot(snapshot);
    if (clean) this.snapshots.set(deviceId, clean);
  }

  async getAutomationWorkspace(deviceId: string): Promise<SavedAutomationWorkspace | null> {
    const ws = this.automationWorkspaces.get(deviceId);
    if (!ws) return null;
    return sanitizeAutomationWorkspace(JSON.parse(JSON.stringify(ws)));
  }

  async setAutomationWorkspace(deviceId: string, workspace: SavedAutomationWorkspace): Promise<void> {
    const clean = sanitizeAutomationWorkspace(workspace);
    if (clean) {
      this.automationWorkspaces.set(deviceId, JSON.parse(JSON.stringify(clean)));
    }
  }
}
