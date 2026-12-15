import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { vehicles as catalogVehicles } from 'virtual:can-do-vehicles';
import { CanDoBleClient, type PingResult } from './ble/client';
import { CapacitorBleTransport } from './ble/capacitorTransport';
import {
  ensureNotificationPermission,
  notifyDoorLockTransition,
  parseDoorLockState,
  triggerLockHaptic,
} from './ble/feedback';
import { MockBleTransport, type MockScenario } from './ble/mockTransport';
import { PaakBackgroundBridge, type PaakBackgroundStatus } from './ble/paakBackground';
import type { CatalogSummaryEntity, DeviceInfo, ScannedCanDoDevice } from './ble/protocol';
import {
  CapacitorAppStateStore,
  DEFAULT_MOBILE_SETTINGS,
  NativeSecureCredentialStore,
  type MobileSettings,
  type PaakSettings,
} from './ble/storage';
import { Dashboard } from './components/Dashboard';
import { DeviceScanner } from './components/DeviceScanner';
import { SetupWizard, type WizardStep } from './components/SetupWizard';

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
    isNative ? null : new MockBleTransport({ scenario: 'unprovisioned' })
  );
  const clientRef = useRef<CanDoBleClient>(
    new CanDoBleClient(
      isNative ? new CapacitorBleTransport() : mockTransportRef.current!,
      credStoreRef.current,
      appStoreRef.current
    )
  );

  const [screen, setScreen] = useState<Screen>('scanner');
  const [wizardStartStep, setWizardStartStep] = useState<WizardStep | undefined>(undefined);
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

  const activeBleIdRef = useRef<string | null>(null);
  const settingsRef = useRef<MobileSettings>(DEFAULT_MOBILE_SETTINGS);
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
    vehicleTitleRef.current = selectedVehicle
      ? selectedVehicle.make === 'Universal'
        ? selectedVehicle.name
        : `${selectedVehicle.make} ${selectedVehicle.model}`
      : 'E-GMP Vehicle';
  }, [selectedVehicle]);

  const syncNativePaakConfig = useCallback(
    async (targetDeviceId: string, bleDeviceId: string, paak: PaakSettings) => {
      if (!PaakBackgroundBridge.isNativeSupported()) return;
      const cred = await credStoreRef.current.get(targetDeviceId);
      if (!cred) return;
      await PaakBackgroundBridge.configure({
        enabled: paak.enabled,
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
      const [info, catRes, states, ping] = await Promise.all([
        client.readDeviceInfo(),
        client.syncCatalogSummary('dashboard'),
        client.syncState(),
        client.ping().catch(() => null),
      ]);
      setDeviceInfo(info);
      setCatalog(catRes.entities);
      setCatalogVersion(catRes.version);
      setCatalogFromCache(catRes.fromCache);
      setEntityStates(states);
      const initialLock = parseDoorLockState(states.door_locks);
      if (initialLock) {
        lastDoorLockRef.current = initialLock;
      }
      if (ping) setPingInfo(ping);
    } finally {
      setSyncing(false);
    }
  }, []);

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
      setEntityStates(all);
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
    });

    void (async () => {
      const [loadedSettings, savedIds, nativeBgStatus] = await Promise.all([
        appStoreRef.current.getSettings(),
        credStoreRef.current.listDeviceIds(),
        PaakBackgroundBridge.getStatus(),
      ]);
      setSettings(loadedSettings);
      setSavedDeviceIds(savedIds);
      setBgStatus(nativeBgStatus);
      await startScan();
    })();

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    if (isNative) {
      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        void (async () => {
          const bleId = activeBleIdRef.current;
          const info = clientRef.current.currentDeviceInfo;
          const paakCfg = settingsRef.current.paak;

          if (!isActive) {
            // Going to background: unsubscribe EVENT_STATE so ESP32 enters STANDBY_FAR (~18mA)
            if (clientRef.current.isAuthenticated) {
              await clientRef.current.downgradeToStandby();
            }
            if (paakCfg.enabled && info && bleId && PaakBackgroundBridge.isNativeSupported()) {
              await syncNativePaakConfig(info.id, bleId, paakCfg);
              await clientRef.current.disconnect();
              await PaakBackgroundBridge.start();
              setBgStatus(await PaakBackgroundBridge.getStatus());
            }
            return;
          }

          // Returning to foreground: stop native background GATT so interactive client resumes
          if (PaakBackgroundBridge.isNativeSupported()) {
            await PaakBackgroundBridge.stop();
            setBgStatus(await PaakBackgroundBridge.getStatus());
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
      void appStateHandle?.remove();
    };
  }, [hydrateDashboard, isNative, startScan, syncNativePaakConfig]);

  const handleConnect = useCallback(
    async (dev: ScannedCanDoDevice) => {
      const client = clientRef.current;
      setConnectingId(dev.bleDeviceId);
      setScanError(null);
      try {
        await client.stopScan();
        const res = await client.connect(dev.bleDeviceId);
        activeBleIdRef.current = dev.bleDeviceId;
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

        if (!res.authenticated || res.deviceInfo.unprov || !alreadyOnboarded) {
          setWizardStartStep(res.authenticated ? 'wifi' : 'pair');
          setScreen('wizard');
        } else {
          setScreen('dashboard');
          await hydrateDashboard();
        }
      } catch (err) {
        setScanError(err instanceof Error ? err.message : 'Connection failed');
      } finally {
        setConnectingId(null);
      }
    },
    [hydrateDashboard]
  );

  const handleSwitchMockScenario = useCallback(
    async (scenario: MockScenario) => {
      const mock = mockTransportRef.current;
      if (!mock) return;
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
      setScreen('scanner');
      await startScan();
    },
    [startScan]
  );

  const handleReconnect = useCallback(async () => {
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
        setWizardStartStep('pair');
        setScreen('wizard');
      }
    } catch {
      setScreen('scanner');
      await startScan();
    }
  }, [hydrateDashboard, startScan]);

  if (screen === 'wizard' && deviceInfo) {
    return (
      <SetupWizard
        client={clientRef.current}
        deviceInfo={deviceInfo}
        authenticated={authenticated}
        pairingOpen={pairingOpen}
        initialVehicleId={settings.vehicleId}
        initialStep={wizardStartStep}
        onPaired={async (refreshed) => {
          setDeviceInfo(refreshed);
          setAuthenticated(true);
          setSavedDeviceIds(await credStoreRef.current.listDeviceIds());
          if (activeBleIdRef.current) {
            void syncNativePaakConfig(refreshed.id, activeBleIdRef.current, settingsRef.current.paak);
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
          setScreen('dashboard');
          await hydrateDashboard();
        }}
        onCancel={
          authenticated
            ? () => {
                setWizardStartStep(undefined);
                setScreen('dashboard');
              }
            : async () => {
                await clientRef.current.disconnect();
                setScreen('scanner');
                await startScan();
              }
        }
      />
    );
  }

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
            enterRssi: nextPaak.enterRssi,
            exitRssi: nextPaak.exitRssi,
            exitTimeoutS: nextPaak.exitTimeoutS,
          });
          nextPaak.enabled = res.paakEnabled;
          nextPaak.enterRssi = res.enterRssi;
          nextPaak.exitRssi = res.exitRssi;
          nextPaak.exitTimeoutS = res.exitTimeoutS;
        } catch (err) {
          setPaakError(err instanceof Error ? err.message : 'Failed to update PaaK settings');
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
        if (!next.paak.enabled) {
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

  if (screen === 'dashboard' && deviceInfo) {
    return (
      <Dashboard
        client={clientRef.current}
        mockTransport={mockTransportRef.current}
        deviceInfo={deviceInfo}
        vehicle={selectedVehicle}
        unitSystem={settings.unitSystem}
        paakSettings={settings.paak}
        bgStatus={bgStatus}
        paakBusy={paakBusy}
        paakError={paakError}
        entityStates={entityStates}
        catalog={catalog}
        catalogVersion={catalogVersion}
        catalogFromCache={catalogFromCache}
        pingInfo={pingInfo}
        syncing={syncing}
        disconnected={disconnected}
        onRefresh={() => void hydrateDashboard()}
        onReconnect={() => void handleReconnect()}
        onOpenWizard={(step) => {
          setWizardStartStep(step ?? 'wifi');
          setScreen('wizard');
        }}
        onDisconnect={async () => {
          await PaakBackgroundBridge.stop();
          await clientRef.current.disconnect();
          setDeviceInfo(null);
          setAuthenticated(false);
          setScreen('scanner');
          await startScan();
        }}
        onToggleUnitSystem={async () => {
          const nextUnit = settings.unitSystem === 'imperial' ? 'metric' : 'imperial';
          const next = await appStoreRef.current.saveSettings({ unitSystem: nextUnit });
          setSettings(next);
        }}
        onUpdatePaakSettings={handleUpdatePaakSettings}
        onRequestBatteryExemption={() => void handleRequestBatteryExemption()}
      />
    );
  }

  return (
    <DeviceScanner
      devices={devices}
      savedDeviceIds={savedDeviceIds}
      scanning={scanning}
      connectingId={connectingId}
      error={scanError}
      isMock={!isNative}
      mockScenario={mockScenario}
      onScan={() => void startScan()}
      onConnect={(dev) => void handleConnect(dev)}
      onSwitchMockScenario={(sc) => void handleSwitchMockScenario(sc)}
    />
  );
}
export default App;
