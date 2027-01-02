import React, { useMemo, useState } from 'react';
import {
  Activity,
  BatteryCharging,
  BatteryWarning,
  Bluetooth,
  CalendarClock,
  Car,
  ChevronRight,
  Cloud,
  CloudDownload,
  Globe,
  HeartPulse,
  KeyRound,
  LayoutGrid,
  LogOut,
  MapPin,
  Radio,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Thermometer,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { vehicles as catalogVehicles } from 'virtual:can-do-vehicles';
import { formatAgeShort } from '@frontend/utils/freshness';
import {
  VehicleDashboard,
  type DashboardCommandResult,
  type DashboardExternalTransport,
} from '@frontend/components/VehicleDashboard';
import type { SystemStatusSnapshot } from '@frontend/utils/systemStatus';
import {
  DEFAULT_REMOTE_CLIMATE_HANDOFF,
  getUserPreferences,
  normalizeRemoteClimateHandoff,
  saveUserPreferencesLocalOnly,
  type RemoteClimateHandoffPreferences,
} from '@frontend/types/settings';
import { ACTIVITY_STATUS_LABELS, type ActivityEntry } from '../ble/activityLog';
import type { DepartureSchedule } from '../ble/departureSchedules';
import type { HealthReportInput } from '../ble/healthReport';
import { pickFindMyCarCommand, type ParkedLocation } from '../ble/parkedLocation';
import type { CanDoBleClient, PingResult } from '../ble/client';
import type { MockBleTransport } from '../ble/mockTransport';
import type { DrivingExtrasNativeStatus } from '../ble/drivingExtras';
import type { PaakBackgroundStatus } from '../ble/paakBackground';
import type { QuickAccessCapabilities, QuickTileId } from '../ble/quickAccess';
import type { CatalogSummaryEntity, DeviceInfo, Vehicle } from '../ble/protocol';
import type {
  AppStateStore,
  ChargingStatusSettings,
  DrivingExtrasSettings,
  PaakSettings,
  RemoteAccessSettings,
} from '../ble/storage';
import type { AbrpRelayStats, AbrpSendNowOverrides } from '../driving/abrpRelay';
import type { RemoteConnectionStatus } from '../remote/types';
import {
  buildCanTopologyFromDeviceInfo,
  buildCatalogFromSummary,
  buildMitmBridgeEnabledFromDeviceInfo,
  buildWebUiUrl,
  openExternalWebUi,
  resolveDevice12vGateConfig,
} from '../data/dashboardConfig';
import { triggerHoldHaptic } from '../ble/feedback';
import { ActivityLogModal } from './ActivityLogModal';
import { ChargingStatusModal } from './ChargingStatusModal';
import { DepartureSchedulesModal } from './DepartureSchedulesModal';
import { DrivingExtrasModal } from './DrivingExtrasModal';
import { FindMyCarModal } from './FindMyCarModal';
import { FirmwareUpdateModal } from './FirmwareUpdateModal';
import { GarageModal, type GarageEntry } from './GarageModal';
import { HealthCheckModal, type HealthTestResult } from './HealthCheckModal';
import { MobileAutomationsView } from './MobileAutomationsView';
import { ModalDialog } from './ModalDialog';
import { PaakCalibrationWizard } from './PaakCalibrationWizard';
import { PaakSettingsModal } from './PaakSettingsModal';
import { QuickAccessModal } from './QuickAccessModal';

interface DashboardProps {
  client: CanDoBleClient;
  appStore: AppStateStore;
  mockTransport?: MockBleTransport | null;
  deviceInfo: DeviceInfo;
  settingsOpen: boolean;
  onSettingsOpenChange: (open: boolean) => void;
  vehicle: Vehicle | undefined;
  unitSystem: 'imperial' | 'metric';
  paakSettings: PaakSettings;
  bgStatus: PaakBackgroundStatus;
  quickAccessCaps: QuickAccessCapabilities;
  transportMode: 'ble' | 'mqtt' | 'lan';
  transportConnected: boolean;
  remoteStatus: RemoteConnectionStatus | null;
  remoteSettings: RemoteAccessSettings;
  remoteReady: boolean;
  remoteConnecting: boolean;
  drivingSettings: DrivingExtrasSettings;
  drivingNativeStatus: DrivingExtrasNativeStatus;
  abrpStats: AbrpRelayStats;
  hasSavedAbrpToken: boolean;
  hasSavedAbrpApiKey: boolean;
  paakBusy: boolean;
  paakError: string | null;
  entityStates: Record<string, string>;
  catalog: CatalogSummaryEntity[];
  catalogVersion: string;
  catalogFromCache: boolean;
  pingInfo: PingResult | null;
  syncing: boolean;
  disconnected: boolean;
  reconnecting?: boolean;
  lastStateUpdateMs: number | null;
  activityLog: ActivityEntry[];
  chargingSettings: ChargingStatusSettings;
  schedules: DepartureSchedule[];
  findMyCarEnabled: boolean;
  findMyCarLocation: ParkedLocation | null;
  garageEntries: GarageEntry[];
  sendCommand: (
    entity: string,
    command: string,
    description?: string
  ) => Promise<boolean | DashboardCommandResult>;
  subscribeStates: (cb: (entity: string, value: string) => void) => () => void;
  onClearActivity: () => void;
  onUpdateChargingSettings: (patch: Partial<ChargingStatusSettings>) => Promise<void>;
  onChangeSchedules: (next: DepartureSchedule[]) => Promise<void>;
  onRunScheduleNow: (schedule: DepartureSchedule) => Promise<{ ok: boolean; message: string }>;
  onToggleFindMyCar: (enabled: boolean) => Promise<void>;
  onDeleteParkedLocation: () => Promise<void>;
  onFlashLights: () => Promise<{ ok: boolean; message: string }>;
  onSwitchGarageDevice: (deviceId: string) => Promise<{ ok: boolean; message: string }>;
  onRunHealthTest: () => Promise<HealthTestResult>;
  onRefresh: () => void;
  onReconnect: () => void;
  onSwitchToRemote: () => void;
  onSwitchToBle: () => void;
  onOpenRemoteSettings: () => void;
  onGetRemoteMqttPassword: () => Promise<string | null>;
  onOpenWizard: (startStep?: 'wifi' | 'vehicle') => void;
  onDisconnect: () => void;
  onToggleUnitSystem: () => void;
  onUpdatePaakSettings: (patch: Partial<PaakSettings>, syncToEsp?: boolean) => Promise<void>;
  onRequestBatteryExemption: () => void;
  onPinWidget: () => Promise<{ requested: boolean; supported: boolean }>;
  onAddQuickTile: (tile: QuickTileId) => Promise<{ requested: boolean; supported: boolean; status?: string }>;
  onSaveDrivingExtras: (
    next: DrivingExtrasSettings,
    newToken: string | null,
    newApiKey: string | null
  ) => Promise<void>;
  onOpenNotificationSettings: () => void;
  onTestHudNav: () => Promise<boolean>;
  onClearHudNav: () => Promise<boolean>;
  onTestClusterPopup: () => Promise<boolean>;
  onSendAbrpNow: (overrides?: AbrpSendNowOverrides) => Promise<{ ok: boolean; error?: string }>;
}

function SettingsRow({
  icon,
  label,
  hint,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex min-h-12 w-full items-center gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_3%,transparent)] active:bg-[color-mix(in_oklab,var(--foreground)_6%,transparent)] disabled:opacity-50"
    >
      <span
        className="mobile-icon-cap flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
        style={{ color: 'var(--accent)' }}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug">{label}</span>
        {hint && (
          <span className="mt-0.5 block text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
            {hint}
          </span>
        )}
      </span>
      <ChevronRight
        className="h-4 w-4 shrink-0"
        style={{ color: 'var(--muted)' }}
        aria-hidden="true"
      />
    </button>
  );
}

