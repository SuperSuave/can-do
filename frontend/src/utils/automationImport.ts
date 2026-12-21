import { AutomationRule, AutomationTrigger, AutomationCondition, AutomationAction } from '../types/automation';
import { Catalog } from '../types/catalog';
import { DEFAULT_CATALOG } from '../data/defaultCatalog';
import { formatCanId, formatHexByte, compileToByteMap, decompileAutomationRule } from './automationConverters';

export const sanitizeImportedTrigger = (t: any): AutomationTrigger => {
  if (!t || typeof t !== 'object') return t;
  const clone = { ...t };
  if (clone.can_id !== undefined && clone.can_id !== null) {
    clone.can_id = formatCanId(clone.can_id);
  }
  // Only CAN-style byte triggers store a hex byte in `value` / `evaluate.value`.
  const trigType = typeof clone.type === 'string' ? clone.type.toLowerCase() : '';
  const usesHexByteValue =
    clone.source === 'can' ||
    clone.source === 'preset' ||
    !trigType ||
    trigType === 'can' ||
    trigType === 'can_rx' ||
    trigType === 'byte_transition';
  if (usesHexByteValue && clone.value !== undefined && clone.value !== null) {
    clone.value = formatHexByte(clone.value) || clone.value;
  }
  if (clone.evaluate && typeof clone.evaluate === 'object') {
    clone.evaluate = {
      ...clone.evaluate,
      ...(usesHexByteValue && clone.evaluate.value !== undefined && clone.evaluate.value !== null
        ? { value: formatHexByte(clone.evaluate.value) || clone.evaluate.value }
        : {}),
      ...(clone.evaluate.mask !== undefined && clone.evaluate.mask !== null
        ? {
            mask:
              typeof clone.evaluate.mask === 'object'
                ? compileToByteMap(clone.evaluate.mask)
                : formatHexByte(clone.evaluate.mask) || clone.evaluate.mask
          }
        : {})
    };
  }
  if (clone.from !== undefined && clone.from !== null) {
    clone.from = formatHexByte(clone.from) || clone.from;
  }
  if (clone.to !== undefined && clone.to !== null) {
    clone.to = formatHexByte(clone.to) || clone.to;
  }
  if (clone.mask !== undefined && clone.mask !== null) {
    clone.mask = typeof clone.mask === 'object' ? compileToByteMap(clone.mask) : (formatHexByte(clone.mask) || clone.mask);
  }
  if (clone.match && typeof clone.match === 'object') {
    clone.match = compileToByteMap(clone.match);
  }
  if (clone.to_payload && typeof clone.to_payload === 'object') {
    clone.to_payload = compileToByteMap(clone.to_payload);
  }
  return clone;
};

export const sanitizeImportedCondition = (c: any): AutomationCondition => {
  if (!c || typeof c !== 'object') return c;
  const clone = { ...c };
  if (clone.can_id !== undefined && clone.can_id !== null) {
    clone.can_id = formatCanId(clone.can_id);
  }
  // Only CAN/byte conditions use hex byte values. Voltage, time, Wi-Fi/AP and
  // BLE conditions store numbers, times, MACs, or SSIDs in other fields.
  const condType = typeof clone.type === 'string' ? clone.type.toLowerCase() : '';
  const usesHexByteValue =
    !condType ||
    condType === 'can' ||
    condType === 'can_state' ||
    condType === 'byte' ||
    condType === 'byte_value';
  if (usesHexByteValue && clone.value !== undefined && clone.value !== null) {
    clone.value = formatHexByte(clone.value) || clone.value;
  }
  if (clone.mask !== undefined && clone.mask !== null) {
    clone.mask = typeof clone.mask === 'object' ? compileToByteMap(clone.mask) : (formatHexByte(clone.mask) || clone.mask);
  }
  if (clone.match && typeof clone.match === 'object') {
    clone.match = compileToByteMap(clone.match);
  }
  if (clone.evaluate && typeof clone.evaluate === 'object') {
    clone.evaluate = {
      ...clone.evaluate,
      value: usesHexByteValue && clone.evaluate.value !== undefined
        ? (formatHexByte(clone.evaluate.value) || clone.evaluate.value)
        : clone.evaluate.value,
      mask: clone.evaluate.mask !== undefined ? (typeof clone.evaluate.mask === 'object' ? compileToByteMap(clone.evaluate.mask) : (formatHexByte(clone.evaluate.mask) || clone.evaluate.mask)) : clone.evaluate.mask
    };
  }
  if (Array.isArray(clone.conditions)) {
    clone.conditions = clone.conditions.map(sanitizeImportedCondition);
  }
  if (Array.isArray(clone.and)) {
    clone.and = clone.and.map(sanitizeImportedCondition);
  }
  if (Array.isArray(clone.or)) {
    clone.or = clone.or.map(sanitizeImportedCondition);
  }
  if (Array.isArray(clone.not)) {
    clone.not = clone.not.map(sanitizeImportedCondition);
  } else if (clone.not && typeof clone.not === 'object') {
    clone.not = sanitizeImportedCondition(clone.not);
  }
  return clone;
};

