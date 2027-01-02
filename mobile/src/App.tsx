import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { getDrivingBlockReason, isDrivingUnsafe } from '@frontend/utils/drivingSafety';
import { loadRemoteClimateSettings } from '@frontend/utils/remoteClimateConfig';
import { catalogVersion as bundledCatalogVersion, vehicles as catalogVehicles } from 'virtual:can-do-vehicles';
import { CanDoBleClient, type PingResult } from './ble/client';
import {
  MAX_ACTIVITY_ENTRIES,
  appendActivityEntry,
  createActivityEntry,
  getConfirmationTarget,
  isCommandConfirmed,
  updateActivityEntry,
  type ActivityEntry,
  type ActivitySource,
} from './ble/activityLog';
import { CapacitorBleTransport } from './ble/capacitorTransport';
import {
  buildChargingStatusSnapshot,
  shouldNotifyChargingComplete,
  type ChargingStatusSnapshot,
} from './ble/chargingStatus';
import { ChargingStatusBridge } from './ble/chargingStatusBridge';
import {
  buildDepartureCommands,
  filterSchedulesForDevice,
  findDueSchedules,
  type DepartureSchedule,
} from './ble/departureSchedules';
import {
  PHONE_LOCATION_PARK_FALLBACK_MAX_AGE_MS,
  isVehicleMovingForLocation,
  isVehicleParkedForLocation,
  parseGearState,
  parseSpeedKph,
  pickFindMyCarCommand,
  shouldPushPhoneLocation,
  trackParkForLocationPush,
  type ParkedLocation,
  type PhoneLocationFix,
  type PhoneLocationPushState,
} from './ble/parkedLocation';
import { buildLastKnownSnapshot, summarizeSnapshot } from './ble/snapshots';
import { DrivingExtrasBridge, type DrivingExtrasNativeStatus } from './ble/drivingExtras';
import {
  ensureNotificationPermission,
  notifyDoorLockTransition,
  parseDoorLockState,
  triggerLockHaptic,
} from './ble/feedback';
import { MockBleTransport, type MockScenario } from './ble/mockTransport';
import { PaakBackgroundBridge, type PaakBackgroundStatus } from './ble/paakBackground';
import {
  QUICK_ACCESS_STATE_ENTITY_SET,
  QuickAccessBridge,
  buildQuickAccessSnapshot,
  parseQuickActionDeepLink,
  resolveQuickActionCommand,
  type QuickAccessActionId,
  type QuickAccessCapabilities,
} from './ble/quickAccess';
import {
  HudManeuverIcon,
  type CatalogSummaryEntity,
  type DeviceInfo,
  type ScannedCanDoDevice,
} from './ble/protocol';
import {
  buildCachedDeviceInfo,
  connectBleWithRetry,
  shouldAutoResumeDashboard,
  type BleReconnectTarget,
} from './ble/reconnectPolicy';
import {
  ABRP_API_KEY_SECRET_KEY,
  ABRP_TOKEN_SECRET_KEY,
  CapacitorAppStateStore,
  DEFAULT_MOBILE_SETTINGS,
  NativeSecureCredentialStore,
  REMOTE_MQTT_PASSWORD_SECRET_KEY,
  type DrivingExtrasSettings,
  type MobileSettings,
  type PaakSettings,
  type RemoteAccessSettings,
  type ChargingStatusSettings,
} from './ble/storage';
import { Dashboard } from './components/Dashboard';
import type { GarageEntry } from './components/GarageModal';
import { DeviceScanner } from './components/DeviceScanner';
import { RemoteAccessModal } from './components/RemoteAccessModal';
import { SetupWizard, type WizardStep } from './components/SetupWizard';
import { DASHBOARD_SYNC_ENTITY_IDS } from './data/dashboardConfig';
import {
  ABRP_TELEMETRY_ENTITY_SET,
  AbrpTelemetryRelay,
  BMS_AUTO_ENTITY_SET,
  isVehicleActiveForAbrp,
  type AbrpGpsFix,
  type AbrpRelayStats,
  type AbrpSendNowOverrides,
} from './driving/abrpRelay';
import { LanWsRemoteClient } from './remote/lanWsRemoteClient';
import { MqttRemoteClient } from './remote/mqttRemoteClient';
import {
  buildFallbackRemoteCatalog,
  isRemoteConfigReady,
  type RemoteConnectionStatus,
  type RemoteDeviceMeta,
  type RemoteTransportClient,
} from './remote/types';

type Screen = 'scanner' | 'wizard' | 'dashboard';

const CONFIRMATION_TIMEOUT_MS = 8_000;

