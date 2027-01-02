import {
  AutomationAction,
  AutomationCondition,
  AutomationRule,
} from '../types/automation';
import { Catalog } from '../types/catalog';
import {
  compileToByteMap,
  findMatchingEffectForAction,
  formatCanId,
  resolveCatalogCommandForAction,
  resolveCatalogCommandForCondition,
} from './automationConverters';
import {
  resolveCatalogActionCanId,
  resolveCatalogStateCanId,
  resolveCycleEntityStateLabels,
} from './catalogUtils';
import {
  evaluateConditionState,
  LiveBleItem,
  LiveWifiStatus,
} from '../components/automation/liveEvaluator';
import {
  describeTriggerForSim,
  simulateAutomationRule,
  SimulationTraceItem,
} from './ruleSimulator';
import { RuleDiagnosticRecord } from './ruleDiagnostics';

export type TraceTriggerSource =
  | 'manual'
  | 'device_ws'
  | 'device_diagnostics'
  | 'device_trace';

export type TraceOutcome =
  | 'completed'
  | 'stopped_condition'
  | 'failed'
  | 'device_recorded';

export type TraceStepPhase =
  | 'trigger'
  | 'condition'
  | 'branch'
  | 'action'
  | 'result';

export type TraceStepStatus =
  | 'executed'
  | 'passed'
  | 'failed'
  | 'skipped'
  | 'bypassed'
  | 'info';

export interface AutomationTraceStep {
  id: string;
  phase: TraceStepPhase;
  status: TraceStepStatus;
  title: string;
  subtitle?: string;
  detail?: string;
  offsetMs?: number;
  durationMs?: number;
  indent: number;
  branchKind?: 'then' | 'else' | 'choice' | 'default' | 'repeat';
  metadata?: Record<string, string>;
}

export interface TraceContextSnapshot {
  entityStates?: Record<string, string>;
  wifiConnected?: boolean;
  wifiSsid?: string;
  voltage?: string;
  executedOn?: 'device' | 'local' | 'unknown';
}

export interface AutomationRunTrace {
  runId: string;
  ruleId: string;
  ruleName: string;
  startedAtMs: number;
  finishedAtMs: number;
  durationMs: number;
  triggerSource: TraceTriggerSource;
  outcome: TraceOutcome;
  triggerLabel: string;
  summary: string;
  steps: AutomationTraceStep[];
  contextSnapshot?: TraceContextSnapshot;
}

export interface ManualActionExecResult {
  ok: boolean;
  error?: string;
  startedOffsetMs?: number;
  durationMs?: number;
}

export interface TraceEvalContext {
  catalog?: Catalog;
  entityStates?: Map<string, string>;
  liveFrames?: Map<string, { data: string }>;
  liveWifiStatus?: LiveWifiStatus | null;
  liveBleMap?: Map<string, LiveBleItem>;
  deviceTimezone?: string;
  diagnostic?: RuleDiagnosticRecord;
}

const STORAGE_KEY = 'can_do_automation_traces_v1';
const MAX_TRACES_PER_RULE = 10;
const MAX_STORED_RULES = 40;

function describeConditionShort(
  cond: AutomationCondition,
  idx: number,
  catalog?: Catalog
): string {
  if (cond.logic === 'and' || cond.type === 'and_group') return `AND group (#${idx + 1})`;
  if (cond.logic === 'or' || cond.type === 'or_group') return `OR group (#${idx + 1})`;
  if (cond.logic === 'not' || cond.type === 'not_group') return `NOT group (#${idx + 1})`;
  if (cond.type === 'triggered_by' || cond.type === 'trigger') {
    return `Triggered by ${cond.trigger_id || 'any'}`;
  }
  if (cond.type === 'time_condition' || cond.type === 'time') {
    return `Time window ${cond.start_time || '08:00'}–${cond.end_time || '18:00'}`;
  }
  if (cond.type === 'voltage') {
    return `12V battery ${cond.voltage_dir === 'below' ? '<' : '>='} ${cond.voltage_val || cond.value || '12.4'}V`;
  }
  if (cond.type === 'location') {
    return `Phone location (${cond.target_bool === false ? 'outside' : 'inside'} ${cond.radius_m ?? 150} m)`;
  }
  if (cond.type === 'device_state' || cond.type === 'wifi' || cond.type === 'wifi_condition') {
    return `Wi-Fi (${cond.device_property || 'wifi_connected'})`;
  }
  if (
    cond.type === 'ble_presence' ||
    cond.type === 'ble_beacon' ||
    cond.type === 'beacon' ||
    cond.type === 'ble_device'
  ) {
    return `BLE proximity (${cond.beacon_uuid || cond.ble_device || 'Any device'})`;
  }
  const resolved = catalog ? resolveCatalogCommandForCondition(cond, catalog) : {};
  const name =
    resolved.command?.name ||
    cond.source_command_name ||
    formatCanId(cond.can_id) ||
    `Condition #${idx + 1}`;
  const opt = cond.option_label || resolved.matchedOption?.label;
  return opt ? `${name} = ${opt}` : name;
}

