import React from 'react';
import { Spinner } from '@heroui/react';
import { Cable, Car } from 'lucide-react';
import type { Catalog, GitHubRepoConfig, Vehicle } from '../../types/catalog';
import type { CanTopologyConfig, FeatureOverridesConfig, UserPreferences } from '../../types/settings';
import type { SystemStatusSnapshot } from '../../utils/systemStatus';
import { CanBusWiringSection } from '../CanBusWiringSection';
import { RemoteRelaysCard, RemoteRelaysHeading } from '../relays/RemoteRelaysCard';
import { VehicleFeatureOverridesSection } from '../VehicleFeatureOverridesSection';

export interface VehicleWiringViewProps {
  catalog?: Catalog;
  status: SystemStatusSnapshot | null;
  localPrefs: UserPreferences;
  activeVehicle: Vehicle | null;
  selectedVehicleMake: string;
  selectedVehicleModel: string;
  availableVehicleMakes: string[];
  availableVehicleModels: string[];
  availableVehicleTrims: Vehicle[];
  currentTopology: CanTopologyConfig;
  effectiveMitmEnabled: boolean;
  wiringSaving: boolean;
  repoConfig?: GitHubRepoConfig;
  getApiUrl: (endpoint: string) => string;
  onSavePreferences: (updated: Partial<UserPreferences>) => void;
  onUpdateCanTopology: (nextTopology: CanTopologyConfig) => void;
  onToggleMitmBridge: (nextVal?: boolean) => void;
  onOpenContributeForTrim?: (vehicle: Vehicle, overrides: FeatureOverridesConfig) => void;
}

export const VehicleWiringView: React.FC<VehicleWiringViewProps> = ({
  catalog,
  status,
  localPrefs,
  activeVehicle,
  selectedVehicleMake,
  selectedVehicleModel,
  availableVehicleMakes,
  availableVehicleModels,
  availableVehicleTrims,
  currentTopology,
  effectiveMitmEnabled,
  wiringSaving,
  repoConfig,
  getApiUrl,
  onSavePreferences,
  onUpdateCanTopology,
  onToggleMitmBridge,
  onOpenContributeForTrim,
}) => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-separator">
        <div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Vehicle & CAN Wiring
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Select your car model and assign each CAN port to its vehicle bus
          </p>
        </div>
        {wiringSaving && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent shrink-0">
            <Spinner size="sm" />
            <span>Syncing to device...</span>
          </span>
        )}
      </div>

      {/* Section 1: Vehicle Trim & Equipped Features */}
      {catalog && catalog.vehicles && catalog.vehicles.length > 0 && (
        <section
          id="vehicle-trim-features-card"
          className="rounded-2xl dash-tactile-card p-4 sm:p-5 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Car className="w-4 h-4 text-accent" />
              <span>Vehicle Trim & Equipped Features</span>
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Select your trim and change any factory features that differ from the default list.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-muted">Manufacturer</label>
              <select
                value={selectedVehicleMake}
                onChange={e => {
                  const nextMake = e.target.value;
                  const candidates = catalog.vehicles.filter(v => (v.make || 'Universal') === nextMake);
                  if (candidates.length === 0) return;
                  const match = candidates.find(v => v.model === selectedVehicleModel) || candidates[0];
                  onSavePreferences({ vehicle_id: match.id, feature_overrides: { add: [], remove: [] } });
                }}
                className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
              >
                {availableVehicleMakes.map(m => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-muted">Model</label>
              <select
                value={selectedVehicleModel}
                onChange={e => {
                  const nextModel = e.target.value;
                  const candidates = catalog.vehicles.filter(
                    v => (v.make || 'Universal') === selectedVehicleMake && v.model === nextModel
                  );
                  if (candidates.length === 0) return;
                  const match = candidates.find(v => v.trim === activeVehicle?.trim) || candidates[0];
                  onSavePreferences({ vehicle_id: match.id, feature_overrides: { add: [], remove: [] } });
                }}
                className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
              >
                {availableVehicleModels.map(m => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-muted">Trim & Region</label>
              <select
                value={activeVehicle?.id || localPrefs.vehicle_id}
                onChange={e => {
                  onSavePreferences({
                    vehicle_id: e.target.value,
                    feature_overrides: { add: [], remove: [] },
                  });
                }}
                className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
              >
                {availableVehicleTrims.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.trim} ({v.region.toUpperCase()})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <VehicleFeatureOverridesSection
            vehicle={activeVehicle}
            catalog={catalog}
            overrides={localPrefs.feature_overrides}
            onChangeOverrides={nextOverrides =>
              onSavePreferences({ feature_overrides: nextOverrides })
            }
            repoConfig={repoConfig}
            onOpenContributeForTrim={onOpenContributeForTrim}
          />
        </section>
      )}

      {/* Section 2: CAN Bus Wiring & MITM Topology */}
      <section
        id="can-bus-wiring-card"
        className="rounded-2xl dash-tactile-card p-4 sm:p-5 space-y-4"
      >
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Cable className="w-4 h-4 text-accent" />
            <span>CAN bus wiring & in-line bridge (MITM)</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Assign each port to its vehicle bus. Controls that cannot send on a missing bus are turned off across the app.
          </p>
        </div>

        <CanBusWiringSection
          topology={currentTopology}
          mitmEnabled={effectiveMitmEnabled}
          can0Status={status?.can0}
          can1Status={status?.can1}
          mitmLockedBySniffer={Boolean(status?.sniffer_mode || status?.hardware_listen_only)}
          saving={wiringSaving}
          catalog={catalog}
          getApiUrl={getApiUrl}
          onChangeTopology={onUpdateCanTopology}
          onChangeMitmEnabled={onToggleMitmBridge}
        />
      </section>

      {/* Section 3: Remote BLE relays */}
      <section id="remote-relays-card" className="rounded-2xl dash-tactile-card p-4 sm:p-5 space-y-4">
        <RemoteRelaysHeading />
        <RemoteRelaysCard topology={currentTopology} onChangeTopology={onUpdateCanTopology} />
      </section>
    </div>
  );
};
