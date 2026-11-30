import type { UserPreferences } from '../types/settings';
import type { AutomationRule } from '../types/automation';

export const SETUP_BACKUP_KIND = 'can_do_setup_backup' as const;
export const SETUP_BACKUP_SCHEMA_VERSION = 1 as const;
export const VAULT_FORMAT_VERSION = 1 as const;
export const VAULT_DEFAULT_ITERATIONS = 60_000;
export const VAULT_MIN_ITERATIONS = 10_000;
export const VAULT_MAX_ITERATIONS = 600_000;
export const VAULT_MIN_PASSPHRASE_LENGTH = 8;
export const VAULT_MAX_PASSPHRASE_LENGTH = 128;

export interface EncryptedCredentialsVault {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  salt_b64: string;
  iv_b64: string;
  ciphertext_b64: string;
}

export interface VaultSecretsPayload {
  wifi_passwords: Record<string, string>;
  ap_password: string;
  mqtt_password: string;
}

export interface BackupKnownNetwork {
  ssid: string;
  priority: number;
  has_password: boolean;
}

export interface BackupWifiMetadata {
  ap_mode: 'auto' | 'always_on' | 'disabled';
  ap_ssid: string;
  has_ap_password: boolean;
  known_networks: BackupKnownNetwork[];
}

export interface BackupMqttMetadata {
  enabled: boolean;
  ha_discovery: boolean;
  broker_url: string;
  username: string;
  has_password: boolean;
}

export interface BackupAutomationsPayload {
  settings?: Record<string, unknown>;
  rules: AutomationRule[];
}

export interface SetupBackupBundle {
  kind: typeof SETUP_BACKUP_KIND;
  schema_version: typeof SETUP_BACKUP_SCHEMA_VERSION;
  exported_at: string;
  device_id?: string;
  can_do_version?: string;
  secrets_included: boolean;
  preferences?: Partial<UserPreferences>;
  automations?: BackupAutomationsPayload;
  wifi?: BackupWifiMetadata;
  mqtt?: BackupMqttMetadata;
  credentials_vault: EncryptedCredentialsVault | null;
}

export interface BackupValidationSuccess {
  valid: true;
  bundle: SetupBackupBundle;
  hasPreferences: boolean;
  automationCount: number;
  wifiNetworkCount: number;
  hasMqtt: boolean;
  hasEncryptedVault: boolean;
  needsWifiPasswords: string[];
  needsApPassword: boolean;
  needsMqttPassword: boolean;
}

export interface BackupValidationFailure {
  valid: false;
  error: string;
}

export type BackupValidationResult = BackupValidationSuccess | BackupValidationFailure;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.trim();
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new Error('Invalid base64 encoding');
  }
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Strip any accidental password fields from Wi-Fi metadata before export.
 */
export function stripSecretsFromWifi(raw: {
  ap_mode?: string;
  ap_ssid?: string;
  has_ap_password?: boolean;
  ap_password?: unknown;
  known_networks?: Array<{
    ssid: string;
    priority?: number;
    has_password?: boolean;
    password?: unknown;
  }>;
}): BackupWifiMetadata {
  const apMode: BackupWifiMetadata['ap_mode'] =
    raw.ap_mode === 'always_on' || raw.ap_mode === 'disabled' ? raw.ap_mode : 'auto';
  const apSsid = typeof raw.ap_ssid === 'string' ? raw.ap_ssid.slice(0, 32) : '';
  const hasApPassword =
    typeof raw.has_ap_password === 'boolean'
      ? raw.has_ap_password
      : typeof raw.ap_password === 'string' && raw.ap_password.length > 0;

  const seen = new Set<string>();
  const knownNetworks: BackupKnownNetwork[] = [];
  for (const net of raw.known_networks || []) {
    if (!net || typeof net.ssid !== 'string') continue;
    const ssid = net.ssid.trim().slice(0, 32);
    if (!ssid || seen.has(ssid)) continue;
    seen.add(ssid);
    const priority =
      typeof net.priority === 'number' && Number.isFinite(net.priority)
        ? Math.max(1, Math.min(100, Math.round(net.priority)))
        : 50;
    const hasPassword =
      typeof net.has_password === 'boolean'
        ? net.has_password
        : typeof net.password === 'string' && net.password.length > 0;
    knownNetworks.push({ ssid, priority, has_password: hasPassword });
  }

  return {
    ap_mode: apMode,
    ap_ssid: apSsid,
    has_ap_password: hasApPassword,
    known_networks: knownNetworks,
  };
}