export function Dashboard({
  client,
  appStore,
  mockTransport,
  deviceInfo,
  settingsOpen,
  onSettingsOpenChange,
  vehicle,
  unitSystem,
  paakSettings,
  bgStatus,
  quickAccessCaps,
  transportMode,
  transportConnected,
  remoteStatus,
  remoteSettings,
  remoteReady,
  remoteConnecting,
  drivingSettings,
  drivingNativeStatus,
  abrpStats,
  hasSavedAbrpToken,
  hasSavedAbrpApiKey,
  paakBusy,
  paakError,
  entityStates,
  catalog,
  catalogVersion,
  pingInfo,
  syncing,
  disconnected,
  reconnecting = false,
  lastStateUpdateMs,
  activityLog,
  chargingSettings,
  schedules,
  findMyCarEnabled,
  findMyCarLocation,
  garageEntries,
  sendCommand,
  subscribeStates,
  onClearActivity,
  onUpdateChargingSettings,
  onChangeSchedules,
  onRunScheduleNow,
  onToggleFindMyCar,
  onDeleteParkedLocation,
  onFlashLights,
  onSwitchGarageDevice,
  onRunHealthTest,
  onRefresh,
  onReconnect,
  onSwitchToRemote,
  onSwitchToBle,
  onOpenRemoteSettings,
  onGetRemoteMqttPassword,
  onOpenWizard,
  onDisconnect,
  onToggleUnitSystem,
  onUpdatePaakSettings,
  onRequestBatteryExemption,
  onPinWidget,
  onAddQuickTile,
  onSaveDrivingExtras,
  onOpenNotificationSettings,
  onTestHudNav,
  onClearHudNav,
  onTestClusterPopup,
  onSendAbrpNow,
}: DashboardProps) {
  const [activeView, setActiveView] = useState<'vehicle' | 'automations'>('vehicle');
  const [remoteClimateHandoff, setRemoteClimateHandoff] = useState<RemoteClimateHandoffPreferences>(() =>
    normalizeRemoteClimateHandoff(getUserPreferences().remote_climate_handoff ?? DEFAULT_REMOTE_CLIMATE_HANDOFF)
  );

  // Sync handoff config from live ESP32 entity state broadcasts (BLE / Remote MQTT)
  const liveHandoffRaw = entityStates['remote_climate_handoff'];
  React.useEffect(() => {
    if (typeof liveHandoffRaw === 'string' && liveHandoffRaw.trim().startsWith('{')) {
      try {
        const norm = normalizeRemoteClimateHandoff(JSON.parse(liveHandoffRaw));
        setRemoteClimateHandoff(norm);
        saveUserPreferencesLocalOnly({ remote_climate_handoff: norm });
      } catch {
        // Ignore malformed JSON
      }
    }
  }, [liveHandoffRaw]);

  const handleUpdateRemoteClimateHandoff = (next: RemoteClimateHandoffPreferences) => {
    const clean = normalizeRemoteClimateHandoff(next);
    setRemoteClimateHandoff(clean);
    saveUserPreferencesLocalOnly({ remote_climate_handoff: clean });
    void sendCommand(
      'remote_climate_handoff',
      JSON.stringify(clean),
      clean.enabled ? 'Enable Drive Start Climate Handoff' : 'Disable Drive Start Climate Handoff'
    );
  };
  const [paakModalOpen, setPaakModalOpen] = useState(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [quickAccessOpen, setQuickAccessOpen] = useState(false);
  const [drivingExtrasOpen, setDrivingExtrasOpen] = useState(false);
  const [chargingOpen, setChargingOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [findMyCarOpen, setFindMyCarOpen] = useState(false);
  const [garageOpen, setGarageOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [firmwareOpen, setFirmwareOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [healthTesting, setHealthTesting] = useState(false);
  const [healthTestResult, setHealthTestResult] = useState<HealthTestResult | null>(null);

  const webUiUrl = useMemo(() => buildWebUiUrl(deviceInfo), [deviceInfo]);

  const adaptedCatalog = useMemo(
    () =>
      buildCatalogFromSummary(
        catalogVersion || deviceInfo.cat_ver || 'unknown',
        catalogVehicles,
        catalog
      ),
    [catalog, catalogVersion, deviceInfo.cat_ver]
  );

  const canTopology = useMemo(
    () => buildCanTopologyFromDeviceInfo(deviceInfo),
    [deviceInfo]
  );

  const mitmBridgeEnabled = useMemo(
    () => buildMitmBridgeEnabledFromDeviceInfo(deviceInfo, canTopology),
    [deviceInfo, canTopology]
  );

  const vbatGateConfig = useMemo(
    () => resolveDevice12vGateConfig(deviceInfo),
    [deviceInfo]
  );

  const systemStatus = useMemo<SystemStatusSnapshot>(
    () => ({
      device_id: deviceInfo.id,
      automations_enabled: true,
      sniffer_mode: false,
      hardware_listen_only: false,
      mitm_bridge_enabled: mitmBridgeEnabled,
      gvret_clients: 0,
      min_12v_gate_enabled: vbatGateConfig.min12vGateEnabled,
      min_12v_gate_voltage: vbatGateConfig.min12vGateVoltage,
      low_vbat_cutoff_volts: vbatGateConfig.lowVbatCutoffVolts,
      vbat_volts: deviceInfo.vbat,
      can_do_version: catalogVersion || deviceInfo.cat_ver,
      twai_state: 'RUNNING',
      tx_error_counter: 0,
      rx_error_counter: 0,
      rx_missed_count: 0,
      rx_overrun_count: 0,
      bus_error_count: 0,
    }),
    [
      catalogVersion,
      deviceInfo.cat_ver,
      deviceInfo.id,
      deviceInfo.vbat,
      mitmBridgeEnabled,
      vbatGateConfig.lowVbatCutoffVolts,
      vbatGateConfig.min12vGateEnabled,
      vbatGateConfig.min12vGateVoltage,
    ]
  );

  const isRemoteMode = transportMode !== 'ble';

  const activeTransport = useMemo<DashboardExternalTransport>(
    () => ({
      connected: transportConnected,
      label: transportMode === 'ble' ? 'Bluetooth' : transportMode === 'mqtt' ? 'MQTT' : 'Local Wi-Fi',
      sendCommand,
      subscribeStates,
      initialStates: entityStates,
      disableLanPolling: true,
    }),
    [entityStates, sendCommand, subscribeStates, transportConnected, transportMode]
  );

  const vehicleTitle = vehicle
    ? vehicle.make === 'Universal'
      ? vehicle.name
      : `${vehicle.make} ${vehicle.model}`
    : 'E-GMP Vehicle';
  const vehicleFullTitle = vehicle
    ? vehicle.make === 'Universal'
      ? vehicle.name
      : `${vehicle.make} ${vehicle.model}${vehicle.trim ? ` ${vehicle.trim}` : ''}`
    : vehicleTitle;

  const isBleReconnecting = transportMode === 'ble' && reconnecting && !transportConnected;
  const connectionTone: 'success' | 'accent' | 'warning' | 'danger' = isBleReconnecting
    ? 'accent'
    : !transportConnected
      ? 'danger'
      : transportMode === 'mqtt' && remoteStatus && !remoteStatus.deviceOnline
        ? 'warning'
        : 'success';
  const connectionAccent =
    connectionTone === 'danger'
      ? 'var(--danger)'
      : connectionTone === 'accent'
        ? 'var(--accent)'
        : connectionTone === 'warning'
          ? 'var(--warning)'
          : 'var(--success)';
  const connectionText =
    connectionTone === 'warning'
      ? 'color-mix(in oklch, var(--warning) 50%, var(--foreground))'
      : connectionAccent;
  const connectionLabel =
    transportMode === 'ble'
      ? isBleReconnecting
        ? 'Bluetooth · Reconnecting…'
        : !transportConnected
          ? 'Bluetooth · Offline'
          : pingInfo
            ? `Bluetooth · ${pingInfo.rssi} dBm (${pingInfo.paak})`
            : 'Bluetooth'
      : transportMode === 'mqtt'
        ? `MQTT · ${remoteStatus?.deviceOnline ? 'Online' : 'Standby'}`
        : 'Local Wi-Fi';

  const quickAccessSubtitle =
    quickAccessCaps.platform === 'android'
      ? 'Home widget & Quick Settings tiles'
      : quickAccessCaps.platform === 'ios'
        ? 'Lock Screen widgets & Siri Shortcuts'
        : 'One-tap lock, climate & preconditioning';
  const remoteSubtitle = remoteReady
    ? remoteSettings.mode === 'mqtt'
      ? `MQTT · ${remoteSettings.deviceId || 'configured'}`
      : 'Local Wi-Fi ready'
    : 'Not set up · MQTT or Local Wi-Fi';
  const totalAbrpSent = abrpStats.sentCount + (drivingNativeStatus.abrpBgSentCount ?? 0);
  const drivingActive =
    drivingSettings.navForwardingEnabled || abrpStats.active || totalAbrpSent > 0;
  const drivingSubtitle = drivingActive
    ? totalAbrpSent > 0
      ? `ABRP · ${totalAbrpSent} sent`
      : 'HUD, popups & ABRP active'
    : 'HUD, ABRP & Android Auto';

  const paakNeedsBatteryAccess =
    paakSettings.enabled &&
    bgStatus.platform === 'android' &&
    !bgStatus.ignoringBatteryOptimizations;
  const paakAutoLockOff = !paakSettings.enabled;
  const paakSettingsHint = paakSettings.enabled
    ? `On · Unlock ≥ ${paakSettings.enterRssi} dBm · Lock ≤ ${paakSettings.exitRssi} dBm · ${paakSettings.exitTimeoutS}s`
    : 'Off';

  const lastActivity = activityLog[0] ?? null;
  const activitySubtitle = lastActivity
    ? `${lastActivity.label} · ${ACTIVITY_STATUS_LABELS[lastActivity.status] ?? lastActivity.status}`
    : 'Confirmed commands & failures';
  const enabledScheduleCount = schedules.filter((s) => s.enabled).length;
  const schedulesSubtitle =
    schedules.length === 0
      ? 'Pre-warm or cool before you leave'
      : enabledScheduleCount === 0
        ? `${schedules.length} saved · all off`
        : `${enabledScheduleCount} of ${schedules.length} active`;
  const findMyCarSubtitle = findMyCarEnabled
    ? findMyCarLocation
      ? `Parked ${formatAgeShort(findMyCarLocation.parkedAtMs)}`
      : 'On · no spot saved yet'
    : 'Off · opt-in parking spot';
  const garageSubtitle =
    garageEntries.length > 1 ? `${garageEntries.length} cars · tap to switch` : '1 car saved';
  const flashAvailable = useMemo(() => Boolean(pickFindMyCarCommand(catalog)), [catalog]);

  const healthInput = useMemo<HealthReportInput>(
    () => ({
      transportMode,
      transportConnected,
      blePing: pingInfo,
      disconnected,
      bgStatus,
      paakEnabled: paakSettings.enabled,
      paakDriverProfile: paakSettings.driverProfile,
      quickAccessPlatform: quickAccessCaps.platform,
      notificationAccessGranted: drivingNativeStatus.notificationAccessGranted,
      remoteReady,
      remoteMode: remoteSettings.mode,
      remoteStatus: remoteStatus
        ? {
            connected: remoteStatus.connected,
            deviceOnline: remoteStatus.deviceOnline,
            error: remoteStatus.error,
          }
        : null,
      firmware: deviceInfo.fw,
      catalogVersion: catalogVersion || deviceInfo.cat_ver,
      wifi: deviceInfo.wifi,
      ip: deviceInfo.ip,
      can0: deviceInfo.can0,
      can1: deviceInfo.can1,
      mitmBridgeEnabled,
      remoteBuses: deviceInfo.remote_buses,
      lastUpdatedAtMs: lastStateUpdateMs,
    }),
    [
      transportMode,
      transportConnected,
      pingInfo,
      disconnected,
      bgStatus,
      paakSettings.enabled,
      paakSettings.driverProfile,
      quickAccessCaps.platform,
      drivingNativeStatus.notificationAccessGranted,
      remoteReady,
      remoteSettings.mode,
      remoteStatus,
      deviceInfo.fw,
      deviceInfo.cat_ver,
      deviceInfo.wifi,
      deviceInfo.ip,
      deviceInfo.can0,
      deviceInfo.can1,
      deviceInfo.remote_buses,
      mitmBridgeEnabled,
      catalogVersion,
      lastStateUpdateMs,
    ]
  );

  return (
    <div
      className={`min-h-dvh flex flex-col px-3 sm:px-4 safe-top safe-bottom mx-auto pb-8 ${
        activeView === 'automations' ? 'max-w-6xl' : 'max-w-3xl'
      }`}
    >
      {/* Compact Companion Top Bar */}
      <header className="flex items-start justify-between gap-3 pt-2 pb-1 mb-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h1 className="text-xl font-bold tracking-tight leading-tight">{vehicleTitle}</h1>
            {vehicle && vehicle.make !== 'Universal' && (
              <span
                className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                style={{
                  backgroundColor: 'color-mix(in oklch, var(--accent) 16%, transparent)',
                  color: 'var(--accent)',
                }}
              >
                {vehicle.trim}
              </span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold"
              style={{
                backgroundColor: `color-mix(in oklch, ${connectionAccent} 14%, transparent)`,
                color: connectionText,
              }}
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${isBleReconnecting ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: connectionAccent }}
              />
              {transportMode === 'ble' ? (
                <Bluetooth className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : transportMode === 'mqtt' ? (
                <Radio className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              {connectionLabel}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={syncing || !transportConnected}
            aria-label="Sync vehicle state"
            className="dash-tactile-icon-btn flex h-11 w-11 items-center justify-center rounded-2xl disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => onSettingsOpenChange(true)}
            aria-label="Companion settings"
            className="dash-tactile-icon-btn flex h-11 w-11 items-center justify-center rounded-2xl"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Primary View Navigation (Vehicle Cockpit vs Automation Builder) */}
      <nav
        aria-label="Primary views"
        className="mb-3 dash-tactile-well grid grid-cols-2 gap-1 rounded-2xl p-1"
      >
        <button
          type="button"
          aria-current={activeView === 'vehicle' ? 'page' : undefined}
          onClick={() => setActiveView('vehicle')}
          className={`flex min-h-10 items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer ${
            activeView === 'vehicle'
              ? 'mobile-primary-btn border border-accent/40 shadow-sm'
              : 'text-muted hover:text-foreground'
          }`}
        >
          <Car className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Vehicle</span>
        </button>
        <button
          type="button"
          aria-current={activeView === 'automations' ? 'page' : undefined}
          onClick={() => setActiveView('automations')}
          className={`flex min-h-10 items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer ${
            activeView === 'automations'
              ? 'mobile-primary-btn border border-accent/40 shadow-sm'
              : 'text-muted hover:text-foreground'
          }`}
        >
          <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Automations</span>
        </button>
      </nav>

      {/* Remote Mode Active Banner */}
      {isRemoteMode && (
        <div
          className="mb-3 rounded-2xl p-3 border flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--accent) 10%, transparent)',
            borderColor: 'color-mix(in oklch, var(--accent) 30%, transparent)',
          }}
        >
          <div className="text-xs min-w-0">
            <p className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
              <Cloud className="w-3.5 h-3.5 shrink-0" />
              {transportMode === 'mqtt' ? 'Connected via Remote MQTT' : 'Connected via Local Wi-Fi (LAN)'}
            </p>
            <p className="leading-snug break-words" style={{ color: 'var(--muted)' }}>
              {remoteStatus?.error
                ? remoteStatus.error
                : transportMode === 'mqtt'
                  ? remoteStatus?.deviceOnline
                    ? 'The device is online and receiving commands.'
                    : 'Connected to MQTT server. Waiting for the device to come online.'
                  : `Direct link to ${remoteSettings.lanBaseUrl}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onSwitchToBle}
            className="dash-tactile-btn px-3 py-2 rounded-xl text-xs font-semibold shrink-0"
          >
            Switch to Bluetooth
          </button>
        </div>
      )}

      {/* Reconnecting Banner (calm handoff while resuming BLE) */}
      {isBleReconnecting && (
        <div
          role="status"
          className="mb-3 rounded-2xl p-3 border flex flex-wrap items-center justify-between gap-2.5"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--accent) 10%, transparent)',
            borderColor: 'color-mix(in oklch, var(--accent) 30%, transparent)',
          }}
        >
          <div className="flex items-center gap-2.5 text-xs min-w-0">
            <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />
            <div>
              <p className="font-semibold" style={{ color: 'var(--accent)' }}>
                Reconnecting to your car…
              </p>
              <p style={{ color: 'var(--muted)' }}>
                Showing last known status while Bluetooth resumes.
              </p>
            </div>
          </div>
          {remoteReady && (
            <button
              type="button"
              disabled={remoteConnecting}
              onClick={onSwitchToRemote}
              className="dash-tactile-btn px-3 py-2 rounded-xl text-xs font-semibold shrink-0 disabled:opacity-50"
            >
              {remoteConnecting ? 'Connecting…' : 'Use Remote'}
            </button>
          )}
        </div>
      )}

      {/* Disconnect Banner (BLE lost) */}
      {!isRemoteMode && disconnected && !isBleReconnecting && (
        <div
          role="alert"
          className="mb-3 rounded-2xl p-3.5 border flex flex-wrap items-center justify-between gap-2.5"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--danger) 12%, transparent)',
            borderColor: 'color-mix(in oklch, var(--danger) 35%, transparent)',
          }}
        >
          <div className="text-xs">
            <p className="font-semibold" style={{ color: 'var(--danger)' }}>
              Bluetooth not connected
            </p>
            <p style={{ color: 'var(--muted)' }}>
              Will reconnect automatically in range{remoteReady ? ', or switch to Remote Control.' : '.'}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {remoteReady && (
              <button
                type="button"
                disabled={remoteConnecting}
                onClick={onSwitchToRemote}
                className="dash-tactile-btn px-3 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
              >
                {remoteConnecting ? 'Connecting…' : 'Use Remote'}
              </button>
            )}
            <button
              type="button"
              onClick={onReconnect}
              className="mobile-primary-btn px-3.5 py-2 rounded-xl text-xs font-semibold"
            >
              Reconnect
            </button>
          </div>
        </div>
      )}

      {/* Small warning only when phone auto lock needs action */}
      {(paakNeedsBatteryAccess || paakAutoLockOff) && (
        <div
          role="status"
          className="mb-3 rounded-2xl border px-3 py-2.5 flex items-center justify-between gap-2.5"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--warning) 10%, transparent)',
            borderColor: 'color-mix(in oklch, var(--warning) 32%, transparent)',
          }}
        >
          <div className="flex min-w-0 items-start gap-2 text-xs">
            {paakNeedsBatteryAccess ? (
              <BatteryWarning
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                style={{ color: 'var(--warning)' }}
                aria-hidden="true"
              />
            ) : (
              <KeyRound
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                style={{ color: 'var(--warning)' }}
                aria-hidden="true"
              />
            )}
            <div className="min-w-0">
              <p className="font-semibold leading-snug">
                {paakNeedsBatteryAccess ? 'Phone auto lock is limited' : 'Phone auto lock is off'}
              </p>
              <p className="leading-snug" style={{ color: 'var(--muted)' }}>
                {paakNeedsBatteryAccess
                  ? 'Allow background Bluetooth so Android can keep it running.'
                  : 'Turn it on to lock and unlock as you walk up and away.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={
              paakNeedsBatteryAccess
                ? onRequestBatteryExemption
                : () => void onUpdatePaakSettings({ enabled: true }, true)
            }
            className="dash-tactile-btn inline-flex min-h-10 shrink-0 items-center rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            {paakNeedsBatteryAccess ? 'Allow' : 'Turn on'}
          </button>
        </div>
      )}

      {/* Primary Content: Shared Vehicle Cockpit or Automation Builder */}
      <main className="flex-1 min-w-0">
        {activeView === 'automations' ? (
          <MobileAutomationsView
            appStore={appStore}
            deviceInfo={deviceInfo}
            vehicle={vehicle}
            unitSystem={unitSystem}
            transportMode={transportMode}
            remoteSettings={remoteSettings}
            onGetRemoteMqttPassword={onGetRemoteMqttPassword}
            entityStates={entityStates}
            sendCommand={sendCommand}
            subscribeStates={subscribeStates}
            canTopology={canTopology}
            mitmBridgeEnabled={mitmBridgeEnabled}
            onOpenRemoteSettings={onOpenRemoteSettings}
            onOpenWizard={onOpenWizard}
          />
        ) : (
          <VehicleDashboard
            catalog={adaptedCatalog}
            activeVehicle={vehicle}
            unitSystem={unitSystem}
            systemStatus={systemStatus}
            min12vGateVoltage={vbatGateConfig.min12vGateVoltage}
            min12vGateEnabled={vbatGateConfig.min12vGateEnabled}
            canTopology={canTopology}
            mitmBridgeEnabled={mitmBridgeEnabled}
            externalTransport={activeTransport}
            lastUpdatedAtMs={lastStateUpdateMs}
            onNavigateToAutomations={() => setActiveView('automations')}
            onNavigateToSettings={() => onOpenWizard('wifi')}
            remoteClimateHandoff={remoteClimateHandoff}
            onUpdateRemoteClimateHandoff={handleUpdateRemoteClimateHandoff}
            onHoldFeedback={(phase) => {
              void triggerHoldHaptic(phase, paakSettings.hapticFeedback);
            }}
          />
        )}
      </main>

      {/* Companion Settings Modal Dialog */}
      <ModalDialog
        open={settingsOpen}
        title="Companion Settings"
        subtitle={`${deviceInfo.id} · Firmware ${deviceInfo.fw}`}
        onClose={() => onSettingsOpenChange(false)}
      >
        <div className="space-y-4 text-sm">
          <div>
            <p className="mobile-section-label">Preferences</p>
            <div className="mobile-list">
              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="mobile-icon-cap flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Thermometer className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium leading-snug">
                      Temperature units
                    </span>
                    <span
                      className="mt-0.5 block text-[11px] leading-snug"
                      style={{ color: 'var(--muted)' }}
                    >
                      Used on the dashboard and climate controls
                    </span>
                  </span>
                </span>
                <span
                  className="dash-tactile-well inline-flex shrink-0 gap-0.5 rounded-xl p-0.5"
                  role="group"
                  aria-label="Temperature units"
                >
                  {(['imperial', 'metric'] as const).map((unit) => {
                    const active = unitSystem === unit;
                    return (
                      <button
                        key={unit}
                        type="button"
                        aria-pressed={active}
                        aria-label={
                          unit === 'imperial' ? 'Fahrenheit (Imperial)' : 'Celsius (Metric)'
                        }
                        onClick={() => {
                          if (!active) onToggleUnitSystem();
                        }}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold leading-none transition-colors ${
                          active ? 'mobile-primary-btn' : ''
                        }`}
                        style={{
                          color: active ? 'var(--accent-foreground)' : 'var(--muted)',
                        }}
                      >
                        {unit === 'imperial' ? '°F' : '°C'}
                      </button>
                    );
                  })}
                </span>
              </div>
              <SettingsRow
                icon={<Car className="h-4 w-4" />}
                label="Vehicle model & trim"
                hint={vehicleFullTitle}
                onClick={() => onOpenWizard('vehicle')}
              />
              <SettingsRow
                icon={<Wifi className="h-4 w-4" />}
                label="Home Wi-Fi"
                hint={
                  isRemoteMode
                    ? 'Available over Bluetooth only'
                    : deviceInfo.wifi
                      ? deviceInfo.ip
                        ? `Connected · ${deviceInfo.ip}`
                        : 'Connected'
                      : 'Not set up'
                }
                disabled={isRemoteMode}
                onClick={() => onOpenWizard('wifi')}
              />
            </div>
          </div>

          <div>
            <p className="mobile-section-label">Features</p>
            <div className="mobile-list">
              <SettingsRow
                icon={<KeyRound className="h-4 w-4" />}
                label="Phone auto lock and unlock"
                hint={paakSettingsHint}
                onClick={() => setPaakModalOpen(true)}
              />
              <SettingsRow
                icon={<BatteryCharging className="h-4 w-4" />}
                label="Charging status"
                hint={
                  chargingSettings.enabled
                    ? 'On · ongoing status & finish alert'
                    : 'Off'
                }
                onClick={() => setChargingOpen(true)}
              />
              <SettingsRow
                icon={<SlidersHorizontal className="h-4 w-4" />}
                label="Calibrate lock signal"
                hint={
                  isRemoteMode
                    ? 'Needs a local Bluetooth connection'
                    : disconnected
                      ? 'Connect to Bluetooth to calibrate'
                      : 'Set near and far signal levels'
                }
                disabled={disconnected || isRemoteMode}
                onClick={() => setCalibrationOpen(true)}
              />
              <SettingsRow
                icon={<LayoutGrid className="h-4 w-4" />}
                label="Quick access"
                hint={quickAccessSubtitle}
                onClick={() => setQuickAccessOpen(true)}
              />
              <SettingsRow
                icon={<Cloud className="h-4 w-4" />}
                label="Remote access"
                hint={remoteSubtitle}
                onClick={onOpenRemoteSettings}
              />
              <SettingsRow
                icon={<Car className="h-4 w-4" />}
                label="Driving extras"
                hint={drivingSubtitle}
                onClick={() => setDrivingExtrasOpen(true)}
              />
              <SettingsRow
                icon={<CalendarClock className="h-4 w-4" />}
                label="Departure schedules"
                hint={schedulesSubtitle}
                onClick={() => setSchedulesOpen(true)}
              />
              <SettingsRow
                icon={<MapPin className="h-4 w-4" />}
                label="Find my car"
                hint={findMyCarSubtitle}
                onClick={() => setFindMyCarOpen(true)}
              />
              {webUiUrl ? (
                <SettingsRow
                  icon={<Wifi className="h-4 w-4" />}
                  label="Web dashboard"
                  hint={webUiUrl}
                  onClick={() => void openExternalWebUi(webUiUrl)}
                />
              ) : (
                <SettingsRow
                  icon={<WifiOff className="h-4 w-4" />}
                  label="Web dashboard"
                  hint="Bluetooth only · add Wi-Fi"
                  onClick={() => onOpenWizard('wifi')}
                />
              )}
            </div>
          </div>

          <div>
            <p className="mobile-section-label">Connection</p>
            <div className="mobile-list mb-3">
              <SettingsRow
                icon={<HeartPulse className="h-4 w-4" />}
                label="Connection health"
                hint="Bluetooth, phone key, remote link & wiring"
                onClick={() => setHealthOpen(true)}
              />
              <SettingsRow
                icon={<CloudDownload className="h-4 w-4" />}
                label="Firmware update"
                hint={`Installed ${deviceInfo.fw} · tap to check`}
                onClick={() => setFirmwareOpen(true)}
              />
              <SettingsRow
                icon={<Car className="h-4 w-4" />}
                label="My garage"
                hint={garageSubtitle}
                onClick={() => setGarageOpen(true)}
              />
              <SettingsRow
                icon={<Activity className="h-4 w-4" />}
                label="Recent activity"
                hint={activitySubtitle}
                onClick={() => setActivityOpen(true)}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                onSettingsOpenChange(false);
                onDisconnect();
              }}
              className="mobile-danger-soft-btn flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              Disconnect &amp; switch device
            </button>
          </div>
        </div>
      </ModalDialog>

      <PaakSettingsModal
        open={paakModalOpen}
        paak={paakSettings}
        bgStatus={bgStatus}
        connected={!disconnected && client.isAuthenticated}
        busy={paakBusy}
        error={paakError}
        min12vGateEnabled={vbatGateConfig.min12vGateEnabled}
        lowVbatCutoffVolts={vbatGateConfig.lowVbatCutoffVolts}
        onToggleEnabled={(enabled) => void onUpdatePaakSettings({ enabled }, true)}
        onToggleAutoLock={(autoLock) => void onUpdatePaakSettings({ autoLock }, true)}
        onToggleAutoUnlock={(autoUnlock) => void onUpdatePaakSettings({ autoUnlock }, true)}
        onChangeDriverProfile={(driverProfile) => void onUpdatePaakSettings({ driverProfile }, true)}
        onToggleNotifications={(notifyLockUnlock) =>
          void onUpdatePaakSettings({ notifyLockUnlock }, false)
        }
        onToggleHaptics={(hapticFeedback) => void onUpdatePaakSettings({ hapticFeedback }, false)}
        onOpenCalibration={() => {
          setPaakModalOpen(false);
          setCalibrationOpen(true);
        }}
        onRequestBatteryExemption={onRequestBatteryExemption}
        onClose={() => setPaakModalOpen(false)}
      />

      <PaakCalibrationWizard
        open={calibrationOpen}
        client={client}
        mockTransport={mockTransport}
        initialSettings={paakSettings}
        onSaved={(updated) => onUpdatePaakSettings(updated, false)}
        onClose={() => setCalibrationOpen(false)}
      />

      <QuickAccessModal
        open={quickAccessOpen}
        vehicleTitle={vehicleTitle}
        unitSystem={unitSystem}
        capabilities={quickAccessCaps}
        onPinWidget={onPinWidget}
        onAddQuickTile={onAddQuickTile}
        onClose={() => setQuickAccessOpen(false)}
      />

      <DrivingExtrasModal
        open={drivingExtrasOpen}
        settings={drivingSettings}
        nativeStatus={drivingNativeStatus}
        abrpStats={abrpStats}
        hasSavedAbrpToken={hasSavedAbrpToken}
        hasSavedAbrpApiKey={hasSavedAbrpApiKey}
        bleConnected={transportMode === 'ble' && !disconnected && client.isAuthenticated}
        onSave={onSaveDrivingExtras}
        onOpenNotificationSettings={onOpenNotificationSettings}
        onTestHudNav={onTestHudNav}
        onClearHudNav={onClearHudNav}
        onTestClusterPopup={onTestClusterPopup}
        onSendAbrpNow={onSendAbrpNow}
        onClose={() => setDrivingExtrasOpen(false)}
      />

      <ChargingStatusModal
        open={chargingOpen}
        enabled={chargingSettings.enabled}
        notifyComplete={chargingSettings.notifyComplete}
        platform={quickAccessCaps.platform}
        onToggleEnabled={(enabled) => void onUpdateChargingSettings({ enabled })}
        onToggleNotifyComplete={(notifyComplete) => void onUpdateChargingSettings({ notifyComplete })}
        onClose={() => setChargingOpen(false)}
      />

      <DepartureSchedulesModal
        open={schedulesOpen}
        schedules={schedules}
        unitSystem={unitSystem}
        connected={transportConnected}
        onChange={(next) => void onChangeSchedules(next)}
        onRunNow={onRunScheduleNow}
        onClose={() => setSchedulesOpen(false)}
      />

      <FindMyCarModal
        open={findMyCarOpen}
        enabled={findMyCarEnabled}
        location={findMyCarLocation}
        flashAvailable={flashAvailable}
        onToggleEnabled={(enabled) => void onToggleFindMyCar(enabled)}
        onFlashLights={onFlashLights}
        onDelete={() => void onDeleteParkedLocation()}
        onClose={() => setFindMyCarOpen(false)}
      />

      <GarageModal
        open={garageOpen}
        entries={garageEntries}
        onSwitch={onSwitchGarageDevice}
        onClose={() => setGarageOpen(false)}
      />

      <HealthCheckModal
        open={healthOpen}
        input={healthInput}
        testing={healthTesting}
        testResult={healthTestResult}
        onRunTest={() => {
          if (healthTesting) return;
          setHealthTesting(true);
          setHealthTestResult(null);
          void onRunHealthTest()
            .then((res) => setHealthTestResult(res))
            .catch((err) =>
              setHealthTestResult({
                ok: false,
                message: err instanceof Error ? err.message : 'Health test failed.',
                atMs: Date.now(),
              })
            )
            .finally(() => setHealthTesting(false));
        }}
        onClose={() => setHealthOpen(false)}
      />

      <FirmwareUpdateModal
        open={firmwareOpen}
        deviceInfo={{
          id: deviceInfo.id,
          fw: deviceInfo.fw,
          cat_ver: catalogVersion || deviceInfo.cat_ver,
          ip: deviceInfo.ip,
        }}
        webUiUrl={webUiUrl}
        onOpenWebUi={(url) => void openExternalWebUi(url)}
        onClose={() => setFirmwareOpen(false)}
      />

      <ActivityLogModal
        open={activityOpen}
        entries={activityLog}
        onClear={onClearActivity}
        onClose={() => setActivityOpen(false)}
      />
    </div>
  );
}