function describeActionForTrace(
  act: AutomationAction,
  idx: number,
  catalog?: Catalog
): { title: string; subtitle?: string; detail?: string; metadata: Record<string, string> } {
  const aType = act.type;
  const meta: Record<string, string> = {
    Type: aType || 'can_tx',
  };

  if (aType === 'delay') {
    const ms = act.delay_ms ?? act.ms ?? 500;
    meta.Delay = `${ms} ms`;
    return {
      title: `Wait ${ms} ms`,
      subtitle: 'Delay',
      detail: `Paused action sequence for ${ms} ms`,
      metadata: meta,
    };
  }

  if (aType === 'track_popup' || aType === 'popup') {
    const text = act.text || act.popup_message || 'Head unit notification';
    const level = (act.level || 'info').toUpperCase();
    meta.Level = level;
    meta.Message = text;
    if (act.subtitle) meta.Subtitle = act.subtitle;
    return {
      title: `Head unit popup: "${text}"`,
      subtitle: level,
      detail: act.subtitle ? `${text} — ${act.subtitle}` : text,
      metadata: meta,
    };
  }

  if (aType === 'hud_nav' || aType === 'nav') {
    const mode = act.nav_action || act.action || 'update';
    meta.Mode = mode;
    if (act.street) meta.Street = act.street;
    return {
      title: mode === 'clear' ? 'Clear HUD turn-by-turn' : 'Update HUD turn-by-turn',
      subtitle: act.street || (mode === 'clear' ? 'Clear display' : `${act.distance_meters ?? act.distance ?? 200} m`),
      detail:
        mode === 'clear'
          ? 'Cleared active HUD navigation guidance'
          : `Icon 0x${(act.icon ?? 1).toString(16).toUpperCase().padStart(2, '0')} · ${act.distance_meters ?? act.distance ?? 200} m${act.street ? ` · ${act.street}` : ''}`,
      metadata: meta,
    };
  }

  if (aType === 'climate_target' || aType === 'remote_climate') {
    const tempC = act.target_temp_c ?? act.target_c ?? 22;
    const tempF = Math.round((tempC * 9) / 5 + 32);
    meta.Target = `${tempC}°C (${tempF}°F)`;
    meta.Defrost = act.defrost ? 'On' : 'Off';
    meta.Duration = `${act.duration_minutes || 15} min`;
    return {
      title: `Set climate to ${tempC}°C (${tempF}°F)`,
      subtitle: act.defrost ? 'With defrost' : `${act.duration_minutes || 15} min`,
      detail: `Target ${tempC}°C · Defrost ${act.defrost ? 'On' : 'Off'} · Duration ${act.duration_minutes || 15}m`,
      metadata: meta,
    };
  }

  if (aType === 'precondition') {
    const preconAction = (act.precon_action || 'start').toUpperCase();
    const mode = act.precon_mode || 'persistent';
    meta.Action = preconAction;
    meta.Mode = mode;
    return {
      title: `Battery preconditioning: ${preconAction}`,
      subtitle: mode,
      detail: `${preconAction} battery preconditioning (${mode})`,
      metadata: meta,
    };
  }

  if (aType === 'cycle_entity') {
    const entId = act.entity_id || act.source_command_id || '';
    const cmd = catalog?.commands.find(c => c.id === entId);
    const states =
      act.states && act.states.length > 0
        ? act.states
        : resolveCycleEntityStateLabels(cmd);
    const dir = String(act.direction || 'forward');
    meta.Entity = cmd?.name || entId || 'Unknown entity';
    meta.Direction = dir;
    if (states.length > 0) meta.States = states.join(' → ');
    return {
      title: `Cycle ${cmd?.name || act.source_command_name || entId || `action #${idx + 1}`}`,
      subtitle: dir,
      detail: states.length > 0 ? `Cycle sequence: ${states.join(' → ')}` : 'Cycle entity state',
      metadata: meta,
    };
  }

  if (aType === 'webhook') {
    const method = act.webhook_method || 'POST';
    meta.Method = method;
    if (act.webhook_url) meta.URL = act.webhook_url;
    return {
      title: `Webhook ${method}`,
      subtitle: act.webhook_url || 'Configured endpoint',
      detail: act.webhook_url ? `${method} ${act.webhook_url}` : `${method} webhook request`,
      metadata: meta,
    };
  }

  if (aType === 'wait_for' || aType === 'repeat_until') {
    const label = aType === 'wait_for' ? 'Wait for condition' : 'Repeat until condition';
    meta.Timeout = `${act.timeout_ms || 10000} ms`;
    meta.Interval = `${act.interval_ms || (aType === 'wait_for' ? 50 : 1000)} ms`;
    return {
      title: label,
      subtitle: `Timeout ${act.timeout_ms || 10000} ms`,
      detail: `${label} (poll every ${act.interval_ms || (aType === 'wait_for' ? 50 : 1000)} ms, timeout ${act.timeout_ms || 10000} ms)`,
      metadata: meta,
    };
  }

  // Default: CAN TX / entity command
  const resolved = catalog ? resolveCatalogCommandForAction(act, catalog) : {};
  const cmd = resolved.command;
  const opt = resolved.matchedOption;
  const eff = cmd ? findMatchingEffectForAction(cmd, act) : undefined;
  const canId = formatCanId(
    act.can_id || resolveCatalogActionCanId(cmd) || resolveCatalogStateCanId(cmd) || '0x000'
  );
  const bus = act.bus ?? cmd?.action_bus ?? cmd?.bus ?? 0;
  const baseLabel = cmd?.name || act.source_command_name || canId;
  const optLabel = eff?.label || act.option_label || act.command || opt?.label;
  const byteMap = compileToByteMap(act.payload || act.to_payload || opt?.payload || opt?.match);
  const bytePairs = Object.entries(byteMap)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');

  meta['CAN ID'] = canId;
  meta.Bus = `CAN ${bus}`;
  if (cmd?.id) meta.Entity = cmd.id;
  if (optLabel) meta.Command = optLabel;
  if (bytePairs) meta.Payload = bytePairs;
  if (act.repeat && act.repeat > 1) meta.Repeat = `${act.repeat}x`;

  return {
    title: optLabel ? `${baseLabel} → ${optLabel}` : baseLabel,
    subtitle: `${canId} · Bus ${bus}`,
    detail: `CAN TX ${canId} (Bus ${bus})${bytePairs ? ` · ${bytePairs}` : ''}${act.repeat && act.repeat > 1 ? ` · Repeat ${act.repeat}x` : ''}`,
    metadata: meta,
  };
}

