import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Tabs, Switch, Button, ButtonGroup, Chip, Card, Alert, CloseButton, ProgressBar, Spinner, Slider } from '@heroui/react';
import { isRunningOnDevice, getDefaultDeviceHost, resolveDeviceBaseUrl } from '../utils/hostUtils';
import { deviceWs, DeviceWsMessage } from '../services/deviceWs';
import { DraftNumberInput } from './DraftNumberInput';
import {
  Cpu,
  Wifi,
  Radio,
  Activity,
  RefreshCw,
  Play,
  Pause,
  Trash2,
  Upload,
  Download,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Sliders,
  Layers,
  Search,
  ArrowDownToLine,
  ArrowUpFromLine,
  Shield,
  ShieldAlert,
  Server,
  Zap,
  Globe,
  Settings2,
  Copy,
  Check,
  Plus,
  ExternalLink,
  Car,
  Clock,
  HardDrive,
  Filter,
  FileCode,
  Signal,
  SignalHigh,
  SignalMedium,
  SignalLow,
  SignalZero,
  Lock,
  Unlock,
  Info,
  Bluetooth,
  Sparkles,
  Bell,
  Battery,
  BatteryWarning,
  Moon,
  RotateCcw,
  Cable
} from 'lucide-react';
import { Catalog, Command, GitHubRepoConfig, Vehicle } from '../types/catalog';
import { AutomationRule, AutomationTrigger } from '../types/automation';
import {
  UserPreferences,
  getUserPreferences,
  saveUserPreferences,
  DEFAULT_USER_PREFERENCES,
  UpdatePolicy,
  CanTopologyConfig,
  FeatureOverridesConfig,
  normalizeCanTopology,
} from '../types/settings';
import { checkForUpdates, executeUpdateSequence, UpdateCheckResult, UpdateStage } from '../services/updateService';
import { MdiIcon } from './MdiIcon';
import { BluetoothManager } from './BluetoothManager';
import { DeviceRebootModal } from './DeviceRebootModal';
import { MonitoredCanIdSelector } from './MonitoredCanIdSelector';
import { CanBusWiringSection } from './CanBusWiringSection';
import { VehicleFeatureOverridesSection } from './VehicleFeatureOverridesSection';
import { DeviceSecurityBackupSection } from './DeviceSecurityBackupSection';
import { STANDARD_TIMEZONES, detectBrowserTimezone, getTimezoneLabel } from '../utils/timezone';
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
  focusSection?: 'wiring' | 'power' | 'vehicle' | null;
  onClearFocusSection?: () => void;
}

const PRESET_ENDPOINTS = [
  { label: 'Auto (Current Host)', value: 'auto' },
  { label: 'CAN Do SoftAP (192.168.4.1)', value: 'http://192.168.4.1' }
];

