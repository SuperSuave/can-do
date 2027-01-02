import React, { useState, useMemo, useEffect } from 'react';
import {
  Button,
  Tabs,
  Switch,
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
  ModalHeader,
  ModalHeading,
  ModalBody,
  ModalFooter
} from '@heroui/react';
import { Catalog, GitHubRepoConfig, Vehicle } from '../types/catalog';
import {
  UserPreferences,
  UpdatePolicy,
  DEFAULT_USER_PREFERENCES,
  CanTopologyConfig,
  FeatureOverridesConfig,
  normalizeCanTopology,
} from '../types/settings';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';
import {
  OnboardingWifiConfig,
  normalizeOnboardingWifi,
  validateWifiCredentials,
} from '../utils/networkSwitch';
import { formatPlatformFamily } from '../utils/catalogUtils';
import { STANDARD_TIMEZONES, detectBrowserTimezone, getTimezoneLabel } from '../utils/timezone';
import { getChannelChipSummary, isMitmEligible } from '../utils/busTopology';
import {
  formatFeatureLabel,
  getEffectiveFeatureDiff,
  normalizeFeatureOverrides,
  resolveEffectiveVehicleFeatures,
} from '../utils/featureOverrides';
import { CanBusWiringSection, CanPortHardwareInfo } from './CanBusWiringSection';
import { VehicleFeatureOverridesSection } from './VehicleFeatureOverridesSection';
import { useRelays } from './relays/useRelays';
import { getOnboardingRelayHint } from '../utils/onboardingRelayHint';
import {
  Bluetooth,
  Car,
  Cable,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Wifi,
  Sparkles,
  Shield,
  Clock,
  Home,
  ExternalLink,
  ArrowRight,
  Gauge,
  Sliders,
  Bell,
  RefreshCw,
  AlertTriangle,
  Eye,
  EyeOff,
  Smartphone,
  X
} from 'lucide-react';

interface OnboardingScanResult {
  ssid: string;
  rssi: number;
  authmode: number;
}

interface OnboardingWizardModalProps {
  isOpen: boolean;
  catalog: Catalog;
  initialPreferences?: UserPreferences;
  repoConfig?: GitHubRepoConfig;
  onOpenContributeForTrim?: (vehicle: Vehicle, overrides: FeatureOverridesConfig) => void;
  onComplete: (preferences: UserPreferences, wifiConfig?: OnboardingWifiConfig | null) => void | Promise<void>;
  onClose: () => void;
}

