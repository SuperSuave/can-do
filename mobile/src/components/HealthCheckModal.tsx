import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  buildHealthReport,
  formatHealthReportText,
  type HealthCheckItem,
  type HealthReportInput,
  type HealthTone,
} from '../ble/healthReport';
import { ModalDialog } from './ModalDialog';

export interface HealthTestResult {
  ok: boolean;
  message: string;
  atMs: number;
}

interface HealthCheckModalProps {
  open: boolean;
  input: HealthReportInput;
  testing: boolean;
  testResult: HealthTestResult | null;
  onRunTest: () => void;
  onClose: () => void;
}

const TONE_COLOR: Record<HealthTone, string> = {
  ok: 'var(--success)',
  warn: 'var(--warning)',
  fail: 'var(--danger)',
  info: 'var(--accent)',
};

const TONE_BG: Record<HealthTone, string> = {
  ok: 'color-mix(in oklch, var(--success) 12%, transparent)',
  warn: 'color-mix(in oklch, var(--warning) 14%, transparent)',
  fail: 'color-mix(in oklch, var(--danger) 12%, transparent)',
  info: 'color-mix(in oklch, var(--accent) 10%, transparent)',
};

function ToneIcon({ tone }: { tone: HealthTone }) {
  const props = { className: 'h-4 w-4 shrink-0', style: { color: TONE_COLOR[tone] }, 'aria-hidden': true };
  if (tone === 'ok') return <CheckCircle2 {...props} />;
  if (tone === 'warn') return <AlertTriangle {...props} />;
  if (tone === 'fail') return <XCircle {...props} />;
  return <Info {...props} />;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy copy path.
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function formatTestTime(atMs: number): string {
  try {
    return new Date(atMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function HealthCheckModal({
  open,
  input,
  testing,
  testResult,
  onRunTest,
  onClose,
}: HealthCheckModalProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const report = useMemo(() => buildHealthReport(input), [input]);
  const needsAttention = report.items.filter((item) => item.tone === 'warn' || item.tone === 'fail');

  useEffect(() => {
    if (!open) {
      setCopyState('idle');
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyText(formatHealthReportText(report));
    setCopyState(ok ? 'copied' : 'failed');
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyState('idle'), 2000);
  };

  const overallColor = TONE_COLOR[report.overall];

  return (
    <ModalDialog
      open={open}
      title="Connection health"
      subtitle="Bluetooth, phone key, remote link, and wiring"
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Overall summary */}
        <div
          className="rounded-2xl border p-3.5 flex items-start gap-2.5"
          style={{
            backgroundColor: TONE_BG[report.overall],
            borderColor: `color-mix(in oklch, ${overallColor} 35%, transparent)`,
          }}
        >
          <ToneIcon tone={report.overall} />
          <div className="min-w-0">
            <p className="text-xs font-semibold" style={{ color: overallColor }}>
              {report.summaryLine}
            </p>
            <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
              {needsAttention.length > 0
                ? needsAttention.map((item) => item.label).join(' · ')
                : 'All connections and settings look good.'}
            </p>
          </div>
        </div>

        {/* Check list */}
        <div
          className="rounded-2xl border divide-y overflow-hidden"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          {report.items.map((item: HealthCheckItem) => (
            <div key={item.id} className="flex items-start gap-2.5 p-3">
              <span className="mt-0.5">
                <ToneIcon tone={item.tone} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <p className="text-xs font-semibold">{item.label}</p>
                  <p
                    className="text-[11px] font-medium text-right break-words"
                    style={{ color: item.tone === 'ok' ? 'var(--foreground)' : TONE_COLOR[item.tone] }}
                  >
                    {item.value}
                  </p>
                </div>
                {item.detail && (
                  <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
                    {item.detail}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Test result */}
        {testResult && (
          <div
            className="rounded-xl p-2.5 text-xs border flex items-start gap-2"
            role="status"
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
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <span>{testResult.message}</span>
              <span className="block text-[10px] mt-0.5 opacity-75">
                Tested at {formatTestTime(testResult.atMs)}
              </span>
            </div>
          </div>
        )}

        {copyState === 'failed' && (
          <p className="text-[11px]" style={{ color: 'var(--danger)' }}>
            Could not copy the report. Select the text from the buttons below instead.
          </p>
        )}

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={testing}
            onClick={onRunTest}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {testing ? 'Testing…' : 'Run test'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {copyState === 'copied' ? (
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {copyState === 'copied' ? 'Copied' : 'Copy report'}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
