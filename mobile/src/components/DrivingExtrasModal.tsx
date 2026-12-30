import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Car,
  CheckCircle2,
  ClipboardCopy,
  Compass,
  Lock,
  Music,
  Navigation,
  Send,
  Trash2,
} from 'lucide-react';
import { DrivingExtrasBridge, type DrivingExtrasNativeStatus } from '../ble/drivingExtras';
import type { DrivingExtrasSettings } from '../ble/storage';
import {
  DEFAULT_ABRP_API_KEY,
  type AbrpRelayStats,
  type AbrpSendNowOverrides,
} from '../driving/abrpRelay';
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
  onSendAbrpNow: (overrides?: AbrpSendNowOverrides) => Promise<{ ok: boolean; error?: string }>;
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
  const draftRef = useRef<DrivingExtrasSettings>(settings);
  const wasOpenRef = useRef(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [tokenInput, setTokenInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<DrivingExtrasNativeStatus>(nativeStatus);
  const [debugLogCount, setDebugLogCount] = useState<number>(nativeStatus.navDebugLogCount ?? 0);

  // Only hydrate local form state when the modal transitions from closed -> open.
  // Never wipe toggled switches when nativeStatus or unrelated app settings refresh
  // while the modal is open (e.g., returning from Notification Access settings).
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    draftRef.current = settings;
    setDraft(settings);
    setTokenInput('');
    setApiKeyInput('');
    setClearToken(false);
    setClearApiKey(false);
    setFeedback(null);
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    setLiveStatus(nativeStatus);
    setDebugLogCount(nativeStatus.navDebugLogCount ?? 0);
    if (nativeStatus.platform === 'android') {
      let cancelled = false;
      void DrivingExtrasBridge.getStatus().then((st) => {
        if (cancelled) return;
        setLiveStatus(st);
        setDebugLogCount(st.navDebugLogCount ?? 0);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [open, nativeStatus]);

  const commitSettingPatch = (patch: Partial<DrivingExtrasSettings>) => {
    const next: DrivingExtrasSettings = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    saveQueueRef.current = saveQueueRef.current
      .then(async () => {
        await onSave(next, null, null);
      })
      .catch(() => {
        setFeedback('Could not save driving setting. Please try again.');
      });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveQueueRef.current;
      const tokenUpdate = clearToken ? '' : tokenInput.trim().length > 0 ? tokenInput.trim() : null;
      const apiUpdate = clearApiKey ? '' : apiKeyInput.trim().length > 0 ? apiKeyInput.trim() : null;
      await onSave(draftRef.current, tokenUpdate, apiUpdate);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const hasBundledApiKey =
    DEFAULT_ABRP_API_KEY.length > 0 || Boolean(liveStatus.abrpHasBundledApiKey);
  const totalAbrpSent = abrpStats.sentCount + (liveStatus.abrpBgSentCount ?? 0);
  const latestAbrpError = abrpStats.lastError || liveStatus.abrpBgLastError || null;

  const renderToggle = (checked: boolean, onToggle: () => void) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className="mobile-switch mobile-switch--sm"
    >
      <span className="mobile-switch-thumb" />
    </button>
  );

  return (
    <ModalDialog
      open={open}
      title={liveStatus.platform === 'android' ? 'Android Driving Extras' : 'Driving Extras'}
      subtitle="Head-up display directions, dashboard popups, A Better Routeplanner data, and Android Auto"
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
        <div className="dash-tactile-well rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold flex items-center gap-1.5 text-xs uppercase tracking-wide">
              <Navigation className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              Head-up display &amp; dashboard popups (Bluetooth)
            </p>
            {liveStatus.platform === 'android' && (
              <span
                className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: liveStatus.notificationAccessGranted
                    ? 'color-mix(in oklch, var(--success) 16%, transparent)'
                    : 'color-mix(in oklch, var(--warning) 18%, transparent)',
                  color: liveStatus.notificationAccessGranted ? 'var(--success)' : 'var(--warning)',
                }}
              >
                {liveStatus.notificationAccessGranted ? 'Access Granted' : 'Permission Needed'}
              </span>
            )}
          </div>

          {liveStatus.platform === 'android' && !liveStatus.notificationAccessGranted && (
            <button
              type="button"
              onClick={onOpenNotificationSettings}
              className="mobile-primary-btn w-full py-2 px-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <Bell className="w-3.5 h-3.5" />
              Allow notification access
            </button>
          )}

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold">Turn-by-Turn HUD Navigation</p>
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Send live turns from Google Maps (phone or Android Auto) to the head-up display.
              </p>
            </div>
            {renderToggle(draft.navForwardingEnabled, () =>
              commitSettingPatch({ navForwardingEnabled: !draft.navForwardingEnabled })
            )}
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold flex items-center gap-1">
                <Music className="w-3 h-3" />
                Media Track Popups
              </p>
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Show the current music track on the dashboard.
              </p>
            </div>
            {renderToggle(draft.mediaPopupEnabled, () =>
              commitSettingPatch({ mediaPopupEnabled: !draft.mediaPopupEnabled })
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 pt-1">
            <button
              type="button"
              disabled={!bleConnected}
              onClick={() => {
                void onTestHudNav().then((ok) =>
                  setFeedback(ok ? 'Sent test HUD right-turn (250m Main St).' : 'Bluetooth is not connected.')
                );
              }}
              className="dash-tactile-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold disabled:opacity-50"
            >
              Test HUD Turn
            </button>
            <button
              type="button"
              disabled={!bleConnected}
              onClick={() => {
                void onClearHudNav().then((ok) =>
                  setFeedback(ok ? 'Cleared HUD navigation.' : 'Bluetooth is not connected.')
                );
              }}
              className="dash-tactile-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold disabled:opacity-50"
            >
              Clear HUD
            </button>
            <button
              type="button"
              disabled={!bleConnected}
              onClick={() => {
                void onTestClusterPopup().then((ok) =>
                  setFeedback(ok ? 'Sent test music popup.' : 'Bluetooth is not connected.')
                );
              }}
              className="dash-tactile-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold disabled:opacity-50"
            >
              Test Cluster Popup
            </button>
          </div>

          {liveStatus.platform === 'android' && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/10">
              <button
                type="button"
                onClick={() => {
                  void DrivingExtrasBridge.copyNavDebugLog().then((res) => {
                    setDebugLogCount(res.count);
                    setFeedback(
                      res.copied
                        ? `Copied ${res.count} nav debug capture${res.count === 1 ? '' : 's'} (${res.chars.toLocaleString()} chars) to clipboard.`
                        : 'No Maps/Waze/ABRP notifications captured yet. Make sure Notification Access is granted and start a route.'
                    );
                  });
                }}
                className="dash-tactile-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1"
              >
                <ClipboardCopy className="w-3 h-3" />
                Copy Nav Debug Log{debugLogCount > 0 ? ` (${debugLogCount})` : ''}
              </button>
              <button
                type="button"
                disabled={debugLogCount === 0}
                onClick={() => {
                  void DrivingExtrasBridge.clearNavDebugLog().then(() => {
                    setDebugLogCount(0);
                    setFeedback('Cleared captured nav debug log.');
                  });
                }}
                className="dash-tactile-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Trash2 className="w-3 h-3" />
                Clear Log
              </button>
            </div>
          )}
        </div>

        {/* Section 2: Live ABRP Telemetry Relay */}
        <div className="dash-tactile-well rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold flex items-center gap-1.5 text-xs uppercase tracking-wide">
              <Compass className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              A Better Routeplanner (ABRP) live data
            </p>
            {renderToggle(draft.abrpEnabled, () =>
              commitSettingPatch({ abrpEnabled: !draft.abrpEnabled })
            )}
          </div>
          <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
            Sends battery charge, power, temperature, speed, and GPS to A Better Routeplanner while you drive.
          </p>

          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--muted)' }}>
              ABRP user token
            </label>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => {
                setTokenInput(e.target.value);
                setClearToken(false);
              }}
              placeholder={hasSavedAbrpToken && !clearToken ? '•••••••• (saved securely)' : 'Paste token from ABRP → Live Data → Generic'}
              className="w-full px-3 py-2 rounded-xl text-xs font-mono border outline-none"
            />
            <div className="flex items-center justify-between mt-1 text-[10px]" style={{ color: 'var(--muted)' }}>
              <span className="inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Stored in secure phone storage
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
              {hasBundledApiKey ? 'ABRP API key (optional override)' : 'ABRP API key (required for this build)'}
            </label>
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value);
                setClearApiKey(false);
              }}
              placeholder={
                hasSavedAbrpApiKey && !clearApiKey
                  ? '•••••••• (saved securely)'
                  : hasBundledApiKey
                    ? 'Leave blank to use built-in CAN Do key'
                    : 'Paste telemetry API key from abetterrouteplanner.com/resources/api'
              }
              className="w-full px-3 py-2 rounded-xl text-xs font-mono border outline-none"
            />
            <div className="flex items-center justify-between mt-1 text-[10px]" style={{ color: 'var(--muted)' }}>
              <span>
                {hasBundledApiKey
                  ? 'CAN Do telemetry key built in'
                  : 'Required by ABRP (free telemetry key on ABRP site)'}
              </span>
              {hasSavedAbrpApiKey && !clearApiKey && (
                <button type="button" onClick={() => setClearApiKey(true)} className="underline">
                  Clear key
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">Send every</span>
            <div className="flex gap-1">
              {([5, 10, 15] as const).map((sec) => {
                const active = draft.abrpIntervalSec === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => commitSettingPatch({ abrpIntervalSec: sec })}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                      active ? 'mobile-primary-btn' : 'dash-tactile-btn'
                    }`}
                  >
                    {sec}s
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">Include phone GPS location</span>
            {renderToggle(draft.abrpIncludeGps, () =>
              commitSettingPatch({ abrpIncludeGps: !draft.abrpIncludeGps })
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1 text-[11px]" style={{ color: 'var(--muted)' }}>
            <span>
              Sent: <strong className="font-mono">{totalAbrpSent}</strong>
              {latestAbrpError ? ` · ${latestAbrpError}` : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                const overrides: AbrpSendNowOverrides = {
                  includeGps: draft.abrpIncludeGps,
                  ...(clearToken
                    ? { userToken: '' }
                    : tokenInput.trim().length > 0
                      ? { userToken: tokenInput.trim() }
                      : {}),
                  ...(clearApiKey
                    ? { apiKey: '' }
                    : apiKeyInput.trim().length > 0
                      ? { apiKey: apiKeyInput.trim() }
                      : {}),
                };
                void onSendAbrpNow(overrides).then((res) =>
                  setFeedback(res.ok ? 'Sent live data to ABRP.' : res.error || 'Could not send to ABRP.')
                );
              }}
              className="dash-tactile-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1"
              style={{ color: 'var(--foreground)' }}
            >
              <Send className="w-3 h-3" />
              Send Now
            </button>
          </div>
        </div>

        {/* Section 3: Android Auto Car App Library */}
        <div className="dash-tactile-well rounded-2xl p-3.5 space-y-1.5">
          <p className="font-semibold flex items-center gap-1.5 text-xs uppercase tracking-wide">
            <Car className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} />
            Android Auto screen
            <CheckCircle2 className="w-3.5 h-3.5 ml-auto" style={{ color: 'var(--success)' }} />
          </p>
          <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
            Shows battery charge, power, and battery temperature on your car screen, with one-tap buttons for battery preconditioning, climate, seats, and heated wheel.
          </p>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="dash-tactile-btn px-3.5 py-2 rounded-xl text-xs font-semibold"
          >
            Close
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="mobile-primary-btn px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
