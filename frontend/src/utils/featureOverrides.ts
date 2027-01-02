import { Catalog, GitHubRepoConfig, Vehicle } from '../types/catalog';
import { FeatureOverridesConfig } from '../types/settings';
import { getSavedRepoConfig } from './githubHelper';

export interface VehicleFeatureMeta {
  id: string;
  label: string;
  description?: string;
}

export const KNOWN_VEHICLE_FEATURE_LABELS: Record<string, { label: string; description?: string }> = {
  heated_seats: { label: 'Heated Seats', description: 'Front or rear heated seating surfaces' },
  ventilated_seats: { label: 'Ventilated Seats', description: 'Front cooled / ventilated seating' },
  heated_wheel: { label: 'Heated Steering Wheel', description: 'Heated steering wheel rim' },
  power_tailgate: { label: 'Power Tailgate', description: 'Motorized smart liftgate / trunk' },
  camera_360: { label: '360 Camera', description: 'Surround View Monitor (SVM) cameras' },
  sunroof: { label: 'Sunroof', description: 'Power sunroof / vision roof' },
  preconditioning: { label: 'Battery Preconditioning', description: 'HV battery winter / DC fast-charge heater' },
  touch_bar: { label: 'Dual-Mode Touch Bar', description: 'Switchable climate / media capacitive bar' },
  v2l: { label: 'V2L (Vehicle-to-Load)', description: 'Interior or exterior AC power discharge' },
  asd: { label: 'Active Sound Design (ASD)', description: 'Virtual EV cabin sound generator' },
  hud: { label: 'Head-Up Display (HUD)', description: 'AR / windshield projection HUD' },
  rear_auto_windows: { label: 'Rear Auto Windows', description: 'Rear auto up/down safety windows (4-window CAN control)' },
};

export const FALLBACK_EQUIPPED_FEATURES: readonly string[] = [
  'heated_seats',
  'ventilated_seats',
  'heated_wheel',
  'power_tailgate',
  'camera_360',
  'sunroof',
  'preconditioning',
];

export function formatFeatureLabel(featureId: string): string {
  const known = KNOWN_VEHICLE_FEATURE_LABELS[featureId];
  if (known) return known.label;
  return featureId
    .split('_')
    .filter(Boolean)
    .map(part => (part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(' ');
}

export function normalizeFeatureOverrides(
  overrides?: FeatureOverridesConfig | null
): FeatureOverridesConfig {
  const add = Array.isArray(overrides?.add)
    ? Array.from(new Set(overrides.add.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)))
    : [];
  const remove = Array.isArray(overrides?.remove)
    ? Array.from(new Set(overrides.remove.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)))
    : [];
  return { add, remove };
}

/**
 * Resolve effective vehicle features as:
 *   (trim.features ∪ overrides.add) \ overrides.remove
 */
export function resolveEffectiveVehicleFeatures(
  vehicle?: Vehicle | null,
  overrides?: FeatureOverridesConfig | null
): Set<string> {
  const base =
    vehicle && Array.isArray(vehicle.features)
      ? vehicle.features
      : FALLBACK_EQUIPPED_FEATURES;

  const effective = new Set<string>(base);
  const norm = normalizeFeatureOverrides(overrides);

  for (const feat of norm.add) {
    effective.add(feat);
  }
  for (const feat of norm.remove) {
    effective.delete(feat);
  }

  return effective;
}

export interface FeatureOverrideDiff {
  added: string[];
  removed: string[];
  hasChanges: boolean;
  tokens: string[];
  summaryText: string;
}

/**
 * Compute the effective diff relative to a vehicle trim's catalog features.
 */
export function getEffectiveFeatureDiff(
  vehicle?: Vehicle | null,
  overrides?: FeatureOverridesConfig | null
): FeatureOverrideDiff {
  const baseSet = new Set<string>(vehicle && Array.isArray(vehicle.features) ? vehicle.features : []);
  const norm = normalizeFeatureOverrides(overrides);

  const added = norm.add.filter(f => !baseSet.has(f));
  const removed = norm.remove.filter(f => baseSet.has(f));

  const tokens = [
    ...added.map(f => `+${formatFeatureLabel(f)}`),
    ...removed.map(f => `-${formatFeatureLabel(f)}`),
  ];

  return {
    added,
    removed,
    hasChanges: added.length > 0 || removed.length > 0,
    tokens,
    summaryText: tokens.join(', '),
  };
}

/**
 * Toggle a single feature cleanly against the trim's base feature list, keeping
 * overrides minimal and free of redundant entries.
 */