function captureContextSnapshot(
  ctx: TraceEvalContext,
  executedOn: 'device' | 'local' | 'unknown'
): TraceContextSnapshot {
  const entityObj: Record<string, string> = {};
  if (ctx.entityStates) {
    let count = 0;
    for (const [k, v] of ctx.entityStates.entries()) {
      if (count >= 24) break;
      if (v) {
        entityObj[k] = v;
        count++;
      }
    }
  }
  const voltage =
    ctx.entityStates?.get('cond_aux_12v_battery') ||
    ctx.entityStates?.get('vbat') ||
    undefined;
  return {
    entityStates: Object.keys(entityObj).length > 0 ? entityObj : undefined,
    wifiConnected: ctx.liveWifiStatus ? ctx.liveWifiStatus.sta_connected : undefined,
    wifiSsid: ctx.liveWifiStatus?.sta_ssid || undefined,
    voltage,
    executedOn,
  };
}

function evaluateConditionGroup(
  conds: AutomationCondition[],
  ctx: TraceEvalContext
): { passed: boolean; reasons: string[] } {
  if (!conds || conds.length === 0) {
    return { passed: true, reasons: ['No conditions (always true)'] };
  }
  let passed = true;
  const reasons: string[] = [];
  const frames = ctx.liveFrames || new Map<string, { data: string }>();
  const entities = ctx.entityStates || new Map<string, string>();
  conds.forEach((c, idx) => {
    const res = evaluateConditionState(
      c,
      frames,
      entities,
      undefined,
      ctx.catalog,
      ctx.liveWifiStatus,
      ctx.liveBleMap,
      ctx.deviceTimezone
    );
    const lbl = describeConditionShort(c, idx, ctx.catalog);
    const ok = res.state === 'valid';
    if (!ok) passed = false;
    reasons.push(`${lbl}: ${res.state}${res.reason ? ` (${res.reason})` : ''}`);
  });
  return { passed, reasons };
}

