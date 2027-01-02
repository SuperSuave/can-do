import React, { useState } from 'react';
import { Checkbox } from '@heroui/react';
import { AutomationRule } from '../../types/automation';
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Clock,
  Tag,
  XCircle,
  Zap,
} from 'lucide-react';
import { HaToggleSwitch } from './HaToggleSwitch';
import { AutomationActionMenu } from './AutomationActionMenu';
import { RuleFireRecord } from '../../utils/ruleSimulator';
import { RuleCompatibilityResult } from '../../utils/ruleCompatibility';
import {
  InlineConditionChip,
  formatLastRanCompact,
} from '../../utils/ruleDiagnostics';

export interface SwipeableRuleItemProps {
  rule: AutomationRule;
  idx: number;
  isSelected: boolean;
  isSelectMode: boolean;
  isCheckedForDelete: boolean;
  compatibility?: RuleCompatibilityResult;
  fireRecord?: RuleFireRecord;
  lastRanAgeMs?: number | null;
  conditionChips?: InlineConditionChip[];
  isRecentlyFired?: boolean;
  nowMs?: number;
  onToggleCheck: (id: string) => void;
  onSelect: (id: string) => void;
  onDuplicate: (rule: AutomationRule) => void;
  onDelete: (id: string) => void;
  onToggleEnabled?: (id: string, enabled: boolean) => void;
  onRunActions?: (rule: AutomationRule) => void;
  onShowTraces?: (rule: AutomationRule) => void;
  traceCount?: number;
  onMoreInfo?: (rule: AutomationRule) => void;
  onEditSettings?: (rule: AutomationRule) => void;
  onEditCategory?: (rule: AutomationRule) => void;
}

const MAX_INLINE_CONDITION_CHIPS = 2;

