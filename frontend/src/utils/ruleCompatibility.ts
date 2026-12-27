import {
  AutomationAction,
  AutomationCondition,
  AutomationRule,
  AutomationTrigger,
} from '../types/automation';
import { Catalog, Command, VehicleBusId } from '../types/catalog';
import { CanTopologyConfig } from '../types/settings';
import {
  EGMP_BUSES,
  findCommandById,
  formatBusListLabel,
  getBusLabel,
  getCommandMitmBus,
  getCommandRxBuses,
  getCommandTxBuses,
  getConnectedBuses,
  isMitmActiveForBus,
  resolveCatalogCommandForAutomationAction,
} from './busTopology';
import { formatFeatureLabel } from './featureOverrides';

export interface RuleRequirements {
  requiredBuses: VehicleBusId[];
  /** Each entry is an OR-group of buses (e.g. `['m_can', 'b_can']` where ANY wired bus satisfies the step). */
  requiredBusGroups: VehicleBusId[][];
  mitmRequiredBuses: VehicleBusId[];
  mitmRecommendedBuses: VehicleBusId[];
  requiredFeatures: string[];
  matchedCommandIds: string[];
}

export type CompatibilityReasonKind = 'bus' | 'mitm_required' | 'mitm_recommended' | 'feature';

export interface RuleCompatibilityReason {
  kind: CompatibilityReasonKind;
  severity: 'blocked' | 'warning';
  label: string;
  bus?: VehicleBusId;
  feature?: string;
}

export interface RuleCompatibilityResult {
  status: 'ready' | 'warning' | 'blocked';
  ready: boolean;
  missingBuses: VehicleBusId[];
  missingMitmRequiredBuses: VehicleBusId[];
  missingMitmRecommendedBuses: VehicleBusId[];
  missingFeatures: string[];
  reasons: RuleCompatibilityReason[];
  requirements: RuleRequirements;
}

const BUS_ORDER = new Map<VehicleBusId, number>(
  EGMP_BUSES.map((b, idx) => [b.id, idx])
);

function sortBuses(buses: Iterable<VehicleBusId>): VehicleBusId[] {
  return Array.from(new Set(buses)).sort(
    (a, b) => (BUS_ORDER.get(a) ?? 99) - (BUS_ORDER.get(b) ?? 99)
  );
}

function normalizeCanId(id?: string | number | null): string {
  if (id === undefined || id === null) return '';
  if (typeof id === 'number') return `0x${id.toString(16).toUpperCase()}`;
  const trimmed = String(id).trim();
  if (!trimmed) return '';
  const cleaned = trimmed.replace(/^0x/i, '');
  const parsed = parseInt(cleaned, 16);
  if (Number.isNaN(parsed)) return trimmed.toUpperCase();
  return `0x${parsed.toString(16).toUpperCase()}`;
}

function findCommandByCanId(
  catalog: Catalog | null | undefined,
  canId?: string | number | null
): Command | undefined {
  if (!catalog || !canId) return undefined;
  const target = normalizeCanId(canId);
  if (!target) return undefined;
  return catalog.commands.find(cmd => {
    const stateHex = normalizeCanId(cmd.network?.state_can_id || cmd.state_can_id || cmd.can_id);
    const actionHex = normalizeCanId(cmd.network?.action_can_id || cmd.action_can_id);
    return stateHex === target || actionHex === target;
  });
}

function collectOptionFeature(
  cmd: Command,
  labels: (string | undefined | null)[],
  featureSet: Set<string>
): void {
  if (!Array.isArray(cmd.options) || cmd.options.length === 0) return;
  const normalizedLabels = labels
    .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
    .map(l => l.trim().toLowerCase());
  if (normalizedLabels.length === 0) return;

  for (const opt of cmd.options) {
    if (!opt.requires_feature) continue;
    const optLabel = (opt.label || '').trim().toLowerCase();
    const optState = opt.state_value !== undefined ? String(opt.state_value).trim().toLowerCase() : '';
    if (
      (optLabel && normalizedLabels.includes(optLabel)) ||
      (optState && normalizedLabels.includes(optState))
    ) {
      featureSet.add(opt.requires_feature);
    }
  }
}