function traceActionsRecursive(
  actions: AutomationAction[],
  pathPrefix: string,
  indent: number,
  ctx: TraceEvalContext,
  options: {
    mode: 'executed' | 'configured';
    topLevelResults?: ManualActionExecResult[];
    stopOnFailure?: boolean;
  },
  outSteps: AutomationTraceStep[],
  counters: { executed: number; failed: number; failedTitle?: string; runningOffsetMs: number; stopped: boolean }
) {
  actions.forEach((act, idx) => {
    const stepPath = `${pathPrefix}/${idx}`;
    const topRes = indent === 0 ? options.topLevelResults?.[idx] : undefined;

    if (counters.stopped) {
      const desc = describeActionForTrace(act, idx, ctx.catalog);
      outSteps.push({
        id: stepPath,
        phase: 'action',
        status: 'skipped',
        title: desc.title,
        subtitle: 'Skipped after earlier error',
        detail: desc.detail,
        indent,
        metadata: { Path: stepPath, ...desc.metadata, Status: 'Skipped' },
      });
      return;
    }

    const aType = act.type;
    if (aType === 'if_then' || (aType as string) === 'if') {
      const rawIf = (act as any).if;
      const conds = Array.isArray(act.conditions)
        ? act.conditions
        : Array.isArray(rawIf)
        ? rawIf
        : rawIf && typeof rawIf === 'object'
        ? [rawIf]
        : [];
      const evalRes = evaluateConditionGroup(conds, ctx);
      const offsetMs = topRes?.startedOffsetMs ?? counters.runningOffsetMs;
      if (topRes && !topRes.ok) {
        counters.failed++;
        counters.failedTitle = 'If / Then branch';
        outSteps.push({
          id: stepPath,
          phase: 'branch',
          status: 'failed',
          title: 'If / Then branch failed',
          subtitle: topRes.error || 'Branch action failed',
          detail: topRes.error || evalRes.reasons.join(' · '),
          offsetMs,
          durationMs: topRes.durationMs,
          indent,
          branchKind: evalRes.passed ? 'then' : 'else',
          metadata: {
            Path: stepPath,
            Branch: evalRes.passed ? 'THEN' : 'ELSE',
            Error: topRes.error || 'Unknown error',
          },
        });
        if (options.stopOnFailure) {
          counters.stopped = true;
        }
        return;
      }
      outSteps.push({
        id: stepPath,
        phase: 'branch',
        status: options.mode === 'configured' ? 'info' : evalRes.passed ? 'passed' : 'info',
        title:
          options.mode === 'configured'
            ? `If / Then branch (${conds.length} condition${conds.length === 1 ? '' : 's'})`
            : evalRes.passed
            ? 'If / Then → Took THEN branch'
            : 'If / Then → Took ELSE branch',
        subtitle: evalRes.passed ? 'Condition matched' : 'Condition false',
        detail: evalRes.reasons.join(' · '),
        offsetMs,
        indent,
        branchKind: evalRes.passed ? 'then' : 'else',
        metadata: {
          Path: stepPath,
          Branch: evalRes.passed ? 'THEN' : 'ELSE',
          Evaluation: evalRes.reasons.join('; '),
        },
      });
      const chosen = evalRes.passed ? act.then || [] : act.else || [];
      if (chosen.length > 0) {
        traceActionsRecursive(
          chosen,
          `${stepPath}/${evalRes.passed ? 'then' : 'else'}`,
          indent + 1,
          ctx,
          { mode: options.mode },
          outSteps,
          counters
        );
      } else {
        outSteps.push({
          id: `${stepPath}/${evalRes.passed ? 'then' : 'else'}/empty`,
          phase: 'branch',
          status: 'skipped',
          title: `${evalRes.passed ? 'THEN' : 'ELSE'} branch has no actions`,
          indent: indent + 1,
          branchKind: evalRes.passed ? 'then' : 'else',
          metadata: { Path: `${stepPath}/${evalRes.passed ? 'then' : 'else'}` },
        });
      }
      return;
    }

    if (aType === 'choose') {
      const choices = act.choices || [];
      const offsetMs = topRes?.startedOffsetMs ?? counters.runningOffsetMs;
      if (topRes && !topRes.ok) {
        counters.failed++;
        counters.failedTitle = 'Choose branch';
        outSteps.push({
          id: stepPath,
          phase: 'branch',
          status: 'failed',
          title: 'Choose branch failed',
          subtitle: topRes.error || 'Branch action failed',
          detail: topRes.error || `Failed while executing Choose (${choices.length} options)`,
          offsetMs,
          durationMs: topRes.durationMs,
          indent,
          branchKind: 'choice',
          metadata: {
            Path: stepPath,
            Error: topRes.error || 'Unknown error',
          },
        });
        if (options.stopOnFailure) {
          counters.stopped = true;
        }
        return;
      }
      let matchedIdx = -1;
      for (let bIdx = 0; bIdx < choices.length; bIdx++) {
        const br = choices[bIdx];
        const ev = evaluateConditionGroup(br.conditions || [], ctx);
        if (ev.passed) {
          matchedIdx = bIdx;
          const bLabel = br.label?.trim() || `Option #${bIdx + 1}`;
          outSteps.push({
            id: `${stepPath}/choice/${bIdx}`,
            phase: 'branch',
            status: options.mode === 'configured' ? 'info' : 'passed',
            title: `Choose → Matched ${bLabel}`,
            subtitle: `Option ${bIdx + 1} of ${choices.length}`,
            detail: ev.reasons.join(' · '),
            offsetMs,
            indent,
            branchKind: 'choice',
            metadata: {
              Path: `${stepPath}/choice/${bIdx}`,
              Option: bLabel,
              Evaluation: ev.reasons.join('; '),
            },
          });
          traceActionsRecursive(
            br.sequence || [],
            `${stepPath}/choice/${bIdx}/sequence`,
            indent + 1,
            ctx,
            { mode: options.mode },
            outSteps,
            counters
          );
          break;
        }
      }
      if (matchedIdx === -1) {
        const hasDefault = Boolean(act.default && act.default.length > 0);
        outSteps.push({
          id: `${stepPath}/default`,
          phase: 'branch',
          status: hasDefault ? 'info' : 'skipped',
          title: hasDefault
            ? 'Choose → Took default branch'
            : 'Choose → No option matched',
          subtitle: `Checked ${choices.length} option${choices.length === 1 ? '' : 's'}`,
          offsetMs,
          indent,
          branchKind: 'default',
          metadata: { Path: `${stepPath}/default`, OptionsChecked: String(choices.length) },
        });
        if (hasDefault) {
          traceActionsRecursive(
            act.default || [],
            `${stepPath}/default`,
            indent + 1,
            ctx,
            { mode: options.mode },
            outSteps,
            counters
          );
        }
      }
      return;
    }

    if (aType === 'repeat_until') {
      const desc = describeActionForTrace(act, idx, ctx.catalog);
      const offsetMs = topRes?.startedOffsetMs ?? counters.runningOffsetMs;
      if (topRes && !topRes.ok) {
        counters.failed++;
        counters.failedTitle = desc.title;
        outSteps.push({
          id: stepPath,
          phase: 'branch',
          status: 'failed',
          title: desc.title,
          subtitle: topRes.error || 'Repeat loop failed',
          detail: topRes.error ? `${desc.detail} — Error: ${topRes.error}` : desc.detail,
          offsetMs,
          durationMs: topRes.durationMs,
          indent,
          branchKind: 'repeat',
          metadata: {
            Path: stepPath,
            ...desc.metadata,
            Status: 'Failed',
            Error: topRes.error || 'Unknown error',
          },
        });
        if (options.stopOnFailure) {
          counters.stopped = true;
        }
        return;
      }
      const seq = act.sequence || [];
      outSteps.push({
        id: stepPath,
        phase: 'branch',
        status: options.mode === 'configured' ? 'info' : 'executed',
        title: desc.title,
        subtitle: `${seq.length} loop action${seq.length === 1 ? '' : 's'} · ${desc.subtitle || ''}`.trim(),
        detail: desc.detail,
        offsetMs,
        durationMs: topRes?.durationMs,
        indent,
        branchKind: 'repeat',
        metadata: {
          Path: stepPath,
          ...desc.metadata,
          Actions: String(seq.length),
        },
      });
      if (seq.length > 0) {
        traceActionsRecursive(
          seq,
          `${stepPath}/repeat`,
          indent + 1,
          ctx,
          { mode: options.mode },
          outSteps,
          counters
        );
      } else {
        counters.executed++;
      }
      return;
    }

    const desc = describeActionForTrace(act, idx, ctx.catalog);
    const offsetMs = topRes?.startedOffsetMs ?? counters.runningOffsetMs;
    const stepDurationMs = topRes?.durationMs ?? (aType === 'delay' ? act.delay_ms ?? act.ms ?? 0 : 0);

    if (topRes && !topRes.ok) {
      counters.failed++;
      counters.failedTitle = desc.title;
      outSteps.push({
        id: stepPath,
        phase: 'action',
        status: 'failed',
        title: desc.title,
        subtitle: topRes.error || 'Action failed',
        detail: topRes.error ? `${desc.detail ? `${desc.detail} — ` : ''}Error: ${topRes.error}` : desc.detail,
        offsetMs,
        durationMs: stepDurationMs,
        indent,
        metadata: {
          Path: stepPath,
          ...desc.metadata,
          Status: 'Failed',
          Error: topRes.error || 'Unknown error',
        },
      });
      if (options.stopOnFailure) {
        counters.stopped = true;
      }
      return;
    }

    counters.executed++;
    counters.runningOffsetMs = offsetMs + Math.max(stepDurationMs, aType === 'delay' ? 0 : 5);
    outSteps.push({
      id: stepPath,
      phase: 'action',
      status: options.mode === 'configured' ? 'info' : 'executed',
      title: desc.title,
      subtitle: desc.subtitle,
      detail: desc.detail,
      offsetMs,
      durationMs: stepDurationMs > 0 ? stepDurationMs : undefined,
      indent,
      metadata: {
        Path: stepPath,
        ...desc.metadata,
        Status: options.mode === 'configured' ? 'Configured' : 'Executed',
      },
    });
  });
}

