import React, { useState, useEffect, useMemo } from 'react';
import {
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
  ModalHeader,
  ModalHeading,
  ModalBody,
  ModalFooter,
  Button,
} from '@heroui/react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Play,
  Sliders,
  Zap,
  ShieldCheck,
  ShieldAlert,
  ShieldOff,
  GitBranch,
  Send,
  CheckCircle2,
  XCircle,
  Clock,
  Info,
  Copy,
  Check,
  Trash2,
  Minus,
} from 'lucide-react';
import { AutomationRule } from '../../types/automation';
import { TracesIcon } from './AutomationActionMenu';
import {
  AutomationRunTrace,
  AutomationTraceStep,
  TraceStepStatus,
  formatDurationMs,
  formatTraceTimestamp,
} from '../../utils/automationTraces';

export interface AutomationTracesModalProps {
  rule: AutomationRule | null;
  isOpen: boolean;
  onClose: () => void;
  traces: AutomationRunTrace[];
  isRunningActions?: boolean;
  onRunActions?: (rule: AutomationRule) => Promise<void> | void;
  onOpenSimulator?: (rule: AutomationRule) => void;
  onClearHistory?: (ruleId: string) => void;
}

type InspectorTab = 'details' | 'timeline' | 'context';

function formatPhaseLabel(phase: AutomationTraceStep['phase']): string {
  switch (phase) {
    case 'trigger':
      return 'Trigger';
    case 'condition':
      return 'Condition';
    case 'branch':
      return 'Branch';
    case 'action':
      return 'Action';
    case 'result':
      return 'Result';
  }
}

function formatStatusLabel(status: TraceStepStatus): string {
  switch (status) {
    case 'executed':
      return 'Executed';
    case 'passed':
      return 'Passed';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
    case 'bypassed':
      return 'Bypassed';
    case 'info':
      return 'Configured';
  }
}

function formatOutcomeLabel(outcome: AutomationRunTrace['outcome']): string {
  switch (outcome) {
    case 'completed':
      return 'Completed';
    case 'stopped_condition':
      return 'Stopped at condition';
    case 'failed':
      return 'Failed';
    case 'device_recorded':
      return 'Recorded on device';
  }
}

function formatSourceLabel(source: AutomationRunTrace['triggerSource']): string {
  switch (source) {
    case 'manual':
      return 'Manual run';
    case 'device_ws':
      return 'Live device trigger';
    case 'device_trace':
      return 'Device trace';
    case 'device_diagnostics':
      return 'Device diagnostics';
  }
}

function getStatusTextClass(status: TraceStepStatus): string {
  switch (status) {
    case 'executed':
    case 'passed':
      return 'text-success';
    case 'failed':
      return 'text-danger';
    case 'bypassed':
    case 'skipped':
      return 'text-muted';
    case 'info':
    default:
      return 'text-accent';
  }
}

function getNodeCircleClass(status: TraceStepStatus, isSelected: boolean): string {
  const ring = isSelected ? 'ring-2 ring-accent/45 ring-offset-1 ring-offset-overlay' : '';
  switch (status) {
    case 'executed':
      return `bg-accent-soft text-accent border-accent/60 ${ring}`;
    case 'passed':
      return `bg-success-soft text-success border-success/60 ${ring}`;
    case 'failed':
      return `bg-danger-soft text-danger border-danger/60 ${ring}`;
    case 'bypassed':
      return `bg-surface-secondary text-muted border-border border-dashed ${ring}`;
    case 'skipped':
      return `bg-surface-tertiary text-muted border-border ${ring}`;
    case 'info':
    default:
      return `bg-surface-secondary text-foreground border-border ${ring}`;
  }
}

function renderStepNodeIcon(step: AutomationTraceStep): React.ReactNode {
  const cls = 'w-3.5 h-3.5';
  if (step.phase === 'trigger') return <Zap className={cls} />;
  if (step.phase === 'condition') {
    if (step.status === 'passed') return <ShieldCheck className={cls} />;
    if (step.status === 'failed') return <ShieldAlert className={cls} />;
    if (step.status === 'bypassed') return <ShieldOff className={cls} />;
    return <Info className={cls} />;
  }
  if (step.phase === 'branch') return <GitBranch className={cls} />;
  if (step.phase === 'result') {
    if (step.status === 'failed') return <XCircle className={cls} />;
    if (step.status === 'skipped') return <ShieldAlert className={cls} />;
    return <CheckCircle2 className={cls} />;
  }
  // Action
  if (step.status === 'failed') return <XCircle className={cls} />;
  if (step.status === 'skipped') return <Minus className={cls} />;
  if (step.metadata?.Type === 'delay') return <Clock className={cls} />;
  return <Send className={cls} />;
}

