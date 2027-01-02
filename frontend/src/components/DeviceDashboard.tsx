import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Alert,
  Button,
  CloseButton,
  Modal,
  ModalBackdrop,
  ModalBody,
  ModalContainer,
  ModalDialog,
  ModalFooter,
  ModalHeader,
  ModalHeading,
} from '@heroui/react';
import { RotateCcw } from 'lucide-react';
import { isRunningOnDevice, getDefaultDeviceHost, resolveDeviceBaseUrl } from '../utils/hostUtils';
import { deviceWs } from '../services/deviceWs';
import { Catalog, GitHubRepoConfig, Vehicle } from '../types/catalog';
import { AutomationRule, AutomationTrigger } from '../types/automation';
import {
  UserPreferences,
  getUserPreferences,
  saveUserPreferences,
  saveUserPreferencesImmediate,
  saveUserPreferencesLocalOnly,
  fetchDevicePreferences,
  CanTopologyConfig,
  FeatureOverridesConfig,
  normalizeCanTopology,
} from '../types/settings';
import {
  checkForUpdates,
  deviceStatusToUpdateCheckResult,
  DeviceUpdateStatus,
  executeDeviceAutonomousUpdate,
  executeUpdateSequence,
  fetchDeviceUpdateStatus,
  triggerDeviceUpdateCheck,
  UpdateCheckResult,
  UpdateStage,
} from '../services/updateService';
import { BluetoothManager } from './BluetoothManager';
import { DeviceRebootModal } from './DeviceRebootModal';
import {
  NetworkSwitchSession,
  createNetworkSwitchSession,
  detectSoftApConnection,
  normalizeApMode,
  resolveMdnsHost,
  validateWifiCredentials,
} from '../utils/networkSwitch';
import { detectBrowserTimezone, getTimezoneLabel, normalizeTimezoneId } from '../utils/timezone';
import {
  MITM_MISMATCH_LOCK_REASON,
  getChannelChipSummary,
  isMitmEligible,
} from '../utils/busTopology';
import {
  evaluatePowerGateStatus,
  SystemStatusSnapshot,
  CanBusStatusSnapshot,
} from '../utils/systemStatus';
import {
  SettingsSectionId,
  normalizeSavedSettingsSection,
} from './settings/settingsNav';
import { DeviceStatusStrip } from './settings/DeviceStatusStrip';
import { SettingsSidebar } from './settings/SettingsSidebar';
import { OverviewDiagnosticsView } from './settings/OverviewDiagnosticsView';
import { VehicleWiringView } from './settings/VehicleWiringView';
import { PowerTimeView } from './settings/PowerTimeView';
import { WifiSettingsView } from './settings/WifiSettingsView';
import { MqttSettingsView } from './settings/MqttSettingsView';
import { CompanionAppView } from './settings/CompanionAppView';
import { SoftwareUpdatesView } from './settings/SoftwareUpdatesView';
import { BackupSecurityView } from './settings/BackupSecurityView';

export type CanBusStatus = CanBusStatusSnapshot;
export type SystemStatus = SystemStatusSnapshot;

export interface WifiStatus {
  sta_connected: boolean;
  sta_ssid: string;
  sta_ip: string;
  sta_gw: string;
  sta_mask: string;
  sta_rssi: number;
  ap_active: boolean;
  ap_ssid: string;
  ap_ip: string;
  ap_clients: number;
  ap_mode: 'auto' | 'always_on' | 'disabled';
  has_ap_password?: boolean;
}

export interface KnownNetwork {
  ssid: string;
  password?: string;
  priority: number;
  has_password?: boolean;
}

export interface WifiScanResult {
  ssid: string;
  rssi: number;
  authmode: number;
  in_known_list: boolean;
}

export interface CanFrame {
  id: string;
  dlc: number;
  data: string;
  previousData?: string;
  count: number;
  timestamp: string;
  lastIntervalMs?: number;
  lastSeen: number;
}

export interface MqttConfig {
  enabled: boolean;
  ha_discovery?: boolean;
  broker_url: string;
  username: string;
  has_password?: boolean;
  connected?: boolean;
}

export interface AutomationDiag {
  id: string;
  name: string;
  enabled: boolean;
  trigger_count?: number;
  last_fired?: string;
  conditions_met?: boolean;
  exec_mode?: string;
  trigger_mode?: string;
  trigger_window_ms?: number;
  cooldown_ms?: number;
  last_exec_ms?: number;
  last_exec_age_ms?: number | null;
  last_exec_sec_ago?: number;
  triggers?: any[];
  conditions?: any[];
  all_conditions_passed?: boolean;
  actions?: any[];
}

export interface DeviceDashboardProps {
  catalog?: Catalog;
  automationRules?: AutomationRule[];
  preferences?: UserPreferences;
  onUpdatePreferences?: (prefs: Partial<UserPreferences>) => void;
  onSyncPreferencesFromDevice?: (prefs: Partial<UserPreferences>) => void;
  onRerunOnboarding?: () => void;
  onSyncAutomationsToDevice?: () => Promise<void>;
  onPullAutomationsFromDevice?: (silent?: boolean) => Promise<void>;
  onNavigateToCatalog?: (searchQuery?: string) => void;
  onNavigateToAutomations?: () => void;
  onCreateCommandFromCanId?: (canId: string, sampleData?: string) => void;
  onCreateAutomationFromFrame?: (canId: string, sampleData?: string) => void;
  onCreateAutomationWithTrigger?: (trigger: AutomationTrigger) => void;
  repoConfig?: GitHubRepoConfig;
  onOpenContributeForTrim?: (vehicle: Vehicle, overrides: FeatureOverridesConfig) => void;
  focusSection?: 'wiring' | 'power' | 'vehicle' | 'wifi' | null;
  onClearFocusSection?: () => void;
  onNetworkSwitchStarted?: (session: NetworkSwitchSession) => void;
}

const PRESET_ENDPOINTS = [
  { label: 'Auto (Current Host)', value: 'auto' },
  { label: 'CAN Do SoftAP (192.168.4.1)', value: 'http://192.168.4.1' },
] as const;