export const DeviceDashboard: React.FC<DeviceDashboardProps> = ({
  catalog,
  automationRules = [],
  preferences,
  onUpdatePreferences,
  onRerunOnboarding,
  onSyncAutomationsToDevice,
  onPullAutomationsFromDevice,
  onNavigateToCatalog,
  onNavigateToAutomations,
  onCreateCommandFromCanId,
  onCreateAutomationFromFrame,
  onCreateAutomationWithTrigger,
  repoConfig,
  onOpenContributeForTrim,
  focusSection,
  onClearFocusSection
}) => {
  // Device endpoint config (persisted in localStorage)
  const [deviceHost, setDeviceHost] = useState<string>(() => {
    // When the frontend is served directly from the device, always use 'auto' so
    // it resolves to window.location.origin — the current STA or AP IP the page
    // was loaded from. This prevents stale IPs saved from a previous network from
    // breaking the connection when the device gets a new DHCP address.
    if (isRunningOnDevice()) {
      try {
        localStorage.setItem('cando_device_host', 'auto');
      } catch {}
      return 'auto';
    }
    const saved = localStorage.getItem('cando_device_host');
    if (saved && saved !== 'http://192.168.107.50' && saved !== '192.168.107.50') {
      return saved;
    }
    return getDefaultDeviceHost();
  });

  const getApiUrl = useCallback((endpoint: string) => {
    const base = resolveDeviceBaseUrl(deviceHost);
    return `${base}${endpoint}`;
  }, [deviceHost]);

  // Connection & Telemetry state
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [restConnected, setRestConnected] = useState<boolean>(false);
  const connected = wsConnected || restConnected;
  const [lastPingMs, setLastPingMs] = useState<number | null>(null);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [wifi, setWifi] = useState<WifiStatus | null>(null);

  // Active tab state persisted in localStorage
  const [activeTab, setActiveTab] = useState<'automations' | 'mqtt' | 'wifi' | 'bluetooth' | 'ota'>(() => {
    try {
      const saved = localStorage.getItem('cando_device_active_tab');
      if (saved && ['automations', 'mqtt', 'wifi', 'bluetooth', 'ota'].includes(saved)) {
        return saved as 'automations' | 'mqtt' | 'wifi' | 'bluetooth' | 'ota';
      }
    } catch {}
    return 'automations';
  });
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  useEffect(() => {
    try {
      localStorage.setItem('cando_device_active_tab', activeTab);
    } catch {}
  }, [activeTab]);

  // Reboot Popup State
  const [isRebootModalOpen, setIsRebootModalOpen] = useState<boolean>(false);
  const [rebootModalInfo, setRebootModalInfo] = useState<{ title?: string; message?: string }>({});

  // Automations diag state
  const [automations, setAutomations] = useState<AutomationDiag[]>([]);
  const [automationsLoading, setAutomationsLoading] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [isDeployingRules, setIsDeployingRules] = useState<boolean>(false);
  const [isPullingRules, setIsPullingRules] = useState<boolean>(false);

  // MQTT state
  const [mqttConfig, setMqttConfig] = useState<MqttConfig>({
    enabled: true,
    broker_url: 'mqtt://homeassistant.local:1883',
    username: '',
    has_password: false,
    connected: false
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
  const [newCanIdInput, setNewCanIdInput] = useState<string>('');

  // Wi-Fi manager state
  const [networks, setNetworks] = useState<KnownNetwork[]>([]);
  const [scanResults, setScanResults] = useState<WifiScanResult[]>([]);
  const [scanning, setScanning] = useState<boolean>(false);
  const [newSsid, setNewSsid] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [newPriority, setNewPriority] = useState<number>(50);

  // Background log buffer for Download .txt functionality
  const [logs, setLogs] = useState<string[]>([]);

  // OTA & Cloud Update state
  const [otaFile, setOtaFile] = useState<File | null>(null);
  const [otaUploading, setOtaUploading] = useState<boolean>(false);
  const [otaProgress, setOtaProgress] = useState<number>(0);
  const [otaStatus, setOtaStatus] = useState<string>('');

  // Staged Cloud Update state
  const [localPrefs, setLocalPrefs] = useState<UserPreferences>(() => preferences || getUserPreferences());
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [isExecutingUpdate, setIsExecutingUpdate] = useState<boolean>(false);
  const [updateStage, setUpdateStage] = useState<UpdateStage>('idle');
  const [updateProgressPct, setUpdateProgressPct] = useState<number>(0);
  const [updateMessage, setUpdateMessage] = useState<string>('');

  const isS3Device = Boolean(
    status?.target === 'esp32s3' ||
    (status?.device && (status.device.toLowerCase().includes('esp32s3') || status.device.toLowerCase().includes('esp32-s3') || status.device.toLowerCase().includes('dual can')))
  );

  useEffect(() => {
    if (preferences) {
      setLocalPrefs(preferences);
    }
  }, [preferences]);

  const [wiringSaving, setWiringSaving] = useState<boolean>(false);

  // Jump straight to CAN Bus Wiring card when navigated from a dimmed TX control or automation warning
  useEffect(() => {
    if (focusSection) {
      setActiveTab('ota');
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
    }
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
    () => evaluatePowerGateStatus(status, localPrefs.min_12v_gate_voltage ?? 12.2),
    [status, localPrefs.min_12v_gate_voltage]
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

  const handleCheckForUpdates = async () => {
    setIsCheckingUpdate(true);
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
      const currentFront = (typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ !== 'unknown') ? __APP_VERSION__ : (liveStatus?.can_do_version || catalog?.can_do_version || '');
      const currentFw = liveStatus?.can_do_version || '';
      const currentCat = catalog?.can_do_version || currentFront;
      const devName = (liveStatus?.device || '').toLowerCase();
      const targetDev = (liveStatus?.target === 'esp32s3-devkit' || devName.includes('devkit'))
        ? 'esp32s3-devkit'
        : 'esp32s3';
      const res = await checkForUpdates(currentCat, currentFw, currentFront, targetDev);
      setUpdateResult(res);
      if (res.has_update) {
        showNotice(`Update available: ${res.release_name || res.version}`);
      } else {
        showNotice(`All components are up to date (${currentFw || currentFront || 'Current'})`);
      }
    } catch (e: any) {
      showNotice(`Failed to check updates: ${e.message || e}`, 'error');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  // Automatically check updates once when entering the Updates tab
  useEffect(() => {
    if (activeTab === 'ota' && !updateResult && !isCheckingUpdate) {
      handleCheckForUpdates();
    }
  }, [activeTab]);

  const handleInstallCloudUpdates = async () => {
    if (!updateResult) {
      showNotice('No update metadata loaded. Please click "Check for Updates" first.', 'info');
      return;
    }
    setIsExecutingUpdate(true);
    setUpdateProgressPct(10);
    setUpdateStage('checking');
    setUpdateMessage('Initiating update sequence...');

    try {
      const effectiveComponents = {
        ...localPrefs.update_components,
        firmware: localPrefs.update_components.firmware || Boolean(updateResult.components.firmware),
      };
      const installTarget =
        status?.target === 'esp32s3-devkit' || (status?.device || '').toLowerCase().includes('devkit')
          ? 'esp32s3-devkit'
          : 'esp32s3';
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
              title: 'Updates Applied! Device Rebooting',
              message: 'Web front-end, catalog, and firmware updates have been installed to flash memory. Hardware is rebooting into the new image...'
            });
            setIsRebootModalOpen(true);
          }
        },
        installTarget
      );
      setUpdateStage('complete');
      setUpdateProgressPct(100);
      setUpdateMessage('Updates completed successfully! Rebooting device...');
      showNotice('Updates applied successfully! Device is restarting...', 'success');
      // Trigger the reboot popup to guide the user through reconnection
      setRebootModalInfo({
        title: 'Updates Applied! Device Rebooting',
        message: 'All selected updates have been committed to flash memory. Hardware is restarting and reconnecting...'
      });
      setIsRebootModalOpen(true);
      fetchStatus();
      handleCheckForUpdates();
    } catch (e: any) {
      setUpdateStage('error');
      setUpdateMessage(`Update failed: ${e.message || e}`);
      showNotice(`Update error: ${e.message || e}`, 'error');
      await new Promise((r) => setTimeout(r, 4000));
    } finally {
      setIsExecutingUpdate(false);
    }
  };

  const handleManualReboot = async () => {
    if (!window.confirm('Are you sure you want to restart the CAN Do hardware processor?')) return;
    setRebootModalInfo({
      title: 'Manual Reboot Initiated',
      message: 'Reboot command sent to processor. Waiting for system re-initialization and Wi-Fi handshake...'
    });
    setIsRebootModalOpen(true);
    try {
      await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reboot: true }),
      });
    } catch (e: any) {
      console.warn('Reboot request sent (network disconnect expected as device powers cycles):', e);
    }
  };

  const handleSavePreferences = (updated: Partial<UserPreferences>) => {
    const next = saveUserPreferences(updated);
    setLocalPrefs(next);
    if (onUpdatePreferences) {
      onUpdatePreferences(updated);
    }
    showNotice('Update preferences saved');
  };

  // Notice helper
  const showNotice = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setActionNotice({ message, type });
    setTimeout(() => setActionNotice(null), 4500);
  };

  // Helper: Normalize Hex ID
  const normalizeHexId = (raw: string): string => {
    if (!raw) return '';
    const clean = raw.trim().toLowerCase().replace(/^0x/, '');
    return `0x${clean.toUpperCase()}`;
  };



  // Resolve active WebSocket endpoint
  const currentWsUrl = useMemo(() => deviceWs.getWsUrl(), [deviceHost]);

  // Connect WebSocket via singleton service
  const connectWs = useCallback(() => {
    deviceWs.reconnect();
  }, []);

  // REST: Fetch system status & measure ping
  const fetchStatus = async () => {
    const start = performance.now();
    try {
      const res = await fetch(getApiUrl('/api/system/status'), { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
        setRestConnected(true);
        setLastPingMs(Math.round(performance.now() - start));
      } else {
        setRestConnected(false);
      }
    } catch {
      setRestConnected(false);
      setLastPingMs(null);
    }
  };

  // REST: Fetch Wi-Fi status
  const fetchWifi = async () => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/status'));
      if (res.ok) {
        const data = await res.json();
        setWifi(data);
      }
    } catch {}
  };

  // REST: Fetch known networks
  const fetchNetworks = async () => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/networks'));
      if (res.ok) {
        const data = await res.json();
        setNetworks(Array.isArray(data) ? data : (data?.networks || []));
      }
    } catch {
      setNetworks([]);
    }
  };

  // REST: Fetch automation diagnostics
  const fetchAutomationsDiag = async () => {
    setAutomationsLoading(true);
    try {
      const res = await fetch(getApiUrl('/api/automations/diagnostics'));
      if (res.ok) {
        const data = await res.json();
        const rulesList = Array.isArray(data) ? data : (data?.rules || []);
        setAutomations(rulesList);
      }
    } catch {
      setAutomations([]);
    } finally {
      setAutomationsLoading(false);
    }
  };

  // REST: Fetch MQTT config & connection status
  const fetchMqtt = async () => {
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
          connected: !!data.connected
        });
      }
    } catch {
      // keep current state
    } finally {
      setMqttLoading(false);
    }
  };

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
        username: mqttConfig.username.trim()
      };
      if (mqttPasswordInput) {
        payload.password = mqttPasswordInput;
      } else if (mqttConfig.has_password) {
        payload.keep_password = true;
      }

      const res = await fetch(getApiUrl('/api/mqtt'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        setMqttPasswordInput('');
        setMqttSaveStatus('Saved successfully');
        showNotice('MQTT / Home Assistant settings saved', 'success');
        setTimeout(() => {
          fetchMqtt();
          setMqttSaveStatus('');
        }, 1500);
      } else {
        setMqttSaveStatus('Failed to save');
        showNotice('Failed to save MQTT settings', 'error');
      }
    } catch (err: any) {
      setMqttSaveStatus(`Error: ${err.message}`);
      showNotice(`Failed to save MQTT: ${err.message}`, 'error');
    } finally {
      setMqttSaving(false);
    }
  };

  // REST: Fetch Monitored & Active CAN IDs
  const fetchMonitoredIds = async () => {
    setMonitoredLoading(true);
    try {
      const [monRes, actRes] = await Promise.all([
        fetch(getApiUrl('/api/can/monitored_ids')),
        fetch(getApiUrl('/api/can/active_ids'))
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
  };

  const handleSaveMonitoredIds = async (idsToSave: string[]) => {
    try {
      const res = await fetch(getApiUrl('/api/can/monitored_ids'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monitored_ids: idsToSave })
      });
      if (res.ok) {
        showNotice(`Persisted ${idsToSave.length} monitored CAN IDs`);
        fetchMonitoredIds();
      } else {
        showNotice('Failed to persist monitored CAN IDs', 'error');
      }
    } catch (e: any) {
      showNotice(`Error: ${e.message}`, 'error');
    }
  };

  const handleResetMonitoredIds = async () => {
    try {
      const res = await fetch(getApiUrl('/api/can/monitored_ids/reset'), { method: 'POST' });
      if (res.ok) {
        showNotice('Reset monitored CAN IDs to catalog defaults');
        fetchMonitoredIds();
      }
    } catch (e: any) {
      showNotice(`Error: ${e.message}`, 'error');
    }
  };

  useEffect(() => {
    fetchStatus();
    fetchWifi();

    const unsubscribeConn = deviceWs.onConnectionChange((conn) => {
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
          setLogs((prev) => [...prev.slice(-150), formatted]);
        }
      } else if (data.type === 'automation_fired') {
        showNotice(`Rule Fired: ${data.name || data.id || 'Automation'}`, 'info');
        fetchAutomationsDiag();
      } else if (data.type === 'state' && data.entity === 'system_time') {
        setStatus((prev) => prev ? { ...prev, time_synced: true, system_time: String(data.state) } : prev);
      }
    });

    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus();
    }, 4000);

    return () => {
      clearInterval(interval);
      unsubscribeConn();
      unsubscribeMsgs();
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'automations') fetchAutomationsDiag();
    if (activeTab === 'mqtt') {
      fetchMqtt();
      fetchMonitoredIds();
    }
    if (activeTab === 'wifi') {
      fetchWifi();
      fetchNetworks();
    }
  }, [activeTab]);

  // Keep status synchronized when GlobalStatusRibbon executes a recovery action
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleExternalStatusChange = () => {
      fetchStatus();
    };
    window.addEventListener('cando:status-changed', handleExternalStatusChange);
    return () => window.removeEventListener('cando:status-changed', handleExternalStatusChange);
  }, [fetchStatus]);

  // Controls: Master Automations Toggle
  const handleToggleAutomations = async (nextVal?: boolean) => {
    if (!status) return;
    const target = typeof nextVal === 'boolean' ? nextVal : !status.automations_enabled;
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_automations', automations_enabled: target })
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

  // Controls: Sniffer Mode Toggle
  const handleToggleSniffer = async (nextVal?: boolean) => {
    if (!status) return;
    const target = typeof nextVal === 'boolean' ? nextVal : !status.sniffer_mode;
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_sniffer', sniffer_mode: target })
      });
      if (res.ok) {
        fetchStatus();
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
        showNotice(`Passive Sniffer ${target ? 'ACTIVATED (All Tx Blocked)' : 'DEACTIVATED (Tx Enabled)'}`);
      }
    } catch (e: any) {
      showNotice(`Failed to toggle sniffer: ${e.message}`, 'error');
    }
  };

  // Controls: Hardware Listen Only
  const handleToggleListenOnly = async (nextVal?: boolean) => {
    if (!status) return;
    const target = typeof nextVal === 'boolean' ? nextVal : !status.hardware_listen_only;
    try {
      const res = await fetch(getApiUrl('/api/system/control'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_hardware_listen_only',
          enabled: target
        })
      });
      if (res.ok) {
        fetchStatus();
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
        showNotice(`Hardware Listen-Only Mode ${target ? 'ENABLED (Zero PHY ACKs)' : 'DISABLED'}`);
      }
    } catch (e: any) {
      showNotice(`Failed to toggle listen-only: ${e.message}`, 'error');
    }
  };

  // Controls: Dual-CAN MITM Bridge Toggle
  const handleToggleMitmBridge = async (nextVal?: boolean) => {
    const currentMitm = connected && typeof status?.mitm_bridge_enabled === 'boolean'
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
          mitm_bridge_enabled: target
        })
      });
      if (res.ok) {
        const nextPrefs = saveUserPreferences({ mitm_bridge_enabled: target });
        setLocalPrefs(nextPrefs);
        if (onUpdatePreferences) {
          onUpdatePreferences({ mitm_bridge_enabled: target });
        }
        fetchStatus();
        showNotice(`Dual-CAN MITM Bridge ${target ? 'ENABLED (CAN0 <-> CAN1 Filtering)' : 'DISABLED (Transparent)'}`);
      } else {
        let errText = 'Failed to update MITM bridge state';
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

  // Topology: Save CAN 0 / CAN 1 wiring & sync to ESP32
  const handleUpdateCanTopology = async (nextTopology: CanTopologyConfig) => {
    const stillEligible = isMitmEligible(nextTopology);
    const nextMitm = stillEligible ? Boolean(localPrefs.mitm_bridge_enabled) : false;
    const patch: Partial<UserPreferences> = {
      can_topology: nextTopology,
      mitm_bridge_enabled: nextMitm,
    };
    const merged = saveUserPreferences(patch);
    setLocalPrefs(merged);
    onUpdatePreferences?.(patch);

    if (!connected) {
      showNotice('CAN bus wiring updated (offline preview)');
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
        showNotice('CAN bus wiring saved to ESP32');
      } else {
        showNotice('Saved locally; ESP32 rejected topology update', 'error');
      }
    } catch (e: any) {
      showNotice(`Saved locally; device sync failed: ${e.message}`, 'error');
    } finally {
      setWiringSaving(false);
    }
  };

  // System: Sync Time & Timezone from Browser
  const handleSyncTime = async () => {
    try {
      const epoch = Math.floor(Date.now() / 1000);
      const tz = localPrefs.timezone || detectBrowserTimezone();
      const res = await fetch(getApiUrl('/api/system/time'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ epoch, timezone: tz })
      });
      if (res.ok) {
        showNotice(`Device clock & timezone (${getTimezoneLabel(tz)}) synced`, 'success');
        fetchStatus();
      } else {
        showNotice('NTP is managed on device (update firmware for browser sync push)', 'info');
      }
    } catch (e: any) {
      showNotice(`Sync request failed: ${e.message}`, 'error');
    }
  };

  // Wi-Fi: Scan
  const handleScanWifi = async () => {
    setScanning(true);
    try {
      const res = await fetch(getApiUrl('/api/wifi/scan'));
      if (res.ok) {
        const data = await res.json();
        setScanResults(Array.isArray(data) ? data : (data?.results || data?.networks || []));
      }
    } catch (e: any) {
      showNotice(`Wi-Fi scan failed: ${e.message}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  // Wi-Fi: Add Network
  const handleAddNetwork = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSsid.trim()) return;
    try {
      const res = await fetch(getApiUrl('/api/wifi/networks'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ssid: newSsid.trim(),
          password: newPassword,
          priority: newPriority
        })
      });
      if (res.ok) {
        setNewSsid('');
        setNewPassword('');
        fetchNetworks();
        showNotice(`Saved roaming network '${newSsid}'`);
      }
    } catch (e: any) {
      showNotice(`Failed to save network: ${e.message}`, 'error');
    }
  };

  // Wi-Fi: Delete Network
  const handleDeleteNetwork = async (ssid: string) => {
    try {
      const res = await fetch(getApiUrl('/api/wifi/networks'), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.status === 'ok') {
        setNetworks((prev) => (Array.isArray(prev) ? prev.filter((net) => net.ssid !== ssid) : []));
        fetchNetworks();
        showNotice(`Removed network '${ssid}'`);
      } else {
        showNotice(`Failed to remove network '${ssid}': ${data.message || data.status || 'Not found'}`, 'error');
      }
    } catch (e: any) {
      showNotice(`Failed to remove network: ${e.message}`, 'error');
    }
  };

  // OTA Upload
  const handleOtaUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otaFile) return;

    setOtaUploading(true);
    setOtaProgress(0);
    setOtaStatus('Uploading firmware binary...');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', getApiUrl('/api/ota'));

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        setOtaProgress(percent);
      }
    };

    xhr.onload = () => {
      if (xhr.status === 200) {
        const respText = (xhr.responseText || '').trim();
        if (respText.startsWith('<') || respText.toLowerCase().includes('<!doctype') || respText.toLowerCase().includes('<html')) {
          setOtaStatus('Update failed: Device served web page instead of OTA handler. Flash firmware via USB to enable OTA.');
          showNotice('OTA upload failed: Device returned web page', 'error');
          setOtaUploading(false);
          return;
        }
        setOtaProgress(100);
        setOtaStatus('Firmware flashed successfully! Device is rebooting into the new image...');
        showNotice('Firmware flashed! Device rebooting in 5 seconds.', 'success');
        setOtaFile(null);
        setRebootModalInfo({
          title: 'Firmware Uploaded Successfully',
          message: 'The binary image was written to the OTA partition. Hardware is restarting into the new image...'
        });
        setIsRebootModalOpen(true);
      } else {
        setOtaStatus(`Update failed: ${xhr.responseText || xhr.statusText}`);
        showNotice('OTA upload failed', 'error');
      }
      setOtaUploading(false);
    };

    xhr.onerror = () => {
      setOtaStatus('Network error during OTA upload');
      setOtaUploading(false);
      showNotice('Network error during OTA upload', 'error');
    };

    xhr.send(otaFile);
  };

  // Deploy handler wrapper
  const handleDeploy = async () => {
    if (!onSyncAutomationsToDevice) return;
    setIsDeployingRules(true);
    try {
      await onSyncAutomationsToDevice();
      showNotice('Successfully deployed active automations to device storage');
      fetchAutomationsDiag();
    } catch {
      // Alert handled upstream
    } finally {
      setIsDeployingRules(false);
    }
  };

  // Pull handler wrapper
  const handlePull = async () => {
    if (!onPullAutomationsFromDevice) return;
    setIsPullingRules(true);
    try {
      await onPullAutomationsFromDevice();
      showNotice('Successfully loaded device automations into editor');
    } catch {
      // Alert handled upstream
    } finally {
      setIsPullingRules(false);
    }
  };



  // Format uptime
  const formatUptime = (sec?: number) => {
    if (sec === undefined || sec === null) return '--';
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ${sec % 60}s`;
    const hrs = Math.floor(min / 60);
    return `${hrs}h ${min % 60}m`;
  };

  // Format heap
  const formatHeap = (bytes?: number) => {
    if (!bytes) return '--';
    return `${Math.round(bytes / 1024)} KB free`;
  };

  // RSSI Icon helper
  const getSignalIcon = (rssi: number) => {
    if (rssi >= -60) return <SignalHigh className="w-3.5 h-3.5 text-success" />;
    if (rssi >= -75) return <SignalMedium className="w-3.5 h-3.5 text-accent" />;
    if (rssi >= -85) return <SignalLow className="w-3.5 h-3.5 text-warning" />;
    return <SignalZero className="w-3.5 h-3.5 text-danger" />;
  };

  const deviceMacSuffix = status?.device_id?.match(/([0-9a-fA-F]{4})$/)?.[1]?.toUpperCase();

  return (
    <div className="space-y-5 sm:space-y-6 max-w-7xl mx-auto min-w-0">
      {/* Top Device Status Bar & Target Host Controller */}
      <div className="can-do-card p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Device Identity & Connection state */}
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-11 w-11 rounded-xl bg-accent-soft border border-accent/30 text-accent flex items-center justify-center shrink-0 shadow-inner">
            <Radio className="w-6 h-6 animate-pulse" />
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base sm:text-lg font-bold text-foreground tracking-tight">
                {deviceMacSuffix ? `CAN Do ${deviceMacSuffix}` : 'CAN Do'}
              </h1>
              <Chip
                size="sm"
                color={connected ? 'success' : 'danger'}
                variant="soft"
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                  connected
                    ? 'bg-success-soft text-success-soft-foreground border-success/40'
                    : 'bg-danger-soft text-danger-soft-foreground border-danger/40'
                }`}
              >
                <span className={`status-dot mr-1 ${connected ? 'green' : 'red'}`} />
                <span>{connected ? (wsConnected ? 'ONLINE' : 'ONLINE (HTTP)') : 'OFFLINE'}</span>
              </Chip>
              {connected && (
                <Chip
                  size="sm"
                  color={wsConnected ? 'accent' : 'warning'}
                  variant="soft"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    wsConnected
                      ? 'bg-accent-soft text-accent-soft-foreground border-accent/40'
                      : 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                  }`}
                  title={wsConnected ? 'WebSocket live CAN/log stream active' : `Connecting WebSocket to ${currentWsUrl}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full mr-1 ${wsConnected ? 'bg-accent animate-pulse' : 'bg-warning animate-ping'}`} />
                  {wsConnected ? 'WS Stream Active' : 'WS Connecting...'}
                </Chip>
              )}
              {lastPingMs !== null && (
                <Chip size="sm" variant="secondary" className="text-[11px] font-mono text-muted">
                  {lastPingMs}ms latency
                </Chip>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted font-mono mt-1">
              <span>
                Node: <strong className="text-accent font-bold">{status?.device_id || 'esp32-node'}</strong>
              </span>
              <span>•</span>
              <span>Uptime: <strong className="text-foreground">{formatUptime(status?.uptime_sec)}</strong></span>
              <span>•</span>
              <span>Heap: <strong className="text-foreground">{formatHeap(status?.free_heap)}</strong></span>
              <span>•</span>
              <button
                type="button"
                onClick={handleSyncTime}
                className="inline-flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition group text-left"
                title={
                  status?.time_synced
                    ? `Synchronized (${status?.ntp_server || 'pool.ntp.org'})\nTimezone: ${getTimezoneLabel(status?.timezone || localPrefs.timezone)}\nEpoch: ${status?.epoch_time || 0}\nClick to re-sync from browser`
                    : (status?.time_synced === false
                      ? `NTP sync in progress\nTimezone: ${getTimezoneLabel(status?.timezone || localPrefs.timezone)}\nClick to force sync from browser`
                      : 'Firmware update required to read NTP state\nClick to sync from browser')
                }
              >
                <Clock className={`w-3.5 h-3.5 ${status?.time_synced ? 'text-success' : 'text-warning animate-pulse'}`} />
                <span className={status?.time_synced ? 'text-foreground group-hover:underline' : 'text-warning font-semibold group-hover:underline'}>
                  {status?.time_synced ? (status?.system_time || 'NTP Synced') : (status?.time_synced === false ? 'NTP Pending' : 'Sync Clock')}
                </span>
              </button>
              {status?.gvret_clients !== undefined && status.gvret_clients > 0 && (
                <>
                  <span>•</span>
                  <Chip size="sm" color="warning" variant="soft" className="text-warning-soft-foreground bg-warning-soft border border-warning/40 text-[11px] font-mono">
                    GVRET TCP: {status.gvret_clients}
                  </Chip>
                </>
              )}
              {powerGate.hasValid12vReading && powerGate.vbatVolts !== null && (
                <>
                  <span>•</span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold border ${
                      powerGate.is12vGated
                        ? 'bg-danger-soft text-danger border-danger/45'
                        : 'bg-success-soft/70 text-success border-success/30'
                    }`}
                    title={powerGate.badgeText || `12V Aux Battery: ${powerGate.vbatVolts.toFixed(1)}V (Gate: ${powerGate.minGateVoltage.toFixed(1)}V)`}
                  >
                    {powerGate.is12vGated ? (
                      <BatteryWarning className="w-3 h-3 shrink-0" />
                    ) : (
                      <Battery className="w-3 h-3 shrink-0" />
                    )}
                    <span>12V: {powerGate.vbatVolts.toFixed(1)}V</span>
                  </span>
                </>
              )}
              {status?.power_tier && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-bold uppercase tracking-wider border ${
                    powerGate.isLowPowerTier
                      ? 'bg-warning-soft text-warning-soft-foreground border-warning/45'
                      : 'bg-surface-secondary text-muted border-border'
                  }`}
                  title={powerGate.badgeText || `Power Tier: ${powerGate.powerTierLabel}`}
                >
                  {powerGate.isLowPowerTier && <Moon className="w-2.5 h-2.5 shrink-0 text-warning" />}
                  <span>{powerGate.powerTierLabel}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Host Connection Config & Quick Sync Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Host Endpoint Selector */}
          <div className="flex items-center gap-1.5 bg-surface-secondary px-2 py-1 rounded-lg border border-border">
            <Globe className="w-3.5 h-3.5 text-muted shrink-0" />
            <select
              value={
                deviceHost === 'auto' || deviceHost === (typeof window !== 'undefined' ? window.location.origin : '')
                  ? 'auto'
                  : PRESET_ENDPOINTS.some(p => p.value === deviceHost)
                  ? deviceHost
                  : 'custom'
              }
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'auto') {
                  setDeviceHost('auto');
                  localStorage.setItem('cando_device_host', 'auto');
                } else if (val !== 'custom') {
                  setDeviceHost(val);
                  localStorage.setItem('cando_device_host', val);
                }
              }}
              className="bg-transparent text-xs font-mono text-foreground focus:outline-none cursor-pointer pr-1"
              title="Quick select device endpoint"
            >
              <option value="auto" className="bg-surface text-foreground">Auto (Current Host)</option>
              <option value="http://192.168.4.1" className="bg-surface text-foreground">CAN Do SoftAP (192.168.4.1)</option>
              <option value="custom" className="bg-surface text-foreground">Custom IP / URL...</option>
            </select>
          </div>

          {/* Custom Host Input */}
          <input
            type="text"
            value={deviceHost === 'auto' ? (typeof window !== 'undefined' ? window.location.origin : 'auto') : deviceHost}
            onChange={(e) => {
              setDeviceHost(e.target.value);
              localStorage.setItem('cando_device_host', e.target.value);
            }}
            placeholder="http://192.168.4.1"
            className="px-2.5 py-1 rounded-lg bg-surface-secondary border border-border text-foreground font-mono text-xs w-36 sm:w-44 focus:outline-none focus:border-focus transition"
            title="Device IP or mDNS hostname"
          />

          <Button
            variant="outline"
            size="sm"
            onPress={() => {
              connectWs();
              fetchStatus();
              fetchWifi();
            }}
            className="dash-outline-btn text-xs py-1 px-2.5 inline-flex items-center gap-1 text-foreground"
            aria-label="Reconnect WebSocket & Poll Status"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Connect</span>
          </Button>

          {/* Quick Deploy / Pull Buttons */}
          {(onSyncAutomationsToDevice || onPullAutomationsFromDevice) && (
            <ButtonGroup size="sm">
              {onSyncAutomationsToDevice && (
                <Button
                  variant="primary"
                  size="sm"
                  onPress={handleDeploy}
                  isDisabled={isDeployingRules}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs shadow transition"
                  aria-label="Push current local automations down to device LittleFS"
                >
                  <ArrowUpFromLine className={`w-3.5 h-3.5 ${isDeployingRules ? 'animate-bounce' : ''}`} />
                  <span>Deploy</span>
                </Button>
              )}
              {onPullAutomationsFromDevice && (
                <Button
                  variant="primary"
                  size="sm"
                  onPress={handlePull}
                  isDisabled={isPullingRules}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs shadow transition"
                  aria-label="Load automations saved on device into the web builder"
                >
                  <ArrowDownToLine className={`w-3.5 h-3.5 ${isPullingRules ? 'animate-bounce' : ''}`} />
                  <span>Pull</span>
                </Button>
              )}
            </ButtonGroup>
          )}

          <Button
            variant="outline"
            size="sm"
            onPress={() => {
              const content = logs.length > 0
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
            }}
            className="dash-outline-btn text-xs py-1.5 px-2.5 inline-flex items-center gap-1 text-foreground hover:text-accent"
            aria-label="Download device session log as .txt"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Logs .txt</span>
          </Button>
        </div>
      </div>

      {/* Global Action Feedback Alert */}
      {actionNotice && (
        <Alert
          status={actionNotice.type === 'success' ? 'success' : actionNotice.type === 'error' ? 'danger' : 'accent'}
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

      {/* Primary Metrics Deck (4 Cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Metric 1: Automations Rule Engine */}
        <Card className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span>Automations Engine</span>
            <Zap className="w-4 h-4 text-warning" />
          </div>
          <div className="flex items-baseline gap-2 mt-1">
            <span
              className={`text-lg font-bold font-mono ${
                status?.automations_enabled ? 'text-success' : 'text-muted'
              }`}
            >
              {status?.automations_enabled ? 'ACTIVE' : 'MUTED'}
            </span>
            <span className="text-[11px] font-mono text-muted">
              ({automations.length > 0 ? automations.length : automationRules.length} rules)
            </span>
          </div>
          <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
            <span>Edge evaluation loop</span>
            <Switch
              isSelected={status?.automations_enabled ?? false}
              onChange={handleToggleAutomations}
              size="sm"
              aria-label="Toggle Automations"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
        </Card>

        {/* Metric 2: CAN Controller / Dual-CAN HAT */}
        <Card className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span>{status?.can0 || status?.can1 ? 'CAN HAT Channels' : 'CAN Bus Wiring'}</span>
            <Activity className="w-4 h-4 text-accent" />
          </div>
          {status?.can0 || status?.can1 ? (
            <>
              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                {channelSummary.isMitmPair ? (
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold border ${
                      status?.can0?.bus_off || status?.can1?.bus_off
                        ? 'bg-danger-soft text-danger-soft-foreground border-danger/40'
                        : status?.can0?.online && status?.can1?.online
                        ? 'bg-accent-soft text-accent-soft-foreground border-accent/40'
                        : 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                    }`}
                    title="Inline MITM Bridge pair"
                  >
                    {channelSummary.mitmBannerLabel}
                  </span>
                ) : (
                  ([
                    { key: 'can0' as const, label: channelSummary.can0Label, busId: channelSummary.can0Bus },
                    { key: 'can1' as const, label: channelSummary.can1Label, busId: channelSummary.can1Bus },
                  ]).map(ch => {
                    const bus = status?.[ch.key];
                    const isUnconnected = ch.busId === 'none';
                    const isBusOff = Boolean(bus?.bus_off);
                    const isListenOnly = Boolean(bus?.listen_only);
                    const isOk = Boolean(bus?.online && !isBusOff && !isUnconnected);
                    return (
                      <span
                        key={ch.key}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold border ${
                          isBusOff
                            ? 'bg-danger-soft text-danger-soft-foreground border-danger/40'
                            : isListenOnly
                            ? 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                            : isOk
                            ? 'bg-success-soft text-success-soft-foreground border-success/40'
                            : 'bg-surface-secondary text-muted border-border'
                        }`}
                        title={
                          isBusOff
                            ? 'BUS-OFF'
                            : isListenOnly
                            ? 'Forced Listen-Only'
                            : isUnconnected
                            ? 'Not Connected'
                            : bus?.online
                            ? 'Online'
                            : 'Offline'
                        }
                      >
                        {ch.label}
                        {isBusOff ? ' · BUS-OFF' : isListenOnly ? ' · RO' : ''}
                      </span>
                    );
                  })
                )}
              </div>
              <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
                <span className="font-mono truncate">
                  {status?.hardware_listen_only ? 'Listen-Only (Stealth)' : 'Normal ACK'}
                </span>
                <Switch
                  isSelected={status?.hardware_listen_only ?? false}
                  onChange={handleToggleListenOnly}
                  size="sm"
                  aria-label="Toggle Listen-Only Mode"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                {channelSummary.isMitmPair ? (
                  <span className="px-2 py-0.5 rounded text-[11px] font-mono font-bold border bg-accent-soft text-accent-soft-foreground border-accent/40">
                    {channelSummary.mitmBannerLabel}
                  </span>
                ) : (
                  <>
                    <span className="px-2 py-0.5 rounded text-[11px] font-mono font-bold border bg-surface-secondary text-foreground border-border">
                      {channelSummary.can0Label}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[11px] font-mono font-bold border bg-surface-secondary text-muted border-border">
                      {channelSummary.can1Label}
                    </span>
                  </>
                )}
              </div>
              <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
                <span className="font-mono truncate">
                  {status?.hardware_listen_only ? 'Stealth Listen-Only' : status?.twai_state || (connected ? 'Normal PHY ACK' : 'Offline Preview')}
                </span>
                <Switch
                  isSelected={status?.hardware_listen_only ?? false}
                  onChange={handleToggleListenOnly}
                  size="sm"
                  aria-label="Toggle Listen-Only Mode"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              </div>
            </>
          )}
        </Card>

        {/* Metric 3: Wi-Fi Link */}
        <Card className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span>Wi-Fi Connection</span>
            <div className="flex items-center gap-1">
              {wifi?.sta_rssi ? getSignalIcon(wifi.sta_rssi) : <Wifi className="w-4 h-4 text-accent" />}
            </div>
          </div>
          <div className="mt-1">
            <div className="text-base font-bold text-foreground truncate font-mono">
              {wifi?.sta_connected ? wifi.sta_ssid : (wifi?.ap_active ? 'CAN Do SoftAP' : 'No Link')}
            </div>
          </div>
          <div className="text-[11px] text-muted mt-1.5 font-mono truncate flex items-center gap-1.5">
            <span>{wifi?.sta_ip || wifi?.ap_ip || '192.168.4.1'}</span>
            {wifi?.sta_rssi ? (
              <Chip size="sm" variant="secondary" className="font-mono text-[10px]">
                {wifi.sta_rssi} dBm
              </Chip>
            ) : null}
          </div>
        </Card>

        {/* Metric 4: Passive Sniffer Protection */}
        <Card className="can-do-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-muted mb-1">
            <span>Bus Protection</span>
            <Shield className={`w-4 h-4 ${status?.sniffer_mode ? 'text-warning' : 'text-success'}`} />
          </div>
          <div className="flex items-baseline gap-2 mt-1">
            <span
              className={`text-lg font-bold font-mono ${
                status?.sniffer_mode ? 'text-warning' : 'text-success'
              }`}
            >
              {status?.sniffer_mode ? 'PASSIVE (No Tx)' : 'BIDIRECTIONAL'}
            </span>
          </div>
          <div className="text-[11px] text-muted mt-1.5 flex items-center justify-between">
            <span>{status?.sniffer_mode ? 'Zero bus collision risk' : 'Transmit commands active'}</span>
            <Switch
              isSelected={status?.sniffer_mode ?? false}
              onChange={handleToggleSniffer}
              size="sm"
              aria-label="Toggle Passive Sniffer"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
          {(status?.dual_can || !connected) && (
            <div className="text-[11px] text-muted mt-2 pt-2 border-t border-separator flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <span>MITM Bridge</span>
                  <span
                    className={`font-mono text-[10px] ${
                      !mitmEligible
                        ? 'text-muted'
                        : status?.sniffer_mode || status?.hardware_listen_only
                          ? 'text-warning'
                          : effectiveMitmEnabled
                            ? 'text-accent'
                            : 'text-muted'
                    }`}
                  >
                    {!mitmEligible
                      ? 'LOCKED'
                      : status?.sniffer_mode || status?.hardware_listen_only
                        ? 'PAUSED'
                        : effectiveMitmEnabled
                          ? 'ACTIVE'
                          : 'BYPASS'}
                  </span>
                </div>
                <span className="text-[10px] text-muted block truncate" title={!mitmEligible ? MITM_MISMATCH_LOCK_REASON : undefined}>
                  {!mitmEligible
                    ? MITM_MISMATCH_LOCK_REASON
                    : status?.sniffer_mode || status?.hardware_listen_only
                      ? 'Silenced by passive/listen-only mode'
                      : effectiveMitmEnabled
                        ? (channelSummary.mitmBannerLabel || 'Inline CAN0 ⇄ CAN1 filtering active')
                        : 'Both ports on same bus — ready for inline MITM'}
                </span>
              </div>
              <Switch
                isSelected={effectiveMitmEnabled}
                isDisabled={!mitmEligible || Boolean(status?.sniffer_mode || status?.hardware_listen_only) || wiringSaving}
                onChange={handleToggleMitmBridge}
                size="sm"
                aria-label="Toggle Dual-CAN MITM Bridge"
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            </div>
          )}
        </Card>
      </div>

      {/* Advisory banner when sniffer mode is active */}
      {status?.sniffer_mode && (
        <Alert status="warning" className="p-3 rounded-xl border text-xs font-medium">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>
              Passive Sniffer Mode is active: Outgoing CAN packets are strictly silenced to protect diagnostic stability on sensitive vehicle buses.
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {/* Sub-Navigation Segmented Tabs Bar */}
      <div className="flex items-center justify-center border-b border-separator pb-5 sm:pb-6 overflow-x-auto no-scrollbar">
        <Tabs
          selectedKey={activeTab}
          onSelectionChange={key => setActiveTab(key as 'automations' | 'mqtt' | 'wifi' | 'bluetooth' | 'ota')}
          aria-label="Device Console Tabs"
        >
          <Tabs.ListContainer className="bg-default border border-border rounded-xl overflow-x-auto no-scrollbar">
            <Tabs.List className="gap-1 p-1">
              <Tabs.Tab
                id="automations"
                className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  activeTab === 'automations' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                }`}
              >
                <Zap className={`w-3.5 h-3.5 shrink-0 transition-colors ${activeTab === 'automations' ? 'text-warning' : 'text-muted'}`} />
                <span>Diagnostics</span>
                <Tabs.Indicator className="rounded-lg bg-segment border border-border shadow-sm" />
              </Tabs.Tab>

              <Tabs.Tab
                id="mqtt"
                className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  activeTab === 'mqtt' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                }`}
              >
                <Radio className={`w-3.5 h-3.5 shrink-0 transition-colors ${activeTab === 'mqtt' ? 'text-warning' : 'text-muted'}`} />
                <span>HA & MQTT</span>
                {mqttConfig.enabled && (
                  <span
                    className={`w-2 h-2 rounded-full ${
                      mqttConfig.connected ? 'bg-success' : 'bg-warning animate-pulse'
                    }`}
                    title={mqttConfig.connected ? 'MQTT Connected' : 'Connecting / Disconnected'}
                  />
                )}
                <Tabs.Indicator className="rounded-lg bg-segment border border-border shadow-sm" />
              </Tabs.Tab>

              <Tabs.Tab
                id="wifi"
                className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  activeTab === 'wifi' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                }`}
              >
                <Wifi className={`w-3.5 h-3.5 shrink-0 transition-colors ${activeTab === 'wifi' ? 'text-accent' : 'text-muted'}`} />
                <span>Wi-Fi & AP</span>
                <Tabs.Indicator className="rounded-lg bg-segment border border-border shadow-sm" />
              </Tabs.Tab>

              <Tabs.Tab
                id="bluetooth"
                className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  activeTab === 'bluetooth' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                }`}
              >
                <Bluetooth className={`w-3.5 h-3.5 shrink-0 transition-colors ${activeTab === 'bluetooth' ? 'text-accent' : 'text-muted'}`} />
                <span>Bluetooth</span>
                <Tabs.Indicator className="rounded-lg bg-segment border border-border shadow-sm" />
              </Tabs.Tab>

              <Tabs.Tab
                id="ota"
                className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  activeTab === 'ota' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 transition-colors ${activeTab === 'ota' ? 'text-accent' : 'text-muted'}`} />
                <span>System & Updates</span>
                {updateResult?.has_update && (
                  <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
                )}
                <Tabs.Indicator className="rounded-lg bg-segment border border-border shadow-sm" />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      </div>

      {/* =========================================================================
          TAB 2: Automations Diagnostics (Edge Execution Diagnostics)
         ========================================================================= */}
      {activeTab === 'automations' && (
        <div className="can-do-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm sm:text-base font-bold text-foreground">
                Edge Automations Diagnostics
              </h3>
              <p className="text-xs text-muted">
                Real-time trigger counters, execution latencies, and condition states running on ESP32 LittleFS
              </p>
            </div>

            <div className="flex items-center gap-2">
              {onSyncAutomationsToDevice && (
                <Button
                  variant="primary"
                  size="sm"
                  onPress={handleDeploy}
                  isDisabled={isDeployingRules}
                  className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs flex items-center gap-1.5 shadow"
                >
                  <ArrowUpFromLine className="w-3.5 h-3.5" />
                  <span>Deploy to Device</span>
                </Button>
              )}

              {onPullAutomationsFromDevice && (
                <Button
                  variant="outline"
                  size="sm"
                  onPress={handlePull}
                  isDisabled={isPullingRules}
                  className="dash-outline-btn text-xs py-1.5 px-3 flex items-center gap-1.5"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                  <span>Pull into Builder</span>
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                isIconOnly
                onPress={fetchAutomationsDiag}
                isDisabled={automationsLoading}
                className="dash-outline-btn text-xs p-1.5"
                aria-label="Refresh diagnostics"
              >
                <RefreshCw className={`w-4 h-4 ${automationsLoading ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {(!Array.isArray(automations) || automations.length === 0) ? (
              <div className="col-span-2 text-center py-12 text-muted border border-dashed border-border rounded-xl">
                <Zap className="w-8 h-8 text-warning/60 mx-auto mb-2" />
                <h4 className="text-sm font-semibold text-foreground">
                  {automationsLoading ? 'Querying device diagnostic endpoint...' : 'No active automation rules on device'}
                </h4>
                <p className="text-xs text-muted max-w-sm mx-auto mt-1 mb-4">
                  Deploy your rules from the web automation builder or check connection status.
                </p>
                {onNavigateToAutomations && (
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={onNavigateToAutomations}
                    className="dash-outline-btn text-xs py-1.5 px-4 font-semibold text-accent"
                  >
                    Open Automation Builder
                  </Button>
                )}
              </div>
            ) : (
              automations.map((rule) => (
                <div
                  key={rule.id}
                  className="p-4 rounded-xl bg-surface-secondary border border-border space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Zap className="w-4 h-4 text-warning shrink-0" />
                      <span className="font-bold text-xs text-foreground truncate" title={rule.name || rule.id}>
                        {rule.name || rule.id}
                      </span>
                    </div>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase shrink-0 border ${
                        rule.enabled
                          ? 'bg-success-soft text-success-soft-foreground border-success/40'
                          : 'bg-surface-tertiary text-muted border-border'
                      }`}
                    >
                      {rule.enabled ? 'ACTIVE' : 'MUTED'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs font-mono pt-3 border-t border-separator text-muted">
                    <div>
                      Trigger Mode: <strong className="text-accent uppercase">{rule.trigger_mode || 'any'}</strong>
                      {rule.trigger_mode && rule.trigger_mode !== 'any' && (
                        <span className="text-muted"> ({Math.round((rule.trigger_window_ms ?? 8000) / 1000)}s)</span>
                      )}
                    </div>
                    <div>
                      Cooldown: <strong className="text-foreground">{rule.cooldown_ms ?? 500}ms</strong>
                    </div>
                    <div>
                      Triggers: <strong className="text-warning">{rule.triggers?.length || 0}</strong>
                    </div>
                    <div>
                      Actions: <strong className="text-warning">{rule.actions?.length || 0}</strong>
                    </div>
                    <div>
                      Last Fired:{' '}
                      <strong className="text-foreground">
                        {rule.last_exec_sec_ago !== undefined && rule.last_exec_sec_ago >= 0
                          ? `${rule.last_exec_sec_ago}s ago`
                          : rule.last_fired || 'Never'}
                      </strong>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB: Home Assistant & MQTT Integration
         ========================================================================= */}
      {activeTab === 'mqtt' && (
        <div className="can-do-card p-4 sm:p-5 space-y-6">
          {/* Header & Status */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-6 border-b border-separator">
            <div>
              <h3 className="text-sm sm:text-base font-bold text-foreground flex items-center gap-2">
                <Radio className="w-4 h-4 text-warning" />
                Home Assistant & MQTT Integration
              </h3>
              <p className="text-[11px] text-muted mt-0.5">
                Integrates CAN Do directly into Home Assistant using MQTT Auto-Discovery. Vehicle entities appear automatically.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Chip
                size="sm"
                color={mqttConfig.connected ? 'success' : mqttConfig.enabled ? 'warning' : 'default'}
                variant="soft"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${
                  mqttConfig.connected
                    ? 'bg-success-soft text-success-soft-foreground border-success/40'
                    : mqttConfig.enabled
                    ? 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                    : 'bg-surface-secondary text-muted border-border'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full mr-1.5 ${
                    mqttConfig.connected
                      ? 'bg-success'
                      : mqttConfig.enabled
                      ? 'bg-warning animate-pulse'
                      : 'bg-muted/50'
                  }`}
                />
                {mqttConfig.connected
                  ? 'Connected to Broker'
                  : mqttConfig.enabled
                  ? 'Disconnected / Connecting'
                  : 'Disabled'}
              </Chip>

              <Button
                variant="outline"
                size="sm"
                isIconOnly
                onPress={fetchMqtt}
                isDisabled={mqttLoading}
                className="p-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-muted hover:text-foreground border border-border transition"
                aria-label="Refresh MQTT Status"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${mqttLoading ? 'animate-spin text-accent' : ''}`} />
              </Button>
            </div>
          </div>

          {/* Two-Column Responsive Layout: CAN Selector (Left) & MQTT Broker Settings (Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Monitored CAN IDs & Signals Tree */}
            <div className="lg:col-span-7 xl:col-span-7 space-y-4">
              <MonitoredCanIdSelector
                catalog={catalog}
                monitoredIds={monitoredIds}
                activeBusIds={activeBusIds}
                isCustomized={isCustomizedMonitored}
                onSaveMonitoredIds={handleSaveMonitoredIds}
                onResetDefaults={handleResetMonitoredIds}
                onRefresh={fetchMonitoredIds}
                loading={monitoredLoading}
              />
            </div>

            {/* Right Column: MQTT Broker Connection Settings Form */}
            <div className="lg:col-span-5 xl:col-span-5 lg:sticky lg:top-4">
              <div className="p-4 sm:p-5 rounded-2xl bg-surface-secondary/40 border border-border space-y-5 shadow-sm">
                <div className="flex items-center justify-between pb-3 border-b border-border">
                  <div>
                    <h4 className="text-xs font-bold text-foreground">
                      MQTT Broker Settings
                    </h4>
                    <p className="text-[11px] text-muted">
                      Connection parameters for Home Assistant & telemetry
                    </p>
                  </div>
                </div>

                <form onSubmit={handleSaveMqtt} className="space-y-4">
                  {/* Toggle Enable */}
                  <div className="flex items-center justify-between p-3 rounded-xl bg-surface-secondary border border-border">
                    <div className="pr-2">
                      <span className="text-xs font-bold text-foreground block">
                        Enable MQTT Client
                      </span>
                      <span className="text-[11px] text-muted">
                        Connect to broker and stream real-time vehicle telemetry states
                      </span>
                    </div>
                    <Switch
                      id="chk-mqtt-en"
                      isSelected={mqttConfig.enabled}
                      onChange={(isSelected) => setMqttConfig((prev) => ({ ...prev, enabled: isSelected }))}
                      size="sm"
                      aria-label="Enable MQTT Client"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                  </div>

                  {/* Toggle HA Generic Discovery */}
                  <div className="flex items-center justify-between p-3 rounded-xl bg-surface-secondary border border-border">
                    <div className="pr-2">
                      <span className="text-xs font-bold text-foreground block">
                        Broadcast Generic Discovery
                      </span>
                      <span className="text-[11px] text-muted">
                        Legacy <code className="text-accent font-mono">homeassistant/.../config</code> topics. <strong className="text-warning font-semibold">Leave disabled (recommended)</strong> when using the native CAN Do Home Assistant integration.
                      </span>
                    </div>
                    <Switch
                      id="chk-mqtt-disco"
                      isSelected={!!mqttConfig.ha_discovery}
                      onChange={(isSelected) => setMqttConfig((prev) => ({ ...prev, ha_discovery: isSelected }))}
                      size="sm"
                      aria-label="Broadcast Generic MQTT Auto-Discovery"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                  </div>

                  {/* Broker Fields */}
                  <div className="space-y-3.5">
                    <div>
                      <label className="block text-xs font-bold text-foreground mb-1">
                        Broker URL (URI)
                      </label>
                      <input
                        type="text"
                        value={mqttConfig.broker_url}
                        onChange={(e) => setMqttConfig((prev) => ({ ...prev, broker_url: e.target.value }))}
                        placeholder="mqtt://homeassistant.local:1883 or mqtt://192.168.1.100:1883"
                        className="w-full px-3 py-2 text-xs rounded-xl bg-surface-secondary border border-border text-foreground focus:outline-none focus:border-focus font-mono"
                        required
                      />
                      <span className="text-[10px] text-muted mt-1 block">
                        Supported: <code className="text-accent">mqtt(s)://host:1883</code> or <code className="text-accent">ws(s)://host/mqtt</code>
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-bold text-foreground mb-1">
                          Username <span className="text-[10px] font-normal text-muted">(optional)</span>
                        </label>
                        <input
                          type="text"
                          value={mqttConfig.username}
                          onChange={(e) => setMqttConfig((prev) => ({ ...prev, username: e.target.value }))}
                          placeholder="homeassistant"
                          className="w-full px-3 py-2 text-xs rounded-xl bg-surface-secondary border border-border text-foreground focus:outline-none focus:border-focus font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-foreground mb-1">
                          Password {mqttConfig.has_password && <span className="text-success text-[10px] font-normal">(Password set)</span>}
                        </label>
                        <input
                          type="password"
                          value={mqttPasswordInput}
                          onChange={(e) => setMqttPasswordInput(e.target.value)}
                          placeholder={mqttConfig.has_password ? '•••••••• (leave blank to keep)' : 'Enter broker password'}
                          className="w-full px-3 py-2 text-xs rounded-xl bg-surface-secondary border border-border text-foreground focus:outline-none focus:border-focus font-mono"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Info Callout */}
                  <div className="p-3 rounded-xl bg-surface-secondary border border-border text-[11px] text-muted space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-foreground">
                      <Info className="w-3.5 h-3.5 text-accent" />
                      <span>MQTT Topic Layout</span>
                    </div>
                    <p>
                      When connected, CAN Do publishes entity states to <code className="text-accent font-mono">cando/&lt;device_id&gt;/state/&lt;entity_id&gt;</code> (and monitored raw frames to <code className="text-accent font-mono">cando/&lt;device_id&gt;/state/0x&lt;ID&gt;</code>), listens for commands on <code className="text-accent font-mono">cando/&lt;device_id&gt;/set/&lt;entity_id&gt;</code>, and uses <code className="text-accent font-mono">homeassistant/&lt;domain&gt;/&lt;device_id&gt;/&lt;entity_id&gt;/config</code> only for optional HA Auto-Discovery payloads.
                    </p>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-between pt-2">
                    <span className={`text-xs font-medium ${mqttSaveStatus.includes('Error') || mqttSaveStatus.includes('Failed') ? 'text-danger' : 'text-success'}`}>
                      {mqttSaveStatus}
                    </span>

                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      isDisabled={mqttSaving}
                      className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-bold text-xs transition shadow-sm inline-flex items-center gap-2"
                    >
                      {mqttSaving ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Saving...</span>
                        </>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Save & Connect</span>
                        </>
                      )}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB 3: Wi-Fi & SoftAP Manager
         ========================================================================= */}
      {activeTab === 'wifi' && (
        <div className="can-do-card p-4 sm:p-5 space-y-6">
          {/* Active Connection Information */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-muted uppercase tracking-wider">
              Active Network Interfaces
            </h3>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
              <div className="p-3.5 rounded-xl bg-surface-secondary border border-border">
                <div className="text-muted">Station Status</div>
                <div className="text-base font-bold text-foreground mt-0.5">
                  {wifi?.sta_connected ? 'CONNECTED' : 'STANDALONE'}
                </div>
                <div className="text-[11px] text-muted mt-1 truncate">
                  SSID: {wifi?.sta_ssid || 'None'}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-surface-secondary border border-border">
                <div className="text-muted">Station IP</div>
                <div className="mt-1">
                  <Chip size="sm" color="accent" variant="soft" className="font-mono text-accent-soft-foreground font-bold text-sm px-2 py-0.5">
                    {wifi?.sta_ip || '--'}
                  </Chip>
                </div>
                <div className="text-[11px] text-muted mt-1 truncate">
                  Gateway: {wifi?.sta_gw || '--'}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-surface-secondary border border-border">
                <div className="text-muted">Access Point (SoftAP)</div>
                <div className="text-base font-bold text-foreground mt-0.5">
                  {wifi?.ap_ssid || 'CAN Do'}
                </div>
                <div className="mt-1">
                  <Chip size="sm" variant="secondary" className="font-mono text-[11px] text-muted">
                    AP IP: {wifi?.ap_ip || '192.168.4.1'}
                  </Chip>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-surface-secondary border border-border">
                <div className="text-muted">Signal & Clients</div>
                <div className="mt-1 flex items-center gap-1.5">
                  {wifi?.sta_rssi ? (
                    <Chip size="sm" color="accent" variant="soft" className="inline-flex items-center gap-1.5 font-bold font-mono text-accent-soft-foreground">
                      {getSignalIcon(wifi.sta_rssi)}
                      <span>{wifi.sta_rssi} dBm</span>
                    </Chip>
                  ) : (
                    <span className="text-base font-bold text-foreground">--</span>
                  )}
                </div>
                <div className="mt-1">
                  <Chip size="sm" variant="secondary" className="text-[10.5px]">
                    Connected clients: {wifi?.ap_clients ?? 0}
                  </Chip>
                </div>
              </div>
            </div>
          </div>

          {/* Add Known Network Form */}
          <div className="p-4 rounded-xl bg-surface-secondary border border-border space-y-3">
            <h4 className="text-xs font-bold text-foreground">
              Add Vehicle / Home Wi-Fi Network (Auto-Roaming)
            </h4>
            <form onSubmit={handleAddNetwork} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <input
                type="text"
                value={newSsid}
                onChange={(e) => setNewSsid(e.target.value)}
                placeholder="Network SSID"
                required
                className="px-3 py-2 rounded-lg bg-surface-tertiary border border-border text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus transition"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Password (optional for open networks)"
                className="px-3 py-2 rounded-lg bg-surface-tertiary border border-border text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus transition"
              />
              <DraftNumberInput
                integer
                min={1}
                max={100}
                fallback={10}
                value={newPriority}
                onCommit={(val) => setNewPriority(val)}
                placeholder="Priority (1-100)"
                className="px-3 py-2 rounded-lg bg-surface-tertiary border border-border text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus transition"
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground font-bold transition shadow"
              >
                Save Roaming Network
              </Button>
            </form>
          </div>

          {/* Known Networks List */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold text-muted uppercase tracking-wider">
              Saved Roaming Profiles
            </h4>
            <div className="divide-y divide-separator rounded-xl border border-border bg-surface-secondary">
              {(!Array.isArray(networks) || networks.length === 0) ? (
                <div className="p-4 text-center text-xs text-muted">
                  No known roaming networks configured on device.
                </div>
              ) : (
                networks.map((net) => (
                  <div key={net.ssid} className="p-3 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <Wifi className="w-4 h-4 text-accent" />
                      <span className="font-bold text-foreground">{net.ssid}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-tertiary text-foreground border border-border font-mono">
                        Priority: {net.priority}
                      </span>
                      {net.has_password !== undefined && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-surface-tertiary text-muted border border-border"
                          title={net.has_password ? 'Password stored in NVS (cando_creds)' : 'Open Wi-Fi network'}
                        >
                          {net.has_password ? (
                            <>
                              <Lock className="w-2.5 h-2.5 text-success" />
                              <span>NVS Protected</span>
                            </>
                          ) : (
                            <>
                              <Unlock className="w-2.5 h-2.5 text-muted" />
                              <span>Open</span>
                            </>
                          )}
                        </span>
                      )}
                    </div>
                    <Button
                      variant="danger-soft"
                      size="sm"
                      onPress={() => handleDeleteNetwork(net.ssid)}
                      className="text-danger hover:opacity-80 text-xs font-semibold p-1 h-auto"
                    >
                      Delete
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Wi-Fi Scanner */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-muted uppercase tracking-wider">
                Nearby Wi-Fi Airwaves
              </h4>
              <Button
                variant="outline"
                size="sm"
                isDisabled={scanning}
                onPress={handleScanWifi}
                className="dash-outline-btn text-xs py-1.5 px-3 inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                <span>{scanning ? 'Scanning Airwaves...' : 'Scan Networks'}</span>
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(!Array.isArray(scanResults) || scanResults.length === 0) ? (
                <div className="col-span-full p-4 text-center text-xs text-muted border border-dashed border-border rounded-xl">
                  {scanning ? 'Scanning nearby channels...' : 'No networks scanned yet. Click "Scan Networks" to search airwaves.'}
                </div>
              ) : (
                scanResults.map((res, i) => (
                <div
                  key={`${res.ssid}-${i}`}
                  onClick={() => setNewSsid(res.ssid)}
                  className="p-3 rounded-xl bg-surface-secondary border border-border hover:border-accent cursor-pointer transition text-xs space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 min-w-0 pr-1">
                      {getSignalIcon(res.rssi)}
                      <span className="font-bold text-foreground truncate">{res.ssid}</span>
                    </div>
                    <Chip size="sm" variant="secondary" className="text-muted font-mono text-[10px] shrink-0">
                      {res.rssi} dBm
                    </Chip>
                  </div>
                  <div className="text-[10px] text-muted flex items-center justify-between">
                    <span>{res.authmode === 0 ? 'Open (No password)' : 'WPA2/WPA3 Secured'}</span>
                    <span className="text-accent">Click to fill</span>
                  </div>
                </div>
              ))
            )}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB: Bluetooth BLE HID Controllers & Automations
         ========================================================================= */}
      {activeTab === 'bluetooth' && (
        <div className="space-y-4">
          {!isS3Device && connected && status?.device && (
            <div className="p-3.5 rounded-xl bg-warning-soft border border-warning/40 text-xs text-warning-soft-foreground flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">
                  Notice: Native Bluetooth (BLE HID & Beacon tracking) requires ESP32-S3 hardware.
                </p>
                <p className="text-[11px] opacity-85 leading-relaxed">
                  The currently connected device reports as <span className="font-mono text-foreground font-bold">{status.device}</span>.
                </p>
              </div>
            </div>
          )}

          <BluetoothManager
            deviceHost={deviceHost}
            onSelectTriggerForAutomation={(trigger) => {
              if (onCreateAutomationWithTrigger) {
                onCreateAutomationWithTrigger(trigger);
              } else if (onNavigateToAutomations) {
                onNavigateToAutomations();
              }
            }}
          />
        </div>
      )}

      {/* =========================================================================
          TAB 5: System & Software Updates
         ========================================================================= */}
      {activeTab === 'ota' && (
        <div className="space-y-6">
          {/* Header */}
          <div className="can-do-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm sm:text-base font-bold text-foreground flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-accent" />
                System & Software Updates
              </h3>
              <p className="text-xs text-muted mt-0.5">
                Manage OTA firmware upgrades, vehicle message catalog sync, and web dashboard updates without requiring a PC
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                isDisabled={isCheckingUpdate || isExecutingUpdate}
                onPress={handleCheckForUpdates}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground text-xs font-bold transition shadow-sm"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
                <span>{isCheckingUpdate ? 'Checking...' : 'Check for Updates'}</span>
              </Button>

              <Button
                variant="outline"
                size="sm"
                onPress={handleManualReboot}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-secondary hover:bg-default-hover text-foreground text-xs font-medium transition border border-border"
                aria-label="Restart CAN Do hardware processor"
              >
                <RotateCcw className="w-3.5 h-3.5 text-warning" />
                <span>Reboot</span>
              </Button>

              {onRerunOnboarding && (
                <Button
                  variant="outline"
                  size="sm"
                  onPress={onRerunOnboarding}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-secondary hover:bg-default-hover text-foreground text-xs font-medium transition border border-border"
                  aria-label="Re-run the initial vehicle & unit setup wizard"
                >
                  <Sparkles className="w-3.5 h-3.5 text-accent" />
                  <span>Setup Wizard</span>
                </Button>
              )}
            </div>
          </div>

          {/* 3-Card Version Deck */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Card 1: Firmware */}
            <div className="p-4 rounded-2xl bg-surface border border-border space-y-2 shadow-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                  <Cpu className="w-4 h-4 text-accent" />
                  <span>ESP32 Firmware</span>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-accent-soft text-accent-soft-foreground border border-accent/30">
                  {status?.can_do_version || (status ? 'unknown' : 'Loading...')}
                </span>
              </div>
              <div className="text-xs text-muted space-y-1">
                <div>Device ID: <span className="font-mono text-foreground">{status?.device_id || 'ESP32-S3'}</span></div>
                {status?.can0 || status?.can1 ? (
                  <div className="truncate">
                    Dual-CAN:{' '}
                    {channelSummary.isMitmPair ? (
                      <span className="font-mono text-accent">{channelSummary.mitmBannerLabel}</span>
                    ) : (
                      <>
                        <span className={`font-mono ${status?.can0?.online ? 'text-success' : 'text-warning'}`}>
                          {channelSummary.can0Label}
                        </span>
                        {' / '}
                        <span className={`font-mono ${status?.can1?.online ? 'text-success' : 'text-warning'}`}>
                          {channelSummary.can1Label}
                        </span>
                      </>
                    )}
                  </div>
                ) : (
                  <div>TWAI Driver: <span className="font-mono text-success">{status?.twai_state || 'Active'}</span></div>
                )}
              </div>
            </div>

            {/* Card 2: Catalog */}
            <div className="p-4 rounded-2xl bg-surface border border-border space-y-2 shadow-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                  <HardDrive className="w-4 h-4 text-success" />
                  <span>Message Catalog</span>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-success-soft text-success-soft-foreground border border-success/30">
                  {catalog?.can_do_version || 'Loading...'}
                </span>
              </div>
              <div className="text-xs text-muted space-y-1">
                <div>Vehicle Decoders: <span className="font-mono text-foreground">{catalog?.commands?.length || 0} CAN Signals</span></div>
                <div>Supported Models: <span className="font-mono text-foreground">{catalog?.vehicles?.length || 0} Trims</span></div>
              </div>
            </div>

            {/* Card 3: Web Dashboard */}
            <div className="p-4 rounded-2xl bg-surface border border-border space-y-2 shadow-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                  <Globe className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <span>Web Front-End</span>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-purple-500/15 text-purple-600 dark:text-purple-300 border border-purple-500/40">
                  {typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '—'}
                </span>
              </div>
              <div className="text-xs text-muted space-y-1">
                <div>Serving Mode: <span className="font-mono text-foreground">{isRunningOnDevice() ? 'Embedded Device' : 'Cloud / Dev'}</span></div>
                <div>Storage Health: <span className="font-mono text-success">Optimized</span></div>
              </div>
            </div>
          </div>

          {/* CAN Bus Wiring & MITM Topology Card */}
          <div id="can-bus-wiring-card" className="p-4 sm:p-5 rounded-2xl bg-surface border border-border space-y-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Cable className="w-4 h-4 text-accent" />
                  <span>CAN Bus Wiring & MITM Topology</span>
                </h4>
                <p className="text-xs text-muted mt-0.5">
                  Assign each hardware port to its E-GMP logical bus. Auto-PHY configures Classic 500k vs CAN FD 500k/2M per port and gates unavailable TX controls across the app.
                </p>
              </div>
              {wiringSaving && (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-accent">
                  <Spinner size="sm" />
                  <span>Syncing...</span>
                </span>
              )}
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
              onChangeTopology={handleUpdateCanTopology}
              onChangeMitmEnabled={handleToggleMitmBridge}
            />
          </div>

          {/* Vehicle Trim & Equipped Feature Overrides Card */}
          {catalog && catalog.vehicles && catalog.vehicles.length > 0 && (
            <div id="vehicle-trim-features-card" className="p-4 sm:p-5 rounded-2xl bg-surface border border-border space-y-4 shadow-sm">
              <div>
                <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Car className="w-4 h-4 text-accent" />
                  <span>Vehicle Trim & Equipped Features</span>
                </h4>
                <p className="text-xs text-muted mt-0.5">
                  Select your vehicle trim and override any factory options that differ from the catalog baseline.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted">Manufacturer</label>
                  <select
                    value={selectedVehicleMake}
                    onChange={e => {
                      const nextMake = e.target.value;
                      const candidates = catalog.vehicles.filter(v => (v.make || 'Universal') === nextMake);
                      if (candidates.length === 0) return;
                      const match = candidates.find(v => v.model === selectedVehicleModel) || candidates[0];
                      handleSavePreferences({ vehicle_id: match.id, feature_overrides: { add: [], remove: [] } });
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                  >
                    {availableVehicleMakes.map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted">Model</label>
                  <select
                    value={selectedVehicleModel}
                    onChange={e => {
                      const nextModel = e.target.value;
                      const candidates = catalog.vehicles.filter(
                        v => (v.make || 'Universal') === selectedVehicleMake && v.model === nextModel
                      );
                      if (candidates.length === 0) return;
                      const match = candidates.find(v => v.trim === activeVehicle?.trim) || candidates[0];
                      handleSavePreferences({ vehicle_id: match.id, feature_overrides: { add: [], remove: [] } });
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                  >
                    {availableVehicleModels.map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted">Trim & Region</label>
                  <select
                    value={activeVehicle?.id || localPrefs.vehicle_id}
                    onChange={e => {
                      handleSavePreferences({
                        vehicle_id: e.target.value,
                        feature_overrides: { add: [], remove: [] },
                      });
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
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
                  handleSavePreferences({ feature_overrides: nextOverrides })
                }
                repoConfig={repoConfig}
                onOpenContributeForTrim={onOpenContributeForTrim}
              />
            </div>
          )}

          {/* Staged Execution Progress Banner */}
          {isExecutingUpdate && (
            <div className="p-4 rounded-2xl bg-accent-soft border border-accent/40 space-y-3 animate-fade-in">
              <div className="flex items-center justify-between text-xs font-bold text-foreground">
                <span className="flex items-center gap-2">
                  <Spinner size="sm" className="text-accent" />
                  <span>{updateMessage || 'Applying Updates...'}</span>
                </span>
                <span className="font-mono text-accent">{updateProgressPct}%</span>
              </div>
              <ProgressBar
                value={updateProgressPct}
                minValue={0}
                maxValue={100}
                aria-label="Firmware Update Progress"
                className="w-full"
              >
                <ProgressBar.Track className="w-full bg-surface-tertiary rounded-full h-2.5 overflow-hidden relative">
                  <ProgressBar.Fill className="bg-accent h-2.5 rounded-full transition-all duration-300" />
                </ProgressBar.Track>
              </ProgressBar>
              <div className="flex justify-between text-[11px] text-muted font-mono">
                <span>1. Clean & Front-End</span>
                <span>2. Message Catalog</span>
                <span>3. Firmware Binary</span>
              </div>
            </div>
          )}

          {/* Available Update Notification Card */}
          {updateResult?.has_update && !isExecutingUpdate && (
            <div className="p-4 sm:p-5 rounded-2xl bg-accent-soft border border-accent/40 space-y-3 animate-fade-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shrink-0">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                      <span>{updateResult.release_name || updateResult.version}</span>
                      {updateResult.is_rebuild && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-warning-soft text-warning-soft-foreground border border-warning/40">
                          Rebuilt Build Available
                        </span>
                      )}
                    </h4>
                    <p className="text-[11px] text-muted mt-0.5">
                      {updateResult.is_rebuild
                        ? 'A newer build was published under the current release tag.'
                        : (updateResult.notes || 'Verified stability and vehicle definition enhancements.')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {updateResult.assets.firmware_url && (
                    <a
                      href={updateResult.assets.firmware_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-surface hover:bg-default-hover text-accent border border-accent/40 text-xs font-bold transition shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{isS3Device ? 'Download S3 .bin' : 'Download WiCAN .bin'}</span>
                    </a>
                  )}
                  <Button
                    variant="primary"
                    size="md"
                    onPress={handleInstallCloudUpdates}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-bold transition shadow-md shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{updateResult.is_rebuild ? 'Re-sync & Update Now' : 'Install Updates Now'}</span>
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1 text-[10px]">
                <span className="px-2 py-0.5 rounded-full bg-surface text-foreground border border-border">
                  Execution: Front-End &rarr; Catalog &rarr; Firmware
                </span>
                {updateResult.components.frontend && (
                  <span className="px-2 py-0.5 rounded-full bg-accent-soft text-accent-soft-foreground border border-accent/30">
                    Web Dashboard
                  </span>
                )}
                {updateResult.components.catalog && (
                  <span className="px-2 py-0.5 rounded-full bg-success-soft text-success-soft-foreground border border-success/30">
                    Message Catalog
                  </span>
                )}
                {updateResult.components.firmware && (
                  <span className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-600 dark:text-purple-300 border border-purple-500/40">
                    Firmware Binary
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Up to date state with manual re-sync button */}
          {updateResult && !updateResult.has_update && !isExecutingUpdate && (
            <div className="p-4 rounded-2xl bg-surface border border-border flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 text-xs text-muted">
                <Check className="w-4 h-4 text-success shrink-0" />
                <span>Device is up to date on version <strong className="text-foreground font-mono">{updateResult.version}</strong></span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setUpdateResult({
                    ...updateResult,
                    has_update: true,
                    is_rebuild: true,
                    components: { frontend: true, catalog: true, firmware: !!updateResult.assets.firmware_url }
                  });
                }}
                className="text-[11px] font-semibold text-accent hover:opacity-80 underline underline-offset-2 shrink-0 transition"
              >
                Force Re-sync Current Version
              </button>
            </div>
          )}

          {/* Update Policy & Off-Hours Schedule Settings */}
          <div className="can-do-card p-4 sm:p-5 space-y-4">
            <div>
              <h4 className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                <Sliders className="w-4 h-4 text-accent" />
                Update Preferences & Scheduling
              </h4>
              <p className="text-[11px] text-muted mt-0.5">
                Configure whether updates install automatically, prompt you first, or run on an overnight schedule
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Option 1: Auto */}
              <button
                type="button"
                onClick={() => handleSavePreferences({ update_policy: 'auto' })}
                className={`p-3 rounded-xl border text-left transition ${
                  localPrefs.update_policy === 'auto'
                    ? 'bg-accent-soft border-accent text-foreground'
                    : 'bg-surface-secondary border-border text-muted hover:bg-default-hover'
                }`}
              >
                <div className="flex justify-between items-center text-xs font-bold">
                  <span>Full Auto</span>
                  {localPrefs.update_policy === 'auto' && <Check className="w-3.5 h-3.5 text-accent" />}
                </div>
                <div className="text-[10px] text-muted mt-1">Automatic overnight installs</div>
              </button>

              {/* Option 2: Prompt */}
              <button
                type="button"
                onClick={() => handleSavePreferences({ update_policy: 'prompt' })}
                className={`p-3 rounded-xl border text-left transition ${
                  localPrefs.update_policy === 'prompt'
                    ? 'bg-accent-soft border-accent text-foreground'
                    : 'bg-surface-secondary border-border text-muted hover:bg-default-hover'
                }`}
              >
                <div className="flex justify-between items-center text-xs font-bold">
                  <span>Prompt Me</span>
                  {localPrefs.update_policy === 'prompt' && <Check className="w-3.5 h-3.5 text-accent" />}
                </div>
                <div className="text-[10px] text-muted mt-1">Notify in dashboard before updating</div>
              </button>

              {/* Option 3: Manual */}
              <button
                type="button"
                onClick={() => handleSavePreferences({ update_policy: 'manual' })}
                className={`p-3 rounded-xl border text-left transition ${
                  localPrefs.update_policy === 'manual'
                    ? 'bg-accent-soft border-accent text-foreground'
                    : 'bg-surface-secondary border-border text-muted hover:bg-default-hover'
                }`}
              >
                <div className="flex justify-between items-center text-xs font-bold">
                  <span>Manual Only</span>
                  {localPrefs.update_policy === 'manual' && <Check className="w-3.5 h-3.5 text-accent" />}
                </div>
                <div className="text-[10px] text-muted mt-1">Never check automatically</div>
              </button>
            </div>

            {/* Granular Component Toggles & Schedule Time */}
            {localPrefs.update_policy !== 'manual' && (
              <div className="pt-4 border-t border-separator grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-foreground">Active Update Components:</span>
                  <div className="flex flex-wrap gap-3 text-xs">
                    <Switch
                      isSelected={localPrefs.update_components.frontend}
                      onChange={(isSelected) =>
                        handleSavePreferences({
                          update_components: { ...localPrefs.update_components, frontend: isSelected },
                        })
                      }
                      size="sm"
                      aria-label="Web Front-End"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                        <span className="text-foreground">Web Front-End</span>
                      </Switch.Content>
                    </Switch>

                    <Switch
                      isSelected={localPrefs.update_components.catalog}
                      onChange={(isSelected) =>
                        handleSavePreferences({
                          update_components: { ...localPrefs.update_components, catalog: isSelected },
                        })
                      }
                      size="sm"
                      aria-label="Message Catalog"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                        <span className="text-foreground">Message Catalog</span>
                      </Switch.Content>
                    </Switch>

                    <Switch
                      isSelected={localPrefs.update_components.firmware}
                      onChange={(isSelected) =>
                        handleSavePreferences({
                          update_components: { ...localPrefs.update_components, firmware: isSelected },
                        })
                      }
                      size="sm"
                      aria-label="Firmware Binary"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                        <span className="text-foreground">Firmware Binary</span>
                      </Switch.Content>
                    </Switch>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-accent" />
                      Off-Hours Scheduled Time:
                    </span>
                    <Switch
                      isSelected={localPrefs.update_schedule.enabled}
                      onChange={(isSelected) =>
                        handleSavePreferences({
                          update_schedule: { ...localPrefs.update_schedule, enabled: isSelected },
                        })
                      }
                      size="sm"
                      aria-label="Off-Hours Scheduled Time"
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                        <span className="text-[10px] font-bold text-foreground">
                          {localPrefs.update_schedule.enabled ? 'ENABLED' : 'DISABLED'}
                        </span>
                      </Switch.Content>
                    </Switch>
                  </div>
                  {localPrefs.update_schedule.enabled && (
                    <div className="flex items-center gap-2">
                      <input
                        type="time"
                        value={localPrefs.update_schedule.time}
                        onChange={(e) =>
                          handleSavePreferences({
                            update_schedule: { ...localPrefs.update_schedule, time: e.target.value },
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-surface-secondary border border-border text-xs text-foreground font-mono"
                      />
                      <span className="text-[10px] text-muted">(Device local time)</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Smart Low-Power & 12V Battery Gate */}
          <div id="power-management-card" className="can-do-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                  <Battery className={`w-4 h-4 ${powerGate.is12vGated ? 'text-danger' : 'text-success'}`} />
                  Power Management & 12V Protection Gate
                </h4>
                <p className="text-[11px] text-muted mt-0.5">
                  Protect your 12V auxiliary battery, throttle Wi-Fi power when vehicle is silent, and configure quiet hours
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {powerGate.hasValid12vReading && powerGate.vbatVolts !== null && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold border ${
                      powerGate.is12vGated
                        ? 'bg-danger-soft text-danger border-danger/45'
                        : 'bg-success-soft text-success border-success/35'
                    }`}
                  >
                    {powerGate.is12vGated ? <BatteryWarning className="w-3 h-3" /> : <Battery className="w-3 h-3" />}
                    <span>{powerGate.vbatVolts.toFixed(1)}V</span>
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                    powerGate.isLowPowerTier
                      ? 'bg-warning-soft text-warning-soft-foreground border-warning/45'
                      : 'bg-surface-secondary text-muted border-border'
                  }`}
                >
                  <span>Tier: {powerGate.powerTierLabel}</span>
                </span>
              </div>
            </div>

            {powerGate.isGated && powerGate.badgeText && (
              <div
                className={`p-3 rounded-xl border flex items-center gap-2.5 text-xs font-semibold ${
                  powerGate.is12vGated
                    ? 'bg-danger-soft text-danger-soft-foreground border-danger/40'
                    : 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                }`}
              >
                <BatteryWarning className={`w-4 h-4 shrink-0 ${powerGate.is12vGated ? 'text-danger' : 'text-warning'}`} />
                <span>{powerGate.badgeText}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* 12V Battery Cutoff Gate */}
              <div className="p-3.5 rounded-xl border border-border bg-surface-secondary space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-warning" />
                    <span className="text-xs font-semibold text-foreground">12V Cutoff Gate</span>
                  </div>
                  <span className="text-xs font-mono font-bold text-warning">
                    {(localPrefs.min_12v_gate_voltage ?? 12.2).toFixed(1)} V
                  </span>
                </div>
                <p className="text-[10px] text-muted leading-relaxed">
                  Halts all active UDS diagnostic requests and suspends wake cycles if 12V drops below this voltage.
                </p>
                <div className="pt-1">
                  <Slider
                    minValue={11.5}
                    maxValue={12.8}
                    step={0.1}
                    value={localPrefs.min_12v_gate_voltage ?? 12.2}
                    onChange={val => {
                      const num = typeof val === 'number' ? val : val[0];
                      handleSavePreferences({ min_12v_gate_voltage: num });
                    }}
                    aria-label="12V Cutoff Gate Voltage"
                    className="w-full"
                  >
                    <Slider.Track className="h-1.5 bg-surface-tertiary rounded-full cursor-pointer relative">
                      <Slider.Fill className="bg-warning rounded-full h-full" />
                      <Slider.Thumb className="w-3.5 h-3.5 bg-warning border-2 border-surface rounded-full shadow cursor-grab active:cursor-grabbing focus:outline-none" />
                    </Slider.Track>
                  </Slider>
                </div>
              </div>

              {/* Quiet / Offline Hours */}
              <div className="p-3.5 rounded-xl border border-border bg-surface-secondary space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Moon className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                    <span className="text-xs font-semibold text-foreground">Quiet / Offline Hours</span>
                  </div>
                  <Switch
                    isSelected={localPrefs.quiet_hours_enabled}
                    onChange={(isSelected) =>
                      handleSavePreferences({ quiet_hours_enabled: isSelected })
                    }
                    size="sm"
                    aria-label="Quiet / Offline Hours"
                  >
                    <Switch.Content>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                      <span className="text-[10px] font-bold text-foreground">
                        {localPrefs.quiet_hours_enabled ? 'ENABLED' : 'DISABLED'}
                      </span>
                    </Switch.Content>
                  </Switch>
                </div>
                <p className="text-[10px] text-muted leading-relaxed">
                  Suspends all active vehicle polling overnight and optimizes low-power modem sleep.
                </p>
                {localPrefs.quiet_hours_enabled && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="time"
                      value={localPrefs.quiet_hours_start || '22:00'}
                      onChange={(e) => handleSavePreferences({ quiet_hours_start: e.target.value })}
                      className="px-2 py-1 rounded bg-surface-tertiary border border-border text-xs text-foreground font-mono"
                    />
                    <span className="text-xs text-muted">to</span>
                    <input
                      type="time"
                      value={localPrefs.quiet_hours_end || '07:00'}
                      onChange={(e) => handleSavePreferences({ quiet_hours_end: e.target.value })}
                      className="px-2 py-1 rounded bg-surface-tertiary border border-border text-xs text-foreground font-mono"
                    />
                  </div>
                )}
              </div>

              {/* Inactivity Sleep Delay */}
              <div className="p-3.5 rounded-xl border border-border bg-surface-secondary space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">Car-Off Sleep Timeout</span>
                  <span className="text-xs font-mono font-bold text-accent">
                    {localPrefs.uds_sleep_delay_sec ?? 10}s
                  </span>
                </div>
                <p className="text-[10px] text-muted leading-relaxed">
                  Delay after CAN traffic stops before halting UDS and entering modem sleep.
                </p>
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="range"
                    min="5"
                    max="60"
                    step="5"
                    value={localPrefs.uds_sleep_delay_sec ?? 10}
                    onChange={(e) =>
                      handleSavePreferences({ uds_sleep_delay_sec: parseInt(e.target.value, 10) })
                    }
                    className="w-full accent-[var(--accent)] cursor-pointer h-1.5 bg-surface-tertiary rounded-lg"
                  />
                </div>
              </div>

              {/* Awake Polling Interval */}
              <div className="p-3.5 rounded-xl border border-border bg-surface-secondary space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">Awake Polling Interval</span>
                  <span className="text-xs font-mono font-bold text-accent">
                    {localPrefs.uds_awake_interval_sec ?? 15}s
                  </span>
                </div>
                <p className="text-[10px] text-muted leading-relaxed">
                  Frequency of high-voltage BMS UDS queries while awake and parked (<code className="font-mono">0 km/h</code>, safe gear gate) or during stationary AC/DC charging; suppressed while driving.
                </p>
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="range"
                    min="5"
                    max="60"
                    step="5"
                    value={localPrefs.uds_awake_interval_sec ?? 15}
                    onChange={(e) =>
                      handleSavePreferences({ uds_awake_interval_sec: parseInt(e.target.value, 10) })
                    }
                    className="w-full accent-[var(--accent)] cursor-pointer h-1.5 bg-surface-tertiary rounded-lg"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* System Timezone & Clock Configuration */}
          <div className="can-do-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                  <Clock className="w-4 h-4 text-accent" />
                  System Timezone & Clock
                </h4>
                <p className="text-[11px] text-muted mt-0.5">
                  Controls scheduled automations, quiet hours evaluation, and live device timestamps
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onPress={handleSyncTime}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-accent-soft text-accent-soft-foreground border border-accent/40 hover:opacity-90 transition w-fit"
                aria-label="Synchronize time and timezone from your browser"
              >
                <Clock className="w-3.5 h-3.5 text-accent" />
                <span>Sync Time from Browser</span>
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-3.5 rounded-xl border border-border bg-surface-secondary space-y-2">
                <label className="block text-xs font-semibold text-foreground">Device Timezone</label>
                <p className="text-[10px] text-muted leading-relaxed">
                  Used by the ESP32 coprocessor for local daylight savings and time schedule rules.
                </p>
                <select
                  value={localPrefs.timezone || status?.timezone || 'US/Pacific'}
                  onChange={(e) => {
                    const newTz = e.target.value;
                    handleSavePreferences({ timezone: newTz });
                    fetch(getApiUrl('/api/system/time'), {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ epoch: Math.floor(Date.now() / 1000), timezone: newTz })
                    }).then(() => fetchStatus());
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-surface-tertiary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                >
                  {STANDARD_TIMEZONES.map((tz) => (
                    <option key={tz.id} value={tz.id}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="p-3.5 rounded-xl border border-border bg-surface-secondary flex flex-col justify-center text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-muted">Device Clock:</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded font-bold border ${status?.time_synced ? 'bg-success-soft text-success-soft-foreground border-success/40' : 'bg-warning-soft text-warning-soft-foreground border-warning/40'}`}>
                    {status?.time_synced ? 'SYNCHRONIZED' : 'PENDING'}
                  </span>
                </div>
                <div className="font-mono text-accent font-bold text-sm">
                  {status?.system_time || 'Unsynchronized'}
                </div>
                <div className="text-[10px] text-muted">
                  Active Zone: <strong className="text-foreground">{getTimezoneLabel(status?.timezone || localPrefs.timezone)}</strong>
                </div>
              </div>
            </div>
          </div>

          {/* Dashboard & Bench Simulation Settings */}
          <div className="can-do-card p-4 sm:p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                  <Car className="w-4 h-4 text-accent" />
                  Dashboard Preview & Bench Simulation
                </h4>
                <p className="text-[11px] text-muted mt-0.5">
                  Load sample EV6 telemetry on the Dashboard tab when offline (automatically paused if live CAN frames arrive)
                </p>
              </div>
              <Switch
                id="settings-demo-telemetry-switch"
                isSelected={Boolean(localPrefs.demo_telemetry_enabled)}
                onChange={(isSelected) => {
                  handleSavePreferences({ demo_telemetry_enabled: isSelected });
                  showNotice(isSelected ? 'Dashboard demo telemetry enabled' : 'Dashboard demo telemetry cleared', 'info');
                }}
                size="sm"
                aria-label="Toggle Dashboard Demo Telemetry"
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  <span className="text-xs font-semibold text-foreground">
                    {localPrefs.demo_telemetry_enabled ? 'Demo Telemetry ON' : 'Demo Telemetry OFF'}
                  </span>
                </Switch.Content>
              </Switch>
            </div>
          </div>

          {/* Credential Security (Hardware NVS Encryption) & One-Click Setup Backup/Restore */}
          <DeviceSecurityBackupSection
            status={status}
            connected={connected}
            getApiUrl={getApiUrl}
            preferences={localPrefs}
            automationRules={automationRules}
            onUpdatePreferences={(updated) => {
              const next = saveUserPreferences(updated);
              setLocalPrefs(next);
              if (onUpdatePreferences) onUpdatePreferences(updated);
            }}
            onPullAutomationsFromDevice={onPullAutomationsFromDevice}
            onRefreshDevice={async () => {
              await Promise.all([fetchStatus(), fetchWifi(), fetchMqtt()]);
            }}
            onTriggerReboot={(title, message) => {
              setRebootModalInfo({ title, message });
              setIsRebootModalOpen(true);
            }}
            showNotice={showNotice}
          />

          {/* Manual Binary Upload */}
          <div className="can-do-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                  <Upload className="w-4 h-4 text-accent" />
                  Manual Firmware Binary Flash
                </h4>
                <p className="text-[11px] text-muted mt-0.5">
                  Flash a custom or release ESP32 binary directly over Wi-Fi without a USB cable
                </p>
              </div>

              {updateResult?.assets.firmware_url && (
                <a
                  href={updateResult.assets.firmware_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-accent border border-accent/40 text-xs font-semibold shrink-0 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isS3Device ? 'Download Latest S3 .bin' : 'Download Latest WiCAN .bin'}</span>
                </a>
              )}
            </div>

            <form onSubmit={handleOtaUpload} className="space-y-4 max-w-lg">
              <div className="p-4 rounded-xl border-2 border-dashed border-border hover:border-accent transition-colors text-center bg-surface-secondary">
                <Upload className="w-6 h-6 text-accent mx-auto mb-1.5" />
                <div className="text-xs font-semibold text-foreground">
                  {otaFile ? otaFile.name : 'Select firmware binary (.bin)'}
                </div>
                {otaFile && (
                  <div className="text-[10px] text-muted font-mono mt-0.5">
                    Size: {Math.round(otaFile.size / 1024)} KB
                  </div>
                )}
                <input
                  type="file"
                  accept=".bin"
                  onChange={(e) => setOtaFile(e.target.files?.[0] || null)}
                  className="mt-2 block w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-border file:text-xs file:font-semibold file:bg-surface-tertiary file:text-accent hover:file:bg-default-hover cursor-pointer"
                />
              </div>

              {otaUploading && (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs font-mono text-muted">
                    <span>Uploading Image...</span>
                    <span>{otaProgress}%</span>
                  </div>
                  <div className="w-full bg-surface-tertiary rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-accent h-2 rounded-full transition-all duration-300"
                      style={{ width: `${otaProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {otaStatus && (
                <div className="text-xs font-mono text-accent-soft-foreground bg-accent-soft p-2.5 rounded-lg border border-accent/30">
                  {otaStatus}
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                size="md"
                isDisabled={!otaFile || otaUploading}
                className="w-full py-2 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-bold text-xs transition shadow-sm"
              >
                {otaUploading ? 'Flashing Firmware...' : 'Flash Firmware Binary'}
              </Button>
            </form>
          </div>
        </div>
      )}

      {/* Rebooting Popup Modal */}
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
