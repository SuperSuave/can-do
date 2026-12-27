import React, { useState, useContext } from 'react';
import {
  ArrowUp,
  ArrowDown,
  Copy,
  ClipboardCopy,
  Trash2,
  ChevronDown,
  ChevronUp,
  Clock,
  Bluetooth,
  Signal,
  Wifi,
  Radio,
  Sliders,
  GripVertical,
  MapPin,
  AlertTriangle,
  Shield
} from 'lucide-react';
import { AutomationTrigger, AutomationAction, AutomationCondition } from '../../types/automation';
import { Catalog, CommandOption } from '../../types/catalog';
import { CanTopologyConfig } from '../../types/settings';
import { getAutomationReadAvailability } from '../../utils/busTopology';
import { getBrowserGeolocation } from '../../utils/geofence';
import { compileToByteMap, resolveCatalogCommandForTrigger, applyOptionToTrigger, formatDefaultTriggerName } from '../../utils/automationConverters';
import { formatTriggerSummary } from '../../utils/ruleSummaries';
import { groupOptionsIntoGridRows, OptionGridGroup, LiveWifiStatus, LiveBleItem } from './liveEvaluator';
import { DayOfWeekPicker } from './DayOfWeekPicker';
import { BleButtonComboPicker } from '../BleButtonComboPicker';
import { BleDeviceSelect, BleBeaconSelect, BleActionSelect, PaakPhoneSelect } from '../BleSelects';
import { SustainedDurationInput } from './SustainedDurationInput';
import { AutomationClipboardContext } from './AutomationClipboardContext';
import { NumericRangeNodeEditor } from './NumericRangeNodeEditor';
import { DraftNumberInput } from '../DraftNumberInput';
import { DraftPayloadInput } from '../DraftPayloadInput';

export interface NodeDragConfig {
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  isDragging: boolean;
  isDragOver: boolean;
}

export interface TriggerNodeEditorProps {
  key?: React.Key;
  trig: AutomationTrigger;
  tIdx: number;
  catalog?: Catalog;
  liveWifiStatus?: LiveWifiStatus | null;
  liveBleMap?: Map<string, LiveBleItem>;
  onUpdate: (updated: AutomationTrigger) => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  isFirst?: boolean;
  isLast?: boolean;
  dragConfig?: NodeDragConfig;
  isLearning?: boolean;
  learnSecondsLeft?: number;
  onToggleLearn?: (mode: 'can' | 'ble') => void;
  canTopology?: CanTopologyConfig;
  onNavigateToSettings?: () => void;
}

