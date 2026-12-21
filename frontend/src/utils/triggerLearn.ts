import { AutomationTrigger } from '../types/automation';
import { Catalog, Command, CommandOption } from '../types/catalog';
import { DeviceWsMessage } from '../services/deviceWs';
import { commandToTrigger, formatDefaultTriggerName } from './automationConverters';
import { formatBleButtonFriendlyName } from '../components/BleButtonComboPicker';

export const TRIGGER_LEARN_DURATION_MS = 10_000;
export const TRIGGER_LEARN_DURATION_SEC = 10;

export type TriggerLearnMode = 'can' | 'ble' | 'any';

export interface LearnedTriggerMatch {
  kind: 'can' | 'ble';
  trigger: AutomationTrigger;
  summary: string;
}

const IDLE_STATE_PATTERN =
  /^(idle|released|release|none|neutral|not\s+pressed|no\s+press|no\s+button|off\s*\/\s*idle)$/i;

/**
 * Returns true if a catalog command represents a triggerable vehicle input/event.
 */
export function isLearnableCanCommand(cmd?: Command | null): boolean {
  if (!cmd) return false;
  if (Array.isArray(cmd.roles) && cmd.roles.includes('trigger')) {
    return true;
  }
  const domain = (cmd.ha_metadata?.domain || '').toLowerCase();
  return domain === 'event' || domain === 'button';
}

/**
 * Filters transient release/idle states so releasing a button right as Learn starts
 * does not falsely capture a "Released" or "Idle" state.
 */
export function isIdleOrReleaseState(state?: string | null): boolean {
  const clean = String(state || '').trim();
  if (!clean) return true;
  return IDLE_STATE_PATTERN.test(clean);
}

function findMatchingCommandOption(cmd: Command, rawState: string): CommandOption | undefined {
  const options = cmd.options;
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const target = rawState.trim().toLowerCase();
  if (!target) return undefined;

  // 1. Exact label match
  const exact = options.find(opt => (opt.label || '').trim().toLowerCase() === target);
  if (exact) return exact;

  // 2. Partial inclusion match (handles minor label/state wording differences)
  const partial = options.find(opt => {
    const lbl = (opt.label || '').trim().toLowerCase();
    return lbl !== '' && (lbl.includes(target) || target.includes(lbl));
  });
  if (partial) return partial;

  return undefined;
}

function normalizeLearnedBleAction(rawAction?: string | null): string {
  const act = String(rawAction || '').trim().toLowerCase();
  if (!act || act === 'down' || act === 'click' || act === 'single') return 'press';
  if (act === 'long_press') return 'hold';
  return act;
}

function formatBleActionLabel(action: string): string {
  if (action === 'press') return 'Press';
  if (action === 'tap') return 'Tap';
  if (action === 'hold') return 'Hold';
  if (/^hold_\d+s$/.test(action)) {
    return `Hold ${action.slice(5)}`;
  }
  return action.charAt(0).toUpperCase() + action.slice(1);
}

function isBleTrigger(trig?: AutomationTrigger | null): boolean {
  return Boolean(
    trig &&
      (trig.source === 'ble' ||
        trig.type === 'ble_button' ||
        trig.type === 'ble_key')
  );
}

/**
 * Evaluates a live `/ws` message during Trigger Learn mode and returns an
 * auto-populated `AutomationTrigger` on the first real CAN trigger or BLE button event.
 */