/**
 * Strip any accidental password field from MQTT metadata before export.
 */
export function stripSecretsFromMqtt(raw: {
  enabled?: boolean;
  ha_discovery?: boolean;
  broker_url?: string;
  username?: string;
  has_password?: boolean;
  password?: unknown;
}): BackupMqttMetadata {
  const hasPassword =
    typeof raw.has_password === 'boolean'
      ? raw.has_password
      : typeof raw.password === 'string' && raw.password.length > 0;

  return {
    enabled: Boolean(raw.enabled),
    ha_discovery: Boolean(raw.ha_discovery),
    broker_url: typeof raw.broker_url === 'string' ? raw.broker_url.slice(0, 256) : '',
    username: typeof raw.username === 'string' ? raw.username.slice(0, 128) : '',
    has_password: hasPassword,
  };
}

/**
 * Assemble a canonical Setup Backup bundle.
 * Passwords are ALWAYS stripped from cleartext metadata; secrets only appear inside
 * `credentials_vault` when the user explicitly opts in with a passphrase.
 */
export function buildSetupBackupBundle(params: {
  deviceId?: string;
  canDoVersion?: string;
  preferences?: Partial<UserPreferences>;
  automations?: BackupAutomationsPayload;
  wifi?: Parameters<typeof stripSecretsFromWifi>[0];
  mqtt?: Parameters<typeof stripSecretsFromMqtt>[0];
  vault?: EncryptedCredentialsVault | null;
}): SetupBackupBundle {
  const vault = params.vault ?? null;
  const bundle: SetupBackupBundle = {
    kind: SETUP_BACKUP_KIND,
    schema_version: SETUP_BACKUP_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    secrets_included: vault !== null,
    credentials_vault: vault,
  };

  if (params.deviceId) bundle.device_id = params.deviceId;
  if (params.canDoVersion) bundle.can_do_version = params.canDoVersion;
  if (params.preferences) bundle.preferences = params.preferences;
  if (params.automations) {
    bundle.automations = {
      settings: params.automations.settings,
      rules: Array.isArray(params.automations.rules) ? params.automations.rules : [],
    };
  }
  if (params.wifi) bundle.wifi = stripSecretsFromWifi(params.wifi);
  if (params.mqtt) bundle.mqtt = stripSecretsFromMqtt(params.mqtt);

  return bundle;
}

export function isEncryptedVaultObject(raw: unknown): raw is EncryptedCredentialsVault {
  if (!isPlainObject(raw)) return false;
  if (raw.v !== VAULT_FORMAT_VERSION) return false;
  if (raw.kdf !== 'PBKDF2-SHA256') return false;
  if (raw.cipher !== 'AES-256-GCM') return false;
  if (
    typeof raw.iterations !== 'number' ||
    !Number.isInteger(raw.iterations) ||
    raw.iterations < VAULT_MIN_ITERATIONS ||
    raw.iterations > VAULT_MAX_ITERATIONS
  ) {
    return false;
  }
  if (
    typeof raw.salt_b64 !== 'string' ||
    typeof raw.iv_b64 !== 'string' ||
    typeof raw.ciphertext_b64 !== 'string'
  ) {
    return false;
  }
  try {
    const salt = base64ToBytes(raw.salt_b64);
    const iv = base64ToBytes(raw.iv_b64);
    const ct = base64ToBytes(raw.ciphertext_b64);
    return salt.length === 16 && iv.length === 12 && ct.length >= 16 && ct.length <= 24_576;
  } catch {
    return false;
  }
}

/**
 * Strictly validate an imported backup JSON object and identify which credentials
 * must be unlocked from the vault or re-entered manually by the user.
 */
