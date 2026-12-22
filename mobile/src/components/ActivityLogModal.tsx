import React from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock, Loader2, Trash2, XCircle } from 'lucide-react';
import { formatAgeShort } from '@frontend/utils/freshness';
import {
  ACTIVITY_SOURCE_LABELS,
  ACTIVITY_STATUS_LABELS,
  type ActivityEntry,
  type ActivityStatus,
} from '../ble/activityLog';
import { ModalDialog } from './ModalDialog';

interface ActivityLogModalProps {
  open: boolean;
  entries: ActivityEntry[];
  onClear: () => void;
  onClose: () => void;
}

const STATUS_COLOR: Record<ActivityStatus, string> = {
  sending: 'var(--accent)',
  acked: 'var(--accent)',
  confirmed: 'var(--success)',
  unconfirmed: 'var(--warning)',
  failed: 'var(--danger)',
};

function StatusIcon({ status }: { status: ActivityStatus }) {
  const color = STATUS_COLOR[status];
  const cls = 'h-4 w-4 shrink-0';
  if (status === 'confirmed') return <CheckCircle2 className={cls} style={{ color }} aria-hidden="true" />;
  if (status === 'failed') return <XCircle className={cls} style={{ color }} aria-hidden="true" />;
  if (status === 'unconfirmed') return <AlertTriangle className={cls} style={{ color }} aria-hidden="true" />;
  if (status === 'sending') return <Loader2 className={`${cls} animate-spin`} style={{ color }} aria-hidden="true" />;
  return <Clock className={cls} style={{ color }} aria-hidden="true" />;
}

function formatClock(atMs: number): string {
  try {
    return new Date(atMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function ActivityLogModal({ open, entries, onClear, onClose }: ActivityLogModalProps) {
  const now = Date.now();
  return (
    <ModalDialog
      open={open}
      title="Recent activity"
      subtitle="Commands from your phone, remote link, widgets, and schedules"
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        {entries.length === 0 ? (
          <div
            className="rounded-2xl border p-5 text-center text-xs"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)', color: 'var(--muted)' }}
          >
            <Activity className="mx-auto mb-2 h-5 w-5" style={{ color: 'var(--muted)' }} aria-hidden="true" />
            No commands yet. Lock, climate, or any control you use will show here with its result.
          </div>
        ) : (
          <ul className="space-y-2">
            {entries.map((entry) => {
              const statusLabel = ACTIVITY_STATUS_LABELS[entry.status];
              const detail = entry.detail;
              return (
                <li
                  key={entry.id}
                  className="rounded-2xl border p-3"
                  style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5">
                      <StatusIcon status={entry.status} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-xs font-semibold leading-snug">{entry.label}</span>
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: `color-mix(in oklch, ${STATUS_COLOR[entry.status]} 14%, transparent)`,
                            color: STATUS_COLOR[entry.status],
                          }}
                        >
                          {statusLabel}
                        </span>
                      </div>
                      <div
                        className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]"
                        style={{ color: 'var(--muted)' }}
                      >
                        <span>{ACTIVITY_SOURCE_LABELS[entry.source]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatAgeShort(entry.atMs, now)}</span>
                        {formatClock(entry.atMs) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{formatClock(entry.atMs)}</span>
                          </>
                        )}
                      </div>
                      {detail && (
                        <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                          {detail}
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--danger) 8%, var(--surface))',
              borderColor: 'color-mix(in oklch, var(--danger) 30%, transparent)',
              color: 'var(--danger)',
            }}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear activity
          </button>
        )}
      </div>
    </ModalDialog>
  );
}
