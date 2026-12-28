import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AutomationExternalTransport } from '@frontend/components/AutomationBuilder';
import type { DashboardCommandResult } from '@frontend/components/VehicleDashboard';
import { DEFAULT_AUTOMATION_SETTINGS } from '@frontend/data/defaultAutomations';
import { normalizeCatalog } from '@frontend/data/defaultCatalog';
import type { AutomationRule, AutomationSettings } from '@frontend/types/automation';
import type { Catalog, Vehicle } from '@frontend/types/catalog';
import type { CanTopologyConfig } from '@frontend/types/settings';
import { resolveEffectiveVehicleFeatures } from '@frontend/utils/featureOverrides';
import {
  resolveMobileAutomationSync,
  type AutomationSyncChoice,
} from '../automations/automationTransport';
import type { DeviceInfo } from '../ble/protocol';
import type { AppStateStore, RemoteAccessSettings } from '../ble/storage';

const LazyAutomationBuilder = lazy(() =>
  import('@frontend/components/AutomationBuilder').then((m) => ({
    default: m.AutomationBuilder,
  }))
);

let cachedFullCatalog: Catalog | null = null;
let fullCatalogPromise: Promise<Catalog> | null = null;

function loadFullCatalog(): Promise<Catalog> {
  if (cachedFullCatalog) return Promise.resolve(cachedFullCatalog);
  if (!fullCatalogPromise) {
    fullCatalogPromise = import('virtual:can-do-catalog').then((mod) => {
      cachedFullCatalog = normalizeCatalog(mod.fullCatalog);
      return cachedFullCatalog;
    });
  }
  return fullCatalogPromise;
}

export interface MobileAutomationsViewProps {
  appStore: AppStateStore;
  deviceInfo: DeviceInfo;
  vehicle: Vehicle | undefined;
  unitSystem: 'imperial' | 'metric';
  transportMode: 'ble' | 'mqtt' | 'lan';
  remoteSettings: RemoteAccessSettings;
  onGetRemoteMqttPassword: () => Promise<string | null>;
  entityStates: Record<string, string>;
  sendCommand: (
    entity: string,
    command: string,
    description?: string
  ) => Promise<boolean | DashboardCommandResult>;
  subscribeStates: (cb: (entity: string, value: string) => void) => () => void;
  canTopology?: CanTopologyConfig;
  mitmBridgeEnabled?: boolean;
  onOpenRemoteSettings: () => void;
  onOpenWizard: (startStep?: 'wifi' | 'vehicle') => void;
}