export function validateBackupBundle(raw: unknown): BackupValidationResult {
  if (!isPlainObject(raw)) {
    return { valid: false, error: 'Backup file must contain a JSON object.' };
  }
  if (raw.kind !== SETUP_BACKUP_KIND) {
    return { valid: false, error: 'Not a CAN Do setup backup file (missing or invalid "kind").' };
  }
  if (raw.schema_version !== SETUP_BACKUP_SCHEMA_VERSION) {
    return {
      valid: false,
      error: `Unsupported backup schema version: ${String(raw.schema_version ?? 'unknown')}.`,
    };
  }

  let preferences: Partial<UserPreferences> | undefined;
  if (raw.preferences !== undefined && raw.preferences !== null) {
    if (!isPlainObject(raw.preferences)) {
      return { valid: false, error: 'Invalid "preferences" section in backup file.' };
    }
    preferences = raw.preferences as unknown as Partial<UserPreferences>;
  }

  let automations: BackupAutomationsPayload | undefined;
  if (raw.automations !== undefined && raw.automations !== null) {
    if (!isPlainObject(raw.automations) || !Array.isArray(raw.automations.rules)) {
      return { valid: false, error: 'Invalid "automations" section: expected an object with a rules array.' };
    }
    automations = {
      settings: isPlainObject(raw.automations.settings) ? raw.automations.settings : undefined,
      rules: raw.automations.rules as AutomationRule[],
    };
  }

  let wifi: BackupWifiMetadata | undefined;
  if (raw.wifi !== undefined && raw.wifi !== null) {
    if (!isPlainObject(raw.wifi)) {
      return { valid: false, error: 'Invalid "wifi" section in backup file.' };
    }
    const rawKnown = Array.isArray(raw.wifi.known_networks) ? raw.wifi.known_networks : [];
    if (rawKnown.length > 32) {
      return { valid: false, error: 'Backup contains too many Wi-Fi networks (max 32).' };
    }
    wifi = stripSecretsFromWifi({
      ap_mode: typeof raw.wifi.ap_mode === 'string' ? raw.wifi.ap_mode : undefined,
      ap_ssid: typeof raw.wifi.ap_ssid === 'string' ? raw.wifi.ap_ssid : undefined,
      has_ap_password: typeof raw.wifi.has_ap_password === 'boolean' ? raw.wifi.has_ap_password : undefined,
      known_networks: rawKnown
        .filter((item): item is Record<string, unknown> => isPlainObject(item) && typeof item.ssid === 'string')
        .map((item) => ({
          ssid: String(item.ssid),
          priority: typeof item.priority === 'number' ? item.priority : 50,
          has_password: typeof item.has_password === 'boolean' ? item.has_password : false,
        })),
    });
  }

  let mqtt: BackupMqttMetadata | undefined;
  if (raw.mqtt !== undefined && raw.mqtt !== null) {
    if (!isPlainObject(raw.mqtt)) {
      return { valid: false, error: 'Invalid "mqtt" section in backup file.' };
    }
    mqtt = stripSecretsFromMqtt({
      enabled: typeof raw.mqtt.enabled === 'boolean' ? raw.mqtt.enabled : false,
      ha_discovery: typeof raw.mqtt.ha_discovery === 'boolean' ? raw.mqtt.ha_discovery : false,
      broker_url: typeof raw.mqtt.broker_url === 'string' ? raw.mqtt.broker_url : '',
      username: typeof raw.mqtt.username === 'string' ? raw.mqtt.username : '',
      has_password: typeof raw.mqtt.has_password === 'boolean' ? raw.mqtt.has_password : false,
    });
  }

  let vault: EncryptedCredentialsVault | null = null;
  if (raw.credentials_vault !== undefined && raw.credentials_vault !== null) {
    if (!isEncryptedVaultObject(raw.credentials_vault)) {
      return { valid: false, error: 'Encrypted credentials vault is malformed or uses unsupported parameters.' };
    }
    vault = raw.credentials_vault;
  }

  if (!preferences && !automations && !wifi && !mqtt) {
    return { valid: false, error: 'Backup file does not contain any restorable sections.' };
  }

  const bundle: SetupBackupBundle = {
    kind: SETUP_BACKUP_KIND,
    schema_version: SETUP_BACKUP_SCHEMA_VERSION,
    exported_at: typeof raw.exported_at === 'string' ? raw.exported_at : new Date().toISOString(),
    device_id: typeof raw.device_id === 'string' ? raw.device_id : undefined,
    can_do_version: typeof raw.can_do_version === 'string' ? raw.can_do_version : undefined,
    secrets_included: vault !== null,
    preferences,
    automations,
    wifi,
    mqtt,
    credentials_vault: vault,
  };

  const needsWifiPasswords = (wifi?.known_networks || [])
    .filter((net) => net.has_password)
    .map((net) => net.ssid);
  const needsApPassword = Boolean(wifi?.has_ap_password && wifi.ap_ssid);
  const needsMqttPassword = Boolean(mqtt?.has_password);

  return {
    valid: true,
    bundle,
    hasPreferences: Boolean(preferences),
    automationCount: automations?.rules.length ?? 0,
    wifiNetworkCount: wifi?.known_networks.length ?? 0,
    hasMqtt: Boolean(mqtt),
    hasEncryptedVault: vault !== null,
    needsWifiPasswords,
    needsApPassword,
    needsMqttPassword,
  };
}