export function matchWsMessageToLearnedTrigger(
  msg: DeviceWsMessage,
  mode: TriggerLearnMode,
  catalog?: Catalog | null,
  existingTrigger?: AutomationTrigger | null
): LearnedTriggerMatch | null {
  if (!msg || typeof msg !== 'object') return null;

  // 1. Live BLE Button Event
  if ((mode === 'ble' || mode === 'any') && msg.type === 'ble_event') {
    const rawAction = String((msg as any).action || '').trim().toLowerCase();
    if (rawAction === 'release' || rawAction === 'up') {
      return null;
    }

    const capturedButton = String(
      (msg as any).combo || (msg as any).button || (msg as any).button_name || ''
    )
      .trim()
      .toLowerCase();
    if (!capturedButton) return null;

    const normalizedAction = normalizeLearnedBleAction(rawAction);
    const deviceAddr = String((msg as any).address || (msg as any).device_address || '').trim();
    const friendlyButton = formatBleButtonFriendlyName(capturedButton);
    const friendlyAction = formatBleActionLabel(normalizedAction);
    const isMultiAllowed =
      normalizedAction === 'press' || normalizedAction === 'tap' || normalizedAction === 'any';

    const baseId =
      existingTrigger?.id || `trig_ble_${Date.now().toString(36).slice(-4)}`;
    // Only reuse BLE-specific fields when re-learning an existing BLE trigger.
    // Re-learning a CAN trigger as BLE must not keep stale CAN fields.
    const existingIsBle = isBleTrigger(existingTrigger);
    const learned: AutomationTrigger = {
      id: baseId,
      ...(existingTrigger?._clientId ? { _clientId: existingTrigger._clientId } : {}),
      type: 'ble_button',
      source: 'ble',
      ble_button: capturedButton,
      ble_action: normalizedAction,
      ble_device: deviceAddr || (existingIsBle ? existingTrigger?.ble_device || '' : ''),
      click_count: isMultiAllowed ? (existingIsBle ? existingTrigger?.click_count || 1 : 1) : 1,
      name: `${friendlyButton} (${friendlyAction})`,
    };

    const devSuffix = (msg as any).device_name
      ? ` from ${(msg as any).device_name}`
      : deviceAddr
      ? ` (${deviceAddr})`
      : '';

    return {
      kind: 'ble',
      trigger: learned,
      summary: `BLE ${friendlyButton} (${friendlyAction})${devSuffix}`,
    };
  }

  // 2. Live CAN Entity State Transition
  if ((mode === 'can' || mode === 'any') && msg.type === 'state') {
    const rawEntity = String((msg as any).entity || '').trim();
    const rawState = String((msg as any).state || '').trim();
    if (!rawEntity || !catalog?.commands?.length) return null;
    if (isIdleOrReleaseState(rawState)) return null;

    const entityLower = rawEntity.toLowerCase();
    const cmd = catalog.commands.find(
      c =>
        c.id.toLowerCase() === entityLower ||
        (c.entity_id && c.entity_id.toLowerCase() === entityLower)
    );
    if (!cmd || !isLearnableCanCommand(cmd)) return null;

    const hasOptions = Array.isArray(cmd.options) && cmd.options.length > 0;
    const matchedOpt = hasOptions ? findMatchingCommandOption(cmd, rawState) : undefined;
    if (hasOptions && !matchedOpt) {
      // Avoid capturing unknown/non-catalog transitional labels when options exist
      return null;
    }

    const generated = commandToTrigger(cmd, matchedOpt);
    // Re-learning a BLE multi-click trigger as CAN must not require a triple CAN press.
    const clickCount =
      !isBleTrigger(existingTrigger) && existingTrigger?.click_count && existingTrigger.click_count > 1
        ? existingTrigger.click_count
        : 1;
    const cmdDisplayName = cmd.ha_metadata?.name || cmd.name || cmd.id;
    const stateLabel = matchedOpt?.label || rawState;

    const learned: AutomationTrigger = {
      ...generated,
      id: existingTrigger?.id || generated.id,
      ...(existingTrigger?._clientId ? { _clientId: existingTrigger._clientId } : {}),
      click_count: clickCount,
      name: formatDefaultTriggerName(cmdDisplayName, matchedOpt?.label, clickCount),
      ...(matchedOpt ? { option_label: matchedOpt.label } : {}),
    };

    return {
      kind: 'can',
      trigger: learned,
      summary: `${cmdDisplayName}${stateLabel ? ` · ${stateLabel}` : ''}`,
    };
  }

  return null;
}