export function OnboardingWizardModal({
  isOpen,
  catalog,
  initialPreferences = DEFAULT_USER_PREFERENCES,
  repoConfig,
  onOpenContributeForTrim,
  onComplete,
  onClose,
}: OnboardingWizardModalProps) {
  const [step, setStep] = useState<number>(1);
  const [vehicleId, setVehicleId] = useState<string>(initialPreferences.vehicle_id || 'ev6_gtline');
  const [featureOverrides, setFeatureOverrides] = useState<FeatureOverridesConfig>(() =>
    normalizeFeatureOverrides(initialPreferences.feature_overrides)
  );
  const [unitSystem, setUnitSystem] = useState<'imperial' | 'metric'>(initialPreferences.unit_system || 'imperial');
  const [timezone, setTimezone] = useState<string>(() => {
    if (initialPreferences.onboarding_completed && initialPreferences.timezone) {
      return initialPreferences.timezone;
    }
    return initialPreferences.timezone && initialPreferences.timezone !== 'UTC'
      ? initialPreferences.timezone
      : detectBrowserTimezone();
  });

  // CAN Bus Wiring & MITM
  const [canTopology, setCanTopology] = useState<CanTopologyConfig>(() =>
    normalizeCanTopology(initialPreferences.can_topology, initialPreferences.mitm_bridge_enabled)
  );
  const [mitmBridgeEnabled, setMitmBridgeEnabled] = useState<boolean>(() => {
    const norm = normalizeCanTopology(initialPreferences.can_topology, initialPreferences.mitm_bridge_enabled);
    return Boolean(initialPreferences.mitm_bridge_enabled) && isMitmEligible(norm);
  });
  const [can0Status, setCan0Status] = useState<CanPortHardwareInfo | null>(null);
  const [can1Status, setCan1Status] = useState<CanPortHardwareInfo | null>(null);
  const relaySnapshot = useRelays();

  const relayWiringHint = useMemo(
    () =>
      getOnboardingRelayHint({
        topology: canTopology,
        pairedCount: relaySnapshot?.paired_relays?.length ?? 0,
        discoveredCount: relaySnapshot?.discovered_relays?.length ?? 0,
      }),
    [canTopology, relaySnapshot]
  );

  // Wi-Fi inputs (strictly held in wizard state until Step 6 completion — never switches mid-onboarding)
  const [wifiSsid, setWifiSsid] = useState<string>('');
  const [wifiPassword, setWifiPassword] = useState<string>('');
  const [showWifiPassword, setShowWifiPassword] = useState<boolean>(false);
  const [wifiScanResults, setWifiScanResults] = useState<OnboardingScanResult[]>([]);
  const [wifiScanning, setWifiScanning] = useState<boolean>(false);
  const [wifiScanNotice, setWifiScanNotice] = useState<string | null>(null);
  const [isFinishing, setIsFinishing] = useState<boolean>(false);

  // Update preferences
  const [updatePolicy, setUpdatePolicy] = useState<UpdatePolicy>(initialPreferences.update_policy || 'prompt');
  const [updateFirmware, setUpdateFirmware] = useState<boolean>(initialPreferences.update_components.firmware);
  const [updateCatalog, setUpdateCatalog] = useState<boolean>(initialPreferences.update_components.catalog);
  const [updateFrontend, setUpdateFrontend] = useState<boolean>(initialPreferences.update_components.frontend);
  const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(initialPreferences.update_schedule.enabled);
  const [scheduleTime, setScheduleTime] = useState<string>(initialPreferences.update_schedule.time || '03:00');

  // Probe live hardware capabilities (fd_capable) when modal opens; stay offline preview if unreachable
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2500);

    fetch('/api/system/status', { signal: controller.signal })
      .then(async res => {
        if (!res.ok) return null;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) return null;
        return res.json();
      })
      .then(data => {
        if (cancelled || !data || typeof data !== 'object') return;
        if (data.can0 && typeof data.can0 === 'object') {
          setCan0Status(data.can0 as CanPortHardwareInfo);
        }
        if (data.can1 && typeof data.can1 === 'object') {
          setCan1Status(data.can1 as CanPortHardwareInfo);
        }
      })
      .catch(() => {
        // Offline preview: keep can0Status / can1Status null so fd_capable === undefined
      })
      .finally(() => {
        window.clearTimeout(timer);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen]);

  // Active vehicle helper
  const selectedVehicle = useMemo(() => {
    return catalog.vehicles?.find((v) => v.id === vehicleId) || catalog.vehicles?.[0];
  }, [catalog.vehicles, vehicleId]);

  const selectedMake = selectedVehicle?.make || 'Universal';
  const selectedModel = selectedVehicle?.model || '';

  // 1. Available Makes
  const availableMakes = useMemo(() => {
    const makes = new Set(catalog.vehicles?.map(v => v.make || 'Universal') || []);
    return Array.from(makes).sort();
  }, [catalog.vehicles]);

  // 2. Available Models for current Make
  const availableModels = useMemo(() => {
    const models = new Set(
      catalog.vehicles
        ?.filter(v => (v.make || 'Universal') === selectedMake)
        .map(v => v.model) || []
    );
    return Array.from(models).sort();
  }, [catalog.vehicles, selectedMake]);

  // 3. Available Trims for current Make & Model
  const availableTrims = useMemo(() => {
    return (
      catalog.vehicles?.filter(
        v => (v.make || 'Universal') === selectedMake && v.model === selectedModel
      ) || []
    );
  }, [catalog.vehicles, selectedMake, selectedModel]);

  const handleSelectVehicleId = (nextId: string) => {
    if (nextId !== vehicleId) {
      setVehicleId(nextId);
      setFeatureOverrides({ add: [], remove: [] });
    }
  };

  const handleMakeChange = (newMake: string) => {
    const candidates = catalog.vehicles?.filter(v => (v.make || 'Universal') === newMake) || [];
    if (candidates.length === 0) return;
    const matchingModel = candidates.find(v => v.model === selectedModel);
    handleSelectVehicleId((matchingModel || candidates[0]).id);
  };

  const handleModelChange = (newModel: string) => {
    const candidates = catalog.vehicles?.filter(
      v => (v.make || 'Universal') === selectedMake && v.model === newModel
    ) || [];
    if (candidates.length === 0) return;
    const matchingTrim = candidates.find(v => v.trim === selectedVehicle?.trim);
    handleSelectVehicleId((matchingTrim || candidates[0]).id);
  };

  const effectiveFeatureList = useMemo(
    () => Array.from(resolveEffectiveVehicleFeatures(selectedVehicle, featureOverrides)),
    [selectedVehicle, featureOverrides]
  );

  const featureDiff = useMemo(
    () => getEffectiveFeatureDiff(selectedVehicle, featureOverrides),
    [selectedVehicle, featureOverrides]
  );

  const wifiValidationError = useMemo(
    () => validateWifiCredentials(wifiSsid, wifiPassword),
    [wifiSsid, wifiPassword]
  );

  const pendingWifiConfig = useMemo(
    () => normalizeOnboardingWifi(wifiSsid, wifiPassword, 100),
    [wifiSsid, wifiPassword]
  );

  const handleScanNearbyWifi = async () => {
    setWifiScanning(true);
    setWifiScanNotice(null);
    try {
      const base = resolveDeviceBaseUrl();
      const res = await fetch(`${base}/api/wifi/scan`, { cache: 'no-store' });
      if (!res.ok) {
        setWifiScanNotice('Could not scan for Wi-Fi networks right now. Type your 2.4 GHz network name manually.');
        return;
      }
      const data = await res.json();
      const list: OnboardingScanResult[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.results)
          ? data.results
          : [];
      setWifiScanResults(list);
      if (list.length === 0) {
        setWifiScanNotice(
          data?.scanning
            ? 'Scan started on the device. Click Scan again in a few seconds to load results.'
            : 'No 2.4 GHz networks found yet. Try again or type your network name manually.'
        );
      }
    } catch {
      setWifiScanNotice('Scan is not available in offline preview. Type your network name manually.');
    } finally {
      setWifiScanning(false);
    }
  };

  if (!isOpen) return null;

  const handleFinish = async () => {
    if (isFinishing || wifiValidationError) return;
    setIsFinishing(true);
    try {
      const effectiveMitm = Boolean(mitmBridgeEnabled) && isMitmEligible(canTopology);
      const finalPrefs: UserPreferences = {
        ...initialPreferences,
        onboarding_completed: true,
        vehicle_id: vehicleId,
        feature_overrides: normalizeFeatureOverrides(featureOverrides),
        unit_system: unitSystem,
        timezone: timezone,
        can_topology: canTopology,
        mitm_bridge_enabled: effectiveMitm,
        update_policy: updatePolicy,
        update_components: {
          firmware: updateFirmware,
          catalog: updateCatalog,
          frontend: updateFrontend,
          relays: initialPreferences.update_components.relays ?? true,
        },
        update_schedule: {
          enabled: scheduleEnabled,
          time: scheduleTime,
        },
        ha_prompt_dismissed: true,
        last_update_check: new Date().toISOString(),
      };
      await onComplete(finalPrefs, pendingWifiConfig);
    } finally {
      setIsFinishing(false);
    }
  };

  const stepsTotal = 6;
  const wiringSummary = getChannelChipSummary(canTopology, mitmBridgeEnabled, can0Status, can1Status);

  return (
    <Modal isOpen={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-sm">
        <ModalContainer placement="top" scroll="inside" className="w-full p-3 pt-4 sm:p-6 sm:pt-10">
          <ModalDialog className="relative w-full max-w-2xl rounded-3xl bg-overlay border border-border shadow-overlay flex flex-col max-h-full overflow-hidden text-overlay-foreground p-0">
            {/* Header with Progress Steps */}
            <ModalHeader className="relative p-5 sm:p-6 pr-14 sm:pr-16 border-b border-separator bg-surface flex flex-row items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-accent-soft border border-accent/30 flex items-center justify-center text-accent shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <ModalHeading className="text-base sm:text-lg font-bold text-foreground tracking-tight">
                    Welcome to CAN Do
                  </ModalHeading>
                  <p className="text-xs text-muted">
                    Quick Setup &bull; Step {step} of {stepsTotal}
                  </p>
                </div>
              </div>
              <Button
                isIconOnly
                variant="secondary"
                size="sm"
                onPress={onClose}
                aria-label="Close setup"
                className="absolute top-4 right-4 z-20 w-8 h-8 min-w-0 p-0 rounded-full text-muted hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </Button>
            </ModalHeader>

            {/* Progress Bar */}
            <div className="w-full bg-surface-secondary h-1">
              <div
                className="bg-accent h-1 transition duration-300"
                style={{ width: `${(step / stepsTotal) * 100}%` }}
              />
            </div>

            {/* Wizard Step Tabs Navigation */}
            <div className="px-4 sm:px-6 py-2.5 border-b border-separator bg-surface">
              <Tabs
                selectedKey={String(step)}
                onSelectionChange={key => setStep(Number(key))}
                aria-label="Onboarding Wizard Steps"
              >
                <Tabs.ListContainer className="p-1 rounded-2xl overflow-x-auto no-scrollbar">
                  <Tabs.List className="gap-0.5 flex-nowrap w-full">
                    <Tabs.Tab
                      id="1"
                      className={`relative flex items-center justify-center gap-1 flex-1 px-1.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold cursor-pointer transition-colors ${step === 1 ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                        }`}
                    >
                      <Car className={`w-3.5 h-3.5 shrink-0 ${step === 1 ? 'text-accent' : 'text-muted'}`} />
                      <span className="truncate">1. Vehicle</span>
                      <Tabs.Indicator className="rounded-xl" />
                    </Tabs.Tab>

                    <Tabs.Tab
                      id="2"
                      className={`relative flex items-center justify-center gap-1 flex-1 px-1.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold cursor-pointer transition-colors ${step === 2 ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                        }`}
                    >
                      <Cable className={`w-3.5 h-3.5 shrink-0 ${step === 2 ? 'text-accent' : 'text-muted'}`} />
                      <span className="truncate">2. Wiring</span>
                      <Tabs.Indicator className="rounded-xl" />
                    </Tabs.Tab>

                    <Tabs.Tab
                      id="3"
                      className={`relative flex items-center justify-center gap-1 flex-1 px-1.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold cursor-pointer transition-colors ${step === 3 ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                        }`}
                    >
                      <Wifi className={`w-3.5 h-3.5 shrink-0 ${step === 3 ? 'text-accent' : 'text-muted'}`} />
                      <span className="truncate">3. Wi-Fi</span>
                      <Tabs.Indicator className="rounded-xl" />
                    </Tabs.Tab>

                    <Tabs.Tab
                      id="4"
                      className={`relative flex items-center justify-center gap-1 flex-1 px-1.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold cursor-pointer transition-colors ${step === 4 ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                        }`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${step === 4 ? 'text-accent' : 'text-muted'}`} />
                      <span className="truncate">4. Updates</span>
                      <Tabs.Indicator className="rounded-xl" />
                    </Tabs.Tab>

                    <Tabs.Tab
                      id="5"
                      className={`relative flex items-center justify-center gap-1 flex-1 px-1.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold cursor-pointer transition-colors ${step === 5 ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                        }`}
                    >
                      <Smartphone className={`w-3.5 h-3.5 shrink-0 ${step === 5 ? 'text-accent' : 'text-muted'}`} />
                      <span className="truncate">5. Companions</span>
                      <Tabs.Indicator className="rounded-xl" />
                    </Tabs.Tab>

                    <Tabs.Tab
                      id="6"
                      className={`relative flex items-center justify-center gap-1 flex-1 px-1.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold cursor-pointer transition-colors ${step === 6 ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                        }`}
                    >
                      <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${step === 6 ? 'text-success' : 'text-muted'}`} />
                      <span className="truncate">6. Review</span>
                      <Tabs.Indicator className="rounded-xl" />
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            </div>

            {/* Modal Body */}
            <ModalBody className="p-5 sm:p-7 overflow-y-auto flex-1 space-y-6">

              {/* =========================================================
              STEP 1: Vehicle Selection & Unit System
             ========================================================= */}
              {step === 1 && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-foreground flex items-center gap-2">
                      <Car className="w-4 h-4 text-accent" />
                      Select Your Vehicle & Preferred Units
                    </h3>
                  </div>

                  {/* Make / Model / Trim Cascading Selectors */}
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-foreground flex items-center justify-between">
                      <span>Vehicle Specification</span>
                      <span className="text-[11px] font-normal text-muted">
                        Select Make, Model, and Trim Variant
                      </span>
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {/* 1. Manufacturer / Make */}
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted">Manufacturer</label>
                        <select
                          value={selectedMake}
                          onChange={(e) => handleMakeChange(e.target.value)}
                          className="w-full px-3 py-2.5 rounded-xl bg-surface-secondary border border-border text-xs sm:text-sm text-foreground focus:outline-none focus:border-focus transition"
                        >
                          {availableMakes.map((m) => (
                            <option key={m} value={m} className="bg-overlay text-overlay-foreground">
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* 2. Model */}
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted">Model</label>
                        <select
                          value={selectedModel}
                          onChange={(e) => handleModelChange(e.target.value)}
                          className="w-full px-3 py-2.5 rounded-xl bg-surface-secondary border border-border text-xs sm:text-sm text-foreground focus:outline-none focus:border-focus transition"
                        >
                          {availableModels.map((m) => (
                            <option key={m} value={m} className="bg-overlay text-overlay-foreground">
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* 3. Trim & Region */}
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted">Trim & Region</label>
                        <select
                          value={vehicleId}
                          onChange={(e) => handleSelectVehicleId(e.target.value)}
                          className="w-full px-3 py-2.5 rounded-xl bg-surface-secondary border border-border text-xs sm:text-sm text-foreground focus:outline-none focus:border-focus transition"
                        >
                          {availableTrims.map((v) => (
                            <option key={v.id} value={v.id} className="bg-overlay text-overlay-foreground">
                              {v.trim} ({v.region.toUpperCase()})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Vehicle Badge & Features Preview */}
                  {selectedVehicle && (
                    <div className="space-y-3">
                      <div className="p-4 rounded-2xl dash-tactile-well flex flex-col sm:flex-row items-center gap-4">
                        <div className="w-full sm:w-28 h-20 flex flex-col items-center justify-center dash-tactile-btn rounded-xl p-2 text-accent gap-1.5 shrink-0">
                          <Car className="w-8 h-8" />
                          <span className="text-[11px] font-bold uppercase tracking-wider text-muted font-mono">
                            {selectedVehicle.make}
                          </span>
                        </div>
                        <div className="space-y-1.5 text-center sm:text-left flex-1 min-w-0">
                          <div className="text-xs font-bold text-foreground uppercase tracking-wider">
                            {selectedVehicle.make} {selectedVehicle.model} {selectedVehicle.trim}
                          </div>
                          <div className="text-[11px] text-muted">
                            Platform: <span className="font-mono text-accent" title={selectedVehicle.family}>{formatPlatformFamily(selectedVehicle.family)}</span>
                          </div>
                          <div className="flex flex-wrap gap-1 justify-center sm:justify-start pt-1">
                            {effectiveFeatureList.slice(0, 4).map((f) => (
                              <span key={f} className="px-2 py-0.5 rounded-full text-[11px] bg-accent-soft text-accent-soft-foreground border border-accent/30">
                                {formatFeatureLabel(f)}
                              </span>
                            ))}
                            {effectiveFeatureList.length > 4 && (
                              <span className="px-2 py-0.5 rounded-full text-[11px] bg-surface-tertiary text-muted border border-border">
                                +{effectiveFeatureList.length - 4} more
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <VehicleFeatureOverridesSection
                        vehicle={selectedVehicle}
                        catalog={catalog}
                        overrides={featureOverrides}
                        onChangeOverrides={setFeatureOverrides}
                        repoConfig={repoConfig}
                        onOpenContributeForTrim={onOpenContributeForTrim}
                      />
                    </div>
                  )}

                  {/* Unit System Tabs */}
                  <div className="space-y-2 pt-6 border-t border-separator">
                    <label className="text-xs font-semibold text-foreground flex items-center gap-2">
                      <Gauge className="w-3.5 h-3.5 text-accent" />
                      Measurement System
                    </label>
                    <Tabs
                      selectedKey={unitSystem}
                      onSelectionChange={key => setUnitSystem(key as 'imperial' | 'metric')}
                      aria-label="Measurement Units"
                      className="w-full"
                    >
                      <Tabs.ListContainer className="p-1.5 rounded-2xl w-full">
                        <Tabs.List className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 w-full">
                          <Tabs.Tab
                            id="imperial"
                            className={`relative h-auto min-h-9 px-3.5 py-2 rounded-xl text-left cursor-pointer transition-colors ${unitSystem === 'imperial'
                              ? 'text-segment-foreground'
                              : 'text-muted hover:text-foreground'
                              }`}
                          >
                            <div className="relative z-10 flex items-center justify-between gap-2 w-full">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`text-xs font-bold leading-none transition-colors ${unitSystem === 'imperial' ? 'text-segment-foreground' : 'text-muted'
                                    }`}
                                >
                                  Imperial
                                </span>
                                <span
                                  className={`text-[11px] font-mono leading-none transition-colors truncate ${unitSystem === 'imperial' ? 'text-accent font-semibold' : 'text-muted'
                                    }`}
                                >
                                  MPH &middot; &deg;F &middot; PSI
                                </span>
                              </div>
                              {unitSystem === 'imperial' && (
                                <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />
                              )}
                            </div>
                            <Tabs.Indicator className="rounded-xl" />
                          </Tabs.Tab>

                          <Tabs.Tab
                            id="metric"
                            className={`relative h-auto min-h-9 px-3.5 py-2 rounded-xl text-left cursor-pointer transition-colors ${unitSystem === 'metric'
                              ? 'text-segment-foreground'
                              : 'text-muted hover:text-foreground'
                              }`}
                          >
                            <div className="relative z-10 flex items-center justify-between gap-2 w-full">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`text-xs font-bold leading-none transition-colors ${unitSystem === 'metric' ? 'text-segment-foreground' : 'text-muted'
                                    }`}
                                >
                                  Metric
                                </span>
                                <span
                                  className={`text-[11px] font-mono leading-none transition-colors truncate ${unitSystem === 'metric' ? 'text-accent font-semibold' : 'text-muted'
                                    }`}
                                >
                                  km/h &middot; &deg;C &middot; Bar/kPa
                                </span>
                              </div>
                              {unitSystem === 'metric' && (
                                <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />
                              )}
                            </div>
                            <Tabs.Indicator className="rounded-xl" />
                          </Tabs.Tab>
                        </Tabs.List>
                      </Tabs.ListContainer>
                    </Tabs>
                  </div>

                  {/* System Timezone */}
                  <div className="space-y-2 pt-6 border-t border-separator">
                    <label className="text-xs font-semibold text-foreground flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-accent" />
                      Local Timezone
                    </label>
                    <p className="text-xs text-muted">
                      Used for scheduled automations, quiet hours, and daylight saving time.
                    </p>
                    <select
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      className="w-full px-4 py-3 rounded-xl bg-surface-secondary border border-border text-sm text-foreground focus:outline-none focus:border-focus transition"
                    >
                      {STANDARD_TIMEZONES.map((tz) => (
                        <option key={tz.id} value={tz.id} className="bg-overlay text-overlay-foreground">
                          {tz.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* =========================================================
              STEP 2: CAN Bus Wiring & MITM Bridge
             ========================================================= */}
              {step === 2 && (
                <div className="space-y-5">
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-foreground flex items-center gap-2">
                      <Cable className="w-4 h-4 text-accent" />
                      CAN Bus Wiring
                    </h3>
                    <p className="text-xs text-muted mt-1">
                      Select the vehicle buses wired to CAN 0 and CAN 1. CAN Do sends each command to the correct port and warns you if a bus or in-line bridge (MITM) is missing.
                    </p>
                  </div>

                  <CanBusWiringSection
                    topology={canTopology}
                    mitmEnabled={mitmBridgeEnabled}
                    can0Status={can0Status}
                    can1Status={can1Status}
                    catalog={catalog}
                    onChangeTopology={setCanTopology}
                    onChangeMitmEnabled={setMitmBridgeEnabled}
                  />

                  <div className="p-3.5 rounded-xl dash-tactile-well flex items-start gap-2.5 text-muted text-xs leading-relaxed">
                    <Bluetooth className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="space-y-1">
                      <p>
                        <strong className="text-foreground font-semibold">{relayWiringHint.title}</strong>{' '}
                        {relayWiringHint.body}
                      </p>
                      {relayWiringHint.liveStatus && (
                        <p className="text-[11px] font-medium text-accent">
                          {relayWiringHint.liveStatus}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* =========================================================
              STEP 3: Wi-Fi Setup
             ========================================================= */}
              {step === 3 && (
                <div className="space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                    <div>
                      <h3 className="text-sm sm:text-base font-semibold text-foreground flex items-center gap-2">
                        <Wifi className="w-4 h-4 text-accent" />
                        Wi-Fi Connection
                      </h3>
                      <p className="text-xs text-muted mt-1">
                        Connect CAN Do to your home 2.4 GHz Wi-Fi or mobile hotspot for Home Assistant and over-the-air updates.
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onPress={handleScanNearbyWifi}
                      isDisabled={wifiScanning}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-foreground"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-accent ${wifiScanning ? 'animate-spin' : ''}`} />
                      <span>{wifiScanning ? 'Scanning...' : 'Scan Nearby'}</span>
                    </Button>
                  </div>

                  <div className="p-4 rounded-2xl dash-tactile-well space-y-4">
                    <div className="space-y-1.5">
                      <label htmlFor="onboarding-wifi-ssid" className="text-xs font-medium text-foreground block">
                        Network name
                      </label>
                      <input
                        id="onboarding-wifi-ssid"
                        type="text"
                        value={wifiSsid}
                        onChange={(e) => setWifiSsid(e.target.value)}
                        placeholder="e.g. Home_Garage_2.4G"
                        autoComplete="off"
                        className="w-full px-3.5 py-2.5 rounded-xl border text-xs text-foreground placeholder:text-field-placeholder focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="onboarding-wifi-password" className="text-xs font-medium text-foreground block">
                        Wi-Fi Password
                      </label>
                      <div className="relative">
                        <input
                          id="onboarding-wifi-password"
                          type={showWifiPassword ? 'text' : 'password'}
                          value={wifiPassword}
                          onChange={(e) => setWifiPassword(e.target.value)}
                          placeholder="Wi-Fi password (leave blank for an open network)"
                          autoComplete="new-password"
                          className="w-full px-3.5 py-2.5 pr-10 rounded-xl border text-xs text-foreground placeholder:text-field-placeholder focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowWifiPassword((prev) => !prev)}
                          aria-label={showWifiPassword ? 'Hide Wi-Fi password' : 'Show Wi-Fi password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-muted hover:text-foreground transition"
                        >
                          {showWifiPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    {wifiValidationError && (
                      <div
                        role="alert"
                        className="p-2.5 rounded-xl bg-danger-soft border border-danger/40 text-danger-soft-foreground text-xs flex items-start gap-2"
                      >
                        <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                        <span>{wifiValidationError}</span>
                      </div>
                    )}
                  </div>

                  {/* Optional Scanned Networks Quick-Pick */}
                  {wifiScanResults.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Nearby 2.4 GHz networks (click to fill in)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto p-1 -mx-1">
                        {wifiScanResults.map((net, idx) => (
                          <button
                            key={`${net.ssid}-${idx}`}
                            type="button"
                            onClick={() => setWifiSsid(net.ssid)}
                            className={`p-2.5 rounded-xl text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                              wifiSsid.trim() === net.ssid
                                ? 'dash-tactile-btn ring-1 ring-accent/60 text-foreground'
                                : 'dash-tactile-btn text-foreground'
                            }`}
                          >
                            <span className="font-semibold truncate">{net.ssid}</span>
                            <span className="font-mono text-[11px] text-muted shrink-0">
                              {net.rssi} dBm
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {wifiScanNotice && (
                    <p className="text-xs text-muted px-1">{wifiScanNotice}</p>
                  )}

                  <div className="p-3.5 rounded-xl dash-tactile-well flex items-start gap-2.5 text-muted text-xs">
                    <Shield className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                    <span>
                      <b className="text-foreground">No network nearby right now?</b> Leave these fields blank to skip. CAN Do will keep working in built-in hotspot mode (<code className="text-accent font-mono">192.168.4.1</code>).
                    </span>
                  </div>
                </div>
              )}

              {/* =========================================================
              STEP 4: Opt-in Update Preferences & Scheduling
             ========================================================= */}
              {step === 4 && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-foreground flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-accent" />
                      Update Policy
                    </h3>
                    <p className="text-xs text-muted mt-1">
                      CAN Do can update without a PC. Choose how you would like updates to be handled.
                    </p>
                  </div>

                  {/* 3 Main Policies */}
                  <div className="space-y-2.5" role="radiogroup" aria-label="Update policy">
                    {/* Policy 1: Full Auto */}
                    <button
                      type="button"
                      role="radio"
                      aria-checked={updatePolicy === 'auto'}
                      onClick={() => setUpdatePolicy('auto')}
                      className={`w-full text-left p-3.5 rounded-2xl cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${updatePolicy === 'auto'
                        ? 'dash-tactile-btn ring-1 ring-accent/65 text-foreground'
                        : 'dash-tactile-btn text-muted hover:text-foreground'
                        }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 font-bold text-xs text-foreground">
                          <Sparkles className="w-4 h-4 text-accent" />
                          <span>Automatic updates</span>
                        </div>
                        {updatePolicy === 'auto' && <CheckCircle2 className="w-4 h-4 text-accent" />}
                      </div>
                      <p className="text-xs text-muted mt-1">
                        Checks for and installs updates at night when connected to Wi-Fi.
                      </p>
                    </button>

                    {/* Policy 2: Prompt When Available */}
                    <button
                      type="button"
                      role="radio"
                      aria-checked={updatePolicy === 'prompt'}
                      onClick={() => setUpdatePolicy('prompt')}
                      className={`w-full text-left p-3.5 rounded-2xl cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${updatePolicy === 'prompt'
                        ? 'dash-tactile-btn ring-1 ring-accent/65 text-foreground'
                        : 'dash-tactile-btn text-muted hover:text-foreground'
                        }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 font-bold text-xs text-foreground">
                          <Bell className="w-4 h-4 text-success" />
                          <span>Tell me when updates are ready (Recommended)</span>
                        </div>
                        {updatePolicy === 'prompt' && <CheckCircle2 className="w-4 h-4 text-accent" />}
                      </div>
                      <p className="text-xs text-muted mt-1">
                        Checks in the background and shows a banner on the dashboard. Installs only after you agree.
                      </p>
                    </button>

                    {/* Policy 3: Manual Only */}
                    <button
                      type="button"
                      role="radio"
                      aria-checked={updatePolicy === 'manual'}
                      onClick={() => setUpdatePolicy('manual')}
                      className={`w-full text-left p-3.5 rounded-2xl cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${updatePolicy === 'manual'
                        ? 'dash-tactile-btn ring-1 ring-accent/65 text-foreground'
                        : 'dash-tactile-btn text-muted hover:text-foreground'
                        }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 font-bold text-xs text-foreground">
                          <Sliders className="w-4 h-4 text-muted" />
                          <span>Check manually only</span>
                        </div>
                        {updatePolicy === 'manual' && <CheckCircle2 className="w-4 h-4 text-accent" />}
                      </div>
                      <p className="text-xs text-muted mt-1">
                        Turns off automatic checks. You can check for updates yourself at any time from Settings.
                      </p>
                    </button>
                  </div>

                  {/* Granular Component Selection (if not manual) */}
                  {updatePolicy !== 'manual' && (
                    <div className="p-4 rounded-2xl dash-tactile-well space-y-3">
                      <div className="text-xs font-semibold text-foreground">
                        Include in updates:
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <Switch
                          isSelected={updateFrontend}
                          onChange={setUpdateFrontend}
                          size="sm"
                          aria-label="Dashboard"
                          className="p-2.5 rounded-xl dash-tactile-btn text-xs text-foreground"
                        >
                          <Switch.Content>
                            <Switch.Control>
                              <Switch.Thumb />
                            </Switch.Control>
                            <span>Dashboard</span>
                          </Switch.Content>
                        </Switch>

                        <Switch
                          isSelected={updateCatalog}
                          onChange={setUpdateCatalog}
                          size="sm"
                          aria-label="Catalog"
                          className="p-2.5 rounded-xl dash-tactile-btn text-xs text-foreground"
                        >
                          <Switch.Content>
                            <Switch.Control>
                              <Switch.Thumb />
                            </Switch.Control>
                            <span>Catalog</span>
                          </Switch.Content>
                        </Switch>

                        <Switch
                          isSelected={updateFirmware}
                          onChange={setUpdateFirmware}
                          size="sm"
                          aria-label="Firmware"
                          className="p-2.5 rounded-xl dash-tactile-btn text-xs text-foreground"
                        >
                          <Switch.Content>
                            <Switch.Control>
                              <Switch.Thumb />
                            </Switch.Control>
                            <span>Firmware</span>
                          </Switch.Content>
                        </Switch>
                      </div>
                    </div>
                  )}

                  {/* Scheduled Time Section */}
                  {updatePolicy !== 'manual' && (
                    <div className="p-4 rounded-2xl dash-tactile-well space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <div className="text-xs font-semibold text-foreground flex items-center gap-2">
                            <Clock className="w-3.5 h-3.5 text-accent" />
                            Scheduled overnight install
                          </div>
                          <div className="text-[11px] text-muted">
                            Install when the car is usually parked overnight
                          </div>
                        </div>
                        <Switch
                          isSelected={scheduleEnabled}
                          onChange={setScheduleEnabled}
                          size="sm"
                          aria-label="Scheduled overnight install"
                          className="inline-flex items-center"
                        >
                          <Switch.Content className="inline-flex items-center gap-2.5">
                            <Switch.Control>
                              <Switch.Thumb />
                            </Switch.Control>
                            <span className="inline-flex items-center text-xs font-bold leading-none text-foreground">
                              {scheduleEnabled ? 'SCHEDULED' : 'OFF'}
                            </span>
                          </Switch.Content>
                        </Switch>
                      </div>

                      {scheduleEnabled && (
                        <div className="flex items-center gap-3 pt-2">
                          <span className="text-xs text-muted">Run update at:</span>
                          <input
                            type="time"
                            value={scheduleTime}
                            onChange={(e) => setScheduleTime(e.target.value)}
                            className="px-3 py-1.5 rounded-xl border text-xs text-foreground font-mono"
                          />
                          <span className="text-[11px] text-muted italic">(Device time)</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* =========================================================
              STEP 5: Optional Companions (Mobile App, Home Assistant & BLE Relays)
             ========================================================= */}
              {step === 5 && (
                <div className="space-y-5">
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-foreground flex items-center gap-2">
                      <Smartphone className="w-4 h-4 text-accent" />
                      Optional Companions
                    </h3>
                    <p className="text-xs text-muted mt-1">
                      CAN Do works standalone in your car. Add the mobile app, Home Assistant, or a wireless BLE relay anytime.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Mobile Companion App Card */}
                    <div className="p-4 rounded-2xl dash-tactile-well flex flex-col justify-between gap-4">
                      <div className="space-y-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-accent-soft border border-accent/30 flex items-center justify-center text-accent shrink-0">
                            <Smartphone className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <h4 className="text-sm font-bold text-foreground">Mobile Companion App</h4>
                            <p className="text-[11px] text-muted">Direct Bluetooth · No hub needed</p>
                          </div>
                        </div>

                        <ul className="space-y-2 text-xs text-foreground">
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                            <span>Configurable Walk-away lock &amp; walk-up unlock</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                            <span>Live dashboard, climate &amp; charging controls</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                            <span>Driving HUD turns, ABRP live data &amp; Find My Car</span>
                          </li>
                        </ul>
                      </div>

                      <div className="space-y-2.5 pt-3 border-t border-separator/70">
                        <p className="text-[11px] text-muted">
                          Pair in <strong className="text-foreground font-semibold">Settings → Companion App</strong>
                        </p>
                        <a
                          href="https://github.com/SuperSuave/can-do/tree/main/mobile"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="dash-tactile-btn w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-foreground text-xs font-semibold no-underline"
                        >
                          <span>Mobile App Guide</span>
                          <ExternalLink className="w-3.5 h-3.5 text-muted" />
                        </a>
                      </div>
                    </div>

                    {/* Home Assistant Integration Card */}
                    <div className="p-4 rounded-2xl dash-tactile-well flex flex-col justify-between gap-4">
                      <div className="space-y-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-accent-soft border border-accent/30 flex items-center justify-center text-accent shrink-0">
                            <Home className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <h4 className="text-sm font-bold text-foreground">Home Assistant</h4>
                            <p className="text-[11px] text-muted">Smart-home control over MQTT</p>
                          </div>
                        </div>

                        <ul className="space-y-2 text-xs text-foreground">
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                            <span>Selectable real-time sensors and actions</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                            <span>Automatic MQTT discovery for car entities</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                            <span>Car popups &amp; alerts via <code className="font-mono text-[11px]">notify.can_do</code></span>
                          </li>
                        </ul>
                      </div>

                      <div className="space-y-2.5 pt-3 border-t border-separator/70">
                        <p className="text-[11px] text-muted">
                          Set up in <strong className="text-foreground font-semibold">Settings → HA &amp; MQTT</strong>
                        </p>
                        <a
                          href="https://github.com/SuperSuave/can-do/tree/main/custom_components/can_do"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="dash-tactile-btn w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-foreground text-xs font-semibold no-underline"
                        >
                          <span>Home Assistant Guide</span>
                          <ExternalLink className="w-3.5 h-3.5 text-muted" />
                        </a>
                      </div>
                    </div>

                    {/* Remote BLE Relays Card */}
                    <div className="sm:col-span-2 p-4 rounded-2xl dash-tactile-well flex flex-col gap-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-accent-soft border border-accent/30 flex items-center justify-center text-accent shrink-0">
                          <Bluetooth className="w-5 h-5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-sm font-bold text-foreground">Remote BLE Relays</h4>
                          <p className="text-[11px] text-muted">Optional wireless CAN bus expansion</p>
                        </div>
                      </div>

                      <ul className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs text-foreground">
                        <li className="flex items-start gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                          <span>Add buses beyond the 2 local ports (I-CAN, D-CAN, or CAN FD)</span>
                        </li>
                        <li className="flex items-start gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                          <span>Keep M-CAN in-line MITM active while controlling remote climate</span>
                        </li>
                        <li className="flex items-start gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                          <span>Auto-discovers when powered on nearby, with wireless BLE updates</span>
                        </li>
                      </ul>

                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-3 border-t border-separator/70">
                        <p className="text-[11px] text-muted">
                          Pair &amp; assign buses in <strong className="text-foreground font-semibold">Settings → Vehicle &amp; Wiring</strong>
                        </p>
                        <a
                          href="https://github.com/SuperSuave/can-do/blob/main/docs/relay_architecture.md"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="dash-tactile-btn w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-foreground text-xs font-semibold no-underline shrink-0"
                        >
                          <span>Relay Guide</span>
                          <ExternalLink className="w-3.5 h-3.5 text-muted" />
                        </a>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* =========================================================
              STEP 6: Review & Complete
             ========================================================= */}
              {step === 6 && (
                <div className="space-y-6 text-center py-2">
                  <div className="w-16 h-16 rounded-full bg-success-soft border border-success/40 flex items-center justify-center text-success mx-auto">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>

                  <div className="space-y-1">
                    <h3 className="text-lg font-bold text-foreground">Setup complete</h3>
                    <p className="text-xs text-muted max-w-sm mx-auto">
                      Your settings are saved. This setup guide will not open again. You can change your settings at any time.
                    </p>
                  </div>

                  {/* Summary Card */}
                  <div className="p-4 rounded-2xl dash-tactile-well text-left max-w-md mx-auto space-y-2 text-xs">
                    <div className="flex justify-between gap-2 border-b border-separator pb-2">
                      <span className="text-muted">Vehicle:</span>
                      <span className="font-semibold text-foreground text-right">
                        {selectedVehicle?.make} {selectedVehicle?.model} ({selectedVehicle?.trim})
                      </span>
                    </div>
                    {featureDiff.hasChanges && (
                      <div className="flex justify-between gap-2 border-b border-separator pb-2">
                        <span className="text-muted">Feature changes:</span>
                        <span className="font-mono text-[11px] font-semibold text-accent text-right">
                          {featureDiff.summaryText}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 border-b border-separator pb-2">
                      <span className="text-muted">CAN wiring:</span>
                      <span className="font-mono font-semibold text-foreground text-right">
                        {wiringSummary.isMitmPair
                          ? wiringSummary.mitmBannerLabel
                          : `${wiringSummary.can0Label} / ${wiringSummary.can1Label}`}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-separator pb-2">
                      <span className="text-muted">Units:</span>
                      <span className="font-semibold text-accent capitalize">{unitSystem}</span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-separator pb-2">
                      <span className="text-muted">Timezone:</span>
                      <span className="font-semibold text-foreground text-right">{getTimezoneLabel(timezone)}</span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-separator pb-2">
                      <span className="text-muted">Wi-Fi Network:</span>
                      <span className="font-semibold text-foreground text-right">
                        {pendingWifiConfig ? (
                          <span className="font-mono text-accent">{pendingWifiConfig.ssid}</span>
                        ) : (
                          <span className="text-muted">Built-in hotspot (192.168.4.1)</span>
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-separator pb-2">
                      <span className="text-muted">Update Policy:</span>
                      <span className="font-semibold text-foreground capitalize">
                        {updatePolicy === 'auto' ? 'Automatic' : updatePolicy === 'prompt' ? 'Tell me' : 'Manual'}
                      </span>
                    </div>
                    {updatePolicy !== 'manual' && scheduleEnabled && (
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Scheduled Time:</span>
                        <span className="font-mono text-accent">{scheduleTime}</span>
                      </div>
                    )}
                  </div>

                  {pendingWifiConfig && (
                    <div className="p-3.5 rounded-xl bg-accent-soft/40 border border-accent/30 text-left max-w-md mx-auto flex items-start gap-2.5 text-xs text-muted">
                      <Wifi className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                      <span>
                        Finishing setup saves your settings and connects CAN Do to{' '}
                        <strong className="text-foreground font-mono">{pendingWifiConfig.ssid}</strong> right away. A pop-up will show the new address.
                      </span>
                    </div>
                  )}

                  {wifiValidationError && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-danger-soft border border-danger/40 text-danger-soft-foreground text-xs max-w-md mx-auto flex items-center justify-between gap-2 text-left"
                    >
                      <span>{wifiValidationError}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        onPress={() => setStep(3)}
                        className="shrink-0 px-2.5 py-1 rounded-xl text-foreground font-semibold text-xs"
                      >
                        Fix Wi-Fi
                      </Button>
                    </div>
                  )}
                </div>
              )}

            </ModalBody>

            {/* Modal Footer Controls */}
            <ModalFooter className="p-4 sm:p-5 border-t border-separator bg-surface flex items-center justify-between shrink-0">
              {step > 1 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => setStep(step - 1)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-foreground"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Back</span>
                </Button>
              ) : (
                <div />
              )}

              {step < stepsTotal ? (
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={step === 3 && Boolean(wifiValidationError)}
                  onPress={() => setStep(step + 1)}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-bold text-accent-foreground"
                >
                  <span>Next</span>
                  <ChevronRight className="w-4 h-4" />
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={isFinishing || Boolean(wifiValidationError)}
                  onPress={handleFinish}
                  className="inline-flex items-center gap-1.5 px-6 py-2.5 rounded-xl text-xs font-bold text-accent-foreground"
                >
                  <span>
                    {isFinishing
                      ? 'Saving Setup...'
                      : pendingWifiConfig
                        ? 'Finish & Connect to Wi-Fi'
                        : 'Launch Dashboard'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </Button>
              )}
            </ModalFooter>

          </ModalDialog>
        </ModalContainer>
      </ModalBackdrop>
    </Modal>
  );
}