export const DeviceDashboard: React.FC<DeviceDashboardProps> = ({
  catalog,
  automationRules = [],
  preferences,
  onUpdatePreferences,
  onSyncPreferencesFromDevice,
  onRerunOnboarding,
  onSyncAutomationsToDevice,
  onPullAutomationsFromDevice,
  onNavigateToAutomations,
  onCreateAutomationWithTrigger,
  repoConfig,
  onOpenContributeForTrim,
  focusSection,
  onClearFocusSection,
  onNetworkSwitchStarted,
}) => {
  // Device endpoint config (persisted in localStorage)
  const [deviceHost, setDeviceHost] = useState<string>(() => {
    if (isRunningOnDevice()) {
      try {
        localStorage.setItem('cando_device_host', 'auto');
      } catch {}
      return 'auto';
    }
    const saved = localStorage.getItem('cando_device_host');
    if (saved && saved !== 'http://192.168.4.1' && saved !== '192.168.4.1') {
      return saved;
    }
    return getDefaultDeviceHost();
  });

  const handleChangeDeviceHost = useCallback((nextHost: string) => {
    setDeviceHost(nextHost);
    try {
      localStorage.setItem('cando_device_host', nextHost);
    } catch {}
  }, []);

  const getApiUrl = useCallback(
    (endpoint: string) => {
      const base = resolveDeviceBaseUrl(deviceHost);
      return `${base}${endpoint}`;
    },
    [deviceHost]
  );

  // Connection & Telemetry state
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [restConnected, setRestConnected] = useState<boolean>(false);
  const connected = wsConnected || restConnected;
  const [lastPingMs, setLastPingMs] = useState<number | null>(null);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [wifi, setWifi] = useState<WifiStatus | null>(null);

  // Active settings section persisted in localStorage (with legacy key migration)
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(() => {
    try {
      return normalizeSavedSettingsSection(localStorage.getItem('cando_device_active_tab'));
    } catch {
      return 'overview';
    }
  });
  const activeSectionRef = useRef<SettingsSectionId>(activeSection);
  activeSectionRef.current = activeSection;

  useEffect(() => {
    try {
      localStorage.setItem('cando_device_active_tab', activeSection);
    } catch {}
  }, [activeSection]);

  // Reboot confirmation & progress modals
  const [isRebootConfirmOpen, setIsRebootConfirmOpen] = useState<boolean>(false);
  const [isRebootModalOpen, setIsRebootModalOpen] = useState<boolean>(false);
  const [rebootModalInfo, setRebootModalInfo] = useState<{ title?: string; message?: string }>({});

  // Automations diag state
  const [automations, setAutomations] = useState<AutomationDiag[]>([]);
  const [automationsLoading, setAutomationsLoading] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<{
    message: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);
  const [isDeployingRules, setIsDeployingRules] = useState<boolean>(false);
  const [isPullingRules, setIsPullingRules] = useState<boolean>(false);

  // MQTT state
  const [mqttConfig, setMqttConfig] = useState<MqttConfig>({
    enabled: true,
    broker_url: 'mqtt://homeassistant.local:1883',
    username: '',
    has_password: false,
    connected: false,
  });
  const [mqttLoading, setMqttLoading] = useState<boolean>(false);
  const [mqttSaving, setMqttSaving] = useState<boolean>(false);
  const [mqttPasswordInput, setMqttPasswordInput] = useState<string>('');
  const [mqttSaveStatus, setMqttSaveStatus] = useState<string>('');

  // Monitored CAN IDs state
  const [monitoredIds, setMonitoredIds] = useState<string[]>([]);
  const [activeBusIds, setActiveBusIds] = useState<string[]>([]);
  const [isCustomizedMonitored, setIsCustomizedMonitored] = useState<boolean>(false);
  const [monitoredLoading, setMonitoredLoading] = useState<boolean>(false);

  // Wi-Fi manager state
  const [networks, setNetworks] = useState<KnownNetwork[]>([]);
  const [scanResults, setScanResults] = useState<WifiScanResult[]>([]);
  const [scanning, setScanning] = useState<boolean>(false);
  const [newSsid, setNewSsid] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [newPriority, setNewPriority] = useState<number>(50);
  const [connectNowOnSave, setConnectNowOnSave] = useState<boolean>(true);

  // Background log buffer for Download .txt functionality
  const [logs, setLogs] = useState<string[]>([]);

  // OTA & Cloud Update state
  const [otaFile, setOtaFile] = useState<File | null>(null);
  const [otaUploading, setOtaUploading] = useState<boolean>(false);
  const [otaProgress, setOtaProgress] = useState<number>(0);
  const [otaStatus, setOtaStatus] = useState<string>('');

  // Staged Cloud Update state
  const [localPrefs, setLocalPrefs] = useState<UserPreferences>(
    () => preferences || getUserPreferences()
  );
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [deviceUpdateStatus, setDeviceUpdateStatus] = useState<DeviceUpdateStatus | null>(null);
  const [forceResyncRequested, setForceResyncRequested] = useState<boolean>(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [isExecutingUpdate, setIsExecutingUpdate] = useState<boolean>(false);
  const [, setUpdateStage] = useState<UpdateStage>('idle');
  const [updateProgressPct, setUpdateProgressPct] = useState<number>(0);
  const [updateMessage, setUpdateMessage] = useState<string>('');

  const isDevkitDevice = Boolean(
    status?.target === 'esp32s3-devkit' ||
      (status?.device && status.device.toLowerCase().includes('devkit'))
  );

  useEffect(() => {
    if (preferences) {
      setLocalPrefs(preferences);
    }
  }, [preferences]);

  const [wiringSaving, setWiringSaving] = useState<boolean>(false);
  const isSavingTimezoneRef = useRef<boolean>(false);

  const syncDevicePrefsLocally = useCallback(
    (patch: Partial<UserPreferences>) => {
      const next = saveUserPreferencesLocalOnly(patch);
      setLocalPrefs(next);
      onSyncPreferencesFromDevice?.(patch);
    },
    [onSyncPreferencesFromDevice]
  );

  // Pull device preferences whenever DeviceDashboard mounts or deviceHost changes
  useEffect(() => {
    let cancelled = false;
    fetchDevicePreferences(deviceHost).then(devicePrefs => {
      if (!cancelled && devicePrefs) {
        setLocalPrefs(devicePrefs);
        onSyncPreferencesFromDevice?.(devicePrefs);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [deviceHost, onSyncPreferencesFromDevice]);

  // Jump straight to target settings section & anchor when navigated from another view
  useEffect(() => {
    if (!focusSection) return;

    if (focusSection === 'wifi') {
      setActiveSection('wifi');
      onClearFocusSection?.();
      return;
    }

    if (focusSection === 'power') {
      setActiveSection('power');
    } else {
      setActiveSection('vehicle');
    }

    const targetElementId =
      focusSection === 'power'
        ? 'power-management-card'
        : focusSection === 'vehicle'
        ? 'vehicle-trim-features-card'
        : 'can-bus-wiring-card';

    const timer = window.setTimeout(() => {
      const el = document.getElementById(targetElementId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      onClearFocusSection?.();
    }, 120);

    return () => window.clearTimeout(timer);
  }, [focusSection, onClearFocusSection]);

  const currentTopology = useMemo(
    () => normalizeCanTopology(localPrefs.can_topology, localPrefs.mitm_bridge_enabled),
    [localPrefs.can_topology, localPrefs.mitm_bridge_enabled]
  );

  const mitmEligible = useMemo(() => isMitmEligible(currentTopology), [currentTopology]);

  const effectiveMitmEnabled = useMemo(() => {
    const raw =
      connected && typeof status?.mitm_bridge_enabled === 'boolean'
        ? status.mitm_bridge_enabled
        : Boolean(localPrefs.mitm_bridge_enabled);
    return raw && mitmEligible;
  }, [connected, status?.mitm_bridge_enabled, localPrefs.mitm_bridge_enabled, mitmEligible]);

  const channelSummary = useMemo(
    () => getChannelChipSummary(currentTopology, effectiveMitmEnabled, status?.can0, status?.can1),
    [currentTopology, effectiveMitmEnabled, status?.can0, status?.can1]
  );

  const powerGate = useMemo(
    () =>
      evaluatePowerGateStatus(
        status,
        localPrefs.min_12v_gate_voltage ?? 12.2,
        undefined,
        localPrefs.min_12v_gate_enabled !== false
      ),
    [status, localPrefs.min_12v_gate_voltage, localPrefs.min_12v_gate_enabled]
  );

  const activeVehicle = useMemo(() => {
    const list = catalog?.vehicles || [];
    return list.find(v => v.id === localPrefs.vehicle_id) || list[0] || null;
  }, [catalog?.vehicles, localPrefs.vehicle_id]);

  const selectedVehicleMake = activeVehicle?.make || 'Universal';
  const selectedVehicleModel = activeVehicle?.model || '';

  const availableVehicleMakes = useMemo(() => {
    const makes = new Set((catalog?.vehicles || []).map(v => v.make || 'Universal'));
    return Array.from(makes).sort();
  }, [catalog?.vehicles]);

  const availableVehicleModels = useMemo(() => {
    const models = new Set(
      (catalog?.vehicles || [])
        .filter(v => (v.make || 'Universal') === selectedVehicleMake)
        .map(v => v.model)
    );
    return Array.from(models).sort();
  }, [catalog?.vehicles, selectedVehicleMake]);

  const availableVehicleTrims = useMemo(
    () =>
      (catalog?.vehicles || []).filter(
        v => (v.make || 'Universal') === selectedVehicleMake && v.model === selectedVehicleModel
      ),
    [catalog?.vehicles, selectedVehicleMake, selectedVehicleModel]
  );

  // Notice helper
  const showNotice = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setActionNotice({ message, type });
    window.setTimeout(() => setActionNotice(null), 4500);
  }, []);

  // Resolve active WebSocket endpoint
  const currentWsUrl = useMemo(() => deviceWs.getWsUrl(), [deviceHost]);

  const connectWs = useCallback(() => {
    deviceWs.reconnect();
  }, []);

  // REST: Fetch system status & measure ping
  const fetchStatus = useCallback(async () => {
    const start = performance.now();
    try {
      const res = await fetch(getApiUrl('/api/system/status'), { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
        setRestConnected(true);
        setLastPingMs(Math.round(performance.now() - start));
        const deviceTz = normalizeTimezoneId(data?.timezone);
        if (deviceTz && !isSavingTimezoneRef.current) {
          setLocalPrefs(prev => {
            if (prev.timezone === deviceTz) return prev;
            const next = saveUserPreferencesLocalOnly({ timezone: deviceTz });
            onSyncPreferencesFromDevice?.({ timezone: deviceTz });
            return next;
          });
        }
      } else {
        setRestConnected(false);
      }
    } catch {
      setRestConnected(false);
      setLastPingMs(null);
    }
  }, [getApiUrl]);

  // REST: Fetch Wi-Fi status
  const fetchWifi = useCallback(async () => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/status'));
      if (res.ok) {
        const data = await res.json();
        setWifi(data);
      }
    } catch {}
  }, [getApiUrl]);

  // REST: Fetch known networks
  const fetchNetworks = useCallback(async () => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/networks'));
      if (res.ok) {
        const data = await res.json();
        setNetworks(Array.isArray(data) ? data : data?.networks || []);
      }
    } catch {
      setNetworks([]);
    }
  }, [getApiUrl]);

  // REST: Fetch automation diagnostics
  const fetchAutomationsDiag = useCallback(async () => {
    setAutomationsLoading(true);
    try {
      const res = await fetch(getApiUrl('/api/automations/diagnostics'));
      if (res.ok) {
        const data = await res.json();
        const rulesList = Array.isArray(data) ? data : data?.rules || [];
        setAutomations(rulesList);
      }
    } catch {
      setAutomations([]);
    } finally {
      setAutomationsLoading(false);
    }
  }, [getApiUrl]);

  // REST: Fetch MQTT config & connection status
  const fetchMqtt = useCallback(async () => {
    setMqttLoading(true);
    try {
      const res = await fetch(getApiUrl('/api/mqtt'));
      if (res.ok) {
        const data = await res.json();
        setMqttConfig({
          enabled: data.enabled !== false,
          ha_discovery: data.ha_discovery === true,
          broker_url: data.broker_url || 'mqtt://homeassistant.local:1883',
          username: data.username || '',
          has_password: !!data.has_password,
          connected: !!data.connected,
        });
      }
    } catch {
      // keep current state
    } finally {
      setMqttLoading(false);
    }
  }, [getApiUrl]);

  // REST: Save MQTT settings
  const handleSaveMqtt = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setMqttSaving(true);
    setMqttSaveStatus('Saving...');
    try {
      const payload: any = {
        enabled: mqttConfig.enabled,
        ha_discovery: !!mqttConfig.ha_discovery,
        broker_url: mqttConfig.broker_url.trim(),
        username: mqttConfig.username.trim(),
      };
      if (mqttPasswordInput) {
        payload.password = mqttPasswordInput;
      } else if (mqttConfig.has_password) {
        payload.keep_password = true;
      }

      const res = await fetch(getApiUrl('/api/mqtt'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setMqttPasswordInput('');
        setMqttSaveStatus('Saved successfully');
        showNotice('MQTT and Home Assistant settings saved', 'success');
        window.setTimeout(() => {
          fetchMqtt();
          setMqttSaveStatus('');
        }, 1500);
      } else {
        setMqttSaveStatus('Failed to save');
        showNotice('Could not save MQTT settings', 'error');
      }
    } catch (err: any) {
      setMqttSaveStatus(`Error: ${err.message}`);
      showNotice(`Failed to save MQTT: ${err.message}`, 'error');
    } finally {
      setMqttSaving(false);
    }
  };

  // REST: Fetch Monitored & Active CAN IDs
  const fetchMonitoredIds = useCallback(async () => {
    setMonitoredLoading(true);
    try {
      const [monRes, actRes] = await Promise.all([
        fetch(getApiUrl('/api/can/monitored_ids')),
        fetch(getApiUrl('/api/can/active_ids')),
      ]);
      if (monRes.ok) {
        const monData = await monRes.json();
        setMonitoredIds(monData.monitored_ids || []);
        setIsCustomizedMonitored(!!monData.customized);
      }
      if (actRes.ok) {
        const actData = await actRes.json();
        setActiveBusIds(actData.active_ids || []);
      }
    } catch {
      // ignore
    } finally {
      setMonitoredLoading(false);
    }
  }, [getApiUrl]);

  const handleSaveMonitoredIds = async (idsToSave: string[]) => {
    try {
      const res = await fetch(getApiUrl('/api/can/monitored_ids'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monitored_ids: idsToSave }),
      });
      if (res.ok) {
        showNotice(`Persisted ${idsToSave.length} monitored CAN IDs`);
        fetchMonitoredIds();
      } else {
        showNotice('Could not save monitored CAN IDs', 'error');
      }
    } catch (e: any) {
      showNotice(`Error: ${e.message}`, 'error');
    }
  };

  const handleResetMonitoredIds = async () => {
    try {
      const res = await fetch(getApiUrl('/api/can/monitored_ids/reset'), { method: 'POST' });
      if (res.ok) {
        showNotice('Monitored CAN IDs reset to catalog defaults');
        fetchMonitoredIds();
      }
    } catch (e: any) {
      showNotice(`Error: ${e.message}`, 'error');
    }
  };

  // Refresh device autonomous updater status snapshot
  const refreshDeviceUpdateStatus = useCallback(async () => {
    const devSt = await fetchDeviceUpdateStatus(deviceHost);
    if (!devSt) return null;
    setDeviceUpdateStatus(devSt);
    if (devSt.state === 'updating' || devSt.state === 'rebooting') {
      setIsExecutingUpdate(true);
      setUpdateProgressPct(devSt.progress || 0);
      setUpdateMessage(devSt.message || 'The device is applying updates...');
    }
    if (devSt.last_check_ok && devSt.available?.version) {
      setUpdateResult(prev =>
        deviceStatusToUpdateCheckResult(devSt, {
          release_name: prev?.release_name,
          notes: prev?.notes,
          published_at: prev?.published_at,
        })
      );
    }
    return devSt;
  }, [deviceHost]);

  // Cloud update check & execution (ESP32-first, with browser fallback for offline SoftAP / legacy firmware)
  const handleCheckForUpdates = async () => {
    setIsCheckingUpdate(true);
    setForceResyncRequested(false);
    try {
      let liveStatus = status;
      if (!liveStatus) {
        try {
          const stRes = await fetch(getApiUrl('/api/system/status'), { cache: 'no-cache' });
          if (stRes.ok) {
            liveStatus = await stRes.json();
            setStatus(liveStatus);
          }
        } catch {}
      }
      const currentFront =
        typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ !== 'unknown'
          ? __APP_VERSION__
          : liveStatus?.can_do_version || catalog?.can_do_version || '';
      const currentFw = liveStatus?.can_do_version || '';
      const currentCat = catalog?.can_do_version || currentFront;
      const devName = (liveStatus?.device || '').toLowerCase();
      const targetDev =
        liveStatus?.target === 'esp32s3-devkit' || devName.includes('devkit')
          ? 'esp32s3-devkit'
          : 'esp32s3';

      // 1. Trigger on-device check first so the ESP32 itself evaluates installed vs remote versions
      const devSt = await triggerDeviceUpdateCheck(deviceHost);
      if (devSt) {
        setDeviceUpdateStatus(devSt);
      }

      // 2. Also query GitHub release metadata from browser (for release notes, or as fallback if device is offline/SoftAP)
      let browserRes: UpdateCheckResult | null = null;
      try {
        browserRes = await checkForUpdates(currentCat, currentFw, currentFront, targetDev);
      } catch {}

      let finalRes: UpdateCheckResult;
      if (devSt && devSt.last_check_ok && devSt.available?.version) {
        finalRes = deviceStatusToUpdateCheckResult(devSt, {
          release_name: browserRes?.version === devSt.available.version ? browserRes.release_name : undefined,
          notes: browserRes?.version === devSt.available.version ? browserRes.notes : undefined,
          published_at: browserRes?.version === devSt.available.version ? browserRes.published_at : undefined,
        });
      } else if (browserRes) {
        finalRes = browserRes;
      } else {
        throw new Error(devSt?.last_check_error || 'Could not reach GitHub from the device or browser');
      }

      setUpdateResult(finalRes);
      if (finalRes.has_update) {
        showNotice(`Update available: ${finalRes.release_name || finalRes.version}`);
      } else {
        showNotice(`All components are up to date (${currentFw || currentFront || 'Current'})`);
      }
    } catch (e: any) {
      showNotice(`Failed to check updates: ${e.message || e}`, 'error');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  // Automatically load device updater state and check updates once when entering Software Updates
  useEffect(() => {
    if (activeSection === 'updates') {
      refreshDeviceUpdateStatus();
      if (!updateResult && !isCheckingUpdate) {
        handleCheckForUpdates();
      }
    }
  }, [activeSection]);

  const handleInstallCloudUpdates = async () => {
    if (!updateResult) {
      showNotice('No update details loaded. Click "Check for Updates" first.', 'info');
      return;
    }
    setIsExecutingUpdate(true);
    setUpdateProgressPct(5);
    setUpdateStage('checking');
    setUpdateMessage('Starting the update...');

    try {
      const effectiveComponents = {
        ...localPrefs.update_components,
        firmware: localPrefs.update_components.firmware || Boolean(updateResult.components.firmware),
      };
      const installTarget =
        status?.target === 'esp32s3-devkit' || (status?.device || '').toLowerCase().includes('devkit')
          ? 'esp32s3-devkit'
          : 'esp32s3';

      // 1. Prefer autonomous on-device 3-stage update directly from GitHub on the ESP32-S3
      const deviceOutcome = await executeDeviceAutonomousUpdate(
        deviceHost,
        effectiveComponents,
        forceResyncRequested || Boolean(updateResult.is_rebuild),
        (stage, pct, msg) => {
          setUpdateStage(stage);
          setUpdateProgressPct(pct);
          setUpdateMessage(msg);
          if (stage === 'rebooting') {
            setRebootModalInfo({
              title: 'Updates applied. Device restarting',
              message:
                'The device installed the web files, catalog, and firmware. It is restarting now...',
            });
            setIsRebootModalOpen(true);
          }
        }
      );

      if (deviceOutcome === 'unsupported') {
        // 2. Fallback to browser-pushed OTA (e.g. device on SoftAP without Wi-Fi STA internet, or pre-autonomous firmware)
        await executeUpdateSequence(
          deviceHost,
          effectiveComponents,
          updateResult,
          (stage, pct, msg) => {
            setUpdateStage(stage);
            setUpdateProgressPct(pct);
            setUpdateMessage(msg);
            if (stage === 'rebooting') {
              setRebootModalInfo({
                title: 'Updates applied. Device restarting',
                message:
                  'The web files, catalog, and firmware updates are saved. The device is restarting now...',
              });
              setIsRebootModalOpen(true);
            }
          },
          installTarget
        );
      }

      setForceResyncRequested(false);
      setUpdateStage('complete');
      setUpdateProgressPct(100);

      if (deviceOutcome === 'completed') {
        setUpdateMessage('Web files and catalog updated on the device.');
        showNotice('Updates applied. Refreshing the dashboard...', 'success');
        await refreshDeviceUpdateStatus();
        fetchStatus();
      } else {
        setUpdateMessage('Updates completed. Restarting the device...');
        showNotice('Updates applied. The device is restarting...', 'success');
        setRebootModalInfo({
          title: 'Updates applied. Device restarting',
          message:
            'All selected updates are saved. The device is restarting and reconnecting...',
        });
        setIsRebootModalOpen(true);
        fetchStatus();
        handleCheckForUpdates();
      }
    } catch (e: any) {
      setUpdateStage('error');
      setUpdateMessage(`Update failed: ${e.message || e}`);
      showNotice(`Update error: ${e.message || e}`, 'error');
      await new Promise(r => setTimeout(r, 4000));
    } finally {
      setIsExecutingUpdate(false);
    }
  };

  const executeManualReboot = async () => {
    setIsRebootConfirmOpen(false);
    setRebootModalInfo({
      title: 'Restart started',
      message:
        'Restart request sent. Waiting for the device to start and reconnect to Wi-Fi...',
    });
    setIsRebootModalOpen(true);
    try {
      await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reboot: true }),
      });
    } catch (e: any) {
      console.warn('Reboot request sent (network disconnect expected as device power cycles):', e);
    }
  };

  const handleSavePreferences = (updated: Partial<UserPreferences>) => {
    const shouldRefreshUpdateStatus =
      updated.update_policy !== undefined ||
      updated.update_components !== undefined ||
      updated.update_schedule !== undefined;

    if (!connected) {
      const next = saveUserPreferencesLocalOnly(updated);
      setLocalPrefs(next);
      if (onSyncPreferencesFromDevice) {
        onSyncPreferencesFromDevice(updated);
      } else if (onUpdatePreferences) {
        onUpdatePreferences(updated);
      }
      showNotice('Preferences saved locally (device offline)', 'info');
      return;
    }

    const next = saveUserPreferences(updated, deviceHost, syncedToDevice => {
      if (syncedToDevice) {
        showNotice('Preferences saved');
        if (shouldRefreshUpdateStatus) {
          refreshDeviceUpdateStatus();
        }
      } else {
        showNotice('Saved locally, but failed to save preferences to the device', 'error');
      }
    });
    setLocalPrefs(next);
    if (onSyncPreferencesFromDevice) {
      onSyncPreferencesFromDevice(updated);
    } else if (onUpdatePreferences) {
      onUpdatePreferences(updated);
    }
  };

  const handleDownloadLogs = () => {
    const content =
      logs.length > 0
        ? logs.join('\n')
        : `[${new Date().toLocaleString()}] CAN Do Device ID: ${status?.device_id || 'unknown'}\nFirmware: ${status?.can_do_version || 'unknown'}\nWi-Fi IP: ${wifi?.sta_ip || 'N/A'}\n(No active log events captured in current session)`;
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cando-logs-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showNotice('Logs downloaded as .txt', 'info');
  };

  // Lifecycle polling & WS subscriptions
  useEffect(() => {
    fetchStatus();
    fetchWifi();
    fetchMqtt();

    const unsubscribeConn = deviceWs.onConnectionChange(conn => {
      setWsConnected(conn);
      if (conn) {
        fetchStatus();
      }
    });

    const unsubscribeMsgs = deviceWs.subscribe((data, raw) => {
      if (data.type === 'log') {
        const line = (data.msg || raw || '').trim();
        if (line) {
          const formatted = `[${new Date().toLocaleTimeString()}] ${line}`;
          setLogs(prev => [...prev.slice(-150), formatted]);
        }
      } else if (data.type === 'automation_fired') {
        showNotice(`Rule Fired: ${data.name || data.id || 'Automation'}`, 'info');
        fetchAutomationsDiag();
      } else if (data.type === 'state' && data.entity === 'system_time') {
        setStatus(prev =>
          prev ? { ...prev, time_synced: true, system_time: String(data.state) } : prev
        );
      } else if (data.type === 'update_status') {
        const devSt = data as unknown as DeviceUpdateStatus;
        setDeviceUpdateStatus(devSt);
        if (devSt.state === 'updating' || devSt.state === 'rebooting') {
          setIsExecutingUpdate(true);
          setUpdateProgressPct(devSt.progress || 0);
          setUpdateMessage(devSt.message || 'The device is applying updates...');
        } else if (devSt.state === 'complete' || devSt.state === 'idle' || devSt.state === 'error') {
          setIsExecutingUpdate(false);
        }
        if (devSt.last_check_ok && devSt.available?.version) {
          setUpdateResult(prev =>
            deviceStatusToUpdateCheckResult(devSt, {
              release_name: prev?.release_name,
              notes: prev?.notes,
              published_at: prev?.published_at,
            })
          );
        }
      }
    });

    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus();
    }, 4000);

    return () => {
      window.clearInterval(interval);
      unsubscribeConn();
      unsubscribeMsgs();
    };
  }, [fetchStatus, fetchWifi, fetchMqtt, fetchAutomationsDiag, showNotice]);

  useEffect(() => {
    if (activeSection === 'overview') fetchAutomationsDiag();
    if (activeSection === 'mqtt') {
      fetchMqtt();
      fetchMonitoredIds();
    }
    if (activeSection === 'wifi') {
      fetchWifi();
      fetchNetworks();
    }
  }, [activeSection, fetchAutomationsDiag, fetchMqtt, fetchMonitoredIds, fetchWifi, fetchNetworks]);

  // Keep status synchronized when GlobalStatusRibbon executes a recovery action
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleExternalStatusChange = () => {
      fetchStatus();
    };
    window.addEventListener('cando:status-changed', handleExternalStatusChange);
    return () => window.removeEventListener('cando:status-changed', handleExternalStatusChange);
  }, [fetchStatus]);

  // Hardware & Engine Controls
  const handleToggleAutomations = async (nextVal?: boolean) => {
    if (!status) return;
    const target = typeof nextVal === 'boolean' ? nextVal : !status.automations_enabled;
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_automations', automations_enabled: target }),
      });
      if (res.ok) {
        fetchStatus();
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
        showNotice(`Automations Engine ${target ? 'ENABLED' : 'MUTED'}`);
      }
    } catch (e: any) {
      showNotice(`Failed to toggle automations: ${e.message}`, 'error');
    }
  };

  const handleToggleSniffer = async (nextVal?: boolean) => {
    if (!status) return;
    const target = typeof nextVal === 'boolean' ? nextVal : !status.sniffer_mode;
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_sniffer', sniffer_mode: target }),
      });
      if (res.ok) {
        fetchStatus();
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
        showNotice(
          target
            ? 'Read-only mode on (all sending blocked)'
            : 'Send and receive on (sending commands allowed)'
        );
      }
    } catch (e: any) {
      showNotice(`Failed to update send mode: ${e.message}`, 'error');
    }
  };

  const handleToggleListenOnly = async (nextVal?: boolean) => {
    if (!status) return;
    const target = typeof nextVal === 'boolean' ? nextVal : !status.hardware_listen_only;
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_hardware_listen_only',
          enabled: target,
        }),
      });
      if (res.ok) {
        fetchStatus();
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
        showNotice(
          target
            ? 'CAN ports set to listen-only (no send)'
            : 'CAN ports set to normal (send and receive)'
        );
      }
    } catch (e: any) {
      showNotice(`Failed to update CAN port mode: ${e.message}`, 'error');
    }
  };

  const handleToggleMitmBridge = async (nextVal?: boolean) => {
    const currentMitm =
      connected && typeof status?.mitm_bridge_enabled === 'boolean'
        ? status.mitm_bridge_enabled
        : Boolean(localPrefs.mitm_bridge_enabled);
    const target = typeof nextVal === 'boolean' ? nextVal : !currentMitm;

    if (target && !isMitmEligible(currentTopology)) {
      showNotice(MITM_MISMATCH_LOCK_REASON, 'error');
      return;
    }

    if (!connected || !status) {
      const nextPrefs = saveUserPreferences({ mitm_bridge_enabled: target });
      setLocalPrefs(nextPrefs);
      onUpdatePreferences?.({ mitm_bridge_enabled: target });
      showNotice(`MITM Bridge ${target ? 'enabled' : 'disabled'} in local configuration`);
      return;
    }

    setWiringSaving(true);
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'toggle_mitm_bridge',
          mitm_bridge_enabled: target,
        }),
      });
      if (res.ok) {
        const nextPrefs = saveUserPreferences({ mitm_bridge_enabled: target });
        setLocalPrefs(nextPrefs);
        if (onUpdatePreferences) {
          onUpdatePreferences({ mitm_bridge_enabled: target });
        }
        fetchStatus();
        showNotice(
          `In-line bridge ${target ? 'on (filters CAN0 <-> CAN1)' : 'off (messages pass)'}`
        );
      } else {
        let errText = 'Could not update the in-line bridge';
        try {
          const errJson = await res.json();
          if (errJson?.error) errText = errJson.error;
        } catch {}
        showNotice(errText, 'error');
      }
    } catch (e: any) {
      showNotice(`Failed to toggle MITM bridge: ${e.message}`, 'error');
    } finally {
      setWiringSaving(false);
    }
  };

  const handleUpdateCanTopology = async (nextTopology: CanTopologyConfig) => {
    const stillEligible = isMitmEligible(nextTopology);
    const nextMitm = stillEligible ? effectiveMitmEnabled : false;
    const patch: Partial<UserPreferences> = {
      can_topology: nextTopology,
      mitm_bridge_enabled: nextMitm,
    };
    const merged = saveUserPreferencesLocalOnly(patch);
    setLocalPrefs(merged);
    onUpdatePreferences?.(patch);

    if (!connected) {
      showNotice('CAN bus wiring updated (preview only)');
      return;
    }

    setWiringSaving(true);
    try {
      const res = await fetch(getApiUrl('/api/preferences'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(merged),
      });
      if (res.ok) {
        fetchStatus();
        showNotice('CAN bus wiring saved to the device');
      } else {
        showNotice('Saved in this browser, but the device rejected the wiring', 'error');
      }
    } catch (e: any) {
      showNotice(`Saved locally; device sync failed: ${e.message}`, 'error');
    } finally {
      setWiringSaving(false);
    }
  };

  // Persist timezone to both /api/preferences and /api/system/time atomically (no debounce race)
  const commitTimezoneToDevice = async (tz: string, includeClockSync: boolean) => {
    const normalizedTz = normalizeTimezoneId(tz) || tz;
    isSavingTimezoneRef.current = true;
    syncDevicePrefsLocally({ timezone: normalizedTz });
    setStatus(prev => (prev ? { ...prev, timezone: normalizedTz } : prev));
    try {
      const { syncedToDevice } = await saveUserPreferencesImmediate(
        { timezone: normalizedTz },
        deviceHost
      );

      let timeResOk = false;
      try {
        const epoch = Math.floor(Date.now() / 1000);
        const res = await fetch(getApiUrl('/api/system/time'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ epoch, timezone: normalizedTz }),
        });
        timeResOk = res.ok;
      } catch {
        timeResOk = false;
      }

      if (timeResOk || syncedToDevice) {
        await fetchStatus();
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
        showNotice(
          includeClockSync
            ? `Device clock & timezone (${getTimezoneLabel(normalizedTz)}) synced`
            : `Device timezone set to ${getTimezoneLabel(normalizedTz)}`,
          'success'
        );
      } else {
        await fetchStatus();
        showNotice('Could not reach device to save timezone', 'error');
      }
    } catch (e: any) {
      await fetchStatus();
      showNotice(`Timezone sync failed: ${e.message}`, 'error');
    } finally {
      isSavingTimezoneRef.current = false;
    }
  };

  const handleChangeTimezone = async (newTz: string) => {
    await commitTimezoneToDevice(newTz, false);
  };

  // System: Sync Time & Timezone directly from Browser
  const handleSyncTime = async () => {
    const browserTz = detectBrowserTimezone();
    await commitTimezoneToDevice(browserTz, true);
  };

  // Wi-Fi Handlers
  const handleScanWifi = async () => {
    setScanning(true);
    try {
      const res = await fetch(getApiUrl('/api/wifi/scan'));
      if (res.ok) {
        const data = await res.json();
        setScanResults(Array.isArray(data) ? data : data?.results || data?.networks || []);
      }
    } catch (e: any) {
      showNotice(`Wi-Fi scan failed: ${e.message}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleAddNetwork = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedSsid = newSsid.trim();
    if (!trimmedSsid) return;
    const validationError = validateWifiCredentials(trimmedSsid, newPassword);
    if (validationError) {
      showNotice(validationError, 'error');
      return;
    }
    try {
      const res = await fetch(getApiUrl('/api/wifi/networks'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ssid: trimmedSsid,
          password: newPassword,
          priority: newPriority,
          connect_now: connectNowOnSave,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNewSsid('');
        setNewPassword('');
        fetchNetworks();
        if (connectNowOnSave && onNetworkSwitchStarted) {
          const baseUrl = resolveDeviceBaseUrl(deviceHost);
          onNetworkSwitchStarted(
            createNetworkSwitchSession({
              source: 'settings',
              targetSsid: trimmedSsid,
              previousSsid: data?.previous_ssid || (wifi?.sta_connected ? wifi.sta_ssid : undefined),
              wasOnSoftAp: detectSoftApConnection(baseUrl, {
                ap_active: data?.ap_active ?? wifi?.ap_active,
                sta_connected: Boolean(data?.previous_ssid || wifi?.sta_connected),
                ap_ip: wifi?.ap_ip,
              }),
              apMode: normalizeApMode(data?.ap_mode || wifi?.ap_mode),
              mdnsHost: resolveMdnsHost(data?.mdns_host, data?.device_id || status?.device_id),
              phase: 'switching',
            })
          );
        } else {
          showNotice(`Saved roaming network '${trimmedSsid}'`);
        }
      } else {
        showNotice(`Failed to save network: ${data?.message || `HTTP ${res.status}`}`, 'error');
      }
    } catch (e: any) {
      showNotice(`Failed to save network: ${e.message}`, 'error');
    }
  };

  const handleConnectNetwork = async (ssid: string) => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/connect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (onNetworkSwitchStarted) {
          const baseUrl = resolveDeviceBaseUrl(deviceHost);
          onNetworkSwitchStarted(
            createNetworkSwitchSession({
              source: 'settings',
              targetSsid: ssid,
              previousSsid: data?.previous_ssid || (wifi?.sta_connected ? wifi.sta_ssid : undefined),
              wasOnSoftAp: detectSoftApConnection(baseUrl, {
                ap_active: data?.ap_active ?? wifi?.ap_active,
                sta_connected: Boolean(data?.previous_ssid || wifi?.sta_connected),
                ap_ip: wifi?.ap_ip,
              }),
              apMode: normalizeApMode(data?.ap_mode || wifi?.ap_mode),
              mdnsHost: resolveMdnsHost(data?.mdns_host, data?.device_id || status?.device_id),
              phase: 'switching',
            })
          );
        } else {
          showNotice(`Switching Wi-Fi to '${ssid}'...`);
        }
      } else {
        showNotice(`Failed to switch to '${ssid}': ${data?.message || `HTTP ${res.status}`}`, 'error');
      }
    } catch (e: any) {
      showNotice(`Failed to switch to '${ssid}': ${e.message}`, 'error');
    }
  };

  const handleDeleteNetwork = async (ssid: string) => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/networks'), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.status === 'ok') {
        setNetworks(prev => (Array.isArray(prev) ? prev.filter(net => net.ssid !== ssid) : []));
        fetchNetworks();
        showNotice(`Removed network '${ssid}'`);
      } else {
        showNotice(
          `Failed to remove network '${ssid}': ${data.message || data.status || 'Not found'}`,
          'error'
        );
      }
    } catch (e: any) {
      showNotice(`Failed to remove network: ${e.message}`, 'error');
    }
  };

  // Manual OTA Upload
  const handleOtaUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otaFile) return;

    setOtaUploading(true);
    setOtaProgress(0);
    setOtaStatus('Uploading firmware file...');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', getApiUrl('/api/ota'));

    xhr.upload.onprogress = event => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        setOtaProgress(percent);
      }
    };

    xhr.onload = () => {
      if (xhr.status === 200) {
        const respText = (xhr.responseText || '').trim();
        if (
          respText.startsWith('<') ||
          respText.toLowerCase().includes('<!doctype') ||
          respText.toLowerCase().includes('<html')
        ) {
          setOtaStatus(
            'Update failed. The device sent a web page instead of an update. Use a USB cable to load the firmware.'
          );
          showNotice('Update upload failed. The device sent a web page.', 'error');
          setOtaUploading(false);
          return;
        }
        setOtaProgress(100);
        setOtaStatus('Firmware saved. The device is restarting...');
        showNotice('Firmware saved. The device restarts in 5 seconds.', 'success');
        setOtaFile(null);
        setRebootModalInfo({
          title: 'Firmware uploaded',
          message:
            'The update file is saved. The device is restarting now...',
        });
        setIsRebootModalOpen(true);
      } else {
        setOtaStatus(`Update failed: ${xhr.responseText || xhr.statusText}`);
        showNotice('Update upload failed', 'error');
      }
      setOtaUploading(false);
    };

    xhr.onerror = () => {
      setOtaStatus('Network error during upload');
      setOtaUploading(false);
      showNotice('Network error during OTA upload', 'error');
    };

    xhr.send(otaFile);
  };

  // Deploy / Pull Automations wrappers
  const handleDeploy = async () => {
    if (!onSyncAutomationsToDevice) return;
    setIsDeployingRules(true);
    try {
      await onSyncAutomationsToDevice();
      showNotice('Automations saved to the device.');
      fetchAutomationsDiag();
    } catch {
      // Alert handled upstream
    } finally {
      setIsDeployingRules(false);
    }
  };

  const handlePull = async () => {
    if (!onPullAutomationsFromDevice) return;
    setIsPullingRules(true);
    try {
      await onPullAutomationsFromDevice();
      showNotice('Automations loaded from the device into the editor.');
    } catch {
      // Alert handled upstream
    } finally {
      setIsPullingRules(false);
    }
  };

  const deviceMacSuffix = status?.device_id?.match(/([0-9a-fA-F]{4})$/)?.[1]?.toUpperCase();

  return (
    <div className="space-y-4 sm:space-y-5 max-w-7xl mx-auto min-w-0 w-full">
      {/* Slim Always-Visible Device Status Strip */}
      <DeviceStatusStrip
        deviceMacSuffix={deviceMacSuffix}
        connected={connected}
        wsConnected={wsConnected}
        lastPingMs={lastPingMs}
        status={status}
        powerGate={powerGate}
        timezone={localPrefs.timezone}
        deviceHost={deviceHost}
        currentWsUrl={currentWsUrl}
        presetEndpoints={PRESET_ENDPOINTS}
        onChangeDeviceHost={handleChangeDeviceHost}
        onReconnect={() => {
          connectWs();
          fetchStatus();
          fetchWifi();
        }}
        onSyncTime={handleSyncTime}
        onDownloadLogs={handleDownloadLogs}
        onManualReboot={() => setIsRebootConfirmOpen(true)}
      />

      {/* Global Action Feedback Alert */}
      {actionNotice && (
        <Alert
          status={
            actionNotice.type === 'success'
              ? 'success'
              : actionNotice.type === 'error'
              ? 'danger'
              : 'accent'
          }
          className="items-center p-3 rounded-xl border gap-3"
        >
          <Alert.Indicator className="shrink-0" />
          <Alert.Content className="min-w-0">
            <Alert.Description className="text-xs font-semibold text-foreground">
              {actionNotice.message}
            </Alert.Description>
          </Alert.Content>
          <CloseButton
            aria-label="Dismiss notification"
            onPress={() => setActionNotice(null)}
            className="shrink-0"
          />
        </Alert>
      )}

      {/* Main Settings Workspace: Left Sidebar + Focused View */}
      <div className="flex flex-col lg:flex-row gap-4 lg:gap-8 items-stretch lg:items-start min-w-0 w-full">
        <SettingsSidebar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          indicators={{
            mqttEnabled: mqttConfig.enabled,
            mqttConnected: mqttConfig.connected,
            hasUpdate: Boolean(updateResult?.has_update),
            isPowerGated: powerGate.is12vGated,
          }}
        />

        <main className="flex-1 min-w-0 w-full">
          {activeSection === 'overview' && (
            <OverviewDiagnosticsView
              connected={connected}
              status={status}
              wifi={wifi}
              automations={automations}
              automationRules={automationRules}
              automationsLoading={automationsLoading}
              channelSummary={channelSummary}
              mitmEligible={mitmEligible}
              effectiveMitmEnabled={effectiveMitmEnabled}
              wiringSaving={wiringSaving}
              isDeployingRules={isDeployingRules}
              isPullingRules={isPullingRules}
              onToggleAutomations={handleToggleAutomations}
              onToggleListenOnly={handleToggleListenOnly}
              onToggleSniffer={handleToggleSniffer}
              onToggleMitmBridge={handleToggleMitmBridge}
              onDeploy={onSyncAutomationsToDevice ? handleDeploy : undefined}
              onPull={onPullAutomationsFromDevice ? handlePull : undefined}
              onRefreshDiagnostics={fetchAutomationsDiag}
              onNavigateToAutomations={onNavigateToAutomations}
            />
          )}

          {activeSection === 'vehicle' && (
            <VehicleWiringView
              catalog={catalog}
              status={status}
              localPrefs={localPrefs}
              activeVehicle={activeVehicle}
              selectedVehicleMake={selectedVehicleMake}
              selectedVehicleModel={selectedVehicleModel}
              availableVehicleMakes={availableVehicleMakes}
              availableVehicleModels={availableVehicleModels}
              availableVehicleTrims={availableVehicleTrims}
              currentTopology={currentTopology}
              effectiveMitmEnabled={effectiveMitmEnabled}
              wiringSaving={wiringSaving}
              repoConfig={repoConfig}
              getApiUrl={getApiUrl}
              onSavePreferences={handleSavePreferences}
              onUpdateCanTopology={handleUpdateCanTopology}
              onToggleMitmBridge={handleToggleMitmBridge}
              onOpenContributeForTrim={onOpenContributeForTrim}
            />
          )}

          {activeSection === 'power' && (
            <PowerTimeView
              status={status}
              localPrefs={localPrefs}
              powerGate={powerGate}
              onSavePreferences={handleSavePreferences}
              onChangeTimezone={handleChangeTimezone}
              onSyncTime={handleSyncTime}
            />
          )}

          {activeSection === 'wifi' && (
            <WifiSettingsView
              wifi={wifi}
              networks={networks}
              scanResults={scanResults}
              scanning={scanning}
              newSsid={newSsid}
              newPassword={newPassword}
              newPriority={newPriority}
              connectNowOnSave={connectNowOnSave}
              onChangeNewSsid={setNewSsid}
              onChangeNewPassword={setNewPassword}
              onChangeNewPriority={setNewPriority}
              onChangeConnectNowOnSave={setConnectNowOnSave}
              onAddNetwork={handleAddNetwork}
              onConnectNetwork={handleConnectNetwork}
              onDeleteNetwork={handleDeleteNetwork}
              onScanWifi={handleScanWifi}
            />
          )}

          {activeSection === 'mqtt' && (
            <MqttSettingsView
              catalog={catalog}
              mqttConfig={mqttConfig}
              mqttLoading={mqttLoading}
              mqttSaving={mqttSaving}
              mqttPasswordInput={mqttPasswordInput}
              mqttSaveStatus={mqttSaveStatus}
              monitoredIds={monitoredIds}
              activeBusIds={activeBusIds}
              isCustomizedMonitored={isCustomizedMonitored}
              monitoredLoading={monitoredLoading}
              onChangeMqttConfig={setMqttConfig}
              onChangeMqttPasswordInput={setMqttPasswordInput}
              onSaveMqtt={handleSaveMqtt}
              onRefreshMqtt={fetchMqtt}
              onSaveMonitoredIds={handleSaveMonitoredIds}
              onResetMonitoredIds={handleResetMonitoredIds}
              onRefreshMonitoredIds={fetchMonitoredIds}
            />
          )}

          {activeSection === 'companion' && (
            <CompanionAppView deviceHost={deviceHost} />
          )}

          {activeSection === 'bluetooth' && (
            <div className="space-y-6">
              <div className="pb-4 border-b border-separator">
                <h2 className="text-lg font-semibold text-foreground tracking-tight">
                  Bluetooth
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Pair Bluetooth media remotes, configure button combos, and manage proximity beacons
                </p>
              </div>

              <BluetoothManager
                deviceHost={deviceHost}
                onSelectTriggerForAutomation={trigger => {
                  if (onCreateAutomationWithTrigger) {
                    onCreateAutomationWithTrigger(trigger);
                  } else if (onNavigateToAutomations) {
                    onNavigateToAutomations();
                  }
                }}
              />
            </div>
          )}

          {activeSection === 'updates' && (
            <SoftwareUpdatesView
              status={status}
              catalog={catalog}
              localPrefs={localPrefs}
              isDevkitDevice={isDevkitDevice}
              channelSummary={channelSummary}
              updateResult={updateResult}
              deviceUpdateStatus={deviceUpdateStatus}
              isCheckingUpdate={isCheckingUpdate}
              isExecutingUpdate={isExecutingUpdate}
              updateProgressPct={updateProgressPct}
              updateMessage={updateMessage}
              otaFile={otaFile}
              otaUploading={otaUploading}
              otaProgress={otaProgress}
              otaStatus={otaStatus}
              onCheckForUpdates={handleCheckForUpdates}
              onInstallCloudUpdates={handleInstallCloudUpdates}
              onForceResyncCurrent={() => {
                if (!updateResult) return;
                setForceResyncRequested(true);
                setUpdateResult({
                  ...updateResult,
                  has_update: true,
                  is_rebuild: true,
                  components: {
                    frontend: true,
                    catalog: true,
                    firmware: !!updateResult.assets.firmware_url,
                  },
                });
              }}
              onSavePreferences={handleSavePreferences}
              onSelectOtaFile={setOtaFile}
              onSubmitOtaUpload={handleOtaUpload}
            />
          )}

          {activeSection === 'security' && (
            <BackupSecurityView
              status={status}
              connected={connected}
              getApiUrl={getApiUrl}
              localPrefs={localPrefs}
              automationRules={automationRules}
              onUpdatePreferences={updated => {
                const next = connected
                  ? saveUserPreferences(updated, deviceHost, syncedToDevice => {
                      if (!syncedToDevice) {
                        showNotice(
                          'Saved locally, but failed to save preferences to the device',
                          'error'
                        );
                      }
                    })
                  : saveUserPreferencesLocalOnly(updated);
                setLocalPrefs(next);
                if (onSyncPreferencesFromDevice) {
                  onSyncPreferencesFromDevice(updated);
                } else if (onUpdatePreferences) {
                  onUpdatePreferences(updated);
                }
              }}
              onPullAutomationsFromDevice={onPullAutomationsFromDevice}
              onRefreshDevice={async () => {
                await Promise.all([fetchStatus(), fetchWifi(), fetchMqtt()]);
              }}
              onTriggerReboot={(title, message) => {
                setRebootModalInfo({ title, message });
                setIsRebootModalOpen(true);
              }}
              onManualReboot={() => setIsRebootConfirmOpen(true)}
              onDownloadLogs={handleDownloadLogs}
              onRerunOnboarding={onRerunOnboarding}
              showNotice={showNotice}
            />
          )}
        </main>
      </div>

      {/* Confirm Manual Reboot Modal */}
      <Modal isOpen={isRebootConfirmOpen} onOpenChange={setIsRebootConfirmOpen}>
        <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-md">
          <ModalContainer placement="center" className="p-4">
            <ModalDialog className="w-full max-w-sm rounded-2xl bg-overlay text-overlay-foreground border border-border shadow-overlay overflow-hidden">
              <ModalHeader className="p-5 pb-3 border-b border-separator">
                <ModalHeading className="text-base font-bold text-foreground flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-warning" />
                  <span>Restart CAN Do?</span>
                </ModalHeading>
              </ModalHeader>
              <ModalBody className="p-5 text-xs text-muted leading-relaxed">
                This restarts the device. Wi-Fi, remote access, and live data will pause for a moment.
              </ModalBody>
              <ModalFooter className="p-4 pt-3 border-t border-separator flex items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => setIsRebootConfirmOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onPress={executeManualReboot}
                  className="bg-warning text-warning-foreground font-semibold"
                >
                  Restart now
                </Button>
              </ModalFooter>
            </ModalDialog>
          </ModalContainer>
        </ModalBackdrop>
      </Modal>

      {/* Rebooting Progress Modal */}
      <DeviceRebootModal
        isOpen={isRebootModalOpen}
        deviceHost={deviceHost}
        version={updateResult?.version}
        customTitle={rebootModalInfo.title}
        customMessage={rebootModalInfo.message}
        onClose={() => setIsRebootModalOpen(false)}
        onReconnected={() => {
          fetchStatus();
          handleCheckForUpdates();
        }}
      />
    </div>
  );
};

export default DeviceDashboard;
