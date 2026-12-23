import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  checkFirmwareUpdate,
  runFirmwareUpdateFromPhone,
  type FirmwareUpdateInfo,
} from '../ble/firmwareUpdates';
import { ModalDialog } from './ModalDialog';

interface FirmwareUpdateModalProps {
  open: boolean;
  deviceInfo: { id: string; fw: string; cat_ver: string; ip: string };
  webUiUrl: string | null;
  onOpenWebUi: (url: string) => void;
  onClose: () => void;
}

function formatReleaseDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return iso;
  }
}

export function FirmwareUpdateModal({
  open,
  deviceInfo,
  webUiUrl,
  onOpenWebUi,
  onClose,
}: FirmwareUpdateModalProps) {
  const [info, setInfo] = useState<FirmwareUpdateInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; message: string } | null>(null);
  const [installResult, setInstallResult] = useState<{ ok: boolean; message: string } | null>(null);
  const installingRef = useRef(false);
  const requestSeqRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setInstallResult(null);
    try {
      const next = await checkFirmwareUpdate({
        currentFirmware: deviceInfo.fw,
        currentCatalog: deviceInfo.cat_ver,
        deviceHost: deviceInfo.ip || null,
      });
      if (seq === requestSeqRef.current) {
        setInfo(next);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [deviceInfo.fw, deviceInfo.cat_ver, deviceInfo.ip]);

  useEffect(() => {
    if (!open) return;
    if (installingRef.current) return;
    void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (!open) {
      setInstallResult(null);
      setProgress(null);
    }
  }, [open]);

  const handleInstall = async () => {
    if (!deviceInfo.ip || installing) return;
    installingRef.current = true;
    setInstalling(true);
    setInstallResult(null);
    setProgress({ percent: 0, message: 'Starting update…' });
    try {
      const res = await runFirmwareUpdateFromPhone({
        deviceHost: deviceInfo.ip,
        onProgress: (percent, message) => setProgress({ percent, message }),
      });
      setInstallResult(res);
      if (res.ok) {
        setProgress({ percent: 100, message: res.message });
      }
    } catch (err) {
      setInstallResult({
        ok: false,
        message: err instanceof Error ? err.message : 'The update failed.',
      });
    } finally {
      installingRef.current = false;
      setInstalling(false);
    }
  };

  const releaseDate = formatReleaseDate(info?.publishedAt);
  const canInstallHere = Boolean(info?.hasUpdate && info.canInstallFromPhone && deviceInfo.ip);
  const showWebButton = Boolean(webUiUrl);

  return (
    <ModalDialog
      open={open}
      title="Firmware update"
      subtitle={`${deviceInfo.id} · Installed ${deviceInfo.fw || 'unknown'}`}
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Installed versions */}
        <div
          className="rounded-2xl border p-3.5 space-y-2"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-3 text-xs">
            <span style={{ color: 'var(--muted)' }}>Installed firmware</span>
            <span className="font-mono font-semibold">{info?.currentVersion || deviceInfo.fw || 'unknown'}</span>
          </div>
          <div className="flex items-center justify-between gap-3 text-xs">
            <span style={{ color: 'var(--muted)' }}>Installed catalog</span>
            <span className="font-mono font-semibold">
              {info?.currentCatalogVersion || deviceInfo.cat_ver || 'unknown'}
            </span>
          </div>
        </div>

        {/* Loading */}
        {loading && !info && (
          <div
            className="rounded-2xl border p-4 flex items-center gap-2.5 text-xs"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            Checking for a newer firmware release…
          </div>
        )}

        {/* Result */}
        {info && !info.error && (
          <div
            className="rounded-2xl border p-3.5 space-y-2"
            style={{
              backgroundColor: info.hasUpdate
                ? 'color-mix(in oklch, var(--accent) 10%, transparent)'
                : 'color-mix(in oklch, var(--success) 10%, transparent)',
              borderColor: info.hasUpdate
                ? 'color-mix(in oklch, var(--accent) 35%, transparent)'
                : 'color-mix(in oklch, var(--success) 32%, transparent)',
            }}
          >
            <div className="flex items-start gap-2.5">
              {info.hasUpdate ? (
                <Sparkles className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--success)' }} aria-hidden="true" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-semibold">
                  {info.hasUpdate
                    ? `Update available · ${info.latestVersion}`
                    : info.latestVersion
                      ? `Up to date · ${info.latestVersion}`
                      : 'Up to date'}
                </p>
                <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
                  {info.source === 'device'
                    ? 'Checked by the CAN Do device against GitHub.'
                    : 'Checked against the latest GitHub release.'}
                  {releaseDate ? ` Published ${releaseDate}.` : ''}
                </p>
              </div>
            </div>

            {info.notes && (
              <div
                className="rounded-xl border p-2.5 text-[11px] leading-relaxed whitespace-pre-wrap max-h-44 overflow-y-auto"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--muted)',
                }}
              >
                {info.notes}
              </div>
            )}

            {info.blockedReason && (
              <p
                className="text-[11px] flex items-start gap-1.5 font-medium"
                style={{ color: 'var(--warning)' }}
              >
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                {info.blockedReason}
              </p>
            )}
          </div>
        )}

        {info?.error && (
          <div
            className="rounded-xl p-2.5 text-xs border flex items-start gap-2"
            role="alert"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--danger) 12%, transparent)',
              borderColor: 'color-mix(in oklch, var(--danger) 35%, transparent)',
              color: 'var(--danger)',
            }}
          >
            <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{info.error}</span>
          </div>
        )}

        {/* Install progress */}
        {(installing || progress) && (
          <div
            className="rounded-2xl border p-3.5 space-y-2"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            role="status"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold">Updating CAN Do</span>
              <span className="font-mono" style={{ color: 'var(--muted)' }}>
                {progress?.percent ?? 0}%
              </span>
            </div>
            <div
              className="h-1.5 w-full rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--border)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.max(0, Math.min(100, progress?.percent ?? 0))}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
            {progress?.message && (
              <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                {installing ? progress.message : ''}
              </p>
            )}
            {installing && (
              <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                Keep the car parked and CAN Do on Wi-Fi. The device will reboot when done.
              </p>
            )}
          </div>
        )}

        {installResult && (
          <div
            className="rounded-xl p-2.5 text-xs border flex items-start gap-2"
            role="status"
            style={{
              backgroundColor: installResult.ok
                ? 'color-mix(in oklch, var(--success) 12%, transparent)'
                : 'color-mix(in oklch, var(--danger) 12%, transparent)',
              borderColor: installResult.ok
                ? 'color-mix(in oklch, var(--success) 35%, transparent)'
                : 'color-mix(in oklch, var(--danger) 35%, transparent)',
              color: installResult.ok ? 'var(--success)' : 'var(--danger)',
            }}
          >
            {installResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{installResult.message}</span>
          </div>
        )}

        {/* Install guidance when this phone cannot install the update */}
        {info?.hasUpdate && !canInstallHere && !installing && (
          <div
            className="rounded-2xl border p-3.5 text-[11px] leading-relaxed flex items-start gap-2"
            style={{
              backgroundColor: 'var(--surface-secondary)',
              borderColor: 'var(--border)',
              color: 'var(--muted)',
            }}
          >
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <span>
              To install: connect CAN Do to home Wi-Fi, then check again with the phone on the same
              network. You can also open the web dashboard on your network and use Software Updates.
            </span>
          </div>
        )}

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={loading || installing}
            onClick={() => void refresh()}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Check again
          </button>
          {showWebButton && webUiUrl && (
            <button
              type="button"
              disabled={installing}
              onClick={() => onOpenWebUi(webUiUrl)}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              Open web update page
            </button>
          )}
          {canInstallHere && (
            <button
              type="button"
              disabled={installing || loading}
              onClick={() => void handleInstall()}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {installing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {installing ? 'Installing…' : 'Install update on device'}
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
