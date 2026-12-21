import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
  ModalHeading
} from '@heroui/react';
import {
  Wifi,
  WifiOff,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  Router,
  Radio,
  X
} from 'lucide-react';
import { isRunningOnDevice, resolveDeviceBaseUrl } from '../utils/hostUtils';
import { deviceWs } from '../services/deviceWs';
import {
  NetworkSwitchSession,
  WifiStatusPayload,
  buildSwitchTargetUrls,
  formatSwitchGuidance,
  isValidStationIp,
  reconcileWifiStatusIntoSession
} from '../utils/networkSwitch';

export interface NetworkSwitchModalProps {
  session: NetworkSwitchSession | null;
  onUpdateSession: (updater: (prev: NetworkSwitchSession | null) => NetworkSwitchSession | null) => void;
  onClose: () => void;
  onOpenWifiSettings?: () => void;
  onConnected?: (session: NetworkSwitchSession) => void;
}

export const NetworkSwitchModal: React.FC<NetworkSwitchModalProps> = ({
  session,
  onUpdateSession,
  onClose,
  onOpenWifiSettings,
  onConnected,
}) => {
  const [secondsElapsed, setSecondsElapsed] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [isProbingNewHost, setIsProbingNewHost] = useState(false);
  const [reachableUrl, setReachableUrl] = useState<string | null>(null);

  const consecutiveErrorsRef = useRef(0);
  const isPollingRef = useRef(false);
  const onConnectedRef = useRef(onConnected);
  const notifiedConnectedRef = useRef(false);

  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  const isOpen = session !== null;
  const phase = session?.phase ?? 'switching';
  const sessionStartedAt = session?.startedAt ?? 0;

  // Reset per-session UI state whenever a new switch session starts
  useEffect(() => {
    if (!isOpen) return;
    setSecondsElapsed(0);
    setCopiedUrl(null);
    setIsProbingNewHost(false);
    setReachableUrl(null);
    consecutiveErrorsRef.current = 0;
    isPollingRef.current = false;
    notifiedConnectedRef.current = false;
  }, [isOpen, sessionStartedAt]);

  // Fire onConnected callback once when transitioning to connected
  useEffect(() => {
    if (session && session.phase === 'connected' && !notifiedConnectedRef.current) {
      notifiedConnectedRef.current = true;
      onConnectedRef.current?.(session);
    }
  }, [session]);

  // Elapsed timer while actively saving/switching
  useEffect(() => {
    if (!isOpen || phase === 'connected' || phase === 'failed') return;
    const interval = window.setInterval(() => {
      setSecondsElapsed((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isOpen, phase]);

  // Probe candidate target URLs (new IP / mDNS) to see if browser can reach device on new network
  const probeNewHostReachability = useCallback(async (current: NetworkSwitchSession) => {
    const candidates = buildSwitchTargetUrls(current);
    if (candidates.length === 0) return null;
    setIsProbingNewHost(true);
    try {
      for (const candidateUrl of candidates) {
        if (
          typeof window !== 'undefined' &&
          window.location.protocol === 'https:' &&
          candidateUrl.startsWith('http://')
        ) {
          continue;
        }
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 2200);
        try {
          const res = await fetch(`${candidateUrl}/api/wifi/status?t=${Date.now()}`, {
            cache: 'no-store',
            signal: controller.signal,
          });
          window.clearTimeout(timeoutId);
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as WifiStatusPayload | null;
            if (data && typeof data === 'object') {
              onUpdateSession((prev) => (prev ? reconcileWifiStatusIntoSession(prev, data) : null));
              setReachableUrl(candidateUrl);
              return candidateUrl;
            }
          }
        } catch {
          window.clearTimeout(timeoutId);
        }
      }
    } finally {
      setIsProbingNewHost(false);
    }
    return null;
  }, [onUpdateSession]);

  // Poll /api/wifi/status while switching so UI tracks progress even if WS drops
  useEffect(() => {
    if (!session || session.phase !== 'switching') return;
    let cancelled = false;

    const pollStatus = async () => {
      if (cancelled || isPollingRef.current) return;
      isPollingRef.current = true;
      const baseUrl = resolveDeviceBaseUrl();
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 2200);

      try {
        const res = await fetch(`${baseUrl}/api/wifi/status?t=${Date.now()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        window.clearTimeout(timeoutId);

        if (res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const data = (await res.json()) as WifiStatusPayload;
            consecutiveErrorsRef.current = 0;
            if (!cancelled) {
              onUpdateSession((prev) => (prev ? reconcileWifiStatusIntoSession(prev, data) : null));
            }
          }
        } else {
          consecutiveErrorsRef.current += 1;
        }
      } catch {
        window.clearTimeout(timeoutId);
        consecutiveErrorsRef.current += 1;
        if (!cancelled && consecutiveErrorsRef.current >= 2) {
          onUpdateSession((prev) => {
            if (!prev || prev.phase !== 'switching' || prev.lostPreviousLink) return prev;
            return { ...prev, lostPreviousLink: true };
          });
          // Also probe mDNS / target IP in case browser already jumped back to home Wi-Fi
          if (session.mdnsHost || isValidStationIp(session.newIp)) {
            probeNewHostReachability(session).catch(() => {});
          }
        }
      } finally {
        isPollingRef.current = false;
      }
    };

    const startTimer = window.setTimeout(() => {
      pollStatus();
    }, 600);
    const interval = window.setInterval(() => {
      pollStatus();
    }, 1400);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      window.clearInterval(interval);
    };
  }, [session?.phase, session?.startedAt, session?.mdnsHost, session?.newIp, onUpdateSession, probeNewHostReachability]);

  if (!session) return null;

  const guidance = formatSwitchGuidance(session);
  const targetUrls = buildSwitchTargetUrls(session);
  const primaryUrl = reachableUrl || targetUrls[0] || null;
  const fromLabel = session.wasOnSoftAp
    ? 'CAN Do hotspot'
    : session.previousSsid || 'Current network';

  const progressPct =
    phase === 'connected'
      ? 100
      : phase === 'failed'
        ? 100
        : phase === 'saving'
          ? 18
          : Math.min(92, 24 + Math.round((secondsElapsed / 14) * 68));

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUrl(value);
      window.setTimeout(() => {
        setCopiedUrl((prev) => (prev === value ? null : prev));
      }, 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleConnectToNewAddress = (url: string) => {
    if (isRunningOnDevice()) {
      window.location.href = url;
      return;
    }
    deviceWs.setHost(url);
    window.dispatchEvent(new CustomEvent('cando:status-changed'));
    onClose();
  };

  const statusBadgeText =
    phase === 'saving'
      ? 'Saving Wi-Fi'
      : phase === 'switching'
        ? session.lostPreviousLink
          ? 'Network change'
          : 'Changing network'
        : phase === 'connected'
          ? 'Connected'
          : 'Network change failed';

  const statusBadgeClass =
    phase === 'connected'
      ? 'bg-success-soft text-success-soft-foreground border-success/40'
      : phase === 'failed'
        ? 'bg-danger-soft text-danger-soft-foreground border-danger/40'
        : session.lostPreviousLink
          ? 'bg-warning-soft text-warning-soft-foreground border-warning/40'
          : 'bg-accent-soft text-accent-soft-foreground border-accent/40 animate-pulse';

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && (phase !== 'saving' && (phase !== 'switching' || secondsElapsed >= 4 || session.lostPreviousLink))) {
          onClose();
        }
      }}
    >
      <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-md">
        <ModalContainer placement="center" scroll="inside" className="p-4">
          <ModalDialog
            data-testid="network-switch-modal"
            data-phase={phase}
            className="relative w-full max-w-md p-6 sm:p-7 rounded-2xl bg-overlay text-overlay-foreground border border-border shadow-overlay space-y-5 overflow-hidden"
          >
            {/* Subtle ambient corner glow */}
            <div
              className={`absolute -top-16 -left-16 w-44 h-44 rounded-full blur-3xl pointer-events-none transition-colors duration-500 ${
                phase === 'connected'
                  ? 'bg-success/20'
                  : phase === 'failed'
                    ? 'bg-danger/15'
                    : 'bg-accent/15'
              }`}
            />

            {/* Close button */}
            {(phase === 'connected' || phase === 'failed' || session.lostPreviousLink || secondsElapsed >= 4) && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close network change dialog"
                title="Close"
                className="absolute top-4 right-4 z-10 w-8 h-8 rounded-full bg-surface-secondary hover:bg-surface-tertiary text-muted hover:text-foreground flex items-center justify-center transition border border-border/50"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            {/* Header Icon + Status Badge + Heading */}
            <div className="relative text-center space-y-2.5 pt-1">
              <div className="flex items-center justify-center">
                {phase === 'connected' ? (
                  <div className="w-16 h-16 rounded-2xl bg-success-soft border border-success/50 flex items-center justify-center shadow-md">
                    <CheckCircle2 className="w-8 h-8 text-success" />
                  </div>
                ) : phase === 'failed' ? (
                  <div className="w-16 h-16 rounded-2xl bg-danger-soft border border-danger/50 flex items-center justify-center shadow-md">
                    <WifiOff className="w-8 h-8 text-danger" />
                  </div>
                ) : (
                  <div className="relative">
                    <div className="w-16 h-16 rounded-2xl bg-accent-soft border border-accent/50 flex items-center justify-center shadow-md">
                      <Wifi className="w-8 h-8 text-accent animate-pulse" />
                    </div>
                    <div className="absolute -inset-2 rounded-2xl border border-accent/25 animate-ping pointer-events-none" />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-center">
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider border ${statusBadgeClass}`}
                >
                  {statusBadgeText}
                </span>
              </div>

              <ModalHeading className="text-lg font-bold text-foreground tracking-tight">
                {guidance.headline}
              </ModalHeading>

              <p className="text-xs text-muted leading-relaxed">
                {guidance.summary}
              </p>
            </div>

            {/* Network Transition Route Card */}
            <div className="p-3.5 rounded-xl bg-surface-secondary border border-border space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <Radio className="w-3.5 h-3.5 text-muted shrink-0" />
                  <span className="truncate font-medium text-muted" title={fromLabel}>
                    {fromLabel}
                  </span>
                </div>
                <ArrowRight
                  className={`w-4 h-4 shrink-0 ${
                    phase === 'connected'
                      ? 'text-success'
                      : phase === 'failed'
                        ? 'text-danger'
                        : 'text-accent'
                  }`}
                />
                <div className="flex items-center justify-end gap-1.5 min-w-0 flex-1">
                  <Router className="w-3.5 h-3.5 text-accent shrink-0" />
                  <span className="truncate font-bold text-foreground" title={session.targetSsid}>
                    {session.targetSsid}
                  </span>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="w-full bg-surface-tertiary rounded-full h-2 overflow-hidden p-0.5 border border-border">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    phase === 'connected'
                      ? 'bg-success'
                      : phase === 'failed'
                        ? 'bg-danger'
                        : 'bg-accent'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-muted font-mono">
                <span>
                  {phase === 'connected'
                    ? 'Connected to Wi-Fi'
                    : phase === 'failed'
                      ? 'Current connection kept'
                      : phase === 'saving'
                        ? 'Saving Wi-Fi details...'
                        : session.lostPreviousLink
                          ? 'Waiting for the new network...'
                          : 'Connecting to Wi-Fi...'}
                </span>
                <span>
                  {phase === 'connected'
                    ? 'Ready'
                    : phase === 'failed'
                      ? 'Action needed'
                      : `${secondsElapsed}s`}
                </span>
              </div>
            </div>

            {/* New Network Addresses (shown as soon as we know IP or mDNS) */}
            {(phase === 'connected' || session.lostPreviousLink || session.mdnsHost) &&
              targetUrls.length > 0 &&
              phase !== 'failed' && (
                <div className="p-3.5 rounded-xl bg-surface-secondary border border-border space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    {phase === 'connected' ? 'New CAN Do Addresses' : 'Expected Address on New Network'}
                  </div>
                  <div className="space-y-1.5">
                    {isValidStationIp(session.newIp) && (
                      <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface-tertiary border border-border text-xs">
                        <div className="min-w-0">
                          <div className="text-[10px] text-muted">IP Address</div>
                          <div className="font-mono font-bold text-foreground truncate">
                            http://{session.newIp}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(`http://${session.newIp}`)}
                          aria-label={`Copy http://${session.newIp}`}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-[11px] font-semibold text-foreground transition"
                        >
                          {copiedUrl === `http://${session.newIp}` ? (
                            <>
                              <Check className="w-3 h-3 text-success" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3 text-muted" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    {session.mdnsHost && (
                      <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface-tertiary border border-border text-xs">
                        <div className="min-w-0">
                          <div className="text-[10px] text-muted">Local network address</div>
                          <div className="font-mono font-bold text-accent truncate">
                            http://{session.mdnsHost}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(`http://${session.mdnsHost}`)}
                          aria-label={`Copy http://${session.mdnsHost}`}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-[11px] font-semibold text-foreground transition"
                        >
                          {copiedUrl === `http://${session.mdnsHost}` ? (
                            <>
                              <Check className="w-3 h-3 text-success" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3 text-muted" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

            {/* Next Steps Guidance */}
            {guidance.nextSteps.length > 0 && (
              <div
                className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                  phase === 'failed'
                    ? 'bg-warning-soft border-warning/40 text-warning-soft-foreground'
                    : 'bg-surface-secondary border-border text-muted'
                }`}
              >
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  {phase === 'failed' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0" />
                  ) : (
                    <Wifi className="w-3.5 h-3.5 text-accent shrink-0" />
                  )}
                  <span>{phase === 'failed' ? 'What to check' : 'What happens next'}</span>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-[11px] leading-relaxed">
                  {guidance.nextSteps.map((stepText, idx) => (
                    <li key={idx}>{stepText}</li>
                  ))}
                </ol>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              {phase === 'connected' && primaryUrl && (
                <button
                  type="button"
                  onClick={() => handleConnectToNewAddress(primaryUrl)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-success hover:bg-success-hover text-success-foreground text-xs font-bold shadow-sm transition"
                >
                  <span>
                    {isRunningOnDevice() ? 'Open New Address' : 'Connect to New Address'}
                  </span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}

              {phase === 'connected' && (
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl bg-surface-secondary hover:bg-default-hover text-foreground border border-border text-xs font-semibold transition"
                >
                  Done
                </button>
              )}

              {phase === 'failed' && (
                <>
                  {onOpenWifiSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenWifiSettings();
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-bold transition"
                    >
                      <Wifi className="w-3.5 h-3.5" />
                      <span>Open Wi-Fi settings</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 rounded-xl bg-surface-secondary hover:bg-default-hover text-foreground border border-border text-xs font-semibold transition"
                  >
                    Dismiss
                  </button>
                </>
              )}

              {phase === 'switching' && session.lostPreviousLink && (
                <>
                  {targetUrls.length > 0 && (
                    <button
                      type="button"
                      disabled={isProbingNewHost}
                      onClick={() => probeNewHostReachability(session)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-bold transition disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isProbingNewHost ? 'animate-spin' : ''}`} />
                      <span>{isProbingNewHost ? 'Checking new address...' : 'Check new address'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 rounded-xl bg-surface-secondary hover:bg-default-hover text-foreground border border-border text-xs font-semibold transition"
                  >
                    Dismiss
                  </button>
                </>
              )}

              {(phase === 'saving' || (phase === 'switching' && !session.lostPreviousLink)) && (
                <div className="w-full flex items-center justify-between gap-2 text-xs text-muted pt-0.5">
                  <span className="flex items-center gap-2">
                    <span className="inline-block w-2 h-2 rounded-full bg-accent animate-ping" />
                    <span>Waiting for the device to reply...</span>
                  </span>
                  {secondsElapsed >= 4 && (
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-foreground border border-border text-[11px] font-semibold transition"
                    >
                      Hide
                    </button>
                  )}
                </div>
              )}
            </div>
          </ModalDialog>
        </ModalContainer>
      </ModalBackdrop>
    </Modal>
  );
};

export default NetworkSwitchModal;