const NON_CAN_TRIGGER_SOURCES = new Set(['time', 'voltage', 'mqtt', 'ble', 'wifi', 'location']);
const NON_CAN_CONDITION_TYPES = new Set([
  'time',
  'time_condition',
  'voltage',
  'location',
  'triggered_by',
  'trigger',
  'device_state',
  'wifi',
  'wifi_condition',
  'ble_button',
  'ble_key',
  'ble_device',
  'ble_beacon',
  'beacon',
  'ble_presence',
  'ble',
]);

/**
 * Dynamically derive required buses, MITM requirements, and required vehicle features
 * for an AutomationRule strictly by inspecting referenced commands in `can_do_catalog.json`.
 * Zero manual compatibility flags are stored on automations.
 */
export function deriveRuleRequirements(
  rule: AutomationRule,
  catalog: Catalog | null | undefined
): RuleRequirements {
  const busSet = new Set<VehicleBusId>();
  const busGroupMap = new Map<string, VehicleBusId[]>();
  const mitmReqSet = new Set<VehicleBusId>();
  const mitmRecSet = new Set<VehicleBusId>();
  const featureSet = new Set<string>();
  const matchedCmdSet = new Set<string>();

  const recordBusGroup = (buses: VehicleBusId[]) => {
    const clean = Array.from(new Set(buses));
    if (clean.length === 0) return;
    const key = clean.join('|');
    if (!busGroupMap.has(key)) {
      busGroupMap.set(key, clean);
    }
    // Track primary bus in flat requiredBuses summary
    busSet.add(clean[0]);
  };

  const recordReadCommand = (
    cmd: Command | undefined,
    optionLabels: (string | undefined | null)[] = []
  ) => {
    if (!cmd) return;
    matchedCmdSet.add(cmd.id);
    const rxBuses = getCommandRxBuses(cmd);
    recordBusGroup(rxBuses.length > 0 ? rxBuses : ['m_can']);
    if (cmd.requires_feature) {
      featureSet.add(cmd.requires_feature);
    }
    collectOptionFeature(cmd, optionLabels, featureSet);
  };

  const recordTxCommand = (
    cmd: Command | undefined,
    optionLabels: (string | undefined | null)[] = []
  ) => {
    if (!cmd) return;
    matchedCmdSet.add(cmd.id);
    const txBuses = getCommandTxBuses(cmd);
    recordBusGroup(txBuses.length > 0 ? txBuses : ['m_can']);
    const mitmReq = cmd.network?.mitm?.requirement;
    const mitmBus = getCommandMitmBus(cmd);
    if (mitmReq === 'required') {
      mitmReqSet.add(mitmBus);
    } else if (mitmReq === 'recommended') {
      mitmRecSet.add(mitmBus);
    }
    if (cmd.requires_feature) {
      featureSet.add(cmd.requires_feature);
    }
    collectOptionFeature(cmd, optionLabels, featureSet);
  };

  // 1. Walk Triggers
  const walkTrigger = (trig: AutomationTrigger) => {
    if (!trig) return;
    const cmdById = findCommandById(catalog, trig.source_command_id || trig.target_entity_id);
    if (cmdById) {
      recordReadCommand(cmdById, [trig.option_label]);
      if (trig.mitm_block) {
        mitmRecSet.add(getCommandMitmBus(cmdById));
      }
      return;
    }
    if (trig.source && NON_CAN_TRIGGER_SOURCES.has(trig.source)) {
      return;
    }
    if (trig.can_id) {
      const cmdByCan = findCommandByCanId(catalog, trig.can_id);
      if (cmdByCan) {
        recordReadCommand(cmdByCan, [trig.option_label]);
        if (trig.mitm_block) {
          mitmRecSet.add(getCommandMitmBus(cmdByCan));
        }
      } else {
        // Fallback: unrecognized raw CAN trigger defaults to M-CAN
        recordBusGroup(['m_can']);
        if (trig.mitm_block) {
          mitmRecSet.add('m_can');
        }
      }
    }
  };

  for (const trig of rule.triggers || []) {
    walkTrigger(trig);
  }

  // 2. Walk Conditions (recursively across logical groups)
  const walkCondition = (cond?: AutomationCondition | null) => {
    if (!cond) return;

    if (Array.isArray(cond.conditions)) {
      for (const child of cond.conditions) walkCondition(child);
    }
    if (Array.isArray(cond.and)) {
      for (const child of cond.and) walkCondition(child);
    }
    if (Array.isArray(cond.or)) {
      for (const child of cond.or) walkCondition(child);
    }
    if (cond.not) {
      if (Array.isArray(cond.not)) {
        for (const child of cond.not) walkCondition(child);
      } else {
        walkCondition(cond.not);
      }
    }

    if (cond.type && NON_CAN_CONDITION_TYPES.has(cond.type)) {
      return;
    }

    const optionLabels = [
      cond.option_label,
      ...(Array.isArray(cond.selected_options) ? cond.selected_options : []),
    ];

    const cmdById = findCommandById(catalog, cond.source_command_id);
    if (cmdById) {
      recordReadCommand(cmdById, optionLabels);
      return;
    }

    if (cond.can_id) {
      const cmdByCan = findCommandByCanId(catalog, cond.can_id);
      if (cmdByCan) {
        recordReadCommand(cmdByCan, optionLabels);
      } else {
        recordBusGroup(['m_can']);
      }
    }
  };

  for (const cond of rule.conditions || []) {
    walkCondition(cond);
  }

  // 3. Walk Actions (recursively across control-flow blocks + off_actions)
  const walkAction = (act?: AutomationAction | null) => {
    if (!act) return;

    // Control flow branches & embedded conditions
    if (Array.isArray(act.conditions)) {
      for (const c of act.conditions) walkCondition(c);
    }
    const rawIf = (act as any).if;
    if (Array.isArray(rawIf)) {
      for (const c of rawIf) walkCondition(c);
    } else if (rawIf && typeof rawIf === 'object') {
      walkCondition(rawIf);
    }
    if (act.condition) {
      walkCondition(act.condition);
    }
    if (Array.isArray(act.then)) {
      for (const child of act.then) walkAction(child);
    }
    if (Array.isArray(act.else)) {
      for (const child of act.else) walkAction(child);
    }
    if (Array.isArray(act.choices)) {
      for (const branch of act.choices) {
        if (Array.isArray(branch.conditions)) {
          for (const c of branch.conditions) walkCondition(c);
        }
        if (Array.isArray(branch.sequence)) {
          for (const child of branch.sequence) walkAction(child);
        }
      }
    }
    if (Array.isArray(act.default)) {
      for (const child of act.default) walkAction(child);
    }
    if (Array.isArray(act.sequence)) {
      for (const child of act.sequence) walkAction(child);
    }

    if (
      act.type === 'delay' ||
      act.type === 'wait_for' ||
      act.type === 'if_then' ||
      (act.type as string) === 'if' ||
      act.type === 'choose' ||
      act.type === 'repeat_until' ||
      act.type === 'webhook'
    ) {
      return;
    }

    const optionLabels = [
      act.option_label,
      act.command,
      ...(Array.isArray(act.states) ? act.states : []),
    ];

    const matchedCmd = resolveCatalogCommandForAutomationAction(act, catalog);
    if (matchedCmd) {
      recordTxCommand(matchedCmd, optionLabels);
      return;
    }

    // Check inline multi-step CAN payloads if present
    if (Array.isArray(act.steps) && act.steps.length > 0) {
      let matchedAnyStep = false;
      for (const step of act.steps) {
        if (step.type === 'delay') continue;
        const stepCmd = findCommandByCanId(catalog, step.action_can_id || step.can_id);
        if (stepCmd) {
          recordTxCommand(stepCmd);
          matchedAnyStep = true;
        }
      }
      if (matchedAnyStep) return;
    }

    // Built-in action fallbacks when catalog hasn't loaded yet
    if (act.type === 'hud_nav' || act.type === 'nav') {
      recordBusGroup(['m_can']);
      mitmReqSet.add('m_can');
    } else if (act.type === 'track_popup' || act.type === 'popup' || act.type === 'precondition') {
      recordBusGroup(['m_can']);
      mitmRecSet.add('m_can');
    } else if (act.type === 'climate_target' || act.type === 'remote_climate') {
      recordBusGroup(['m_can']);
    } else if (act.type === 'can_tx' || act.type === 'transmit' || act.type === 'entity_command') {
      recordBusGroup(['m_can']);
    }
  };

  for (const act of rule.actions || []) {
    walkAction(act);
  }
  for (const act of rule.off_actions || []) {
    walkAction(act);
  }

  // If a bus already requires MITM, don't duplicate it in recommended
  for (const b of mitmReqSet) {
    mitmRecSet.delete(b);
  }

  return {
    requiredBuses: sortBuses(busSet),
    requiredBusGroups: Array.from(busGroupMap.values()),
    mitmRequiredBuses: sortBuses(mitmReqSet),
    mitmRecommendedBuses: sortBuses(mitmRecSet),
    requiredFeatures: Array.from(featureSet).sort(),
    matchedCommandIds: Array.from(matchedCmdSet),
  };
}

