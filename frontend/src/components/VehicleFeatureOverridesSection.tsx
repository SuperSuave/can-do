import React, { useMemo, useState } from 'react';
import { Checkbox, Button } from '@heroui/react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Github,
  MessageSquarePlus,
  RotateCcw,
  Sliders,
} from 'lucide-react';
import { Catalog, GitHubRepoConfig, Vehicle } from '../types/catalog';
import { FeatureOverridesConfig } from '../types/settings';
import {
  buildTrimFeedbackIssueUrl,
  formatVehicleTrimDisplayName,
  getAllCatalogVehicleFeatures,
  getEffectiveFeatureDiff,
  resolveEffectiveVehicleFeatures,
  toggleFeatureOverride,
} from '../utils/featureOverrides';

export interface VehicleFeatureOverridesSectionProps {
  vehicle?: Vehicle | null;
  catalog?: Catalog | null;
  overrides?: FeatureOverridesConfig | null;
  onChangeOverrides: (next: FeatureOverridesConfig) => void;
  defaultExpanded?: boolean;
  repoConfig?: GitHubRepoConfig;
  onOpenContributeForTrim?: (vehicle: Vehicle, overrides: FeatureOverridesConfig) => void;
}

export const VehicleFeatureOverridesSection: React.FC<VehicleFeatureOverridesSectionProps> = ({
  vehicle,
  catalog,
  overrides,
  onChangeOverrides,
  defaultExpanded = false,
  repoConfig,
  onOpenContributeForTrim,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const allFeatures = useMemo(
    () => getAllCatalogVehicleFeatures(catalog, overrides),
    [catalog, overrides]
  );

  const effectiveSet = useMemo(
    () => resolveEffectiveVehicleFeatures(vehicle, overrides),
    [vehicle, overrides]
  );

  const baseSet = useMemo(
    () => new Set<string>(vehicle && Array.isArray(vehicle.features) ? vehicle.features : []),
    [vehicle]
  );

  const diff = useMemo(
    () => getEffectiveFeatureDiff(vehicle, overrides),
    [vehicle, overrides]
  );

  const trimName = useMemo(() => formatVehicleTrimDisplayName(vehicle), [vehicle]);

  const feedbackIssue = useMemo(() => {
    if (!vehicle || !diff.hasChanges) return null;
    return buildTrimFeedbackIssueUrl(
      vehicle,
      { add: diff.added, remove: diff.removed },
      catalog?.can_do_version,
      repoConfig
    );
  }, [vehicle, diff, catalog?.can_do_version, repoConfig]);

  if (!vehicle) return null;

  const handleToggle = (featureId: string, nextChecked: boolean) => {
    const updated = toggleFeatureOverride(vehicle, overrides, featureId, nextChecked);
    onChangeOverrides(updated);
  };

  const handleReset = () => {
    onChangeOverrides({ add: [], remove: [] });
  };

  return (
    <div className="rounded-2xl bg-surface-secondary border border-border overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(prev => !prev)}
        aria-expanded={expanded}
        className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-default-hover/60 transition cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Sliders className="w-3.5 h-3.5 text-accent shrink-0" />
          <span className="text-xs font-semibold text-foreground truncate">
            Customize equipped features
          </span>
          {diff.hasChanges && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-accent-soft text-accent-soft-foreground border border-accent/30 shrink-0">
              {diff.added.length + diff.removed.length} customized
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-muted font-mono">
            {effectiveSet.size}/{allFeatures.length}
          </span>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-muted" />
          ) : (
            <ChevronDown className="w-4 h-4 text-muted" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="px-4 pb-4 pt-2 border-t border-separator space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
            <span>
              Check equipment installed on your vehicle. Overrides apply to Dashboard controls and Automation compatibility.
            </span>
            {diff.hasChanges && (
              <Button
                variant="ghost"
                size="sm"
                onPress={handleReset}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted hover:text-foreground h-auto py-0.5 px-1.5"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset to trim defaults</span>
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {allFeatures.map(feat => {
              const isChecked = effectiveSet.has(feat.id);
              const isAdded = !baseSet.has(feat.id) && isChecked;
              const isRemoved = baseSet.has(feat.id) && !isChecked;

              return (
                <div
                  key={feat.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border transition ${
                    isAdded
                      ? 'bg-success-soft/40 border-success/40'
                      : isRemoved
                      ? 'bg-warning-soft/40 border-warning/40'
                      : 'bg-surface border-border'
                  }`}
                >
                  <Checkbox
                    isSelected={isChecked}
                    onChange={checked => handleToggle(feat.id, checked)}
                    aria-label={feat.label}
                    className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0"
                  >
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground truncate">
                        {feat.label}
                      </div>
                      {feat.description && (
                        <div className="text-[11px] text-muted truncate">
                          {feat.description}
                        </div>
                      )}
                    </div>
                  </Checkbox>

                  {isAdded && (
                    <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-success-soft text-success border border-success/40 shrink-0">
                      +Added
                    </span>
                  )}
                  {isRemoved && (
                    <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-warning-soft text-warning-soft-foreground border border-warning/40 shrink-0">
                      -Removed
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Trim Catalog Feedback Prompt when any feature override is active */}
      {diff.hasChanges && feedbackIssue && (
        <div className="px-4 py-3 border-t border-accent/30 bg-accent-soft/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <div className="flex items-start gap-2 min-w-0">
            <MessageSquarePlus className="w-4 h-4 text-accent shrink-0 mt-0.5" />
            <p className="text-foreground leading-snug">
              Looks like we missed something for{' '}
              <strong className="font-bold">{trimName}</strong>{' '}
              (<code className="font-mono text-[11px] text-accent font-semibold">{diff.summaryText}</code>).
              Let us know!
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenContributeForTrim && (
              <Button
                variant="outline"
                size="sm"
                onPress={() => onOpenContributeForTrim(vehicle, { add: diff.added, remove: diff.removed })}
                className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-tertiary text-foreground border border-border text-[11px] font-semibold inline-flex items-center gap-1"
              >
                <span>Open Contribute</span>
              </Button>
            )}
            <a
              href={feedbackIssue.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground text-[11px] font-bold transition shadow-sm whitespace-nowrap"
            >
              <Github className="w-3.5 h-3.5" />
              <span>Report Trim Diff</span>
              <ExternalLink className="w-3 h-3 opacity-80" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