export function TriggerNodeEditor({
  trig,
  tIdx: _tIdx,
  catalog,
  liveWifiStatus,
  liveBleMap,
  onUpdate,
  onDelete,
  onDuplicate,
  onMoveUp,
  onMoveDown,
  isFirst,
  isLast,
  dragConfig,
  isLearning = false,
  learnSecondsLeft,
  onToggleLearn,
  canTopology,
  onNavigateToSettings,
}: TriggerNodeEditorProps) {
  const [showAdvanced, setShowAdvanced] = useState(Boolean((trig as any)._showAdvanced));
  const [collapsed, setCollapsed] = useState(false);
  const [dragArmed, setDragArmed] = useState(false);
  const { copyToClipboard } = useContext(AutomationClipboardContext);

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
      aria-label="Drag trigger to reorder"
    >
      <GripVertical className="w-3.5 h-3.5" />
    </span>
  ) : null;

  const activeClickCount = trig.click_count && trig.click_count >= 1 ? trig.click_count : 1;

  const { command: catalogCmd, matchedOption } = catalog ? resolveCatalogCommandForTrigger(trig, catalog) : {};
  const isCustomCan = !catalogCmd;
  const chosenOptionLabel = trig.option_label || matchedOption?.label;
  const baseCanName = isCustomCan
    ? (trig.can_id ? `Custom CAN (${trig.can_id})` : 'Custom CAN Trigger')
    : (catalogCmd?.ha_metadata?.name || catalogCmd?.name || trig.source_command_name || 'CAN Trigger');
  const defaultCanName = formatDefaultTriggerName(baseCanName, chosenOptionLabel, activeClickCount);

  const getTriggerLabel = (): string => {
    if (trig.name?.trim()) {
      return trig.name.trim();
    }
    const clickSuffix = activeClickCount > 1 ? ` (${activeClickCount}x Press)` : '';
    if (trig.type === 'time_schedule' || trig.source === 'time') {
      return 'Time Schedule';
    }
    if (trig.type === 'ble_button' || trig.type === 'ble_key' || (!trig.type && trig.source === 'ble' && trig.ble_button)) {
      return `Bluetooth Remote Button${clickSuffix}`;
    }
    if (trig.type === 'paak' || trig.type === 'ble_paak') {
      return 'Phone auto lock and unlock';
    }
    if (trig.type === 'ble_presence' || trig.type === 'ble_beacon' || trig.type === 'beacon') {
      return 'Presence / Proximity';
    }
    if (trig.type === 'wifi' || trig.type === 'wifi_event' || trig.source === 'wifi') {
      return 'Wi-Fi connection change';
    }
    if (trig.type === 'location' || trig.type === 'phone_location' || trig.source === 'location') {
      return 'Phone location area';
    }
    if (trig.command_name) {
      return `${trig.command_name}${clickSuffix}`;
    }
    return defaultCanName;
  };

  const renderPressCountSelector = (accentColor: 'warning' | 'accent' = 'warning') => {
    const options = [
      { count: 1, label: 'Single Press (1x)', shortLabel: 'Single (1x)' },
      { count: 2, label: 'Double Press (2x)', shortLabel: 'Double (2x)' },
      { count: 3, label: 'Triple Press (3x)', shortLabel: 'Triple (3x)' },
    ];
    const activeClasses =
      accentColor === 'accent'
        ? 'dash-tactile-raised-accent bg-accent-soft text-accent-soft-foreground border border-accent/65 font-semibold ring-1 ring-accent/35'
        : 'dash-tactile-raised-accent bg-warning-soft text-warning-soft-foreground border border-warning/65 font-semibold ring-1 ring-warning/35';

    return (
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-[11px] font-sans font-medium text-muted uppercase tracking-wider">
          Press Count
        </span>
        <div className="grid grid-cols-3 gap-1.5 flex-1 sm:flex-initial sm:min-w-[300px]">
          {options.map(item => {
            const isSelected = activeClickCount === item.count;
            return (
              <button
                key={item.count}
                type="button"
                onClick={() => {
                  const prevAuto = formatDefaultTriggerName(baseCanName, chosenOptionLabel, activeClickCount).toLowerCase();
                  const prevBase = baseCanName.trim().toLowerCase();
                  const curName = (trig.name || '').trim().toLowerCase();
                  const isAutoName = curName !== '' && (curName === prevAuto || curName === prevBase);
                  onUpdate({
                    ...trig,
                    click_count: item.count,
                    ...(isAutoName ? { name: formatDefaultTriggerName(baseCanName, chosenOptionLabel, item.count) } : {}),
                    ...(item.count > 1 ? { for_sec: 0, for_ms: 0 } : {})
                  });
                }}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer text-center ${
                  isSelected
                    ? activeClasses
                    : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                }`}
              >
                <span className="hidden sm:inline truncate">{item.label}</span>
                <span className="sm:hidden truncate">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const toggleAdvanced = () => {
    const nextVal = !showAdvanced;
    setShowAdvanced(nextVal);
    (trig as any)._showAdvanced = nextVal;
  };

  const actionButtons = (
    <div className="flex items-center gap-1 shrink-0 flex-wrap">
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
          title="Duplicate trigger"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={() => copyToClipboard('trigger', trig, getTriggerLabel())}
        className="p-1 text-muted hover:text-warning transition shrink-0"
        title="Copy trigger to clipboard"
      >
        <ClipboardCopy className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onDelete}
        className="p-1 text-muted hover:text-danger transition shrink-0"
        title="Delete trigger"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  // Time-based schedule trigger
  if (trig.type === 'time_schedule' || trig.source === 'time') {
    return (
      <div
        {...cardDragProps}
        className={`p-3.5 rounded-xl dash-tactile-well space-y-2.5 text-xs transition ${dragClass}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="font-semibold text-foreground truncate">{trig.name || 'Time Schedule'}</span>
            </div>
          </div>
          {actionButtons}
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatTriggerSummary(trig, catalog)}
          </div>
        )}

        {!collapsed && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">Trigger Name</label>
                <input
                  type="text"
                  value={trig.name || ''}
                  onChange={e => onUpdate({ ...trig, name: e.target.value })}
                  placeholder="Time Schedule"
                  className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1 text-foreground font-sans text-xs focus:outline-none focus:border-accent"
                />
              </div>

              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">Target Time (24h)</label>
                <input
                  type="time"
                  value={trig.time || ''}
                  onChange={e => onUpdate({ ...trig, time: e.target.value })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2.5 py-1 text-accent font-mono text-xs focus:outline-none focus:border-accent"
                />
              </div>
            </div>

            <DayOfWeekPicker
              selectedDays={trig.days}
              onChange={days => onUpdate({ ...trig, days })}
            />
          </>
        )}
      </div>
    );
  }

  // Bluetooth Remote / Button Trigger
  if (trig.type === 'ble_button' || trig.type === 'ble_key' || (!trig.type && trig.source === 'ble' && trig.ble_button)) {
    const bleAction = trig.ble_action || 'press';
    const supportsMultiClick = bleAction === 'press' || bleAction === 'tap' || bleAction === 'any';

    return (
      <div
        {...cardDragProps}
        className={`p-3.5 rounded-xl dash-tactile-well border-accent/40 space-y-2.5 text-xs transition ${dragClass}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <div className="flex items-center gap-1.5 text-accent font-semibold min-w-0">
              <Bluetooth className="w-3.5 h-3.5 shrink-0" />
              <span className="text-foreground truncate">{trig.name || 'Bluetooth Remote Button'}</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            {onToggleLearn && (
              <button
                type="button"
                onClick={() => onToggleLearn('ble')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                  isLearning
                    ? 'dash-tactile-raised-accent bg-accent text-white border border-accent animate-pulse'
                    : 'dash-tactile-btn text-accent'
                }`}
                title={
                  isLearning
                    ? 'Cancel live Bluetooth button detection'
                    : 'Listen for 10 seconds and fill in the next Bluetooth button press'
                }
              >
                <Radio className="w-3 h-3 shrink-0" />
                <span>
                  {isLearning
                    ? `Listening… ${learnSecondsLeft ?? 10}s`
                    : 'Press button to detect…'}
                </span>
              </button>
            )}
            {actionButtons}
          </div>
        </div>

        {isLearning && !collapsed && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-accent-soft/40 border border-accent/45 text-[11px] text-foreground">
            <div className="flex items-center gap-2 min-w-0">
              <Radio className="w-3.5 h-3.5 text-accent animate-pulse shrink-0" />
              <span className="truncate">
                Press any button or combo on your Bluetooth remote… ({learnSecondsLeft ?? 10}s)
              </span>
            </div>
            {onToggleLearn && (
              <button
                type="button"
                onClick={() => onToggleLearn('ble')}
                className="text-[11px] font-semibold text-accent hover:underline shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            )}
          </div>
        )}

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatTriggerSummary(trig, catalog)}
          </div>
        )}

        {!collapsed && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 font-mono text-[11px] items-end">
              <div className="flex flex-col justify-end">
                <label className="block text-[11px] font-sans text-muted mb-1">Trigger Name</label>
                <input
                  type="text"
                  value={trig.name || ''}
                  onChange={e => onUpdate({ ...trig, name: e.target.value })}
                  placeholder="Bluetooth Remote Button"
                  className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-foreground font-sans text-[11px] box-border focus:outline-none focus:border-accent"
                />
              </div>

              <div className="flex flex-col justify-end">
                <BleButtonComboPicker
                  value={trig.ble_button ?? 'any'}
                  onChange={val => onUpdate({ ...trig, ble_button: val })}
                  label="Button or button combo"
                />
              </div>

              <div className="flex flex-col justify-end">
                <BleActionSelect
                  value={bleAction}
                  onChange={val => {
                    const isMultiAllowed = val === 'press' || val === 'tap' || val === 'any';
                    onUpdate({
                      ...trig,
                      ble_action: val,
                      ...(isMultiAllowed ? {} : { click_count: 1 })
                    });
                  }}
                />
              </div>

              <div className="flex flex-col justify-end">
                <BleDeviceSelect
                  value={trig.ble_device || ''}
                  onChange={val => onUpdate({ ...trig, ble_device: val })}
                  label="Device filter (optional)"
                />
              </div>
            </div>

            {supportsMultiClick && renderPressCountSelector('accent')}
          </div>
        )}
      </div>
    );
  }

  // Bluetooth Presence / Proximity Trigger (PaaK Phone, Phone Beacon, Key Fob, or Paired Device)
  if (
    trig.type === 'paak' ||
    trig.type === 'ble_paak' ||
    trig.type === 'ble_presence' ||
    trig.type === 'ble_device_event' ||
    trig.type === 'ble_device' ||
    trig.type === 'ble_beacon' ||
    trig.type === 'beacon' ||
    (!trig.type && trig.source === 'ble')
  ) {
    const isPaakMode = trig.type === 'paak' || trig.type === 'ble_paak';
    const isPairedDeviceMode = !isPaakMode && (trig.ble_event === 'connected' || trig.ble_event === 'disconnected');
    const currentMode = isPaakMode ? 'paak_phone' : isPairedDeviceMode ? 'paired_device' : 'phone_beacon';

    return (
      <div
        {...cardDragProps}
        className={`p-3.5 rounded-xl dash-tactile-well border-violet/40 space-y-2.5 text-xs transition ${dragClass}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <div className="flex items-center gap-1.5 text-violet-soft-foreground font-semibold min-w-0">
              <Bluetooth className="w-3.5 h-3.5 shrink-0" />
              <span className="text-foreground truncate">
                {trig.name || (isPaakMode ? 'Phone auto lock and unlock' : 'Presence / distance')}
              </span>
            </div>
          </div>
          {actionButtons}
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatTriggerSummary(trig, catalog)}
          </div>
        )}

        {!collapsed && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 font-mono text-[11px] items-end">
              <div className="flex flex-col justify-end">
                <label className="block text-[11px] font-sans text-muted mb-1">Trigger Name</label>
                <input
                  type="text"
                  value={trig.name || ''}
                  onChange={e => onUpdate({ ...trig, name: e.target.value })}
                  placeholder={isPaakMode ? 'Phone auto lock and unlock' : 'Presence / distance'}
                  className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-foreground font-sans text-[11px] box-border focus:outline-none focus:border-violet"
                />
              </div>

              <div className="flex flex-col justify-end">
                <label className="block text-[11px] font-sans text-muted mb-1">Tracking target</label>
                <select
                  value={currentMode}
                  onChange={e => {
                    const newMode = e.target.value;
                    if (newMode === 'paak_phone') {
                      onUpdate({
                        ...trig,
                        source: 'ble',
                        type: 'paak',
                        ble_event: 'present',
                        beacon_uuid: '',
                        ble_device: '',
                        target_rssi: 0
                      });
                    } else if (newMode === 'phone_beacon') {
                      onUpdate({
                        ...trig,
                        type: 'ble_presence',
                        ble_event: 'enter',
                        target_rssi: trig.target_rssi || -70
                      });
                    } else {
                      onUpdate({
                        ...trig,
                        type: 'ble_presence',
                        ble_event: 'connected',
                        beacon_uuid: '',
                        target_rssi: trig.target_rssi || -65
                      });
                    }
                  }}
                  className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-violet-soft-foreground font-sans box-border"
                >
                  <option value="paak_phone">Phone auto lock and unlock</option>
                  <option value="phone_beacon">Bluetooth beacon</option>
                  <option value="paired_device">Paired device</option>
                </select>
              </div>

              <div className="flex flex-col justify-end">
                <label className="block text-[11px] font-sans text-muted mb-1">Trigger event</label>
                {currentMode === 'paak_phone' ? (
                  <select
                    value={trig.ble_event || 'present'}
                    onChange={e => onUpdate({ ...trig, ble_event: e.target.value })}
                    className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-violet-soft-foreground font-sans box-border"
                  >
                    <option value="present">Approach (Near)</option>
                    <option value="away">Walk-Away (Away)</option>
                    <option value="proximity">Distance signal (continuous)</option>
                  </select>
                ) : currentMode === 'phone_beacon' ? (
                  <select
                    value={trig.ble_event || 'present'}
                    onChange={e => onUpdate({ ...trig, ble_event: e.target.value })}
                    className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-violet-soft-foreground font-sans box-border"
                  >
                    <option value="present">Present</option>
                    <option value="away">Away</option>
                    <option value="enter">Walk-Up</option>
                    <option value="exit">Walk-Away</option>
                    <option value="proximity">Distance signal (continuous)</option>
                  </select>
                ) : (
                  <select
                    value={trig.ble_event || 'connected'}
                    onChange={e => onUpdate({ ...trig, ble_event: e.target.value })}
                    className="w-full h-8 bg-surface-tertiary border border-border rounded px-2 text-accent font-sans box-border"
                  >
                    <option value="present">Present</option>
                    <option value="away">Away</option>
                    <option value="connected">Device Connected</option>
                    <option value="disconnected">Device Disconnected</option>
                    <option value="proximity">Distance signal</option>
                  </select>
                )}
              </div>

              <div className="flex flex-col justify-end">
                {currentMode === 'paak_phone' ? (
                  <PaakPhoneSelect
                    value={trig.ble_device || ''}
                    onChange={val => onUpdate({ ...trig, ble_device: val })}
                    label="Phone filter"
                  />
                ) : currentMode === 'phone_beacon' ? (
                  <BleBeaconSelect
                    value={trig.beacon_uuid || trig.ble_device || ''}
                    onChange={val => onUpdate({ ...trig, beacon_uuid: val, ble_device: val })}
                    label="Beacon ID (UUID or MAC) filter"
                  />
                ) : (
                  <BleDeviceSelect
                    value={trig.ble_device || ''}
                    onChange={val => onUpdate({ ...trig, ble_device: val })}
                    label="Device address or name filter"
                  />
                )}
              </div>
            </div>

            {/* RSSI Proximity threshold settings */}
            {(() => {
              const targetKey = (isPaakMode ? (trig.ble_device || '') : (trig.beacon_uuid || trig.ble_device || '')).toLowerCase().trim();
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
                <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-surface/65 border border-border/70">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-sans text-muted">
                      {isPaakMode ? 'Signal override:' : 'Distance threshold:'}
                    </span>
                    <DraftNumberInput
                      integer
                      min={-120}
                      max={0}
                      fallback={isPaakMode ? 0 : -70}
                      value={trig.target_rssi ?? (isPaakMode ? 0 : -70)}
                      onCommit={val => onUpdate({ ...trig, target_rssi: val })}
                      placeholder={isPaakMode ? '0' : '-70'}
                      className="w-20 bg-surface-secondary border border-border rounded px-2 py-0.5 text-violet-soft-foreground font-mono font-bold text-center text-[11px]"
                    />
                    <span className="text-[11px] font-mono text-muted">dBm</span>
                    {isPaakMode && (trig.target_rssi ?? 0) === 0 && (
                      <span className="text-[11px] font-sans text-muted hidden sm:inline">
                        (0 = use the phone&apos;s saved distance level)
                      </span>
                    )}
                    {liveRssi !== undefined && liveRssi !== 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-soft text-violet-soft-foreground border border-violet/30 text-[11px] font-bold">
                        <Signal className="w-3 h-3 animate-pulse" />
                        Live: {liveRssi} dBm
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {liveRssi !== undefined && liveRssi !== 0 && (
                      <button
                        type="button"
                        onClick={() => onUpdate({ ...trig, target_rssi: liveRssi })}
                        className="px-2 py-0.5 text-[11px] font-sans rounded-lg dash-tactile-btn text-violet-soft-foreground font-bold flex items-center gap-1 cursor-pointer"
                        title="Use the current signal as the threshold"
                      >
                        📍 Use current ({liveRssi} dBm)
                      </button>
                    )}
                    <span className="text-[11px] font-sans text-muted">Presets:</span>
                    <button
                      type="button"
                      onClick={() => onUpdate({ ...trig, target_rssi: -60 })}
                      className={`px-2 py-0.5 text-[11px] font-sans rounded-lg cursor-pointer ${
                        (trig.target_rssi ?? -70) === -60
                          ? 'dash-tactile-raised-accent bg-violet text-white border border-violet font-semibold'
                          : 'dash-tactile-btn text-muted hover:text-foreground'
                      }`}
                    >
                      In-Car (-60)
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdate({ ...trig, target_rssi: -75 })}
                      className={`px-2 py-0.5 text-[11px] font-sans rounded-lg cursor-pointer ${
                        (trig.target_rssi ?? -70) === -75
                          ? 'dash-tactile-raised-accent bg-violet text-white border border-violet font-semibold'
                          : 'dash-tactile-btn text-muted hover:text-foreground'
                      }`}
                    >
                      Doors (-75)
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdate({ ...trig, target_rssi: -85 })}
                      className={`px-2 py-0.5 text-[11px] font-sans rounded-lg cursor-pointer ${
                        (trig.target_rssi ?? -70) === -85
                          ? 'dash-tactile-raised-accent bg-violet text-white border border-violet font-semibold'
                          : 'dash-tactile-btn text-muted hover:text-foreground'
                      }`}
                    >
                      Walk-Up (-85)
                    </button>
                  </div>
                </div>
              );
            })()}
            <SustainedDurationInput
              forSec={trig.for_sec}
              forMs={trig.for_ms}
              onChange={next => onUpdate({ ...trig, ...next })}
            />
          </div>
        )}
      </div>
    );
  }

  // Phone Location Trigger
  if (trig.type === 'location' || trig.type === 'phone_location' || trig.source === 'location') {
    const radius = Number.isFinite(Number(trig.radius_m)) ? Number(trig.radius_m) : 150;
    const latVal = Number.isFinite(Number(trig.lat)) ? Number(trig.lat) : 0;
    const lonVal = Number.isFinite(Number(trig.lon)) ? Number(trig.lon) : 0;
    return (
      <div
        {...cardDragProps}
        className={`p-3.5 rounded-xl dash-tactile-well border-success/40 space-y-2.5 text-xs transition ${dragClass}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <div className="flex items-center gap-1.5 text-success font-semibold min-w-0">
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span className="text-foreground truncate">{trig.name || 'Phone Location Area'}</span>
            </div>
          </div>
          {actionButtons}
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatTriggerSummary(trig, catalog)}
          </div>
        )}

        {!collapsed && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
              <div className="col-span-2">
                <label className="block text-[11px] font-sans text-muted mb-1">Trigger Name</label>
                <input
                  type="text"
                  value={trig.name || ''}
                  onChange={e => onUpdate({ ...trig, name: e.target.value })}
                  placeholder="Phone Location Area"
                  className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-sans text-[11px] focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[11px] font-sans text-muted mb-1">Event</label>
                <select
                  value={trig.location_event === 'exit' ? 'exit' : 'enter'}
                  onChange={e => onUpdate({ ...trig, location_event: e.target.value })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-sans"
                >
                  <option value="enter">Enters area</option>
                  <option value="exit">Leaves area</option>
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
                  onCommit={val => onUpdate({ ...trig, radius_m: val })}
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
                  onCommit={val => onUpdate({ ...trig, lat: val })}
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
                  onCommit={val => onUpdate({ ...trig, lon: val })}
                  className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-mono"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                void getBrowserGeolocation().then(coords => {
                  if (coords) onUpdate({ ...trig, lat: coords.lat, lon: coords.lon });
                });
              }}
              className="inline-flex items-center gap-1 text-[11px] font-sans font-semibold text-success hover:underline"
            >
              <MapPin className="w-3 h-3" />
              Use my current location
            </button>
            <p className="text-[11px] text-muted font-sans leading-snug">
              Uses the phone GPS location sent by the CAN Do app while it is connected. The first fix sets the starting side, then each crossing of the radius fires this trigger.
            </p>
          </>
        )}
      </div>
    );
  }

  // Wi-Fi / Device Trigger
  if (trig.type === 'wifi' || trig.type === 'wifi_event' || trig.source === 'wifi') {
    return (
      <div
        {...cardDragProps}
        className={`p-3.5 rounded-xl dash-tactile-well border-accent/40 space-y-2.5 text-xs transition ${dragClass}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {dragHandle}
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="text-muted hover:text-foreground transition p-0.5 shrink-0"
            >
              {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
            <div className="flex items-center gap-1.5 text-accent font-semibold min-w-0">
              <Wifi className="w-3.5 h-3.5 shrink-0" />
              <span className="text-foreground truncate">{trig.name || 'Wi-Fi / AP Connection Event'}</span>
            </div>
          </div>
          {actionButtons}
        </div>

        {collapsed && (
          <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
            {formatTriggerSummary(trig, catalog)}
          </div>
        )}

        {!collapsed && (
          <>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 font-mono text-[11px]">
            <div>
              <label className="block text-[11px] font-sans text-muted mb-1">Trigger Name</label>
              <input
                type="text"
                value={trig.name || ''}
                onChange={e => onUpdate({ ...trig, name: e.target.value })}
                placeholder="Wi-Fi / AP Connection Event"
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-sans text-[11px] focus:outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="block text-[11px] font-sans text-muted mb-1">Wi-Fi Event</label>
              <select
                value={trig.wifi_event || 'ap_client_connected'}
                onChange={e => onUpdate({ ...trig, wifi_event: e.target.value })}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-sans"
              >
                <option value="ap_client_connected">AP Client Connected (Phone/Tablet)</option>
                <option value="ap_client_disconnected">AP Client Disconnected</option>
                <option value="wifi_connected">Connected to Station Network</option>
                <option value="wifi_disconnected">Disconnected from Station Network</option>
              </select>
            </div>

            {trig.wifi_event === 'wifi_connected' ? (
              <>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-sans text-muted">Network SSID Filter</label>
                    {liveWifiStatus?.sta_connected && liveWifiStatus.sta_ssid && (
                      <button
                        type="button"
                        onClick={() => onUpdate({ ...trig, ssid: liveWifiStatus.sta_ssid })}
                        className="text-[11px] text-accent hover:underline cursor-pointer"
                        title="Set to currently connected SSID"
                      >
                        Use Current ({liveWifiStatus.sta_ssid})
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={trig.ssid || ''}
                    onChange={e => onUpdate({ ...trig, ssid: e.target.value })}
                    placeholder="e.g. Home_Garage_WiFi (or blank for any)"
                    className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-sans"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-sans text-muted mb-1">Minimum Wi-Fi signal (dBm)</label>
                  <div className="flex items-center gap-1.5">
                    <DraftNumberInput
                      integer
                      min={-120}
                      max={0}
                      fallback={0}
                      value={trig.target_rssi ?? 0}
                      onCommit={val => onUpdate({ ...trig, target_rssi: val })}
                      placeholder="0 = any, e.g. -75"
                      className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-mono font-bold"
                    />
                    {liveWifiStatus?.sta_connected && liveWifiStatus.sta_rssi !== undefined && (
                      <button
                        type="button"
                        onClick={() => onUpdate({ ...trig, target_rssi: liveWifiStatus.sta_rssi })}
                        className="shrink-0 px-2 py-1 dash-tactile-btn text-accent-soft-foreground rounded-lg text-[11px] font-sans font-bold flex items-center gap-1 cursor-pointer"
                        title="Use the current Wi-Fi signal"
                      >
                        <Signal className="w-3 h-3 text-accent" />
                        <span>Use current ({liveWifiStatus.sta_rssi} dBm)</span>
                      </button>
                    )}
                  </div>
                  <span className="text-[11px] text-muted font-sans block mt-0.5">0 = trigger on any signal level</span>
                </div>
              </>
            ) : trig.wifi_event === 'wifi_disconnected' ? (
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-sans text-muted mb-1">Network name filter (optional)</label>
                <input
                  type="text"
                  value={trig.ssid || ''}
                  onChange={e => onUpdate({ ...trig, ssid: e.target.value })}
                  placeholder="e.g. Home_Garage_WiFi (leave blank for any network)"
                  className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
                />
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-[11px] font-sans text-muted mb-1">Client address filter (optional)</label>
                  <input
                    type="text"
                    value={trig.client_mac || ''}
                    onChange={e => onUpdate({ ...trig, client_mac: e.target.value })}
                    placeholder="e.g. AA:BB:CC:DD:EE:FF"
                    className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-sans text-muted mb-1">Distance signal threshold (dBm)</label>
                  <DraftNumberInput
                    integer
                    min={-120}
                    max={0}
                    fallback={0}
                    value={trig.target_rssi ?? 0}
                    onCommit={val => onUpdate({ ...trig, target_rssi: val })}
                    placeholder="0 = any, e.g. -60 for close"
                    className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground font-mono"
                  />
                  <span className="text-[11px] text-muted font-sans block mt-0.5">0 = trigger on any signal level</span>
                </div>
              </>
            )}
          </div>
          <SustainedDurationInput
            forSec={trig.for_sec}
            forMs={trig.for_ms}
            onChange={next => onUpdate({ ...trig, ...next })}
          />
          </>
        )}
      </div>
    );
  }

  // CAN Trigger: Dual-View with Catalog recognition
  const hasOptions = !!(catalogCmd?.options && catalogCmd.options.length > 0);
  const isRangeEntity = Boolean(
    catalogCmd?.type === 'param_range' ||
    catalogCmd?.type === 'linear_scale' ||
    trig.type === 'param_range' ||
    (!hasOptions && (
      (catalogCmd?.network?.min !== undefined && catalogCmd?.network?.max !== undefined) ||
      catalogCmd?.network?.factor !== undefined
    ))
  );
  const hasPills = hasOptions && !isRangeEntity;
  const isButtonEntity = Boolean(
    activeClickCount > 1 ||
    catalogCmd?.ha_metadata?.domain === 'event' ||
    catalogCmd?.ha_metadata?.domain === 'button' ||
    (catalogCmd?.subcategory || '').toLowerCase().includes('button') ||
    (catalogCmd?.subcategory || '').toLowerCase().includes('steering') ||
    (catalogCmd?.subcategory || '').toLowerCase().includes('stalk') ||
    (catalogCmd?.subcategory || '').toLowerCase().includes('paddle') ||
    (catalogCmd?.id || '').toLowerCase().startsWith('sw_') ||
    (catalogCmd?.id || '').toLowerCase().includes('btn') ||
    (catalogCmd?.id || '').toLowerCase().includes('button') ||
    (catalogCmd?.id || '').toLowerCase().includes('paddle') ||
    (catalogCmd?.id || '').toLowerCase().includes('stalk') ||
    (catalogCmd?.id || '').toLowerCase().includes('star')
  );

  const readAvailability = getAutomationReadAvailability(trig, catalog, canTopology);
  const triggerName =
    (trig.name && trig.name.trim()) ||
    trig.command_name ||
    defaultCanName;

  return (
    <div
      {...cardDragProps}
      className={`p-3 sm:p-3.5 rounded-xl dash-tactile-well space-y-2.5 text-xs transition min-w-0 overflow-hidden ${
        readAvailability && !readAvailability.available
          ? 'border-warning/60'
          : 'hover:border-border-secondary'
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
          <div className="flex items-center gap-1.5 text-warning font-semibold min-w-0">
            <Radio className="w-3.5 h-3.5 shrink-0" />
            <span className="font-semibold text-foreground text-xs sm:text-sm tracking-tight truncate">
              {triggerName}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0 flex-wrap justify-end">
          {onToggleLearn && (
            <button
              type="button"
              onClick={() => onToggleLearn('can')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                isLearning
                  ? 'dash-tactile-raised-accent bg-warning text-warning-foreground border border-warning animate-pulse'
                  : 'dash-tactile-btn text-warning-soft-foreground'
              }`}
              title={
                isLearning
                  ? 'Cancel live CAN button detection'
                  : 'Listen for 10 seconds and auto-populate from the next car button or trigger event'
              }
            >
              <Radio className="w-3 h-3 shrink-0" />
              <span>
                {isLearning
                  ? `Listening… ${learnSecondsLeft ?? 10}s`
                  : 'Press button to detect…'}
              </span>
            </button>
          )}
          {(hasOptions || isRangeEntity) && !collapsed && (
            <button
              type="button"
              onClick={toggleAdvanced}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer ${
                showAdvanced
                  ? 'dash-tactile-raised-accent bg-warning-soft text-warning-soft-foreground border border-warning/60 font-semibold'
                  : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
              }`}
              title="Toggle configuration details"
            >
              <Sliders className="w-3.5 h-3.5 text-warning" />
              <span className="hidden xs:inline sm:inline">{showAdvanced ? 'Simple' : 'Details'}</span>
            </button>
          )}
          {actionButtons}
        </div>
      </div>

      {/* Non-destructive warning banner when a saved CAN trigger's RX bus is unavailable */}
      {readAvailability && !readAvailability.available && (
        <div className="p-2.5 rounded-lg bg-warning-soft/50 border border-warning/45 text-warning-soft-foreground text-[11px] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
            <span className="leading-snug">
              <strong className="font-semibold">Unavailable with current wiring ({readAvailability.dimmedReason}):</strong>{' '}
              The trigger is saved, but it will not run until bus wiring is set up.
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

      {isLearning && !collapsed && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-warning-soft/45 border border-warning/45 text-[11px] text-foreground">
          <div className="flex items-center gap-2 min-w-0">
            <Radio className="w-3.5 h-3.5 text-warning animate-pulse shrink-0" />
            <span className="truncate">
              Press a steering wheel, dash, or stalk button in your vehicle… ({learnSecondsLeft ?? 10}s)
            </span>
          </div>
          {onToggleLearn && (
            <button
              type="button"
              onClick={() => onToggleLearn('can')}
              className="text-[11px] font-semibold text-warning hover:underline shrink-0 cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      )}

      {collapsed && (
        <div className="px-2.5 py-1.5 rounded-lg bg-surface-tertiary/70 border border-border/60 font-mono text-[11px] text-muted truncate">
          {formatTriggerSummary(trig, catalog)}
        </div>
      )}

      {!collapsed && (
        <>

      {/* Option Selector Big Pills in Smart Grid Rows */}
      {hasPills && (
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
                  const activeTrigOptionLabel = (trig.option_label || matchedOption?.label || '').toLowerCase().trim();
                  const isSelected = activeTrigOptionLabel
                    ? opt.label.toLowerCase().trim() === activeTrigOptionLabel
                    : origIndex === 0;

                  return (
                    <button
                      key={opt.label || origIndex}
                      type="button"
                      onClick={() => {
                        const updated = applyOptionToTrigger(trig, catalogCmd, opt);
                        onUpdate(updated);
                      }}
                      className={`${
                        itemCount === 1 ? 'px-4 min-w-[90px]' : 'w-full px-2'
                      } py-1.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer text-center ${
                        isSelected
                          ? 'dash-tactile-raised-accent bg-warning-soft text-warning-soft-foreground border border-warning/65 font-semibold ring-1 ring-warning/35'
                          : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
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
          item={trig}
          catalogCmd={catalogCmd}
          onUpdate={onUpdate}
        />
      )}

      {/* Single / Double / Triple Press Count Selector for Button Triggers or Custom/Advanced CAN Triggers */}
      {(isButtonEntity || (!hasOptions && !isRangeEntity) || showAdvanced) &&
        renderPressCountSelector('warning')}

      {/* Per-trigger MITM OEM press blocker (shown for MITM-capable triggers like sw_star / avn_star, or in Advanced view) */}
      {(Boolean(catalogCmd?.network?.mitm) || Boolean(trig.mitm_block) || showAdvanced) && (
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <Shield className={`w-3.5 h-3.5 shrink-0 ${trig.mitm_block ? 'text-warning' : 'text-muted'}`} />
            <div className="min-w-0">
              <span className="text-[11px] font-sans font-medium text-foreground block leading-tight">
                Block OEM press (MITM)
              </span>
              <span className="text-[10px] font-sans text-muted block leading-tight">
                Stops the head unit from seeing this button while this automation is enabled
              </span>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(trig.mitm_block)}
            onClick={() => onUpdate({ ...trig, mitm_block: !trig.mitm_block })}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition shrink-0 ${
              trig.mitm_block
                ? 'dash-tactile-raised-accent bg-warning-soft text-warning-soft-foreground border border-warning/65 ring-1 ring-warning/35'
                : 'dash-tactile-btn text-muted hover:text-foreground'
            }`}
          >
            {trig.mitm_block ? 'Blocking' : 'Off'}
          </button>
        </div>
      )}

      {/* Advanced Details View */}
      {((!hasOptions && !isRangeEntity) || showAdvanced) && (() => {
        const effectiveTrigCanId =
          trig.can_id !== undefined
            ? trig.can_id
            : catalogCmd?.network?.state_can_id ||
              catalogCmd?.state_can_id ||
              catalogCmd?.network?.action_can_id ||
              catalogCmd?.action_can_id ||
              '';
        const effectiveTrigBus = trig.bus ?? catalogCmd?.network?.bus ?? catalogCmd?.bus ?? 0;
        const fallbackTrigMatch = compileToByteMap(
          matchedOption?.match || matchedOption?.payload || catalogCmd?.match || catalogCmd?.payload
        );
        const effectiveTrigMatch =
          typeof trig.match === 'object' && trig.match && Object.keys(trig.match).length > 0
            ? trig.match
            : typeof trig.to_payload === 'object' && trig.to_payload && Object.keys(trig.to_payload).length > 0
            ? trig.to_payload
            : typeof trig.to_payload === 'string'
            ? trig.to_payload
            : Object.keys(fallbackTrigMatch).length > 0
            ? fallbackTrigMatch
            : '';
        const effectiveTrigByte =
          trig.byte !== undefined
            ? trig.byte
            : (trig.byte_index !== undefined ? `D${trig.byte_index + 1}` : '') ||
              Object.keys(fallbackTrigMatch)[0] ||
              '';
        const rawFallbackMask = matchedOption?.mask || catalogCmd?.mask;
        const effectiveTrigMask =
          trig.mask !== undefined
            ? trig.mask
            : typeof rawFallbackMask === 'string'
            ? rawFallbackMask
            : rawFallbackMask && typeof rawFallbackMask === 'object' && effectiveTrigByte
            ? (rawFallbackMask as any)[effectiveTrigByte] || ''
            : '';
        const effectiveTrigTo =
          trig.to !== undefined
            ? trig.to
            : (trig.to_value !== undefined ? `0x${trig.to_value.toString(16).padStart(2, '0').toUpperCase()}` : '') ||
              (effectiveTrigByte && fallbackTrigMatch[effectiveTrigByte] ? fallbackTrigMatch[effectiveTrigByte] : '');

        return (
        <div className={`space-y-3 ${hasOptions ? 'pt-2.5 border-t border-separator' : ''}`}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
            <div className="col-span-2">
              <label className="block text-[11px] font-sans text-muted">Trigger Name</label>
              <input
                type="text"
                value={trig.name || ''}
                onChange={e => onUpdate({ ...trig, name: e.target.value })}
                placeholder={defaultCanName}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground text-[11px] font-sans focus:outline-none focus:border-warning"
              />
            </div>
            <div>
              <label className="block text-[11px] font-sans text-muted">CAN ID</label>
              <input
                type="text"
                value={effectiveTrigCanId}
                onChange={e => onUpdate({ ...trig, can_id: e.target.value })}
                placeholder="0x448"
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
              />
            </div>
            <div>
              <label className="block text-[11px] font-sans text-muted">Bus</label>
              <select
                value={effectiveTrigBus}
                onChange={e => onUpdate({ ...trig, bus: parseInt(e.target.value) || 0 })}
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-foreground"
              >
                <option value={0}>Bus 0</option>
                <option value={1}>Bus 1</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
            <div>
              <label className="block text-[11px] font-sans text-muted">Target Match (1-based D1..D8)</label>
              <DraftPayloadInput
                value={effectiveTrigMatch}
                allowNegated
                onCommit={(compiled, rawText) => {
                  onUpdate({
                    ...trig,
                    match: Object.keys(compiled).length > 0 ? compiled : undefined,
                    to_payload: Object.keys(compiled).length > 0 ? compiled : rawText
                  });
                }}
                placeholder='* * * * * * 0x01 *  or  {"D7":"0x01"}'
                className="w-full bg-surface-tertiary border border-border rounded px-2 py-1 text-accent font-bold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-sans text-muted">Byte Transition (Byte, Mask, From, To)</label>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  placeholder="D7"
                  value={effectiveTrigByte}
                  onChange={e => {
                    const byte = e.target.value.toUpperCase();
                    const num = parseInt(e.target.value.replace(/\D/g, ''), 10);
                    const byte_index = !isNaN(num) && num >= 1 && num <= 8 ? num - 1 : trig.byte_index;
                    onUpdate({ ...trig, byte, byte_index });
                  }}
                  className="w-1/4 bg-surface-tertiary border border-border rounded px-1.5 py-1 text-foreground text-center font-bold"
                  title="1-based Byte (D1..D8)"
                />
                <input
                  type="text"
                  placeholder="Mask"
                  value={effectiveTrigMask}
                  onChange={e => onUpdate({ ...trig, mask: e.target.value })}
                  className="w-1/4 bg-surface-tertiary border border-border rounded px-1.5 py-1 text-warning text-center font-bold"
                  title="Byte Bitmask (e.g. 0xF0)"
                />
                <input
                  type="text"
                  placeholder="From"
                  value={
                    trig.from !== undefined
                      ? trig.from
                      : trig.from_value !== undefined
                      ? `0x${trig.from_value.toString(16).padStart(2, '0').toUpperCase()}`
                      : ''
                  }
                  onChange={e => {
                    const from = e.target.value;
                    const parsed = parseInt(from, 16);
                    const from_value = from.trim() === '' || isNaN(parsed) ? undefined : parsed;
                    onUpdate({ ...trig, from, from_value });
                  }}
                  className="w-1/4 bg-surface-tertiary border border-border rounded px-1.5 py-1 text-muted text-center"
                  title="From Value (e.g. 0x00)"
                />
                <input
                  type="text"
                  placeholder="To"
                  value={effectiveTrigTo}
                  onChange={e => {
                    const to = e.target.value;
                    const parsed = parseInt(to, 16);
                    const to_value = to.trim() === '' || isNaN(parsed) ? undefined : parsed;
                    onUpdate({ ...trig, to, to_value });
                  }}
                  className="w-1/4 bg-surface-tertiary border border-border rounded px-1.5 py-1 text-accent text-center font-bold"
                  title="To Value (e.g. 0x10)"
                />
              </div>
            </div>
          </div>
        </div>
        );
      })()}
      {activeClickCount === 1 && (
        <SustainedDurationInput
          forSec={trig.for_sec}
          forMs={trig.for_ms}
          onChange={next => onUpdate({ ...trig, ...next })}
        />
      )}
        </>
      )}
    </div>
  );
}

interface ActionNodeEditorProps {
  key?: React.Key;
  act: AutomationAction;
  index: number;
  depth?: number;
  availableTriggers?: AutomationTrigger[];
  catalog?: Catalog;
  liveFrames?: Map<string, { data: string }>;
  entityStates?: Map<string, string>;
  lastFiredTriggerId?: string;
  liveWifiStatus?: LiveWifiStatus | null;
  liveBleMap?: Map<string, LiveBleItem>;
  onUpdate: (updated: AutomationAction) => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  isFirst?: boolean;
  isLast?: boolean;
  onOpenAddConditionDialog?: (onAdd: (cond: AutomationCondition) => void) => void;
  onOpenAddActionDialog?: (onAdd: (act: AutomationAction) => void) => void;
  onTestSingleAction?: (act: AutomationAction) => void;
}

interface ActionListEditorProps {
  actions: AutomationAction[];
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
  onUpdate: (actions: AutomationAction[]) => void;
  onPullCatalog?: () => void;
  onOpenAddConditionDialog?: (onAdd: (cond: AutomationCondition) => void) => void;
  onOpenAddActionDialog?: (onAdd: (act: AutomationAction) => void) => void;
  onTestSingleAction?: (act: AutomationAction) => void;
}