function normalizeFeatureSet(
  equippedFeatures?: Set<string> | readonly string[] | null
): Set<string> | null {
  if (!equippedFeatures) return null;
  if (equippedFeatures instanceof Set) return equippedFeatures;
  return new Set(equippedFeatures);
}

/**
 * Evaluate whether a rule is Ready, has Warnings (e.g., MITM recommended), or is Blocked
 * (missing wired bus, missing required MITM bridge, or missing equipped vehicle feature).
 */
export function evaluateRuleCompatibility(
  rule: AutomationRule,
  catalog: Catalog | null | undefined,
  topology?: CanTopologyConfig | null,
  mitmEnabled = false,
  equippedFeatures?: Set<string> | readonly string[] | null
): RuleCompatibilityResult {
  const requirements = deriveRuleRequirements(rule, catalog);
  const connectedBuses = getConnectedBuses(topology);
  const featureSet = normalizeFeatureSet(equippedFeatures);

  const unsatisfiedGroups = requirements.requiredBusGroups.filter(
    group => !group.some(b => connectedBuses.has(b))
  );
  const missingBuses = sortBuses(unsatisfiedGroups.map(g => g[0]));
  const missingMitmRequiredBuses = requirements.mitmRequiredBuses.filter(
    b => !isMitmActiveForBus(b, topology, mitmEnabled)
  );
  const missingMitmRecommendedBuses = requirements.mitmRecommendedBuses.filter(
    b => !isMitmActiveForBus(b, topology, mitmEnabled)
  );
  const missingFeatures = featureSet
    ? requirements.requiredFeatures.filter(f => !featureSet.has(f))
    : [];

  const reasons: RuleCompatibilityReason[] = [];
  const missingBusSet = new Set(missingBuses);
  const emittedGroupLabels = new Set<string>();

  for (const group of unsatisfiedGroups) {
    const primaryBus = group[0];
    const alsoNeedsMitm = group.length === 1 && missingMitmRequiredBuses.includes(primaryBus);
    const label = alsoNeedsMitm
      ? `Needs ${getBusLabel(primaryBus, true)} in-line bridge`
      : `Needs ${formatBusListLabel(group, ' or ')}`;
    if (emittedGroupLabels.has(label)) continue;
    emittedGroupLabels.add(label);
    reasons.push({
      kind: alsoNeedsMitm ? 'mitm_required' : 'bus',
      severity: 'blocked',
      label,
      bus: primaryBus,
    });
  }

  for (const bus of missingMitmRequiredBuses) {
    if (missingBusSet.has(bus)) continue;
    reasons.push({
      kind: 'mitm_required',
      severity: 'blocked',
      label: `Needs ${getBusLabel(bus, true)} in-line bridge`,
      bus,
    });
  }

  for (const feat of missingFeatures) {
    reasons.push({
      kind: 'feature',
      severity: 'blocked',
      label: `Needs ${formatFeatureLabel(feat)}`,
      feature: feat,
    });
  }

  for (const bus of missingMitmRecommendedBuses) {
    if (missingBusSet.has(bus)) continue;
    reasons.push({
      kind: 'mitm_recommended',
      severity: 'warning',
      label: `${getBusLabel(bus, true)} in-line bridge recommended`,
      bus,
    });
  }

  const hasBlockers = reasons.some(r => r.severity === 'blocked');
  const hasWarnings = reasons.some(r => r.severity === 'warning');
  const status: RuleCompatibilityResult['status'] = hasBlockers
    ? 'blocked'
    : hasWarnings
    ? 'warning'
    : 'ready';

  return {
    status,
    ready: status === 'ready',
    missingBuses,
    missingMitmRequiredBuses,
    missingMitmRecommendedBuses,
    missingFeatures,
    reasons,
    requirements,
  };
}