/**
 * Records a real manual execution trace when the user invokes "Run actions".
 * Mirrors Home Assistant behavior: trigger is "Manual run", conditions are marked bypassed,
 * and every action step records its actual result and timing.
 */
export function buildManualRunTrace(params: {
  rule: AutomationRule;
  startedAtMs: number;
  finishedAtMs: number;
  executedOn: 'device' | 'local';
  actionResults?: ManualActionExecResult[];
  deviceError?: string | null;
  context?: TraceEvalContext;
}): AutomationRunTrace {
  const {
    rule,
    startedAtMs,
    finishedAtMs,
    executedOn,
    actionResults,
    deviceError,
    context = {},
  } = params;
  const durationMs = Math.max(0, finishedAtMs - startedAtMs);
  const steps: AutomationTraceStep[] = [];

  steps.push({
    id: 'trigger',
    phase: 'trigger',
    status: 'executed',
    title: 'Manually triggered via Run actions',
    subtitle: executedOn === 'device' ? 'Dispatched to ESP32 device' : 'Executed locally in browser',
    detail:
      executedOn === 'device'
        ? `Sent manual live_fire execution request for "${rule.name || rule.id}" to the ESP32.`
        : `Executed action sequence locally for "${rule.name || rule.id}".`,
    offsetMs: 0,
    indent: 0,
    metadata: {
      Path: 'trigger',
      Source: 'Manual run',
      Target: executedOn === 'device' ? 'ESP32 hardware' : 'Local browser session',
    },
  });

  const conds = rule.conditions || [];
  if (conds.length > 0) {
    conds.forEach((cond, idx) => {
      const label = describeConditionShort(cond, idx, context.catalog);
      steps.push({
        id: `condition/${idx}`,
        phase: 'condition',
        status: 'bypassed',
        title: label,
        subtitle: 'Bypassed (manual run)',
        detail: 'Manual "Run actions" skips trigger and guard condition checks, just like Home Assistant.',
        offsetMs: 0,
        indent: 0,
        metadata: {
          Path: `condition/${idx}`,
          Result: 'Bypassed',
          Reason: 'Manual Run actions skips conditions',
        },
      });
    });
  }

  const counters = {
    executed: 0,
    failed: 0,
    failedTitle: undefined as string | undefined,
    runningOffsetMs: 1,
    stopped: false,
  };

  if (deviceError) {
    counters.failed = 1;
    counters.failedTitle = 'Device dispatch';
    steps.push({
      id: 'action/0',
      phase: 'action',
      status: 'failed',
      title: 'Device failed to accept action burst',
      subtitle: deviceError,
      detail: deviceError,
      offsetMs: durationMs,
      indent: 0,
      metadata: {
        Path: 'action/0',
        Error: deviceError,
      },
    });
  } else {
    traceActionsRecursive(
      rule.actions || [],
      'action',
      0,
      context,
      {
        mode: 'executed',
        topLevelResults: actionResults,
        stopOnFailure: true,
      },
      steps,
      counters
    );
  }

  const failed = counters.failed > 0;
  const summary = failed
    ? `Failed at ${counters.failedTitle || 'action'}${deviceError ? `: ${deviceError}` : ''}`
    : `Completed ${counters.executed} action${counters.executed === 1 ? '' : 's'} in ${formatDurationMs(durationMs)}`;

  steps.push({
    id: 'result',
    phase: 'result',
    status: failed ? 'failed' : 'passed',
    title: failed ? 'Execution stopped with error' : 'Finished successfully',
    subtitle: summary,
    offsetMs: durationMs,
    indent: 0,
    metadata: {
      Path: 'result',
      Outcome: failed ? 'Failed' : 'Completed',
      Duration: formatDurationMs(durationMs),
      ActionsExecuted: String(counters.executed),
    },
  });

  return {
    runId: `run_${startedAtMs}_${Math.random().toString(36).slice(2, 7)}`,
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    startedAtMs,
    finishedAtMs,
    durationMs,
    triggerSource: 'manual',
    outcome: failed ? 'failed' : 'completed',
    triggerLabel: executedOn === 'device' ? 'Manual run (ESP32)' : 'Manual run',
    summary,
    steps,
    contextSnapshot: captureContextSnapshot(context, executedOn),
  };
}

function mapSimStatusToTraceStatus(
  item: SimulationTraceItem
): TraceStepStatus {
  switch (item.status) {
    case 'tx':
      return 'executed';
    case 'pass':
      return 'passed';
    case 'fail':
      return 'failed';
    case 'skip':
      return 'skipped';
    case 'info':
    default:
      return 'info';
  }
}

/**
 * Records a trace when the ESP32 pushes a real `automation_fired` WebSocket event.
 * Uses the live vehicle state and latest device diagnostics captured at the instant the rule fired.
 */
