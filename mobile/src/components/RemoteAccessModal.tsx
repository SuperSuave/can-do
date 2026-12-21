import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Globe,
  Info,
  Loader2,
  Lock,
  Radio,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { RemoteAccessSettings, RemoteTransportMode } from '../ble/storage';
import { LanWsRemoteClient } from '../remote/lanWsRemoteClient';
import { MqttRemoteClient } from '../remote/mqttRemoteClient';
import {
  MQTT_BROKER_PRESETS,
  normalizeLanBaseUrl,
  normalizeMqttWsUrl,
} from '../remote/types';
import { ModalDialog } from './ModalDialog';

interface RemoteAccessModalProps {
  open: boolean;
  initialSettings: RemoteAccessSettings;
  hasSavedPassword: boolean;
  defaultDeviceId?: string;
  defaultLanUrl?: string;
  onSave: (next: RemoteAccessSettings, newPassword: string | null) => Promise<void>;
  onGetSavedPassword: () => Promise<string | null>;
  onClose: () => void;
}

export function RemoteAccessModal({
  open,
  initialSettings,
  hasSavedPassword,
  defaultDeviceId,
  defaultLanUrl,
  onSave,
  onGetSavedPassword,
  onClose,
}: RemoteAccessModalProps) {
  const [draft, setDraft] = useState<RemoteAccessSettings>(initialSettings);
  const [passwordInput, setPasswordInput] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft({
      ...initialSettings,
      deviceId: initialSettings.deviceId || defaultDeviceId || '',
      lanBaseUrl: initialSettings.lanBaseUrl || defaultLanUrl || '',
    });
    setPasswordInput('');
    setClearPassword(false);
    setTestResult(null);
  }, [defaultDeviceId, defaultLanUrl, initialSettings, open]);

  const mqttValidation = useMemo(
    () => (draft.mode === 'mqtt' && draft.mqttBrokerUrl.trim() ? normalizeMqttWsUrl(draft.mqttBrokerUrl) : null),
    [draft.mode, draft.mqttBrokerUrl]
  );

  const lanValidation = useMemo(
    () => (draft.mode === 'lan' && draft.lanBaseUrl.trim() ? normalizeLanBaseUrl(draft.lanBaseUrl) : null),
    [draft.mode, draft.lanBaseUrl]
  );

  const canTest =
    draft.mode === 'mqtt'
      ? Boolean(draft.deviceId.trim() && normalizeMqttWsUrl(draft.mqttBrokerUrl).url)
      : Boolean(normalizeLanBaseUrl(draft.lanBaseUrl).httpUrl);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (draft.mode === 'mqtt') {
        const effectivePassword = clearPassword
          ? ''
          : passwordInput || (await onGetSavedPassword()) || '';
        const client = new MqttRemoteClient({
          brokerUrl: draft.mqttBrokerUrl,
          deviceId: draft.deviceId,
          username: draft.mqttUsername,
          password: effectivePassword,
          topicPrefix: draft.mqttTopicPrefix,
          connectTimeoutMs: 6_000,
        });
        await client.connect();
        await client.disconnect();
        setTestResult({
          ok: true,
          message: `Connected to the MQTT server and listening to ${draft.mqttTopicPrefix || 'cando'}/${draft.deviceId.trim()}/state/+`,
        });
      } else {
        const client = new LanWsRemoteClient({
          baseUrl: draft.lanBaseUrl,
          fallbackDeviceId: draft.deviceId,
          timeoutMs: 5_000,
        });
        await client.connect();
        const meta = client.getDeviceMeta();
        const count = Object.keys(client.getStates()).length;
        await client.disconnect();
        setTestResult({
          ok: true,
          message: `Connected to ${meta?.deviceId || draft.lanBaseUrl} (${count} live controls and sensors synced)`,
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection test failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const cleaned: RemoteAccessSettings = {
        ...draft,
        deviceId: draft.deviceId.trim(),
        mqttBrokerUrl: draft.mqttBrokerUrl.trim(),
        mqttUsername: draft.mqttUsername.trim(),
        mqttTopicPrefix: draft.mqttTopicPrefix.trim() || 'cando',
        lanBaseUrl: draft.lanBaseUrl.trim(),
      };
      const pwUpdate = clearPassword ? '' : passwordInput.length > 0 ? passwordInput : null;
      await onSave(cleaned, pwUpdate);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const setMode = (mode: RemoteTransportMode) => {
    setDraft((prev) => ({ ...prev, mode }));
    setTestResult(null);
  };

  return (
    <ModalDialog
      open={open}
      title="Away-from-Home Remote Access"
      subtitle="Control your car when away from Bluetooth. No Home Assistant needed."
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Enable Toggle */}
        <div
          className="flex items-center justify-between gap-3 p-3 rounded-2xl border"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <p className="font-semibold flex items-center gap-1.5">
              <Cloud className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              Enable remote access
            </p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
              Use the same CAN Do controls when Bluetooth is out of range.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.enabled}
            onClick={() => setDraft((p) => ({ ...p, enabled: !p.enabled }))}
            className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors"
            style={{ backgroundColor: draft.enabled ? 'var(--success)' : 'var(--border)' }}
          >
            <span
              className="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform"
              style={{ transform: draft.enabled ? 'translateX(24px)' : 'translateX(4px)' }}
            />
          </button>
        </div>

        {/* Auto-Fallback Toggle */}
        <div
          className="flex items-center justify-between gap-3 p-3 rounded-2xl border"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold">Switch automatically when Bluetooth drops</p>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
              Use remote access automatically when Bluetooth disconnects.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.autoFallback}
            onClick={() => setDraft((p) => ({ ...p, autoFallback: !p.autoFallback }))}
            className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
            style={{ backgroundColor: draft.autoFallback ? 'var(--accent)' : 'var(--border)' }}
          >
            <span
              className="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform"
              style={{ transform: draft.autoFallback ? 'translateX(22px)' : 'translateX(4px)' }}
            />
          </button>
        </div>

        {/* Mode Segmented Selector */}
        <div
          className="grid grid-cols-2 gap-1.5 p-1 rounded-xl border"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => setMode('mqtt')}
            className="py-2 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            style={{
              backgroundColor: draft.mode === 'mqtt' ? 'var(--accent)' : 'transparent',
              color: draft.mode === 'mqtt' ? '#fff' : 'var(--foreground)',
            }}
          >
            <Radio className="w-3.5 h-3.5" />
            My MQTT server
          </button>
          <button
            type="button"
            onClick={() => setMode('lan')}
            className="py-2 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            style={{
              backgroundColor: draft.mode === 'lan' ? 'var(--accent)' : 'transparent',
              color: draft.mode === 'lan' ? '#fff' : 'var(--foreground)',
            }}
          >
            <Globe className="w-3.5 h-3.5" />
            Tailscale / LAN
          </button>
        </div>

        {/* MQTT Configuration */}
        {draft.mode === 'mqtt' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {MQTT_BROKER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setDraft((p) => ({ ...p, mqttBrokerUrl: preset.url }));
                    setTestResult(null);
                  }}
                  title={preset.esp32Hint}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium border"
                  style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted)' }}>
                CAN Do device ID
              </label>
              <input
                type="text"
                value={draft.deviceId}
                onChange={(e) => setDraft((p) => ({ ...p, deviceId: e.target.value }))}
                placeholder="e.g. can_do_a1b2c3"
                className="w-full px-3 py-2 rounded-xl text-xs font-mono border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted)' }}>
                MQTT server URL (starts with wss:// or ws://)
              </label>
              <input
                type="url"
                value={draft.mqttBrokerUrl}
                onChange={(e) => setDraft((p) => ({ ...p, mqttBrokerUrl: e.target.value }))}
                placeholder="wss://cluster.s1.eu.hivemq.cloud:8884/mqtt"
                className="w-full px-3 py-2 rounded-xl text-xs font-mono border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              />
              {mqttValidation?.error && (
                <div className="mt-1.5 text-[11px] space-y-0.5">
                  <p style={{ color: 'var(--danger)' }}>{mqttValidation.error}</p>
                  {mqttValidation.hint && (
                    <p style={{ color: 'var(--muted)' }}>{mqttValidation.hint}</p>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted)' }}>
                  Username
                </label>
                <input
                  type="text"
                  value={draft.mqttUsername}
                  onChange={(e) => setDraft((p) => ({ ...p, mqttUsername: e.target.value }))}
                  placeholder="Optional"
                  autoCapitalize="none"
                  className="w-full px-3 py-2 rounded-xl text-xs border"
                  style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted)' }}>
                  Password
                </label>
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    setClearPassword(false);
                  }}
                  placeholder={hasSavedPassword && !clearPassword ? '•••••••• (saved)' : 'Optional'}
                  className="w-full px-3 py-2 rounded-xl text-xs border"
                  style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
              <span className="inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Password stored in secure phone storage
              </span>
              {hasSavedPassword && !clearPassword && (
                <button
                  type="button"
                  onClick={() => {
                    setClearPassword(true);
                    setPasswordInput('');
                  }}
                  className="underline"
                >
                  Clear saved
                </button>
              )}
            </div>

            <div
              className="rounded-xl p-2.5 text-[11px] border flex items-start gap-2"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)', color: 'var(--muted)' }}
            >
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
              <span>
                Set your CAN Do device to use the same MQTT server (for example, <code className="font-mono">mqtts://...:8883</code>).
                The phone app connects through the server&apos;s WebSocket port (<code className="font-mono">wss://...:8884/mqtt</code>).
              </span>
            </div>
          </div>
        )}

        {/* Tailscale / LAN Configuration */}
        {draft.mode === 'lan' && (
          <div className="space-y-2.5">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted)' }}>
                Device URL on your home network or Tailscale
              </label>
              <input
                type="url"
                value={draft.lanBaseUrl}
                onChange={(e) => setDraft((p) => ({ ...p, lanBaseUrl: e.target.value }))}
                placeholder="http://192.168.1.42 or http://100.x.y.z"
                className="w-full px-3 py-2 rounded-xl text-xs font-mono border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              />
              {lanValidation?.error && (
                <p className="mt-1 text-[11px]" style={{ color: 'var(--danger)' }}>
                  {lanValidation.error}
                </p>
              )}
              {lanValidation?.wsUrl && (
                <p className="mt-1 text-[11px] font-mono" style={{ color: 'var(--muted)' }}>
                  Live link: {lanValidation.wsUrl}
                </p>
              )}
            </div>

            <div
              className="rounded-xl p-2.5 text-[11px] border flex items-start gap-2"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)', color: 'var(--muted)' }}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--success)' }} />
              <span>
                Connects directly to CAN Do on your home Wi-Fi or a Tailscale/WireGuard VPN. No cloud server needed.
              </span>
            </div>
          </div>
        )}

        {/* Test Result Banner */}
        {testResult && (
          <div
            className="rounded-xl p-2.5 text-xs border flex items-start gap-2"
            style={{
              backgroundColor: testResult.ok
                ? 'color-mix(in oklch, var(--success) 12%, transparent)'
                : 'color-mix(in oklch, var(--danger) 12%, transparent)',
              borderColor: testResult.ok
                ? 'color-mix(in oklch, var(--success) 35%, transparent)'
                : 'color-mix(in oklch, var(--danger) 35%, transparent)',
              color: testResult.ok ? 'var(--success)' : 'var(--danger)',
            }}
          >
            {testResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{testResult.message}</span>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={!canTest || testing || saving}
            onClick={() => void handleTest()}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Test Connection
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
