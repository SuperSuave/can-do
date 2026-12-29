import React, { useState, useEffect, useMemo, useRef, Suspense, lazy } from 'react';
import { Catalog, Command, CommandRole, CommandOption, GitHubRepoConfig, Vehicle, getCommandContributors } from './types/catalog';
import { DEFAULT_CATALOG, normalizeCatalog, normalizeCommand } from './data/defaultCatalog';
import { validateCatalog, validateAutomationRules } from './utils/canValidator';
import {
  commandToAction,
  commandToCondition,
  commandToTrigger,
  exportToCandoJson,
  decompileAutomationRules,
  MAX_AUTOMATIONS_PAYLOAD_BYTES,
  getPayloadByteLength
} from './utils/automationConverters';
import { resolveVariant, formatCommandForCatalog, getAutomationQueueKey } from './utils/catalogUtils';
import { getAmbientColorHex } from './utils/cockpitDecoders';
import { deviceWs } from './services/deviceWs';
import { remoteMqtt } from './services/remoteMqtt';
import {
  STORAGE_KEY_CATALOG_DIRTY,
  CatalogSyncQueue,
  CatalogSyncStatus,
  createCatalogSyncQueue,
  shouldSkipStartupCatalogFetch,
} from './services/catalogSync';
import { getSavedRepoConfig, saveRepoConfig } from './utils/githubHelper';
import { isRunningOnDevice, resolveDeviceBaseUrl } from './utils/hostUtils';
import { normalizeTimezoneId } from './utils/timezone';
import { CommandFilter } from './components/CommandFilter';
import { CommandCard } from './components/CommandCard';
import { ExportDropdown } from './components/ExportDropdown';
import { GroupedCommandView } from './components/GroupedCommandView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CanDoLogo } from './components/CanDoLogo';
import { GlobalStatusRibbon } from './components/GlobalStatusRibbon';
import { RelayDiscoveryPrompt } from './components/relays/RelayDiscoveryPrompt';
import { Tabs, Button, CloseButton, Chip, Badge } from '@heroui/react';
import type { ExportFormat } from './components/ExportModal';
import {
  buildVehicleWithOverrides,
  resolveEffectiveVehicleFeatures,
} from './utils/featureOverrides';
import {
  SystemStatusSnapshot,
  extractWiringFromSystemStatus,
} from './utils/systemStatus';
import { CatalogBusFilterValue, commandMatchesBusFilter } from './utils/busTopology';

// Code-split dynamic imports with automatic single retry for transient chunk/HMR failures
function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError/i.test(msg);
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(() =>
    factory().catch(async (err) => {
      if (!isChunkLoadError(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 400));
      return factory();
    })
  );
}

const AutomationBuilder = lazyWithRetry(() => import('./components/AutomationBuilder').then(m => ({ default: m.AutomationBuilder })));
const DeviceDashboard = lazyWithRetry(() => import('./components/DeviceDashboard').then(m => ({ default: m.DeviceDashboard })));
const VehicleDashboard = lazyWithRetry(() => import('./components/VehicleDashboard').then(m => ({ default: m.VehicleDashboard })));
const VehiclesTab = lazyWithRetry(() => import('./components/VehiclesTab').then(m => ({ default: m.VehiclesTab })));
const CommandDetailModal = lazyWithRetry(() => import('./components/CommandDetailModal').then(m => ({ default: m.CommandDetailModal })));
const CommandEditorModal = lazyWithRetry(() => import('./components/CommandEditorModal').then(m => ({ default: m.CommandEditorModal })));
const OnboardingWizardModal = lazyWithRetry(() => import('./components/OnboardingWizardModal').then(m => ({ default: m.OnboardingWizardModal })));
const NetworkSwitchModal = lazyWithRetry(() => import('./components/NetworkSwitchModal').then(m => ({ default: m.NetworkSwitchModal })));
const CatalogHealthModal = lazyWithRetry(() => import('./components/CatalogHealthModal').then(m => ({ default: m.CatalogHealthModal })));
const CategoryManagerModal = lazyWithRetry(() => import('./components/CategoryManagerModal').then(m => ({ default: m.CategoryManagerModal })));
const ExportModal = lazyWithRetry(() => import('./components/ExportModal').then(m => ({ default: m.ExportModal })));
const ImportModal = lazyWithRetry(() => import('./components/ImportModal').then(m => ({ default: m.ImportModal })));
const ContributeModal = lazyWithRetry(() => import('./components/ContributeModal').then(m => ({ default: m.ContributeModal })));
import {
  UserPreferences,
  FeatureOverridesConfig,
  getUserPreferences,
  normalizeCanTopology,
  normalizeRemoteClimateHandoff,
  saveUserPreferences,
  saveUserPreferencesImmediate,
  saveUserPreferencesLocalOnly,
  fetchDevicePreferences,
} from './types/settings';
import {
  NetworkSwitchSession,
  OnboardingWifiConfig,
  WifiSwitchWsEvent,
  createNetworkSwitchSession,
  detectSoftApConnection,
  normalizeApMode,
  reconcileWsWifiSwitchEvent,
  resolveMdnsHost,
} from './utils/networkSwitch';
import { 
  AutomationRule, 
  AutomationSettings, 
  AutomationTrigger, 
  AutomationAction 
} from './types/automation';
import { 
  DEFAULT_AUTOMATION_RULES, 
  DEFAULT_AUTOMATION_SETTINGS 
} from './data/defaultAutomations';
import {
  Sparkles,
  GitBranch,
  ShieldCheck,
  Search,
  Plus,
  ArrowUpRight,
  Info,
  Upload,
  Download,
  Github,
  AlertTriangle,
  RefreshCw,
  Zap,
  Car,
  Layers,
  Radio,
  Gauge,
  X,
  Sun,
  Moon
} from 'lucide-react';

const STORAGE_KEY_CATALOG = 'can_do_catalog_data';
const STORAGE_KEY_DRAFT_ADDED = 'can_do_draft_added';
const STORAGE_KEY_DRAFT_MODIFIED = 'can_do_draft_modified';
const STORAGE_KEY_DRAFT_ADDED_VEHICLES = 'can_do_draft_added_vehicles';
const STORAGE_KEY_DRAFT_MODIFIED_VEHICLES = 'can_do_draft_modified_vehicles';
const STORAGE_KEY_DISCOVERED_FEATURES = 'can_do_discovered_features';
const STORAGE_KEY_AUTOMATIONS_RULES = 'can_do_automation_rules';
const STORAGE_KEY_AUTOMATIONS_SETTINGS = 'can_do_automation_settings';
const STORAGE_KEY_THEME = 'theme';
const STORAGE_KEY_CAN_DO_THEME = 'can_do_theme';
const STORAGE_KEY_ACTIVE_MAIN_TAB = 'can_do_active_main_tab';
const STORAGE_KEY_CATALOG_SUB_TAB = 'can_do_catalog_sub_tab';

