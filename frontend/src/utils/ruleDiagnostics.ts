import { AutomationCondition, AutomationRule } from '../types/automation';
import { Catalog, Command } from '../types/catalog';
import { resolveCatalogCommandForCondition } from './automationConverters';
import { normalizeGeofenceRadiusM } from './geofence';
import {
  evaluateConditionState,
  LiveBleItem,
  LiveWifiStatus,
} from '../components/automation/liveEvaluator';

export interface RuleDiagnosticConditionPayload {
  type?: string;
  passed?: boolean;
  can_id?: string;
  bus?: number;
  byte_index?: number;
  byte_name?: string;
  byte_mask?: string;
  op?: string;
  target_val?: string;
  frame_seen?: boolean;
  current_byte?: string;
  current_masked?: string;
  start_time?: string;
  end_time?: string;
  weekdays_mask?: number;
  target_voltage?: number;
  current_voltage?: number;
  phone_location_available?: boolean;
  distance_m?: number;
  inside?: boolean;
  lat?: number;
  lon?: number;
  radius_m?: number;
  device_property?: string;
  target_string?: string;
  target_bool?: boolean;
  target_rssi?: number;
  beacon_uuid?: string;
  ble_device?: string;
  ble_button?: string;
  ble_action?: string;
  conditions?: RuleDiagnosticConditionPayload[];
}

export interface RuleDiagnosticPayload {
  id: string;
  name?: string;
  enabled?: boolean;
  last_exec_ms?: number;
  last_exec_age_ms?: number | null;
  last_exec_sec_ago?: number;
  all_conditions_passed?: boolean;
  conditions?: RuleDiagnosticConditionPayload[];
}

export interface AutomationDiagnosticsResponse {
  automations_enabled?: boolean;
  rules?: RuleDiagnosticPayload[];
}

export interface RuleDiagnosticRecord {
  fetchedAtMs: number;
  lastExecMs?: number;
  lastExecAgeMs: number | null;
  allConditionsPassed?: boolean;
  conditions: RuleDiagnosticConditionPayload[];
}

export interface InlineConditionChip {
  key: string;
  label: string;
  actualDetail?: string;
  status: 'pass' | 'fail' | 'unknown';
  tooltip: string;
}

export interface LiveConditionEvalContext {
  entityStates?: Map<string, string>;
  liveFrames?: Map<string, { data: string }>;
  liveWifiStatus?: LiveWifiStatus | null;
  liveBleMap?: Map<string, LiveBleItem>;
  deviceTimezone?: string;
}

/**
 * Formats an age in milliseconds into a compact relative label ("Just now", "12s ago", "4m ago", "2h ago").
 */