export const AutomationTracesModal: React.FC<AutomationTracesModalProps> = ({
  rule,
  isOpen,
  onClose,
  traces,
  isRunningActions = false,
  onRunActions,
  onOpenSimulator,
  onClearHistory,
}) => {
  const [selectedRunIndex, setSelectedRunIndex] = useState<number>(0);
  const [selectedStepId, setSelectedStepId] = useState<string>('');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('details');
  const [copiedJson, setCopiedJson] = useState<boolean>(false);
  const [localRunning, setLocalRunning] = useState<boolean>(false);

  // Reset tab and run selection when opening modal or switching rules
  useEffect(() => {
    if (!isOpen) return;
    setSelectedRunIndex(0);
    setInspectorTab('details');
  }, [isOpen, rule?.id]);

  // Jump to the latest run when a new run arrives (without kicking the user out of their current tab)
  const newestRunId = traces[0]?.runId || '';
  useEffect(() => {
    if (!isOpen) return;
    setSelectedRunIndex(0);
    if (!newestRunId) {
      setInspectorTab('details');
    }
  }, [isOpen, newestRunId]);

  const activeTrace = traces[selectedRunIndex] || traces[0] || null;

  // Whenever the active trace run changes, select its first failing step (if any) or trigger step
  useEffect(() => {
    if (!activeTrace || activeTrace.steps.length === 0) {
      setSelectedStepId('');
      return;
    }
    const failedStep = activeTrace.steps.find(s => s.status === 'failed');
    setSelectedStepId(failedStep?.id || activeTrace.steps[0].id);
  }, [activeTrace?.runId]);

  const selectedStep = useMemo(() => {
    if (!activeTrace) return null;
    return activeTrace.steps.find(s => s.id === selectedStepId) || activeTrace.steps[0] || null;
  }, [activeTrace, selectedStepId]);

  const hasClearableTraces = useMemo(
    () =>
      traces.some(
        t =>
          t.triggerSource === 'manual' ||
          t.triggerSource === 'device_ws' ||
          t.triggerSource === 'device_trace'
      ),
    [traces]
  );

  if (!isOpen || !rule) return null;

  const isBusy = isRunningActions || localRunning;

  const handleTriggerRun = async () => {
    if (!onRunActions || isBusy) return;
    setLocalRunning(true);
    try {
      await onRunActions(rule);
    } finally {
      setLocalRunning(false);
    }
  };

  const handleCopyTraceJson = async () => {
    if (!activeTrace) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(activeTrace, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const canGoOlder = selectedRunIndex < traces.length - 1;
  const canGoNewer = selectedRunIndex > 0;

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-sm">
        <ModalContainer placement="center" scroll="inside" className="p-3 sm:p-4">
          <ModalDialog className="relative w-full !max-w-4xl bg-overlay text-overlay-foreground border border-border rounded-2xl shadow-overlay overflow-hidden p-0 flex flex-col max-h-[90vh]">
            {/* Header */}
            <ModalHeader className="px-5 py-4 border-b border-separator bg-surface">
              <div className="flex items-center gap-3 min-w-0 pr-10">
                <div className="w-9 h-9 rounded-xl bg-accent-soft text-accent border border-accent/30 flex items-center justify-center shrink-0">
                  <TracesIcon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <ModalHeading className="text-base font-bold text-foreground truncate">
                    Automation Traces
                  </ModalHeading>
                  <p className="text-xs text-muted truncate">
                    {rule.name || rule.id}
                    <span aria-hidden="true"> · </span>
                    {traces.length > 0
                      ? `${traces.length} recorded run${traces.length === 1 ? '' : 's'}`
                      : 'Execution history'}
                  </p>
                </div>
              </div>
            </ModalHeader>

            <Button
              variant="secondary"
              size="sm"
              isIconOnly
              onPress={onClose}
              aria-label="Close traces modal"
              className="absolute top-3.5 right-3.5 z-20 rounded-full w-8 h-8 min-w-8 p-0 text-muted hover:text-foreground"
            >
              <X className="w-4 h-4" />
            </Button>

            {/* Run Selector Bar (Home Assistant style) */}
            {activeTrace && (
              <div className="px-5 py-2.5 border-b border-separator bg-surface-secondary/60 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={!canGoOlder}
                    onClick={() => setSelectedRunIndex(i => Math.min(traces.length - 1, i + 1))}
                    aria-label="Older run"
                    title="Older run"
                    className="w-8 h-8 rounded-lg dash-tactile-btn inline-flex items-center justify-center text-foreground disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>

                  <select
                    aria-label="Select recorded run"
                    value={selectedRunIndex}
                    onChange={(e) => setSelectedRunIndex(Number(e.target.value))}
                    className="h-8 min-w-[200px] flex-1 max-w-md px-2.5 rounded-lg border border-border bg-surface text-xs font-medium text-foreground tabular-nums focus:outline-none focus:border-accent"
                  >
                    {traces.map((t, idx) => (
                      <option key={t.runId} value={idx}>
                        {idx === 0 ? 'Last run' : `Run ${traces.length - idx} of ${traces.length}`} ·{' '}
                        {formatTraceTimestamp(t.startedAtMs)} · {formatOutcomeLabel(t.outcome)}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={!canGoNewer}
                    onClick={() => setSelectedRunIndex(i => Math.max(0, i - 1))}
                    aria-label="Newer run"
                    title="Newer run"
                    className="w-8 h-8 rounded-lg dash-tactile-btn inline-flex items-center justify-center text-foreground disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-3 text-xs text-muted tabular-nums shrink-0">
                  <span
                    className={`font-semibold ${
                      activeTrace.outcome === 'failed'
                        ? 'text-danger'
                        : activeTrace.outcome === 'stopped_condition'
                        ? 'text-warning'
                        : 'text-success'
                    }`}
                  >
                    {formatOutcomeLabel(activeTrace.outcome)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatSourceLabel(activeTrace.triggerSource)}</span>
                  {activeTrace.durationMs > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{formatDurationMs(activeTrace.durationMs)}</span>
                    </>
                  )}
                  {hasClearableTraces && onClearHistory && (
                    <>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => onClearHistory(rule.id)}
                        className="inline-flex items-center gap-1 text-muted hover:text-danger transition-colors cursor-pointer"
                        aria-label="Clear trace history"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Main Body */}
            <ModalBody className="p-0 overflow-y-auto flex-1 text-sm text-foreground">
              {!activeTrace ? (
                /* Empty State */
                <div className="px-6 py-12 sm:py-14 flex flex-col items-center justify-center text-center max-w-md mx-auto">
                  <div className="w-12 h-12 rounded-2xl bg-surface-secondary border border-border flex items-center justify-center text-muted mb-4">
                    <TracesIcon className="w-6 h-6" />
                  </div>
                  <h3 className="text-base font-semibold text-foreground mb-1.5">
                    No traces recorded yet
                  </h3>
                  <p className="text-xs text-muted leading-relaxed mb-6">
                    Traces show the exact path this automation took the last time it ran—triggers,
                    conditions evaluated, branches chosen, and each action executed. Run this
                    automation to record its first trace, or use the Dry-Run Simulator to test
                    without transmitting CAN frames.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2.5">
                    {onRunActions && (
                      <Button
                        variant="primary"
                        size="sm"
                        isDisabled={isBusy}
                        onPress={handleTriggerRun}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>{isBusy ? 'Running...' : 'Run actions now'}</span>
                      </Button>
                    )}
                    {onOpenSimulator && (
                      <Button
                        variant="outline"
                        size="sm"
                        onPress={() => {
                          onClose();
                          onOpenSimulator(rule);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-foreground whitespace-nowrap shrink-0"
                      >
                        <Sliders className="w-3.5 h-3.5 text-accent" />
                        <span>Open Dry-Run Simulator</span>
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                /* Populated Trace Inspector: Home Assistant 2-Pane Split */
                <div className="flex flex-col md:flex-row min-h-[380px]">
                  {/* Left Pane: Visual Step Path */}
                  <div className="w-full md:w-[46%] border-b md:border-b-0 md:border-r border-separator p-4 sm:p-5 overflow-y-auto">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <h3 className="text-xs font-semibold text-muted">
                        Execution path
                      </h3>
                      <span className="text-xs text-muted tabular-nums font-mono">
                        {activeTrace.steps.length} steps
                      </span>
                    </div>

                    {activeTrace.triggerSource === 'device_diagnostics' && (
                      <div className="mb-3.5 p-3 rounded-xl border border-border bg-surface-secondary/70 text-xs text-muted leading-relaxed">
                        This run occurred on the ESP32 before this page was opened. Showing the
                        device-reported run time and rule sequence; full step details are recorded
                        automatically for subsequent runs.
                      </div>
                    )}

                    <ol className="relative space-y-1" aria-label="Automation execution steps">
                      {activeTrace.steps.map((step, idx) => {
                        const isSelected = selectedStep?.id === step.id;
                        const isLast = idx === activeTrace.steps.length - 1;
                        const nextStep = !isLast ? activeTrace.steps[idx + 1] : null;
                        const stepIndent = Math.min(step.indent || 0, 3);
                        const nextIndent = nextStep ? Math.min(nextStep.indent || 0, 3) : 0;
                        const indentPx = stepIndent * 20;
                        const showOwnTrunk = !isLast && (stepIndent === 0 || nextIndent >= stepIndent);

                        return (
                          <li key={step.id} className="relative">
                            {/* Continuous outer trunk line when inside an indented branch */}
                            {!isLast && stepIndent > 0 && (
                              <span
                                aria-hidden="true"
                                style={{ left: '21px' }}
                                className="absolute top-0 bottom-[-6px] w-[2px] bg-accent/25"
                              />
                            )}

                            {/* Continuous vertical trunk line */}
                            {showOwnTrunk && (
                              <span
                                aria-hidden="true"
                                style={{ left: `${21 + indentPx}px` }}
                                className={`absolute top-8 bottom-[-6px] w-[2px] ${
                                  step.status === 'failed'
                                    ? 'bg-danger/40'
                                    : step.status === 'skipped' || step.status === 'bypassed'
                                    ? 'bg-border'
                                    : 'bg-accent/35'
                                }`}
                              />
                            )}

                            {/* Branch connector arm for indented steps */}
                            {indentPx > 0 && (
                              <span
                                aria-hidden="true"
                                style={{ left: `${21 + indentPx - 20}px`, width: '16px' }}
                                className="absolute top-5 h-[2px] bg-accent/35"
                              />
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                setSelectedStepId(step.id);
                                setInspectorTab('details');
                              }}
                              aria-current={isSelected ? 'step' : undefined}
                              style={{ paddingLeft: `${8 + indentPx}px` }}
                              className={`w-full pr-3 py-2 rounded-xl text-left flex items-start gap-2.5 transition-colors cursor-pointer border ${
                                isSelected
                                  ? 'bg-accent-soft/55 border-accent/45'
                                  : 'bg-transparent border-transparent hover:bg-surface-secondary/80'
                              }`}
                            >
                              <span
                                className={`relative z-10 mt-0.5 w-7 h-7 rounded-full border flex items-center justify-center shrink-0 transition-colors ${getNodeCircleClass(
                                  step.status,
                                  isSelected
                                )}`}
                              >
                                {renderStepNodeIcon(step)}
                              </span>

                              <span className="min-w-0 flex-1">
                                <span className="block text-xs font-semibold text-foreground leading-snug break-words">
                                  {step.title}
                                </span>
                                <span className="mt-0.5 flex items-center gap-x-1.5 gap-y-0.5 flex-wrap text-[11px] text-muted tabular-nums">
                                  <span className="whitespace-nowrap">{formatPhaseLabel(step.phase)}</span>
                                  <span className="whitespace-nowrap">
                                    <span aria-hidden="true" className="mr-1.5">·</span>
                                    <span className={`font-medium ${getStatusTextClass(step.status)}`}>
                                      {formatStatusLabel(step.status)}
                                    </span>
                                  </span>
                                  {step.offsetMs !== undefined && (
                                    <span className="whitespace-nowrap font-mono">
                                      <span aria-hidden="true" className="mr-1.5">·</span>+{Math.round(step.offsetMs)} ms
                                    </span>
                                  )}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  </div>

                  {/* Right Pane: Step Inspector */}
                  <div className="w-full md:w-[54%] p-4 sm:p-5 flex flex-col min-w-0 overflow-y-auto">
                    {/* Segmented Tabs */}
                    <div
                      role="tablist"
                      aria-label="Trace inspection views"
                      className="inline-flex items-center gap-1 p-1 rounded-xl bg-surface-secondary border border-border self-start mb-4"
                    >
                      {(
                        [
                          { id: 'details', label: 'Step details' },
                          { id: 'timeline', label: 'Trace timeline' },
                          { id: 'context', label: 'Context' },
                        ] as const
                      ).map(tab => {
                        const active = inspectorTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setInspectorTab(tab.id)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              active
                                ? 'bg-surface text-foreground shadow-sm font-semibold'
                                : 'text-muted hover:text-foreground'
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Tab 1: Step Details */}
                    {inspectorTab === 'details' && selectedStep && (
                      <div className="space-y-4">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 text-xs text-muted tabular-nums">
                            <span>{formatPhaseLabel(selectedStep.phase)}</span>
                            <span aria-hidden="true">·</span>
                            <span className={`font-semibold ${getStatusTextClass(selectedStep.status)}`}>
                              {formatStatusLabel(selectedStep.status)}
                            </span>
                            {selectedStep.offsetMs !== undefined && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">+{Math.round(selectedStep.offsetMs)} ms</span>
                              </>
                            )}
                            {selectedStep.durationMs !== undefined && selectedStep.durationMs > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">
                                  took {formatDurationMs(selectedStep.durationMs)}
                                </span>
                              </>
                            )}
                          </div>
                          <h4 className="text-sm font-semibold text-foreground leading-snug">
                            {selectedStep.title}
                          </h4>
                          {selectedStep.subtitle && selectedStep.subtitle !== selectedStep.detail && (
                            <p className="text-xs text-muted">{selectedStep.subtitle}</p>
                          )}
                        </div>

                        {selectedStep.detail && (
                          <div className="p-3 rounded-xl bg-surface-secondary/70 border border-border text-xs font-mono text-foreground break-words leading-relaxed">
                            {selectedStep.detail}
                          </div>
                        )}

                        {selectedStep.metadata && (() => {
                          const entries = Object.entries(selectedStep.metadata).filter(
                            ([k, v]) => !(k === 'Error' && v === selectedStep.detail)
                          );
                          if (entries.length === 0) return null;
                          return (
                            <div className="border-t border-separator pt-3">
                              <div className="text-xs font-semibold text-muted mb-2">
                                Step metadata
                              </div>
                              <dl className="divide-y divide-separator text-xs">
                                {entries.map(([k, v]) => (
                                  <div
                                    key={k}
                                    className="py-2 flex items-start justify-between gap-4"
                                  >
                                    <dt className="text-muted shrink-0">{k}</dt>
                                    <dd className="text-foreground font-mono text-right break-words min-w-0">
                                      {v}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          );
                        })()}
                      </div>
                    )}

                    {/* Tab 2: Trace Timeline */}
                    {inspectorTab === 'timeline' && (
                      <div className="space-y-2">
                        <p className="text-xs text-muted mb-2">
                          Chronological sequence from trigger to completion. Click any row to
                          inspect its details.
                        </p>
                        <div className="divide-y divide-separator border-t border-b border-separator">
                          {activeTrace.steps.map(step => (
                            <button
                              key={step.id}
                              type="button"
                              onClick={() => {
                                setSelectedStepId(step.id);
                                setInspectorTab('details');
                              }}
                              className="w-full py-2.5 px-1.5 flex items-baseline justify-between gap-3 text-left hover:bg-surface-secondary/70 transition-colors cursor-pointer"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-medium text-foreground truncate">
                                  {step.title}
                                </div>
                                <div className="text-[11px] text-muted">
                                  {formatPhaseLabel(step.phase)}
                                  <span aria-hidden="true"> · </span>
                                  <span className={getStatusTextClass(step.status)}>
                                    {formatStatusLabel(step.status)}
                                  </span>
                                </div>
                              </div>
                              <span className="text-[11px] font-mono text-muted tabular-nums shrink-0">
                                {step.offsetMs !== undefined
                                  ? `+${Math.round(step.offsetMs)} ms`
                                  : '—'}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Tab 3: Context & Export */}
                    {inspectorTab === 'context' && (
                      <div className="space-y-4">
                        <dl className="divide-y divide-separator text-xs border-t border-b border-separator">
                          <div className="py-2 flex items-center justify-between gap-4">
                            <dt className="text-muted">Started</dt>
                            <dd className="text-foreground font-mono tabular-nums">
                              {formatTraceTimestamp(activeTrace.startedAtMs)}
                            </dd>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-4">
                            <dt className="text-muted">Trigger source</dt>
                            <dd className="text-foreground font-medium">
                              {activeTrace.triggerLabel}
                            </dd>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-4">
                            <dt className="text-muted">Execution target</dt>
                            <dd className="text-foreground font-medium">
                              {activeTrace.contextSnapshot?.executedOn === 'device'
                                ? 'ESP32 hardware'
                                : activeTrace.contextSnapshot?.executedOn === 'local'
                                ? 'Local browser session'
                                : 'Unknown'}
                            </dd>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-4">
                            <dt className="text-muted">Total duration</dt>
                            <dd className="text-foreground font-mono tabular-nums">
                              {formatDurationMs(activeTrace.durationMs)}
                            </dd>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-4">
                            <dt className="text-muted">Run ID</dt>
                            <dd className="text-foreground font-mono truncate max-w-[220px]">
                              {activeTrace.runId}
                            </dd>
                          </div>
                          {activeTrace.contextSnapshot?.voltage && (
                            <div className="py-2 flex items-center justify-between gap-4">
                              <dt className="text-muted">12V Aux Battery</dt>
                              <dd className="text-foreground font-mono tabular-nums">
                                {activeTrace.contextSnapshot.voltage} V
                              </dd>
                            </div>
                          )}
                          {activeTrace.contextSnapshot?.wifiConnected !== undefined && (
                            <div className="py-2 flex items-center justify-between gap-4">
                              <dt className="text-muted">Wi-Fi</dt>
                              <dd className="text-foreground font-mono">
                                {activeTrace.contextSnapshot.wifiConnected
                                  ? activeTrace.contextSnapshot.wifiSsid || 'Connected'
                                  : 'Disconnected'}
                              </dd>
                            </div>
                          )}
                        </dl>

                        {activeTrace.contextSnapshot?.entityStates &&
                          Object.keys(activeTrace.contextSnapshot.entityStates).length > 0 && (
                            <div>
                              <div className="text-xs font-semibold text-muted mb-2">
                                Vehicle state at run time
                              </div>
                              <dl className="divide-y divide-separator text-xs border-t border-b border-separator max-h-40 overflow-y-auto">
                                {Object.entries(activeTrace.contextSnapshot.entityStates).map(
                                  ([entityId, stateVal]) => (
                                    <div
                                      key={entityId}
                                      className="py-1.5 flex items-center justify-between gap-3"
                                    >
                                      <dt className="text-muted font-mono truncate">{entityId}</dt>
                                      <dd className="text-foreground font-mono shrink-0">
                                        {stateVal}
                                      </dd>
                                    </div>
                                  )
                                )}
                              </dl>
                            </div>
                          )}

                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={handleCopyTraceJson}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg dash-tactile-btn text-xs font-medium text-foreground cursor-pointer"
                          >
                            {copiedJson ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-success" />
                                <span>Copied trace JSON</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5 text-muted" />
                                <span>Copy trace JSON</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </ModalBody>

            {/* Footer */}
            <ModalFooter className="px-5 py-3 border-t border-separator bg-surface flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {onRunActions && activeTrace && (
                  <Button
                    variant="outline"
                    size="sm"
                    isDisabled={isBusy}
                    onPress={handleTriggerRun}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-foreground whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5 fill-current text-accent" />
                    <span>{isBusy ? 'Running...' : 'Run actions'}</span>
                  </Button>
                )}
                {onOpenSimulator && activeTrace && (
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() => {
                      onClose();
                      onOpenSimulator(rule);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-foreground whitespace-nowrap shrink-0"
                  >
                    <Sliders className="w-3.5 h-3.5 text-accent" />
                    <span>Dry-Run Simulator</span>
                  </Button>
                )}
              </div>

              <Button
                variant="primary"
                size="sm"
                onPress={onClose}
                className="px-4 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0"
              >
                Done
              </Button>
            </ModalFooter>
          </ModalDialog>
        </ModalContainer>
      </ModalBackdrop>
    </Modal>
  );
};