export default function App() {
  // Theme state ('light' | 'dark')
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_THEME) || localStorage.getItem(STORAGE_KEY_CAN_DO_THEME);
      if (saved === 'light' || saved === 'dark') {
        return saved;
      }
      if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
        return 'light';
      }
    } catch (e) {
      console.error('Failed to load theme from localStorage', e);
    }
    return 'dark';
  });

  useEffect(() => {
    try {
      document.documentElement.setAttribute('data-theme', theme);
      if (theme === 'dark') {
        document.documentElement.classList.add('dark');
        document.documentElement.classList.remove('light');
      } else {
        document.documentElement.classList.add('light');
        document.documentElement.classList.remove('dark');
      }
      localStorage.setItem(STORAGE_KEY_THEME, theme);
      localStorage.setItem(STORAGE_KEY_CAN_DO_THEME, theme);
    } catch (e) {
      console.error('Failed to persist theme to localStorage', e);
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'light' ? 'dark' : 'light'));
  };

  // Ambient Mood Lighting state (synced with 0x455 CAN frames and VehicleDashboard widget)
  const [ambientColor, setAmbientColor] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('cando_ambient_color');
      if (saved) return saved;
    } catch {}
    return 'Color 24: Deep Purple / Violet';
  });
  const [ambientBrightness, setAmbientBrightness] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('cando_ambient_brightness');
      if (saved !== null) return parseInt(saved, 10);
    } catch {}
    return 7;
  });

  const activeAmbientHex = useMemo(() => getAmbientColorHex(ambientColor), [ambientColor]);

  const handleAmbientColorChange = (nextColor: string) => {
    setAmbientColor(nextColor);
    try {
      localStorage.setItem('cando_ambient_color', nextColor);
    } catch {}
  };

  const handleAmbientBrightnessChange = (nextBrightness: number) => {
    setAmbientBrightness(nextBrightness);
    try {
      localStorage.setItem('cando_ambient_brightness', String(nextBrightness));
    } catch {}
  };

  // Two-header architecture:
  // 1) Normal in-flow static <header> (native compositor scrolling, zero JS overhead per frame).
  // 2) Fixed drop-down bar with slight blur, shown after 120px upward scroll deep on the page
  //    and hidden purely by scroll Y-position (hides on downward scroll, or once back at scrollY <= 4).
  const staticHeaderRef = useRef<HTMLElement | null>(null);
  const headerHeightRef = useRef(0);
  const lastScrollYRef = useRef(0);
  const upScrollAccumRef = useRef(0);
  const isDropHeaderVisibleRef = useRef(false);
  const isAtTopHandOffRef = useRef(true);

  const [isDropHeaderVisible, setIsDropHeaderVisible] = useState(false);
  const [isAtTopHandOff, setIsAtTopHandOff] = useState(true);

  const setDropVisible = (visible: boolean, atTop = false) => {
    if (atTop !== isAtTopHandOffRef.current) {
      isAtTopHandOffRef.current = atTop;
      setIsAtTopHandOff(atTop);
    }
    if (visible !== isDropHeaderVisibleRef.current) {
      isDropHeaderVisibleRef.current = visible;
      setIsDropHeaderVisible(visible);
    }
  };

  useEffect(() => {
    const el = staticHeaderRef.current;
    if (!el || typeof window === 'undefined') return;

    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) headerHeightRef.current = h;
    };
    measure();

    window.addEventListener('resize', measure, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    lastScrollYRef.current = Math.max(0, window.scrollY || 0);

    const handleScroll = () => {
      const currentY = Math.max(0, window.scrollY || 0);
      const delta = currentY - lastScrollYRef.current;
      lastScrollYRef.current = currentY;

      const h = headerHeightRef.current || 68;
      if (currentY <= 4) {
        upScrollAccumRef.current = 0;
        setDropVisible(false, true);
        return;
      }

      const minDropY = Math.max(h + 140, 220);
      if (currentY <= minDropY) {
        upScrollAccumRef.current = 0;
        if (delta >= 6 && isDropHeaderVisibleRef.current) {
          setDropVisible(false, false);
        }
        return;
      }

      if (delta > 0) {
        upScrollAccumRef.current = 0;
        if (delta >= 6 && isDropHeaderVisibleRef.current) {
          setDropVisible(false, false);
        }
      } else if (delta < 0) {
        upScrollAccumRef.current += -delta;
        if (upScrollAccumRef.current >= 120) {
          setDropVisible(true, false);
        }
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Page visibility state (suspends background tasks and polling when tab is hidden)
  const [isPageVisible, setIsPageVisible] = useState<boolean>(() => {
    return typeof document !== 'undefined' ? !document.hidden : true;
  });

  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsPageVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // 1. Core catalog state (Strictly from /catalog/can_do_catalog.json)
  const [catalog, setCatalog] = useState<Catalog>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_CATALOG);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed.commands) && Array.isArray(parsed.vehicles)) {
          return normalizeCatalog(parsed);
        }
      }
    } catch (e) {
      console.error('Failed to load catalog from localStorage', e);
    }
    return DEFAULT_CATALOG;
  });
  const catalogRef = useRef<Catalog>(catalog);
  catalogRef.current = catalog;
  const needsCatalogDecompileRef = useRef<boolean>(catalog.commands.length === 0);
  const catalogSyncQueueRef = useRef<CatalogSyncQueue | null>(null);
  const catalogSyncVersionRef = useRef<number>(0);
  const catalogSyncResetTimerRef = useRef<number | null>(null);
  const [catalogSyncStatus, setCatalogSyncStatus] = useState<CatalogSyncStatus>('idle');
  const [catalogSyncError, setCatalogSyncError] = useState<string | null>(null);
  const [isCatalogDirty, setIsCatalogDirty] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_CATALOG_DIRTY) === 'true';
    } catch {
      return false;
    }
  });

  const activeMainTabRef = useRef<'dashboard' | 'automations' | 'catalog' | 'device'>('dashboard');

  // Listen to live ambient_light entity states across all tabs
  useEffect(() => {
    const unsubscribe = deviceWs.subscribe(data => {
      // While VehicleDashboard is mounted, it owns ambient WS reconciliation (with OptimisticHoldTracker)
      // and propagates accepted updates back up via onAmbientColorChange / onAmbientBrightnessChange.
      if (activeMainTabRef.current === 'dashboard') {
        return;
      }
      if (data.type === 'state' && (data as any).entity && (data as any).state) {
        const entity = (data as any).entity as string;
        const stateStr = String((data as any).state);
        if (entity === 'ambient_light_colors' || entity === 'ambient_mood_lighting') {
          handleAmbientColorChange(stateStr);
        } else if (entity === 'ambient_light_brightness') {
          const match = stateStr.match(/(\d+)/);
          if (match) {
            handleAmbientBrightnessChange(parseInt(match[1], 10));
          } else if (stateStr.toLowerCase().includes('off')) {
            handleAmbientBrightnessChange(0);
          }
        }
      }
    });
    return () => {
      unsubscribe();
    };
  }, []);

  // 2. Draft contribution tracking (Commands)
  const [draftAddedIds, setDraftAddedIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DRAFT_ADDED);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [draftModifiedIds, setDraftModifiedIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DRAFT_MODIFIED);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // 2b. Draft contribution tracking (Vehicles)
  const [draftAddedVehicleIds, setDraftAddedVehicleIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DRAFT_ADDED_VEHICLES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [draftModifiedVehicleIds, setDraftModifiedVehicleIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DRAFT_MODIFIED_VEHICLES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // 2c. Discovered features repository
  const [discoveredFeatures, setDiscoveredFeatures] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DISCOVERED_FEATURES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // 3. GitHub repository configuration
  const [repoConfig, setRepoConfig] = useState<GitHubRepoConfig>(() => getSavedRepoConfig());

  // 4. Navigation & Modals state with full refresh persistence and URL hash sync
  const [activeMainTab, setActiveMainTab] = useState<'dashboard' | 'automations' | 'catalog' | 'device'>(() => {
    try {
      if (typeof window !== 'undefined' && window.location.hash) {
        const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
        if (hash === 'vehicles') return 'catalog';
        if (['dashboard', 'automations', 'catalog', 'device'].includes(hash)) {
          return hash as 'dashboard' | 'automations' | 'catalog' | 'device';
        }
      }
      const saved = localStorage.getItem(STORAGE_KEY_ACTIVE_MAIN_TAB);
      if (saved && ['dashboard', 'automations', 'catalog', 'device'].includes(saved)) {
        return saved as 'dashboard' | 'automations' | 'catalog' | 'device';
      }
    } catch (e) {
      console.error('Failed to load activeMainTab from storage', e);
    }
    return 'dashboard';
  });
  activeMainTabRef.current = activeMainTab;

  const [catalogSubTab, setCatalogSubTab] = useState<'messages' | 'vehicles'>(() => {
    try {
      if (typeof window !== 'undefined' && window.location.hash) {
        const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
        if (hash === 'vehicles') return 'vehicles';
      }
      const saved = localStorage.getItem(STORAGE_KEY_CATALOG_SUB_TAB);
      if (saved === 'messages' || saved === 'vehicles') {
        return saved;
      }
    } catch (e) {
      console.error('Failed to load catalogSubTab from storage', e);
    }
    return 'messages';
  });
  const [deviceFocusSection, setDeviceFocusSection] = useState<'wiring' | 'power' | 'vehicle' | 'wifi' | null>(null);
  const handleNavigateToBusWiring = () => {
    setDeviceFocusSection('wiring');
    setActiveMainTab('device');
  };
  const handleNavigateToPowerSettings = () => {
    setDeviceFocusSection('power');
    setActiveMainTab('device');
  };
  const handleNavigateToWifiSettings = () => {
    setDeviceFocusSection('wifi');
    setActiveMainTab('device');
  };

  // Persist active tab to localStorage and sync to URL hash
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_ACTIVE_MAIN_TAB, activeMainTab);
      localStorage.setItem(STORAGE_KEY_CATALOG_SUB_TAB, catalogSubTab);
      if (typeof window !== 'undefined') {
        const targetHash = activeMainTab === 'catalog' && catalogSubTab === 'vehicles' ? '#vehicles' : `#${activeMainTab}`;
        if (window.location.hash !== targetHash) {
          window.history.replaceState(null, '', targetHash);
        }
      }
    } catch {}
  }, [activeMainTab, catalogSubTab]);

  // Support browser Back/Forward navigation between sections
  useEffect(() => {
    const handleHashChange = () => {
      if (typeof window === 'undefined') return;
      const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
      if (hash === 'vehicles') {
        setActiveMainTab('catalog');
        setCatalogSubTab('vehicles');
      } else if (['dashboard', 'automations', 'catalog', 'device'].includes(hash)) {
        setActiveMainTab(hash as 'dashboard' | 'automations' | 'catalog' | 'device');
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handleSetMainTab = (tab: 'dashboard' | 'automations' | 'catalog' | 'device' | 'vehicles') => {
    if (tab === 'vehicles') {
      setActiveMainTab('catalog');
      setCatalogSubTab('vehicles');
    } else {
      setActiveMainTab(tab);
    }
  };
  const [selectedCommand, setSelectedCommand] = useState<Command | null>(null);
  const [editingCommand, setEditingCommand] = useState<Command | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isContributeOpen, setIsContributeOpen] = useState(false);
  const [trimFeedbackVehicle, setTrimFeedbackVehicle] = useState<Vehicle | null>(null);
  const [isHealthOpen, setIsHealthOpen] = useState(false);
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [exportModalFormat, setExportModalFormat] = useState<ExportFormat>('dbc');

  const [liveSystemStatus, setLiveSystemStatus] = useState<SystemStatusSnapshot | null>(null);

  const refreshLiveSystemStatus = React.useCallback(async () => {
    try {
      const base = resolveDeviceBaseUrl(localStorage.getItem('cando_device_host'));
      const res = await fetch(`${base}/api/system/status`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) {
        setLiveSystemStatus(null);
        return;
      }
      const text = await res.text();
      if (!text.trim().startsWith('{')) {
        setLiveSystemStatus(null);
        return;
      }
      const data = JSON.parse(text);
      if (data && typeof data === 'object') {
        setLiveSystemStatus(data as SystemStatusSnapshot);
      }
    } catch {
      setLiveSystemStatus(null);
    }
  }, []);

  useEffect(() => {
    refreshLiveSystemStatus();
    const handleStatusChanged = () => {
      refreshLiveSystemStatus();
    };
    window.addEventListener('cando:status-changed', handleStatusChanged);
    if (!isPageVisible) {
      return () => {
        window.removeEventListener('cando:status-changed', handleStatusChanged);
      };
    }
    const interval = window.setInterval(refreshLiveSystemStatus, 5000);
    return () => {
      window.removeEventListener('cando:status-changed', handleStatusChanged);
      window.clearInterval(interval);
    };
  }, [isPageVisible, refreshLiveSystemStatus]);

  // 4b. Automation Builder state & Selected Commands
  const [automationRules, setAutomationRules] = useState<AutomationRule[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_AUTOMATIONS_RULES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const migrated = parsed.map((rule: AutomationRule) => ({
            ...rule,
            triggers: (rule.triggers || []).map(trig => {
              const srcId = trig.source_command_id;
              if (trig.id === 'trig_menu_ok' || (!srcId && trig.can_id === '0x448')) {
                return {
                  ...trig,
                  source_command_id: srcId || 'sw_menu',
                  source_command_name: trig.source_command_name || 'Menu / OK Button',
                  option_label: trig.option_label || 'Menu OK / Press'
                };
              }
              return trig;
            }),
            actions: (rule.actions || []).map(act => {
              const srcId = act.source_command_id || act.entity_id;
              const chosenCommand = act.command || act.option_label;
              if (
                act.type !== 'cycle_entity' &&
                (act.id === 'act_cool_driver_seat' ||
                  ((act.entity_id === 'drivers_seat_comfort' || srcId === 'drivers_seat_comfort') &&
                    (!act.type || act.type === 'entity_command' || !act.can_id)))
              ) {
                return {
                  ...act,
                  type: 'can_tx',
                  can_id: act.can_id || '0x4A2',
                  bus: act.bus ?? 0,
                  payload: act.payload || { D5: '0x4F' },
                  repeat: act.repeat || 3,
                  delay_ms: act.delay_ms !== undefined ? act.delay_ms : 20,
                  source_command_id: srcId || 'drivers_seat_comfort',
                  source_command_name: act.source_command_name || 'Driver Seat Comfort',
                  entity_id: act.entity_id || 'drivers_seat_comfort',
                  command: chosenCommand || 'Medium Cool',
                  option_label: act.option_label || chosenCommand || 'Medium Cool',
                  popup_message: act.popup_message || 'Driver Seat: Cool Med'
                };
              }
              if (act.type === 'entity_command') {
                return {
                  ...act,
                  type: 'can_tx'
                };
              }
              return act;
            })
          }));
          return decompileAutomationRules(migrated, catalog);
        }
      }
    } catch (e) {
      console.error('Failed to load automation rules from storage', e);
    }
    if ((DEFAULT_CATALOG as any).automations && Array.isArray((DEFAULT_CATALOG as any).automations) && (DEFAULT_CATALOG as any).automations.length > 0) {
      return decompileAutomationRules((DEFAULT_CATALOG as any).automations, catalog);
    }
    return decompileAutomationRules(DEFAULT_AUTOMATION_RULES, catalog);
  });

  const [automationSettings, setAutomationSettings] = useState<AutomationSettings>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_AUTOMATIONS_SETTINGS);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error('Failed to load automation settings from storage', e);
    }
    return DEFAULT_AUTOMATION_SETTINGS;
  });

  const [automationQueue, setAutomationQueue] = useState<
    { key: string; command: Command; role?: CommandRole; option?: CommandOption }[]
  >([]);

  const queuedAutomationKeys = useMemo(
    () => new Set(automationQueue.map(item => item.key)),
    [automationQueue]
  );

  // Save automations to localStorage on change
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_AUTOMATIONS_RULES, JSON.stringify(automationRules));
    } catch (e) {
      console.error('Failed to persist automation rules', e);
    }
  }, [automationRules]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_AUTOMATIONS_SETTINGS, JSON.stringify(automationSettings));
    } catch (e) {
      console.error('Failed to persist automation settings', e);
    }
  }, [automationSettings]);


  // 5. Filters state
  const [search, setSearch] = useState('');
  const [selectedRole, setSelectedRole] = useState<CommandRole | 'all'>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('all');
  const [selectedSubcategories, setSelectedSubcategories] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'grid' | 'grouped'>('grouped');
  const [expandAllSignal, setExpandAllSignal] = useState<number>(0);
  const [collapseAllSignal, setCollapseAllSignal] = useState<number>(0);
  const [userPreferences, setUserPreferences] = useState<UserPreferences>(() => getUserPreferences());
  const [isOnboardingOpen, setIsOnboardingOpen] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('autostart') === '1') {
      return false;
    }
    return !getUserPreferences().onboarding_completed;
  });
  const [networkSwitchSession, setNetworkSwitchSession] = useState<NetworkSwitchSession | null>(null);
  const liveSystemStatusRef = useRef<SystemStatusSnapshot | null>(null);
  liveSystemStatusRef.current = liveSystemStatus;
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>(() => getUserPreferences().vehicle_id || 'all');
  const [selectedMake, setSelectedMake] = useState<string>('all');
  const [selectedModel, setSelectedModel] = useState<string>('all');
  const [selectedRegion, setSelectedRegion] = useState<string>('all');
  const [selectedFeature, setSelectedFeature] = useState<string>('all');
  const [selectedBus, setSelectedBus] = useState<CatalogBusFilterValue>('all');

  const selectedVehicle = useMemo(() => {
    return selectedVehicleId !== 'all' ? catalog.vehicles.find(v => v.id === selectedVehicleId) || null : null;
  }, [selectedVehicleId, catalog.vehicles]);

  const activeVehicleForPrefs = useMemo(() => {
    return selectedVehicle || catalog.vehicles.find(v => v.id === userPreferences.vehicle_id) || catalog.vehicles[0] || null;
  }, [selectedVehicle, catalog.vehicles, userPreferences.vehicle_id]);

  const effectiveEquippedFeatures = useMemo(() => {
    const overrides =
      activeVehicleForPrefs &&
      (!userPreferences.vehicle_id || activeVehicleForPrefs.id === userPreferences.vehicle_id)
        ? userPreferences.feature_overrides
        : undefined;
    return resolveEffectiveVehicleFeatures(activeVehicleForPrefs, overrides);
  }, [activeVehicleForPrefs, userPreferences.vehicle_id, userPreferences.feature_overrides]);

  const handleOpenContributeForTrim = (vehicle: Vehicle, overrides: FeatureOverridesConfig) => {
    setTrimFeedbackVehicle(buildVehicleWithOverrides(vehicle, overrides));
    setIsOnboardingOpen(false);
    setIsContributeOpen(true);
  };

  // Pull latest catalog from device (/catalog.json on-device) or static assets unless unsynced local edits exist
  useEffect(() => {
    let cancelled = false;
    const fetchCatalog = async () => {
      const hasLegacyDrafts =
        (localStorage.getItem(STORAGE_KEY_DRAFT_ADDED) || '[]') !== '[]' ||
        (localStorage.getItem(STORAGE_KEY_DRAFT_MODIFIED) || '[]') !== '[]' ||
        (localStorage.getItem(STORAGE_KEY_DRAFT_ADDED_VEHICLES) || '[]') !== '[]' ||
        (localStorage.getItem(STORAGE_KEY_DRAFT_MODIFIED_VEHICLES) || '[]') !== '[]';
      if (
        shouldSkipStartupCatalogFetch({
          dirtyFlag: localStorage.getItem(STORAGE_KEY_CATALOG_DIRTY),
          hasLegacyDrafts,
        })
      ) {
        return;
      }

      const endpoints = isRunningOnDevice()
        ? [
            '/catalog.json',
            `${import.meta.env.BASE_URL}catalog/can_do_catalog.json`,
            `${import.meta.env.BASE_URL}can_do_catalog.json`,
            '/catalog/can_do_catalog.json',
          ]
        : [
            `${import.meta.env.BASE_URL}catalog/can_do_catalog.json`,
            `${import.meta.env.BASE_URL}can_do_catalog.json`,
            '/catalog.json',
            '/catalog/can_do_catalog.json',
          ];

      for (const endpoint of endpoints) {
        if (cancelled) return;
        try {
          const res = await fetch(endpoint, { cache: 'no-store' });
          if (res.ok) {
            const data = await res.json();
            if (data && Array.isArray(data.commands) && Array.isArray(data.vehicles)) {
              if (!cancelled) {
                const normalized = normalizeCatalog(data);
                catalogRef.current = normalized;
                setCatalog(normalized);
                if (needsCatalogDecompileRef.current && normalized.commands.length > 0) {
                  needsCatalogDecompileRef.current = false;
                  setAutomationRules(prev => decompileAutomationRules(prev, normalized));
                }
                try {
                  localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(normalized));
                } catch {}
              }
              return;
            }
          }
        } catch {
          // Try next endpoint candidate
        }
      }

      // If all network endpoints fail and no catalog version set, ensure DEFAULT_CATALOG is loaded
      if (!cancelled) {
        setCatalog(prev => (prev?.commands?.length ? prev : DEFAULT_CATALOG));
      }
    };
    fetchCatalog();
    return () => {
      cancelled = true;
    };
  }, []);

  // Synchronize User Preferences directly from CAN Do device storage (resolves cross-device & force-refresh loss)
  // Defer slightly (250ms) to ensure catalog fetch & WS handshake complete without socket contention
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const devicePrefs = await fetchDevicePreferences();
        if (!cancelled && devicePrefs) {
          setUserPreferences(devicePrefs);
          if (devicePrefs.timezone) {
            setAutomationSettings(prev =>
              prev.timezone === devicePrefs.timezone ? prev : { ...prev, timezone: devicePrefs.timezone }
            );
          }
          if (devicePrefs.onboarding_completed) {
            setIsOnboardingOpen(false);
          }
          if (devicePrefs.vehicle_id && devicePrefs.vehicle_id !== 'all') {
            setSelectedVehicleId(devicePrefs.vehicle_id);
          }
        }
      } catch {
        // Device offline or unreachable
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  // Listen for unsolicited device-initiated Wi-Fi network switch events over WebSocket
  useEffect(() => {
    const unsubscribe = deviceWs.subscribe((msg) => {
      if (msg && msg.type === 'wifi_switch') {
        const wsMsg = msg as WifiSwitchWsEvent;
        const originHost =
          typeof window !== 'undefined' ? resolveDeviceBaseUrl() : 'http://192.168.4.1';
        const statusSnap = liveSystemStatusRef.current;
        setNetworkSwitchSession((prev) =>
          reconcileWsWifiSwitchEvent(prev, wsMsg, {
            originHost,
            deviceId: statusSnap?.device_id,
          })
        );
      }
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const handleCompleteOnboarding = async (
    prefs: UserPreferences,
    wifiConfig?: OnboardingWifiConfig | null
  ) => {
    // 1. Flush preferences to localStorage AND ESP32 flash BEFORE touching Wi-Fi
    const { preferences: saved } = await saveUserPreferencesImmediate(prefs);
    setUserPreferences(saved);
    if (saved.timezone) {
      setAutomationSettings(prev =>
        prev.timezone === saved.timezone ? prev : { ...prev, timezone: saved.timezone }
      );
      // Immediately sync device clock & timezone before Wi-Fi switch
      try {
        const baseUrl = resolveDeviceBaseUrl();
        await fetch(`${baseUrl}/api/system/time`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            epoch: Math.floor(Date.now() / 1000),
            timezone: saved.timezone,
          }),
          signal: AbortSignal.timeout(4000),
        });
      } catch {
        // Device offline or unreachable; timezone is still persisted in preferences.json
      }
    }
    if (prefs.vehicle_id && prefs.vehicle_id !== 'all') {
      setSelectedVehicleId(prefs.vehicle_id);
    }
    setIsOnboardingOpen(false);

    // 2. Only AFTER onboarding finishes, connect to the user-defined Wi-Fi network
    if (wifiConfig && wifiConfig.ssid) {
      const baseUrl = resolveDeviceBaseUrl();
      const initialSoftAp = detectSoftApConnection(baseUrl);
      const initialSession = createNetworkSwitchSession({
        source: 'onboarding',
        targetSsid: wifiConfig.ssid,
        wasOnSoftAp: initialSoftAp,
        deviceId: liveSystemStatusRef.current?.device_id,
        phase: 'saving',
      });
      setNetworkSwitchSession(initialSession);

      try {
        const res = await fetch(`${baseUrl}/api/wifi/networks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ssid: wifiConfig.ssid,
            password: wifiConfig.password,
            priority: wifiConfig.priority ?? 100,
            connect_now: true,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setNetworkSwitchSession((prev) =>
            prev
              ? {
                  ...prev,
                  phase: 'failed',
                  errorMessage:
                    data?.message ||
                    `Device rejected Wi-Fi credentials (HTTP ${res.status}).`,
                }
              : null
          );
          return;
        }

        const wasOnSoftAp = detectSoftApConnection(baseUrl, {
          ap_active: data?.ap_active,
          sta_connected: Boolean(data?.previous_ssid),
        });
        setNetworkSwitchSession((prev) =>
          prev
            ? {
                ...prev,
                phase: 'switching',
                previousSsid: data?.previous_ssid || prev.previousSsid,
                wasOnSoftAp,
                apMode: normalizeApMode(data?.ap_mode) || prev.apMode,
                mdnsHost:
                  resolveMdnsHost(data?.mdns_host, data?.device_id) || prev.mdnsHost,
              }
            : null
        );
      } catch (err: any) {
        setNetworkSwitchSession((prev) =>
          prev
            ? {
                ...prev,
                phase: 'failed',
                errorMessage:
                  err?.message
                    ? `Could not reach CAN Do to save Wi-Fi credentials (${err.message}).`
                    : 'Could not reach CAN Do to save Wi-Fi credentials. Ensure you are connected to CAN Do and try again from Wi-Fi Settings.',
              }
            : null
        );
      }
    }
  };

  const handleUpdatePreferences = (prefs: Partial<UserPreferences>) => {
    const saved = saveUserPreferences(prefs);
    setUserPreferences(saved);
    if (saved.timezone) {
      setAutomationSettings(prev =>
        prev.timezone === saved.timezone ? prev : { ...prev, timezone: saved.timezone }
      );
    }
    if (prefs.vehicle_id && prefs.vehicle_id !== 'all') {
      setSelectedVehicleId(prefs.vehicle_id);
    }
  };

  // Apply preferences pulled from device (or already persisted directly) without triggering an echo POST
  const handleSyncPreferencesFromDevice = React.useCallback((prefs: Partial<UserPreferences>) => {
    const saved = saveUserPreferencesLocalOnly(prefs);
    setUserPreferences(saved);
    if (saved.timezone) {
      setAutomationSettings(prev =>
        prev.timezone === saved.timezone ? prev : { ...prev, timezone: saved.timezone }
      );
    }
    if (prefs.vehicle_id && prefs.vehicle_id !== 'all') {
      setSelectedVehicleId(prefs.vehicle_id);
    }
  }, []);

  // Keep browser timezone aligned when liveSystemStatus reports the device's active timezone
  const lastStatusTzRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const deviceTz = normalizeTimezoneId(liveSystemStatus?.timezone);
    if (!deviceTz || deviceTz === lastStatusTzRef.current) return;
    lastStatusTzRef.current = deviceTz;
    if (userPreferences.timezone !== deviceTz) {
      handleSyncPreferencesFromDevice({ timezone: deviceTz });
    }
  }, [liveSystemStatus?.timezone, userPreferences.timezone, handleSyncPreferencesFromDevice]);

  // Keep Remote Climate drive-start handoff toggles aligned with live device status
  const lastStatusHandoffSigRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const rawHo = liveSystemStatus?.remote_climate_handoff;
    if (!rawHo) return;
    const norm = normalizeRemoteClimateHandoff(rawHo);
    const sig = JSON.stringify(norm);
    if (sig === lastStatusHandoffSigRef.current) return;
    lastStatusHandoffSigRef.current = sig;
    handleSyncPreferencesFromDevice({ remote_climate_handoff: norm });
  }, [liveSystemStatus?.remote_climate_handoff, handleSyncPreferencesFromDevice]);

  // Keep browser CAN wiring, MITM bridge state, and BLE relay bindings aligned with live device status
  // (recovers cleanly if initial /api/preferences raced with boot or another client changed wiring).
  const lastStatusWiringSigRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const wiring = extractWiringFromSystemStatus(liveSystemStatus);
    if (!wiring || wiring.signature === lastStatusWiringSigRef.current) return;
    lastStatusWiringSigRef.current = wiring.signature;
    const baseTopo = normalizeCanTopology(userPreferences.can_topology, userPreferences.mitm_bridge_enabled);
    handleSyncPreferencesFromDevice({
      can_topology: {
        ...baseTopo,
        can0: wiring.can0,
        can1: wiring.can1,
        ...(wiring.remote_buses !== undefined ? { remote_buses: wiring.remote_buses } : {}),
      },
      ...(wiring.mitm_bridge_enabled !== undefined
        ? { mitm_bridge_enabled: wiring.mitm_bridge_enabled }
        : {}),
    });
  }, [liveSystemStatus, userPreferences.can_topology, userPreferences.mitm_bridge_enabled, handleSyncPreferencesFromDevice]);

  // Keep browser CAN wiring, MITM bridge state, and BLE relay bindings aligned when connected via Remote MQTT
  const lastMqttWiringSigRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    return remoteMqtt.onStatusChange((snap) => {
      const wiring = snap.brokerConnected ? snap.deviceWiring : null;
      if (!wiring || wiring.signature === lastMqttWiringSigRef.current) return;
      lastMqttWiringSigRef.current = wiring.signature;
      const current = getUserPreferences();
      const baseTopo = normalizeCanTopology(current.can_topology, current.mitm_bridge_enabled);
      handleSyncPreferencesFromDevice({
        can_topology: {
          ...baseTopo,
          can0: wiring.can0,
          can1: wiring.can1,
          ...(wiring.remote_buses !== undefined ? { remote_buses: wiring.remote_buses } : {}),
        },
        ...(wiring.mitm_bridge_enabled !== undefined
          ? { mitm_bridge_enabled: wiring.mitm_bridge_enabled }
          : {}),
      });
    });
  }, [handleSyncPreferencesFromDevice]);

  // Sync to LocalStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(catalog));
    } catch (e) {
      console.error('Failed to persist catalog', e);
    }
  }, [catalog]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_DRAFT_ADDED, JSON.stringify(draftAddedIds));
  }, [draftAddedIds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_DRAFT_MODIFIED, JSON.stringify(draftModifiedIds));
  }, [draftModifiedIds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_DRAFT_ADDED_VEHICLES, JSON.stringify(draftAddedVehicleIds));
  }, [draftAddedVehicleIds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_DRAFT_MODIFIED_VEHICLES, JSON.stringify(draftModifiedVehicleIds));
  }, [draftModifiedVehicleIds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_DISCOVERED_FEATURES, JSON.stringify(discoveredFeatures));
  }, [discoveredFeatures]);

  const handleUpdateRepoConfig = (newConfig: GitHubRepoConfig) => {
    setRepoConfig(newConfig);
    saveRepoConfig(newConfig);
  };

  // Validation report
  const validationReport = useMemo(() => validateCatalog(catalog), [catalog]);

  // Filtered commands list
  const filteredCommands = useMemo(() => {
    const q = search.trim().toLowerCase();
    const selectedVehicle =
      selectedVehicleId !== 'all'
        ? catalog.vehicles.find(v => v.id === selectedVehicleId)
        : null;

    // Helper: test if a command is compatible with a vehicle specification
    const isCmdCompatible = (cmd: Command, v: Vehicle): boolean => {
      // 1. Hardware feature check (applies user trim feature overrides when matching saved vehicle)
      if (cmd.requires_feature) {
        const effectiveFeatures =
          v.id === userPreferences.vehicle_id
            ? resolveEffectiveVehicleFeatures(v, userPreferences.feature_overrides)
            : new Set(v.features || []);
        if (!effectiveFeatures.has(cmd.requires_feature)) {
          return false;
        }
      }
      // 2. Platform / Family tag check
      if (cmd.tags && cmd.tags.length > 0) {
        const isEgmpVehicle =
          v.id.includes('egmp') ||
          v.family.includes('egmp') ||
          v.family.includes('ioniq') ||
          v.family.includes('ev6') ||
          v.family.includes('gv60');

        const matchesTag = cmd.tags.some(t => {
          if (t === 'all_egmp') return isEgmpVehicle;
          if (t === 'universal') return true;
          return v.id.includes(t) || v.family.includes(t);
        });

        if (!matchesTag) return false;
      }
      return true;
    };

    return catalog.commands.filter(cmd => {
      // Role filter
      if (selectedRole !== 'all' && !cmd.roles.includes(selectedRole)) {
        return false;
      }

      // Role-aware CAN Bus filter (All Buses, My Connected Buses, or individual bus)
      if (!commandMatchesBusFilter(cmd, selectedBus, selectedRole, userPreferences.can_topology)) {
        return false;
      }

      // Category filter
      if (selectedCategory !== 'all' && cmd.category !== selectedCategory) {
        return false;
      }

      // Subcategory / Subsystem filter
      if (selectedSubcategories.length > 0) {
        if (!cmd.subcategory || !selectedSubcategories.includes(cmd.subcategory)) {
          return false;
        }
      } else if (selectedSubcategory !== 'all' && cmd.subcategory !== selectedSubcategory) {
        return false;
      }

      // Equipment / Feature requirement filter
      if (selectedFeature !== 'all') {
        const matchesCmd = cmd.requires_feature === selectedFeature;
        const matchesOpts = cmd.options?.some(o => o.requires_feature === selectedFeature);
        if (!matchesCmd && !matchesOpts) {
          return false;
        }
      }

      // Vehicle compatibility filter
      if (selectedVehicle) {
        if (!isCmdCompatible(cmd, selectedVehicle)) {
          return false;
        }
      } else if (selectedMake !== 'all' || selectedModel !== 'all' || selectedRegion !== 'all') {
        // When filtering by Make, Model, or Region without a specific trim:
        const candidateVehicles = catalog.vehicles.filter(v => {
          if (selectedMake !== 'all' && v.make !== selectedMake) return false;
          if (selectedModel !== 'all' && v.model !== selectedModel) return false;
          if (selectedRegion !== 'all' && v.region !== selectedRegion) return false;
          return true;
        });

        if (candidateVehicles.length > 0) {
          const compatibleWithAny = candidateVehicles.some(v => isCmdCompatible(cmd, v));
          if (!compatibleWithAny) return false;
        }
      }

      // Search query (name, id, state_can_id, action_can_id, category, payloads)
      if (q) {
        const cmdName = cmd.name || cmd.ha_metadata?.name || cmd.id || '';
        const matchesName = cmdName.toLowerCase().includes(q);
        const matchesId = (cmd.id || '').toLowerCase().includes(q);
        const stateId = cmd.state_can_id || cmd.network?.state_can_id || '';
        const actionId = cmd.action_can_id || cmd.network?.action_can_id || '';
        const matchesCanId = stateId.toLowerCase().includes(q) || actionId.toLowerCase().includes(q);
        const matchesCategory = (cmd.category || '').toLowerCase().includes(q);
        const matchesSubcategory = (cmd.subcategory || '').toLowerCase().includes(q);
        const matchesFrom = typeof cmd.from_payload === 'string' ? cmd.from_payload.toLowerCase().includes(q) : false;
        const matchesTo = typeof cmd.to_payload === 'string' ? cmd.to_payload.toLowerCase().includes(q) : false;
        const matchesMatch = typeof cmd.match_payload === 'string' ? cmd.match_payload.toLowerCase().includes(q) : false;
        const matchesOptions = cmd.options?.some(
          o =>
            (o.label || '').toLowerCase().includes(q) ||
            (typeof o.payload === 'string' && o.payload.toLowerCase().includes(q)) ||
            (typeof o.match_payload === 'string' && o.match_payload.toLowerCase().includes(q)) ||
            (typeof o.to_payload === 'string' && o.to_payload.toLowerCase().includes(q)) ||
            (o.state_value !== undefined && String(o.state_value).toLowerCase().includes(q)) ||
            (o.description || '').toLowerCase().includes(q)
        );
        const cleanQ = q.replace(/^@/, '');
        const cmdContribs = getCommandContributors(cmd);
        const matchesContributor = cmdContribs.some(
          c =>
            (c.name && c.name.toLowerCase().includes(cleanQ)) ||
            (c.github && c.github.toLowerCase().includes(cleanQ)) ||
            (c.notes && c.notes.toLowerCase().includes(cleanQ)) ||
            (c.role && c.role.toLowerCase().includes(cleanQ))
        );
        const matchesHaDomain = (cmd.ha_domain || cmd.ha_metadata?.domain || '').toLowerCase().includes(q);
        const matchesMdi = (cmd.icon?.toLowerCase().includes(q) || cmd.mdi?.toLowerCase().includes(q));
        const matchesDeviceClass = cmd.device_class?.toLowerCase().includes(q);

        if (
          !matchesName &&
          !matchesId &&
          !matchesCanId &&
          !matchesCategory &&
          !matchesSubcategory &&
          !matchesFrom &&
          !matchesTo &&
          !matchesMatch &&
          !matchesOptions &&
          !matchesContributor &&
          !matchesHaDomain &&
          !matchesMdi &&
          !matchesDeviceClass
        ) {
          return false;
        }
      }

      return true;
    });
  }, [
    catalog,
    search,
    selectedRole,
    selectedCategory,
    selectedSubcategory,
    selectedSubcategories,
    selectedVehicleId,
    selectedMake,
    selectedModel,
    selectedRegion,
    selectedFeature,
    selectedBus,
    userPreferences.can_topology,
    userPreferences.vehicle_id,
    userPreferences.feature_overrides
  ]);

  const persistCatalogToDevice = React.useCallback((nextCatalog: Catalog) => {
    const seq = ++catalogSyncVersionRef.current;
    setIsCatalogDirty(true);
    try {
      localStorage.setItem(STORAGE_KEY_CATALOG_DIRTY, 'true');
    } catch {}

    if (!catalogSyncQueueRef.current) {
      catalogSyncQueueRef.current = createCatalogSyncQueue();
    }
    if (catalogSyncResetTimerRef.current !== null) {
      window.clearTimeout(catalogSyncResetTimerRef.current);
      catalogSyncResetTimerRef.current = null;
    }

    setCatalogSyncStatus('syncing');
    setCatalogSyncError(null);

    void catalogSyncQueueRef.current.enqueue(nextCatalog).then((result) => {
      if (catalogSyncVersionRef.current !== seq) return;
      if (result.ok) {
        setIsCatalogDirty(false);
        try {
          localStorage.setItem(STORAGE_KEY_CATALOG_DIRTY, 'false');
        } catch {}
        setCatalogSyncStatus('synced');
        setCatalogSyncError(null);
        catalogSyncResetTimerRef.current = window.setTimeout(() => {
          setCatalogSyncStatus((curr) => (curr === 'synced' ? 'idle' : curr));
        }, 4000);
      } else if (result.skipped) {
        setCatalogSyncStatus('idle');
        setCatalogSyncError(result.error || null);
      } else {
        setCatalogSyncStatus('error');
        setCatalogSyncError(result.error || 'Failed to save catalog to device');
      }
    });
  }, []);

  const applyCatalogMutation = (updater: (prev: Catalog) => Catalog) => {
    const next = updater(catalogRef.current);
    catalogRef.current = next;
    setCatalog(next);
    persistCatalogToDevice(next);
  };

  // Command handlers
  const handleSaveCommand = (cmd: Command, isNew: boolean, originalId?: string) => {
    const formatted = normalizeCommand(formatCommandForCatalog(cmd));
    const targetId = originalId || formatted.id;
    if (isNew) {
      applyCatalogMutation(prev => ({
        ...prev,
        commands: [formatted, ...prev.commands]
      }));
      setDraftAddedIds(prev => Array.from(new Set([...prev, formatted.id])));
    } else {
      applyCatalogMutation(prev => ({
        ...prev,
        commands: prev.commands.map(c => (c.id === targetId ? formatted : c))
      }));
      // If the command ID was changed during edit, update draft tracking
      if (originalId && originalId !== formatted.id) {
        setDraftAddedIds(prev =>
          prev.map(id => (id === originalId ? formatted.id : id))
        );
        setDraftModifiedIds(prev => {
          const filtered = prev.filter(id => id !== originalId);
          return Array.from(new Set([...filtered, formatted.id]));
        });
      } else if (!draftAddedIds.includes(formatted.id)) {
        setDraftModifiedIds(prev => Array.from(new Set([...prev, formatted.id])));
      }
    }
  };

  const handleDuplicateCommand = (cmd: Command) => {
    const newId = `${cmd.id}_copy_${Date.now().toString(36).slice(-4)}`;
    const baseName = cmd.name || cmd.ha_metadata?.name || cmd.id;
    const copyName = `${baseName} (Copy)`;
    const duplicated: Command = {
      ...cmd,
      id: newId,
      name: copyName,
      ha_metadata: cmd.ha_metadata ? { ...cmd.ha_metadata, name: copyName } : undefined,
    };
    setEditingCommand(duplicated);
    setIsEditorOpen(true);
  };

  const handleDeleteCommand = (cmdId: string) => {
    applyCatalogMutation(prev => ({
      ...prev,
      commands: prev.commands.filter(c => c.id !== cmdId)
    }));
    setDraftAddedIds(prev => prev.filter(id => id !== cmdId));
    setDraftModifiedIds(prev => prev.filter(id => id !== cmdId));
    if (selectedCommand?.id === cmdId) {
      setSelectedCommand(null);
    }
  };

  const handleBatchUpdateCategories = (
    updatedCommands: Command[],
    _actionDescription: string,
    affectedCommandIds: string[]
  ) => {
    applyCatalogMutation(prev => ({
      ...prev,
      commands: updatedCommands
    }));

    // Mark affected commands as modified drafts (unless already in draftAddedIds)
    setDraftModifiedIds(prev => {
      const addedSet = new Set(draftAddedIds);
      const toAdd = affectedCommandIds.filter(id => !addedSet.has(id));
      return Array.from(new Set([...prev, ...toAdd]));
    });

    // If currently filtered by a category that was renamed or merged, reset the filter to 'all'
    setSelectedCategory('all');
  };

  const handleUpdateVehicles = (
    newVehicles: Vehicle[],
    modifiedVehicleId?: string,
    isNew?: boolean
  ) => {
    applyCatalogMutation(prev => ({ ...prev, vehicles: newVehicles }));
    if (modifiedVehicleId) {
      if (isNew) {
        setDraftAddedVehicleIds(prev => Array.from(new Set([...prev, modifiedVehicleId])));
      } else if (!draftAddedVehicleIds.includes(modifiedVehicleId)) {
        setDraftModifiedVehicleIds(prev => Array.from(new Set([...prev, modifiedVehicleId])));
      }
    }
  };

  const handleRegisterDiscoveredFeature = (featureName: string) => {
    setDiscoveredFeatures(prev => Array.from(new Set([...prev, featureName])));
  };

  const handleImport = (importedCatalog: Catalog, mode: 'merge' | 'replace') => {
    if (mode === 'replace') {
      applyCatalogMutation(() => importedCatalog);
      setDraftAddedIds([]);
      setDraftModifiedIds([]);
      setDraftAddedVehicleIds([]);
      setDraftModifiedVehicleIds([]);
    } else {
      // Record new commands in draftAddedIds
      const existingIds = new Set(catalogRef.current.commands.map(c => c.id));
      const newlyAdded = importedCatalog.commands.filter(c => !existingIds.has(c.id)).map(c => c.id);

      const existingVehicleIds = new Set(catalogRef.current.vehicles.map(v => v.id));
      const newlyAddedVehicles = importedCatalog.vehicles.filter(v => !existingVehicleIds.has(v.id)).map(v => v.id);

      applyCatalogMutation(() => importedCatalog);
      setDraftAddedIds(prev => Array.from(new Set([...prev, ...newlyAdded])));
      setDraftAddedVehicleIds(prev => Array.from(new Set([...prev, ...newlyAddedVehicles])));
    }
  };

  const handleResetCatalog = () => {
    setDraftAddedIds([]);
    setDraftModifiedIds([]);
    setDraftAddedVehicleIds([]);
    setDraftModifiedVehicleIds([]);
    setDiscoveredFeatures([]);
    setIsCatalogDirty(false);
    setCatalogSyncStatus('idle');
    setCatalogSyncError(null);
    localStorage.removeItem(STORAGE_KEY_CATALOG);
    localStorage.removeItem(STORAGE_KEY_CATALOG_DIRTY);
    localStorage.removeItem(STORAGE_KEY_DRAFT_ADDED);
    localStorage.removeItem(STORAGE_KEY_DRAFT_MODIFIED);
    localStorage.removeItem(STORAGE_KEY_DRAFT_ADDED_VEHICLES);
    localStorage.removeItem(STORAGE_KEY_DRAFT_MODIFIED_VEHICLES);
    localStorage.removeItem(STORAGE_KEY_DISCOVERED_FEATURES);
    handleReloadCatalog();
  };

  const handleReloadCatalog = async () => {
    const endpoints = isRunningOnDevice()
      ? ['/catalog.json', `${import.meta.env.BASE_URL}catalog/can_do_catalog.json`]
      : [`${import.meta.env.BASE_URL}catalog/can_do_catalog.json`, '/catalog.json'];
    try {
      for (const endpoint of endpoints) {
        const res = await fetch(endpoint, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data && data.commands && data.vehicles) {
            const normalized = normalizeCatalog(data);
            catalogRef.current = normalized;
            setCatalog(normalized);
            setIsCatalogDirty(false);
            setCatalogSyncStatus('idle');
            setCatalogSyncError(null);
            localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(normalized));
            localStorage.setItem(STORAGE_KEY_CATALOG_DIRTY, 'false');
            alert(`Successfully reloaded catalog (v${data.can_do_version || 'unknown'}) from ${endpoint}!`);
            return;
          }
        }
      }
      catalogRef.current = DEFAULT_CATALOG;
      setCatalog(DEFAULT_CATALOG);
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(DEFAULT_CATALOG));
      alert('Reloaded catalog from /catalog/can_do_catalog.json.');
    } catch (e) {
      console.error(e);
      catalogRef.current = DEFAULT_CATALOG;
      setCatalog(DEFAULT_CATALOG);
      alert('Reloaded catalog from /catalog.');
    }
  };

  const handleClearDrafts = () => {
    setDraftAddedIds([]);
    setDraftModifiedIds([]);
    setDraftAddedVehicleIds([]);
    setDraftModifiedVehicleIds([]);
    setTrimFeedbackVehicle(null);
  };

  const handleSyncAutomationsToDevice = async () => {
    try {
      const report = validateAutomationRules(automationRules, catalog);
      if (!report.isValid) {
        const firstErr = report.errors[0];
        const detail = firstErr
          ? `${firstErr.ruleName || firstErr.ruleId}: ${firstErr.message}`
          : 'One or more automation rules contain validation errors.';
        throw new Error(
          `Validation failed (${report.errors.length} error${report.errors.length !== 1 ? 's' : ''}): ${detail}`
        );
      }

      const effectiveSettings: AutomationSettings = {
        ...automationSettings,
        timezone: userPreferences.timezone || automationSettings.timezone,
      };
      const payloadStr = exportToCandoJson(automationRules, effectiveSettings, catalog, null, { minify: true });
      const payloadBytes = getPayloadByteLength(payloadStr);
      if (payloadBytes > MAX_AUTOMATIONS_PAYLOAD_BYTES) {
        const kb = (payloadBytes / 1024).toFixed(1);
        const maxKb = Math.round(MAX_AUTOMATIONS_PAYLOAD_BYTES / 1024);
        throw new Error(
          `Automations file is ${kb} KB (${payloadBytes.toLocaleString()} bytes). This is more than the ${maxKb} KB (${MAX_AUTOMATIONS_PAYLOAD_BYTES.toLocaleString()} byte) device limit.`
        );
      }

      const base = resolveDeviceBaseUrl(localStorage.getItem('cando_device_host'));
      const res = await fetch(`${base}/api/automations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadStr,
        signal: AbortSignal.timeout(10000)
      });
      if (!res.ok) {
        const msg = (await res.text().catch(() => '')).trim();
        if (res.status === 413) {
          throw new Error(`File too large (HTTP 413): ${msg || 'The limit is 256 KB.'}`);
        }
        if (res.status === 408) {
          throw new Error(`Upload timed out (HTTP 408): ${msg || 'The device did not finish receiving the file.'}`);
        }
        throw new Error(`HTTP ${res.status}: ${msg || res.statusText || 'Request failed'}`);
      }
    } catch (err: any) {
      const displayMsg =
        err?.name === 'TimeoutError' || err?.name === 'AbortError'
          ? 'The device did not respond in 10 seconds.'
          : err?.message || String(err);
      alert(`Could not save automations to the device: ${displayMsg}`);
      throw err;
    }
  };

  const handlePullAutomationsFromDevice = async (silent: boolean = false) => {
    try {
      const base = resolveDeviceBaseUrl(localStorage.getItem('cando_device_host'));
      const res = await fetch(`${base}/api/automations`);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      const data = await res.json();
      const activeCatalog = catalogRef.current;
      if (activeCatalog.commands.length === 0) {
        needsCatalogDecompileRef.current = true;
      }
      if (data && Array.isArray(data.rules)) {
        setAutomationRules(decompileAutomationRules(data.rules, activeCatalog));
      } else if (Array.isArray(data)) {
        setAutomationRules(decompileAutomationRules(data, activeCatalog));
      }
      if (data && data.settings) {
        setAutomationSettings(data.settings);
      }
    } catch (err: any) {
      if (!silent) {
        alert(`Failed to pull automations from device: ${err.message}`);
      }
      throw err;
    }
  };

  // Automatically pull automations from device on boot if running on-device
  const hasAutoPulledDevice = useRef(false);
  useEffect(() => {
    if (isRunningOnDevice() && !hasAutoPulledDevice.current) {
      hasAutoPulledDevice.current = true;
      handlePullAutomationsFromDevice(true).catch(() => {});
    }
  }, []);

  const handleAddToAutomation = (command: Command, role?: CommandRole, option?: CommandOption) => {
    const resolvedCmd = resolveVariant(command, selectedVehicle);
    const isAction = role === 'action' || (!role && resolvedCmd.roles?.includes('action') && !resolvedCmd.roles?.includes('trigger'));

    setAutomationRules(prev => {
      const nextRules = [...prev];
      let activeRule = nextRules[0];

      if (!activeRule) {
        activeRule = {
          id: `rule_${Date.now()}`,
          name: `Automate: ${resolvedCmd.name}${option?.label ? ` (${option.label})` : ''}`,
          enabled: true,
          ha_expose: true,
          ha_icon: resolvedCmd.icon || resolvedCmd.mdi || 'mdi:car-cog',
          exec_mode: 'one_shot',
          trigger_mode: 'any',
          cooldown_ms: 500,
          timeout_reset_ms: 0,
          triggers: [],
          conditions: [],
          actions: []
        };
        nextRules.push(activeRule);
      } else {
        activeRule = {
          ...activeRule,
          triggers: [...activeRule.triggers],
          conditions: [...activeRule.conditions],
          actions: [...activeRule.actions]
        };
        nextRules[0] = activeRule;
      }

      if (isAction) {
        activeRule.actions.push(commandToAction(resolvedCmd, option));
      } else {
        activeRule.triggers.push(commandToTrigger(resolvedCmd, option));
      }

      return nextRules;
    });

    setActiveMainTab('automations');
  };

  const handleToggleAutomationQueueItem = (
    command: Command,
    role?: CommandRole,
    option?: CommandOption
  ) => {
    const key = getAutomationQueueKey(command.id, role, option);
    setAutomationQueue(prev => {
      if (prev.some(item => item.key === key)) {
        return prev.filter(item => item.key !== key);
      }
      return [...prev, { key, command, role, option }];
    });
  };

  const handleBuildFromAutomationQueue = () => {
    if (automationQueue.length === 0) return;

    const uniqueNames = Array.from(
      new Set(automationQueue.map(item => resolveVariant(item.command, selectedVehicle).name))
    );
    const ruleName =
      automationQueue.length === 1
        ? `Automate: ${uniqueNames[0]}${
            automationQueue[0].option?.label ? ` (${automationQueue[0].option.label})` : ''
          }`
        : uniqueNames.slice(0, 2).join(' + ') +
          (uniqueNames.length > 2 ? ` (+${uniqueNames.length - 2})` : '');

    const newRule: AutomationRule = {
      id: `rule_${Date.now()}`,
      name: ruleName,
      enabled: true,
      ha_expose: true,
      ha_icon: 'mdi:car-cog',
      exec_mode: 'one_shot',
      trigger_mode: 'any',
      cooldown_ms: 500,
      timeout_reset_ms: 0,
      triggers: [],
      conditions: [],
      actions: []
    };

    automationQueue.forEach(item => {
      const resolvedCmd = resolveVariant(item.command, selectedVehicle);
      const effectiveRole: CommandRole =
        item.role ||
        (resolvedCmd.roles?.includes('action') && !resolvedCmd.roles?.includes('trigger')
          ? 'action'
          : resolvedCmd.roles?.includes('condition') && !resolvedCmd.roles?.includes('trigger')
          ? 'condition'
          : 'trigger');

      if (effectiveRole === 'action') {
        newRule.actions.push(commandToAction(resolvedCmd, item.option));
      } else if (effectiveRole === 'condition') {
        newRule.conditions.push(commandToCondition(resolvedCmd, item.option));
      } else {
        newRule.triggers.push(commandToTrigger(resolvedCmd, item.option));
      }
    });

    setAutomationRules(prev => [newRule, ...prev]);
    setAutomationQueue([]);
    setSelectedCommand(null);
    setActiveMainTab('automations');
  };

  // Pending contributions to pass to ContributeModal
  const pendingAddedCommands = catalog.commands.filter(c => draftAddedIds.includes(c.id));
  const pendingModifiedCommands = catalog.commands.filter(
    c => draftModifiedIds.includes(c.id) && !draftAddedIds.includes(c.id)
  );
  const pendingAddedVehicles = catalog.vehicles.filter(v => draftAddedVehicleIds.includes(v.id));
  const pendingModifiedVehicles = useMemo(() => {
    const base = catalog.vehicles.filter(
      v => draftModifiedVehicleIds.includes(v.id) && !draftAddedVehicleIds.includes(v.id)
    );
    if (!trimFeedbackVehicle) return base;
    const withoutDup = base.filter(v => v.id !== trimFeedbackVehicle.id);
    return [trimFeedbackVehicle, ...withoutDup];
  }, [catalog.vehicles, draftModifiedVehicleIds, draftAddedVehicleIds, trimFeedbackVehicle]);

  const totalPendingCount =
    pendingAddedCommands.length +
    pendingModifiedCommands.length +
    pendingAddedVehicles.length +
    pendingModifiedVehicles.length;

  const [isContributeDismissed, setIsContributeDismissed] = useState(false);
  const prevPendingCountRef = useRef(totalPendingCount);

  useEffect(() => {
    if (totalPendingCount === 0) {
      setIsContributeDismissed(false);
    } else if (totalPendingCount > prevPendingCountRef.current) {
      setIsContributeDismissed(false);
    }
    prevPendingCountRef.current = totalPendingCount;
  }, [totalPendingCount]);

  const handleQuickDownload = () => {
    const dataStr =
      'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(catalog, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `catalog-v${catalog.can_do_version || 'unknown'}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const renderHeaderBar = (navAriaLabel: string) => (
    <div className="max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 pt-2.5 pb-2 md:pt-0 md:pb-3">
      <div className="flex flex-wrap md:flex-nowrap items-center justify-between gap-3">
        {/* Left Flank: Compact Logo + Wordmark flush with content */}
        <div className="flex items-center gap-2.5 md:flex-1 min-w-0">
          <CanDoLogo className="h-7 sm:h-8 w-auto shrink-0" />
          <h1 className="md:hidden lg:block text-lg sm:text-xl font-bold text-foreground tracking-wide whitespace-nowrap">
            CAN Do
          </h1>
        </div>

        {/* Center: EV6 Climate-Bar Nav Easter Egg */}
        <div className="order-3 md:order-2 w-full md:w-auto flex justify-center min-w-0">
          <div
            className="ev6-climate-bar max-w-full overflow-x-auto"
            style={{
              '--ambient-nav-border':
                ambientBrightness > 0
                  ? `color-mix(in oklab, ${activeAmbientHex} 46%, var(--tactile-card-rim-top, var(--border)))`
                  : 'var(--tactile-card-rim-mid, var(--border))',
              '--ambient-nav-wash':
                ambientBrightness > 0
                  ? `color-mix(in oklab, ${activeAmbientHex} 5%, var(--tactile-card-bg, var(--surface)))`
                  : 'var(--tactile-card-bg, var(--surface))',
              '--ambient-nav-glow':
                ambientBrightness > 0
                  ? `inset 0 -8px 16px -12px color-mix(in oklab, ${activeAmbientHex} 32%, transparent), 0 6px 18px -8px color-mix(in oklab, ${activeAmbientHex} 34%, transparent)`
                  : 'var(--tactile-card-shadow, var(--surface-shadow))',
            } as React.CSSProperties}
          >
            <Tabs
              selectedKey={activeMainTab}
              onSelectionChange={key => handleSetMainTab(key as 'dashboard' | 'automations' | 'catalog' | 'device')}
              aria-label={navAriaLabel}
            >
              <Tabs.ListContainer className="bg-transparent border-0">
                <Tabs.List className="gap-1.5 p-0.5">
                  <Tabs.Tab
                    id="dashboard"
                    className={`relative flex items-center gap-2 px-3 sm:px-4 py-2 text-xs sm:text-[13px] font-medium cursor-pointer transition-colors ${
                      activeMainTab === 'dashboard' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Gauge className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 transition-colors ${activeMainTab === 'dashboard' ? 'text-accent' : 'text-muted'}`} />
                    <span>Dashboard</span>
                    <Tabs.Indicator className="rounded-lg" />
                  </Tabs.Tab>

                  <Tabs.Tab
                    id="automations"
                    className={`relative flex items-center gap-2 px-3 sm:px-4 py-2 text-xs sm:text-[13px] font-medium cursor-pointer transition-colors ${
                      activeMainTab === 'automations' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Zap className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 transition-colors ${activeMainTab === 'automations' ? 'text-warning' : 'text-muted'}`} />
                    <span>Automations</span>
                    <Tabs.Indicator className="rounded-lg" />
                  </Tabs.Tab>

                  <Tabs.Tab
                    id="catalog"
                    className={`relative flex items-center gap-2 px-3 sm:px-4 py-2 text-xs sm:text-[13px] font-medium cursor-pointer transition-colors ${
                      activeMainTab === 'catalog' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Layers className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 transition-colors ${activeMainTab === 'catalog' ? 'text-accent' : 'text-muted'}`} />
                    <span>Catalog</span>
                    <Tabs.Indicator className="rounded-lg" />
                  </Tabs.Tab>

                  <Tabs.Tab
                    id="device"
                    className={`relative flex items-center gap-2 px-3 sm:px-4 py-2 text-xs sm:text-[13px] font-medium cursor-pointer transition-colors ${
                      activeMainTab === 'device' ? 'text-segment-foreground font-semibold' : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Radio className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 transition-colors ${activeMainTab === 'device' ? 'text-success' : 'text-muted'}`} />
                    <span>Settings</span>
                    <Tabs.Indicator className="rounded-lg" />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          </div>
        </div>

        {/* Right Flank: Theme Toggle Button */}
        <div className="order-2 md:order-3 flex items-center justify-end md:flex-1">
          <Button
            variant="outline"
            size="sm"
            onPress={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            className="inline-flex items-center gap-1.5 rounded-full text-xs font-semibold text-foreground py-1.5 px-3"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5 text-warning shrink-0" />
                <span className="hidden sm:inline">Light</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-accent shrink-0" />
                <span className="hidden sm:inline">Dark</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground selection:bg-accent selection:text-accent-foreground">
      {/* Static Top Header: native compositor scroll 1:1 with zero JS overhead */}
      <header ref={staticHeaderRef} className="bg-background">
        {renderHeaderBar('Main Navigation')}
      </header>

      {/* Floating Drop-Down Reveal Header: slight frosted blur on upward scroll, hides by Y-position */}
      <div
        role="region"
        aria-label="Quick Navigation"
        aria-hidden={!isDropHeaderVisible}
        className={`fixed top-0 left-0 right-0 z-40 bg-background/80 backdrop-blur-sm shadow-sm ${
          isAtTopHandOff && !isDropHeaderVisible
            ? 'transition-none'
            : 'transition-[translate,opacity] duration-500 ease-in-out'
        } ${
          isDropHeaderVisible
            ? 'translate-y-0 opacity-100'
            : '-translate-y-full opacity-0 pointer-events-none'
        }`}
      >
        {renderHeaderBar('Quick Navigation Tabs')}
      </div>

      {/* Global Blocking-Mode Status Ribbon (visible across all tabs only when blocking states are active) */}
      <RelayDiscoveryPrompt
        topology={normalizeCanTopology(userPreferences.can_topology, userPreferences.mitm_bridge_enabled)}
        onChangeTopology={next => handleUpdatePreferences({ can_topology: next })}
      />
      <GlobalStatusRibbon
        status={liveSystemStatus}
        canTopology={userPreferences.can_topology}
        min12vGateVoltage={userPreferences.min_12v_gate_voltage ?? 12.2}
        min12vGateEnabled={userPreferences.min_12v_gate_enabled !== false}
        onRefreshStatus={refreshLiveSystemStatus}
        onNavigateToPowerSettings={handleNavigateToPowerSettings}
      />

      {/* Main App Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 min-w-0">
        <Suspense
          fallback={
            <div className="flex flex-col items-center justify-center p-20 space-y-3 text-muted">
              <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-mono text-muted">Loading module...</span>
            </div>
          }
        >
          {activeMainTab === 'catalog' ? (
          <div className="space-y-5 sm:space-y-6 min-w-0">
            {/* Catalog Sub-Tab Navigation Header (Messages vs Vehicles) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 sm:pb-6 border-b border-separator">
              <Tabs
                selectedKey={catalogSubTab}
                onSelectionChange={key => setCatalogSubTab(key as 'messages' | 'vehicles')}
                aria-label="Catalog Sections"
              >
                <Tabs.ListContainer className="rounded-xl">
                  <Tabs.List className="gap-1 p-1">
                    <Tabs.Tab
                      id="messages"
                      className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                        catalogSubTab === 'messages' ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                      }`}
                    >
                      <Layers className={`w-3.5 h-3.5 ${catalogSubTab === 'messages' ? 'text-accent' : 'text-muted'}`} />
                      <span>Messages</span>
                      <Tabs.Indicator className="rounded-lg" />
                    </Tabs.Tab>

                    <Tabs.Tab
                      id="vehicles"
                      className={`relative flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                        catalogSubTab === 'vehicles' ? 'text-segment-foreground' : 'text-muted hover:text-foreground'
                      }`}
                    >
                      <Car className={`w-3.5 h-3.5 ${catalogSubTab === 'vehicles' ? 'text-accent' : 'text-muted'}`} />
                      <span>Vehicles</span>
                      <Tabs.Indicator className="rounded-lg" />
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>

              {/* Right: Consolidated Action Toolbar */}
              <div className="flex flex-wrap items-center justify-center md:justify-end gap-2 text-xs w-full order-3 md:order-3">
                {/* Catalog Device Sync Status / Retry */}
                {catalogSyncStatus === 'syncing' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-accent-soft text-accent-soft-foreground border border-accent/30">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving to Device...</span>
                  </span>
                )}
                {catalogSyncStatus === 'synced' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-success-soft text-success-soft-foreground border border-success/30">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Saved to Device</span>
                  </span>
                )}
                {catalogSyncStatus !== 'syncing' && (catalogSyncStatus === 'error' || isCatalogDirty) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() => persistCatalogToDevice(catalogRef.current)}
                    aria-label="Sync edited catalog to CAN Do device"
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition ${
                      catalogSyncStatus === 'error'
                        ? 'text-danger-soft-foreground ring-1 ring-danger/45'
                        : 'text-warning-soft-foreground ring-1 ring-warning/45'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span title={catalogSyncError || 'Local catalog changes have not been written to the CAN Do dongle yet'}>
                      {catalogSyncStatus === 'error' ? 'Retry Device Sync' : 'Sync to Device'}
                    </span>
                  </Button>
                )}

                {/* Catalog Health Status */}
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => setIsHealthOpen(true)}
                  aria-label="Open Catalog Validation Report"
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition ${
                    validationReport.isValid
                      ? 'text-success-soft-foreground ring-1 ring-success/40'
                      : 'text-danger-soft-foreground ring-1 ring-danger/45 animate-pulse'
                  }`}
                >
                  <span className={`status-dot ${validationReport.isValid ? 'green' : 'red'}`} />
                  <span>{validationReport.isValid ? 'Valid Catalog' : 'Audit Issues'}</span>
                </Button>

                {/* Reload from /catalog Button */}
                <Button
                  variant="outline"
                  size="sm"
                  onPress={handleReloadCatalog}
                  className="dash-outline-btn inline-flex items-center gap-1.5 text-xs py-1.5 px-3.5 text-accent hover:text-accent/80"
                  aria-label="Pull latest catalog directly from /catalog/can_do_catalog.json"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reload /catalog</span>
                </Button>

                {/* Import Button */}
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => setIsImportOpen(true)}
                  className="dash-outline-btn inline-flex items-center gap-1.5 text-xs py-1.5 px-3.5"
                  aria-label="Import catalog or DBC"
                >
                  <Upload className="w-3.5 h-3.5 text-accent" />
                  <span>Import</span>
                </Button>

                {/* Merged Export Button & Dropdown */}
                <ExportDropdown
                  variant="toolbar"
                  onQuickDownloadJson={handleQuickDownload}
                  onOpenExportModal={format => {
                    setExportModalFormat(format || 'dbc');
                    setIsExportOpen(true);
                  }}
                />
              </div>
              
            </div>

            {catalogSubTab === 'messages' ? (
              <div className="space-y-5 sm:space-y-6 min-w-0">
                {/* Filter and Search Bar */}
                <CommandFilter
                  catalog={catalog}
                  search={search}
                  onSearchChange={setSearch}
                  selectedRole={selectedRole}
                  onRoleChange={setSelectedRole}
                  selectedCategory={selectedCategory}
                  onCategoryChange={setSelectedCategory}
                  selectedSubcategory={selectedSubcategory}
                  onSubcategoryChange={setSelectedSubcategory}
                  selectedSubcategories={selectedSubcategories}
                  onSubcategoriesChange={setSelectedSubcategories}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  selectedVehicleId={selectedVehicleId}
                  onVehicleChange={setSelectedVehicleId}
                  selectedMake={selectedMake}
                  onMakeChange={setSelectedMake}
                  selectedModel={selectedModel}
                  onModelChange={setSelectedModel}
                  selectedRegion={selectedRegion}
                  onRegionChange={setSelectedRegion}
                  selectedFeature={selectedFeature}
                  onFeatureChange={setSelectedFeature}
                  selectedBus={selectedBus}
                  onBusChange={setSelectedBus}
                  canTopology={userPreferences.can_topology}
                  onOpenCreateModal={() => {
                    setEditingCommand(null);
                    setIsEditorOpen(true);
                  }}
                  onOpenCategoryManager={() => setIsCategoryManagerOpen(true)}
                  onNavigateToVehicles={() => setCatalogSubTab('vehicles')}
                  filteredCount={filteredCommands.length}
                  totalCount={catalog.commands.length}
                  activeMainTab={activeMainTab}
                  onChangeMainTab={handleSetMainTab}
                  onExpandAll={() => setExpandAllSignal(s => s + 1)}
                  onCollapseAll={() => setCollapseAllSignal(s => s + 1)}
                />

                {/* Commands Rendering (Grouped by Subsystem vs Flat Grid) */}
                {filteredCommands.length > 0 ? (
                  viewMode === 'grouped' ? (
                    <GroupedCommandView
                      commands={filteredCommands}
                      selectedCategory={selectedCategory}
                      onSelectCommand={c => setSelectedCommand(c)}
                      draftAddedIds={draftAddedIds}
                      draftModifiedIds={draftModifiedIds}
                      onSelectSubcategory={subcat => {
                        setSelectedSubcategory(subcat);
                        setSelectedSubcategories(subcat === 'all' ? [] : [subcat]);
                      }}
                      onAddToAutomation={handleAddToAutomation}
                      expandAllSignal={expandAllSignal}
                      collapseAllSignal={collapseAllSignal}
                      canTopology={userPreferences.can_topology}
                      mitmBridgeEnabled={Boolean(userPreferences.mitm_bridge_enabled)}
                    />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 min-w-0">
                  {filteredCommands.map(cmd => (
                    <CommandCard
                      key={cmd.id}
                      command={cmd}
                      onSelect={c => setSelectedCommand(c)}
                      isNew={draftAddedIds.includes(cmd.id)}
                      isModified={draftModifiedIds.includes(cmd.id)}
                      onAddToAutomation={handleAddToAutomation}
                      canTopology={userPreferences.can_topology}
                      mitmBridgeEnabled={Boolean(userPreferences.mitm_bridge_enabled)}
                    />
                  ))}
                </div>
              )
            ) : (
              <div className="text-center py-16 px-4 rounded-2xl border border-dashed border-border bg-surface/60">
                <Search className="w-8 h-8 text-muted mx-auto mb-3" />
                <h2 className="text-base font-semibold text-foreground">No CAN messages found</h2>
                <p className="text-xs text-muted max-w-md mx-auto mt-1 mb-4">
                  No commands match your current search criteria or vehicle compatibility filter.
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    setSearch('');
                    setSelectedRole('all');
                    setSelectedCategory('all');
                    setSelectedSubcategory('all');
                    setSelectedSubcategories([]);
                    setSelectedVehicleId('all');
                    setSelectedMake('all');
                    setSelectedModel('all');
                    setSelectedRegion('all');
                    setSelectedFeature('all');
                    setSelectedBus('all');
                  }}
                  className="px-4 py-2 rounded-lg bg-surface-secondary hover:bg-surface-tertiary border border-border text-xs font-semibold text-foreground transition"
                >
                  Clear All Filters
                </Button>
              </div>
            )}
          </div>
        ) : (
          /* Vehicles Explorer Tab inside Catalog */
          <Suspense fallback={null}>
            <VehiclesTab
              catalog={catalog}
              onUpdateVehicles={handleUpdateVehicles}
              onSelectVehicleFilter={vId => {
                const target = catalog.vehicles.find(v => v.id === vId);
                setSelectedVehicleId(vId);
                if (target) {
                  setSelectedMake(target.make || 'Universal');
                  setSelectedModel(target.model);
                  setSelectedRegion(target.region);
                }
                setCatalogSubTab('messages');
              }}
              draftAddedVehicleIds={draftAddedVehicleIds}
              draftModifiedVehicleIds={draftModifiedVehicleIds}
              allDiscoveredFeatures={discoveredFeatures}
              onRegisterDiscoveredFeature={handleRegisterDiscoveredFeature}
            />
          </Suspense>
        )}
      </div>
    ) : activeMainTab === 'automations' ? (
      /* Automation Builder Tab */
      <AutomationBuilder
        catalog={catalog}
        rules={automationRules}
        onUpdateRules={setAutomationRules}
        settings={automationSettings}
        onUpdateSettings={setAutomationSettings}
        deviceTimezone={userPreferences.timezone}
        canTopology={userPreferences.can_topology}
        mitmBridgeEnabled={Boolean(userPreferences.mitm_bridge_enabled)}
        equippedFeatures={effectiveEquippedFeatures}
        onNavigateToSettings={handleNavigateToBusWiring}
      />
    ) : activeMainTab === 'dashboard' ? (
      /* Live Vehicle Dashboard */
      <VehicleDashboard
        catalog={catalog}
        unitSystem={userPreferences.unit_system}
        demoTelemetryEnabled={Boolean(userPreferences.demo_telemetry_enabled)}
        ambientColor={ambientColor}
        ambientBrightness={ambientBrightness}
        onAmbientColorChange={handleAmbientColorChange}
        onAmbientBrightnessChange={handleAmbientBrightnessChange}
        activeVehicle={
          selectedVehicleId !== 'all'
            ? catalog.vehicles.find(v => v.id === selectedVehicleId)
            : catalog.vehicles[0]
        }
        featureOverrides={userPreferences.feature_overrides}
        onSelectVehicle={vId => setSelectedVehicleId(vId)}
        onNavigateToCatalog={(searchQuery) => {
          if (searchQuery) setSearch(searchQuery);
          setActiveMainTab('catalog');
          setCatalogSubTab('messages');
        }}
        onNavigateToAutomations={() => setActiveMainTab('automations')}
        canTopology={userPreferences.can_topology}
        mitmBridgeEnabled={Boolean(userPreferences.mitm_bridge_enabled)}
        systemStatus={liveSystemStatus}
        min12vGateVoltage={userPreferences.min_12v_gate_voltage ?? 12.2}
        min12vGateEnabled={userPreferences.min_12v_gate_enabled !== false}
        onNavigateToSettings={handleNavigateToBusWiring}
        onNavigateToPowerSettings={handleNavigateToPowerSettings}
        remoteClimateHandoff={userPreferences.remote_climate_handoff}
        onUpdateRemoteClimateHandoff={(next) =>
          handleUpdatePreferences({ remote_climate_handoff: next })
        }
      />
    ) : (
      /* Device Console Tab */
      <DeviceDashboard
        catalog={catalog}
        automationRules={automationRules}
        preferences={userPreferences}
        onUpdatePreferences={handleUpdatePreferences}
        onSyncPreferencesFromDevice={handleSyncPreferencesFromDevice}
        onRerunOnboarding={() => setIsOnboardingOpen(true)}
        onSyncAutomationsToDevice={handleSyncAutomationsToDevice}
        onPullAutomationsFromDevice={handlePullAutomationsFromDevice}
        onNavigateToCatalog={(searchQuery) => {
          if (searchQuery) setSearch(searchQuery);
          setActiveMainTab('catalog');
          setCatalogSubTab('messages');
        }}
        onNavigateToAutomations={() => setActiveMainTab('automations')}
        repoConfig={repoConfig}
        onOpenContributeForTrim={handleOpenContributeForTrim}
        focusSection={deviceFocusSection}
        onClearFocusSection={() => setDeviceFocusSection(null)}
        onNetworkSwitchStarted={(session) => setNetworkSwitchSession(session)}
            onCreateCommandFromCanId={(canId, sampleData) => {
              setEditingCommand({
                id: `cmd_${canId.toLowerCase().replace(/^0x/, '')}_${Date.now().toString(36).slice(-4)}`,
                name: `CAN Message ${canId}`,
                category: 'telemetry',
                subcategory: 'general',
                can_id: canId,
                state_can_id: canId,
                bus: 0,
                roles: ['trigger'],
                match_payload: sampleData || '00 00 00 00 00 00 00 00',
                from_payload: sampleData || '00 00 00 00 00 00 00 00',
                notes: `Captured from live TWAI CAN bus`
              });
              setIsEditorOpen(true);
            }}
            onCreateAutomationFromFrame={(canId, sampleData) => {
              const newRule: AutomationRule = {
                id: `rule_can_${canId.toLowerCase().replace(/^0x/, '')}_${Date.now()}`,
                name: `React to CAN ${canId}`,
                enabled: true,
                ha_expose: true,
                ha_icon: 'mdi:car-cog',
                exec_mode: 'one_shot',
                trigger_mode: 'any',
                cooldown_ms: 500,
                timeout_reset_ms: 0,
                triggers: [{
                  id: `trig_${Date.now()}`,
                  source: 'can',
                  bus: 0,
                  can_id: canId,
                  match_payload: sampleData || '00 00 00 00 00 00 00 00',
                  click_count: 1
                }],
                conditions: [],
                actions: []
              };
              setAutomationRules(prev => [newRule, ...prev]);
              setActiveMainTab('automations');
            }}
            onCreateAutomationWithTrigger={(trigger) => {
              const newRule: AutomationRule = {
                id: `rule_ble_${Date.now()}`,
                name: `Bluetooth ${trigger.ble_button || 'Button'} Trigger`,
                enabled: true,
                ha_expose: true,
                ha_icon: 'mdi:bluetooth',
                exec_mode: 'one_shot',
                trigger_mode: 'any',
                cooldown_ms: 0,
                timeout_reset_ms: 0,
                triggers: [trigger],
                conditions: [],
                actions: []
              };
              setAutomationRules(prev => [newRule, ...prev]);
              setActiveMainTab('automations');
            }}
          />
        )}
        </Suspense>
      </main>

      {/* Footer */}
      <footer className="border-t border-border bg-surface text-muted py-8 px-4 text-xs">
        <div className="max-w-7xl mx-auto flex flex-col items-center justify-center">
          {/* Centered Logo without background, with title and metadata underneath */}
          <div className="flex flex-col items-center justify-center text-center gap-2">
            <div className="flex items-center justify-center transition-transform hover:scale-105">
              <CanDoLogo className="h-10 sm:h-12 w-auto" />
            </div>
            <div className="flex flex-col sm:flex-row items-center gap-1.5 sm:gap-2 text-muted font-medium">
              <span className="font-semibold text-foreground tracking-wide">CAN Do Automations</span>
              <span className="hidden sm:inline text-muted/60">•</span>
              <span className="text-muted font-mono text-[11px]">{catalog.can_do_version || 'unknown'}</span>
              <span className="hidden sm:inline text-muted/60">•</span>
              <span className="text-muted">Community Message Catalog</span>
            </div>
          </div>
        </div>
      </footer>

      {/* Floating Action Buttons (FAB Stack) */}
      <div id="ha-fab-stack" className="ha-fab-stack">
        {/* Contribute to GitHub FAB: only visible if edits exist and not dismissed */}
        {totalPendingCount > 0 && !isContributeDismissed && (
          <div className="flex items-center gap-1.5 animate-in fade-in slide-in-from-bottom-2 duration-200">
            <Button
              variant="primary"
              size="sm"
              onPress={() => setIsContributeOpen(true)}
              className="ha-save-fab dirty"
              aria-label="Review & Contribute Changes to GitHub"
            >
              <Github className="w-4 h-4" />
              <span>Contribute ({totalPendingCount} Staged)</span>
            </Button>
            <CloseButton
              aria-label="Dismiss staged contributions FAB"
              onPress={() => setIsContributeDismissed(true)}
              className="size-8 rounded-full dash-tactile-icon-btn text-muted hover:text-foreground shadow-overlay backdrop-blur flex items-center justify-center shrink-0 cursor-pointer pointer-events-auto"
            />
          </div>
        )}

        {/* Automate FAB */}
        {activeMainTab === 'catalog' && (
          <div className="flex items-center gap-2">
            {automationQueue.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onPress={() => setAutomationQueue([])}
                aria-label="Clear queued automation items"
                className="inline-flex items-center gap-1 h-9 px-3 rounded-full text-foreground text-xs font-semibold shadow-overlay backdrop-blur"
              >
                <X className="w-3.5 h-3.5" />
                <span>Clear</span>
              </Button>
            )}
            <Button
              variant={automationQueue.length > 0 ? 'primary' : 'outline'}
              size="sm"
              onPress={() => {
                if (automationQueue.length > 0) {
                  handleBuildFromAutomationQueue();
                } else {
                  setActiveMainTab('automations');
                }
              }}
              className={`ha-automate-fab ${automationQueue.length > 0 ? 'active' : ''}`}
              aria-label={
                automationQueue.length > 0
                  ? `Create Automation Rule with ${automationQueue.length} queued item${automationQueue.length > 1 ? 's' : ''}`
                  : 'Open Automation Builder'
              }
            >
              <Zap className={`w-4 h-4 ${automationQueue.length > 0 ? 'fill-current' : ''}`} />
              <span>
                {automationQueue.length > 0
                  ? `+ Automate (${automationQueue.length})`
                  : '+ Automate'}
              </span>
            </Button>
          </div>
        )}
      </div>

      {/* Modals */}
      <Suspense fallback={null}>
        {selectedCommand && (
          <ErrorBoundary
            fallbackTitle="Unable to load command details"
            onReset={() => setSelectedCommand(null)}
          >
            <CommandDetailModal
              command={selectedCommand}
              catalog={catalog}
              onClose={() => setSelectedCommand(null)}
              onDuplicate={handleDuplicateCommand}
              onDelete={handleDeleteCommand}
              onEdit={cmd => {
                setSelectedCommand(null);
                setEditingCommand(cmd);
                setIsEditorOpen(true);
              }}
              onAddToAutomation={(cmd, role, opt) => {
                setSelectedCommand(null);
                handleAddToAutomation(cmd, role, opt);
              }}
              queuedAutomationKeys={queuedAutomationKeys}
              queuedAutomationCount={automationQueue.length}
              onToggleAutomationQueue={handleToggleAutomationQueueItem}
              onBuildFromAutomationQueue={handleBuildFromAutomationQueue}
              onClearAutomationQueue={() => setAutomationQueue([])}
              canTopology={userPreferences.can_topology}
              mitmBridgeEnabled={Boolean(userPreferences.mitm_bridge_enabled)}
            />
          </ErrorBoundary>
        )}

        {isEditorOpen && (
          <CommandEditorModal
            initialCommand={editingCommand}
            catalog={catalog}
            isOpen={isEditorOpen}
            onClose={() => {
              setIsEditorOpen(false);
              setEditingCommand(null);
            }}
            onSave={handleSaveCommand}
            onDelete={handleDeleteCommand}
          />
        )}

        {isImportOpen && (
          <ImportModal
            isOpen={isImportOpen}
            currentCatalog={catalog}
            onClose={() => setIsImportOpen(false)}
            onImport={handleImport}
          />
        )}

        {isContributeOpen && (
          <ContributeModal
            isOpen={isContributeOpen}
            onClose={() => {
              setIsContributeOpen(false);
              setTrimFeedbackVehicle(null);
            }}
            catalog={catalog}
            pendingAdded={pendingAddedCommands}
            pendingModified={pendingModifiedCommands}
            pendingAddedVehicles={pendingAddedVehicles}
            pendingModifiedVehicles={pendingModifiedVehicles}
            repoConfig={repoConfig}
            onUpdateRepoConfig={handleUpdateRepoConfig}
            onClearDrafts={handleClearDrafts}
          />
        )}

        {isHealthOpen && (
          <CatalogHealthModal
            isOpen={isHealthOpen}
            onClose={() => setIsHealthOpen(false)}
            catalog={catalog}
          />
        )}

        {isCategoryManagerOpen && (
          <CategoryManagerModal
            isOpen={isCategoryManagerOpen}
            catalog={catalog}
            onClose={() => setIsCategoryManagerOpen(false)}
            onBatchUpdateCategories={handleBatchUpdateCategories}
          />
        )}

        {isExportOpen && (
          <ExportModal
            isOpen={isExportOpen}
            catalog={catalog}
            initialFormat={exportModalFormat}
            selectedVehicleId={selectedVehicleId}
            selectedCategory={selectedCategory}
            onClose={() => setIsExportOpen(false)}
          />
        )}

        {/* First-Use Onboarding Experience */}
        {isOnboardingOpen && (
          <OnboardingWizardModal
            isOpen={isOnboardingOpen}
            catalog={catalog}
            initialPreferences={userPreferences}
            repoConfig={repoConfig}
            onOpenContributeForTrim={handleOpenContributeForTrim}
            onComplete={handleCompleteOnboarding}
            onClose={() => setIsOnboardingOpen(false)}
          />
        )}

        {/* Network Switching Progress & Handoff Popup */}
        {networkSwitchSession && (
          <NetworkSwitchModal
            session={networkSwitchSession}
            onUpdateSession={setNetworkSwitchSession}
            onClose={() => setNetworkSwitchSession(null)}
            onOpenWifiSettings={handleNavigateToWifiSettings}
            onConnected={() => {
              window.dispatchEvent(new CustomEvent('cando:status-changed'));
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