export function isWebCryptoAvailable(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.subtle !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  );
}

/**
 * Encrypt secrets payload using PBKDF2-SHA256 + AES-256-GCM via WebCrypto.
 * Wire-compatible with ESP32 firmware `cred_store_encrypt_vault()` (mbedTLS).
 */
export async function encryptVaultWebCrypto(
  passphrase: string,
  secrets: VaultSecretsPayload,
  iterations = VAULT_DEFAULT_ITERATIONS
): Promise<EncryptedCredentialsVault> {
  if (!isWebCryptoAvailable()) {
    throw new Error('WebCrypto API is unavailable in this browser context.');
  }
  if (passphrase.length < VAULT_MIN_PASSPHRASE_LENGTH || passphrase.length > VAULT_MAX_PASSPHRASE_LENGTH) {
    throw new Error(
      `Passphrase must be between ${VAULT_MIN_PASSPHRASE_LENGTH} and ${VAULT_MAX_PASSPHRASE_LENGTH} characters.`
    );
  }
  if (!Number.isInteger(iterations) || iterations < VAULT_MIN_ITERATIONS || iterations > VAULT_MAX_ITERATIONS) {
    throw new Error('PBKDF2 iteration count out of safe bounds.');
  }

  const encoder = new TextEncoder();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  const aesKey = await globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );

  const plaintext = encoder.encode(JSON.stringify(secrets));
  const encryptedBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    aesKey,
    plaintext
  );

  return {
    v: VAULT_FORMAT_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    cipher: 'AES-256-GCM',
    salt_b64: bytesToBase64(salt),
    iv_b64: bytesToBase64(iv),
    ciphertext_b64: bytesToBase64(new Uint8Array(encryptedBuf)),
  };
}

/**
 * Decrypt a PBKDF2-SHA256 + AES-256-GCM credentials vault via WebCrypto.
 * Wire-compatible with vaults produced by ESP32 firmware `cred_store_encrypt_vault()`.
 */
export async function decryptVaultWebCrypto(
  passphrase: string,
  vault: EncryptedCredentialsVault
): Promise<VaultSecretsPayload> {
  if (!isWebCryptoAvailable()) {
    throw new Error('WebCrypto API is unavailable in this browser context.');
  }
  if (!isEncryptedVaultObject(vault)) {
    throw new Error('Encrypted credentials vault is malformed.');
  }
  if (!passphrase) {
    throw new Error('Passphrase is required.');
  }

  const salt = base64ToBytes(vault.salt_b64);
  const iv = base64ToBytes(vault.iv_b64);
  const ciphertextWithTag = base64ToBytes(vault.ciphertext_b64);

  const encoder = new TextEncoder();
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  const aesKey = await globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: vault.iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, tagLength: 128 },
      aesKey,
      ciphertextWithTag as BufferSource
    );
  } catch {
    throw new Error('Incorrect passphrase or corrupted credentials vault.');
  }

  const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
  if (!isPlainObject(parsed)) {
    throw new Error('Decrypted credentials payload is malformed.');
  }

  const wifiPasswords: Record<string, string> = {};
  if (isPlainObject(parsed.wifi_passwords)) {
    for (const [ssid, pw] of Object.entries(parsed.wifi_passwords)) {
      if (typeof ssid === 'string' && typeof pw === 'string') {
        wifiPasswords[ssid] = pw;
      }
    }
  }

  return {
    wifi_passwords: wifiPasswords,
    ap_password: typeof parsed.ap_password === 'string' ? parsed.ap_password : '',
    mqtt_password: typeof parsed.mqtt_password === 'string' ? parsed.mqtt_password : '',
  };
}
