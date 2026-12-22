import React, { useMemo, useState } from 'react';
import {
  BatteryWarning,
  Bluetooth,
  Car,
  Cloud,
  ExternalLink,
  Globe,
  KeyRound,
  LayoutGrid,
  Radio,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { vehicles as catalogVehicles } from 'virtual:can-do-vehicles';
import {
  VehicleDashboard,
  type DashboardExternalTransport,
} from '@frontend/components/VehicleDashboard';
import type { SystemStatusSnapshot } from '@frontend/utils/systemStatus';
import type { CanDoBleClient, PingResult } from '../ble/client';
import type { MockBleTransport } from '../ble/mockTransport';
import type { DrivingExtrasNativeStatus } from '../ble/drivingExtras';
import type { PaakBackgroundStatus } from '../ble/paakBackground';
import type { QuickAccessCapabilities, QuickTileId } from '../ble/quickAccess';
import type { CatalogSummaryEntity, DeviceInfo, Vehicle } from '../ble/protocol';
import type { DrivingExtrasSettings, PaakSettings, RemoteAccessSettings } from '../ble/storage';
import type { AbrpRelayStats } from '../driving/abrpRelay';
import type { RemoteConnectionStatus } from '../remote/types';
import {
  buildCatalogFromSummary,
  buildWebUiUrl,
  openExternalWebUi,
} from '../data/dashboardConfig';
import { DrivingExtrasModal } from './DrivingExtrasModal';
import { ModalDialog } from './ModalDialog';
import { PaakCalibrationWizard } from './PaakCalibrationWizard';
import { PaakSettingsModal } from './PaakSettingsModal';
import { QuickAccessModal } from './QuickAccessModal';

interface DashboardProps {
  client: CanDoBleClient;
  mockTransport?: MockBleTransport | null;
  deviceInfo: DeviceInfo;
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
  sendCommand: (entity: string, command: string) => Promise<boolean>;
  subscribeStates: (cb: (entity: string, value: string) => void) => () => void;
  onRefresh: () => void;
  onReconnect: () => void;
  onSwitchToRemote: () => void;
  onSwitchToBle: () => void;
  onOpenRemoteSettings: () => void;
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
  onSendAbrpNow: () => Promise<{ ok: boolean; error?: string }>;
}

export function Dashboard({
  client,
  mockTransport,
  deviceInfo,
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
  catalogFromCache,
  pingInfo,
  syncing,
  disconnected,
  sendCommand,
  subscribeStates,
  onRefresh,
  onReconnect,
  onSwitchToRemote,
  onSwitchToBle,
  onOpenRemoteSettings,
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paakModalOpen, setPaakModalOpen] = useState(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [quickAccessOpen, setQuickAccessOpen] = useState(false);
  const [drivingExtrasOpen, setDrivingExtrasOpen] = useState(false);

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

  const systemStatus = useMemo<SystemStatusSnapshot>(
    () => ({
      device_id: deviceInfo.id,
      automations_enabled: true,
      sniffer_mode: false,
      hardware_listen_only: false,
      gvret_clients: 0,
      vbat_volts: deviceInfo.vbat,
      can_do_version: catalogVersion || deviceInfo.cat_ver,
      twai_state: 'RUNNING',
      tx_error_counter: 0,
      rx_error_counter: 0,
      rx_missed_count: 0,
      rx_overrun_count: 0,
      bus_error_count: 0,
    }),
    [catalogVersion, deviceInfo.cat_ver, deviceInfo.id, deviceInfo.vbat]
  );

  const isRemoteMode = transportMode !== 'ble';

  const activeTransport = useMemo<DashboardExternalTransport>(
    () => ({
      connected: transportConnected,
      label: transportMode === 'ble' ? 'Bluetooth' : transportMode === 'mqtt' ? 'MQTT' : 'LAN / VPN',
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

  return (
    <div className="min-h-dvh flex flex-col px-3 sm:px-4 safe-top safe-bottom max-w-3xl mx-auto pb-8">
      {/* Compact BLE Companion Top Bar */}
      <header className="flex items-center justify-between gap-2 py-2 mb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold tracking-tight truncate">{vehicleTitle}</h1>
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
          <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-xs" style={{ color: 'var(--muted)' }}>
            <span
              className="inline-block w-2 h-2 rounded-full"
              style={{
                backgroundColor: !transportConnected
                  ? 'var(--danger)'
                  : transportMode === 'mqtt' && remoteStatus && !remoteStatus.deviceOnline
                    ? 'var(--warning)'
                    : 'var(--success)',
              }}
            />
            {transportMode === 'ble' ? (
              <Bluetooth className="w-3 h-3 shrink-0" />
            ) : transportMode === 'mqtt' ? (
              <Radio className="w-3 h-3 shrink-0" />
            ) : (
              <Globe className="w-3 h-3 shrink-0" />
            )}
            <span className="truncate font-mono">{deviceInfo.id}</span>
            {transportMode === 'ble' && pingInfo && !disconnected && (
              <span>· {pingInfo.rssi} dBm ({pingInfo.paak})</span>
            )}
            {transportMode === 'mqtt' && (
              <span>· MQTT ({remoteStatus?.deviceOnline ? 'Online' : 'Standby/Offline'})</span>
            )}
            {transportMode === 'lan' && <span>· LAN / VPN</span>}
            <span
              className="px-1.5 py-0.25 rounded-full font-mono text-[10px]"
              style={{ backgroundColor: 'var(--surface-secondary)', color: 'var(--muted)' }}
              title={catalogFromCache ? 'Vehicle command list loaded from saved copy' : 'Freshly synced from device'}
            >
              v{catalogVersion || deviceInfo.cat_ver}
              {catalogFromCache ? ' · cached' : ''}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={syncing || !transportConnected}
            aria-label="Sync vehicle state"
            className="p-2.5 rounded-xl border disabled:opacity-50"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Companion settings"
            className="p-2.5 rounded-xl border"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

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
              {transportMode === 'mqtt' ? 'Connected via Remote MQTT' : 'Connected via Tailscale / LAN'}
            </p>
            <p className="truncate" style={{ color: 'var(--muted)' }}>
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
            className="px-3 py-2 rounded-xl text-xs font-semibold border shrink-0"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            Switch to Bluetooth
          </button>
        </div>
      )}

      {/* Disconnect Banner (BLE lost) */}
      {!isRemoteMode && disconnected && (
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
              Bluetooth connection lost
            </p>
            <p style={{ color: 'var(--muted)' }}>
              Reconnect when in Bluetooth range{remoteReady ? ', or switch to Remote Control.' : '.'}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {remoteReady && (
              <button
                type="button"
                disabled={remoteConnecting}
                onClick={onSwitchToRemote}
                className="px-3 py-2 rounded-xl text-xs font-semibold border disabled:opacity-50"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {remoteConnecting ? 'Connecting…' : 'Use Remote'}
              </button>
            )}
            <button
              type="button"
              onClick={onReconnect}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Reconnect
            </button>
          </div>
        </div>
      )}

      {/* Shared Mobile-First Vehicle Cockpit from frontend/src/components/VehicleDashboard.tsx */}
      <main className="flex-1">
        <VehicleDashboard
          catalog={adaptedCatalog}
          activeVehicle={vehicle}
          unitSystem={unitSystem}
          systemStatus={systemStatus}
          externalTransport={activeTransport}
          onNavigateToSettings={() => onOpenWizard('wifi')}
        />
      </main>

      {/* Phone-as-a-Key (PaaK) Quick Card */}
      <section
        aria-label="Phone auto lock and unlock"
        className="mt-4 rounded-2xl p-4 border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setPaakModalOpen(true)}
            className="min-w-0 text-left flex-1"
          >
            <p className="text-sm font-semibold flex items-center gap-1.5">
              <KeyRound
                className="w-4 h-4 shrink-0"
                style={{ color: paakSettings.enabled ? 'var(--success)' : 'var(--muted)' }}
              />
              Phone auto lock and unlock
              <span
                className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: paakSettings.enabled
                    ? 'color-mix(in oklch, var(--success) 16%, transparent)'
                    : 'var(--surface-secondary)',
                  color: paakSettings.enabled ? 'var(--success)' : 'var(--muted)',
                }}
              >
                {paakSettings.enabled ? 'On' : 'Off'}
              </span>
            </p>
            <p className="text-xs font-mono mt-0.5 truncate" style={{ color: 'var(--muted)' }}>
              Unlock ≥ {paakSettings.enterRssi} dBm · Lock ≤ {paakSettings.exitRssi} dBm ({paakSettings.exitTimeoutS}s)
            </p>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {bgStatus.platform === 'android' && !bgStatus.ignoringBatteryOptimizations && paakSettings.enabled && (
              <button
                type="button"
                onClick={onRequestBatteryExemption}
                title="Exempt from Android Battery Optimization"
                className="p-2 rounded-xl border"
                style={{
                  backgroundColor: 'color-mix(in oklch, var(--accent) 12%, transparent)',
                  borderColor: 'color-mix(in oklch, var(--accent) 35%, transparent)',
                  color: 'var(--accent)',
                }}
              >
                <BatteryWarning className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              disabled={disconnected || isRemoteMode}
              onClick={() => setCalibrationOpen(true)}
              title={isRemoteMode ? 'Needs a local Bluetooth connection' : 'Set near and far signal levels'}
              className="px-3 py-2 rounded-xl text-xs font-semibold border disabled:opacity-50 inline-flex items-center gap-1.5"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Calibrate
            </button>
          </div>
        </div>
      </section>

      {/* Quick Access (Widgets & Tiles / Shortcuts) Card */}
      <section
        aria-label="Quick Access"
        className="mt-4 rounded-2xl p-4 border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold flex items-center gap-1.5">
              <LayoutGrid className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              Quick Access
            </p>
            <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--muted)' }}>
              {quickAccessCaps.platform === 'android'
                ? 'Home Screen Widget & Quick Settings tiles'
                : quickAccessCaps.platform === 'ios'
                  ? 'Lock Screen Widgets & Siri Shortcuts'
                  : 'One-tap Lock, Climate & Preconditioning'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setQuickAccessOpen(true)}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border shrink-0"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            Set Up
          </button>
        </div>
      </section>

      {/* Away-from-Home Remote Access Card */}
      <section
        aria-label="Away-from-Home Remote Access"
        className="mt-4 rounded-2xl p-4 border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold flex items-center gap-1.5">
              <Cloud className="w-4 h-4 shrink-0" style={{ color: remoteReady ? 'var(--success)' : 'var(--muted)' }} />
              Remote Access
              {remoteReady && (
                <span
                  className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                  style={{
                    backgroundColor: 'color-mix(in oklch, var(--success) 16%, transparent)',
                    color: 'var(--success)',
                  }}
                >
                  {remoteSettings.mode === 'mqtt' ? 'MQTT' : 'LAN / VPN'}
                </span>
              )}
            </p>
            <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--muted)' }}>
              {remoteReady
                ? remoteSettings.autoFallback
                  ? 'Switches automatically when Bluetooth is out of range'
                  : 'Configured for manual remote control'
                : 'Optional remote access over MQTT or Tailscale/LAN'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenRemoteSettings}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border shrink-0"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            {remoteReady ? 'Edit' : 'Set Up'}
          </button>
        </div>
      </section>

      {/* Android Driving Extras Card */}
      <section
        aria-label="Driving Extras"
        className="mt-4 rounded-2xl p-4 border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold flex items-center gap-1.5">
              <Car className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              Driving Extras
              {(drivingSettings.navForwardingEnabled || abrpStats.active) && (
                <span
                  className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                  style={{
                    backgroundColor: 'color-mix(in oklch, var(--success) 16%, transparent)',
                    color: 'var(--success)',
                  }}
                >
                  Active
                </span>
              )}
            </p>
            <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--muted)' }}>
              Head-up display &amp; media · ABRP{abrpStats.sentCount > 0 ? ` (${abrpStats.sentCount} sent)` : ''} · Android Auto
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDrivingExtrasOpen(true)}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border shrink-0"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            Configure
          </button>
        </div>
      </section>

      {/* Open web dashboard Bar */}
      <section
        aria-label="Full Web UI"
        className="mt-4 rounded-2xl p-4 border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        {webUiUrl ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold flex items-center gap-1.5">
                <Wifi className="w-4 h-4" style={{ color: 'var(--success)' }} />
                Open web dashboard
              </p>
              <p className="text-xs font-mono truncate mt-0.5" style={{ color: 'var(--muted)' }}>
                {webUiUrl}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void openExternalWebUi(webUiUrl);
              }}
              className="px-3.5 py-2.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Launch
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold flex items-center gap-1.5">
                <WifiOff className="w-4 h-4" style={{ color: 'var(--muted)' }} />
                Bluetooth-only mode
              </p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                Add home Wi-Fi to edit automations in the web dashboard.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenWizard('wifi')}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 border"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              Add Wi-Fi
            </button>
          </div>
        )}
      </section>

      {/* Companion Settings Modal Dialog */}
      <ModalDialog
        open={settingsOpen}
        title="Companion Settings"
        subtitle={`${deviceInfo.id} · FW ${deviceInfo.fw}`}
        onClose={() => setSettingsOpen(false)}
      >
        <div className="space-y-3 text-sm">
          <div
            className="flex items-center justify-between p-3 rounded-xl"
            style={{ backgroundColor: 'var(--surface-secondary)' }}
          >
            <span>Temperature Units</span>
            <button
              type="button"
              onClick={onToggleUnitSystem}
              className="px-3 py-1 rounded-lg text-xs font-semibold"
              style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
            >
              {unitSystem === 'imperial' ? '°F (Imperial)' : '°C (Metric)'}
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setPaakModalOpen(true);
            }}
            className="w-full text-left p-3 rounded-xl font-medium"
            style={{ backgroundColor: 'var(--surface-secondary)' }}
          >
            Phone auto lock and unlock settings
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              onOpenRemoteSettings();
            }}
            className="w-full text-left p-3 rounded-xl font-medium"
            style={{ backgroundColor: 'var(--surface-secondary)' }}
          >
            Remote access when away (MQTT / Tailscale)
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setDrivingExtrasOpen(true);
            }}
            className="w-full text-left p-3 rounded-xl font-medium"
            style={{ backgroundColor: 'var(--surface-secondary)' }}
          >
            Driving extras (head-up display, ABRP &amp; Android Auto)
          </button>
          <button
            type="button"
            disabled={isRemoteMode}
            onClick={() => {
              setSettingsOpen(false);
              onOpenWizard('wifi');
            }}
            className="w-full text-left p-3 rounded-xl font-medium disabled:opacity-50"
            style={{ backgroundColor: 'var(--surface-secondary)' }}
          >
            Configure home Wi-Fi {isRemoteMode ? '(Bluetooth only)' : ''}
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              onOpenWizard('vehicle');
            }}
            className="w-full text-left p-3 rounded-xl font-medium"
            style={{ backgroundColor: 'var(--surface-secondary)' }}
          >
            Change Vehicle Model & Trim
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              onDisconnect();
            }}
            className="w-full text-left p-3 rounded-xl font-semibold"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--danger) 14%, transparent)',
              color: 'var(--danger)',
            }}
          >
            Disconnect & Switch Device
          </button>
        </div>
      </ModalDialog>

      <PaakSettingsModal
        open={paakModalOpen}
        paak={paakSettings}
        bgStatus={bgStatus}
        connected={!disconnected && client.isAuthenticated}
        busy={paakBusy}
        error={paakError}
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
    </div>
  );
}
