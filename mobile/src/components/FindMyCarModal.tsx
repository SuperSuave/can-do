import React, { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { ExternalLink, Lightbulb, Loader2, MapPin, Trash2 } from 'lucide-react';
import { openExternalWebUi } from '../data/dashboardConfig';
import {
  buildParkedMapLinks,
  formatCoordinate,
  formatParkedAge,
  type ParkedLocation,
} from '../ble/parkedLocation';
import { ModalDialog } from './ModalDialog';

interface FindMyCarModalProps {
  open: boolean;
  enabled: boolean;
  location: ParkedLocation | null;
  flashAvailable: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  onFlashLights: () => Promise<{ ok: boolean; message: string }>;
  onDelete: () => void;
  onClose: () => void;
}

export function FindMyCarModal({
  open,
  enabled,
  location,
  flashAvailable,
  onToggleEnabled,
  onFlashLights,
  onDelete,
  onClose,
}: FindMyCarModalProps) {
  const [flashBusy, setFlashBusy] = useState(false);
  const [flashMsg, setFlashMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!open) {
      setFlashBusy(false);
      setFlashMsg(null);
      return;
    }
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [open]);

  const links = useMemo(
    () => (location ? buildParkedMapLinks(location, 'Parked car') : null),
    [location]
  );

  const handleFlash = async () => {
    setFlashBusy(true);
    setFlashMsg(null);
    try {
      const res = await onFlashLights();
      setFlashMsg(res.message);
    } catch (err) {
      setFlashMsg(err instanceof Error ? err.message : 'Could not flash the lights.');
    } finally {
      setFlashBusy(false);
    }
  };

  const handleOpenMap = () => {
    if (!links) return;
    const url = Capacitor.getPlatform() === 'ios' ? links.appleUrl : links.googleUrl;
    void openExternalWebUi(url);
  };

  return (
    <ModalDialog
      open={open}
      title="Find my car"
      subtitle="Your parking spot when you need it"
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Opt-in consent toggle */}
        <div
          className="flex items-start justify-between gap-3 p-3.5 rounded-2xl border"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <p className="font-semibold flex items-center gap-1.5">
              <MapPin className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              Save my parking spot
            </p>
            <p className="text-xs mt-1 leading-snug" style={{ color: 'var(--muted)' }}>
              Saves your phone location on this phone when the car parks while the app is open.
              While connected, also sends your phone location to the car so automations can use it
              (for example, arrive home), including a fresh update right when the car is put into
              park. On Android, the background service also sends your phone location to the car
              over Bluetooth or Remote. Your saved spot stays on this phone. You can delete it at
              any time.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Save my parking spot"
            onClick={() => onToggleEnabled(!enabled)}
            className="relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors"
            style={{ backgroundColor: enabled ? 'var(--success)' : 'var(--border)' }}
          >
            <span
              className="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform"
              style={{ transform: enabled ? 'translateX(24px)' : 'translateX(4px)' }}
            />
          </button>
        </div>

        {location && links ? (
          <>
            <div
              className="rounded-2xl border overflow-hidden"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <iframe
                title="Parked car map"
                src={links.osmEmbedUrl}
                className="block w-full h-48 border-0"
                loading="lazy"
                referrerPolicy="no-referrer"
              />
              <div className="px-3.5 py-3 space-y-0.5">
                <p className="text-xs font-semibold flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  {formatParkedAge(location.parkedAtMs, nowMs)}
                </p>
                <p className="text-[11px] font-mono" style={{ color: 'var(--muted)' }}>
                  {formatCoordinate(location.lat, location.lon)}
                  {typeof location.accuracyM === 'number' && location.accuracyM > 0
                    ? ` · ±${Math.round(location.accuracyM)} m`
                    : ''}
                </p>
              </div>
            </div>

            {!enabled && (
              <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                Saving is off. Your saved spot stays on this phone until you delete it.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleOpenMap}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <ExternalLink className="w-4 h-4 shrink-0" />
                Open in Maps
              </button>
              <button
                type="button"
                disabled={!flashAvailable || flashBusy}
                onClick={() => void handleFlash()}
                title={
                  flashAvailable
                    ? 'Flash the exterior lights'
                    : 'Your car command list has no light-flash control'
                }
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold disabled:opacity-50"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {flashBusy ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                ) : (
                  <Lightbulb className="w-4 h-4 shrink-0" />
                )}
                {flashBusy ? 'Flashing…' : 'Flash lights'}
              </button>
            </div>

            {!flashAvailable && (
              <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                Your car command list has no light-flash control. Open in Maps still shows the saved
                spot.
              </p>
            )}

            {flashMsg && (
              <div
                role="status"
                className="rounded-xl p-2.5 text-xs border"
                style={{
                  backgroundColor: 'var(--surface-secondary)',
                  borderColor: 'var(--border)',
                }}
              >
                {flashMsg}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setFlashMsg(null);
                onDelete();
              }}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border px-4 text-xs font-semibold"
              style={{
                backgroundColor: 'color-mix(in oklch, var(--danger) 10%, var(--surface))',
                borderColor: 'color-mix(in oklch, var(--danger) 34%, transparent)',
                color: 'var(--danger)',
              }}
            >
              <Trash2 className="w-4 h-4 shrink-0" />
              Delete saved spot
            </button>
          </>
        ) : (
          <div
            className="rounded-2xl border p-6 text-center"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            <MapPin className="w-6 h-6 mx-auto mb-2" style={{ color: 'var(--accent)' }} />
            <p className="text-sm font-semibold">No parking spot saved yet</p>
            <p className="text-xs mt-1 leading-snug" style={{ color: 'var(--muted)' }}>
              {enabled
                ? 'Park the car with Bluetooth or Remote connected and your phone will save the spot.'
                : 'Turn on Save my parking spot, then park with Bluetooth or Remote connected.'}
            </p>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