export function toggleFeatureOverride(
  vehicle: Vehicle | null | undefined,
  currentOverrides: FeatureOverridesConfig | null | undefined,
  featureId: string,
  enabled: boolean
): FeatureOverridesConfig {
  const baseSet = new Set<string>(vehicle && Array.isArray(vehicle.features) ? vehicle.features : []);
  const norm = normalizeFeatureOverrides(currentOverrides);
  const addSet = new Set(norm.add);
  const removeSet = new Set(norm.remove);

  const inBase = baseSet.has(featureId);
  if (inBase) {
    addSet.delete(featureId);
    if (enabled) {
      removeSet.delete(featureId);
    } else {
      removeSet.add(featureId);
    }
  } else {
    removeSet.delete(featureId);
    if (enabled) {
      addSet.add(featureId);
    } else {
      addSet.delete(featureId);
    }
  }

  return {
    add: Array.from(addSet).sort(),
    remove: Array.from(removeSet).sort(),
  };
}

/**
 * Discover all vehicle features present in the catalog (vehicles + commands + options)
 * combined with any currently overridden feature IDs.
 */
export function getAllCatalogVehicleFeatures(
  catalog?: Catalog | null,
  overrides?: FeatureOverridesConfig | null
): VehicleFeatureMeta[] {
  const featureSet = new Set<string>();

  if (catalog?.vehicles) {
    for (const v of catalog.vehicles) {
      if (Array.isArray(v.features)) {
        for (const f of v.features) {
          if (f) featureSet.add(f);
        }
      }
    }
  }

  if (catalog?.commands) {
    for (const cmd of catalog.commands) {
      if (cmd.requires_feature) featureSet.add(cmd.requires_feature);
      if (Array.isArray(cmd.options)) {
        for (const opt of cmd.options) {
          if (opt.requires_feature) featureSet.add(opt.requires_feature);
        }
      }
    }
  }

  const norm = normalizeFeatureOverrides(overrides);
  for (const f of norm.add) featureSet.add(f);
  for (const f of norm.remove) featureSet.add(f);

  if (featureSet.size === 0) {
    for (const f of Object.keys(KNOWN_VEHICLE_FEATURE_LABELS)) {
      featureSet.add(f);
    }
  }

  return Array.from(featureSet)
    .map(id => ({
      id,
      label: formatFeatureLabel(id),
      description: KNOWN_VEHICLE_FEATURE_LABELS[id]?.description,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function buildVehicleWithOverrides(
  vehicle: Vehicle,
  overrides?: FeatureOverridesConfig | null
): Vehicle {
  const effective = Array.from(resolveEffectiveVehicleFeatures(vehicle, overrides)).sort();
  return {
    ...vehicle,
    features: effective,
  };
}

export function formatVehicleTrimDisplayName(vehicle?: Vehicle | null): string {
  if (!vehicle) return 'this trim';
  const parts = [vehicle.make, vehicle.model, vehicle.trim].filter(Boolean);
  const base = parts.join(' ').trim() || vehicle.name || vehicle.id;
  return vehicle.region ? `${base} (${vehicle.region.toUpperCase()})` : base;
}

export function buildTrimFeedbackIssueUrl(
  vehicle: Vehicle,
  overrides: FeatureOverridesConfig,
  catalogVersion?: string,
  repoConfig?: GitHubRepoConfig
): { title: string; body: string; url: string } {
  const config = repoConfig || getSavedRepoConfig();
  const diff = getEffectiveFeatureDiff(vehicle, overrides);
  const effectiveVehicle = buildVehicleWithOverrides(vehicle, overrides);
  const trimLabel = formatVehicleTrimDisplayName(vehicle);

  const title = `[Trim Features] ${trimLabel} (${diff.summaryText || 'Feature update'})`;

  const lines: string[] = [
    `## Vehicle Trim Feature Correction`,
    ``,
    `- **Vehicle ID:** \`${vehicle.id}\``,
    `- **Vehicle:** ${vehicle.make} ${vehicle.model} — ${vehicle.trim}`,
    `- **Region:** \`${vehicle.region}\``,
    `- **Platform Family:** \`${vehicle.family}\``,
    ...(catalogVersion ? [`- **Catalog Version:** \`${catalogVersion}\``] : []),
    ``,
    `### Feature Diff`,
    ...(diff.added.length > 0
      ? [`- **Added:** ${diff.added.map(f => `\`+${f}\` (${formatFeatureLabel(f)})`).join(', ')}`]
      : []),
    ...(diff.removed.length > 0
      ? [`- **Removed:** ${diff.removed.map(f => `\`-${f}\` (${formatFeatureLabel(f)})`).join(', ')}`]
      : []),
    ``,
    `### Updated Vehicle Entry (\`catalog/can_do_catalog.json\`)`,
    `\`\`\`json`,
    JSON.stringify(effectiveVehicle, null, 2),
    `\`\`\``,
    ``,
    `### Additional Notes (Model Year / Package)`,
    `<!-- Optional: add your model year or factory package name here -->`,
  ];

  const body = lines.join('\n');
  const url = `https://github.com/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;

  return { title, body, url };
}