export function buildLiveDeviceRunTrace(params: {
  rule: AutomationRule;
  firedAtMs: number;
  firedTriggerId?: string;
  context?: TraceEvalContext;
}): AutomationRunTrace {
  const { rule, firedAtMs, firedTriggerId, context = {} } = params;
  const sim = simulateAutomationRule(rule, {
    catalog: context.catalog,
    firedTriggerId: firedTriggerId || rule.triggers?.[0]?.id,
    multiTriggerWindowSatisfied: true,
    entityStates: context.entityStates || new Map(),
    liveFrames: context.liveFrames || new Map(),
    liveWifiStatus: context.liveWifiStatus,
    liveBleMap: context.liveBleMap,
    deviceTimezone: context.deviceTimezone,
  });

  const trigs = rule.triggers || [];
  const matchedTrig =
    trigs.find(t => t.id && t.id === firedTriggerId) || trigs[0];
  const trigDesc = matchedTrig
    ? describeTriggerForSim(matchedTrig, 0, context.catalog)
    : 'Device trigger';

  const steps: AutomationTraceStep[] = [];
  let actionCount = 0;

  // Trigger step
  steps.push({
    id: 'trigger',
    phase: 'trigger',
    status: 'executed',
    title: `Triggered by ${trigDesc}`,
    subtitle: 'Received live from ESP32',
    detail: matchedTrig?.can_id
      ? `CAN ID ${formatCanId(matchedTrig.can_id)} on Bus ${matchedTrig.bus ?? 0}`
      : 'Automation fired on ESP32 hardware',
    offsetMs: 0,
    indent: 0,
    metadata: {
      Path: 'trigger',
      Source: 'ESP32 live event',
      Trigger: trigDesc,
    },
  });

  // Conditions (prefer authoritative device diagnostics when present)
  const conds = rule.conditions || [];
  conds.forEach((cond, idx) => {
    const label = describeConditionShort(cond, idx, context.catalog);
    const diagCond = context.diagnostic?.conditions?.[idx];
    const evalState = evaluateConditionState(
      cond,
      context.liveFrames || new Map(),
      context.entityStates || new Map(),
      firedTriggerId,
      context.catalog,
      context.liveWifiStatus,
      context.liveBleMap,
      context.deviceTimezone
    );
    const passed =
      typeof diagCond?.passed === 'boolean'
        ? diagCond.passed
        : evalState.state !== 'invalid';
    steps.push({
      id: `condition/${idx}`,
      phase: 'condition',
      status: passed ? 'passed' : 'info',
      title: label,
      subtitle: passed ? 'Condition passed' : 'Passed on device at trigger time',
      detail: evalState.reason || 'Evaluated true when automation fired on device',
      offsetMs: 1,
      indent: 0,
      metadata: {
        Path: `condition/${idx}`,
        Result: passed ? 'Passed' : 'Passed on device',
      },
    });
  });

  // Actions traced from live state (bypass condition gate because ESP32 already fired!)
  const counters = {
    executed: 0,
    failed: 0,
    failedTitle: undefined as string | undefined,
    runningOffsetMs: 2,
    stopped: false,
  };
  traceActionsRecursive(
    rule.actions || [],
    'action',
    0,
    context,
    { mode: 'executed' },
    steps,
    counters
  );
  actionCount = counters.executed || sim.plannedTxCount;

  const summary = `Ran ${actionCount} action${actionCount === 1 ? '' : 's'} on ESP32`;
  steps.push({
    id: 'result',
    phase: 'result',
    status: 'passed',
    title: 'Finished on device',
    subtitle: summary,
    offsetMs: counters.runningOffsetMs,
    indent: 0,
    metadata: {
      Path: 'result',
      Outcome: 'Completed on ESP32',
      Actions: String(actionCount),
    },
  });

  return {
    runId: `ws_${firedAtMs}_${Math.random().toString(36).slice(2, 7)}`,
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    startedAtMs: firedAtMs,
    finishedAtMs: firedAtMs + counters.runningOffsetMs,
    durationMs: counters.runningOffsetMs,
    triggerSource: 'device_ws',
    outcome: 'completed',
    triggerLabel: `Triggered by ${trigDesc}`,
    summary,
    steps,
    contextSnapshot: captureContextSnapshot(context, 'device'),
  };
}

/**
 * Builds a transparent fallback trace when `/api/automations/diagnostics` reports that
 * the ESP32 ran this automation before the current browser session opened.
 */