function humanizeEntity(entity: string): string {
  return entity
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function quickActionLabel(action: QuickAccessActionId): string {
  switch (action) {
    case 'lock':
      return 'Lock doors';
    case 'unlock':
      return 'Unlock doors';
    case 'toggle_lock':
      return 'Toggle door locks';
    case 'climate_start':
      return 'Start remote climate';
    case 'climate_stop':
      return 'Stop remote climate';
    case 'toggle_climate':
      return 'Toggle remote climate';
    case 'precon_start':
      return 'Start battery preconditioning';
    case 'precon_stop':
      return 'Stop battery preconditioning';
    case 'toggle_precon':
      return 'Toggle battery preconditioning';
    case 'comfort_warmers':
      return 'Seat warmers and wheel heat';
    default:
      return 'Quick action';
  }
}

const MOCK_PRE_ENROLLED_PHONE = {
  phoneId: 'a1b2c3d4e5f6',
  keyHex: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
  name: 'Preview Phone',
};

function needsBackgroundService(s: MobileSettings): boolean {
  return (
    s.paak.enabled ||
    s.paak.driverProfile !== 'none' ||
    s.driving.navForwardingEnabled ||
    s.driving.mediaPopupEnabled ||
    s.driving.abrpEnabled ||
    s.findMyCarEnabled ||
    s.chargingStatus.enabled ||
    s.chargingStatus.notifyComplete
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function App() {
  const isNative = Capacitor.isNativePlatform();
  const [mockScenario, setMockScenario] = useState<MockScenario>('unprovisioned');

  const credStoreRef = useRef(new NativeSecureCredentialStore(isNative));
  const appStoreRef = useRef(new CapacitorAppStateStore(isNative));
  const mockTransportRef = useRef<MockBleTransport | null>(
    isNative
      ? null
      : new MockBleTransport({ scenario: 'unprovisioned', catalogVersion: bundledCatalogVersion })
  );
  const clientRef = useRef<CanDoBleClient>(
    new CanDoBleClient(
      isNative ? new CapacitorBleTransport() : mockTransportRef.current!,
      credStoreRef.current,
      appStoreRef.current
    )
  );

  const [screen, setScreen] = useState<Screen>('scanner');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [wizardStartStep, setWizardStartStep] = useState<WizardStep | undefined>(undefined);
  const [wizardSkipSetup, setWizardSkipSetup] = useState(false);
  const [settings, setSettings] = useState<MobileSettings>(DEFAULT_MOBILE_SETTINGS);
  const [savedDeviceIds, setSavedDeviceIds] = useState<string[]>([]);

  const [devices, setDevices] = useState<ScannedCanDoDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const [entityStates, setEntityStates] = useState<Record<string, string>>({});
  const [catalog, setCatalog] = useState<CatalogSummaryEntity[]>([]);
  const [catalogVersion, setCatalogVersion] = useState('');
  const [catalogFromCache, setCatalogFromCache] = useState(false);
  const [pingInfo, setPingInfo] = useState<PingResult | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [paakBusy, setPaakBusy] = useState(false);
  const [paakError, setPaakError] = useState<string | null>(null);
  const [bgStatus, setBgStatus] = useState<PaakBackgroundStatus>({
    supported: false,
    running: false,
    connected: false,
    authenticated: false,
    ignoringBatteryOptimizations: true,
    platform: 'web',
  });
  const [quickAccessCaps, setQuickAccessCaps] = useState<QuickAccessCapabilities>({
    platform: 'web',
    supportsQuickTiles: false,
    supportsPinTile: false,
    supportsHomeWidget: false,
    supportsPinWidget: false,
    supportsSiriShortcuts: false,
  });
  const [transportMode, setTransportMode] = useState<'ble' | 'mqtt' | 'lan'>('ble');
  const [remoteStatus, setRemoteStatus] = useState<RemoteConnectionStatus | null>(null);
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const [remoteConnecting, setRemoteConnecting] = useState(false);
  const [hasSavedRemotePassword, setHasSavedRemotePassword] = useState(false);
  const [drivingNativeStatus, setDrivingNativeStatus] = useState<DrivingExtrasNativeStatus>({
    supported: false,
    platform: 'web',
    notificationAccessGranted: false,
    androidAutoSupported: false,
    navForwardedCount: 0,
    mediaForwardedCount: 0,
  });
  const [hasSavedAbrpToken, setHasSavedAbrpToken] = useState(false);
  const [hasSavedAbrpApiKey, setHasSavedAbrpApiKey] = useState(false);
  const abrpRelayRef = useRef(new AbrpTelemetryRelay());
  const [abrpStats, setAbrpStats] = useState<AbrpRelayStats>(() => abrpRelayRef.current.getStats());
  const latestGpsRef = useRef<AbrpGpsFix | null>(null);

  const [lastUpdateMs, setLastUpdateMs] = useState<number | null>(null);
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([]);
  const [garageEntries, setGarageEntries] = useState<GarageEntry[]>([]);
  const [garageRevision, setGarageRevision] = useState(0);

  const activeBleIdRef = useRef<string | null>(null);
  const appActiveRef = useRef<boolean>(true);
  const appStateGenRef = useRef<number>(0);
  const bleSwitchInFlightRef = useRef<boolean>(false);
  const bleReconnectInFlightRef = useRef<boolean>(false);
  const settingsRef = useRef<MobileSettings>(DEFAULT_MOBILE_SETTINGS);
  const screenRef = useRef<Screen>('scanner');
  const transportModeRef = useRef<'ble' | 'mqtt' | 'lan'>('ble');
  const remoteClientRef = useRef<RemoteTransportClient | null>(null);
  const remoteStateListenersRef = useRef<Set<(entity: string, value: string) => void>>(new Set());
  const deviceInfoRef = useRef<DeviceInfo | null>(null);
  const entityStatesRef = useRef<Record<string, string>>({});
  const pendingDeepLinkActionRef = useRef<QuickAccessActionId | null>(null);
  const lastDoorLockRef = useRef<'locked' | 'unlocked' | null>(null);
  const vehicleTitleRef = useRef<string>('E-GMP Vehicle');
  const lastUpdateMsRef = useRef<number | null>(null);
  const activityLogRef = useRef<ActivityEntry[]>([]);
  const activityDeviceIdRef = useRef<string>('');
  const catalogRef = useRef<CatalogSummaryEntity[]>([]);
  const catalogVersionRef = useRef<string>('');
  const lastSnapshotSaveAtRef = useRef<number>(0);
  const quickAccessBridgeRef = useRef<{ sig: string; atMs: number }>({ sig: '', atMs: 0 });
  const quickAccessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chargingSnapshotRef = useRef<ChargingStatusSnapshot | null>(null);
  const chargingBridgeRef = useRef<{ sig: string; atMs: number }>({ sig: '', atMs: 0 });
  const findMyCarGpsRef = useRef<{
    lat: number;
    lon: number;
    accuracyM?: number;
    timestampMs: number;
  } | null>(null);
  const phoneLocationLastPushRef = useRef<PhoneLocationPushState | null>(null);
  const findMyCarParkCapturedRef = useRef<boolean>(false);
  const findMyCarLastGearRef = useRef<'P' | 'R' | 'N' | 'D' | null>(null);
  const findMyCarParkPushPendingRef = useRef<boolean>(false);

  catalogRef.current = catalog;
  catalogVersionRef.current = catalogVersion;

  const selectedVehicle = useMemo(
    () => catalogVehicles.find((v) => v.id === settings.vehicleId) ?? catalogVehicles[0],
    [settings.vehicleId]
  );

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  useEffect(() => {
    transportModeRef.current = transportMode;
  }, [transportMode]);

  useEffect(() => {
    deviceInfoRef.current = deviceInfo;
  }, [deviceInfo]);

  useEffect(() => {
    vehicleTitleRef.current = selectedVehicle
      ? selectedVehicle.make === 'Universal'
        ? selectedVehicle.name
        : `${selectedVehicle.make} ${selectedVehicle.model}`
      : 'E-GMP Vehicle';
  }, [selectedVehicle]);

  useEffect(() => {
    const id = deviceInfo?.id;
    if (!id) return;
    let cancelled = false;
    void (async () => {
      const stored = await appStoreRef.current.getActivityLog(id);
      if (cancelled) return;
      // Keep entries logged while the stored log was loading, then add stored history.
      const current = activityDeviceIdRef.current === id ? activityLogRef.current : stored;
      const currentIds = new Set(current.map((e) => e.id));
      const merged = [...current, ...stored.filter((e) => !currentIds.has(e.id))]
        .sort((a, b) => b.atMs - a.atMs)
        .slice(0, MAX_ACTIVITY_ENTRIES);
      activityDeviceIdRef.current = id;
      activityLogRef.current = merged;
      setActivityLog(merged);
    })();
    return () => {
      cancelled = true;
    };
  }, [deviceInfo?.id]);

  const markLiveUpdate = useCallback(() => {
    const now = Date.now();
    lastUpdateMsRef.current = now;
    setLastUpdateMs(now);
  }, []);

  /** Driving context from live telemetry, used to block unsafe commands from any source. */
  const getDrivingContext = useCallback(() => {
    const states = entityStatesRef.current;
    return {
      gear: parseGearState(states.vehicle_gear_state ?? states.gear_shifter_dial ?? states.selected_gear) ?? '',
      speedKph: parseSpeedKph(states.cluster_vehicle_speed ?? states.vehicle_speed) ?? 0,
    };
  }, []);

  const saveSnapshot = useCallback(
    (info: DeviceInfo | null, states: Record<string, string>, force = false) => {
      if (!info?.id) return;
      const now = Date.now();
      if (!force && now - lastSnapshotSaveAtRef.current < 5000) return;
      lastSnapshotSaveAtRef.current = now;
      const snap = buildLastKnownSnapshot({
        deviceId: info.id,
        updatedAtMs: now,
        states,
        allowedIds: DASHBOARD_SYNC_ENTITY_IDS,
        firmware: info.fw,
        catalogVersion: catalogVersionRef.current || info.cat_ver,
      });
      void appStoreRef.current
        .setLastSnapshot(info.id, snap)
        .then(() => setGarageRevision((r) => r + 1));
    },
    []
  );

  const pushActivityEntry = useCallback((entry: ActivityEntry) => {
    activityLogRef.current = appendActivityEntry(activityLogRef.current, entry).slice(
      0,
      MAX_ACTIVITY_ENTRIES
    );
    setActivityLog(activityLogRef.current);
    const deviceId = deviceInfoRef.current?.id || activityDeviceIdRef.current || 'unknown';
    void appStoreRef.current.setActivityLog(deviceId, activityLogRef.current);
  }, []);

  const updateActivity = useCallback((id: string, patch: Partial<ActivityEntry>) => {
    activityLogRef.current = updateActivityEntry(activityLogRef.current, id, patch);
    setActivityLog(activityLogRef.current);
    const deviceId = deviceInfoRef.current?.id || activityDeviceIdRef.current || 'unknown';
    void appStoreRef.current.setActivityLog(deviceId, activityLogRef.current);
  }, []);

  const sendTrackedCommand = useCallback(
    async (
      entity: string,
      command: string,
      label?: string,
      sourceOverride?: ActivitySource
    ): Promise<{ ok: boolean; confirmation?: Promise<'confirmed' | 'unconfirmed'> }> => {
      const activeRemote = transportModeRef.current !== 'ble' ? remoteClientRef.current : null;
      const client = clientRef.current;
      const source: ActivitySource =
        sourceOverride ?? (activeRemote ? 'remote' : 'phone');
      const entryLabel = (label && label.trim()) || humanizeEntity(entity);
      const beforeStates = { ...entityStatesRef.current };
      const connected = activeRemote
        ? activeRemote.connected &&
          (transportModeRef.current !== 'mqtt' || activeRemote.deviceOnline)
        : client.isAuthenticated;
      const entry = createActivityEntry({
        label: entryLabel,
        entity,
        command,
        source,
        status: 'sending',
      });
      pushActivityEntry(entry);
      const driveBlock = getDrivingBlockReason(entity, command, getDrivingContext());
      if (driveBlock) {
        updateActivity(entry.id, {
          status: 'failed',
          detail: driveBlock,
          doneAtMs: Date.now(),
        });
        return { ok: false };
      }
      if (!connected) {
        updateActivity(entry.id, {
          status: 'failed',
          detail: 'Not connected',
          doneAtMs: Date.now(),
        });
        return { ok: false };
      }
      let ok = false;
      try {
        ok = activeRemote
          ? await activeRemote.sendCommand(entity, command)
          : await client.sendCommand(entity, command);
      } catch {
        ok = false;
      }
      if (!ok) {
        updateActivity(entry.id, {
          status: 'failed',
          detail: 'The car link did not accept the command',
          doneAtMs: Date.now(),
        });
        return { ok: false };
      }
      updateActivity(entry.id, { status: 'acked' });
      const target = getConfirmationTarget(entity);
      const confirmation = new Promise<'confirmed' | 'unconfirmed'>((resolve) => {
        const startedAt = Date.now();
        let finished = false;
        let timer: ReturnType<typeof setInterval> | null = null;
        const finish = (state: 'confirmed' | 'unconfirmed') => {
          if (finished) return;
          finished = true;
          if (timer) clearInterval(timer);
          resolve(state);
          updateActivity(entry.id, {
            status: state,
            detail:
              state === 'confirmed'
                ? 'Car state confirmed'
                : 'No state change from the car',
            doneAtMs: Date.now(),
          });
        };
        const check = () => {
          const after = entityStatesRef.current[target.stateEntity];
          if (
            after !== undefined &&
            isCommandConfirmed(entity, command, beforeStates[target.stateEntity], after)
          ) {
            finish('confirmed');
          } else if (Date.now() - startedAt >= CONFIRMATION_TIMEOUT_MS) {
            finish('unconfirmed');
          }
        };
        timer = setInterval(check, 250);
        check();
      });
      return { ok: true, confirmation };
    },
    [getDrivingContext, pushActivityEntry, updateActivity]
  );

  const handleChargingUpdate = useCallback(
    (info: DeviceInfo | null, states: Record<string, string>) => {
      const snap = buildChargingStatusSnapshot(states);
      const prev = chargingSnapshotRef.current;
      chargingSnapshotRef.current = snap;
      if (!info) return;
      const cfg = settingsRef.current.chargingStatus;
      if (cfg.enabled) {
        if (snap.charging) {
          // Throttle native bridge calls: only send when shown values change or every 30 s.
          const sig = `${snap.socPercent ?? ''}|${snap.powerKw ?? ''}|${snap.minutesRemaining ?? ''}|${snap.chargeType ?? ''}|${vehicleTitleRef.current}|${settingsRef.current.unitSystem}`;
          const last = chargingBridgeRef.current;
          const now = Date.now();
          if (sig !== last.sig || now - last.atMs > 30_000) {
            chargingBridgeRef.current = { sig, atMs: now };
            void ChargingStatusBridge.update(snap, {
              vehicleTitle: vehicleTitleRef.current,
              unitSystem: settingsRef.current.unitSystem,
            });
          }
        } else if (prev?.charging) {
          chargingBridgeRef.current = { sig: '', atMs: 0 };
          void ChargingStatusBridge.clear();
        }
      } else if (prev?.charging) {
        chargingBridgeRef.current = { sig: '', atMs: 0 };
        void ChargingStatusBridge.clear();
      }
      if (cfg.notifyComplete && shouldNotifyChargingComplete(prev, snap)) {
        void ChargingStatusBridge.notifyChargingComplete({
          vehicleTitle: vehicleTitleRef.current,
          socPercent: snap.socPercent,
        });
      }
    },
    []
  );

  const pushPhoneLocation = useCallback(
    async (fix: PhoneLocationFix | null, options?: { force?: boolean }): Promise<boolean> => {
      if (!fix || !settingsRef.current.findMyCarEnabled) return false;
      const nowMs = Date.now();
      const activeFix: PhoneLocationFix = {
        lat: fix.lat,
        lon: fix.lon,
        ...(typeof fix.accuracyM === 'number' && Number.isFinite(fix.accuracyM)
          ? { accuracyM: fix.accuracyM }
          : {}),
        timestampMs: nowMs,
      };
      const remote = transportModeRef.current === 'ble' ? null : remoteClientRef.current;
      const remoteReady = Boolean(
        remote &&
          (transportModeRef.current === 'lan' ? remote.connected : remote.connected && remote.deviceOnline)
      );
      const bleClient = clientRef.current;
      const bleReady = !remote && Boolean(bleClient?.isAuthenticated);
      if (!remoteReady && !bleReady) return false;
      const targetDeviceId = remote
        ? remote.getDeviceMeta()?.deviceId ?? ''
        : bleClient?.currentDeviceInfo?.id ?? deviceInfoRef.current?.id ?? '';
      const targetKey = remote ? `remote:${targetDeviceId}` : `ble:${targetDeviceId}`;
      if (
        !shouldPushPhoneLocation(
          phoneLocationLastPushRef.current,
          activeFix,
          nowMs,
          targetKey,
          options?.force === true
        )
      ) {
        return false;
      }
      let ok = false;
      try {
        if (remote) {
          ok = remote.sendLocation ? await remote.sendLocation(activeFix) : false;
        } else if (bleClient) {
          ok = await bleClient.sendLocation(activeFix);
        }
      } catch {
        ok = false;
      }
      if (ok) {
        phoneLocationLastPushRef.current = {
          lat: activeFix.lat,
          lon: activeFix.lon,
          sentAtMs: Date.now(),
          ...(targetDeviceId ? { deviceId: targetKey } : {}),
        };
      }
      return ok;
    },
    []
  );

  const pushFreshPhoneLocation = useCallback(
    (options?: { force?: boolean }) => {
      const sendCached = () => {
        if (!settingsRef.current.findMyCarEnabled) return;
        const gps = findMyCarGpsRef.current;
        if (!gps) return;
        // Do not present an old cached fix as a fresh park-time location.
        if (Date.now() - gps.timestampMs > PHONE_LOCATION_PARK_FALLBACK_MAX_AGE_MS) return;
        void pushPhoneLocation(
          {
            lat: gps.lat,
            lon: gps.lon,
            ...(typeof gps.accuracyM === 'number' ? { accuracyM: gps.accuracyM } : {}),
            timestampMs: Date.now(),
          },
          options
        );
      };
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        sendCached();
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!settingsRef.current.findMyCarEnabled) return;
          const acc = pos.coords.accuracy;
          const fix: PhoneLocationFix = {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            ...(typeof acc === 'number' && Number.isFinite(acc) ? { accuracyM: acc } : {}),
            timestampMs: Date.now(),
          };
          findMyCarGpsRef.current = {
            lat: fix.lat,
            lon: fix.lon,
            ...(typeof fix.accuracyM === 'number' ? { accuracyM: fix.accuracyM } : {}),
            timestampMs: fix.timestampMs ?? Date.now(),
          };
          void pushPhoneLocation(fix, options);
        },
        () => sendCached(),
        { enableHighAccuracy: true, maximumAge: 5_000, timeout: 10_000 }
      );
    },
    [pushPhoneLocation]
  );

  const handleParkedLocationUpdate = useCallback(
    (info: DeviceInfo | null, states: Record<string, string>) => {
      const gear = parseGearState(
        states.vehicle_gear_state ?? states.gear_shifter_dial ?? states.selected_gear
      );
      const speed = parseSpeedKph(states.cluster_vehicle_speed ?? states.vehicle_speed);
      const parked = isVehicleParkedForLocation({ gear, speedKph: speed });
      const moving = isVehicleMovingForLocation({ gear, speedKph: speed });
      if (moving) findMyCarParkCapturedRef.current = false;
      if (!info || !settingsRef.current.findMyCarEnabled) {
        findMyCarLastGearRef.current = null;
        findMyCarParkPushPendingRef.current = false;
        return;
      }
      const tracker = trackParkForLocationPush(
        { lastGear: findMyCarLastGearRef.current, pending: findMyCarParkPushPendingRef.current },
        gear,
        parked
      );
      findMyCarLastGearRef.current = tracker.lastGear;
      findMyCarParkPushPendingRef.current = tracker.pending;
      if (tracker.shouldPush) {
        // Fresh location at park time: bypass the throttle and ask for a new GPS fix.
        pushFreshPhoneLocation({ force: true });
      }
      if (!parked || findMyCarParkCapturedRef.current) return;
      const existing = settingsRef.current.parkedLocations[info.id];
      if (existing && !tracker.shouldPush) return;
      const gps = findMyCarGpsRef.current;
      if (!gps) return;
      findMyCarParkCapturedRef.current = true;
      const loc: ParkedLocation = {
        lat: gps.lat,
        lon: gps.lon,
        ...(typeof gps.accuracyM === 'number' && Number.isFinite(gps.accuracyM)
          ? { accuracyM: gps.accuracyM }
          : {}),
        parkedAtMs: Date.now(),
      };
      const nextLocations = { ...settingsRef.current.parkedLocations, [info.id]: loc };
      void appStoreRef.current
        .saveSettings({ parkedLocations: nextLocations })
        .then((saved) => {
          settingsRef.current = saved;
          setSettings(saved);
        });
    },
    [pushFreshPhoneLocation]
  );

  const syncQuickAccessSnapshot = useCallback(
    (info: DeviceInfo | null, states: Record<string, string>, force = false) => {
      if (!info) return;
      const flush = (targetInfo: DeviceInfo, targetStates: Record<string, string>, forceWrite: boolean) => {
        const snap = buildQuickAccessSnapshot({
          deviceInfo: targetInfo,
          bleDeviceId: activeBleIdRef.current ?? '',
          vehicleTitle: vehicleTitleRef.current,
          entityStates: targetStates,
          unitSystem: settingsRef.current.unitSystem,
          climateSettings: loadRemoteClimateSettings(),
        });
        const sig = JSON.stringify({
          deviceId: snap.deviceId,
          bleDeviceId: snap.bleDeviceId,
          vehicleTitle: snap.vehicleTitle,
          socText: snap.socText,
          vbatVolts: snap.vbatVolts,
          doorLockState: snap.doorLockState,
          climateActive: snap.climateActive,
          preconActive: snap.preconActive,
          unitSystem: snap.unitSystem,
          climateSettings: snap.climateSettings,
        });
        const now = Date.now();
        if (!forceWrite && sig === quickAccessBridgeRef.current.sig && now - quickAccessBridgeRef.current.atMs < 15_000) {
          return;
        }
        quickAccessBridgeRef.current = { sig, atMs: now };
        void QuickAccessBridge.syncSnapshot(snap);
      };

      if (force) {
        if (quickAccessTimerRef.current !== null) {
          clearTimeout(quickAccessTimerRef.current);
          quickAccessTimerRef.current = null;
        }
        flush(info, states, true);
        return;
      }

      const elapsed = Date.now() - quickAccessBridgeRef.current.atMs;
      if (elapsed >= 400 && quickAccessTimerRef.current === null) {
        flush(info, states, false);
        return;
      }
      if (quickAccessTimerRef.current !== null) {
        clearTimeout(quickAccessTimerRef.current);
      }
      quickAccessTimerRef.current = setTimeout(() => {
        quickAccessTimerRef.current = null;
        const latestInfo = deviceInfoRef.current ?? info;
        flush(latestInfo, entityStatesRef.current, false);
      }, Math.max(50, 400 - elapsed));
    },
    []
  );

  const handleLiveTelemetryUpdate = useCallback(
    (info: DeviceInfo | null, changedEntity: string | null, allStates: Record<string, string>) => {
      markLiveUpdate();
      if (info) saveSnapshot(info, allStates);
      handleChargingUpdate(info, allStates);
      handleParkedLocationUpdate(info, allStates);
      if (!changedEntity || QUICK_ACCESS_STATE_ENTITY_SET.has(changedEntity)) {
        syncQuickAccessSnapshot(info, allStates);
      }
      if (!changedEntity || BMS_AUTO_ENTITY_SET.has(changedEntity)) {
        const pwr = allStates.bms_hv_power_kw?.trim() || '';
        const tMin = allStates.bms_temp_min_c?.trim() || '';
        const tMax = allStates.bms_temp_max_c?.trim() || '';
        const tempText = tMin && tMax ? `${tMin}–${tMax}°C` : tMax ? `${tMax}°C` : '';
        if (pwr || tempText) {
          void DrivingExtrasBridge.syncBmsTelemetry(pwr, tempText);
        }
      }
      if (!changedEntity || ABRP_TELEMETRY_ENTITY_SET.has(changedEntity)) {
        void abrpRelayRef.current.updateTelemetry(allStates, latestGpsRef.current);
      }
    },
    [
      syncQuickAccessSnapshot,
      markLiveUpdate,
      saveSnapshot,
      handleChargingUpdate,
      handleParkedLocationUpdate,
    ]
  );

  const executeQuickActionInForeground = useCallback(
    async (action: QuickAccessActionId): Promise<{ ok: boolean; message: string }> => {
      const activeRemote = transportModeRef.current !== 'ble' ? remoteClientRef.current : null;
      const client = clientRef.current;
      const canRun = activeRemote ? activeRemote.connected : client.isAuthenticated;
      if (!canRun) {
        return { ok: false, message: 'Not connected' };
      }
      if (action === 'sync_state') {
        const states = activeRemote
          ? await activeRemote.refreshStates()
          : await client.syncState(DASHBOARD_SYNC_ENTITY_IDS);
        entityStatesRef.current = states;
        setEntityStates(states);
        syncQuickAccessSnapshot(activeRemote ? deviceInfoRef.current : client.currentDeviceInfo, states);
        return { ok: true, message: 'Status updated' };
      }
      const snap = buildQuickAccessSnapshot({
        deviceInfo: activeRemote ? deviceInfoRef.current : client.currentDeviceInfo,
        bleDeviceId: activeBleIdRef.current ?? '',
        vehicleTitle: vehicleTitleRef.current,
        entityStates: entityStatesRef.current,
        unitSystem: settingsRef.current.unitSystem,
        climateSettings: loadRemoteClimateSettings(),
      });
      const target = resolveQuickActionCommand(action, snap);
      if (!target) {
        return { ok: false, message: 'Unknown action' };
      }
      const sendRes = await sendTrackedCommand(
        target.entity,
        target.command,
        quickActionLabel(action),
        'widget'
      );
      const ok = sendRes.ok;
      if (ok) {
        syncQuickAccessSnapshot(activeRemote ? deviceInfoRef.current : client.currentDeviceInfo, entityStatesRef.current);
      }
      return { ok, message: ok ? 'Command sent' : 'Command rejected' };
    },
    [sendTrackedCommand, syncQuickAccessSnapshot]
  );

  const disconnectRemote = useCallback(async () => {
    const existing = remoteClientRef.current;
    remoteClientRef.current = null;
    void ChargingStatusBridge.clear();
    if (existing) {
      await existing.disconnect();
    }
    setRemoteStatus(null);
  }, []);

  const connectRemote = useCallback(
    async (overrideSettings?: RemoteAccessSettings) => {
      const cfg = overrideSettings ?? settingsRef.current.remote;
      if (!isRemoteConfigReady(cfg)) {
        setScanError('Configure Remote Access (MQTT or Local Wi-Fi) first.');
        setRemoteModalOpen(true);
        return;
      }

      setRemoteConnecting(true);
      setScanError(null);
      try {
        await disconnectRemote();
        let remoteClient: RemoteTransportClient;
        if (cfg.mode === 'mqtt') {
          const savedPw = (await credStoreRef.current.getSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY)) ?? '';
          remoteClient = new MqttRemoteClient({
            brokerUrl: cfg.mqttBrokerUrl,
            deviceId: cfg.deviceId,
            username: cfg.mqttUsername,
            password: savedPw,
            topicPrefix: cfg.mqttTopicPrefix,
          });
        } else {
          remoteClient = new LanWsRemoteClient({
            baseUrl: cfg.lanBaseUrl,
            fallbackDeviceId: cfg.deviceId || settingsRef.current.lastDeviceId || '',
          });
        }

        const applyRemoteMeta = (meta: RemoteDeviceMeta) => {
          const prev = deviceInfoRef.current;
          if (!prev) return;
          const next: DeviceInfo = {
            ...prev,
            ...(meta.fw && meta.fw !== 'MQTT' && meta.fw !== 'LAN' ? { fw: meta.fw } : {}),
            ...(meta.catVer ? { cat_ver: meta.catVer } : {}),
            ...(typeof meta.vbat === 'number' && meta.vbat > 0 ? { vbat: meta.vbat } : {}),
            ...(typeof meta.min_12v_gate_enabled === 'boolean'
              ? { min_12v_gate_enabled: meta.min_12v_gate_enabled }
              : {}),
            ...(typeof meta.min_12v_gate_voltage === 'number' && Number.isFinite(meta.min_12v_gate_voltage)
              ? { min_12v_gate_voltage: meta.min_12v_gate_voltage }
              : {}),
            ...(typeof meta.low_vbat_cutoff_volts === 'number' && Number.isFinite(meta.low_vbat_cutoff_volts)
              ? { low_vbat_cutoff_volts: meta.low_vbat_cutoff_volts }
              : {}),
            ...(meta.can0 ? { can0: meta.can0 } : {}),
            ...(meta.can1 ? { can1: meta.can1 } : {}),
            ...(typeof meta.mitm_bridge_enabled === 'boolean'
              ? { mitm_bridge_enabled: meta.mitm_bridge_enabled }
              : {}),
            ...(meta.remote_buses !== undefined ? { remote_buses: meta.remote_buses } : {}),
          };
          const changed =
            next.fw !== prev.fw ||
            next.cat_ver !== prev.cat_ver ||
            next.vbat !== prev.vbat ||
            next.min_12v_gate_enabled !== prev.min_12v_gate_enabled ||
            next.min_12v_gate_voltage !== prev.min_12v_gate_voltage ||
            next.low_vbat_cutoff_volts !== prev.low_vbat_cutoff_volts ||
            next.can0 !== prev.can0 ||
            next.can1 !== prev.can1 ||
            next.mitm_bridge_enabled !== prev.mitm_bridge_enabled ||
            JSON.stringify(next.remote_buses ?? null) !== JSON.stringify(prev.remote_buses ?? null);
          if (changed) {
            deviceInfoRef.current = next;
            setDeviceInfo(next);
          }
        };

        remoteClient.onStatusChange((st) => {
          setRemoteStatus(st);
          if (!st.connected) void ChargingStatusBridge.clear();
        });
        remoteClient.onDeviceMetaChange?.((meta) => applyRemoteMeta(meta));
        remoteClient.onStateUpdate((entity, value, all) => {
          entityStatesRef.current = all;
          setEntityStates(all);
          for (const cb of remoteStateListenersRef.current) {
            try {
              cb(entity, value);
            } catch {
              // Ignore
            }
          }
          handleLiveTelemetryUpdate(deviceInfoRef.current, entity, all);
        });

        await remoteClient.connect();
        remoteClientRef.current = remoteClient;

        const meta = remoteClient.getDeviceMeta();
        const resolvedDeviceId =
          meta?.deviceId || cfg.deviceId || deviceInfoRef.current?.id || settingsRef.current.lastDeviceId || 'can_do';
        const [cachedCat, savedSnap] = await Promise.all([
          appStoreRef.current.getCatalogCache(resolvedDeviceId, 'dashboard'),
          appStoreRef.current.getLastSnapshot(resolvedDeviceId),
        ]);
        const nextCatalog = cachedCat?.entities.length ? cachedCat.entities : buildFallbackRemoteCatalog();
        const nextCatVer = cachedCat?.version || meta?.catVer || 'remote';

        const synthesizedInfo: DeviceInfo = {
          v: 1,
          fw: meta?.fw || (cfg.mode === 'mqtt' ? 'MQTT' : 'LAN'),
          cat_ver: nextCatVer,
          id: resolvedDeviceId,
          paired: true,
          pairing: false,
          unprov: false,
          wifi: true,
          ip: meta?.ip || '',
          mdns: meta?.mdns || '',
          vbat: meta?.vbat ?? 0,
          ...(typeof meta?.min_12v_gate_enabled === 'boolean'
            ? { min_12v_gate_enabled: meta.min_12v_gate_enabled }
            : {}),
          ...(typeof meta?.min_12v_gate_voltage === 'number' && Number.isFinite(meta.min_12v_gate_voltage)
            ? { min_12v_gate_voltage: meta.min_12v_gate_voltage }
            : {}),
          ...(typeof meta?.low_vbat_cutoff_volts === 'number' && Number.isFinite(meta.low_vbat_cutoff_volts)
            ? { low_vbat_cutoff_volts: meta.low_vbat_cutoff_volts }
            : {}),
          ...(meta?.can0 ? { can0: meta.can0 } : {}),
          ...(meta?.can1 ? { can1: meta.can1 } : {}),
          ...(typeof meta?.mitm_bridge_enabled === 'boolean'
            ? { mitm_bridge_enabled: meta.mitm_bridge_enabled }
            : {}),
          ...(meta?.remote_buses !== undefined ? { remote_buses: meta.remote_buses } : {}),
        };

        const liveStates = remoteClient.getStates();
        const initialStates = { ...(savedSnap?.states ?? {}), ...liveStates };
        const initialUpdateMs =
          Object.keys(liveStates).length > 0 ? Date.now() : (savedSnap?.updatedAtMs ?? null);
        lastUpdateMsRef.current = initialUpdateMs;
        setLastUpdateMs(initialUpdateMs);
        deviceInfoRef.current = synthesizedInfo;
        setDeviceInfo(synthesizedInfo);
        const latestMeta = remoteClient.getDeviceMeta();
        if (latestMeta) applyRemoteMeta(latestMeta);
        setCatalog(nextCatalog);
        setCatalogVersion(nextCatVer);
        setCatalogFromCache(Boolean(cachedCat));
        entityStatesRef.current = initialStates;
        setEntityStates(initialStates);
        transportModeRef.current = cfg.mode;
        setTransportMode(cfg.mode);
        setDisconnected(false);
        setSettingsOpen(false);
        setWizardSkipSetup(false);
        setGarageRevision((r) => r + 1);
        setScreen('dashboard');
        handleLiveTelemetryUpdate(synthesizedInfo, null, initialStates);
        void QuickAccessBridge.setForegroundConnected(true, false);
      } catch (err) {
        setScanError(err instanceof Error ? err.message : 'Remote connection failed');
      } finally {
        setRemoteConnecting(false);
      }
    },
    [disconnectRemote, handleLiveTelemetryUpdate]
  );

  const sendActiveCommand = useCallback(
    async (entity: string, command: string, description?: string) => {
      return sendTrackedCommand(entity, command, description);
    },
    [sendTrackedCommand]
  );

  const subscribeActiveStates = useCallback((cb: (entity: string, value: string) => void): (() => void) => {
    const unsubBle = clientRef.current.onStateUpdate((e, v) => {
      if (transportModeRef.current === 'ble') cb(e, v);
    });
    remoteStateListenersRef.current.add(cb);
    return () => {
      unsubBle();
      remoteStateListenersRef.current.delete(cb);
    };
  }, []);

  // Optional foreground GPS watcher while ABRP live telemetry relay is enabled
  useEffect(() => {
    if (!settings.driving.abrpEnabled || !settings.driving.abrpIncludeGps) {
      latestGpsRef.current = null;
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        latestGpsRef.current = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          elevation: pos.coords.altitude ?? undefined,
          heading: pos.coords.heading ?? undefined,
          speedKph: typeof pos.coords.speed === 'number' && pos.coords.speed >= 0 ? pos.coords.speed * 3.6 : undefined,
        };
      },
      () => {
        // Ignore denied/unavailable GPS; CAN telemetry still uploads cleanly
      },
      { enableHighAccuracy: false, maximumAge: 5_000, timeout: 10_000 }
    );
    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [settings.driving.abrpEnabled, settings.driving.abrpIncludeGps]);

  // Foreground periodic ABRP heartbeat while active (driving/charging) so steady
  // states (e.g. constant AC charging or GPS-only motion) still refresh ABRP on cadence.
  useEffect(() => {
    if (!settings.driving.abrpEnabled || disconnected) return;
    const intervalMs = Math.max(5, Math.min(60, settings.driving.abrpIntervalSec || 5)) * 1_000;
    const timer = window.setInterval(() => {
      if (!appActiveRef.current) return;
      const states = entityStatesRef.current;
      if (!isVehicleActiveForAbrp(states)) return;
      void abrpRelayRef.current.updateTelemetry(states, latestGpsRef.current);
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [settings.driving.abrpEnabled, settings.driving.abrpIntervalSec, disconnected]);

  const handleSaveRemoteSettings = useCallback(
    async (nextRemote: RemoteAccessSettings, newPassword: string | null) => {
      if (newPassword !== null) {
        if (newPassword.length === 0) {
          await credStoreRef.current.removeSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY);
          setHasSavedRemotePassword(false);
        } else {
          await credStoreRef.current.setSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY, newPassword);
          setHasSavedRemotePassword(true);
        }
      }
      const saved = await appStoreRef.current.saveSettings({ remote: nextRemote });
      setSettings(saved);
      settingsRef.current = saved;
    },
    []
  );

  const resolveBleTarget = useCallback(
    async (preferredDeviceId?: string): Promise<{ deviceId: string; bleDeviceId: string } | null> => {
      const candidateIds = [
        preferredDeviceId,
        deviceInfoRef.current?.id,
        settingsRef.current.remote.deviceId,
        settingsRef.current.lastDeviceId,
      ].filter((id): id is string => Boolean(id && id.trim()));

      if (activeBleIdRef.current) {
        return {
          deviceId: candidateIds[0] ?? 'can_do',
          bleDeviceId: activeBleIdRef.current,
        };
      }

      for (const id of candidateIds) {
        const cred = await credStoreRef.current.get(id);
        if (cred?.bleDeviceId) {
          return { deviceId: cred.deviceId, bleDeviceId: cred.bleDeviceId };
        }
      }

      if (settingsRef.current.lastBleDeviceId) {
        return {
          deviceId: candidateIds[0] ?? 'can_do',
          bleDeviceId: settingsRef.current.lastBleDeviceId,
        };
      }

      const savedIds = await credStoreRef.current.listDeviceIds();
      for (const id of savedIds) {
        const cred = await credStoreRef.current.get(id);
        if (cred?.bleDeviceId) {
          return { deviceId: cred.deviceId, bleDeviceId: cred.bleDeviceId };
        }
      }

      return null;
    },
    []
  );

  const syncNativePaakConfig = useCallback(
    async (
      targetDeviceId: string,
      bleDeviceId: string,
      paak: PaakSettings,
      modeOverride?: 'ble' | 'lan' | 'mqtt',
      remoteOverride?: RemoteAccessSettings
    ) => {
      if (!PaakBackgroundBridge.isNativeSupported()) return;
      const mode = modeOverride ?? transportModeRef.current;
      const isRemote = mode !== 'ble';
      const remoteCfg = remoteOverride ?? settingsRef.current.remote;
      const resolvedBle = await resolveBleTarget(targetDeviceId);
      const credLookupId = resolvedBle?.deviceId || targetDeviceId;
      const cred = credLookupId ? await credStoreRef.current.get(credLookupId) : null;
      const effectiveBleId = bleDeviceId || resolvedBle?.bleDeviceId || cred?.bleDeviceId || '';
      if (!isRemote && (!cred || !effectiveBleId)) return;
      const remotePassword =
        (await credStoreRef.current.getSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY)) ?? '';
      const s = settingsRef.current;
      const remoteDeviceId = remoteCfg.deviceId || targetDeviceId || 'can_do';
      const effectiveDeviceId = cred?.deviceId || (isRemote ? remoteDeviceId : targetDeviceId);
      const bgEnabled =
        paak.enabled ||
        paak.driverProfile !== 'none' ||
        s.driving.navForwardingEnabled ||
        s.driving.mediaPopupEnabled ||
        s.driving.abrpEnabled ||
        s.findMyCarEnabled ||
        s.chargingStatus.enabled ||
        s.chargingStatus.notifyComplete;
      await PaakBackgroundBridge.configure({
        enabled: bgEnabled,
        deviceId: effectiveDeviceId,
        bleDeviceId: effectiveBleId,
        deviceName: effectiveDeviceId,
        phoneId: cred?.phoneId ?? '',
        keyHex: cred?.keyHex ?? '',
        findMyCarEnabled: s.findMyCarEnabled,
        chargingStatusEnabled: s.chargingStatus.enabled,
        chargingNotifyComplete: s.chargingStatus.notifyComplete,
        chargingActive: Boolean(chargingSnapshotRef.current?.charging),
        vehicleTitle: vehicleTitleRef.current,
        unitSystem: s.unitSystem,
        transportMode: mode,
        remoteLanBaseUrl: remoteCfg.lanBaseUrl,
        remoteMqttUrl: remoteCfg.mqttBrokerUrl,
        remoteMqttUsername: remoteCfg.mqttUsername,
        remoteMqttPassword: remotePassword,
        remoteMqttTopicPrefix: remoteCfg.mqttTopicPrefix,
        remoteDeviceId: remoteCfg.deviceId,
      });
      // Pre-arm Android foreground service in quiet STANDBY while Activity is visibly
      // in foreground so screen lock activates background BLE in-process without
      // triggering Android 14-16 background FGS restrictions.
      if (appActiveRef.current && Capacitor.getPlatform() === 'android') {
        if (bgEnabled) {
          await PaakBackgroundBridge.enterStandby();
        } else {
          await PaakBackgroundBridge.stop();
        }
      }
      setBgStatus(await PaakBackgroundBridge.getStatus());
    },
    [resolveBleTarget]
  );

  const handleSaveDrivingExtras = useCallback(
    async (nextDriving: DrivingExtrasSettings, newToken: string | null, newApiKey: string | null) => {
      if (newToken !== null) {
        if (newToken.length === 0) {
          await credStoreRef.current.removeSecret(ABRP_TOKEN_SECRET_KEY);
          setHasSavedAbrpToken(false);
        } else {
          await credStoreRef.current.setSecret(ABRP_TOKEN_SECRET_KEY, newToken);
          setHasSavedAbrpToken(true);
        }
      }
      if (newApiKey !== null) {
        if (newApiKey.length === 0) {
          await credStoreRef.current.removeSecret(ABRP_API_KEY_SECRET_KEY);
          setHasSavedAbrpApiKey(false);
        } else {
          await credStoreRef.current.setSecret(ABRP_API_KEY_SECRET_KEY, newApiKey);
          setHasSavedAbrpApiKey(true);
        }
      }
      const saved = await appStoreRef.current.saveSettings({ driving: nextDriving });
      setSettings(saved);
      settingsRef.current = saved;

      const [tok, key] = await Promise.all([
        credStoreRef.current.getSecret(ABRP_TOKEN_SECRET_KEY),
        credStoreRef.current.getSecret(ABRP_API_KEY_SECRET_KEY),
      ]);
      await DrivingExtrasBridge.configure({
        navForwardingEnabled: nextDriving.navForwardingEnabled,
        mediaPopupEnabled: nextDriving.mediaPopupEnabled,
        alertPopupEnabled: nextDriving.alertPopupEnabled,
        abrpEnabled: nextDriving.abrpEnabled,
        abrpIntervalSec: nextDriving.abrpIntervalSec,
        abrpIncludeGps: nextDriving.abrpIncludeGps,
        abrpUserToken: tok ?? '',
        abrpApiKey: key ?? '',
      });
      setDrivingNativeStatus(await DrivingExtrasBridge.getStatus());

      abrpRelayRef.current.configure({
        enabled: nextDriving.abrpEnabled,
        userToken: tok ?? '',
        apiKey: key ?? '',
        intervalSec: nextDriving.abrpIntervalSec,
        includeGps: nextDriving.abrpIncludeGps,
      });

      const info = deviceInfoRef.current;
      const targetId = info?.id || saved.remote.deviceId || saved.lastDeviceId || '';
      if (targetId && PaakBackgroundBridge.isNativeSupported()) {
        const remoteCfg = saved.remote;
        const needsBgRemote =
          saved.findMyCarEnabled ||
          saved.chargingStatus.enabled ||
          saved.chargingStatus.notifyComplete ||
          saved.driving.abrpEnabled;
        const bgMode: 'ble' | 'lan' | 'mqtt' =
          needsBgRemote && remoteCfg.enabled && isRemoteConfigReady(remoteCfg)
            ? remoteCfg.mode
            : 'ble';
        await syncNativePaakConfig(targetId, activeBleIdRef.current ?? '', saved.paak, bgMode, remoteCfg);
        if (
          !saved.paak.enabled &&
          saved.paak.driverProfile === 'none' &&
          !saved.driving.navForwardingEnabled &&
          !saved.driving.mediaPopupEnabled &&
          !saved.driving.abrpEnabled &&
          !saved.findMyCarEnabled &&
          !saved.chargingStatus.enabled &&
          !saved.chargingStatus.notifyComplete
        ) {
          await PaakBackgroundBridge.stop();
          setBgStatus(await PaakBackgroundBridge.getStatus());
        }
      }
    },
    [syncNativePaakConfig]
  );

  const hydrateDashboard = useCallback(async () => {
    const client = clientRef.current;
    if (!client.isAuthenticated) return;
    setSyncing(true);
    try {
      if (!client.isInteractive) {
        await client.upgradeToInteractive();
      }

      // Run BLE GATT hydration sequentially with per-step isolation so a slow/failed
      // catalog download or ping never starves the BLE queue or discards live state.
      let states = entityStatesRef.current;
      try {
        states = await client.syncState(DASHBOARD_SYNC_ENTITY_IDS);
        entityStatesRef.current = states;
        setEntityStates(states);
        markLiveUpdate();
      } catch {
        // Keep any states already received and continue hydrating metadata
      }

      let info = client.currentDeviceInfo;
      try {
        info = await client.readDeviceInfo();
        deviceInfoRef.current = info;
        setDeviceInfo(info);
      } catch {
        // Keep last known device info
      }

      handleLiveTelemetryUpdate(info, null, states);
      void QuickAccessBridge.setForegroundConnected(true);
      const initialLock = parseDoorLockState(states.door_locks);
      if (initialLock) {
        lastDoorLockRef.current = initialLock;
      }

      try {
        const ping = await client.ping();
        setPingInfo(ping);
      } catch {
        // Non-fatal
      }

      try {
        const remotePaak = await client.getPaakConfig();
        const curPaak = settingsRef.current.paak;
        if (
          curPaak.enabled !== remotePaak.paakEnabled ||
          curPaak.autoLock !== remotePaak.autoLock ||
          curPaak.autoUnlock !== remotePaak.autoUnlock ||
          curPaak.driverProfile !== remotePaak.driverProfile ||
          curPaak.enterRssi !== remotePaak.enterRssi ||
          curPaak.exitRssi !== remotePaak.exitRssi ||
          curPaak.exitTimeoutS !== remotePaak.exitTimeoutS
        ) {
          const synced = await appStoreRef.current.saveSettings({
            paak: {
              ...curPaak,
              enabled: remotePaak.paakEnabled,
              autoLock: remotePaak.autoLock,
              autoUnlock: remotePaak.autoUnlock,
              driverProfile: remotePaak.driverProfile,
              enterRssi: remotePaak.enterRssi,
              exitRssi: remotePaak.exitRssi,
              exitTimeoutS: remotePaak.exitTimeoutS,
            },
          });
          setSettings(synced);
        }
      } catch {
        // Non-fatal: older firmware may not support driver_profile or get_paak
      }

      try {
        const catRes = await client.syncCatalogSummary('dashboard');
        setCatalog(catRes.entities);
        setCatalogVersion(catRes.version);
        setCatalogFromCache(catRes.fromCache);
      } catch {
        // Non-fatal: dashboard continues rendering live states
      }

      saveSnapshot(info, entityStatesRef.current, true);
      setGarageRevision((r) => r + 1);

      const pending = pendingDeepLinkActionRef.current;
      if (pending) {
        pendingDeepLinkActionRef.current = null;
        void executeQuickActionInForeground(pending);
      }
    } finally {
      setSyncing(false);
    }
  }, [executeQuickActionInForeground, handleLiveTelemetryUpdate, markLiveUpdate, saveSnapshot]);

  const handleClearActivity = useCallback(() => {
    activityLogRef.current = [];
    setActivityLog([]);
    const deviceId = activityDeviceIdRef.current || deviceInfoRef.current?.id || 'unknown';
    void appStoreRef.current.setActivityLog(deviceId, []);
  }, []);

  const handleUpdateChargingSettings = useCallback(
    async (patch: Partial<ChargingStatusSettings>) => {
      const nextCfg = { ...settingsRef.current.chargingStatus, ...patch };
      const saved = await appStoreRef.current.saveSettings({ chargingStatus: nextCfg });
      settingsRef.current = saved;
      setSettings(saved);
      if (nextCfg.notifyComplete) {
        void ensureNotificationPermission();
      }
      if (!saved.chargingStatus.enabled) {
        void ChargingStatusBridge.clear();
      } else if (chargingSnapshotRef.current?.charging) {
        void ChargingStatusBridge.update(chargingSnapshotRef.current, {
          vehicleTitle: vehicleTitleRef.current,
          unitSystem: saved.unitSystem,
        });
      }
      const targetId = deviceInfoRef.current?.id || saved.remote.deviceId || saved.lastDeviceId || '';
      if (targetId && PaakBackgroundBridge.isNativeSupported()) {
        const bgMode: 'ble' | 'lan' | 'mqtt' =
          saved.remote.enabled && isRemoteConfigReady(saved.remote) ? saved.remote.mode : 'ble';
        void syncNativePaakConfig(targetId, activeBleIdRef.current ?? '', saved.paak, bgMode, saved.remote);
      }
    },
    [syncNativePaakConfig]
  );

  const handleToggleFindMyCar = useCallback(
    async (enabled: boolean) => {
      const saved = await appStoreRef.current.saveSettings({ findMyCarEnabled: enabled });
      settingsRef.current = saved;
      setSettings(saved);
      if (enabled) {
        findMyCarParkCapturedRef.current = false;
      } else {
        findMyCarGpsRef.current = null;
        phoneLocationLastPushRef.current = null;
        findMyCarParkPushPendingRef.current = false;
      }
      const targetId = deviceInfoRef.current?.id || saved.remote.deviceId || saved.lastDeviceId || '';
      if (targetId && PaakBackgroundBridge.isNativeSupported()) {
        const bgMode: 'ble' | 'lan' | 'mqtt' =
          saved.remote.enabled && isRemoteConfigReady(saved.remote) ? saved.remote.mode : 'ble';
        void syncNativePaakConfig(targetId, activeBleIdRef.current ?? '', saved.paak, bgMode, saved.remote);
      }
    },
    [syncNativePaakConfig]
  );

  const handleDeleteParkedLocation = useCallback(async () => {
    const deviceId = deviceInfoRef.current?.id;
    if (!deviceId) return;
    const next = { ...settingsRef.current.parkedLocations };
    delete next[deviceId];
    const saved = await appStoreRef.current.saveSettings({ parkedLocations: next });
    settingsRef.current = saved;
    setSettings(saved);
    // Do not re-capture the deleted spot until the car moves or the user turns the feature back on.
    findMyCarParkCapturedRef.current = true;
  }, []);

  const handleFlashLights = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const pick = pickFindMyCarCommand(catalogRef.current);
    if (!pick) return { ok: false, message: 'This car does not report a lights flash command.' };
    const res = await sendTrackedCommand(pick.entity, pick.command, 'Flash lights');
    return res.ok
      ? { ok: true, message: 'Lights flash sent.' }
      : { ok: false, message: 'Could not send the lights command. Check the connection.' };
  }, [sendTrackedCommand]);

  const handleChangeSchedules = useCallback(async (nextSchedules: DepartureSchedule[]) => {
    const currentId = deviceInfoRef.current?.id;
    const existing = settingsRef.current.schedules;
    // The modal only edits the current car's list; keep schedules saved for other cars.
    const others = currentId ? existing.filter((s) => s.deviceId && s.deviceId !== currentId) : [];
    const mine = currentId
      ? nextSchedules.map((s) => ({ ...s, deviceId: currentId }))
      : nextSchedules;
    const saved = await appStoreRef.current.saveSettings({ schedules: [...others, ...mine] });
    settingsRef.current = saved;
    setSettings(saved);
  }, []);

  const runScheduleNow = useCallback(
    async (schedule: DepartureSchedule): Promise<{ ok: boolean; message: string }> => {
      const activeRemote = transportModeRef.current !== 'ble' ? remoteClientRef.current : null;
      const client = clientRef.current;
      const connected = activeRemote
        ? activeRemote.connected &&
          (transportModeRef.current !== 'mqtt' || activeRemote.deviceOnline)
        : client.isAuthenticated;
      if (!connected) return { ok: false, message: 'Not connected. Connect Bluetooth or Remote first.' };
      const currentId = deviceInfoRef.current?.id;
      if (schedule.deviceId && currentId && schedule.deviceId !== currentId) {
        return { ok: false, message: 'This schedule belongs to another car.' };
      }
      if (isDrivingUnsafe(getDrivingContext())) {
        return { ok: false, message: 'Schedules are paused while the car is driving.' };
      }
      const commands = buildDepartureCommands(schedule);
      if (commands.length === 0) return { ok: false, message: 'This schedule has no actions.' };
      let sent = 0;
      for (const c of commands) {
        const res = await sendTrackedCommand(c.entity, c.command, c.label, 'schedule');
        if (res.ok) sent += 1;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (sent === 0) return { ok: false, message: 'The car did not accept the schedule actions.' };
      return {
        ok: true,
        message:
          sent === commands.length
            ? `${schedule.label || 'Departure'} started.`
            : `Sent ${sent} of ${commands.length} actions.`,
      };
    },
    [getDrivingContext, sendTrackedCommand]
  );

  const runDueSchedules = useCallback(async () => {
    const s = settingsRef.current;
    const currentId = deviceInfoRef.current?.id;
    if (!currentId || s.schedules.length === 0) return;
    if (isDrivingUnsafe(getDrivingContext())) return;
    const due = findDueSchedules(
      filterSchedulesForDevice(s.schedules, currentId),
      Date.now(),
      s.scheduleRuns
    );
    if (due.length === 0) return;
    const activeRemote = transportModeRef.current !== 'ble' ? remoteClientRef.current : null;
    const client = clientRef.current;
    const connected = activeRemote
      ? activeRemote.connected &&
        (transportModeRef.current !== 'mqtt' || activeRemote.deviceOnline)
      : client.isAuthenticated;
    if (!connected) return;
    for (const item of due) {
      const res = await runScheduleNow(item.schedule);
      if (!res.ok) continue;
      const ids = new Set(settingsRef.current.schedules.map((x) => x.id));
      const nextRuns: Record<string, string> = {};
      for (const [k, v] of Object.entries(settingsRef.current.scheduleRuns)) {
        if (ids.has(k)) nextRuns[k] = v;
      }
      nextRuns[item.schedule.id] = item.occurrenceKey;
      const saved = await appStoreRef.current.saveSettings({ scheduleRuns: nextRuns });
      settingsRef.current = saved;
      setSettings(saved);
    }
  }, [getDrivingContext, runScheduleNow]);

  const handleRunHealthTest = useCallback(async (): Promise<{
    ok: boolean;
    message: string;
    atMs: number;
  }> => {
    const startedAtMs = Date.now();
    if (transportModeRef.current !== 'ble') {
      const rc = remoteClientRef.current;
      if (!rc?.connected) {
        return { ok: false, message: 'Remote link is not connected.', atMs: startedAtMs };
      }
      try {
        const states = await rc.refreshStates();
        entityStatesRef.current = states;
        setEntityStates(states);
        markLiveUpdate();
        saveSnapshot(deviceInfoRef.current, states, true);
        const meta = rc.getDeviceMeta();
        return {
          ok: true,
          message: `Remote link OK · ${Object.keys(states).length} live values${
            meta?.fw ? ` · firmware ${meta.fw}` : ''
          }`,
          atMs: Date.now(),
        };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'Remote link test failed.',
          atMs: Date.now(),
        };
      }
    }
    const client = clientRef.current;
    if (!client.isAuthenticated) {
      return { ok: false, message: 'Bluetooth is not connected.', atMs: startedAtMs };
    }
    try {
      if (!client.isInteractive) await client.upgradeToInteractive();
      const ping = await client.ping();
      setPingInfo(ping);
      const info = await client.readDeviceInfo().catch(() => client.currentDeviceInfo);
      if (info) {
        deviceInfoRef.current = info;
        setDeviceInfo(info);
      }
      const states = await client.syncState(DASHBOARD_SYNC_ENTITY_IDS).catch(() => null);
      if (states) {
        entityStatesRef.current = states;
        setEntityStates(states);
      }
      markLiveUpdate();
      saveSnapshot(info, states ?? entityStatesRef.current, true);
      return {
        ok: true,
        message: `Bluetooth OK · signal ${ping.rssi} dBm · phone key ${ping.paak}`,
        atMs: Date.now(),
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Bluetooth test failed.',
        atMs: Date.now(),
      };
    }
  }, [markLiveUpdate, saveSnapshot]);

  const handleSwitchGarageDevice = useCallback(
    async (targetDeviceId: string): Promise<{ ok: boolean; message: string }> => {
      if (deviceInfoRef.current?.id === targetDeviceId) {
        return { ok: true, message: 'Already connected' };
      }
      const cred = await credStoreRef.current.get(targetDeviceId);
      if (!cred?.bleDeviceId) {
        return {
          ok: false,
          message: 'This car has no saved Bluetooth address. Pair it again to switch.',
        };
      }
      setSettingsOpen(false);
      setWizardSkipSetup(false);
      await disconnectRemote();
      setTransportMode('ble');
      transportModeRef.current = 'ble';
      try {
        await clientRef.current.disconnect();
      } catch {
        // Ignore
      }
      try {
        const res = await clientRef.current.connect(cred.bleDeviceId);
        activeBleIdRef.current = cred.bleDeviceId;
        deviceInfoRef.current = res.deviceInfo;
        setDeviceInfo(res.deviceInfo);
        setAuthenticated(res.authenticated);
        setPairingOpen(res.pairingOpen);
        setDisconnected(false);
        findMyCarParkCapturedRef.current = false;
        findMyCarLastGearRef.current = null;
        findMyCarParkPushPendingRef.current = false;
        chargingSnapshotRef.current = null;
        chargingBridgeRef.current = { sig: '', atMs: 0 };
        void ChargingStatusBridge.clear();
        if (activityDeviceIdRef.current !== res.deviceInfo.id) {
          activityDeviceIdRef.current = res.deviceInfo.id;
          activityLogRef.current = [];
          setActivityLog([]);
        }
        const loaded = await appStoreRef.current.getSettings();
        const savedVehicle = loaded.garageVehicles?.[res.deviceInfo.id]?.vehicleId;
        const targetVehicle =
          savedVehicle && catalogVehicles.some((v) => v.id === savedVehicle)
            ? savedVehicle
            : loaded.vehicleId;
        const saved = await appStoreRef.current.saveSettings({
          vehicleId: targetVehicle,
          garageVehicles: {
            ...loaded.garageVehicles,
            [res.deviceInfo.id]: {
              ...(loaded.garageVehicles?.[res.deviceInfo.id] ?? {}),
              vehicleId: targetVehicle,
            },
          },
        });
        settingsRef.current = saved;
        setSettings(saved);
        const snap = await appStoreRef.current.getLastSnapshot(res.deviceInfo.id);
        const merged = {
          ...(snap?.states ?? {}),
          ...(res.authenticated ? clientRef.current.currentStates : {}),
        };
        entityStatesRef.current = merged;
        setEntityStates(merged);
        const initialMs = res.authenticated ? (snap?.updatedAtMs ?? null) : null;
        lastUpdateMsRef.current = initialMs;
        setLastUpdateMs(initialMs);
        setGarageRevision((r) => r + 1);
        if (res.authenticated) {
          void syncNativePaakConfig(res.deviceInfo.id, cred.bleDeviceId, saved.paak, 'ble');
          setScreen('dashboard');
          await hydrateDashboard();
        } else {
          setWizardSkipSetup(!res.deviceInfo.unprov);
          setWizardStartStep('pair');
          setScreen('wizard');
        }
        return { ok: true, message: 'Switched car' };
      } catch {
        return { ok: false, message: 'Could not reach this car. Move closer and try again.' };
      }
    },
    [disconnectRemote, hydrateDashboard, syncNativePaakConfig]
  );

  useEffect(() => {
    const tick = () => {
      void runDueSchedules();
    };
    const timer = setInterval(tick, 30_000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    tick();
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [runDueSchedules]);

  useEffect(() => {
    if (!settings.findMyCarEnabled) {
      findMyCarGpsRef.current = null;
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    const savePos = (pos: GeolocationPosition) => {
      const acc = pos.coords.accuracy;
      const fix: PhoneLocationFix = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        ...(typeof acc === 'number' && Number.isFinite(acc) ? { accuracyM: acc } : {}),
        timestampMs: Date.now(),
      };
      findMyCarGpsRef.current = {
        lat: fix.lat,
        lon: fix.lon,
        ...(typeof fix.accuracyM === 'number' ? { accuracyM: fix.accuracyM } : {}),
        timestampMs: fix.timestampMs ?? Date.now(),
      };
      void pushPhoneLocation(fix);
    };
    const watchId = navigator.geolocation.watchPosition(savePos, () => {}, {
      enableHighAccuracy: true,
      maximumAge: 15_000,
      timeout: 20_000,
    });
    navigator.geolocation.getCurrentPosition(savePos, () => {}, {
      enableHighAccuracy: true,
      maximumAge: 30_000,
      timeout: 15_000,
    });
    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [settings.findMyCarEnabled, pushPhoneLocation]);

  useEffect(() => {
    if (!settings.findMyCarEnabled) {
      phoneLocationLastPushRef.current = null;
      return;
    }
    const pushCurrent = () => {
      const gps = findMyCarGpsRef.current;
      if (!gps) return;
      void pushPhoneLocation({
        lat: gps.lat,
        lon: gps.lon,
        ...(typeof gps.accuracyM === 'number' ? { accuracyM: gps.accuracyM } : {}),
        timestampMs: Date.now(),
      });
    };
    const timer = setInterval(pushCurrent, 30_000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') pushCurrent();
    };
    document.addEventListener('visibilitychange', onVisibility);
    pushCurrent();
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    settings.findMyCarEnabled,
    pushPhoneLocation,
    authenticated,
    transportMode,
    remoteStatus?.connected,
    remoteStatus?.deviceOnline,
    deviceInfo?.id,
  ]);

  useEffect(() => {
    const disconnected = transportMode === 'ble' ? !authenticated : !remoteStatus?.connected;
    if (disconnected) {
      phoneLocationLastPushRef.current = null;
    }
  }, [authenticated, transportMode, remoteStatus?.connected]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ids = [...new Set([...savedDeviceIds, ...(deviceInfo?.id ? [deviceInfo.id] : [])])];
      const entries: GarageEntry[] = [];
      for (const id of ids) {
        const [cred, snap] = await Promise.all([
          credStoreRef.current.get(id),
          appStoreRef.current.getLastSnapshot(id),
        ]);
        const vehicleIdFor =
          settings.garageVehicles[id]?.vehicleId ??
          (deviceInfo?.id === id ? settings.vehicleId : undefined);
        const v = catalogVehicles.find((x) => x.id === vehicleIdFor);
        const vehicleTitle = v
          ? v.make === 'Universal'
            ? v.name
            : `${v.make} ${v.model}`
          : deviceInfo?.id === id
            ? 'Current car'
            : 'Vehicle not set';
        entries.push({
          deviceId: id,
          bleDeviceId: cred?.bleDeviceId ?? '',
          label: settings.garageVehicles[id]?.label || vehicleTitle,
          vehicleTitle,
          vehicleTrim: v?.trim,
          isCurrent: deviceInfo?.id === id,
          statusText: snap ? summarizeSnapshot(snap) : 'No saved status yet',
          updatedAtMs: snap?.updatedAtMs ?? null,
          pairedAt: cred?.pairedAt,
        });
      }
      entries.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
      if (!cancelled) setGarageEntries(entries);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    savedDeviceIds,
    settings.garageVehicles,
    settings.vehicleId,
    deviceInfo?.id,
    garageRevision,
  ]);

  const deviceSchedules = useMemo(
    () => filterSchedulesForDevice(settings.schedules, deviceInfo?.id),
    [settings.schedules, deviceInfo?.id]
  );

  const findBleTargetByScan = useCallback(
    async (target: BleReconnectTarget, scanTimeoutMs = 3_000): Promise<string | null> => {
      const client = clientRef.current;
      let matchedBleId: string | null = null;
      await client.initialize();
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void client.stopScan().finally(resolve);
        };
        const timer = setTimeout(finish, scanTimeoutMs);
        void client
          .scan((dev) => {
            if (
              dev.bleDeviceId === target.bleDeviceId ||
              (target.deviceId && dev.name === target.deviceId)
            ) {
              matchedBleId = dev.bleDeviceId;
              finish();
            }
          }, scanTimeoutMs)
          .catch(finish);
      });
      return matchedBleId;
    },
    []
  );

  const reconnectBleTarget = useCallback(
    async (
      target: BleReconnectTarget,
      options?: {
        initialDelayMs?: number;
        retryDelaysMs?: readonly number[];
        scanFallbackTimeoutMs?: number;
        isStale?: () => boolean;
        showReconnecting?: boolean;
        fallbackToRemoteOnFail?: boolean;
      }
    ): Promise<boolean> => {
      if (bleReconnectInFlightRef.current) return false;
      const isCancelled = () => Boolean(options?.isStale?.()) || !appActiveRef.current;
      if (isCancelled()) return false;

      bleReconnectInFlightRef.current = true;
      const showSpinner = options?.showReconnecting !== false;
      if (showSpinner) {
        setReconnecting(true);
      }

      const client = clientRef.current;
      try {
        const outcome = await connectBleWithRetry({
          target,
          initialDelayMs: options?.initialDelayMs ?? 0,
          ...(options?.retryDelaysMs !== undefined ? { retryDelaysMs: options.retryDelaysMs } : {}),
          ...(options?.scanFallbackTimeoutMs !== undefined
            ? { scanFallbackTimeoutMs: options.scanFallbackTimeoutMs }
            : {}),
          isCancelled,
          initialize: () => client.initialize(),
          connect: (bleId) => client.connect(bleId),
          findByScan: (timeoutMs) => findBleTargetByScan(target, timeoutMs),
        });

        if (outcome.status === 'cancelled') {
          if (client.isConnected && !appActiveRef.current) {
            await withTimeout(client.disconnect(), 1_000);
          }
          return false;
        }

        if (outcome.status === 'connected') {
          if (isCancelled()) {
            await withTimeout(client.disconnect(), 1_000);
            return false;
          }
          const { bleDeviceId, result: res } = outcome;
          activeBleIdRef.current = bleDeviceId;
          deviceInfoRef.current = res.deviceInfo;
          setDeviceInfo(res.deviceInfo);
          setAuthenticated(res.authenticated);
          setPairingOpen(res.pairingOpen);
          setDisconnected(false);
          if (res.authenticated) {
            transportModeRef.current = 'ble';
            setTransportMode('ble');
            screenRef.current = 'dashboard';
            setScreen('dashboard');
            void syncNativePaakConfig(res.deviceInfo.id, bleDeviceId, settingsRef.current.paak, 'ble');
            await hydrateDashboard();
            return true;
          }
          setWizardSkipSetup(!res.deviceInfo.unprov);
          setWizardStartStep('pair');
          screenRef.current = 'wizard';
          setScreen('wizard');
          return false;
        }

        if (!isCancelled()) {
          setDisconnected(true);
          const rCfg = settingsRef.current.remote;
          if (
            options?.fallbackToRemoteOnFail !== false &&
            screenRef.current === 'dashboard' &&
            transportModeRef.current === 'ble' &&
            rCfg.enabled &&
            rCfg.autoFallback &&
            isRemoteConfigReady(rCfg)
          ) {
            void connectRemote(rCfg);
          }
        }
        return false;
      } finally {
        bleReconnectInFlightRef.current = false;
        if (showSpinner) {
          setReconnecting(false);
        }
      }
    },
    [connectRemote, findBleTargetByScan, hydrateDashboard, syncNativePaakConfig]
  );

  const trySwitchToBle = useCallback(
    async (options?: { direct?: boolean; scanTimeoutMs?: number }): Promise<boolean> => {
      if (bleSwitchInFlightRef.current || bleReconnectInFlightRef.current) return false;
      if (transportModeRef.current === 'ble' || screenRef.current !== 'dashboard') return false;
      const target = await resolveBleTarget();
      if (!target) return false;

      bleSwitchInFlightRef.current = true;
      const client = clientRef.current;
      try {
        let connectBleId: string | null = options?.direct ? target.bleDeviceId : null;

        if (!connectBleId) {
          connectBleId = await findBleTargetByScan(target, options?.scanTimeoutMs ?? 3_000);
        }

        const currentMode = transportModeRef.current as 'ble' | 'mqtt' | 'lan';
        const currentScreen = screenRef.current as Screen;
        if (!connectBleId || currentMode === 'ble' || currentScreen !== 'dashboard') {
          return false;
        }

        const res = await client.connect(connectBleId);
        if (!res.authenticated || (screenRef.current as Screen) !== 'dashboard') {
          await client.disconnect().catch(() => {});
          return false;
        }

        activeBleIdRef.current = connectBleId;
        await disconnectRemote();
        transportModeRef.current = 'ble';
        setTransportMode('ble');
        deviceInfoRef.current = res.deviceInfo;
        setDeviceInfo(res.deviceInfo);
        setAuthenticated(true);
        setPairingOpen(res.pairingOpen);
        setDisconnected(false);
        setReconnecting(false);
        void syncNativePaakConfig(res.deviceInfo.id, connectBleId, settingsRef.current.paak, 'ble');
        await hydrateDashboard();
        return true;
      } catch {
        return false;
      } finally {
        bleSwitchInFlightRef.current = false;
      }
    },
    [disconnectRemote, findBleTargetByScan, hydrateDashboard, resolveBleTarget, syncNativePaakConfig]
  );

  // Opportunistically switch back from Remote (MQTT/LAN) to Bluetooth when the car returns to range
  useEffect(() => {
    if (!isNative || screen !== 'dashboard' || transportMode === 'ble') return;
    let cancelled = false;
    const probe = () => {
      if (cancelled || !appActiveRef.current || remoteConnecting) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void trySwitchToBle({ scanTimeoutMs: 2_500 });
    };
    const initialTimer = setTimeout(probe, 4_000);
    const intervalTimer = setInterval(probe, 20_000);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    };
  }, [isNative, screen, transportMode, remoteConnecting, trySwitchToBle]);

  // Quietly auto-reconnect Bluetooth while Dashboard is visible and BLE is temporarily disconnected
  useEffect(() => {
    if (!isNative || screen !== 'dashboard' || transportMode !== 'ble' || !disconnected || reconnecting) {
      return;
    }
    let cancelled = false;
    const probe = () => {
      if (
        cancelled ||
        !appActiveRef.current ||
        bleReconnectInFlightRef.current ||
        clientRef.current.isAuthenticated
      ) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void (async () => {
        const target = await resolveBleTarget(deviceInfoRef.current?.id);
        if (!target || cancelled || !appActiveRef.current) return;
        await reconnectBleTarget(target, {
          initialDelayMs: 0,
          retryDelaysMs: [],
          scanFallbackTimeoutMs: 2_500,
          showReconnecting: false,
          fallbackToRemoteOnFail: false,
          isStale: () =>
            cancelled ||
            !appActiveRef.current ||
            screenRef.current !== 'dashboard' ||
            transportModeRef.current !== 'ble',
        });
      })();
    };
    const initialTimer = setTimeout(probe, 4_000);
    const intervalTimer = setInterval(probe, 8_000);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    };
  }, [isNative, screen, transportMode, disconnected, reconnecting, reconnectBleTarget, resolveBleTarget]);

  const startScan = useCallback(async () => {
    const client = clientRef.current;
    setScanError(null);
    setScanning(true);
    setDevices([]);
    try {
      await client.initialize();
      await client.scan((dev) => {
        setDevices((prev) => {
          const idx = prev.findIndex((d) => d.bleDeviceId === dev.bleDeviceId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = dev;
            return next;
          }
          return [...prev, dev].sort((a, b) => b.rssi - a.rssi);
        });
      }, 10_000);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Bluetooth scan failed');
    } finally {
      setTimeout(() => setScanning(false), 1200);
    }
  }, []);

  useEffect(() => {
    const client = clientRef.current;
    const unsubState = client.onStateUpdate((entity, val, all) => {
      entityStatesRef.current = all;
      setEntityStates(all);
      handleLiveTelemetryUpdate(client.currentDeviceInfo, entity, all);
      if (entity === 'door_locks') {
        const nextLock = parseDoorLockState(val);
        if (nextLock && lastDoorLockRef.current && nextLock !== lastDoorLockRef.current) {
          const locked = nextLock === 'locked';
          const paakCfg = settingsRef.current.paak;
          void triggerLockHaptic(locked, paakCfg.hapticFeedback);
          void notifyDoorLockTransition(locked, vehicleTitleRef.current, paakCfg.notifyLockUnlock);
        }
        if (nextLock) {
          lastDoorLockRef.current = nextLock;
        }
      }
    });
    const unsubDisconnect = client.onDisconnect(() => {
      setDisconnected(true);
      saveSnapshot(client.currentDeviceInfo ?? deviceInfoRef.current, entityStatesRef.current, true);
      void QuickAccessBridge.setForegroundConnected(false);
      // Automatic BLE -> Remote fallback when enabled, foreground active, and currently on Dashboard
      const rCfg = settingsRef.current.remote;
      if (
        appActiveRef.current &&
        screenRef.current === 'dashboard' &&
        transportModeRef.current === 'ble' &&
        rCfg.enabled &&
        rCfg.autoFallback &&
        isRemoteConfigReady(rCfg)
      ) {
        void connectRemote(rCfg);
      }
    });

    const unsubAbrp = abrpRelayRef.current.onStatsChange(setAbrpStats);

    void (async () => {
      const [
        loadedSettings,
        savedIds,
        nativeBgStatus,
        qaCaps,
        savedRemotePw,
        drivingStatus,
        abrpTok,
        abrpKey,
      ] = await Promise.all([
        appStoreRef.current.getSettings(),
        credStoreRef.current.listDeviceIds(),
        PaakBackgroundBridge.getStatus(),
        QuickAccessBridge.getCapabilities(),
        credStoreRef.current.getSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY),
        DrivingExtrasBridge.getStatus(),
        credStoreRef.current.getSecret(ABRP_TOKEN_SECRET_KEY),
        credStoreRef.current.getSecret(ABRP_API_KEY_SECRET_KEY),
      ]);
      settingsRef.current = loadedSettings;
      setSettings(loadedSettings);
      setSavedDeviceIds(savedIds);
      setBgStatus(nativeBgStatus);
      setQuickAccessCaps(qaCaps);
      setHasSavedRemotePassword(Boolean(savedRemotePw));
      setDrivingNativeStatus(drivingStatus);
      setHasSavedAbrpToken(Boolean(abrpTok));
      setHasSavedAbrpApiKey(Boolean(abrpKey));
      abrpRelayRef.current.configure({
        enabled: loadedSettings.driving.abrpEnabled,
        userToken: abrpTok ?? '',
        apiKey: abrpKey ?? '',
        intervalSec: loadedSettings.driving.abrpIntervalSec,
        includeGps: loadedSettings.driving.abrpIncludeGps,
      });
      await DrivingExtrasBridge.configure({
        navForwardingEnabled: loadedSettings.driving.navForwardingEnabled,
        mediaPopupEnabled: loadedSettings.driving.mediaPopupEnabled,
        alertPopupEnabled: loadedSettings.driving.alertPopupEnabled,
        abrpEnabled: loadedSettings.driving.abrpEnabled,
        abrpIntervalSec: loadedSettings.driving.abrpIntervalSec,
        abrpIncludeGps: loadedSettings.driving.abrpIncludeGps,
        abrpUserToken: abrpTok ?? '',
        abrpApiKey: abrpKey ?? '',
      });

      // If the app was reopened (cold start or WebView recovery) while PaakBackgroundService
      // was holding the car's BLE GATT slot, transition it to quiet standby first so the ESP32
      // frees the slot for the foreground link.
      const mountGen = appStateGenRef.current;
      const isMountStale = () => appStateGenRef.current !== mountGen || !appActiveRef.current;
      const wasBgActive =
        PaakBackgroundBridge.isNativeSupported() && nativeBgStatus.running && !nativeBgStatus.standby;
      if (wasBgActive) {
        if (needsBackgroundService(loadedSettings) && Capacitor.getPlatform() === 'android') {
          await PaakBackgroundBridge.enterStandby();
        } else {
          await PaakBackgroundBridge.stop();
        }
        setBgStatus(await PaakBackgroundBridge.getStatus());
      }

      const bleTarget = await resolveBleTarget(loadedSettings.lastDeviceId);
      if (isMountStale()) return;

      if (
        shouldAutoResumeDashboard({
          isNative,
          bleTarget,
          onboardingCompletedDevices: loadedSettings.onboardingCompletedDevices,
        }) &&
        bleTarget
      ) {
        // Open straight to the saved car's Dashboard using cached status & catalog, then
        // reconnect BLE smoothly in place instead of flashing the Device Scanner.
        const [cachedCat, savedSnap] = await Promise.all([
          appStoreRef.current.getCatalogCache(bleTarget.deviceId, 'dashboard'),
          appStoreRef.current.getLastSnapshot(bleTarget.deviceId),
        ]);
        if (isMountStale()) return;

        const savedVehicle = loadedSettings.garageVehicles?.[bleTarget.deviceId]?.vehicleId;
        if (
          savedVehicle &&
          savedVehicle !== loadedSettings.vehicleId &&
          catalogVehicles.some((v) => v.id === savedVehicle)
        ) {
          const nextSettings = { ...loadedSettings, vehicleId: savedVehicle };
          settingsRef.current = nextSettings;
          setSettings(nextSettings);
        }

        const cachedInfo = buildCachedDeviceInfo({
          deviceId: bleTarget.deviceId,
          snapshot: savedSnap,
          cachedCatalogVersion: cachedCat?.version,
        });
        deviceInfoRef.current = cachedInfo;
        setDeviceInfo(cachedInfo);
        if (cachedCat?.entities.length) {
          setCatalog(cachedCat.entities);
          setCatalogVersion(cachedCat.version);
          setCatalogFromCache(true);
        }
        if (savedSnap) {
          entityStatesRef.current = savedSnap.states;
          setEntityStates(savedSnap.states);
          lastUpdateMsRef.current = savedSnap.updatedAtMs;
          setLastUpdateMs(savedSnap.updatedAtMs);
        }
        transportModeRef.current = 'ble';
        setTransportMode('ble');
        setDisconnected(false);
        setReconnecting(true);
        screenRef.current = 'dashboard';
        setScreen('dashboard');

        await reconnectBleTarget(bleTarget, {
          initialDelayMs: wasBgActive ? 250 : 0,
          isStale: isMountStale,
        });
        return;
      }

      if (wasBgActive && nativeBgStatus.connected && bleTarget) {
        const reconnectedFromBg = await reconnectBleTarget(bleTarget, {
          initialDelayMs: 250,
          isStale: isMountStale,
          fallbackToRemoteOnFail: false,
        });
        if (reconnectedFromBg || isMountStale()) {
          return;
        }
      }

      await startScan();
    })();

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    let appUrlHandle: { remove: () => Promise<void> } | null = null;
    let removeFgQuickAction: (() => Promise<void>) | null = null;
    let removeDrivingForward: (() => Promise<void>) | null = null;
    if (isNative) {
      void DrivingExtrasBridge.addBleForwardListener((ev) => {
        if (!ev.rawJson) {
          void DrivingExtrasBridge.reportForwardResult(ev.reqId, false, 'empty_payload');
          return;
        }
        if (!clientRef.current.isAuthenticated) {
          void DrivingExtrasBridge.reportForwardResult(ev.reqId, false, 'fg_not_authenticated');
          return;
        }
        void clientRef.current
          .sendRawCmdJson(ev.rawJson)
          .then(() => {
            void DrivingExtrasBridge.reportForwardResult(ev.reqId, true, 'fg_write_ok');
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            void DrivingExtrasBridge.reportForwardResult(ev.reqId, false, `fg_write_err:${msg}`);
          });
      }).then((unsub) => {
        removeDrivingForward = unsub;
      });
      void QuickAccessBridge.addForegroundActionListener((ev) => {
        void (async () => {
          try {
            const res = await executeQuickActionInForeground(ev.action);
            await QuickAccessBridge.completeForegroundAction(ev.requestId, res.ok, res.message);
          } catch (err) {
            await QuickAccessBridge.completeForegroundAction(
              ev.requestId,
              false,
              err instanceof Error ? err.message : 'Action failed'
            );
          }
        })();
      }).then((unsub) => {
        removeFgQuickAction = unsub;
      });

      void CapacitorApp.addListener('appUrlOpen', ({ url }) => {
        const action = parseQuickActionDeepLink(url);
        if (!action) return;
        if (clientRef.current.isAuthenticated) {
          void executeQuickActionInForeground(action);
        } else {
          pendingDeepLinkActionRef.current = action;
        }
      }).then((h) => {
        appUrlHandle = h;
      });

      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        appActiveRef.current = isActive;
        const gen = ++appStateGenRef.current;
        const isStale = () => appStateGenRef.current !== gen;
        void (async () => {
          const info = deviceInfoRef.current ?? clientRef.current.currentDeviceInfo;
          const currentSettings = settingsRef.current;
          const paakCfg = currentSettings.paak;
          const drivingCfg = currentSettings.driving;
          const remoteCfg = currentSettings.remote;
          const isAndroidNative =
            PaakBackgroundBridge.isNativeSupported() && Capacitor.getPlatform() === 'android';

          if (isActive) {
            void runDueSchedules();
          }

          if (!isActive) {
            // Sync latest snapshot (including any Remote Climate setting edits) before backgrounding
            syncQuickAccessSnapshot(info, entityStatesRef.current, true);
            await QuickAccessBridge.setForegroundConnected(false);
            if (isStale()) return;

            const needsBgMonitor =
              currentSettings.findMyCarEnabled ||
              currentSettings.chargingStatus.enabled ||
              currentSettings.chargingStatus.notifyComplete ||
              drivingCfg.abrpEnabled;
            const needsBg = needsBackgroundService(currentSettings);

            const bleTarget = await resolveBleTarget(info?.id);
            if (isStale()) return;
            const canBgRemote =
              isAndroidNative &&
              needsBgMonitor &&
              remoteCfg.enabled &&
              isRemoteConfigReady(remoteCfg);
            const bgTransportMode: 'ble' | 'lan' | 'mqtt' = canBgRemote ? remoteCfg.mode : 'ble';

            if (transportModeRef.current === 'ble') {
              if (needsBg && bleTarget && PaakBackgroundBridge.isNativeSupported()) {
                await syncNativePaakConfig(
                  bleTarget.deviceId,
                  bleTarget.bleDeviceId,
                  paakCfg,
                  bgTransportMode,
                  remoteCfg
                );
                if (isStale()) return;
                // Release foreground BLE directly (bounded timeout) so the ESP32 frees its
                // GATT slot immediately for the pre-armed background service.
                await withTimeout(clientRef.current.disconnect(), 1_500);
                if (isStale()) return;
                await PaakBackgroundBridge.start();
                if (isStale()) return;
                setBgStatus(await PaakBackgroundBridge.getStatus());
              } else if (clientRef.current.isAuthenticated) {
                // No background service needed: unsubscribe EVENT_STATE so ESP32 enters STANDBY_FAR
                await withTimeout(clientRef.current.downgradeToStandby(), 1_500);
              }
              return;
            }

            // Remote (MQTT / LAN) foreground mode: still start BLE PaaK in background whenever
            // paired credentials exist, and run remote monitoring alongside if enabled.
            if (needsBg && PaakBackgroundBridge.isNativeSupported() && (bleTarget || canBgRemote)) {
              const targetId =
                bleTarget?.deviceId ||
                info?.id ||
                remoteCfg.deviceId ||
                currentSettings.lastDeviceId ||
                'can_do';
              await syncNativePaakConfig(
                targetId,
                bleTarget?.bleDeviceId ?? '',
                paakCfg,
                bgTransportMode,
                remoteCfg
              );
              if (isStale()) return;
              if (canBgRemote) {
                await disconnectRemote();
                if (isStale()) return;
              }
              await PaakBackgroundBridge.start();
              if (isStale()) return;
              setBgStatus(await PaakBackgroundBridge.getStatus());
            }
            return;
          }

          // Returning to foreground: transition background service back to quiet standby
          // (keeping FGS pre-armed for the next screen lock) before reconnecting foreground BLE.
          let prevBgStatus: PaakBackgroundStatus | null = null;
          if (PaakBackgroundBridge.isNativeSupported()) {
            prevBgStatus = await PaakBackgroundBridge.getStatus();
            if (isStale()) return;
            if (needsBackgroundService(currentSettings) && isAndroidNative) {
              await PaakBackgroundBridge.enterStandby();
            } else {
              await PaakBackgroundBridge.stop();
            }
            if (isStale()) return;
            setBgStatus(await PaakBackgroundBridge.getStatus());
          }
          const wasBgActive = Boolean(prevBgStatus?.running && !prevBgStatus?.standby);
          if (DrivingExtrasBridge.isNativeSupported()) {
            void DrivingExtrasBridge.getStatus().then(setDrivingNativeStatus);
          }

          if (transportModeRef.current !== 'ble') {
            if (wasBgActive) {
              await new Promise((r) => setTimeout(r, 250));
              if (isStale()) return;
            }
            // Always prefer Bluetooth when returning to foreground if the car is in range
            if (screenRef.current === 'dashboard') {
              const switchedToBle = await trySwitchToBle({
                direct: Boolean(prevBgStatus?.connected),
                scanTimeoutMs: 3_000,
              });
              if (switchedToBle || isStale()) {
                return;
              }
            }
            if (!remoteClientRef.current) {
              if (remoteCfg.enabled && isRemoteConfigReady(remoteCfg)) {
                await connectRemote(remoteCfg);
              } else {
                await QuickAccessBridge.setForegroundConnected(false);
              }
              return;
            }
            const activeRemote = remoteClientRef.current;
            await QuickAccessBridge.setForegroundConnected(Boolean(activeRemote.connected), false);
            if (activeRemote.connected) {
              const states = await activeRemote.refreshStates().catch(() => null);
              if (states && !isStale()) {
                entityStatesRef.current = states;
                setEntityStates(states);
                handleLiveTelemetryUpdate(deviceInfoRef.current, null, states);
              }
            }
            return;
          }

          if (clientRef.current.isAuthenticated) {
            await clientRef.current.upgradeToInteractive();
            if (isStale()) return;
            await hydrateDashboard();
          } else if (screenRef.current === 'dashboard') {
            const bleTarget = await resolveBleTarget(info?.id);
            if (isStale()) return;
            if (bleTarget) {
              await reconnectBleTarget(bleTarget, {
                initialDelayMs: wasBgActive ? 250 : 0,
                isStale,
              });
            }
          }
        })();
      }).then((h) => {
        appStateHandle = h;
      });
    }

    return () => {
      unsubState();
      unsubDisconnect();
      unsubAbrp();
      if (quickAccessTimerRef.current !== null) {
        clearTimeout(quickAccessTimerRef.current);
        quickAccessTimerRef.current = null;
      }
      void disconnectRemote();
      void appStateHandle?.remove();
      void appUrlHandle?.remove();
      void removeFgQuickAction?.();
      void removeDrivingForward?.();
    };
  }, [
    connectRemote,
    disconnectRemote,
    executeQuickActionInForeground,
    handleLiveTelemetryUpdate,
    hydrateDashboard,
    isNative,
    reconnectBleTarget,
    resolveBleTarget,
    runDueSchedules,
    saveSnapshot,
    startScan,
    syncNativePaakConfig,
    syncQuickAccessSnapshot,
    trySwitchToBle,
  ]);

  const handleConnect = useCallback(
    async (dev: ScannedCanDoDevice) => {
      const client = clientRef.current;
      setSettingsOpen(false);
      setConnectingId(dev.bleDeviceId);
      setScanError(null);
      try {
        await disconnectRemote();
        await client.stopScan();
        const res = await client.connect(dev.bleDeviceId);
        activeBleIdRef.current = dev.bleDeviceId;
        transportModeRef.current = 'ble';
        setTransportMode('ble');
        setDeviceInfo(res.deviceInfo);
        setAuthenticated(res.authenticated);
        setPairingOpen(res.pairingOpen);
        setDisconnected(false);

        const loadedSettings = await appStoreRef.current.getSettings();
        let effectiveSettings = loadedSettings;
        if (res.authenticated) {
          findMyCarParkCapturedRef.current = false;
          findMyCarLastGearRef.current = null;
          findMyCarParkPushPendingRef.current = false;
          chargingSnapshotRef.current = null;
          chargingBridgeRef.current = { sig: '', atMs: 0 };
          void ChargingStatusBridge.clear();
          if (activityDeviceIdRef.current !== res.deviceInfo.id) {
            activityDeviceIdRef.current = res.deviceInfo.id;
            activityLogRef.current = [];
            setActivityLog([]);
          }
          const savedVehicle = loadedSettings.garageVehicles?.[res.deviceInfo.id]?.vehicleId;
          const targetVehicle =
            savedVehicle && catalogVehicles.some((v) => v.id === savedVehicle)
              ? savedVehicle
              : loadedSettings.vehicleId;
          if (
            targetVehicle !== loadedSettings.vehicleId ||
            !loadedSettings.garageVehicles?.[res.deviceInfo.id]
          ) {
            effectiveSettings = await appStoreRef.current.saveSettings({
              vehicleId: targetVehicle,
              garageVehicles: {
                ...loadedSettings.garageVehicles,
                [res.deviceInfo.id]: {
                  ...(loadedSettings.garageVehicles?.[res.deviceInfo.id] ?? {}),
                  vehicleId: targetVehicle,
                },
              },
            });
          }
          const snap = await appStoreRef.current.getLastSnapshot(res.deviceInfo.id);
          const merged = {
            ...(snap?.states ?? {}),
            ...clientRef.current.currentStates,
          };
          entityStatesRef.current = merged;
          setEntityStates(merged);
          const initialMs = snap?.updatedAtMs ?? null;
          lastUpdateMsRef.current = initialMs;
          setLastUpdateMs(initialMs);
        }
        settingsRef.current = effectiveSettings;
        setSettings(effectiveSettings);
        setGarageRevision((r) => r + 1);
        if (res.authenticated) {
          void syncNativePaakConfig(res.deviceInfo.id, dev.bleDeviceId, effectiveSettings.paak, 'ble');
        }
        const alreadyOnboarded = effectiveSettings.onboardingCompletedDevices.includes(res.deviceInfo.id);

        if (!res.authenticated) {
          // A new phone on a set-up dongle only needs phone pairing; skip Wi-Fi and vehicle setup.
          setWizardSkipSetup(!res.deviceInfo.unprov);
          setWizardStartStep('pair');
          setScreen('wizard');
        } else if (res.deviceInfo.unprov) {
          setWizardSkipSetup(false);
          setWizardStartStep('wifi');
          setScreen('wizard');
        } else {
          setWizardSkipSetup(false);
          if (!alreadyOnboarded) {
            const next = await appStoreRef.current.saveSettings({
              onboardingCompletedDevices: [...effectiveSettings.onboardingCompletedDevices, res.deviceInfo.id],
            });
            settingsRef.current = next;
            setSettings(next);
          }
          setScreen('dashboard');
          await hydrateDashboard();
        }
      } catch (err) {
        setScanError(err instanceof Error ? err.message : 'Connection failed');
      } finally {
        setConnectingId(null);
      }
    },
    [disconnectRemote, hydrateDashboard, syncNativePaakConfig]
  );

  const handleSwitchMockScenario = useCallback(
    async (scenario: MockScenario) => {
      const mock = mockTransportRef.current;
      if (!mock) return;
      setSettingsOpen(false);
      await clientRef.current.disconnect();
      setMockScenario(scenario);
      if (scenario === 'paired') {
        mock.applyScenario('paired', MOCK_PRE_ENROLLED_PHONE);
        await credStoreRef.current.set({
          deviceId: mock.getDeviceId(),
          bleDeviceId: mock.getBleDeviceId(),
          phoneId: MOCK_PRE_ENROLLED_PHONE.phoneId,
          keyHex: MOCK_PRE_ENROLLED_PHONE.keyHex,
          phoneName: MOCK_PRE_ENROLLED_PHONE.name,
          pairedAt: new Date().toISOString(),
        });
        const nextSettings = await appStoreRef.current.saveSettings({
          onboardingCompletedDevices: [mock.getDeviceId()],
        });
        setSettings(nextSettings);
      } else {
        mock.applyScenario('unprovisioned');
        await credStoreRef.current.remove(mock.getDeviceId());
        const nextSettings = await appStoreRef.current.saveSettings({
          onboardingCompletedDevices: [],
        });
        setSettings(nextSettings);
      }
      setSavedDeviceIds(await credStoreRef.current.listDeviceIds());
      setWizardSkipSetup(false);
      setScreen('scanner');
      await startScan();
    },
    [startScan]
  );

  const handleReconnect = useCallback(async () => {
    setSettingsOpen(false);
    setWizardSkipSetup(false);
    const bleTarget = await resolveBleTarget();
    await disconnectRemote();
    transportModeRef.current = 'ble';
    setTransportMode('ble');
    if (!bleTarget) {
      screenRef.current = 'scanner';
      setScreen('scanner');
      await startScan();
      return;
    }
    const gen = ++appStateGenRef.current;
    await reconnectBleTarget(bleTarget, {
      initialDelayMs: 0,
      retryDelaysMs: [400],
      scanFallbackTimeoutMs: 3_000,
      fallbackToRemoteOnFail: false,
      isStale: () => appStateGenRef.current !== gen || !appActiveRef.current,
    });
  }, [disconnectRemote, reconnectBleTarget, resolveBleTarget, startScan]);

  const handleUpdatePaakSettings = useCallback(
    async (patch: Partial<PaakSettings>, syncToEsp = false) => {
      setPaakError(null);
      const nextPaak: PaakSettings = { ...settingsRef.current.paak, ...patch };
      if (patch.notifyLockUnlock === true) {
        void ensureNotificationPermission();
      }
      if (syncToEsp && clientRef.current.isAuthenticated) {
        setPaakBusy(true);
        try {
          const res = await clientRef.current.setPaakConfig({
            paakEnabled: nextPaak.enabled,
            autoLock: nextPaak.autoLock,
            autoUnlock: nextPaak.autoUnlock,
            driverProfile: nextPaak.driverProfile,
            enterRssi: nextPaak.enterRssi,
            exitRssi: nextPaak.exitRssi,
            exitTimeoutS: nextPaak.exitTimeoutS,
          });
          nextPaak.enabled = res.paakEnabled;
          nextPaak.autoLock = res.autoLock;
          nextPaak.autoUnlock = res.autoUnlock;
          nextPaak.driverProfile = res.driverProfile;
          nextPaak.enterRssi = res.enterRssi;
          nextPaak.exitRssi = res.exitRssi;
          nextPaak.exitTimeoutS = res.exitTimeoutS;
        } catch (err) {
          setPaakError(err instanceof Error ? err.message : 'Could not update phone auto lock and unlock settings');
          setPaakBusy(false);
          return;
        } finally {
          setPaakBusy(false);
        }
      }
      const next = await appStoreRef.current.saveSettings({ paak: nextPaak });
      setSettings(next);
      if (deviceInfo && (activeBleIdRef.current || transportModeRef.current !== 'ble')) {
        const remoteCfg = next.remote;
        const needsBgMonitor =
          next.findMyCarEnabled ||
          next.chargingStatus.enabled ||
          next.chargingStatus.notifyComplete ||
          next.driving.abrpEnabled;
        const bgMode: 'ble' | 'lan' | 'mqtt' =
          needsBgMonitor && remoteCfg.enabled && isRemoteConfigReady(remoteCfg)
            ? remoteCfg.mode
            : 'ble';
        await syncNativePaakConfig(deviceInfo.id, activeBleIdRef.current ?? '', next.paak, bgMode, remoteCfg);
        if (
          !next.paak.enabled &&
          next.paak.driverProfile === 'none' &&
          !next.driving.navForwardingEnabled &&
          !next.driving.mediaPopupEnabled &&
          !next.driving.abrpEnabled &&
          !next.findMyCarEnabled &&
          !next.chargingStatus.enabled &&
          !next.chargingStatus.notifyComplete
        ) {
          await PaakBackgroundBridge.stop();
          setBgStatus(await PaakBackgroundBridge.getStatus());
        }
      }
    },
    [deviceInfo, syncNativePaakConfig]
  );

  const handleRequestBatteryExemption = useCallback(async () => {
    await PaakBackgroundBridge.requestBatteryOptimizationExemption();
    setTimeout(() => {
      void PaakBackgroundBridge.getStatus().then(setBgStatus);
    }, 1500);
  }, []);

  if (screen === 'wizard' && deviceInfo) {
    return (
      <SetupWizard
        client={clientRef.current}
        deviceInfo={deviceInfo}
        authenticated={authenticated}
        pairingOpen={pairingOpen}
        initialVehicleId={settings.vehicleId}
        initialDriverProfile={settings.paak.driverProfile}
        initialStep={wizardStartStep}
        skipSetup={wizardSkipSetup}
        onPaired={async (refreshed, chosenProfile) => {
          setDeviceInfo(refreshed);
          setAuthenticated(true);
          setSavedDeviceIds(await credStoreRef.current.listDeviceIds());
          const updatedSettings = await appStoreRef.current.saveSettings({
            paak: { ...settingsRef.current.paak, driverProfile: chosenProfile },
          });
          setSettings(updatedSettings);
          if (activeBleIdRef.current) {
            void syncNativePaakConfig(refreshed.id, activeBleIdRef.current, updatedSettings.paak, 'ble');
          }
        }}
        onComplete={async ({ vehicleId }) => {
          const completed = new Set(settings.onboardingCompletedDevices);
          completed.add(deviceInfo.id);
          const next = await appStoreRef.current.saveSettings({
            vehicleId,
            onboardingCompletedDevices: [...completed],
            garageVehicles: {
              ...settings.garageVehicles,
              [deviceInfo.id]: {
                ...(settings.garageVehicles[deviceInfo.id] ?? {}),
                vehicleId,
              },
            },
          });
          settingsRef.current = next;
          setSettings(next);
          setGarageRevision((r) => r + 1);
          setWizardStartStep(undefined);
          setWizardSkipSetup(false);
          setScreen('dashboard');
          await hydrateDashboard();
        }}
        onCancel={
          authenticated
            ? () => {
                setWizardStartStep(undefined);
                setWizardSkipSetup(false);
                setScreen('dashboard');
              }
            : async () => {
                await clientRef.current.disconnect();
                setSettingsOpen(false);
                setWizardStartStep(undefined);
                setWizardSkipSetup(false);
                setScreen('scanner');
                await startScan();
              }
        }
      />
    );
  }

  const remoteReady = isRemoteConfigReady(settings.remote);
  const transportConnected =
    transportMode === 'ble'
      ? !disconnected && clientRef.current.isAuthenticated
      : remoteStatus
        ? remoteStatus.connected && (transportMode !== 'mqtt' || remoteStatus.deviceOnline)
        : Boolean(remoteClientRef.current?.connected) &&
          (transportMode !== 'mqtt' || Boolean(remoteClientRef.current?.deviceOnline));

  const remoteModal = (
    <RemoteAccessModal
      open={remoteModalOpen}
      initialSettings={settings.remote}
      hasSavedPassword={hasSavedRemotePassword}
      defaultDeviceId={deviceInfo?.id || settings.lastDeviceId || savedDeviceIds[0] || ''}
      defaultLanUrl={deviceInfo?.ip ? `http://${deviceInfo.ip}` : ''}
      onSave={handleSaveRemoteSettings}
      onGetSavedPassword={() => credStoreRef.current.getSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY)}
      onClose={() => setRemoteModalOpen(false)}
    />
  );

  if (screen === 'dashboard' && deviceInfo) {
    return (
      <>
        <Dashboard
          client={clientRef.current}
          appStore={appStoreRef.current}
          mockTransport={mockTransportRef.current}
          deviceInfo={deviceInfo}
          settingsOpen={settingsOpen}
          onSettingsOpenChange={setSettingsOpen}
          vehicle={selectedVehicle}
          unitSystem={settings.unitSystem}
          paakSettings={settings.paak}
          bgStatus={bgStatus}
          quickAccessCaps={quickAccessCaps}
          transportMode={transportMode}
          transportConnected={transportConnected}
          remoteStatus={remoteStatus}
          remoteSettings={settings.remote}
          remoteReady={remoteReady}
          remoteConnecting={remoteConnecting}
          drivingSettings={settings.driving}
          drivingNativeStatus={drivingNativeStatus}
          abrpStats={abrpStats}
          hasSavedAbrpToken={hasSavedAbrpToken}
          hasSavedAbrpApiKey={hasSavedAbrpApiKey}
          paakBusy={paakBusy}
          paakError={paakError}
          entityStates={entityStates}
          catalog={catalog}
          catalogVersion={catalogVersion}
          catalogFromCache={catalogFromCache}
          pingInfo={pingInfo}
          syncing={syncing}
          disconnected={disconnected}
          reconnecting={reconnecting}
          lastStateUpdateMs={lastUpdateMs}
          activityLog={activityLog}
          chargingSettings={settings.chargingStatus}
          schedules={deviceSchedules}
          findMyCarEnabled={settings.findMyCarEnabled}
          findMyCarLocation={deviceInfo ? settings.parkedLocations[deviceInfo.id] ?? null : null}
          garageEntries={garageEntries}
          sendCommand={sendActiveCommand}
          subscribeStates={subscribeActiveStates}
          onClearActivity={handleClearActivity}
          onUpdateChargingSettings={handleUpdateChargingSettings}
          onChangeSchedules={handleChangeSchedules}
          onRunScheduleNow={runScheduleNow}
          onToggleFindMyCar={handleToggleFindMyCar}
          onDeleteParkedLocation={handleDeleteParkedLocation}
          onFlashLights={handleFlashLights}
          onSwitchGarageDevice={handleSwitchGarageDevice}
          onRunHealthTest={handleRunHealthTest}
          onRefresh={() => {
            if (transportMode !== 'ble' && remoteClientRef.current) {
              setSyncing(true);
              void remoteClientRef.current
                .refreshStates()
                .then((states) => {
                  entityStatesRef.current = states;
                  setEntityStates(states);
                  markLiveUpdate();
                  saveSnapshot(deviceInfoRef.current, states, true);
                  syncQuickAccessSnapshot(deviceInfo, states);
                })
                .finally(() => setSyncing(false));
            } else {
              void hydrateDashboard();
            }
          }}
          onReconnect={() => void handleReconnect()}
          onSwitchToRemote={() => void connectRemote()}
          onSwitchToBle={() => void handleReconnect()}
          onOpenRemoteSettings={() => setRemoteModalOpen(true)}
          onGetRemoteMqttPassword={() => credStoreRef.current.getSecret(REMOTE_MQTT_PASSWORD_SECRET_KEY)}
          onOpenWizard={(step) => {
            setWizardSkipSetup(false);
            setWizardStartStep(step ?? 'wifi');
            setScreen('wizard');
          }}
          onDisconnect={async () => {
            appStateGenRef.current++;
            setSettingsOpen(false);
            setWizardSkipSetup(false);
            setReconnecting(false);
            setDisconnected(false);
            saveSnapshot(deviceInfoRef.current, entityStatesRef.current, true);
            void ChargingStatusBridge.clear();
            await QuickAccessBridge.setForegroundConnected(false);
            await disconnectRemote();
            await PaakBackgroundBridge.stop();
            await clientRef.current.disconnect();
            activeBleIdRef.current = null;
            setTransportMode('ble');
            setDeviceInfo(null);
            setAuthenticated(false);
            setLastUpdateMs(null);
            screenRef.current = 'scanner';
            setScreen('scanner');
            await startScan();
          }}
          onToggleUnitSystem={async () => {
            const nextUnit = settings.unitSystem === 'imperial' ? 'metric' : 'imperial';
            const next = await appStoreRef.current.saveSettings({ unitSystem: nextUnit });
            setSettings(next);
            settingsRef.current = next;
            syncQuickAccessSnapshot(deviceInfo, entityStatesRef.current, true);
          }}
          onUpdatePaakSettings={handleUpdatePaakSettings}
          onRequestBatteryExemption={() => void handleRequestBatteryExemption()}
          onPinWidget={() => QuickAccessBridge.requestPinWidget()}
          onAddQuickTile={(tile) => QuickAccessBridge.requestAddQuickTile(tile)}
          onSaveDrivingExtras={handleSaveDrivingExtras}
          onOpenNotificationSettings={() => {
            void DrivingExtrasBridge.openNotificationListenerSettings().then(() => {
              setTimeout(() => {
                void DrivingExtrasBridge.getStatus().then(setDrivingNativeStatus);
              }, 1500);
            });
          }}
          onTestHudNav={async () => {
            if (!clientRef.current.isAuthenticated) return false;
            return clientRef.current.sendNav({
              icon: HudManeuverIcon.TURN_RIGHT,
              direction: 90,
              distance: 250,
              bars: 6,
              street: 'Main St',
            });
          }}
          onClearHudNav={async () => {
            if (!clientRef.current.isAuthenticated) return false;
            return clientRef.current.sendNav({ action: 'clear' });
          }}
          onTestClusterPopup={async () => {
            if (!clientRef.current.isAuthenticated) return false;
            return clientRef.current.sendNotify('♪ CAN Do Cluster Popup', 'info', 4000);
          }}
          onSendAbrpNow={(overrides?: AbrpSendNowOverrides) =>
            abrpRelayRef.current.sendNow(entityStatesRef.current, latestGpsRef.current, overrides)
          }
        />
        {remoteModal}
      </>
    );
  }

  return (
    <>
      <DeviceScanner
        devices={devices}
        savedDeviceIds={savedDeviceIds}
        scanning={scanning}
        connectingId={connectingId}
        error={scanError}
        isMock={!isNative}
        mockScenario={mockScenario}
        remoteSettings={settings.remote}
        remoteReady={remoteReady}
        remoteConnecting={remoteConnecting}
        onScan={() => void startScan()}
        onConnect={(dev) => void handleConnect(dev)}
        onConnectRemote={() => void connectRemote()}
        onOpenRemoteSettings={() => setRemoteModalOpen(true)}
        onSwitchMockScenario={(sc) => void handleSwitchMockScenario(sc)}
      />
      {remoteModal}
    </>
  );
}
export default App;
