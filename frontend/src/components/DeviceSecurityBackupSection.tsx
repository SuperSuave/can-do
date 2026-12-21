import React, { useState, useRef } from 'react';
import {
  Button,
  Checkbox,
  Chip,
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
  ModalHeader,
  ModalHeading,
  ModalBody,
  ModalFooter,
} from '@heroui/react';
import {
  Shield,
  ShieldAlert,
  Lock,
  Unlock,
  Download,
  Upload,
  KeyRound,
  AlertTriangle,
  CheckCircle2,
  FileJson,
  Wifi,
  Server,
  Sliders,
  Zap,
  Eye,
  EyeOff,
} from 'lucide-react';
import type { SystemStatusSnapshot } from '../utils/systemStatus';
import type { UserPreferences } from '../types/settings';
import type { AutomationRule } from '../types/automation';
import {
  buildSetupBackupBundle,
  validateBackupBundle,
  BackupValidationSuccess,
  EncryptedCredentialsVault,
  VAULT_MIN_PASSPHRASE_LENGTH,
} from '../utils/backupVault';

export interface DeviceSecurityBackupSectionProps {
  status: SystemStatusSnapshot | null;
  connected: boolean;
  getApiUrl: (endpoint: string) => string;
  preferences?: UserPreferences;
  automationRules?: AutomationRule[];
  onUpdatePreferences?: (prefs: Partial<UserPreferences>) => void;
  onPullAutomationsFromDevice?: (silent?: boolean) => Promise<void>;
  onRefreshDevice: () => Promise<void>;
  onTriggerReboot: (title: string, message: string) => void;
  showNotice: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export const DeviceSecurityBackupSection: React.FC<DeviceSecurityBackupSectionProps> = ({
  status,
  connected,
  getApiUrl,
  preferences,
  automationRules = [],
  onUpdatePreferences,
  onPullAutomationsFromDevice,
  onRefreshDevice,
  onTriggerReboot,
  showNotice,
}) => {
  // --- Hardware NVS Encryption Opt-In State ---
  const [nvsModalOpen, setNvsModalOpen] = useState(false);
  const [nvsConfirmChecked, setNvsConfirmChecked] = useState(false);
  const [nvsEncrypting, setNvsEncrypting] = useState(false);
  const [nvsError, setNvsError] = useState<string | null>(null);

  // --- Backup Export State ---
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState('');
  const [showExportPassphrase, setShowExportPassphrase] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // --- Backup Restore State ---
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<BackupValidationSuccess | null>(null);
  const [restorePrefs, setRestorePrefs] = useState(true);
  const [restoreAutos, setRestoreAutos] = useState(true);
  const [restoreWifi, setRestoreWifi] = useState(true);
  const [restoreMqtt, setRestoreMqtt] = useState(true);
  const [useEncryptedVault, setUseEncryptedVault] = useState(true);
  const [vaultPassphrase, setVaultPassphrase] = useState('');
  const [showVaultPassphrase, setShowVaultPassphrase] = useState(false);
  const [manualWifiPasswords, setManualWifiPasswords] = useState<Record<string, string>>({});
  const [manualApPassword, setManualApPassword] = useState('');
  const [manualMqttPassword, setManualMqttPassword] = useState('');
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const isEncrypted = Boolean(status?.nvs_encrypted);
  const hwSupported = status?.nvs_hw_encryption_supported !== false && status?.target !== 'esp32c3';
  const freeKeySlots = typeof status?.efuse_free_key_slots === 'number' ? status.efuse_free_key_slots : null;
  const hmacKeySlot = typeof status?.nvs_hmac_key_slot === 'number' ? status.nvs_hmac_key_slot : null;
  const canEnableHwEncryption =
    connected && !isEncrypted && hwSupported && (freeKeySlots === null || freeKeySlots > 0);

  // --- Enable Hardware NVS Encryption ---
  const handleEnableHwEncryption = async () => {
    if (!nvsConfirmChecked || nvsEncrypting) return;
    setNvsEncrypting(true);
    setNvsError(null);
    try {
      const res = await fetch(getApiUrl('/api/system/nvs_encrypt'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.status === 'error') {
        throw new Error(data.message || `Device returned HTTP ${res.status}`);
      }
      setNvsModalOpen(false);
      setNvsConfirmChecked(false);
      onTriggerReboot(
        'Hardware encryption enabled',
        '1 chip fuse key slot was set up. Saved passwords were moved and encrypted, and the device is restarting.'
      );
    } catch (err: any) {
      setNvsError(err?.message || 'Could not turn on hardware encryption.');
    } finally {
      setNvsEncrypting(false);
    }
  };

  // --- Export One-Click Setup Backup ---
  const handleExportBackup = async () => {
    setExportError(null);

    if (includeSecrets) {
      if (exportPassphrase.length < VAULT_MIN_PASSPHRASE_LENGTH) {
        setExportError(`Passphrase must be at least ${VAULT_MIN_PASSPHRASE_LENGTH} characters.`);
        return;
      }
      if (exportPassphrase !== exportPassphraseConfirm) {
        setExportError('Passphrase confirmation does not match.');
        return;
      }
      if (!connected) {
        setExportError('Connect to the device to export encrypted passwords.');
        return;
      }
    }

    setIsExporting(true);
    try {
      let exportedPrefs: Partial<UserPreferences> | undefined = preferences ? { ...preferences } : undefined;
      let exportedAutos: { settings?: Record<string, unknown>; rules: AutomationRule[] } | undefined =
        automationRules.length > 0 ? { rules: automationRules } : undefined;
      let exportedWifi:
        | {
            ap_mode?: string;
            ap_ssid?: string;
            has_ap_password?: boolean;
            known_networks?: Array<{ ssid: string; priority: number; has_password?: boolean }>;
          }
        | undefined;
      let exportedMqtt:
        | {
            enabled?: boolean;
            ha_discovery?: boolean;
            broker_url?: string;
            username?: string;
            has_password?: boolean;
          }
        | undefined;
      let encryptedVault: EncryptedCredentialsVault | null = null;

      if (connected) {
        const [prefsRes, autosRes, wifiStatusRes, wifiNetsRes, mqttRes] = await Promise.all([
          fetch(getApiUrl('/api/preferences')).catch(() => null),
          fetch(getApiUrl('/api/automations')).catch(() => null),
          fetch(getApiUrl('/api/wifi/status')).catch(() => null),
          fetch(getApiUrl('/api/wifi/networks')).catch(() => null),
          fetch(getApiUrl('/api/mqtt')).catch(() => null),
        ]);

        if (prefsRes?.ok) {
          const devPrefs = await prefsRes.json().catch(() => null);
          if (devPrefs && typeof devPrefs === 'object') {
            exportedPrefs = { ...(exportedPrefs || {}), ...devPrefs };
          }
        }
        if (autosRes?.ok) {
          const devAutos = await autosRes.json().catch(() => null);
          if (devAutos && Array.isArray(devAutos.rules)) {
            exportedAutos = {
              settings: devAutos.settings && typeof devAutos.settings === 'object' ? devAutos.settings : undefined,
              rules: devAutos.rules,
            };
          }
        }
        if (wifiStatusRes?.ok || wifiNetsRes?.ok) {
          const ws = wifiStatusRes?.ok ? await wifiStatusRes.json().catch(() => ({})) : {};
          const nets = wifiNetsRes?.ok ? await wifiNetsRes.json().catch(() => []) : [];
          exportedWifi = {
            ap_mode: ws?.ap_mode || 'auto',
            ap_ssid: ws?.ap_ssid || '',
            has_ap_password: Boolean(ws?.has_ap_password),
            known_networks: Array.isArray(nets)
              ? nets.map((n: any) => ({
                  ssid: String(n.ssid || ''),
                  priority: Number(n.priority) || 50,
                  has_password: Boolean(n.has_password),
                }))
              : [],
          };
        }
        if (mqttRes?.ok) {
          const mq = await mqttRes.json().catch(() => null);
          if (mq && typeof mq === 'object') {
            exportedMqtt = {
              enabled: Boolean(mq.enabled),
              ha_discovery: Boolean(mq.ha_discovery),
              broker_url: typeof mq.broker_url === 'string' ? mq.broker_url : '',
              username: typeof mq.username === 'string' ? mq.username : '',
              has_password: Boolean(mq.has_password),
            };
          }
        }

        if (includeSecrets) {
          const vaultRes = await fetch(getApiUrl('/api/backup/vault'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passphrase: exportPassphrase }),
          });
          const vaultData = await vaultRes.json().catch(() => ({}));
          if (!vaultRes.ok || !vaultData?.vault) {
            throw new Error(vaultData?.message || `Could not encrypt saved passwords (HTTP ${vaultRes.status}).`);
          }
          encryptedVault = vaultData.vault as EncryptedCredentialsVault;
        }
      }

      const bundle = buildSetupBackupBundle({
        deviceId: status?.device_id,
        canDoVersion: status?.can_do_version,
        preferences: exportedPrefs,
        automations: exportedAutos,
        wifi: exportedWifi,
        mqtt: exportedMqtt,
        vault: encryptedVault,
      });

      const dateTag = new Date().toISOString().slice(0, 10);
      const safeId = (status?.device_id || 'device').replace(/[^a-zA-Z0-9_-]/g, '');
      const filename = `can-do-backup-${safeId}-${dateTag}.json`;
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      // Clear sensitive passphrase state after export
      setExportPassphrase('');
      setExportPassphraseConfirm('');
      showNotice(
        encryptedVault
          ? `Exported ${filename} with encrypted passwords.`
          : `Exported ${filename} (no passwords included).`,
        'success'
      );
    } catch (err: any) {
      setExportError(err?.message || 'Backup export failed.');
    } finally {
      setIsExporting(false);
    }
  };

