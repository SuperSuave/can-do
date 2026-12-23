import React, { useState, useContext, useId } from 'react';
import {
  Check,
  HelpCircle,
  ArrowUp,
  ArrowDown,
  Copy,
  ClipboardCopy,
  Trash2,
  ChevronDown,
  ChevronUp,
  Radio,
  Clock,
  Wifi,
  Signal,
  Bluetooth,
  CheckSquare,
  Sliders,
  Plus,
  ClipboardPaste,
  GripVertical,
  X,
  MapPin,
  AlertTriangle
} from 'lucide-react';
import { AutomationCondition, AutomationTrigger } from '../../types/automation';
import { Catalog, CommandOption } from '../../types/catalog';
import { CanTopologyConfig } from '../../types/settings';
import { getAutomationReadAvailability } from '../../utils/busTopology';
import { getBrowserGeolocation } from '../../utils/geofence';
import {
  resolveCatalogCommandForCondition,
  resolveCatalogCommandForTrigger,
  applyOptionToCondition,
  applyOptionsToCondition,
  regenerateConditionIds,
  compileToByteMap
} from '../../utils/automationConverters';
import { formatConditionSummary } from '../../utils/ruleSummaries';
import {
  arrayMove,
  getActiveScopedDrag,
  setActiveScopedDrag
} from '../../utils/automationClipboard';
import type { NodeDragConfig } from './TriggerNodeEditor';
import { DraftNumberInput } from '../DraftNumberInput';
import {
  groupOptionsIntoGridRows,
  OptionGridGroup,
  LiveWifiStatus,
  LiveBleItem,
  evaluateConditionState,
  isOptionCurrentlyValid
} from './liveEvaluator';
import { DayOfWeekPicker } from './DayOfWeekPicker';
import { BleButtonComboPicker } from '../BleButtonComboPicker';
import { BleDeviceSelect, BleBeaconSelect, BleActionSelect, PaakPhoneSelect } from '../BleSelects';
import { SustainedDurationInput } from './SustainedDurationInput';
import { AutomationClipboardContext } from './AutomationClipboardContext';
import { NumericRangeNodeEditor } from './NumericRangeNodeEditor';

export interface ConditionNodeEditorProps {
  key?: React.Key;
  cond: AutomationCondition;
  index: number;
  depth?: number;
  availableTriggers?: AutomationTrigger[];
  catalog?: Catalog;
  liveFrames?: Map<string, { data: string }>;
  entityStates?: Map<string, string>;
  lastFiredTriggerId?: string;
  liveWifiStatus?: LiveWifiStatus | null;
  liveBleMap?: Map<string, LiveBleItem>;
  deviceTimezone?: string;
  onUpdate: (updated: AutomationCondition) => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  isFirst?: boolean;
  isLast?: boolean;
  onOpenAddConditionDialog?: (onAdd: (cond: AutomationCondition) => void) => void;
  dragConfig?: NodeDragConfig;
  canTopology?: CanTopologyConfig;
  onNavigateToSettings?: () => void;
}

export interface ConditionListEditorProps {
  conditions: AutomationCondition[];
  depth?: number;
  label?: string;
  emptyText?: string;
  availableTriggers?: AutomationTrigger[];
  catalog?: Catalog;
  liveFrames?: Map<string, { data: string }>;
  entityStates?: Map<string, string>;
  lastFiredTriggerId?: string;
  liveWifiStatus?: LiveWifiStatus | null;
  liveBleMap?: Map<string, LiveBleItem>;
  deviceTimezone?: string;
  onUpdate: (conditions: AutomationCondition[]) => void;
  onOpenAddConditionDialog?: (onAdd: (cond: AutomationCondition) => void) => void;
  canTopology?: CanTopologyConfig;
  onNavigateToSettings?: () => void;
}