export function buildDiagnosticsFallbackTrace(params: {
  rule: AutomationRule;
  diagnostic: RuleDiagnosticRecord;
  nowMs?: number;
  catalog?: Catalog;
}): AutomationRunTrace | null {
  const { rule, diagnostic, catalog } = params;
  if (diagnostic.lastExecAgeMs === null || diagnostic.lastExecAgeMs < 0) {
    return null;
  }
  const approxRunMs = Math.max(0, diagnostic.fetchedAtMs - diagnostic.lastExecAgeMs);

  const steps: AutomationTraceStep[] = [];
  const trigs = rule.triggers || [];
  const trigDesc =
    trigs.length === 1
      ? describeTriggerForSim(trigs[0], 0, catalog)
      : trigs.length > 1
      ? `Any of ${trigs.length} configured triggers`
      : 'Device trigger';

  steps.push({
    id: 'trigger',
    phase: 'trigger',
    status: 'executed',
    title: `Ran on ESP32 (${trigDesc})`,
    subtitle: 'Reported by device diagnostics',
    detail: 'This execution occurred on the ESP32 before this browser session opened. Exact runtime trigger payload was not buffered.',
    indent: 0,
    metadata: {
      Path: 'trigger',
      Source: 'ESP32 diagnostics (last_exec_age_ms)',
      Recorded: formatTraceTimestamp(approxRunMs),
    },
  });

  (rule.conditions || []).forEach((cond, idx) => {
    const diagCond = diagnostic.conditions?.[idx];
    const label = describeConditionShort(cond, idx, catalog);
    const curPassed = typeof diagCond?.passed === 'boolean' ? diagCond.passed : undefined;
    steps.push({
      id: `condition/${idx}`,
      phase: 'condition',
      status: 'info',
      title: label,
      subtitle:
        curPassed === undefined
          ? 'Configured guard condition'
          : `Current device state: ${curPassed ? 'passing' : 'not met'}`,
      detail: 'Passed at run time on the ESP32 (current live status shown from latest diagnostics poll).',
      indent: 0,
      metadata: {
        Path: `condition/${idx}`,
        CurrentStatus:
          curPassed === undefined ? 'Unknown' : curPassed ? 'Passing now' : 'Failing now',
      },
    });
  });

  const counters = {
    executed: 0,
    failed: 0,
    runningOffsetMs: 0,
    stopped: false,
  };
  traceActionsRecursive(
    rule.actions || [],
    'action',
    0,
    { catalog },
    { mode: 'configured' },
    steps,
    counters
  );

  steps.push({
    id: 'result',
    phase: 'result',
    status: 'passed',
    title: 'Executed on ESP32',
    subtitle: `${(rule.actions || []).length} configured action${(rule.actions || []).length === 1 ? '' : 's'}`,
    indent: 0,
    metadata: {
      Path: 'result',
      Source: 'ESP32 diagnostics',
    },
  });

  const stableRunId =
    typeof diagnostic.lastExecMs === 'number' && Number.isFinite(diagnostic.lastExecMs) && diagnostic.lastExecMs > 0
      ? `diag_${rule.id}_${Math.round(diagnostic.lastExecMs)}`
      : `diag_${rule.id}`;

  return {
    runId: stableRunId,
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    startedAtMs: approxRunMs,
    finishedAtMs: approxRunMs,
    durationMs: 0,
    triggerSource: 'device_diagnostics',
    outcome: 'device_recorded',
    triggerLabel: 'Ran on device (prior to session)',
    summary: `Device reported last execution · ${(rule.actions || []).length} configured action${(rule.actions || []).length === 1 ? '' : 's'}`,
    steps,
    contextSnapshot: { executedOn: 'device' },
  };
}

/**
 * Normalizes optional device-native trace payloads from `GET /api/automations/traces`.
 */
export function parseDeviceTracesResponse(
  payload: unknown,
  fallbackRule?: AutomationRule
): AutomationRunTrace[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as any).traces)
    ? (payload as any).traces
    : [];
  const out: AutomationRunTrace[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const ruleId = String(item.rule_id || item.ruleId || fallbackRule?.id || '').trim();
    if (!ruleId) continue;
    const startedAtMs =
      typeof item.started_at_ms === 'number'
        ? item.started_at_ms
        : typeof item.startedAtMs === 'number'
        ? item.startedAtMs
        : typeof item.age_ms === 'number'
        ? Date.now() - Math.max(0, item.age_ms)
        : Date.now();
    const durationMs =
      typeof item.duration_ms === 'number'
        ? Math.max(0, item.duration_ms)
        : typeof item.durationMs === 'number'
        ? Math.max(0, item.durationMs)
        : 0;
    const rawSteps = Array.isArray(item.steps) ? item.steps : [];
    const steps: AutomationTraceStep[] = rawSteps.map((s: any, idx: number) => {
      const rawBranch = s.branch_kind || s.branchKind;
      const branchKind: AutomationTraceStep['branchKind'] =
        rawBranch === 'then' ||
        rawBranch === 'else' ||
        rawBranch === 'choice' ||
        rawBranch === 'default' ||
        rawBranch === 'repeat'
          ? rawBranch
          : undefined;
      return {
        id: String(s.id || `step_${idx}`),
        phase:
          s.phase === 'trigger' ||
          s.phase === 'condition' ||
          s.phase === 'branch' ||
          s.phase === 'action' ||
          s.phase === 'result'
            ? s.phase
            : 'action',
        status:
          s.status === 'executed' ||
          s.status === 'passed' ||
          s.status === 'failed' ||
          s.status === 'skipped' ||
          s.status === 'bypassed' ||
          s.status === 'info'
            ? s.status
            : 'executed',
        title: String(s.title || `Step #${idx + 1}`),
        subtitle: typeof s.subtitle === 'string' ? s.subtitle : undefined,
        detail: typeof s.detail === 'string' ? s.detail : undefined,
        offsetMs:
          typeof s.offset_ms === 'number'
            ? s.offset_ms
            : typeof s.offsetMs === 'number'
            ? s.offsetMs
            : undefined,
        durationMs:
          typeof s.duration_ms === 'number'
            ? s.duration_ms
            : typeof s.durationMs === 'number'
            ? s.durationMs
            : undefined,
        indent: typeof s.indent === 'number' ? s.indent : 0,
        branchKind,
        metadata: s.metadata && typeof s.metadata === 'object' ? s.metadata : undefined,
      };
    });

    const rawCtx = item.context && typeof item.context === 'object' ? item.context : null;
    const rawExecOn = rawCtx?.executed_on ?? rawCtx?.executedOn;
    const contextSnapshot: TraceContextSnapshot = {
      executedOn:
        rawExecOn === 'device' || rawExecOn === 'local' || rawExecOn === 'unknown'
          ? rawExecOn
          : 'device',
      voltage: typeof rawCtx?.voltage === 'string' && rawCtx.voltage.trim() ? rawCtx.voltage.trim() : undefined,
      wifiConnected:
        typeof rawCtx?.wifi_connected === 'boolean'
          ? rawCtx.wifi_connected
          : typeof rawCtx?.wifiConnected === 'boolean'
          ? rawCtx.wifiConnected
          : undefined,
      wifiSsid:
        typeof rawCtx?.wifi_ssid === 'string' && rawCtx.wifi_ssid.trim()
          ? rawCtx.wifi_ssid.trim()
          : typeof rawCtx?.wifiSsid === 'string' && rawCtx.wifiSsid.trim()
          ? rawCtx.wifiSsid.trim()
          : undefined,
      entityStates:
        rawCtx?.entity_states && typeof rawCtx.entity_states === 'object'
          ? rawCtx.entity_states
          : rawCtx?.entityStates && typeof rawCtx.entityStates === 'object'
          ? rawCtx.entityStates
          : undefined,
    };

    out.push({
      runId: String(item.run_id || item.runId || `dev_${ruleId}_${startedAtMs}`),
      ruleId,
      ruleName: String(item.rule_name || item.ruleName || fallbackRule?.name || ruleId),
      startedAtMs,
      finishedAtMs: startedAtMs + durationMs,
      durationMs,
      triggerSource: 'device_trace',
      outcome:
        item.outcome === 'stopped_condition' || item.outcome === 'failed'
          ? item.outcome
          : 'completed',
      triggerLabel: String(item.trigger_label || item.triggerLabel || 'ESP32 execution trace'),
      summary: String(item.summary || `${steps.length} steps traced on device`),
      steps,
      contextSnapshot,
    });
  }

  return out;
}