  // --- Parse Selected Backup File ---
  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 512 * 1024) {
      showNotice('Backup file is too large (max 512 KB).', 'error');
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const validation = validateBackupBundle(parsed);
      if ('error' in validation) {
        showNotice(validation.error, 'error');
        return;
      }

      setPendingRestore(validation);
      setRestorePrefs(validation.hasPreferences);
      setRestoreAutos(validation.automationCount > 0 || Boolean(validation.bundle.automations));
      setRestoreWifi(Boolean(validation.bundle.wifi));
      setRestoreMqtt(validation.hasMqtt);
      setUseEncryptedVault(validation.hasEncryptedVault);
      setVaultPassphrase('');
      setManualWifiPasswords({});
      setManualApPassword('');
      setManualMqttPassword('');
      setRestoreError(null);
      setRestoreModalOpen(true);
    } catch {
      showNotice('Selected file is not valid JSON.', 'error');
    }
  };

  // --- Execute Setup Restore ---
  const handleConfirmRestore = async () => {
    if (!pendingRestore || isRestoring) return;
    const { bundle } = pendingRestore;

    if (!connected) {
      setRestoreError('Device is offline. Connect to your CAN Do device before restoring.');
      return;
    }

    const willUseVault =
      pendingRestore.hasEncryptedVault &&
      useEncryptedVault &&
      (restoreWifi || restoreMqtt) &&
      bundle.credentials_vault !== null;

    if (willUseVault && !vaultPassphrase) {
      setRestoreError('Enter the backup passphrase, or enter the passwords yourself.');
      return;
    }

    if (
      restoreWifi &&
      !willUseVault &&
      manualApPassword.length > 0 &&
      (manualApPassword.length < 8 || manualApPassword.length > 64)
    ) {
      setRestoreError('Hotspot password must be empty (keep existing) or 8–64 characters.');
      return;
    }

    setIsRestoring(true);
    setRestoreError(null);

    try {
      const restoredParts: string[] = [];

      // 1. Restore Preferences
      if (restorePrefs && bundle.preferences) {
        const res = await fetch(getApiUrl('/api/preferences'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bundle.preferences),
        });
        if (!res.ok) {
          throw new Error(`Could not restore settings (HTTP ${res.status}).`);
        }
        if (onUpdatePreferences) {
          onUpdatePreferences(bundle.preferences);
        }
        restoredParts.push('preferences');
      }

      // 2. Restore Automations
      if (restoreAutos && bundle.automations) {
        const res = await fetch(getApiUrl('/api/automations'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bundle.automations),
        });
        if (!res.ok) {
          throw new Error(`Failed to restore automations (HTTP ${res.status})`);
        }
        if (onPullAutomationsFromDevice) {
          await onPullAutomationsFromDevice(true);
        }
        restoredParts.push(`${bundle.automations.rules.length} automations`);
      }

      // 3. Restore Wi-Fi & MQTT (either via ESP32 encrypted vault decrypt or manual password-stripped restore)
      if (willUseVault && bundle.credentials_vault) {
        const res = await fetch(getApiUrl('/api/backup/vault/apply'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            passphrase: vaultPassphrase,
            vault: bundle.credentials_vault,
            wifi: restoreWifi ? bundle.wifi : undefined,
            mqtt: restoreMqtt ? bundle.mqtt : undefined,
            restore_wifi: restoreWifi,
            restore_mqtt: restoreMqtt,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.status === 'error') {
          throw new Error(data?.message || 'Could not unlock the encrypted passwords. Check the passphrase.');
        }
        if (restoreWifi && bundle.wifi) restoredParts.push('Wi-Fi + vault credentials');
        if (restoreMqtt && bundle.mqtt) restoredParts.push('MQTT + vault credentials');
      } else {
        if (restoreWifi && bundle.wifi) {
          // Restore SoftAP metadata + optional re-entered AP password
          const apRes = await fetch(getApiUrl('/api/wifi/ap'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ap_mode: bundle.wifi.ap_mode,
              ap_ssid: bundle.wifi.ap_ssid || undefined,
              ap_password: manualApPassword,
              keep_password: manualApPassword.length === 0,
            }),
          });
          if (!apRes.ok) {
            throw new Error(`Could not restore hotspot settings (HTTP ${apRes.status}).`);
          }

          // Restore each roaming Wi-Fi network
          for (const net of bundle.wifi.known_networks) {
            const enteredPw = manualWifiPasswords[net.ssid] || '';
            const netRes = await fetch(getApiUrl('/api/wifi/networks'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ssid: net.ssid,
                priority: net.priority,
                password: enteredPw,
                keep_password: net.has_password && enteredPw.length === 0,
              }),
            });
            if (!netRes.ok) {
              throw new Error(`Could not restore Wi-Fi network "${net.ssid}" (HTTP ${netRes.status}).`);
            }
          }
          restoredParts.push(`${bundle.wifi.known_networks.length} Wi-Fi profile(s)`);
        }

        if (restoreMqtt && bundle.mqtt) {
          const mqttRes = await fetch(getApiUrl('/api/mqtt'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              enabled: bundle.mqtt.enabled,
              ha_discovery: bundle.mqtt.ha_discovery,
              broker_url: bundle.mqtt.broker_url,
              username: bundle.mqtt.username,
              password: manualMqttPassword,
              keep_password: bundle.mqtt.has_password && manualMqttPassword.length === 0,
            }),
          });
          if (!mqttRes.ok) {
            throw new Error(`Could not restore MQTT settings (HTTP ${mqttRes.status}).`);
          }
          restoredParts.push('MQTT config');
        }
      }

      setVaultPassphrase('');
      setManualWifiPasswords({});
      setManualApPassword('');
      setManualMqttPassword('');
      setRestoreModalOpen(false);
      setPendingRestore(null);

      await onRefreshDevice();
      showNotice(
        restoredParts.length > 0
          ? `Restored ${restoredParts.join(', ')} to device.`
          : 'No sections were selected for restore.',
        'success'
      );
    } catch (err: any) {
      setRestoreError(err?.message || 'Restore failed.');
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. Hardware NVS Encryption Card (Option A) */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
              {isEncrypted ? (
                <Shield className="w-4 h-4 text-success" />
              ) : (
                <KeyRound className="w-4 h-4 text-accent" />
              )}
              <span>Password storage &amp; hardware encryption</span>
            </h4>
            <p className="text-xs text-muted leading-relaxed">
              Wi-Fi and MQTT passwords are kept only in protected device memory (NVS) and removed from plain configuration files. Status pages show only whether a password is set.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isEncrypted ? (
              <Chip color="success" variant="soft" size="sm" className="font-semibold">
                <Lock className="w-3 h-3 mr-1" />
                Encrypted{hmacKeySlot !== null ? ` (key #${hmacKeySlot})` : ''}
              </Chip>
            ) : (
              <Chip color="default" variant="soft" size="sm" className="font-semibold">
                <Unlock className="w-3 h-3 mr-1" />
                Not encrypted
              </Chip>
            )}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-surface-secondary border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 text-xs">
            {isEncrypted ? (
              <div className="flex items-start gap-2 text-success-soft-foreground">
                <CheckCircle2 className="w-4 h-4 text-success shrink-0 mt-0.5" />
                <span>
                  Hardware encryption is on for saved passwords
                  {hmacKeySlot !== null ? ` (one-time chip key #${hmacKeySlot})` : ''}. A copy of the device flash cannot read your Wi-Fi or MQTT passwords.
                </span>
              </div>
            ) : hwSupported ? (
              <div className="space-y-1">
                <div className="font-semibold text-foreground">
                  Optional encryption for stored passwords
                </div>
                <p className="text-[11px] text-muted leading-relaxed">
                  By default, the firmware uses <strong>no one-time chip fuses</strong>. Turning on hardware encryption uses one eFuse key slot to protect stored passwords. USB and Wi-Fi updates still work.
                  {freeKeySlots !== null && (
                    <span className="ml-1 font-mono text-foreground">
                      ({freeKeySlots} of 6 key slots free)
                    </span>
                  )}
                </p>
              </div>
            ) : (
              <div className="text-[11px] text-muted">
                Hardware encryption for stored passwords needs an ESP32-S3 device. Passwords stay in protected device memory (NVS).
              </div>
            )}
          </div>

          {!isEncrypted && hwSupported && (
            <Button
              variant="outline"
              size="sm"
              isDisabled={!canEnableHwEncryption}
              onPress={() => {
                setNvsConfirmChecked(false);
                setNvsError(null);
                setNvsModalOpen(true);
              }}
              className="shrink-0 border-warning/50 bg-warning-soft text-warning-soft-foreground hover:opacity-90 font-semibold text-xs px-3 py-2"
            >
              <ShieldAlert className="w-3.5 h-3.5 mr-1.5 text-warning" />
              Turn on hardware encryption (uses 1 chip fuse)
            </Button>
          )}
        </div>
      </div>

      {/* 2. One-Click Setup Backup & Restore Card */}
      <div className="can-do-card p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
            <FileJson className="w-4 h-4 text-accent" />
            <span>Setup backup &amp; restore</span>
          </h4>
          <p className="text-xs text-muted leading-relaxed">
            Save or move your full device setup (settings, automation rules, Wi-Fi networks, and MQTT settings) in one <span className="font-mono">.json</span> file. Passwords are removed by default. You can add them with passphrase encryption if you choose.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Export Panel */}
          <div className="p-4 rounded-xl bg-surface-secondary border border-border space-y-3 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <Download className="w-3.5 h-3.5 text-accent" />
                  Export Device Setup
                </span>
                <span className="text-[10px] font-mono text-muted">
                  {includeSecrets ? 'Encrypted passwords' : 'No passwords'}
                </span>
              </div>

              <Checkbox
                isSelected={includeSecrets}
                onChange={(selected) => {
                  setIncludeSecrets(selected);
                  setExportError(null);
                }}
                className="items-start"
              >
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Checkbox.Content>
                  <span className="text-xs font-medium text-foreground">
                    Include Wi-Fi &amp; MQTT passwords (encrypted)
                  </span>
                  <span className="block text-[11px] text-muted">
                    Passwords are encrypted on the device before download.
                  </span>
                </Checkbox.Content>
              </Checkbox>

              {includeSecrets && (
                <div className="space-y-2.5 pt-1">
                  <div>
                    <label className="block text-[11px] font-semibold text-muted mb-1">
                      Backup passphrase (at least {VAULT_MIN_PASSPHRASE_LENGTH} characters)
                    </label>
                    <div className="relative">
                      <input
                        type={showExportPassphrase ? 'text' : 'password'}
                        value={exportPassphrase}
                        onChange={(e) => setExportPassphrase(e.target.value)}
                        placeholder="Enter a strong passphrase"
                        autoComplete="new-password"
                        className="w-full px-3 py-1.5 pr-9 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-accent"
                      />
                      <button
                        type="button"
                        onClick={() => setShowExportPassphrase((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-foreground p-0.5"
                        aria-label={showExportPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                      >
                        {showExportPassphrase ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-muted mb-1">
                      Confirm Passphrase
                    </label>
                    <input
                      type={showExportPassphrase ? 'text' : 'password'}
                      value={exportPassphraseConfirm}
                      onChange={(e) => setExportPassphraseConfirm(e.target.value)}
                      placeholder="Re-enter passphrase"
                      autoComplete="new-password"
                      className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-accent"
                    />
                  </div>
                </div>
              )}

              {exportError && (
                <div className="p-2.5 rounded-lg bg-danger-soft border border-danger/40 text-[11px] text-danger-soft-foreground">
                  {exportError}
                </div>
              )}
            </div>

            <Button
              variant="primary"
              size="sm"
              isDisabled={isExporting}
              onPress={handleExportBackup}
              className="w-full py-2 rounded-xl bg-accent hover:bg-accent-hover text-accent-foreground font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {isExporting
                  ? includeSecrets
                    ? 'Encrypting and exporting...'
                    : 'Exporting Setup...'
                  : 'Export Setup Backup (.json)'}
              </span>
            </Button>
          </div>

          {/* Restore Panel */}
          <div className="p-4 rounded-xl bg-surface-secondary border border-border space-y-3 flex flex-col justify-between">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-accent" />
                  Restore Device Setup
                </span>
                <span className="text-[10px] font-mono text-muted">Format v1</span>
              </div>
              <p className="text-[11px] text-muted leading-relaxed">
                Select a <span className="font-mono">can-do-backup-*.json</span> file to see what it contains. If it has encrypted passwords, enter your passphrase. If not, enter the Wi-Fi and MQTT passwords yourself.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleSelectRestoreFile}
                className="hidden"
              />
            </div>

            <Button
              variant="outline"
              size="sm"
              isDisabled={!connected}
              onPress={() => fileInputRef.current?.click()}
              className="w-full py-2 rounded-xl border-border bg-surface hover:bg-default-hover text-foreground font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5 text-accent" />
              <span>Select a backup file...</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Modal 1: Opt-in Hardware NVS Encryption Confirmation */}
      <Modal
        isOpen={nvsModalOpen}
        onOpenChange={(open) => {
          if (!nvsEncrypting) setNvsModalOpen(open);
        }}
      >
        <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-md">
          <ModalContainer placement="center" className="p-4">
            <ModalDialog className="w-full max-w-lg rounded-2xl bg-overlay text-overlay-foreground border border-warning/40 shadow-overlay overflow-hidden">
              <ModalHeader className="p-5 pb-3 border-b border-separator">
                <ModalHeading className="text-base font-bold text-foreground flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-warning" />
                  <span>Turn on hardware encryption?</span>
                </ModalHeading>
              </ModalHeader>

              <ModalBody className="p-5 space-y-3.5 text-xs text-muted leading-relaxed">
                <div className="p-3 rounded-xl bg-warning-soft border border-warning/40 text-warning-soft-foreground flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-foreground">One-time action:</strong> this uses <strong>1 of {freeKeySlots ?? 6}</strong> remaining chip fuse (eFuse) key slots. This cannot be undone.
                  </div>
                </div>

                <ul className="space-y-2 list-disc pl-4 text-foreground/90">
                  <li>
                    <strong>Automatic move:</strong> saved Wi-Fi and MQTT passwords, settings, and Bluetooth pairings are copied to memory. Protected storage is then reset with encryption, and your data is put back before the device restarts.
                  </li>
                  <li>
                    <strong>Updates still work:</strong> full flash encryption and Secure Boot stay <em>off</em>, so Wi-Fi and USB updates keep working.
                  </li>
                  <li>
                    <strong>Before you start:</strong> export a setup backup above, in case power is lost during the change.
                  </li>
                </ul>

                <div className="pt-1">
                  <Checkbox isSelected={nvsConfirmChecked} onChange={setNvsConfirmChecked}>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Checkbox.Content>
                      <span className="text-xs font-semibold text-foreground">
                        I understand this permanently uses 1 chip fuse (eFuse) key slot.
                      </span>
                    </Checkbox.Content>
                  </Checkbox>
                </div>

                {nvsError && (
                  <div className="p-2.5 rounded-lg bg-danger-soft border border-danger/40 text-danger-soft-foreground">
                    {nvsError}
                  </div>
                )}
              </ModalBody>

              <ModalFooter className="p-4 pt-3 border-t border-separator flex items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  isDisabled={nvsEncrypting}
                  onPress={() => setNvsModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  isDisabled={!nvsConfirmChecked || nvsEncrypting}
                  onPress={handleEnableHwEncryption}
                  className="font-bold"
                >
                  {nvsEncrypting ? 'Setting up and moving data...' : 'Use 1 chip fuse & turn on encryption'}
                </Button>
              </ModalFooter>
            </ModalDialog>
          </ModalContainer>
        </ModalBackdrop>
      </Modal>

      {/* Modal 2: Setup Backup Restore Preview & Credential Prompt */}
      <Modal
        isOpen={restoreModalOpen}
        onOpenChange={(open) => {
          if (!isRestoring) setRestoreModalOpen(open);
        }}
      >
        <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-md">
          <ModalContainer placement="center" className="p-4">
            <ModalDialog className="w-full max-w-xl rounded-2xl bg-overlay text-overlay-foreground border border-border shadow-overlay overflow-hidden max-h-[90vh] flex flex-col">
              <ModalHeader className="p-5 pb-3 border-b border-separator shrink-0">
                <ModalHeading className="text-base font-bold text-foreground flex items-center gap-2">
                  <Upload className="w-4 h-4 text-accent" />
                  <span>Restore CAN Do Setup Backup</span>
                </ModalHeading>
              </ModalHeader>

              {pendingRestore && (
                <ModalBody className="p-5 space-y-4 overflow-y-auto text-xs">
                  {/* Backup metadata summary */}
                  <div className="p-3 rounded-xl bg-surface-secondary border border-border flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-foreground">
                        Source: <span className="font-mono">{pendingRestore.bundle.device_id || 'Unknown device'}</span>
                      </div>
                      <div className="text-muted">
                        Exported {new Date(pendingRestore.bundle.exported_at).toLocaleString()}
                        {pendingRestore.bundle.can_do_version ? ` • v${pendingRestore.bundle.can_do_version}` : ''}
                      </div>
                    </div>
                    <Chip
                      color={pendingRestore.hasEncryptedVault ? 'success' : 'warning'}
                      variant="soft"
                      size="sm"
                    >
                      {pendingRestore.hasEncryptedVault ? (
                        <>
                          <Lock className="w-3 h-3 mr-1" /> Encrypted passwords included
                        </>
                      ) : (
                        <>
                          <Unlock className="w-3 h-3 mr-1" /> No passwords
                        </>
                      )}
                    </Chip>
                  </div>

                  {/* Sections to restore */}
                  <div className="space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
                      Sections to Restore
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {pendingRestore.hasPreferences && (
                        <div className="p-2.5 rounded-lg bg-surface-secondary border border-border">
                          <Checkbox isSelected={restorePrefs} onChange={setRestorePrefs}>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                            <Checkbox.Content>
                              <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                                <Sliders className="w-3.5 h-3.5 text-accent" />
                                Settings
                              </span>
                            </Checkbox.Content>
                          </Checkbox>
                        </div>
                      )}
                      {pendingRestore.bundle.automations && (
                        <div className="p-2.5 rounded-lg bg-surface-secondary border border-border">
                          <Checkbox isSelected={restoreAutos} onChange={setRestoreAutos}>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                            <Checkbox.Content>
                              <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                                <Zap className="w-3.5 h-3.5 text-accent" />
                                Automations ({pendingRestore.automationCount})
                              </span>
                            </Checkbox.Content>
                          </Checkbox>
                        </div>
                      )}
                      {pendingRestore.bundle.wifi && (
                        <div className="p-2.5 rounded-lg bg-surface-secondary border border-border">
                          <Checkbox isSelected={restoreWifi} onChange={setRestoreWifi}>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                            <Checkbox.Content>
                              <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                                <Wifi className="w-3.5 h-3.5 text-accent" />
                                Wi-Fi ({pendingRestore.wifiNetworkCount} networks)
                              </span>
                            </Checkbox.Content>
                          </Checkbox>
                        </div>
                      )}
                      {pendingRestore.hasMqtt && (
                        <div className="p-2.5 rounded-lg bg-surface-secondary border border-border">
                          <Checkbox isSelected={restoreMqtt} onChange={setRestoreMqtt}>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                            <Checkbox.Content>
                              <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                                <Server className="w-3.5 h-3.5 text-accent" />
                                MQTT
                              </span>
                            </Checkbox.Content>
                          </Checkbox>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Credential Unlock or Manual Re-Entry */}
                  {(restoreWifi || restoreMqtt) && (
                    <div className="space-y-3 pt-1">
                      {pendingRestore.hasEncryptedVault && (
                        <div className="p-3.5 rounded-xl bg-surface-secondary border border-border space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-foreground flex items-center gap-1.5">
                              <Lock className="w-3.5 h-3.5 text-success" />
                              Unlock encrypted passwords
                            </span>
                            <button
                              type="button"
                              onClick={() => setUseEncryptedVault((v) => !v)}
                              className="text-[11px] font-semibold text-accent hover:underline"
                            >
                              {useEncryptedVault ? 'Enter passwords myself' : 'Use encrypted passwords'}
                            </button>
                          </div>

                          {useEncryptedVault && (
                            <div className="space-y-1.5">
                              <p className="text-[11px] text-muted">
                                The passphrase goes to the device. It decrypts the saved passwords and stores them in protected memory (NVS).
                              </p>
                              <div className="relative">
                                <input
                                  type={showVaultPassphrase ? 'text' : 'password'}
                                  value={vaultPassphrase}
                                  onChange={(e) => setVaultPassphrase(e.target.value)}
                                  placeholder="Enter backup passphrase"
                                  autoComplete="current-password"
                                  className="w-full px-3 py-2 pr-9 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-accent"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowVaultPassphrase((v) => !v)}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-foreground"
                                  aria-label={showVaultPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                                >
                                  {showVaultPassphrase ? (
                                    <EyeOff className="w-3.5 h-3.5" />
                                  ) : (
                                    <Eye className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {(!pendingRestore.hasEncryptedVault || !useEncryptedVault) &&
                        ((restoreWifi &&
                          (pendingRestore.needsWifiPasswords.length > 0 || pendingRestore.needsApPassword)) ||
                          (restoreMqtt && pendingRestore.needsMqttPassword)) && (
                          <div className="p-3.5 rounded-xl bg-warning-soft/60 border border-warning/40 space-y-3">
                            <div className="space-y-0.5">
                              <div className="font-bold text-foreground flex items-center gap-1.5">
                                <KeyRound className="w-3.5 h-3.5 text-warning" />
                                Enter the missing passwords
                              </div>
                              <p className="text-[11px] text-muted">
                                This backup has no passwords. Enter them below, or leave a field blank to keep the password already on the device.
                              </p>
                            </div>

                            {restoreWifi &&
                              pendingRestore.needsWifiPasswords.map((ssid) => (
                                <div key={ssid}>
                                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                                    Wi-Fi Password for <span className="font-mono">{ssid}</span>
                                  </label>
                                  <input
                                    type="password"
                                    value={manualWifiPasswords[ssid] || ''}
                                    onChange={(e) =>
                                      setManualWifiPasswords((prev) => ({ ...prev, [ssid]: e.target.value }))
                                    }
                                    placeholder="Leave blank to keep existing password"
                                    autoComplete="off"
                                    className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-accent"
                                  />
                                </div>
                              ))}

                            {restoreWifi && pendingRestore.needsApPassword && pendingRestore.bundle.wifi && (
                              <div>
                                <label className="block text-[11px] font-semibold text-foreground mb-1">
                                  Hotspot password for{' '}
                                  <span className="font-mono">{pendingRestore.bundle.wifi.ap_ssid}</span> (optional,
                                  8–64 chars)
                                </label>
                                <input
                                  type="password"
                                  value={manualApPassword}
                                  onChange={(e) => setManualApPassword(e.target.value)}
                                  placeholder="Leave blank to keep the existing hotspot password"
                                  autoComplete="off"
                                  className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-accent"
                                />
                              </div>
                            )}

                            {restoreMqtt && pendingRestore.needsMqttPassword && pendingRestore.bundle.mqtt && (
                              <div>
                                <label className="block text-[11px] font-semibold text-foreground mb-1">
                                  MQTT password ({pendingRestore.bundle.mqtt.broker_url})
                                </label>
                                <input
                                  type="password"
                                  value={manualMqttPassword}
                                  onChange={(e) => setManualMqttPassword(e.target.value)}
                                  placeholder="Leave blank to keep existing MQTT password"
                                  autoComplete="off"
                                  className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-accent"
                                />
                              </div>
                            )}
                          </div>
                        )}
                    </div>
                  )}

                  {restoreError && (
                    <div className="p-2.5 rounded-lg bg-danger-soft border border-danger/40 text-danger-soft-foreground">
                      {restoreError}
                    </div>
                  )}
                </ModalBody>
              )}

              <ModalFooter className="p-4 pt-3 border-t border-separator flex items-center justify-end gap-2 shrink-0">
                <Button
                  variant="outline"
                  size="sm"
                  isDisabled={isRestoring}
                  onPress={() => setRestoreModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={isRestoring || (!restorePrefs && !restoreAutos && !restoreWifi && !restoreMqtt)}
                  onPress={handleConfirmRestore}
                  className="bg-accent hover:bg-accent-hover text-accent-foreground font-bold"
                >
                  {isRestoring ? 'Restoring...' : 'Restore selected setup'}
                </Button>
              </ModalFooter>
            </ModalDialog>
          </ModalContainer>
        </ModalBackdrop>
      </Modal>
    </div>
  );
};

export default DeviceSecurityBackupSection;
