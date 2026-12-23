import React, { useEffect, useState } from 'react';
import { Car, CheckCircle2, ChevronRight, Loader2 } from 'lucide-react';
import { formatAgeShort } from '@frontend/utils/freshness';
import { ModalDialog } from './ModalDialog';

export interface GarageEntry {
  deviceId: string;
  bleDeviceId: string;
  label: string;
  vehicleTitle: string;
  vehicleTrim?: string;
  isCurrent: boolean;
  statusText: string;
  updatedAtMs: number | null;
  pairedAt?: string;
}

interface GarageModalProps {
  open: boolean;
  entries: GarageEntry[];
  onSwitch: (deviceId: string) => Promise<{ ok: boolean; message: string }>;
  onClose: () => void;
}

export function GarageModal({ open, entries, onSwitch, onClose }: GarageModalProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const handleSwitch = async (deviceId: string) => {
    if (busyId) return;
    setBusyId(deviceId);
    setError(null);
    try {
      const res = await onSwitch(deviceId);
      if (res.ok) {
        onClose();
      } else {
        setError(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch cars.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <ModalDialog
      open={open}
      title="My garage"
      subtitle="Switch between saved CAN Do cars"
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        {entries.length === 0 ? (
          <div
            className="rounded-2xl border p-5 text-center text-xs"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)', color: 'var(--muted)' }}
          >
            <Car className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
            No saved cars yet. Pair a CAN Do dongle and finish setup to add a car here.
          </div>
        ) : (
          <ul className="space-y-2">
            {entries.map((entry) => {
              const busy = busyId === entry.deviceId;
              return (
                <li
                  key={entry.deviceId}
                  className="rounded-2xl border p-3"
                  style={{
                    backgroundColor: 'var(--surface-secondary)',
                    borderColor: entry.isCurrent
                      ? 'color-mix(in oklch, var(--accent) 45%, var(--border))'
                      : 'var(--border)',
                  }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <span
                        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          color: 'var(--accent)',
                        }}
                      >
                        <Car className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="truncate text-sm font-semibold leading-snug">
                            {entry.vehicleTitle}
                          </span>
                          {entry.vehicleTrim && (
                            <span
                              className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor: 'color-mix(in oklch, var(--accent) 14%, transparent)',
                                color: 'var(--accent)',
                              }}
                            >
                              {entry.vehicleTrim}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] font-mono" style={{ color: 'var(--muted)' }}>
                          {entry.label && entry.label !== entry.vehicleTitle ? `${entry.label} · ` : ''}
                          {entry.deviceId}
                        </p>
                        <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                          {entry.statusText}
                          {entry.updatedAtMs ? ` · Updated ${formatAgeShort(entry.updatedAtMs)}` : ''}
                        </p>
                      </div>
                    </div>

                    {entry.isCurrent ? (
                      <span
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'color-mix(in oklch, var(--success) 14%, transparent)',
                          color: 'var(--success)',
                        }}
                      >
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Current
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => void handleSwitch(entry.deviceId)}
                        className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                      >
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {busy ? 'Connecting…' : 'Switch'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border px-3 py-2 text-xs"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--danger) 10%, transparent)',
              borderColor: 'color-mix(in oklch, var(--danger) 30%, transparent)',
              color: 'var(--danger)',
            }}
          >
            {error}
          </div>
        )}

        <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
          Each car keeps its own vehicle model and last known status. Switching uses Bluetooth, so stay near the car.
        </p>
      </div>
    </ModalDialog>
  );
}