export function formatLastRanCompact(ageMs?: number | null): string | null {
  if (ageMs === null || ageMs === undefined || !Number.isFinite(ageMs) || ageMs < 0) {
    return null;
  }
  const sec = Math.floor(ageMs / 1000);
  if (sec < 5) return 'Just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/**
 * Resolves the freshest last-run age in ms from `/api/automations/diagnostics`
 * (`last_exec_age_ms` or fallback `last_exec_sec_ago`) and session WS fire timestamps.
 */
export function resolveEffectiveLastRunAgeMs(
  diag: RuleDiagnosticRecord | undefined,
  sessionLastFiredAtMs: number | undefined,
  nowMs: number = Date.now()
): number | null {
  const candidates: number[] = [];

  if (typeof sessionLastFiredAtMs === 'number' && Number.isFinite(sessionLastFiredAtMs)) {
    candidates.push(Math.max(0, nowMs - sessionLastFiredAtMs));
  }

  if (diag && diag.lastExecAgeMs !== null && diag.lastExecAgeMs >= 0) {
    const elapsedSinceFetch = Math.max(0, nowMs - diag.fetchedAtMs);
    candidates.push(diag.lastExecAgeMs + elapsedSinceFetch);
  }

  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

/**
 * Normalizes raw diagnostics API response into a map keyed by rule ID.
 */
export function parseDiagnosticsResponse(
  payload: AutomationDiagnosticsResponse | null | undefined,
  fetchedAtMs: number = Date.now()
): Record<string, RuleDiagnosticRecord> {
  const out: Record<string, RuleDiagnosticRecord> = {};
  if (!payload || !Array.isArray(payload.rules)) return out;

  for (const r of payload.rules) {
    if (!r || !r.id) continue;
    let ageMs: number | null = null;
    if (typeof r.last_exec_age_ms === 'number' && Number.isFinite(r.last_exec_age_ms) && r.last_exec_age_ms >= 0) {
      ageMs = r.last_exec_age_ms;
    } else if (typeof r.last_exec_sec_ago === 'number' && Number.isFinite(r.last_exec_sec_ago) && r.last_exec_sec_ago >= 0) {
      ageMs = r.last_exec_sec_ago * 1000;
    }
    out[r.id] = {
      fetchedAtMs,
      lastExecMs: typeof r.last_exec_ms === 'number' && Number.isFinite(r.last_exec_ms) && r.last_exec_ms > 0 ? r.last_exec_ms : undefined,
      lastExecAgeMs: ageMs,
      allConditionsPassed: typeof r.all_conditions_passed === 'boolean' ? r.all_conditions_passed : undefined,
      conditions: Array.isArray(r.conditions) ? r.conditions : [],
    };
  }
  return out;
}

function shortenEntityTitle(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return 'CAN';
  // Keep compact labels like "Gear Position" -> "Gear", "Vehicle Speed" -> "Speed"
  const compact = clean
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\b(Position|Status|State|Selector|Switch|Indicator)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return compact || clean;
}

function decodeActualOptionFromByte(
  cmd: Command | undefined,
  diagCond: RuleDiagnosticConditionPayload | undefined
): string | undefined {
  if (!cmd?.options?.length || !diagCond?.current_byte) return undefined;
  const curByte = parseInt(diagCond.current_byte, 16);
  if (Number.isNaN(curByte)) return undefined;
  const targetByteKey = diagCond.byte_name || (diagCond.byte_index !== undefined ? `D${diagCond.byte_index + 1}` : undefined);

  for (const opt of cmd.options) {
    const matchObj = opt.match;
    if (matchObj && typeof matchObj === 'object' && targetByteKey && matchObj[targetByteKey]) {
      const targetVal = parseInt(String(matchObj[targetByteKey]), 16);
      const rawMask = typeof opt.mask === 'string'
        ? opt.mask
        : opt.mask && typeof opt.mask === 'object'
        ? (opt.mask as Record<string, string>)[targetByteKey]
        : diagCond.byte_mask || '0xFF';
      const maskVal = parseInt(rawMask || '0xFF', 16) || 0xFF;
      if (!Number.isNaN(targetVal) && (curByte & maskVal) === (targetVal & maskVal)) {
        return opt.label;
      }
    } else if (opt.value) {
      const targetVal = parseInt(opt.value, 16);
      const maskVal = parseInt(typeof opt.mask === 'string' ? opt.mask : (diagCond.byte_mask || '0xFF'), 16) || 0xFF;
      if (!Number.isNaN(targetVal) && (curByte & maskVal) === (targetVal & maskVal)) {
        return opt.label;
      }
    }
  }
  return undefined;
}

function formatSingleConditionChip(
  cond: AutomationCondition,
  idx: number,
  diagCond: RuleDiagnosticConditionPayload | undefined,
  catalog: Catalog | undefined,
  liveContext?: LiveConditionEvalContext
): InlineConditionChip {
  // Determine pass/fail/unknown status: firmware diagnostics is authoritative when present
  let status: 'pass' | 'fail' | 'unknown' = 'unknown';
  let fallbackReason = '';

  if (diagCond && typeof diagCond.passed === 'boolean') {
    status = diagCond.passed ? 'pass' : 'fail';
  } else if (liveContext) {
    const evalRes = evaluateConditionState(
      cond,
      liveContext.liveFrames,
      liveContext.entityStates,
      undefined,
      catalog,
      liveContext.liveWifiStatus,
      liveContext.liveBleMap,
      liveContext.deviceTimezone
    );
    status = evalRes.state === 'valid' ? 'pass' : evalRes.state === 'invalid' ? 'fail' : 'unknown';
    fallbackReason = evalRes.reason || '';
  }

  const key = cond.id || `cond_${idx}`;

  // Group condition (AND / OR / NOT)
  const isGroup =
    cond.logic === 'and' ||
    cond.logic === 'or' ||
    cond.logic === 'not' ||
    cond.type === 'and_group' ||
    cond.type === 'or_group' ||
    cond.type === 'not_group';
  if (isGroup) {
    const logic = (
      cond.logic ||
      (cond.type === 'and_group' ? 'and' : cond.type === 'or_group' ? 'or' : 'not')
    ).toUpperCase();
    const childCount = (cond.conditions || []).length;
    const label = `${logic} (${childCount})`;
    return {
      key,
      label,
      status,
      tooltip: fallbackReason || `${label} group ${status === 'pass' ? 'passed' : status === 'fail' ? 'failed' : 'pending'}`,
    };
  }

  // Time window condition
  if (cond.type === 'time_condition' || cond.type === 'time') {
    const windowStr =
      cond.start_time && cond.end_time ? `${cond.start_time}–${cond.end_time}` : 'Time Window';
    return {
      key,
      label: 'Time Window',
      actualDetail: status === 'fail' && cond.start_time && cond.end_time ? windowStr : undefined,
      status,
      tooltip: fallbackReason || `Time Window (${windowStr})`,
    };
  }

  // Phone location condition
  if (cond.type === 'location' || (cond.type as string) === 'phone_location') {
    const radius = normalizeGeofenceRadiusM(cond.radius_m);
    const wantInside = cond.target_bool !== false;
    const dist = typeof diagCond?.distance_m === 'number' && Number.isFinite(diagCond.distance_m) ? diagCond.distance_m : undefined;
    const label = `Phone Location (${wantInside ? 'inside' : 'outside'} ${radius} m)`;
    return {
      key,
      label,
      actualDetail: status === 'fail' && dist !== undefined ? `${Math.round(dist)} m away` : undefined,
      status,
      tooltip: fallbackReason || `${label}${dist !== undefined ? ` (actual: ${Math.round(dist)} m away)` : ''}`,
    };
  }

  // Voltage condition
  if (cond.type === 'voltage' || (cond.type as string) === 'vbat') {
    const dir = cond.voltage_dir === 'below' || cond.operator === 'less' || cond.operator === 'less_than' ? '<' : '≥';
    const targetV = cond.voltage_val || cond.value || (diagCond?.target_voltage !== undefined ? String(diagCond.target_voltage) : '12.4');
    const curV =
      typeof diagCond?.current_voltage === 'number' && Number.isFinite(diagCond.current_voltage)
        ? `${diagCond.current_voltage.toFixed(1)}V`
        : liveContext?.entityStates?.get('cond_aux_12v_battery') || liveContext?.entityStates?.get('vbat');
    return {
      key,
      label: `12V ${dir} ${targetV}V`,
      actualDetail: status === 'fail' && curV ? curV : undefined,
      status,
      tooltip: fallbackReason || `12V Battery ${dir} ${targetV}V${curV ? ` (actual: ${curV})` : ''}`,
    };
  }

  // Wi-Fi / device state condition
  if (cond.type === 'device_state' || cond.type === 'wifi' || cond.type === 'wifi_condition') {
    const prop = cond.device_property || 'wifi_ssid';
    const label =
      prop === 'wifi_ssid'
        ? `Wi-Fi: ${cond.target_string || 'SSID'}`
        : prop === 'wifi_connected'
        ? `Wi-Fi: ${cond.target_bool === false ? 'Off' : 'On'}`
        : `Wi-Fi`;
    const actual =
      status === 'fail' && liveContext?.liveWifiStatus
        ? liveContext.liveWifiStatus.sta_connected
          ? liveContext.liveWifiStatus.sta_ssid || 'Connected'
          : 'Offline'
        : undefined;
    return {
      key,
      label,
      actualDetail: actual,
      status,
      tooltip: fallbackReason || `${label}${actual ? ` (${actual})` : ''}`,
    };
  }

  // BLE Presence / Beacon / Button condition
  if (
    cond.type === 'ble_presence' ||
    cond.type === 'ble_beacon' ||
    cond.type === 'beacon' ||
    cond.type === 'ble_device' ||
    cond.type === 'ble_button' ||
    cond.type === 'ble_key' ||
    cond.type === 'ble'
  ) {
    const expected =
      cond.type === 'ble_button' || cond.type === 'ble_key' || cond.type === 'ble'
        ? cond.ble_button || 'Button'
        : cond.device_property === 'away' || cond.device_property === 'disconnected' || cond.target_bool === false
        ? 'Away'
        : 'Near';
    return {
      key,
      label: `BLE: ${expected}`,
      actualDetail: status === 'fail' ? (expected === 'Near' ? 'Away' : expected === 'Away' ? 'Near' : undefined) : undefined,
      status,
      tooltip: fallbackReason || `BLE ${cond.beacon_uuid || cond.ble_device || 'Device'}: ${expected}`,
    };
  }

  // Triggered-by condition
  if (cond.type === 'triggered_by' || cond.type === 'trigger' || cond.trigger_id !== undefined) {
    return {
      key,
      label: cond.trigger_id ? `Trig: ${cond.trigger_id}` : 'Trigger Match',
      status,
      tooltip: fallbackReason || `Triggered by ${cond.trigger_id || 'any'}`,
    };
  }

  // CAN / Catalog entity condition
  const resolved = catalog ? resolveCatalogCommandForCondition(cond, catalog) : {};
  const cmd = resolved.command;
  const entityName = shortenEntityTitle(
    cmd?.ha_metadata?.name || cmd?.name || cond.source_command_name || cond.can_id || 'CAN'
  );
  const negated = cond.invert || cond.operator === 'not_equal' || cond.operator === '!=' ? '!' : '';
  const expectedVal =
    cond.selected_options && cond.selected_options.length > 0
      ? cond.selected_options.join('/')
      : cond.option_label ||
        resolved.matchedOption?.label ||
        (cond.value ? `${cond.byte || 'D1'}=${cond.value}` : diagCond?.target_val || '');

  const label = expectedVal ? `${entityName}: ${negated}${expectedVal}` : entityName;

  // Derive live actual state when failing so users immediately see e.g. `Gear: Park ✕ (Drive)`
  let actualDetail: string | undefined;
  if (status === 'fail') {
    const entKey = (cmd?.id || cond.source_command_id || '').toLowerCase();
    const liveEntState = entKey ? liveContext?.entityStates?.get(entKey) : undefined;
    if (liveEntState) {
      actualDetail = liveEntState;
    } else if (diagCond?.frame_seen === false) {
      actualDetail = 'No frame';
    } else {
      const decodedOpt = decodeActualOptionFromByte(cmd, diagCond);
      actualDetail = decodedOpt || diagCond?.current_byte || undefined;
    }
  }

  return {
    key,
    label,
    actualDetail,
    status,
    tooltip:
      fallbackReason ||
      `${label}${actualDetail ? ` (actual: ${actualDetail})` : ''}`,
  };
}

/**
 * Builds compact inline condition pass/fail chips for an automation rule card.
 */
export function buildConditionDiagnosticChips(
  rule: AutomationRule,
  diag: RuleDiagnosticRecord | undefined,
  catalog: Catalog | undefined,
  liveContext?: LiveConditionEvalContext
): InlineConditionChip[] {
  const conditions = rule.conditions || [];
  if (conditions.length === 0) return [];

  return conditions.map((cond, idx) =>
    formatSingleConditionChip(cond, idx, diag?.conditions?.[idx], catalog, liveContext)
  );
}