export function ConditionNodeEditor({
  cond,
  index,
  depth = 0,
  availableTriggers,
  catalog,
  liveFrames,
  entityStates,
  lastFiredTriggerId,
  liveWifiStatus,
  liveBleMap,
  deviceTimezone,
  onUpdate,
  onDelete,
  onDuplicate,
  onMoveUp,
  onMoveDown,
  isFirst,
  isLast,
  onOpenAddConditionDialog,
  dragConfig,
  canTopology,
  onNavigateToSettings
}: ConditionNodeEditorProps) {
  const { copyToClipboard } = useContext(AutomationClipboardContext);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [dragArmed, setDragArmed] = useState(false);
  const [multiSelectMode, setMultiSelectMode] = useState<boolean>(() => {
    return !!(cond.selected_options && cond.selected_options.length > 1) ||
           !!(cond.match && Object.keys(cond.match).length > 1);
  });
  const isGroup =
    cond.logic === 'and' ||
    cond.logic === 'or' ||
    cond.logic === 'not' ||
    cond.type === 'and_group' ||
    cond.type === 'or_group' ||
    cond.type === 'not_group';
  const groupLogic =
    cond.logic ||
    (cond.type === 'and_group' ? 'and' : cond.type === 'or_group' ? 'or' : cond.type === 'not_group' ? 'not' : 'and');

  const [collapsed, setCollapsed] = useState(false);

  const dragClass = dragConfig?.isDragging
    ? 'opacity-50 ring-1 ring-accent/50'
    : dragConfig?.isDragOver
    ? 'ring-2 ring-accent border-accent bg-accent-soft/15'
    : '';

  const cardDragProps = dragConfig
    ? {
        draggable: dragArmed,
        onDragStart: (e: React.DragEvent) => {
          if (!dragArmed) {
            e.preventDefault();
            return;
          }
          dragConfig.onDragStart(e);
        },
        onDragOver: dragConfig.onDragOver,
        onDrop: (e: React.DragEvent) => {
          setDragArmed(false);
          dragConfig.onDrop(e);
        },
        onDragEnd: () => {
          setDragArmed(false);
          dragConfig.onDragEnd();
        },
        onPointerUp: () => setDragArmed(false)
      }
    : {};

  const dragHandle = dragConfig ? (
    <span
      onPointerDown={e => {
        e.stopPropagation();
        setDragArmed(true);
      }}
      onPointerUp={() => setDragArmed(false)}
      className="cursor-grab active:cursor-grabbing text-muted hover:text-foreground p-0.5 shrink-0 touch-none"
      title="Drag to reorder"
      aria-label="Drag condition to reorder"
    >
      <GripVertical className="w-3.5 h-3.5" />
    </span>
  ) : null;

  // Evaluate current condition state against live telemetry
  const evalResult = evaluateConditionState(cond, liveFrames, entityStates, lastFiredTriggerId, catalog, liveWifiStatus, liveBleMap, deviceTimezone);

  const validityBadge = (
    <div
      className={`inline-flex items-center justify-center w-5 h-5 rounded-full border transition shrink-0 ${
        evalResult.state === 'valid'
          ? 'bg-success-soft text-success border-success/60 shadow-sm'
          : evalResult.state === 'invalid'
          ? 'bg-danger-soft text-danger border-danger/60 shadow-sm'
          : 'bg-surface-tertiary text-muted border-border'
      }`}
      title={evalResult.reason || `Status: ${evalResult.state.toUpperCase()}`}
    >
      {evalResult.state === 'valid' && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
      {evalResult.state === 'invalid' && <X className="w-3.5 h-3.5 stroke-[2.5]" />}
      {evalResult.state === 'unknown' && <HelpCircle className="w-3.5 h-3.5" />}
    </div>
  );

  const condDisplayName = cond.source_command_name || cond.option_label || cond.type || 'Condition';

  const actionButtons = (
    <div className="flex items-center gap-1 shrink-0 flex-wrap">
      {validityBadge}
      {onMoveUp && (
        <button
          type="button"
          onClick={onMoveUp}
          disabled={isFirst}
          className="p-1 text-muted hover:text-foreground disabled:opacity-30 disabled:hover:text-muted transition shrink-0"
          title="Move up"
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
      )}
      {onMoveDown && (
        <button
          type="button"
          onClick={onMoveDown}
          disabled={isLast}
          className="p-1 text-muted hover:text-foreground disabled:opacity-30 disabled:hover:text-muted transition shrink-0"
          title="Move down"
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
      )}
      {onDuplicate && (
        <button
          type="button"
          onClick={onDuplicate}
          className="p-1 text-muted hover:text-accent transition shrink-0"
          title="Duplicate condition"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={() => copyToClipboard('condition', cond, condDisplayName)}
        className="p-1 text-muted hover:text-accent transition shrink-0"
        title="Copy condition to clipboard"
      >
        <ClipboardCopy className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onDelete}
        className="p-1 text-muted hover:text-danger transition shrink-0"
        title="Delete condition"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  if (isGroup) {
    const borderCls =
      groupLogic === 'and'
        ? 'border-violet/40 bg-violet-soft/50'
        : groupLogic === 'or'
        ? 'border-accent/40 bg-accent-soft/40'
        : 'border-danger/40 bg-danger-soft/40';
    const tagCls =
      groupLogic === 'and'
        ? 'bg-violet-soft-hover text-violet-soft-foreground border-violet/40'
        : groupLogic === 'or'
        ? 'bg-accent-soft text-accent-soft-foreground border-accent/40'
        : 'bg-danger-soft text-danger-soft-foreground border-danger/40';

    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl border ${borderCls} space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className={`px-2 py-0.5 rounded font-bold uppercase tracking-wider text-[11px] border ${tagCls} shrink-0`}>
              {groupLogic} Group {depth > 0 && `(L${depth + 1})`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0">
            <select
              value={groupLogic}
              onChange={e => onUpdate({ ...cond, logic: e.target.value as any })}
              className="bg-surface-secondary border border-border rounded px-2 py-0.5 text-foreground text-[11px]"
            >
              <option value="and">AND Logic</option>
              <option value="or">OR Logic</option>
              <option value="not">NOT Logic</option>
            </select>
            {actionButtons}
          </div>
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        )}

        {!collapsed && (
          <div className="space-y-2">
          <div className="pl-1.5 sm:pl-2 border-l border-separator min-w-0">
            <ConditionListEditor
              conditions={cond.conditions || []}
              depth={depth + 1}
              availableTriggers={availableTriggers}
              catalog={catalog}
              liveFrames={liveFrames}
              entityStates={entityStates}
              lastFiredTriggerId={lastFiredTriggerId}
              liveWifiStatus={liveWifiStatus}
              liveBleMap={liveBleMap}
              deviceTimezone={deviceTimezone}
              emptyText="Empty group. Add conditions below."
              onUpdate={updatedSubs => onUpdate({ ...cond, conditions: updatedSubs })}
              onOpenAddConditionDialog={onOpenAddConditionDialog}
              canTopology={canTopology}
              onNavigateToSettings={onNavigateToSettings}
            />
          </div>
          <SustainedDurationInput
            forSec={cond.for_sec}
            forMs={cond.for_ms}
            onChange={next => onUpdate({ ...cond, ...next })}
          />
          </div>
        )}
      </div>
    );
  }

  // Triggered by condition
  if (cond.type === 'triggered_by' || cond.type === 'trigger' || cond.trigger_id !== undefined) {
    const matchedTrig = (availableTriggers || []).find(t => t.id === cond.trigger_id);
    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl bg-surface-secondary border border-warning/40 space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className="w-5 h-5 rounded-full bg-warning-soft text-warning-soft-foreground font-bold text-[11px] flex items-center justify-center border border-warning/40 shrink-0">
              C{index + 1}
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <Radio className="w-3.5 h-3.5 text-warning shrink-0" />
              <span className="font-semibold text-foreground truncate">Triggered By</span>
            </div>
          </div>
          <div className="shrink-0 ml-auto sm:ml-0">
            {actionButtons}
          </div>
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        )}

        {!collapsed && (
          <>
            <div className="font-mono text-[11px]">
              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">Select Trigger</label>
                <select
                  value={cond.trigger_id || ''}
                  onChange={e => onUpdate({ ...cond, type: 'triggered_by', trigger_id: e.target.value })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1.5 text-warning font-mono text-xs focus:outline-none focus:border-warning"
                >
                  <option value="">-- Choose Rule Trigger --</option>
                  {(availableTriggers || []).map((t, tIdx) => {
                    const { command: tCmd, matchedOption: tOpt } = catalog ? resolveCatalogCommandForTrigger(t, catalog) : {};
                    let fallbackName = tCmd?.ha_metadata?.name || tCmd?.name || t.source_command_name || t.can_id || `Trigger ${tIdx + 1}`;
                    if (tOpt && !fallbackName.toLowerCase().includes(tOpt.label.toLowerCase())) {
                      fallbackName += ` - ${tOpt.label}`;
                    }
                    const displayLabel = `Trigger ${tIdx + 1}: ${t.name?.trim() || fallbackName}`;
                    return (
                      <option key={t.id || tIdx} value={t.id}>
                        {displayLabel}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
            {matchedTrig && (
              <div className="text-[11px] text-muted font-sans flex items-center gap-1.5 pt-0.5 min-w-0 flex-wrap">
                <span className="text-muted">Source:</span>
                <span className="text-foreground font-semibold">
                  {matchedTrig.name?.trim() || matchedTrig.source_command_name || matchedTrig.can_id}
                </span>
                {matchedTrig.option_label && !(matchedTrig.name || '').toLowerCase().includes(matchedTrig.option_label.toLowerCase()) && (
                  <span className="px-1.5 py-0.2 rounded bg-surface-tertiary text-foreground border border-border text-[11px]">
                    {matchedTrig.option_label}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // Time window condition
  if (cond.type === 'time_condition' || cond.type === 'time') {
    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl bg-surface-secondary border border-accent/40 space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className="w-5 h-5 rounded-full bg-accent-soft text-accent-soft-foreground font-bold text-[11px] flex items-center justify-center border border-accent/40 shrink-0">
              C{index + 1}
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="font-semibold text-foreground truncate">Time Window</span>
            </div>
          </div>
          <div className="shrink-0 ml-auto sm:ml-0">
            {actionButtons}
          </div>
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        )}

        {!collapsed && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">Start Time (24h)</label>
                <input
                  type="time"
                  value={cond.start_time || ''}
                  onChange={e => onUpdate({ ...cond, start_time: e.target.value })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1 text-accent font-mono text-xs focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">End Time (24h)</label>
                <input
                  type="time"
                  value={cond.end_time || ''}
                  onChange={e => onUpdate({ ...cond, end_time: e.target.value })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1 text-accent font-mono text-xs focus:outline-none focus:border-accent"
                />
              </div>
            </div>

            <DayOfWeekPicker
              selectedDays={cond.days}
              onChange={days => onUpdate({ ...cond, days })}
            />
          </>
        )}
      </div>
    );
  }

  // Phone Location condition
  if (cond.type === 'location') {
    const radius = Number.isFinite(Number(cond.radius_m)) ? Number(cond.radius_m) : 150;
    const latVal = Number.isFinite(Number(cond.lat)) ? Number(cond.lat) : 0;
    const lonVal = Number.isFinite(Number(cond.lon)) ? Number(cond.lon) : 0;
    const wantInside = cond.target_bool !== false;
    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl bg-surface-secondary border border-success/40 space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className="w-5 h-5 rounded-full bg-accent-soft text-accent-soft-foreground font-bold text-[11px] flex items-center justify-center border border-accent/40 shrink-0">
              C{index + 1}
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <MapPin className="w-3.5 h-3.5 text-success shrink-0" />
              <span className="font-semibold text-foreground truncate">Phone location area</span>
            </div>
          </div>
          <div className="shrink-0 ml-auto sm:ml-0">
            {actionButtons}
          </div>
        </div>

        {collapsed ? (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
            <div>
              <label className="block text-[11px] font-sans text-muted mb-1">Position</label>
              <select
                value={wantInside ? 'inside' : 'outside'}
                onChange={e => onUpdate({ ...cond, target_bool: e.target.value === 'inside' })}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-sans"
              >
                <option value="inside">Inside area</option>
                <option value="outside">Outside area</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-sans text-muted mb-1">Radius (m)</label>
              <DraftNumberInput
                integer
                min={10}
                max={100000}
                fallback={150}
                value={radius}
                onCommit={val => onUpdate({ ...cond, radius_m: val })}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-sans text-muted mb-1">Latitude</label>
              <DraftNumberInput
                step="any"
                min={-90}
                max={90}
                fallback={0}
                value={latVal}
                onCommit={val => onUpdate({ ...cond, lat: val })}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-sans text-muted mb-1">Longitude</label>
              <DraftNumberInput
                step="any"
                min={-180}
                max={180}
                fallback={0}
                value={lonVal}
                onCommit={val => onUpdate({ ...cond, lon: val })}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-mono"
              />
            </div>
            <div className="col-span-2 sm:col-span-4">
              <button
                type="button"
                onClick={() => {
                  void getBrowserGeolocation().then(coords => {
                    if (coords) onUpdate({ ...cond, lat: coords.lat, lon: coords.lon });
                  });
                }}
                className="inline-flex items-center gap-1 text-[11px] font-sans font-semibold text-success hover:underline"
              >
                <MapPin className="w-3 h-3" />
                Use my current location
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ESP32 Wi-Fi / AP Mode condition
  if (cond.type === 'device_state' || cond.type === 'wifi' || cond.type === 'wifi_condition') {
    const prop = cond.device_property || 'wifi_ssid';
    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl bg-surface-secondary border border-accent/40 space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className="w-5 h-5 rounded-full bg-accent-soft text-accent-soft-foreground font-bold text-[11px] flex items-center justify-center border border-accent/40 shrink-0">
              C{index + 1}
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <Wifi className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="font-semibold text-foreground truncate">Device Wi-Fi / hotspot mode</span>
            </div>
          </div>
          <div className="shrink-0 ml-auto sm:ml-0">
            {actionButtons}
          </div>
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        )}

        {!collapsed && (
          <div className="space-y-2 pt-2 border-t border-separator">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">Check</label>
                <select
                  value={prop}
                  onChange={e => onUpdate({ ...cond, device_property: e.target.value })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-sans"
                >
                  <option value="wifi_ssid">Wi-Fi network name</option>
                  <option value="wifi_connected">Wi-Fi connection status</option>
                  <option value="wifi_rssi">Wi-Fi signal strength</option>
                  <option value="wifi_mode">Wi-Fi mode (hotspot / network / both)</option>
                  <option value="ap_client_connected">Hotspot client connected</option>
                  <option value="ap_client_rssi">Hotspot client signal strength</option>
                </select>
              </div>

              {prop === 'wifi_ssid' && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-sans text-muted">Network name</label>
                    {liveWifiStatus?.sta_connected && (
                      <button
                        type="button"
                        onClick={() => onUpdate({ ...cond, target_string: liveWifiStatus.sta_ssid })}
                        className="text-[11px] text-accent hover:underline font-mono flex items-center gap-0.5 cursor-pointer"
                        title="Use the current network name"
                      >
                        📍 Use '{liveWifiStatus.sta_ssid}'
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <select
                      value={cond.operator || 'equal'}
                      onChange={e => onUpdate({ ...cond, operator: e.target.value })}
                      className="bg-surface-tertiary border border-border rounded px-1.5 py-1 text-foreground font-mono w-24 shrink-0"
                    >
                      <option value="equal">== (Is)</option>
                      <option value="not_equal">!= (Not)</option>
                    </select>
                    <input
                      type="text"
                      value={cond.target_string || ''}
                      onChange={e => onUpdate({ ...cond, target_string: e.target.value })}
                      placeholder="e.g. Home_WiFi"
                      className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
                    />
                  </div>
                </div>
              )}

              {prop === 'wifi_connected' && (
                <div>
                  <label className="block text-[11px] font-sans text-muted mb-1">Expected status</label>
                  <select
                    value={cond.target_bool !== false ? 'true' : 'false'}
                    onChange={e => onUpdate({ ...cond, target_bool: e.target.value === 'true' })}
                    className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
                  >
                    <option value="true">Connected to a Wi-Fi Network</option>
                    <option value="false">Disconnected (No Network)</option>
                  </select>
                </div>
              )}

              {prop === 'wifi_rssi' && (
                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-sans text-muted mb-1">Network name (optional)</label>
                    <input
                      type="text"
                      value={cond.target_string || ''}
                      onChange={e => onUpdate({ ...cond, target_string: e.target.value })}
                      placeholder="e.g. Home_WiFi (blank = any connected network)"
                      className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[11px] font-sans text-muted">Signal strength threshold</label>
                      {liveWifiStatus?.sta_connected && (
                        <button
                          type="button"
                          onClick={() => onUpdate({ ...cond, target_rssi: liveWifiStatus.sta_rssi })}
                          className="text-[11px] text-accent hover:underline font-mono flex items-center gap-0.5 cursor-pointer"
                          title="Use the current Wi-Fi signal"
                        >
                          📍 Use {liveWifiStatus.sta_rssi} dBm
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <select
                        value={cond.operator || 'greater_than'}
                        onChange={e => onUpdate({ ...cond, operator: e.target.value })}
                        className="bg-surface-tertiary border border-border rounded px-1.5 py-1 text-foreground font-mono w-28 shrink-0"
                      >
                        <option value="greater_than">&gt; (Stronger than)</option>
                        <option value="less_than">&lt; (Weaker than)</option>
                      </select>
                      <DraftNumberInput
                        integer
                        min={-120}
                        max={0}
                        fallback={-65}
                        value={cond.target_rssi ?? -65}
                        onCommit={val => onUpdate({ ...cond, target_rssi: val })}
                        className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-mono font-bold text-center"
                      />
                      <span className="text-[11px] text-muted shrink-0">dBm</span>
                    </div>
                  </div>
                </div>
              )}

              {prop === 'wifi_mode' && (
                <div>
                  <label className="block text-[11px] font-sans text-muted mb-1">Expected mode</label>
                  <select
                    value={cond.target_string || 'ap'}
                    onChange={e => onUpdate({ ...cond, target_string: e.target.value })}
                    className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
                  >
                    <option value="ap">Hotspot mode (standalone Wi-Fi)</option>
                    <option value="sta">Connected to a Wi-Fi network</option>
                    <option value="both">Hotspot and Wi-Fi network both active</option>
                  </select>
                </div>
              )}

              {prop === 'ap_client_connected' && (
                <div>
                  <label className="block text-[11px] font-sans text-muted mb-1">Client address (MAC, optional)</label>
                  <input
                    type="text"
                    value={cond.target_string || ''}
                    onChange={e => onUpdate({ ...cond, target_string: e.target.value })}
                    placeholder="e.g. AA:BB:CC:DD:EE:FF (blank = any client)"
                    className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-mono"
                  />
                </div>
              )}

              {prop === 'ap_client_rssi' && (
                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-sans text-muted mb-1">Client address (MAC) filter</label>
                    <input
                      type="text"
                      value={cond.target_string || ''}
                      onChange={e => onUpdate({ ...cond, target_string: e.target.value })}
                      placeholder="e.g. AA:BB:CC:DD:EE:FF (or blank for closest)"
                      className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-sans text-muted mb-1">Distance threshold</label>
                    <div className="flex items-center gap-1">
                      <select
                        value={cond.operator || 'greater_than'}
                        onChange={e => onUpdate({ ...cond, operator: e.target.value })}
                        className="bg-surface-tertiary border border-border rounded px-1.5 py-1 text-foreground font-mono w-28 shrink-0"
                      >
                        <option value="greater_than">&gt; (Closer than)</option>
                        <option value="less_than">&lt; (Further than)</option>
                      </select>
                      <DraftNumberInput
                        integer
                        min={-120}
                        max={0}
                        fallback={-65}
                        value={cond.target_rssi ?? -65}
                        onCommit={val => onUpdate({ ...cond, target_rssi: val })}
                        className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-mono font-bold text-center"
                      />
                      <span className="text-[11px] text-muted shrink-0">dBm</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Optional RSSI Filter for wifi_connected or wifi_ssid */}
            {(prop === 'wifi_connected' || prop === 'wifi_ssid') && (
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-separator font-mono text-[11px] flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-sans text-muted">Signal filter (optional):</span>
                  <DraftNumberInput
                    integer
                    min={-120}
                    max={0}
                    fallback={0}
                    value={cond.target_rssi ?? 0}
                    onCommit={val => onUpdate({ ...cond, target_rssi: val })}
                    placeholder="0 = ignore, e.g. -65"
                    className="w-20 bg-surface-tertiary border border-border rounded px-2 py-0.5 text-accent font-mono font-bold text-center text-[11px]"
                  />
                  <span className="text-[11px] text-muted font-mono">dBm</span>
                  <span className="text-[11px] text-muted font-sans hidden sm:inline">(0 = check connection only)</span>
                </div>
                {liveWifiStatus?.sta_connected && (
                  <button
                    type="button"
                    onClick={() => onUpdate({ ...cond, target_rssi: liveWifiStatus.sta_rssi })}
                    className="px-2 py-0.5 rounded bg-accent-soft hover:bg-accent/20 text-accent-soft-foreground border border-accent/30 text-[11px] font-bold transition flex items-center gap-1 cursor-pointer"
                    title="Use the current Wi-Fi signal"
                  >
                    📍 Use current ({liveWifiStatus.sta_rssi} dBm)
                  </button>
                )}
              </div>
            )}

            {/* Live Station Telemetry Bar */}
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-separator font-mono text-[11px] flex-wrap">
              <div className="flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5 text-accent shrink-0" />
                <span className="text-[11px] font-sans text-muted">Live Wi-Fi status:</span>
                {liveWifiStatus?.sta_connected ? (
                  <span className="px-1.5 py-0.5 rounded bg-accent-soft text-accent-soft-foreground border border-accent/30 font-bold flex items-center gap-1 text-[11px]">
                    <Signal className="w-3 h-3 text-accent animate-pulse" />
                    {liveWifiStatus.sta_rssi} dBm ({liveWifiStatus.sta_ssid})
                  </span>
                ) : (
                  <span className="text-muted text-[11px]">Disconnected</span>
                )}
              </div>
              {liveWifiStatus?.sta_connected && prop === 'wifi_rssi' && (
                <button
                  type="button"
                  onClick={() => onUpdate({ ...cond, target_rssi: liveWifiStatus.sta_rssi })}
                  className="px-2 py-0.5 rounded bg-accent-soft hover:bg-accent/20 text-accent-soft-foreground border border-accent/30 text-[11px] font-bold transition flex items-center gap-1 cursor-pointer"
                  title="Use the current Wi-Fi signal as the threshold"
                >
                  📍 Use current ({liveWifiStatus.sta_rssi} dBm)
                </button>
              )}
            </div>
            <SustainedDurationInput
              forSec={cond.for_sec}
              forMs={cond.for_ms}
              onChange={next => onUpdate({ ...cond, ...next })}
            />
          </div>
        )}
      </div>
    );
  }

  // Bluetooth Presence / Proximity condition (PaaK Phone, Phone Beacon, or Paired Device)
  if (
    cond.type === 'paak' ||
    cond.type === 'ble_paak' ||
    cond.type === 'ble_presence' ||
    cond.type === 'ble_beacon' ||
    cond.type === 'beacon' ||
    cond.type === 'ble_device'
  ) {
    const isPaakMode = cond.type === 'paak' || cond.type === 'ble_paak';
    const isDeviceMode = !isPaakMode && (cond.type === 'ble_device' || cond.device_property === 'connected' || cond.device_property === 'disconnected' || (cond.device_property === 'rssi' && !cond.beacon_uuid));
    const currentMode = isPaakMode ? 'paak_phone' : isDeviceMode ? 'paired_device' : 'phone_beacon';

    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl bg-surface-secondary border border-violet/40 space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className="w-5 h-5 rounded-full bg-violet-soft text-violet-soft-foreground font-bold text-[11px] flex items-center justify-center border border-violet/40 shrink-0">
              C{index + 1}
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <Bluetooth className="w-3.5 h-3.5 text-violet-soft-foreground shrink-0" />
              <span className="font-semibold text-foreground truncate">
                {isPaakMode ? 'Phone auto lock and unlock' : 'Bluetooth presence'}
              </span>
            </div>
          </div>
          <div className="shrink-0 ml-auto sm:ml-0">
            {actionButtons}
          </div>
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        )}

        {!collapsed && (
          <div className="space-y-2 pt-2 border-t border-separator">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px] items-end">
              <div className="flex flex-col justify-end">
                <label className="block text-[11px] font-sans text-muted mb-1">Check Target</label>
                <select
                  value={currentMode}
                  onChange={e => {
                    const newMode = e.target.value;
                    if (newMode === 'paak_phone') {
                      onUpdate({
                        ...cond,
                        type: 'paak',
                        device_property: cond.target_bool === false ? 'away' : 'near',
                        beacon_uuid: '',
                        ble_device: '',
                        target_string: '',
                        target_bool: cond.target_bool !== false,
                        target_rssi: 0
                      });
                    } else if (newMode === 'phone_beacon') {
                      onUpdate({
                        ...cond,
                        type: 'ble_presence',
                        device_property: 'beacon_present',
                        target_bool: cond.target_bool !== false
                      });
                    } else {
                      onUpdate({
                        ...cond,
                        type: 'ble_presence',
                        device_property: 'connected',
                        beacon_uuid: '',
                        target_bool: cond.target_bool !== false
                      });
                    }
                  }}
                  className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-violet-soft-foreground font-sans box-border"
                >
                  <option value="paak_phone">Phone auto lock and unlock</option>
                  <option value="phone_beacon">Phone beacon or key fob</option>
                  <option value="paired_device">Paired Bluetooth device</option>
                </select>
              </div>

              <div className="flex flex-col justify-end">
                <label className="block text-[11px] font-sans text-muted mb-1">Expected State</label>
                {currentMode === 'paak_phone' ? (
                  <select
                    value={cond.target_bool !== false && cond.device_property !== 'away' && cond.device_property !== 'paak_away' ? 'true' : 'false'}
                    onChange={e => {
                      const isTrue = e.target.value === 'true';
                      onUpdate({
                        ...cond,
                        type: 'paak',
                        target_bool: isTrue,
                        device_property: isTrue ? 'near' : 'away'
                      });
                    }}
                    className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-foreground box-border"
                  >
                    <option value="true">
                      {cond.ble_device ? 'Phone is near the car' : 'Any phone is near'}
                    </option>
                    <option value="false">
                      {cond.ble_device ? 'Phone is away' : 'All phones are away'}
                    </option>
                  </select>
                ) : currentMode === 'phone_beacon' ? (
                  <select
                    value={cond.target_bool !== false && cond.device_property !== 'away' ? 'true' : 'false'}
                    onChange={e => {
                      const isTrue = e.target.value === 'true';
                      onUpdate({
                        ...cond,
                        target_bool: isTrue,
                        device_property: isTrue ? 'present' : 'away'
                      });
                    }}
                    className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-foreground box-border"
                  >
                    <option value="true">Beacon is near the car</option>
                    <option value="false">Beacon is away</option>
                  </select>
                ) : (
                  <select
                    value={cond.target_bool !== false && cond.device_property !== 'away' && cond.device_property !== 'disconnected' ? 'true' : 'false'}
                    onChange={e => {
                      const isTrue = e.target.value === 'true';
                      onUpdate({
                        ...cond,
                        target_bool: isTrue,
                        device_property: isTrue ? 'connected' : 'disconnected'
                      });
                    }}
                    className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-foreground box-border"
                  >
                    <option value="true">Device is connected</option>
                    <option value="false">Device is disconnected</option>
                  </select>
                )}
              </div>

              <div className="flex flex-col justify-end">
                {currentMode === 'paak_phone' ? (
                  <PaakPhoneSelect
                    value={cond.ble_device || ''}
                    onChange={val => {
                      onUpdate({ ...cond, ble_device: val, target_string: val });
                    }}
                    label="Phone filter"
                  />
                ) : currentMode === 'phone_beacon' ? (
                  <BleBeaconSelect
                    value={cond.beacon_uuid || cond.ble_device || cond.target_string || ''}
                    onChange={val => {
                      onUpdate({ ...cond, beacon_uuid: val, ble_device: val, target_string: val });
                    }}
                    label="Beacon or phone filter"
                  />
                ) : (
                  <BleDeviceSelect
                    value={cond.ble_device || cond.target_string || ''}
                    onChange={val => {
                      onUpdate({ ...cond, ble_device: val, target_string: val });
                    }}
                    label="Device address filter"
                  />
                )}
              </div>
            </div>

            {/* Optional RSSI threshold */}
            {(() => {
              const targetKey = (isPaakMode ? (cond.ble_device || '') : (cond.beacon_uuid || cond.ble_device || cond.target_string || '')).toLowerCase().trim();
              let matchedBle: LiveBleItem | undefined;
              if (liveBleMap) {
                if (targetKey) {
                  for (const [k, v] of liveBleMap.entries()) {
                    if (isPaakMode && !v.is_paak) continue;
                    if (
                      k.toLowerCase() === targetKey ||
                      (v.phone_id && v.phone_id.toLowerCase() === targetKey) ||
                      (v.mac && v.mac.toLowerCase() === targetKey) ||
                      (v.uuid && v.uuid.toLowerCase() === targetKey) ||
                      (v.name && v.name.toLowerCase() === targetKey)
                    ) {
                      matchedBle = v;
                      break;
                    }
                  }
                } else {
                  for (const v of liveBleMap.values()) {
                    if (isPaakMode && !v.is_paak) continue;
                    if (v.is_present || v.connected) {
                      matchedBle = v;
                      break;
                    }
                  }
                }
              }
              const liveRssi = matchedBle?.rssi;

              return (
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-separator font-mono text-[11px] flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-sans text-muted">Minimum signal:</span>
                    <DraftNumberInput
                      integer
                      min={-120}
                      max={0}
                      fallback={0}
                      value={cond.target_rssi ?? 0}
                      onCommit={val => onUpdate({ ...cond, target_rssi: val })}
                      placeholder="0 = ignore, -70 = in car"
                      className="w-20 bg-surface-tertiary border border-border rounded px-2 py-0.5 text-violet-soft-foreground font-mono font-bold text-center text-[11px]"
                    />
                    <span className="text-[11px] text-muted font-mono">dBm</span>
                    {cond.target_bool === false || cond.device_property === 'away' ? (
                      <span className="text-[11px] text-warning font-sans hidden sm:inline">(Not used when checking away)</span>
                    ) : liveRssi !== undefined && liveRssi !== 0 ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-soft text-violet-soft-foreground border border-violet/30 text-[11px] font-bold">
                        <Signal className="w-3 h-3 animate-pulse" />
                        Live: {liveRssi} dBm
                      </span>
                    ) : (
                      <span className="text-[11px] text-muted font-sans hidden sm:inline">(0 = check presence only)</span>
                    )}
                  </div>
                  {liveRssi !== undefined && liveRssi !== 0 && (
                    <button
                      type="button"
                      onClick={() => onUpdate({ ...cond, target_rssi: liveRssi })}
                      className="px-2 py-0.5 rounded bg-violet-soft hover:bg-violet-soft-hover text-violet-soft-foreground border border-violet/30 text-[11px] font-bold transition flex items-center gap-1 cursor-pointer"
                      title="Use the current signal as the threshold"
                    >
                      📍 Use current ({liveRssi} dBm)
                    </button>
                  )}
                </div>
              );
            })()}
            <SustainedDurationInput
              forSec={cond.for_sec}
              forMs={cond.for_ms}
              onChange={next => onUpdate({ ...cond, ...next })}
            />
          </div>
        )}
      </div>
    );
  }

  // Bluetooth Button Pressed condition
  if (cond.type === 'ble_button' || cond.type === 'ble_key' || cond.type === 'ble') {
    const btn = cond.ble_button ?? cond.target_string ?? 'any';
    const act = cond.ble_action || 'press';
    return (
      <div
        {...cardDragProps}
        className={`p-2.5 sm:p-3 rounded-xl bg-surface-secondary border border-accent/40 space-y-2 text-xs transition min-w-0 overflow-hidden ${dragClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <span className="w-5 h-5 rounded-full bg-accent-soft text-accent-soft-foreground font-bold text-[11px] flex items-center justify-center border border-accent/40 shrink-0">
              C{index + 1}
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <Bluetooth className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="font-semibold text-foreground truncate">Bluetooth Button / Combo</span>
            </div>
          </div>
          <div className="shrink-0 ml-auto sm:ml-0">
            {actionButtons}
          </div>
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatConditionSummary(cond, catalog)}
          </div>
        )}

        {!collapsed && (
          <div className="space-y-2 pt-2 border-t border-separator">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px] items-end">
              <div className="flex flex-col justify-end">
                <BleButtonComboPicker
                  value={btn}
                  onChange={val => onUpdate({ ...cond, ble_button: val, target_string: val })}
                  label="Target Button / Combo Chord"
                />
              </div>
              <div className="flex flex-col justify-end">
                <BleActionSelect
                  value={act}
                  onChange={val => onUpdate({ ...cond, ble_action: val })}
                />
              </div>
              <div className="flex flex-col justify-end">
                <BleDeviceSelect
                  value={cond.ble_device || ''}
                  onChange={val => onUpdate({ ...cond, ble_device: val })}
                  label="Device MAC Filter (Optional)"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }



  // Leaf CAN / Catalog condition
  const { command: catalogCmd, matchedOption } = catalog ? resolveCatalogCommandForCondition(cond, catalog) : {};
  const hasOptions = !!(catalogCmd?.options && catalogCmd.options.length > 0);
  const conditionName =
    catalogCmd?.ha_metadata?.name ||
    catalogCmd?.name ||
    cond.source_command_name ||
    (cond.can_id ? `CAN Condition ${cond.can_id}` : `Condition ${index + 1}`);

  const fallbackCondMatch = compileToByteMap(
    matchedOption?.match || matchedOption?.payload || catalogCmd?.match || catalogCmd?.payload
  );
  const optEval = typeof matchedOption?.evaluate === 'object' ? matchedOption.evaluate : (typeof catalogCmd?.evaluate === 'object' ? catalogCmd.evaluate : undefined);
  const dKey =
    cond.byte ??
    cond.evaluate?.byte ??
    (cond.match && Object.keys(cond.match).length > 0 ? Object.keys(cond.match)[0] : undefined) ??
    optEval?.byte ??
    matchedOption?.byte ??
    Object.keys(fallbackCondMatch)[0] ??
    '';
  const rawMaskVal = cond.mask ?? cond.evaluate?.mask ?? optEval?.mask ?? matchedOption?.mask ?? catalogCmd?.mask ?? '';
  const maskVal =
    typeof rawMaskVal === 'string'
      ? rawMaskVal
      : rawMaskVal && typeof rawMaskVal === 'object'
      ? dKey && (rawMaskVal as any)[dKey]
        ? (rawMaskVal as any)[dKey]
        : JSON.stringify(rawMaskVal)
      : '';
  const rawOpVal = cond.operator || cond.evaluate?.operator || optEval?.operator || matchedOption?.operator || (cond.invert ? 'not_equal' : 'equal');
  const opVal =
    rawOpVal === '==' || rawOpVal === 'equals'
      ? 'equal'
      : rawOpVal === '!=' || rawOpVal === 'not_equals'
      ? 'not_equal'
      : rawOpVal === '<'
      ? 'less_than'
      : rawOpVal === '<='
      ? 'less_than_or_equal'
      : rawOpVal === '>'
      ? 'greater_than'
      : rawOpVal === '>='
      ? 'greater_than_or_equal'
      : rawOpVal;
  const targetVal =
    cond.value ??
    cond.evaluate?.value ??
    (cond.match && dKey ? cond.match[dKey] : undefined) ??
    (optEval?.value !== undefined ? String(optEval.value) : undefined) ??
    matchedOption?.value ??
    (dKey && fallbackCondMatch[dKey] ? fallbackCondMatch[dKey] : '');
  const effectiveCondCanId =
    cond.can_id !== undefined
      ? cond.can_id
      : catalogCmd?.network?.state_can_id ||
        catalogCmd?.state_can_id ||
        catalogCmd?.network?.action_can_id ||
        catalogCmd?.action_can_id ||
        '';
  const effectiveCondBus = cond.bus ?? catalogCmd?.network?.bus ?? catalogCmd?.bus ?? 0;
  const activeCondOptionLabel = (cond.option_label || matchedOption?.label || '').toLowerCase().trim();
  const isRangeEntity = Boolean(
    catalogCmd?.type === 'param_range' ||
    catalogCmd?.type === 'linear_scale' ||
    cond.type === 'param_range' ||
    (!hasOptions && (
      (catalogCmd?.network?.min !== undefined && catalogCmd?.network?.max !== undefined) ||
      catalogCmd?.network?.factor !== undefined
    ))
  );

  const readAvailability = getAutomationReadAvailability(cond, catalog, canTopology);

  return (
    <div
      {...cardDragProps}
      className={`p-2.5 sm:p-3.5 rounded-xl bg-surface-secondary border space-y-2.5 text-xs transition shadow-sm min-w-0 overflow-hidden ${
        readAvailability && !readAvailability.available
          ? 'border-warning/60'
          : 'border-border hover:border-border-secondary'
      } ${dragClass}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
          {dragHandle}
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            className="text-muted hover:text-foreground transition p-0.5 shrink-0"
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <span className="w-5 h-5 rounded-full bg-accent-soft text-accent-soft-foreground font-bold text-[11px] flex items-center justify-center border border-accent/40 shrink-0">
            C{index + 1}
          </span>
          <span className="font-semibold text-foreground text-xs sm:text-sm tracking-tight truncate">{conditionName}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0">
          {(hasOptions || isRangeEntity) && !collapsed && (
            <>
              {hasOptions && catalogCmd.options && catalogCmd.options.length > 1 && (
                <button
                  type="button"
                  onClick={() => setMultiSelectMode(!multiSelectMode)}
                  className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${
                    multiSelectMode
                      ? 'bg-accent-soft text-accent-soft-foreground border-accent shadow-sm ring-1 ring-accent/40 font-semibold'
                      : 'bg-surface-tertiary text-foreground/85 hover:text-foreground border-border hover:bg-default-hover'
                  }`}
                  title="Toggle multi-state selection (e.g. check multiple doors simultaneously)"
                >
                  <CheckSquare className="w-3.5 h-3.5 text-accent" />
                  <span className="hidden xs:inline sm:inline">{multiSelectMode ? 'Multi-State' : 'Multi-Select'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${
                  showAdvanced
                    ? 'bg-accent-soft text-accent-soft-foreground border-accent/60 shadow'
                    : 'bg-surface-tertiary text-foreground/85 hover:text-foreground border-border hover:bg-default-hover'
                }`}
                title="Toggle configuration details"
              >
                <Sliders className="w-3.5 h-3.5 text-accent" />
                <span className="hidden xs:inline sm:inline">{showAdvanced ? 'Simple' : 'Details'}</span>
              </button>
            </>
          )}
          {actionButtons}
        </div>
      </div>

      {/* Non-destructive warning banner when a saved CAN condition's RX bus is unavailable */}
      {readAvailability && !readAvailability.available && (
        <div className="p-2.5 rounded-lg bg-warning-soft/50 border border-warning/45 text-warning-soft-foreground text-[11px] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
            <span className="leading-snug">
              <strong className="font-semibold">Unavailable with current wiring ({readAvailability.dimmedReason}):</strong>{' '}
              The condition is saved, but it cannot be checked until bus wiring is set up.
            </span>
          </div>
          {onNavigateToSettings && (
            <button
              type="button"
              onClick={onNavigateToSettings}
              className="px-2 py-1 rounded-md bg-warning/20 hover:bg-warning/30 border border-warning/45 text-[11px] font-semibold cursor-pointer transition shrink-0"
            >
              Bus wiring settings
            </button>
          )}
        </div>
      )}

      {collapsed && (
        <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
          {formatConditionSummary(cond, catalog)}
        </div>
      )}

      {!collapsed && (
        <>
          {/* Option Selector Big Pills in Smart Grid Rows */}
          {hasOptions && (
            <div className="space-y-1.5 pt-0.5">
              {groupOptionsIntoGridRows(catalogCmd.options).map((group, gIdx) => {
                const itemCount = group.items.length;
                const gridClass =
                  itemCount === 1
                    ? 'flex'
                    : itemCount === 2
                    ? 'grid grid-cols-2 gap-1.5'
                    : itemCount === 3
                    ? 'grid grid-cols-2 sm:grid-cols-3 gap-1.5'
                    : itemCount === 4
                    ? 'grid grid-cols-2 sm:grid-cols-4 gap-1.5'
                    : 'grid grid-cols-2 sm:grid-cols-3 gap-1.5';

                return (
                  <div key={group.key || gIdx} className={gridClass}>
                    {group.items.map(({ opt, origIndex }) => {
                      const isMulti = multiSelectMode;
                      const selectedList = cond.selected_options || (cond.option_label ? cond.option_label.split(',').map(s => s.trim()) : []);
                      const isSelected = isMulti
                        ? selectedList.some(l => l.toLowerCase() === opt.label.toLowerCase())
                        : activeCondOptionLabel
                        ? opt.label.toLowerCase().trim() === activeCondOptionLabel
                        : origIndex === 0;

                      const isLiveValid = isOptionCurrentlyValid(
                        opt,
                        cond.can_id || catalogCmd.network?.state_can_id || catalogCmd.state_can_id || catalogCmd.network?.action_can_id || catalogCmd.action_can_id,
                        liveFrames,
                        cond.source_command_id || catalogCmd.id,
                        entityStates
                      );

                      let pillStyle = 'bg-surface-tertiary text-foreground/85 hover:text-foreground hover:bg-default-hover border-border';
                      if (isSelected && isLiveValid) {
                        pillStyle = 'bg-accent-soft text-accent-soft-foreground border-success font-semibold shadow-sm ring-2 ring-success/60';
                      } else if (isSelected) {
                        pillStyle = 'bg-accent-soft text-accent-soft-foreground border-accent/70 font-semibold shadow-sm ring-1 ring-accent/35';
                      } else if (isLiveValid) {
                        pillStyle = 'bg-success-soft text-success-soft-foreground border-success/70 font-medium shadow-sm ring-1 ring-success/40';
                      }

                      return (
                        <button
                          key={opt.label || origIndex}
                          type="button"
                          onClick={() => {
                            if (isMulti) {
                              const already = selectedList.some(l => l.toLowerCase() === opt.label.toLowerCase());
                              let nextLabels: string[];
                              if (already) {
                                nextLabels = selectedList.filter(l => l.toLowerCase() !== opt.label.toLowerCase());
                              } else {
                                nextLabels = [...selectedList, opt.label];
                              }
                              const nextOpts = catalogCmd.options.filter(o => nextLabels.some(l => l.toLowerCase() === o.label.toLowerCase()));
                              const updated = applyOptionsToCondition(cond, catalogCmd, nextOpts);
                              onUpdate(updated);
                            } else {
                              const updated = applyOptionToCondition(cond, catalogCmd, opt);
                              onUpdate({ ...updated, selected_options: [opt.label] });
                            }
                          }}
                          className={`${
                            itemCount === 1 ? 'px-4 min-w-[90px]' : 'w-full px-2'
                          } py-1.5 rounded-lg text-xs font-medium transition flex items-center justify-center gap-1.5 border cursor-pointer text-center relative ${pillStyle}`}
                        >
                          {isMulti && (
                            <span className={`w-3.5 h-3.5 rounded flex items-center justify-center border text-[11px] shrink-0 ${
                              isSelected ? 'bg-accent border-accent text-accent-foreground font-bold' : 'border-border bg-surface-secondary text-transparent'
                            }`}>
                              ✓
                            </span>
                          )}
                          <span className="truncate">{opt.label}</span>
                          {isLiveValid && (
                            <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse shrink-0" title="Matches current live vehicle state" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {/* Numeric Range Comparator for param_range / continuous telemetry */}
          {isRangeEntity && (
            <NumericRangeNodeEditor
              item={cond}
              catalogCmd={catalogCmd}
              liveFrames={liveFrames}
              entityStates={entityStates}
              onUpdate={onUpdate}
            />
          )}

      {/* Advanced Details View */}
      {((!hasOptions && !isRangeEntity) || showAdvanced) && (
        <div className={`space-y-3 ${hasOptions || isRangeEntity ? 'pt-2.5 border-t border-separator' : ''}`}>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 font-mono text-[11px]">
            <div className="col-span-1">
              <label className="block text-[11px] font-sans text-muted">CAN ID</label>
              <input
                type="text"
                value={effectiveCondCanId}
                onChange={e => onUpdate({ ...cond, can_id: e.target.value })}
                placeholder="0x120"
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
              />
            </div>
            <div className="col-span-1">
              <label className="block text-[11px] font-sans text-muted">Bus</label>
              <select
                value={effectiveCondBus}
                onChange={e => onUpdate({ ...cond, bus: parseInt(e.target.value) || 0 })}
                className="w-full bg-surface-tertiary border border-border rounded px-1 py-1 text-foreground font-sans"
              >
                <option value={0}>Bus 0</option>
                <option value={1}>Bus 1</option>
              </select>
            </div>
            <div className="col-span-1">
              <label className="block text-[11px] font-sans text-muted">Byte</label>
              <input
                type="text"
                value={dKey}
                onChange={e => {
                  const val = e.target.value.toUpperCase();
                  onUpdate({
                    ...cond,
                    byte: val,
                    evaluate: { ...(cond.evaluate || { operator: opVal, value: targetVal }), byte: val }
                  });
                }}
                placeholder="D1"
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-bold text-center"
              />
            </div>
            <div className="col-span-1">
              <label className="block text-[11px] font-sans text-muted">Mask</label>
              <input
                type="text"
                value={maskVal}
                onChange={e => {
                  onUpdate({
                    ...cond,
                    mask: e.target.value,
                    evaluate: { ...(cond.evaluate || { byte: dKey, operator: opVal, value: targetVal }), mask: e.target.value }
                  });
                }}
                placeholder="0xFF"
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-warning font-bold text-center"
              />
            </div>
            <div className="col-span-1">
              <label className="block text-[11px] font-sans text-muted">Operator</label>
              <select
                value={opVal}
                onChange={e => {
                  onUpdate({
                    ...cond,
                    operator: e.target.value,
                    evaluate: { ...(cond.evaluate || { byte: dKey, mask: maskVal, value: targetVal }), operator: e.target.value }
                  });
                }}
                className="w-full bg-surface-tertiary border border-border rounded px-1 py-1 text-foreground font-sans"
              >
                <option value="equal">== (Equal)</option>
                <option value="not_equal">!= (Not Equal)</option>
                <option value="less_than">&lt; (Less Than)</option>
                <option value="less_than_or_equal">&lt;= (Less or Equal)</option>
                <option value="greater_than">&gt; (Greater Than)</option>
                <option value="greater_than_or_equal">&gt;= (Greater or Equal)</option>
              </select>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-[11px] font-sans text-muted">Target Value</label>
              <input
                type="text"
                value={targetVal}
                onChange={e => {
                  const val = e.target.value;
                  onUpdate({
                    ...cond,
                    value: val,
                    match: dKey ? { [dKey]: val } : cond.match,
                    evaluate: { ...(cond.evaluate || { byte: dKey, mask: maskVal, operator: opVal }), value: val }
                  });
                }}
                placeholder="0x01"
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-bold text-center"
              />
            </div>
          </div>
        </div>
      )}
      <SustainedDurationInput
        forSec={cond.for_sec}
        forMs={cond.for_ms}
        onChange={next => onUpdate({ ...cond, ...next })}
      />
        </>
      )}
    </div>
  );
}

export function ConditionListEditor({
  conditions,
  depth = 0,
  label,
  emptyText = 'No conditions set.',
  availableTriggers,
  catalog,
  liveFrames,
  entityStates,
  lastFiredTriggerId,
  liveWifiStatus,
  liveBleMap,
  deviceTimezone,
  onUpdate,
  onOpenAddConditionDialog,
  canTopology,
  onNavigateToSettings
}: ConditionListEditorProps) {
  const { clipboard, pasteFromClipboard } = useContext(AutomationClipboardContext);
  const listId = useId();
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const handlePasteCondition = async () => {
    const pasted = await pasteFromClipboard('condition');
    if (pasted) {
      onUpdate([...conditions, pasted]);
    }
  };

  const addDefaultCondition = () => {
    const next = [...conditions];
    next.push({
      id: `cond_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      logic: 'leaf',
      can_id: '',
      bus: 0,
      byte: '',
      mask: '',
      operator: 'equal',
      value: ''
    });
    onUpdate(next);
  };

  return (
    <div className="space-y-2 min-w-0">
      {label && (
        <div className="flex items-center justify-between gap-2 min-w-0">
          <span className="text-accent font-bold text-[11px] uppercase tracking-wider truncate">
            {label} ({conditions.length})
          </span>
        </div>
      )}

      {conditions.length === 0 ? (
        <div className="p-3 rounded-xl bg-surface-secondary/60 border border-dashed border-border text-center text-xs text-muted italic">
          {emptyText}
        </div>
      ) : (
        <div className="space-y-2 min-w-0">
                  {conditions.map((c, idx) => {
                    const stableKey = c._clientId || (c._clientId = `cond_client_${idx}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`);
                    return (
                      <ConditionNodeEditor
                        key={stableKey}
                        cond={c}
                        index={idx}
                        depth={depth}
                        availableTriggers={availableTriggers}
                        catalog={catalog}
                        liveFrames={liveFrames}
                        entityStates={entityStates}
                        lastFiredTriggerId={lastFiredTriggerId}
                        liveWifiStatus={liveWifiStatus}
                        liveBleMap={liveBleMap}
                        deviceTimezone={deviceTimezone}
                        canTopology={canTopology}
                        onNavigateToSettings={onNavigateToSettings}
                        onUpdate={updated => {
                          const next = [...conditions];
                          next[idx] = { ...updated, _clientId: stableKey };
                          onUpdate(next);
                        }}
                        onDelete={() => {
                          const next = conditions.filter((_, i) => i !== idx);
                          onUpdate(next);
                        }}
                        onDuplicate={() => {
                          const dup = regenerateConditionIds(c);
                          const next = [...conditions];
                          next.splice(idx + 1, 0, dup);
                          onUpdate(next);
                        }}
                        onMoveUp={idx > 0 ? () => {
                          onUpdate(arrayMove(conditions, idx, idx - 1));
                        } : undefined}
                        onMoveDown={idx < conditions.length - 1 ? () => {
                          onUpdate(arrayMove(conditions, idx, idx + 1));
                        } : undefined}
                        isFirst={idx === 0}
                        isLast={idx === conditions.length - 1}
                        onOpenAddConditionDialog={onOpenAddConditionDialog}
                        dragConfig={
                          conditions.length > 1
                            ? {
                                onDragStart: e => {
                                  e.stopPropagation();
                                  e.dataTransfer.effectAllowed = 'move';
                                  e.dataTransfer.setData('text/plain', `${listId}:${idx}`);
                                  setActiveScopedDrag({ listId, index: idx });
                                  setDragIdx(idx);
                                },
                                onDragOver: e => {
                                  const active = getActiveScopedDrag();
                                  if (active?.listId !== listId) return;
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.dataTransfer.dropEffect = 'move';
                                  if (dragOverIdx !== idx) {
                                    setDragOverIdx(idx);
                                  }
                                },
                                onDrop: e => {
                                  const active = getActiveScopedDrag();
                                  if (active?.listId !== listId) return;
                                  e.preventDefault();
                                  e.stopPropagation();
                                  if (active.index !== idx) {
                                    onUpdate(arrayMove(conditions, active.index, idx));
                                  }
                                  setActiveScopedDrag(null);
                                  setDragIdx(null);
                                  setDragOverIdx(null);
                                },
                                onDragEnd: () => {
                                  setActiveScopedDrag(null);
                                  setDragIdx(null);
                                  setDragOverIdx(null);
                                },
                                isDragging: dragIdx === idx,
                                isDragOver: dragOverIdx === idx && dragIdx !== idx
                              }
                            : undefined
                        }
                      />
                    );
                  })}
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap mt-2">
        <button
          type="button"
          onClick={() => {
            if (onOpenAddConditionDialog) {
              onOpenAddConditionDialog(newCond => onUpdate([...conditions, newCond]));
            } else {
              addDefaultCondition();
            }
          }}
          className="ha-section-add-btn accent-cond"
        >
          <Plus className="w-4 h-4" />
          <span>Add Condition</span>
        </button>

        {clipboard?.type === 'condition' && (
          <button
            type="button"
            onClick={() => {
              void handlePasteCondition();
            }}
            className="ha-section-paste-btn bg-accent-soft hover:bg-accent/20 text-accent-soft-foreground border border-accent/40"
            title={`Paste copied condition "${clipboard.label}"`}
          >
            <ClipboardPaste className="w-3.5 h-3.5 text-accent" />
            <span>Paste Condition ({clipboard.label})</span>
          </button>
        )}

        {clipboard?.type === 'trigger' && (
          <button
            type="button"
            onClick={() => {
              void handlePasteCondition();
            }}
            className="ha-section-paste-btn bg-warning-soft hover:bg-warning/20 text-warning-soft-foreground border border-warning/40"
            title={`Convert & paste copied trigger "${clipboard.label}" as condition`}
          >
            <ClipboardPaste className="w-3.5 h-3.5 text-warning" />
            <span>Paste as Condition ({clipboard.label})</span>
          </button>
        )}
      </div>
    </div>
  );
}