export const SwipeableRuleItem: React.FC<SwipeableRuleItemProps> = ({
  rule,
  idx,
  isSelected,
  isSelectMode,
  isCheckedForDelete,
  compatibility,
  fireRecord,
  lastRanAgeMs,
  conditionChips,
  isRecentlyFired = false,
  nowMs = Date.now(),
  onToggleCheck,
  onSelect,
  onDuplicate,
  onDelete,
  onToggleEnabled,
  onRunActions,
  onShowTraces,
  traceCount,
  onMoreInfo,
  onEditSettings,
  onEditCategory
}) => {
  const [expandedConds, setExpandedConds] = useState(false);

  const handleClick = () => {
    if (isSelectMode) {
      onToggleCheck(rule.id);
    } else {
      onSelect(rule.id);
    }
  };

  const effectiveAgeMs =
    typeof lastRanAgeMs === 'number' && Number.isFinite(lastRanAgeMs) && lastRanAgeMs >= 0
      ? lastRanAgeMs
      : fireRecord
      ? Math.max(0, nowMs - fireRecord.lastFiredAt)
      : null;
  const lastRanText = formatLastRanCompact(effectiveAgeMs);

  const chips = conditionChips && conditionChips.length > 0 ? conditionChips : [];
  const visibleChips = expandedConds ? chips : chips.slice(0, MAX_INLINE_CONDITION_CHIPS);
  const hiddenChipCount = Math.max(0, chips.length - visibleChips.length);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={isSelectMode ? isCheckedForDelete : isSelected}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          handleClick();
        }
      }}
      className={`relative z-10 p-2.5 rounded-xl cursor-pointer text-left flex items-start justify-between gap-2.5 transition duration-150 select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
        isRecentlyFired
          ? 'dash-tactile-btn ring-2 ring-success/65 text-foreground'
          : isSelected
            ? 'dash-tactile-btn ring-1 ring-accent/70 text-foreground'
            : compatibility?.status === 'blocked'
              ? 'dash-tactile-well border-warning/40 text-foreground/85 hover:border-warning/60'
              : 'dash-tactile-well text-foreground hover:border-border-secondary'
      }`}
    >
      {/* Left side: Selection Checkbox / Status Indicator + Title + Badges + Inline Diagnostics */}
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        {isSelectMode ? (
          <div onClick={(e) => e.stopPropagation()} className="flex items-center flex-shrink-0 mt-0.5">
            <Checkbox
              isSelected={isCheckedForDelete}
              onChange={() => onToggleCheck(rule.id)}
              aria-label={`Select rule ${rule.name || rule.id}`}
              className="cursor-pointer"
            >
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
            </Checkbox>
          </div>
        ) : (
          <span className="relative flex w-2 h-2 flex-shrink-0 mt-1.5">
            {isRecentlyFired && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success opacity-75" />
            )}
            <span
              className={`relative inline-flex w-2 h-2 rounded-full transition-colors ${
                rule.enabled ? 'bg-success' : 'bg-muted/50'
              }`}
            />
          </span>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-semibold truncate leading-tight">
              {rule.name || `Rule #${idx + 1}`}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-muted font-mono mt-0.5 flex-wrap">
            {rule.category && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-surface-tertiary text-accent border border-border font-sans text-[11px] font-medium truncate max-w-[110px]">
                <Tag className="w-2.5 h-2.5 flex-shrink-0" />
                <span className="truncate">{rule.category}</span>
              </span>
            )}
            {rule.ha_expose && (
              <span className="px-1 py-0.2 rounded bg-warning-soft text-warning-soft-foreground border border-warning/30 text-[11px]">
                HA
              </span>
            )}
            <span>
              {(rule.triggers || []).length}T · {(rule.conditions || []).length}C · {(rule.actions || []).length}A
            </span>
            {rule.cooldown_ms ? (
              <span className="text-muted hidden sm:inline">
                {rule.cooldown_ms}ms
              </span>
            ) : null}
            {lastRanText && (
              <span
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[11px] font-sans font-semibold border transition-colors ${
                  isRecentlyFired
                    ? 'bg-success text-white border-success'
                    : 'bg-success-soft/80 text-success border-success/30'
                }`}
                title={
                  fireRecord
                    ? `Last ran at ${new Date(fireRecord.lastFiredAt).toLocaleTimeString()} (${fireRecord.count}× this session)`
                    : `Last ran ${lastRanText} (from device diagnostics)`
                }
              >
                {isRecentlyFired ? (
                  <Zap className="w-2.5 h-2.5 flex-shrink-0" />
                ) : (
                  <Clock className="w-2.5 h-2.5 flex-shrink-0" />
                )}
                <span>Last ran {lastRanText}</span>
                {fireRecord && fireRecord.count > 1 && <span>({fireRecord.count}×)</span>}
              </span>
            )}
            {compatibility && (
              compatibility.status === 'ready' ? (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-success-soft/80 text-success border border-success/30 font-sans text-[11px] font-semibold"
                  title="All needed buses, in-line bridge settings, and car features are ready"
                >
                  <CheckCircle2 className="w-2.5 h-2.5 flex-shrink-0" />
                  <span>Ready</span>
                </span>
              ) : (
                <span
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded font-sans text-[11px] font-semibold border max-w-[165px] ${
                    compatibility.status === 'blocked'
                      ? 'bg-warning-soft text-warning-soft-foreground border-warning/45'
                      : 'bg-warning-soft/60 text-warning-soft-foreground border-warning/30'
                  }`}
                  title={compatibility.reasons.map(r => r.label).join(' · ')}
                >
                  <AlertTriangle className="w-2.5 h-2.5 flex-shrink-0 text-warning" />
                  <span className="truncate">
                    {compatibility.reasons[0]?.kind === 'mitm_recommended' ||
                    compatibility.reasons[0]?.kind === 'mitm_required'
                      ? 'MITM'
                      : compatibility.reasons[0]?.label}
                    {compatibility.reasons.length > 1 ? ` +${compatibility.reasons.length - 1}` : ''}
                  </span>
                </span>
              )
            )}
          </div>

          {/* Inline Live Condition Pass/Fail Diagnostics */}
          {chips.length > 0 && (
            <div
              className="flex items-center gap-1 mt-1.5 flex-wrap"
              onClick={e => e.stopPropagation()}
            >
              {visibleChips.map(chip => {
                const chipClass =
                  chip.status === 'pass'
                    ? 'bg-success-soft/70 text-success border-success/35'
                    : chip.status === 'fail'
                    ? 'bg-danger-soft/75 text-danger border-danger/35'
                    : 'bg-surface-tertiary text-muted border-border';

                return (
                  <span
                    key={chip.key}
                    title={chip.tooltip}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[11px] font-sans font-medium leading-none max-w-[185px] ${chipClass}`}
                  >
                    {chip.status === 'pass' ? (
                      <CheckCircle2 className="w-2.5 h-2.5 flex-shrink-0" />
                    ) : chip.status === 'fail' ? (
                      <XCircle className="w-2.5 h-2.5 flex-shrink-0" />
                    ) : (
                      <CircleDashed className="w-2.5 h-2.5 flex-shrink-0" />
                    )}
                    <span className="truncate">
                      {chip.label}
                      {chip.actualDetail ? ` (${chip.actualDetail})` : ''}
                    </span>
                  </span>
                );
              })}

              {hiddenChipCount > 0 && (
                <button
                  type="button"
                  onClick={() => setExpandedConds(true)}
                  className="px-1.5 py-0.5 rounded-md dash-tactile-btn text-[11px] font-sans font-semibold text-muted hover:text-foreground leading-none cursor-pointer"
                  title="Show condition details"
                >
                  +{hiddenChipCount} more
                </button>
              )}

              {expandedConds && chips.length > MAX_INLINE_CONDITION_CHIPS && (
                <button
                  type="button"
                  onClick={() => setExpandedConds(false)}
                  className="px-1.5 py-0.5 rounded-md dash-tactile-btn text-[11px] font-sans font-medium text-muted hover:text-foreground leading-none cursor-pointer"
                >
                  Less
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right side: Toggle Switch + 3-dots Dropdown Menu */}
      {!isSelectMode && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-1.5 flex-shrink-0 mt-0.5"
        >
          {/* Toggle Switch */}
          <HaToggleSwitch
            checked={rule.enabled}
            onChange={(checked) => onToggleEnabled && onToggleEnabled(rule.id, checked)}
            size="sm"
            ariaLabel={`Toggle ${rule.name || rule.id}`}
          />

          {/* 3-dots Dropdown Menu */}
          <AutomationActionMenu
            rule={rule}
            buttonSize="sm"
            align="right"
            onToggleEnabled={(enabled) => onToggleEnabled && onToggleEnabled(rule.id, enabled)}
            onDuplicate={() => onDuplicate(rule)}
            onDelete={() => onDelete(rule.id)}
            onRunActions={() => onRunActions && onRunActions(rule)}
            onShowTraces={() => onShowTraces && onShowTraces(rule)}
            traceCount={traceCount}
            onMoreInfo={() => onMoreInfo && onMoreInfo(rule)}
            onEditSettings={() => onEditSettings && onEditSettings(rule)}
            onEditCategory={() => onEditCategory && onEditCategory(rule)}
          />
        </div>
      )}
    </div>
  );
};
