import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { loadRemoteClimateSettings } from '@frontend/utils/remoteClimateConfig';
import { catalogVersion as bundledCatalogVersion, vehicles as catalogVehicles } from 'virtual:can-do-vehicles';
import { CanDoBleClient, type PingResult } from './ble/client';
import { CapacitorBleTransport } from './ble/capacitorTransport';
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
} from './ble/storage';
import { Dashboard } from './components/Dashboard';
import { DeviceScanner } from './components/DeviceScanner';
import { RemoteAccessModal } from './components/RemoteAccessModal';
import { SetupWizard, type WizardStep } from './components/SetupWizard';
import { DASHBOARD_SYNC_ENTITY_IDS } from './data/dashboardConfig';
import {
  ABRP_TELEMETRY_ENTITY_SET,
  AbrpTelemetryRelay,
  BMS_AUTO_ENTITY_SET,
  type AbrpGpsFix,
  type AbrpRelayStats,
} from './driving/abrpRelay';
import { LanWsRemoteClient } from './remote/lanWsRemoteClient';
import { MqttRemoteClient } from './remote/mqttRemoteClient';
import {
  buildFallbackRemoteCatalog,
  isRemoteConfigReady,
  type RemoteConnectionStatus,
  type RemoteTransportClient,
} from './remote/types';

type Screen = 'scanner' | 'wizard' | 'dashboard';