export function MobileAutomationsView({
  appStore,
  deviceInfo,
  vehicle,
  unitSystem,
  transportMode,
  remoteSettings,
  onGetRemoteMqttPassword,
  entityStates,
  sendCommand,
  subscribeStates,
  canTopology,
  mitmBridgeEnabled = false,
  onOpenRemoteSettings,
  onOpenWizard,
}: MobileAutomationsViewProps) {
  const [fullCatalog, setFullCatalog] = useState<Catalog | null>(() => cachedFullCatalog);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [automationSettings, setAutomationSettings] = useState<AutomationSettings>(() => ({
    ...DEFAULT_AUTOMATION_SETTINGS,
    unit_system: unitSystem,
  }));
  const [initialSyncedJson, setInitialSyncedJson] = useState<string | undefined>(undefined);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [hadSavedWorkspace, setHadSavedWorkspace] = useState(false);

  const [preferredChoice, setPreferredChoice] = useState<AutomationSyncChoice>('auto');
  const [mqttPassword, setMqttPassword] = useState<string>('');

  const lastSyncedJsonRef = useRef<string | undefined>(undefined);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestWorkspaceRef = useRef<{
    deviceId: string;
    rules: AutomationRule[];
    settings: AutomationSettings;
  }>({
    deviceId: deviceInfo.id,
    rules,
    settings: automationSettings,
  });
  latestWorkspaceRef.current = {
    deviceId: deviceInfo.id,
    rules,
    settings: automationSettings,
  };

  // Lazy-load the full canonical catalog only when Automations view is opened
  useEffect(() => {
    if (fullCatalog) return;
    let cancelled = false;
    void loadFullCatalog()
      .then((cat) => {
        if (!cancelled) setFullCatalog(cat);
      })
      .catch((err) => {
        if (!cancelled) {
          setCatalogError(err instanceof Error ? err.message : 'Failed to load catalog');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fullCatalog]);

  // Load saved per-device automation workspace whenever deviceId changes
  useEffect(() => {
    let cancelled = false;
    setWorkspaceLoaded(false);
    setHadSavedWorkspace(false);
    setPreferredChoice('auto');

    void appStore.getAutomationWorkspace(deviceInfo.id).then((saved) => {
      if (cancelled) return;
      if (saved) {
        setRules(saved.rules);
        setAutomationSettings({
          ...DEFAULT_AUTOMATION_SETTINGS,
          unit_system: unitSystem,
          ...saved.settings,
        });
        setInitialSyncedJson(saved.lastSyncedJson);
        lastSyncedJsonRef.current = saved.lastSyncedJson;
        setHadSavedWorkspace(true);
      } else {
        setRules([]);
        setAutomationSettings({
          ...DEFAULT_AUTOMATION_SETTINGS,
          unit_system: unitSystem,
        });
        setInitialSyncedJson(undefined);
        lastSyncedJsonRef.current = undefined;
        setHadSavedWorkspace(false);
      }
      setWorkspaceLoaded(true);
    });

    return () => {
      cancelled = true;
    };
  }, [appStore, deviceInfo.id, unitSystem]);

  // Fetch saved MQTT password lazily from secure storage only when MQTT broker is configured
  useEffect(() => {
    if (!remoteSettings.mqttBrokerUrl.trim()) {
      setMqttPassword('');
      return;
    }
    let cancelled = false;
    void onGetRemoteMqttPassword()
      .then((pw) => {
        if (!cancelled) setMqttPassword(pw ?? '');
      })
      .catch(() => {
        if (!cancelled) setMqttPassword('');
      });
    return () => {
      cancelled = true;
    };
  }, [remoteSettings.mqttBrokerUrl, remoteSettings.mqttUsername, onGetRemoteMqttPassword]);

  // Debounced persistence of edits to Capacitor Preferences per device
  useEffect(() => {
    if (!workspaceLoaded || !deviceInfo.id) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const latest = latestWorkspaceRef.current;
      void appStore.setAutomationWorkspace(latest.deviceId, {
        rules: latest.rules,
        settings: latest.settings,
        lastSyncedJson: lastSyncedJsonRef.current,
        updatedAtMs: Date.now(),
      });
    }, 300);

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [appStore, deviceInfo.id, rules, automationSettings, workspaceLoaded]);

  const handleSyncedRulesJsonChange = useCallback(
    (snapshotJson: string) => {
      lastSyncedJsonRef.current = snapshotJson;
      const latest = latestWorkspaceRef.current;
      if (!latest.deviceId) return;
      void appStore.setAutomationWorkspace(latest.deviceId, {
        rules: latest.rules,
        settings: latest.settings,
        lastSyncedJson: snapshotJson,
        updatedAtMs: Date.now(),
      });
    },
    [appStore]
  );

  const resolvedSync = useMemo(
    () =>
      resolveMobileAutomationSync({
        transportMode,
        deviceInfo,
        remoteSettings,
        mqttPassword,
        preferredChoice,
      }),
    [transportMode, deviceInfo, remoteSettings, mqttPassword, preferredChoice]
  );

  const sendEntityCommand = useCallback(
    async (entity: string, command: string): Promise<boolean> => {
      const res = await sendCommand(entity, command, `Automation test · ${entity}`);
      return typeof res === 'boolean' ? res : res.ok;
    },
    [sendCommand]
  );

  const externalTransport = useMemo<AutomationExternalTransport>(
    () => ({
      mode: resolvedSync.mode,
      label: resolvedSync.label,
      hint: resolvedSync.hint,
      lanBaseUrl: resolvedSync.lanBaseUrl,
      mqttConfig: resolvedSync.mqttConfig,
      initialStates: entityStates,
      subscribeStates,
      sendEntityCommand,
      onConfigureSync: resolvedSync.mode === 'offline' ? onOpenRemoteSettings : undefined,
      configureSyncLabel:
        resolvedSync.mode === 'offline' ? 'Set up Remote Access (MQTT / Local Wi-Fi)' : undefined,
      modeOptions: resolvedSync.choices.map((ch) => ({
        id: ch.id,
        label: ch.label,
        active: ch.active,
        onSelect: () => {
          setPreferredChoice((prev) => (prev === ch.id ? 'auto' : ch.id));
        },
      })),
    }),
    [resolvedSync, entityStates, subscribeStates, sendEntityCommand, onOpenRemoteSettings]
  );

  const equippedFeatures = useMemo(
    () => resolveEffectiveVehicleFeatures(vehicle),
    [vehicle]
  );

  const deviceTimezone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }, []);

  if (catalogError) {
    return (
      <div className="rounded-2xl dash-tactile-card p-6 text-center space-y-2">
        <p className="text-sm font-semibold text-danger">Could not load automation catalog</p>
        <p className="text-xs text-muted">{catalogError}</p>
      </div>
    );
  }

  if (!fullCatalog || !workspaceLoaded) {
    return (
      <div className="rounded-2xl dash-tactile-card p-8 flex flex-col items-center justify-center gap-3 text-center">
        <RefreshCw className="w-5 h-5 text-accent animate-spin" />
        <div className="space-y-0.5">
          <p className="text-sm font-semibold text-foreground">Loading Automation Builder…</p>
          <p className="text-xs text-muted">Preparing catalog and saved drafts</p>
        </div>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="rounded-2xl dash-tactile-card p-8 flex flex-col items-center justify-center gap-3 text-center">
          <RefreshCw className="w-5 h-5 text-accent animate-spin" />
          <p className="text-sm font-semibold text-foreground">Opening Automation Builder…</p>
        </div>
      }
    >
      <LazyAutomationBuilder
        key={deviceInfo.id}
        catalog={fullCatalog}
        rules={rules}
        onUpdateRules={setRules}
        settings={automationSettings}
        onUpdateSettings={setAutomationSettings}
        deviceTimezone={deviceTimezone}
        canTopology={canTopology}
        mitmBridgeEnabled={mitmBridgeEnabled}
        equippedFeatures={equippedFeatures}
        onNavigateToSettings={() => onOpenWizard('wifi')}
        externalTransport={externalTransport}
        initialSyncedRulesJson={initialSyncedJson}
        onSyncedRulesJsonChange={handleSyncedRulesJsonChange}
        autoPullOnEmpty={!hadSavedWorkspace && resolvedSync.mode !== 'offline'}
        compactLayout={true}
      />
    </Suspense>
  );
}