export const sanitizeImportedAction = (a: any): AutomationAction => {
  if (!a || typeof a !== 'object') return a;
  const clone = { ...a };
  if (clone.can_id !== undefined && clone.can_id !== null) {
    clone.can_id = formatCanId(clone.can_id);
  }
  if (clone.payload !== undefined && clone.payload !== null) {
    const c = compileToByteMap(clone.payload);
    if (Object.keys(c).length > 0) clone.payload = c;
  }
  if (Array.isArray(clone.steps)) {
    clone.steps = clone.steps.map((s: any) => {
      if (!s || typeof s !== 'object') return s;
      const sClone = { ...s };
      if (sClone.can_id !== undefined && sClone.can_id !== null) {
        sClone.can_id = formatCanId(sClone.can_id);
      }
      if (sClone.payload !== undefined && sClone.payload !== null) {
        const sc = compileToByteMap(sClone.payload);
        if (Object.keys(sc).length > 0) sClone.payload = sc;
      }
      return sClone;
    });
  }
  if (Array.isArray(clone.choices)) {
    clone.choices = clone.choices.map((ch: any) => ({
      ...ch,
      conditions: Array.isArray(ch.conditions) ? ch.conditions.map(sanitizeImportedCondition) : [],
      sequence: Array.isArray(ch.sequence) ? ch.sequence.map(sanitizeImportedAction) : []
    }));
  }
  if (Array.isArray(clone.default)) {
    clone.default = clone.default.map(sanitizeImportedAction);
  }
  if (Array.isArray(clone.conditions)) {
    clone.conditions = clone.conditions.map(sanitizeImportedCondition);
  }
  if (clone.condition && typeof clone.condition === 'object') {
    clone.condition = sanitizeImportedCondition(clone.condition);
  }
  if (Array.isArray(clone.if)) {
    clone.if = clone.if.map(sanitizeImportedCondition);
  } else if (clone.if && typeof clone.if === 'object') {
    clone.if = sanitizeImportedCondition(clone.if);
  }
  if (Array.isArray(clone.then)) {
    clone.then = clone.then.map(sanitizeImportedAction);
  }
  if (Array.isArray(clone.else)) {
    clone.else = clone.else.map(sanitizeImportedAction);
  }
  if (Array.isArray(clone.sequence)) {
    clone.sequence = clone.sequence.map(sanitizeImportedAction);
  }
  return clone;
};

export const normalizeImportedRule = (
  rawRule: any,
  idx: number,
  catalog: Catalog = DEFAULT_CATALOG
): AutomationRule => {
  const rawTriggerWindowMs = rawRule.trigger_window_ms;
  const parsedTriggerWindowMs =
    rawTriggerWindowMs !== undefined &&
    rawTriggerWindowMs !== null &&
    rawTriggerWindowMs !== '' &&
    Number.isFinite(Number(rawTriggerWindowMs))
      ? Math.max(500, Math.min(60000, Math.round(Number(rawTriggerWindowMs))))
      : undefined;
  const sanitized: AutomationRule = {
    id:
      typeof rawRule.id === 'string' && rawRule.id.trim()
        ? rawRule.id.trim()
        : `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${idx}`,
    name:
      typeof rawRule.name === 'string' && rawRule.name.trim()
        ? rawRule.name.trim()
        : `Imported Automation #${idx + 1}`,
    enabled: rawRule.enabled !== undefined ? Boolean(rawRule.enabled) : true,
    ha_expose: rawRule.ha_expose !== undefined ? Boolean(rawRule.ha_expose) : true,
    ...(rawRule.hold_beep ? { hold_beep: true } : {}),
    ha_icon: typeof rawRule.ha_icon === 'string' ? rawRule.ha_icon : 'mdi:car-cog',
    exec_mode: rawRule.exec_mode || 'one_shot',
    trigger_mode: rawRule.trigger_mode || 'any',
    cooldown_ms: Number(rawRule.cooldown_ms) || 0,
    timeout_reset_ms: Number(rawRule.timeout_reset_ms) || 0,
    ...(parsedTriggerWindowMs !== undefined ? { trigger_window_ms: parsedTriggerWindowMs } : {}),
    ...(typeof rawRule.category === 'string' && rawRule.category.trim() ? { category: rawRule.category.trim() } : {}),
    ...(typeof rawRule.description === 'string' && rawRule.description.trim() ? { description: rawRule.description.trim() } : {}),
    triggers: Array.isArray(rawRule.triggers) ? rawRule.triggers.map(sanitizeImportedTrigger) : [],
    conditions: Array.isArray(rawRule.conditions) ? rawRule.conditions.map(sanitizeImportedCondition) : [],
    actions: Array.isArray(rawRule.actions) ? rawRule.actions.map(sanitizeImportedAction) : [],
    off_actions: Array.isArray(rawRule.off_actions) ? rawRule.off_actions.map(sanitizeImportedAction) : undefined
  };
  return decompileAutomationRule(sanitized, catalog);
};