/**
 * Merges session/persisted traces, optional device-native traces, and an optional
 * diagnostics-derived fallback run into a deduplicated newest-first list.
 */
export function mergeRuleTraces(
  localTraces: AutomationRunTrace[] = [],
  deviceTraces: AutomationRunTrace[] = [],
  diagnosticsFallback: AutomationRunTrace | null = null
): AutomationRunTrace[] {
  const combined: AutomationRunTrace[] = [...deviceTraces, ...localTraces];

  // Deduplicate by runId, near-identical timestamps (< 1.5s) from the same non-authoritative source,
  // or browser-estimated traces (device_ws / manual) already covered by an authoritative ESP32 device_trace (< 3.5s).
  // Distinct ESP32 device_trace entries have monotonic sequence runIds, so rapid consecutive runs are preserved.
  const deduped: AutomationRunTrace[] = [];
  for (const trace of combined) {
    const duplicate = deduped.some((existing) => {
      if (existing.runId === trace.runId) return true;
      const deltaMs = Math.abs(existing.startedAtMs - trace.startedAtMs);
      if (
        existing.triggerSource !== 'device_trace' &&
        deltaMs < 1500 &&
        existing.triggerSource === trace.triggerSource
      ) {
        return true;
      }
      if (
        existing.triggerSource === 'device_trace' &&
        (trace.triggerSource === 'device_ws' || trace.triggerSource === 'manual') &&
        deltaMs < 3500
      ) {
        return true;
      }
      return false;
    });
    if (!duplicate) deduped.push(trace);
  }

  // Only include the diagnostics fallback if we don't already have a richer trace within 15s of it
  if (diagnosticsFallback) {
    const coveredByRichTrace = deduped.some(
      t => Math.abs(t.startedAtMs - diagnosticsFallback.startedAtMs) < 15_000
    );
    if (!coveredByRichTrace) {
      deduped.push(diagnosticsFallback);
    }
  }

  return deduped.sort((a, b) => b.startedAtMs - a.startedAtMs);
}

export function loadPersistedTraces(): Record<string, AutomationRunTrace[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, AutomationRunTrace[]> = {};
    for (const [ruleId, list] of Object.entries(parsed)) {
      if (Array.isArray(list)) {
        clean[ruleId] = list
          .filter((item): item is AutomationRunTrace => Boolean(item && typeof item === 'object' && item.runId && Array.isArray(item.steps)))
          .slice(0, MAX_TRACES_PER_RULE);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function savePersistedTraces(map: Record<string, AutomationRunTrace[]>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    // Cap stored rules by most recent trace timestamp
    const entries = Object.entries(map)
      .filter(([, list]) => list.length > 0)
      .sort((a, b) => (b[1][0]?.startedAtMs || 0) - (a[1][0]?.startedAtMs || 0))
      .slice(0, MAX_STORED_RULES);
    const trimmed: Record<string, AutomationRunTrace[]> = {};
    for (const [ruleId, list] of entries) {
      trimmed[ruleId] = list.slice(0, MAX_TRACES_PER_RULE);
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function appendRuleTrace(
  prevMap: Record<string, AutomationRunTrace[]>,
  trace: AutomationRunTrace
): Record<string, AutomationRunTrace[]> {
  const existing = prevMap[trace.ruleId] || [];
  // Guard against duplicate WS echo right after a manual run
  const isDuplicateEcho = existing.some(
    t =>
      t.runId === trace.runId ||
      (Math.abs(t.startedAtMs - trace.startedAtMs) < 1500 &&
        trace.triggerSource === 'device_ws' &&
        t.triggerSource === 'manual')
  );
  if (isDuplicateEcho) return prevMap;

  const updatedList = [trace, ...existing].slice(0, MAX_TRACES_PER_RULE);
  const nextMap = {
    ...prevMap,
    [trace.ruleId]: updatedList,
  };
  savePersistedTraces(nextMap);
  return nextMap;
}

export function clearRuleTraces(
  prevMap: Record<string, AutomationRunTrace[]>,
  ruleId: string
): Record<string, AutomationRunTrace[]> {
  if (!prevMap[ruleId]) return prevMap;
  const nextMap = { ...prevMap };
  delete nextMap[ruleId];
  savePersistedTraces(nextMap);
  return nextMap;
}

export function formatTraceTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Unknown time';
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

// Re-export helper for simulation-to-trace mapping if needed by tests
export { mapSimStatusToTraceStatus };
