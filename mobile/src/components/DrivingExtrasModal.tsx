import React, { useEffect, useState } from 'react';
import {
  Bell,
  Car,
  CheckCircle2,
  Compass,
  Lock,
  Music,
  Navigation,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type { DrivingExtrasNativeStatus } from '../ble/drivingExtras';
import type { DrivingExtrasSettings } from '../ble/storage';
import type { AbrpRelayStats } from '../driving/abrpRelay';
import { ModalDialog } from './ModalDialog';

interface DrivingExtrasModalProps {
  open: boolean;
  settings: DrivingExtrasSettings;
  nativeStatus: DrivingExtrasNativeStatus;
  abrpStats: AbrpRelayStats;
  hasSavedAbrpToken: boolean;
  hasSavedAbrpApiKey: boolean;
  bleConnected: boolean;
  onSave: (
    next: DrivingExtrasSettings,
    newToken: string | null,
    newApiKey: string | null
  ) => Promise<void>;
  onOpenNotificationSettings: () => void;
  onTestHudNav: () => Promise<boolean>;
  onClearHudNav: () => Promise<boolean>;
  onTestClusterPopup: () => Promise<boolean>;
  onSendAbrpNow: () => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

export function DrivingExtrasModal({
  open,
  settings,
  nativeStatus,
  abrpStats,
  hasSavedAbrpToken,
  hasSavedAbrpApiKey,
  bleConnected,
  onSave,
  onOpenNotificationSettings,
  onTestHudNav,
  onClearHudNav,
  onTestClusterPopup,
  onSendAbrpNow,
  onClose,
}: DrivingExtrasModalProps) {
  const [draft, setDraft] = useState<DrivingExtrasSettings>(settings);
  const [tokenInput, setTokenInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(settings);
    setTokenInput('');
    setApiKeyInput('');
    setClearToken(false);
    setFeedback(null);
  }, [open, settings]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const tokenUpdate = clearToken ? '' : tokenInput.trim().length > 0 ? tokenInput.trim() : null;
      const apiUpdate = apiKeyInput.trim().length > 0 ? apiKeyInput.trim() : null;
      await onSave(draft, tokenUpdate, apiUpdate);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const renderToggle = (checked: boolean, onToggle: () => void) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
      style={{ backgroundColor: checked ? 'var(--success)' : 'var(--border)' }}
    >
      <span
        className="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform"
        style={{ transform: checked ? 'translateX(22px)' : 'translateX(4px)' }}
      />
    </button>
  );

  return (
    <ModalDialog
      open={open}
      title="Android Driving Extras"
      subtitle="HUD turn-by-turn nav, cluster popups, ABRP live telemetry & Android Auto"
      onClose={onClose}
    >
      <div className="space-y-4 text-sm">
        {feedback && (
          <div
            className="rounded-xl p-2.5 text-xs border"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--accent) 10%, transparent)',
              borderColor: 'color-mix(in oklch, var(--accent) 30%, transparent)',
            }}
          >
            {feedback}
          </div>
        )}

        {/* Section 1: HUD Nav & Cluster Media Forwarding */}
        <div
          className="rounded-2xl p-3.5 border space-y-2.5"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold flex items-center gap-1.5 text-xs uppercase tracking-wide">
              <Navigation className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              HUD Nav &amp; Cluster Popups (BLE)
            </p>
            {nativeStatus.platform === 'android' && (
              <span
                className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: nativeStatus.notificationAccessGranted
                    ? 'color-mix(in oklch, var(--success) 16%, transparent)'
                    : 'color-mix(in oklch, var(--warning) 18%, transparent)',
                  color: nativeStatus.notificationAccessGranted ? 'var(--success)' : 'var(--warning)',
                }}
              >
                {nativeStatus.notificationAccessGranted ? 'Access Granted' : 'Permission Needed'}
              </span>
            )}
          </div>

          {nativeStatus.platform === 'android' && !nativeStatus.notificationAccessGranted && (
            <button
              type="button"
              onClick={onOpenNotificationSettings}
              className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Bell className="w-3.5 h-3.5" />
              Grant Notification Access
            </button>
          )}

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold">Turn-by-Turn HUD Navigation</p>
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Forward Google Maps, Waze &amp; ABRP turns to <code className="font-mono">hud_nav</code>.
              </p>
            </div>
            {renderToggle(draft.navForwardingEnabled, () =>
              setDraft((p) => ({ ...p, navForwardingEnabled: !p.navForwardingEnabled }))
            )}
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold flex items-center gap-1">
                <Music className="w-3 h-3" />
                Media Track Popups
              </p>
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Show now-playing track changes on cluster (<code className="font-mono">track_popup</code>).
              </p>
            </div>
            {renderToggle(draft.mediaPopupEnabled, () =>
              setDraft((p) => ({ ...p, mediaPopupEnabled: !p.mediaPopupEnabled }))
            )}
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold flex items-center gap-1">
                <ShieldAlert className="w-3 h-3" />
                Speed Camera &amp; Hazard Popups
              </p>
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Forward Waze/Maps camera &amp; police alerts as warning popups.
              </p>
            </div>
            {renderToggle(draft.alertPopupEnabled, () =>
              setDraft((p) => ({ ...p, alertPopupEnabled: !p.alertPopupEnabled }))
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 pt-1">
            <button
              type="button"
              disabled={!bleConnected}
              onClick={() => {
                void onTestHudNav().then((ok) =>
                  setFeedback(ok ? 'Sent test HUD right-turn (250m Main St).' : 'BLE not connected.')
                );
              }}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border disabled:opacity-50"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              Test HUD Turn
            </button>
            <button
              type="button"
              disabled={!bleConnected}
              onClick={() => {
                void onClearHudNav().then((ok) =>
                  setFeedback(ok ? 'Cleared HUD navigation.' : 'BLE not connected.')
                );
              }}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border disabled:opacity-50"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              Clear HUD
            </button>
            <button
              type="button"
              disabled={!bleConnected}
              onClick={() => {
                void onTestClusterPopup().then((ok) =>
                  setFeedback(ok ? 'Sent test cluster track popup.' : 'BLE not connected.')
                );
              }}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border disabled:opacity-50"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              Test Cluster Popup
            </button>
          </div>
        </div>

        {/* Section 2: Live ABRP Telemetry Relay */}
        <div
          className="rounded-2xl p-3.5 border space-y-2.5"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold flex items-center gap-1.5 text-xs uppercase tracking-wide">
              <Compass className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              ABRP Live Telemetry Relay
            </p>
            {renderToggle(draft.abrpEnabled, () =>
              setDraft((p) => ({ ...p, abrpEnabled: !p.abrpEnabled }))
            )}
          </div>
          <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
            Streams live SoC, HV kW power, battery temp, speed &amp; GPS to A Better Routeplanner over cellular while driving.
          </p>

          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--muted)' }}>
              ABRP Generic OBD User Token
            </label>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => {
                setTokenInput(e.target.value);
                setClearToken(false);
              }}
              placeholder={hasSavedAbrpToken && !clearToken ? '•••••••• (saved in Keystore)' : 'Paste token from ABRP → Live Data → Generic'}
              className="w-full px-3 py-2 rounded-xl text-xs font-mono border"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            />
            <div className="flex items-center justify-between mt-1 text-[10px]" style={{ color: 'var(--muted)' }}>
              <span className="inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Stored in device Keystore
              </span>
              {hasSavedAbrpToken && !clearToken && (
                <button type="button" onClick={() => setClearToken(true)} className="underline">
                  Clear token
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--muted)' }}>
              ABRP API Key (Optional)
            </label>
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={hasSavedAbrpApiKey ? '•••••••• (saved)' : 'Optional'}
              className="w-full px-3 py-2 rounded-xl text-xs font-mono border"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">Push Interval</span>
            <div className="flex gap-1">
              {([5, 10, 15] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, abrpIntervalSec: sec }))}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold border"
                  style={{
                    backgroundColor: draft.abrpIntervalSec === sec ? 'var(--accent)' : 'var(--surface)',
                    color: draft.abrpIntervalSec === sec ? '#fff' : 'var(--foreground)',
                    borderColor: 'var(--border)',
                  }}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">Include Phone GPS Coordinates</span>
            {renderToggle(draft.abrpIncludeGps, () =>
              setDraft((p) => ({ ...p, abrpIncludeGps: !p.abrpIncludeGps }))
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1 text-[11px]" style={{ color: 'var(--muted)' }}>
            <span>
              Sent: <strong className="font-mono">{abrpStats.sentCount}</strong>
              {abrpStats.lastError ? ` · ${abrpStats.lastError}` : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                void onSendAbrpNow().then((res) =>
                  setFeedback(res.ok ? 'Uploaded live telemetry to ABRP.' : res.error || 'ABRP upload failed.')
                );
              }}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
            >
              <Send className="w-3 h-3" />
              Send Now
            </button>
          </div>
        </div>

        {/* Section 3: Android Auto Car App Library */}
        <div
          className="rounded-2xl p-3.5 border space-y-1.5"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <p className="font-semibold flex items-center gap-1.5 text-xs uppercase tracking-wide">
            <Car className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} />
            Android Auto In-Dash Screen
            <CheckCircle2 className="w-3.5 h-3.5 ml-auto" style={{ color: 'var(--success)' }} />
          </p>
          <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
            Built-in Car App Library screen (<code className="font-mono">CanDoCarAppService</code>) displays live HV Battery SoC, kW power &amp; pack temps plus one-tap toggles for Preconditioning, Climate, and Seat/Wheel Warmers.
          </p>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            Cancel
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
