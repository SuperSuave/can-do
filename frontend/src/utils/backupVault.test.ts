import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  SETUP_BACKUP_KIND,
  SETUP_BACKUP_SCHEMA_VERSION,
  buildSetupBackupBundle,
  validateBackupBundle,
  encryptVaultWebCrypto,
  decryptVaultWebCrypto,
  EncryptedCredentialsVault,
  VaultSecretsPayload,
} from './backupVault';

describe('backupVault — setup backup schema & AES-256-GCM vault', () => {
  it('strips all cleartext Wi-Fi, AP, and MQTT passwords by default', () => {
    const bundle = buildSetupBackupBundle({
      deviceId: 'can-do-A1B2',
      canDoVersion: '2.10.2',
      preferences: {
        vehicle_id: 'ev6',
        unit_system: 'imperial',
        onboarding_completed: true,
      },
      automations: {
        settings: { unit_system: 'imperial' },
        rules: [],
      },
      wifi: {
        ap_mode: 'auto',
        ap_ssid: 'CAN Do-A1B2',
        ap_password: 'super-secret-ap-password',
        known_networks: [
          { ssid: 'HomeWiFi', priority: 90, password: 'my-home-wifi-secret' },
          { ssid: 'OpenCoffeeShop', priority: 20, password: '' },
        ],
      },
      mqtt: {
        enabled: true,
        ha_discovery: true,
        broker_url: 'mqtt://homeassistant.local:1883',
        username: 'cando',
        password: 'my-mqtt-broker-secret',
      },
    });

    const serialized = JSON.stringify(bundle);
    assert.ok(!serialized.includes('super-secret-ap-password'));
    assert.ok(!serialized.includes('my-home-wifi-secret'));
    assert.ok(!serialized.includes('my-mqtt-broker-secret'));

    assert.strictEqual(bundle.kind, SETUP_BACKUP_KIND);
    assert.strictEqual(bundle.schema_version, SETUP_BACKUP_SCHEMA_VERSION);
    assert.strictEqual(bundle.secrets_included, false);
    assert.strictEqual(bundle.credentials_vault, null);
    assert.strictEqual(bundle.wifi?.has_ap_password, true);
    assert.deepStrictEqual(bundle.wifi?.known_networks, [
      { ssid: 'HomeWiFi', priority: 90, has_password: true },
      { ssid: 'OpenCoffeeShop', priority: 20, has_password: false },
    ]);
    assert.strictEqual(bundle.mqtt?.has_password, true);
  });

  it('detects password-stripped networks and MQTT broker needing re-entry on restore', () => {
    const bundle = buildSetupBackupBundle({
      wifi: {
        ap_mode: 'always_on',
        ap_ssid: 'CAN Do-EV6',
        has_ap_password: true,
        known_networks: [
          { ssid: 'GarageWiFi', priority: 80, has_password: true },
          { ssid: 'GuestOpen', priority: 30, has_password: false },
          { ssid: 'PhoneHotspot', priority: 100, has_password: true },
        ],
      },
      mqtt: {
        enabled: true,
        ha_discovery: false,
        broker_url: 'mqtt://192.168.1.50:1883',
        username: 'ha_user',
        has_password: true,
      },
    });

    const result = validateBackupBundle(bundle);
    assert.strictEqual(result.valid, true);
    if (!result.valid) return;

    assert.strictEqual(result.hasEncryptedVault, false);
    assert.strictEqual(result.wifiNetworkCount, 3);
    assert.strictEqual(result.hasMqtt, true);
    assert.deepStrictEqual(result.needsWifiPasswords, ['GarageWiFi', 'PhoneHotspot']);
    assert.strictEqual(result.needsApPassword, true);
    assert.strictEqual(result.needsMqttPassword, true);
  });

  it('round-trips PBKDF2-SHA256 + AES-256-GCM vault and interoperates with Node/mbedTLS wire format', async () => {
    const secrets: VaultSecretsPayload = {
      wifi_passwords: {
        HomeWiFi: 'correct-horse-battery-staple',
        Hotspot: 'roadtrip2026!',
      },
      ap_password: 'candorules',
      mqtt_password: 'mqtt-secret-password',
    };

    const passphrase = 'MyStrongVaultPassphrase!';
    const vault = await encryptVaultWebCrypto(passphrase, secrets, 10_000);

    assert.strictEqual(vault.v, 1);
    assert.strictEqual(vault.kdf, 'PBKDF2-SHA256');
    assert.strictEqual(vault.cipher, 'AES-256-GCM');
    assert.strictEqual(vault.iterations, 10_000);

    // 1. Decrypt via WebCrypto
    const decrypted = await decryptVaultWebCrypto(passphrase, vault);
    assert.deepStrictEqual(decrypted, secrets);

    // 2. Verify exact wire compatibility with Node crypto (same layout as ESP32 mbedTLS: ct || 16B tag)
    const salt = Buffer.from(vault.salt_b64, 'base64');
    const iv = Buffer.from(vault.iv_b64, 'base64');
    const combined = Buffer.from(vault.ciphertext_b64, 'base64');
    assert.strictEqual(salt.length, 16);
    assert.strictEqual(iv.length, 12);
    assert.ok(combined.length > 16);

    const ct = combined.subarray(0, combined.length - 16);
    const tag = combined.subarray(combined.length - 16);
    const key = crypto.pbkdf2Sync(passphrase, salt, vault.iterations, 32, 'sha256');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    assert.deepStrictEqual(JSON.parse(plain), secrets);

    // 3. Encrypt with Node crypto (simulating ESP32 mbedTLS) and decrypt in WebCrypto
    const espSalt = crypto.randomBytes(16);
    const espIv = crypto.randomBytes(12);
    const espKey = crypto.pbkdf2Sync(passphrase, espSalt, 10_000, 32, 'sha256');
    const cipher = crypto.createCipheriv('aes-256-gcm', espKey, espIv);
    const espCt = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()]);
    const espTag = cipher.getAuthTag();
    const espVault: EncryptedCredentialsVault = {
      v: 1,
      kdf: 'PBKDF2-SHA256',
      iterations: 10_000,
      cipher: 'AES-256-GCM',
      salt_b64: espSalt.toString('base64'),
      iv_b64: espIv.toString('base64'),
      ciphertext_b64: Buffer.concat([espCt, espTag]).toString('base64'),
    };
    const fromEsp = await decryptVaultWebCrypto(passphrase, espVault);
    assert.deepStrictEqual(fromEsp, secrets);
  });

  it('rejects wrong passphrase and tampered ciphertext/tag', async () => {
    const secrets: VaultSecretsPayload = {
      wifi_passwords: { NetA: 'secret-1' },
      ap_password: 'ap-secret',
      mqtt_password: 'mqtt-secret',
    };
    const vault = await encryptVaultWebCrypto('ValidPassphrase123', secrets, 10_000);

    await assert.rejects(
      () => decryptVaultWebCrypto('WrongPassphrase123', vault),
      /Incorrect passphrase/i
    );

    // Flip 1 byte in ciphertext/tag
    const tamperedBytes = Buffer.from(vault.ciphertext_b64, 'base64');
    tamperedBytes[tamperedBytes.length - 1] ^= 0xff;
    const tamperedVault: EncryptedCredentialsVault = {
      ...vault,
      ciphertext_b64: tamperedBytes.toString('base64'),
    };

    await assert.rejects(
      () => decryptVaultWebCrypto('ValidPassphrase123', tamperedVault),
      /Incorrect passphrase/i
    );
  });

  it('rejects malformed backup bundles and invalid vaults', () => {
    assert.strictEqual(validateBackupBundle(null).valid, false);
    assert.strictEqual(validateBackupBundle({}).valid, false);
    assert.strictEqual(validateBackupBundle({ kind: 'wrong', schema_version: 1 }).valid, false);
    assert.strictEqual(
      validateBackupBundle({ kind: SETUP_BACKUP_KIND, schema_version: 99, preferences: {} }).valid,
      false
    );
    assert.strictEqual(
      validateBackupBundle({
        kind: SETUP_BACKUP_KIND,
        schema_version: 1,
        credentials_vault: null,
      }).valid,
      false
    );
    assert.strictEqual(
      validateBackupBundle({
        kind: SETUP_BACKUP_KIND,
        schema_version: 1,
        preferences: {},
        credentials_vault: {
          v: 1,
          kdf: 'PBKDF2-SHA256',
          iterations: 5, // Below minimum safe bound
          cipher: 'AES-256-GCM',
          salt_b64: Buffer.alloc(16).toString('base64'),
          iv_b64: Buffer.alloc(12).toString('base64'),
          ciphertext_b64: Buffer.alloc(32).toString('base64'),
        },
      }).valid,
      false
    );
  });
});