const MOCK_PRE_ENROLLED_PHONE = {
  phoneId: 'a1b2c3d4e5f6',
  keyHex: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
  name: 'Preview Phone',
};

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

  const activeBleIdRef = useRef<string | null>(null);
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

  const syncQuickAccessSnapshot = useCallback(
    (info: DeviceInfo | null, states: Record<string, string>) => {
      if (!info) return;
      const snap = buildQuickAccessSnapshot({
        deviceInfo: info,
        bleDeviceId: activeBleIdRef.current ?? '',
        vehicleTitle: vehicleTitleRef.current,
        entityStates: states,
        unitSystem: settingsRef.current.unitSystem,
        climateSettings: loadRemoteClimateSettings(),
      });
      void QuickAccessBridge.syncSnapshot(snap);
    },
    []
  );

  const handleLiveTelemetryUpdate = useCallback(
    (info: DeviceInfo | null, changedEntity: string | null, allStates: Record<string, string>) => {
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
    [syncQuickAccessSnapshot]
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
      const ok = activeRemote
        ? await activeRemote.sendCommand(target.entity, target.command)
        : await client.sendCommand(target.entity, target.command);
      if (ok) {
        syncQuickAccessSnapshot(activeRemote ? deviceInfoRef.current : client.currentDeviceInfo, entityStatesRef.current);
      }
      return { ok, message: ok ? 'Command sent' : 'Command rejected' };
    },
    [syncQuickAccessSnapshot]
  );

  const disconnectRemote = useCallback(async () => {
    const existing = remoteClientRef.current;
    remoteClientRef.current = null;
    if (existing) {
      await existing.disconnect();
    }
    setRemoteStatus(null);
  }, []);

  const connectRemote = useCallback(
    async (overrideSettings?: RemoteAccessSettings) => {
      const cfg = overrideSettings ?? settingsRef.current.remote;
      if (!isRemoteConfigReady(cfg)) {
        setScanError('Configure Remote Access (MQTT or Tailscale/LAN) first.');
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

        remoteClient.onStatusChange((st) => {
          setRemoteStatus(st);
        });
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
        const cachedCat = await appStoreRef.current.getCatalogCache(resolvedDeviceId, 'dashboard');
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
          ...(meta?.can0 ? { can0: meta.can0 } : {}),
          ...(meta?.can1 ? { can1: meta.can1 } : {}),
        };

        const initialStates = remoteClient.getStates();
        deviceInfoRef.current = synthesizedInfo;
        setDeviceInfo(synthesizedInfo);
        setCatalog(nextCatalog);
        setCatalogVersion(nextCatVer);
        setCatalogFromCache(Boolean(cachedCat));
        entityStatesRef.current = initialStates;
        setEntityStates(initialStates);
        setTransportMode(cfg.mode);
        setDisconnected(false);
        setSettingsOpen(false);
        setWizardSkipSetup(false);
        setScreen('dashboard');
        handleLiveTelemetryUpdate(synthesizedInfo, null, initialStates);
        void QuickAccessBridge.setForegroundConnected(true);
      } catch (err) {
        setScanError(err instanceof Error ? err.message : 'Remote connection failed');
      } finally {
        setRemoteConnecting(false);
      }
    },
    [disconnectRemote, handleLiveTelemetryUpdate]
  );

  const sendActiveCommand = useCallback(async (entity: string, command: string): Promise<boolean> => {
    if (transportModeRef.current !== 'ble' && remoteClientRef.current) {
      return remoteClientRef.current.sendCommand(entity, command);
    }
    return clientRef.current.sendCommand(entity, command);
  }, []);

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
        await credStoreRef.current.setSecret(ABRP_API_KEY_SECRET_KEY, newApiKey);
        setHasSavedAbrpApiKey(true);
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
    },
    []
  );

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

  const syncNativePaakConfig = useCallback(
    async (targetDeviceId: string, bleDeviceId: string, paak: PaakSettings) => {
      if (!PaakBackgroundBridge.isNativeSupported()) return;
      const cred = await credStoreRef.current.get(targetDeviceId);
      if (!cred) return;
      await PaakBackgroundBridge.configure({
        enabled: paak.enabled || paak.driverProfile !== 'none',
        deviceId: targetDeviceId,
        bleDeviceId,
        deviceName: targetDeviceId,
        phoneId: cred.phoneId,
        keyHex: cred.keyHex,
      });
      setBgStatus(await PaakBackgroundBridge.getStatus());
    },
    []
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
      } catch {
        // Keep any states already received and continue hydrating metadata
      }

      let info = client.currentDeviceInfo;
      try {
        info = await client.readDeviceInfo();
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

      const pending = pendingDeepLinkActionRef.current;
      if (pending) {
        pendingDeepLinkActionRef.current = null;
        void executeQuickActionInForeground(pending);
      }
    } finally {
      setSyncing(false);
    }
  }, [executeQuickActionInForeground, handleLiveTelemetryUpdate]);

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
      void QuickAccessBridge.setForegroundConnected(false);
      // Automatic BLE -> Remote fallback when enabled and currently on Dashboard
      const rCfg = settingsRef.current.remote;
      if (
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
        abrpUserToken: abrpTok ?? '',
        abrpApiKey: abrpKey ?? '',
      });
      await startScan();
    })();

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    let appUrlHandle: { remove: () => Promise<void> } | null = null;
    let removeFgQuickAction: (() => Promise<void>) | null = null;
    let removeDrivingForward: (() => Promise<void>) | null = null;
    if (isNative) {
      void DrivingExtrasBridge.addBleForwardListener((ev) => {
        if (clientRef.current.isAuthenticated && ev.rawJson) {
          void clientRef.current.sendRawCmdJson(ev.rawJson).catch(() => {});
        }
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
        void (async () => {
          const bleId = activeBleIdRef.current;
          const info = clientRef.current.currentDeviceInfo;
          const paakCfg = settingsRef.current.paak;
          const drivingCfg = settingsRef.current.driving;

          // Remote (MQTT / LAN) mode: keep remote session intact without touching local BLE
          if (transportModeRef.current !== 'ble') {
            if (!isActive) {
              syncQuickAccessSnapshot(deviceInfoRef.current, entityStatesRef.current);
              await QuickAccessBridge.setForegroundConnected(false);
              return;
            }
            const activeRemote = remoteClientRef.current;
            await QuickAccessBridge.setForegroundConnected(Boolean(activeRemote?.connected));
            if (activeRemote?.connected) {
              const states = await activeRemote.refreshStates().catch(() => null);
              if (states) {
                entityStatesRef.current = states;
                setEntityStates(states);
                handleLiveTelemetryUpdate(deviceInfoRef.current, null, states);
              }
            }
            return;
          }

          const needsBgBle =
            paakCfg.enabled ||
            paakCfg.driverProfile !== 'none' ||
            drivingCfg.navForwardingEnabled ||
            drivingCfg.mediaPopupEnabled ||
            drivingCfg.abrpEnabled;

          if (!isActive) {
            // Sync latest snapshot (including any Remote Climate setting edits) before backgrounding
            syncQuickAccessSnapshot(info, entityStatesRef.current);
            await QuickAccessBridge.setForegroundConnected(false);
            // Going to background: unsubscribe EVENT_STATE so ESP32 enters STANDBY_FAR (~18mA)
            if (clientRef.current.isAuthenticated) {
              await clientRef.current.downgradeToStandby();
            }
            if (needsBgBle && info && bleId && PaakBackgroundBridge.isNativeSupported()) {
              await syncNativePaakConfig(info.id, bleId, paakCfg);
              await clientRef.current.disconnect();
              await PaakBackgroundBridge.start();
              setBgStatus(await PaakBackgroundBridge.getStatus());
            }
            return;
          }

          // Returning to foreground: stop native background GATT so interactive client resumes
          if (PaakBackgroundBridge.isNativeSupported()) {
            const wasRunning = (await PaakBackgroundBridge.getStatus()).running;
            await PaakBackgroundBridge.stop();
            setBgStatus(await PaakBackgroundBridge.getStatus());
            if (wasRunning) {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
          if (clientRef.current.isAuthenticated) {
            await clientRef.current.upgradeToInteractive();
            await hydrateDashboard();
          } else if (bleId && info) {
            try {
              const res = await clientRef.current.connect(bleId);
              setDeviceInfo(res.deviceInfo);
              setAuthenticated(res.authenticated);
              setDisconnected(!res.authenticated);
              if (res.authenticated) {
                await hydrateDashboard();
              }
            } catch {
              setDisconnected(true);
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
    startScan,
    syncNativePaakConfig,
    syncQuickAccessSnapshot,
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
        setTransportMode('ble');
        setDeviceInfo(res.deviceInfo);
        setAuthenticated(res.authenticated);
        setPairingOpen(res.pairingOpen);
        setDisconnected(false);

        const loadedSettings = await appStoreRef.current.getSettings();
        setSettings(loadedSettings);
        if (res.authenticated) {
          void syncNativePaakConfig(res.deviceInfo.id, dev.bleDeviceId, loadedSettings.paak);
        }
        const alreadyOnboarded = loadedSettings.onboardingCompletedDevices.includes(res.deviceInfo.id);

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
              onboardingCompletedDevices: [...loadedSettings.onboardingCompletedDevices, res.deviceInfo.id],
            });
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
    await disconnectRemote();
    setTransportMode('ble');
    const bleId = activeBleIdRef.current;
    if (!bleId) {
      setScreen('scanner');
      await startScan();
      return;
    }
    try {
      const res = await clientRef.current.connect(bleId);
      setDeviceInfo(res.deviceInfo);
      setAuthenticated(res.authenticated);
      setDisconnected(false);
      if (res.authenticated) {
        await hydrateDashboard();
      } else {
        setWizardSkipSetup(!res.deviceInfo.unprov);
        setWizardStartStep('pair');
        setScreen('wizard');
      }
    } catch {
      setScreen('scanner');
      await startScan();
    }
  }, [disconnectRemote, hydrateDashboard, startScan]);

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
      if (deviceInfo && activeBleIdRef.current) {
        await syncNativePaakConfig(deviceInfo.id, activeBleIdRef.current, next.paak);
        if (!next.paak.enabled && next.paak.driverProfile === 'none') {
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
            void syncNativePaakConfig(refreshed.id, activeBleIdRef.current, updatedSettings.paak);
          }
        }}
        onComplete={async ({ vehicleId }) => {
          const completed = new Set(settings.onboardingCompletedDevices);
          completed.add(deviceInfo.id);
          const next = await appStoreRef.current.saveSettings({
            vehicleId,
            onboardingCompletedDevices: [...completed],
          });
          setSettings(next);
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
      : Boolean(remoteStatus?.connected ?? remoteClientRef.current?.connected);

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
          sendCommand={sendActiveCommand}
          subscribeStates={subscribeActiveStates}
          onRefresh={() => {
            if (transportMode !== 'ble' && remoteClientRef.current) {
              setSyncing(true);
              void remoteClientRef.current
                .refreshStates()
                .then((states) => {
                  entityStatesRef.current = states;
                  setEntityStates(states);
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
          onOpenWizard={(step) => {
            setWizardSkipSetup(false);
            setWizardStartStep(step ?? 'wifi');
            setScreen('wizard');
          }}
          onDisconnect={async () => {
            setSettingsOpen(false);
            setWizardSkipSetup(false);
            await QuickAccessBridge.setForegroundConnected(false);
            await disconnectRemote();
            await PaakBackgroundBridge.stop();
            await clientRef.current.disconnect();
            setTransportMode('ble');
            setDeviceInfo(null);
            setAuthenticated(false);
            setScreen('scanner');
            await startScan();
          }}
          onToggleUnitSystem={async () => {
            const nextUnit = settings.unitSystem === 'imperial' ? 'metric' : 'imperial';
            const next = await appStoreRef.current.saveSettings({ unitSystem: nextUnit });
            setSettings(next);
            settingsRef.current = next;
            syncQuickAccessSnapshot(deviceInfo, entityStatesRef.current);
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
          onSendAbrpNow={() => abrpRelayRef.current.sendNow(entityStatesRef.current, latestGpsRef.current)}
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
