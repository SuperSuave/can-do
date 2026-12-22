import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import type { CatalogScope, CatalogSummaryEntity, DriverProfileId } from './protocol';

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

export interface MobileSettings {
  lastDeviceId?: string;
  lastBleDeviceId?: string;
  vehicleId: string;
  unitSystem: 'imperial' | 'metric';
  onboardingCompletedDevices: string[];
  paak: PaakSettings;
  remote: RemoteAccessSettings;
  driving: DrivingExtrasSettings;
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

export interface AppStateStore {
  getSettings(): Promise<MobileSettings>;
  saveSettings(patch: Partial<MobileSettings>): Promise<MobileSettings>;
  getCatalogCache(deviceId: string, scope: CatalogScope): Promise<CachedCatalogSummary | null>;
  setCatalogCache(deviceId: string, cache: CachedCatalogSummary): Promise<void>;
}

export const DEFAULT_MOBILE_SETTINGS: MobileSettings = {
  vehicleId: 'ev6_gtline',
  unitSystem: 'imperial',
  onboardingCompletedDevices: [],
  paak: { ...DEFAULT_PAAK_SETTINGS },
  remote: { ...DEFAULT_REMOTE_ACCESS_SETTINGS },
  driving: { ...DEFAULT_DRIVING_EXTRAS_SETTINGS },
};

const SEC_CRED_PREFIX = 'cando_ble_cred_';
const SEC_SECRET_PREFIX = 'cando_sec_';
const SEC_INDEX_KEY = 'cando_ble_cred_index';
const PREF_SETTINGS_KEY = 'cando_mobile_settings';
const PREF_CATALOG_PREFIX = 'cando_catalog_cache_';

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

  constructor(isNative = Capacitor.isNativePlatform()) {
    this.isNative = isNative;
  }

  private async readPref(key: string): Promise<string | null> {
    if (this.isNative) {
      const { value } = await Preferences.get({ key });
      return value;
    }
    if (!hasLocalStorage()) return null;
    return globalThis.localStorage.getItem(key);
  }

  private async writePref(key: string, value: string): Promise<void> {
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
      if (!raw) {
        return {
          ...DEFAULT_MOBILE_SETTINGS,
          onboardingCompletedDevices: [],
          paak: { ...DEFAULT_PAAK_SETTINGS },
          remote: { ...DEFAULT_REMOTE_ACCESS_SETTINGS },
          driving: { ...DEFAULT_DRIVING_EXTRAS_SETTINGS },
        };
      }
      const parsed = JSON.parse(raw) as Partial<MobileSettings>;
      return {
        ...DEFAULT_MOBILE_SETTINGS,
        ...parsed,
        onboardingCompletedDevices: Array.isArray(parsed.onboardingCompletedDevices)
          ? parsed.onboardingCompletedDevices.filter((x): x is string => typeof x === 'string')
          : [],
        paak: {
          ...DEFAULT_PAAK_SETTINGS,
          ...(parsed.paak && typeof parsed.paak === 'object' ? parsed.paak : {}),
        },
        remote: {
          ...DEFAULT_REMOTE_ACCESS_SETTINGS,
          ...(parsed.remote && typeof parsed.remote === 'object' ? parsed.remote : {}),
        },
        driving: {
          ...DEFAULT_DRIVING_EXTRAS_SETTINGS,
          ...(parsed.driving && typeof parsed.driving === 'object' ? parsed.driving : {}),
        },
      };
    } catch {
      return {
        ...DEFAULT_MOBILE_SETTINGS,
        onboardingCompletedDevices: [],
        paak: { ...DEFAULT_PAAK_SETTINGS },
        remote: { ...DEFAULT_REMOTE_ACCESS_SETTINGS },
        driving: { ...DEFAULT_DRIVING_EXTRAS_SETTINGS },
      };
    }
  }

  async saveSettings(patch: Partial<MobileSettings>): Promise<MobileSettings> {
    const current = await this.getSettings();
    const merged: MobileSettings = {
      ...current,
      ...patch,
      onboardingCompletedDevices: patch.onboardingCompletedDevices ?? current.onboardingCompletedDevices,
      paak: patch.paak ? { ...current.paak, ...patch.paak } : { ...current.paak },
      remote: patch.remote ? { ...current.remote, ...patch.remote } : { ...current.remote },
      driving: patch.driving ? { ...current.driving, ...patch.driving } : { ...current.driving },
    };
    await this.writePref(PREF_SETTINGS_KEY, JSON.stringify(merged));
    return merged;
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
  private settings: MobileSettings = {
    ...DEFAULT_MOBILE_SETTINGS,
    onboardingCompletedDevices: [],
    paak: { ...DEFAULT_PAAK_SETTINGS },
    remote: { ...DEFAULT_REMOTE_ACCESS_SETTINGS },
    driving: { ...DEFAULT_DRIVING_EXTRAS_SETTINGS },
  };
  private readonly catalogs = new Map<string, CachedCatalogSummary>();

  async getSettings(): Promise<MobileSettings> {
    return {
      ...this.settings,
      onboardingCompletedDevices: [...this.settings.onboardingCompletedDevices],
      paak: { ...this.settings.paak },
      remote: { ...this.settings.remote },
      driving: { ...this.settings.driving },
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
}
