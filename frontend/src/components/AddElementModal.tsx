import React, { useState, useMemo, useEffect } from 'react';
import { Tabs } from '@heroui/react';
import {
  AutomationTrigger,
  AutomationCondition,
  AutomationAction
} from '../types/automation';
import { Catalog, Command, CommandOption } from '../types/catalog';
import { CanTopologyConfig } from '../types/settings';
import { resolveVariant } from '../utils/catalogUtils';
import {
  CommandAvailability,
  formatBusListLabel,
  getAutomationActionAvailability,
  getBusLabel,
  getCommandAvailability,
  getConnectedBuses,
} from '../utils/busTopology';
import {
  commandToTrigger,
  commandToCondition,
  commandToAction
} from '../utils/automationConverters';
import {
  Radio,
  Clock,
  Bluetooth,
  Cpu,
  Sliders,
  Zap,
  Code,
  GitFork,
  Split,
  Sparkles,
  MessageSquare,
  Thermometer,
  Search,
  Wifi,
  X,
  ChevronRight,
  RotateCw,
  Repeat,
  Navigation,
  AlertTriangle
} from 'lucide-react';

export interface AddElementTarget {
  type: 'trigger' | 'condition' | 'action';
  title?: string;
  contextHint?: string;
  onAdd: (item: any) => void;
}

interface AddElementModalProps {
  target: AddElementTarget;
  catalog: Catalog;
  availableTriggers?: AutomationTrigger[];
  canTopology?: CanTopologyConfig;
  mitmBridgeEnabled?: boolean;
  onNavigateToSettings?: () => void;
  onClose: () => void;
}

interface BuildingBlockDef {
  id: string;
  title: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  create: () => any;
}

export const AddElementModal: React.FC<AddElementModalProps> = ({
  target,
  catalog,
  availableTriggers = [],
  canTopology,
  mitmBridgeEnabled = false,
  onNavigateToSettings,
  onClose
}) => {
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'blocks' | 'catalog'>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    // Trigger entrance animation immediately after mount
    const raf = requestAnimationFrame(() => {
      setIsOpen(true);
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const handleClose = () => {
    setIsOpen(false);
    setTimeout(() => {
      onClose();
    }, 200);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const categories = useMemo(() => {
    return Array.from(new Set(catalog.commands.map(c => c.category))).filter(Boolean);
  }, [catalog]);

  const query = search.toLowerCase().trim();

  // Building blocks definitions per element type
  const buildingBlocks: BuildingBlockDef[] = useMemo(() => {
    if (target.type === 'trigger') {
      return [
        {
          id: 'custom_can',
          title: 'Custom CAN Trigger',
          desc: 'Trigger on raw CAN ID, byte value transitions, or button click gestures',
          icon: Radio,
          color: 'text-warning bg-warning-soft border-warning/30',
          create: (): AutomationTrigger => ({
            id: `trig_${Date.now().toString(36)}`,
            source: 'can',
            can_id: '',
            bus: 0,
            click_count: 1,
            byte: '',
            mask: '',
            from: '',
            to: '',
            match: {}
          })
        },
        {
          id: 'clock_schedule',
          title: 'Time / Clock Schedule',
          desc: 'Fire at specific time and days',
          icon: Clock,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationTrigger => ({
            id: `trig_time_${Date.now().toString(36)}`,
            source: 'time',
            type: 'time_schedule',
            time: '',
            days: []
          })
        },
        {
          id: 'ble_button',
          title: 'Bluetooth Remote / Keypad Button or Combo',
          desc: 'Trigger based on specified buttons from paired BT device',
          icon: Bluetooth,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationTrigger => ({
            id: `trig_ble_${Date.now().toString(36)}`,
            source: 'ble',
            type: 'ble_button',
            ble_button: 'any',
            ble_action: 'press'
          })
        },
        {
          id: 'paak_trigger',
          title: 'Phone-as-a-Key (PaaK) Proximity',
          desc: 'Trigger when an enrolled companion phone approaches (Near) or walks away (Away)',
          icon: Bluetooth,
          color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
          create: (): AutomationTrigger => ({
            id: `trig_paak_${Date.now().toString(36)}`,
            source: 'ble',
            type: 'paak',
            ble_event: 'present',
            ble_device: '',
            target_rssi: 0
          })
        },
        {
          id: 'ble_presence',
          title: 'Bluetooth Presence / Proximity',
          desc: 'Trigger when your phone, BLE key fob, or paired device enters or exits range',
          icon: Bluetooth,
          color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
          create: (): AutomationTrigger => ({
            id: `trig_ble_${Date.now().toString(36)}`,
            source: 'ble',
            type: 'ble_presence',
            ble_event: 'enter',
            beacon_uuid: '',
            ble_device: '',
            target_rssi: -70
          })
        },
        {
          id: 'wifi_event',
          title: 'Wi-Fi / AP Connection Event',
          desc: 'Trigger on network connect/disconnect or when a client connects to the ESP32 SoftAP (with proximity RSSI)',
          icon: Wifi,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationTrigger => ({
            id: `trig_wifi_${Date.now().toString(36)}`,
            source: 'wifi',
            type: 'wifi_event',
            wifi_event: 'ap_client_connected',
            ssid: '',
            client_mac: '',
            target_rssi: 0
          })
        }
      ];
    }

    if (target.type === 'condition') {
      return [
        {
          id: 'triggered_by',
          title: 'Triggered By (CHOOSE Branching)',
          desc: 'Evaluate which trigger initiated this automation execution',
          icon: Radio,
          color: 'text-warning bg-warning-soft border-warning/30',
          create: (): AutomationCondition => ({
            id: `cond_trig_${Date.now().toString(36)}`,
            type: 'triggered_by',
            trigger_id: ''
          })
        },
        {
          id: 'can_state',
          title: 'Exact CAN Payload Match',
          desc: 'Evaluate live bus byte values with bitmask and equality/range operators',
          icon: Cpu,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationCondition => ({
            id: `cond_${Date.now().toString(36)}`,
            logic: 'leaf',
            can_id: '',
            bus: 0,
            byte: '',
            mask: '',
            operator: 'equal',
            value: ''
          })
        },
        {
          id: 'time_window',
          title: 'Time Window / Schedule',
          desc: 'Specify valid hours and days for actions to run',
          icon: Clock,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationCondition => ({
            id: `cond_time_${Date.now().toString(36)}`,
            type: 'time_condition',
            start_time: '',
            end_time: '',
            days: []
          })
        },
        {
          id: 'voltage_check',
          title: '12V Battery Voltage Check',
          desc: 'Confirm auxiliary 12V system is above or below threshold voltage',
          icon: Zap,
          color: 'text-warning bg-warning-soft border-warning/30',
          create: (): AutomationCondition => ({
            id: `cond_volt_${Date.now().toString(36)}`,
            type: 'voltage',
            voltage_dir: 'above',
            voltage_val: '12.4'
          })
        },
        {
          id: 'device_state',
          title: 'ESP32 Wi-Fi / AP Mode Condition',
          desc: 'Check connected Wi-Fi network (SSID), whether in AP mode, or connected device presence & signal strength (RSSI proximity)',
          icon: Wifi,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationCondition => ({
            id: `cond_wifi_${Date.now().toString(36)}`,
            type: 'device_state',
            device_property: 'wifi_ssid',
            target_string: '',
            operator: 'equal',
            target_bool: true,
            target_rssi: -65
          })
        },
        {
          id: 'ble_button_cond',
          title: 'Bluetooth Button',
          desc: 'Evaluate if a specific Bluetooth button/combo was pressed',
          icon: Bluetooth,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationCondition => ({
            id: `cond_ble_btn_${Date.now().toString(36)}`,
            type: 'ble_button',
            ble_button: 'any',
            ble_action: 'press'
          })
        },
        {
          id: 'paak_cond',
          title: 'Phone-as-a-Key (PaaK) Presence',
          desc: 'Check whether an enrolled companion phone (or any PaaK phone) is Near or Away',
          icon: Bluetooth,
          color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
          create: (): AutomationCondition => ({
            id: `cond_paak_${Date.now().toString(36)}`,
            type: 'paak',
            device_property: 'near',
            ble_device: '',
            target_bool: true,
            target_rssi: 0
          })
        },
        {
          id: 'ble_presence_cond',
          title: 'Bluetooth Presence / Proximity Condition',
          desc: 'Check whether phone beacon, key fob, or paired device is present or in specified range',
          icon: Bluetooth,
          color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
          create: (): AutomationCondition => ({
            id: `cond_ble_pres_${Date.now().toString(36)}`,
            type: 'ble_presence',
            device_property: 'beacon_present',
            beacon_uuid: '',
            ble_device: '',
            target_bool: true,
            target_rssi: -70
          })
        },
        {
          id: 'logic_and',
          title: 'AND Logic Block',
          desc: 'Group multiple conditions; ALL must evaluate to true',
          icon: Code,
          color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
          create: (): AutomationCondition => ({
            id: `cond_and_${Date.now().toString(36)}`,
            logic: 'and',
            conditions: []
          })
        },
        {
          id: 'logic_or',
          title: 'OR Logic Block',
          desc: 'Group multiple conditions; AT LEAST ONE must evaluate to true',
          icon: Code,
          color: 'text-accent bg-accent-soft border-accent/30',
          create: (): AutomationCondition => ({
            id: `cond_or_${Date.now().toString(36)}`,
            logic: 'or',
            conditions: []
          })
        },
        {
          id: 'logic_not',
          title: 'NOT Logic Block',
          desc: 'Invert condition outcome; condition must evaluate to false',
          icon: Code,
          color: 'text-danger bg-danger-soft border-danger/30',
          create: (): AutomationCondition => ({
            id: `cond_not_${Date.now().toString(36)}`,
            logic: 'not',
            conditions: []
          })
        }
      ];
    }

    // Action building blocks
    return [
      {
        id: 'flow_ifthen',
        title: 'If - Then - Else',
        desc: 'Perform actions conditionally based on nested condition evaluation',
        icon: GitFork,
        color: 'text-accent bg-accent-soft border-accent/30',
        create: (): AutomationAction => ({
          id: `act_ifthen_${Date.now().toString(36)}`,
          type: 'if_then',
          conditions: [],
          then: [],
          else: []
        })
      },
      {
        id: 'flow_choose',
        title: 'Choose (Sequential Branching)',
        desc: 'Multi-branch sequence executing the first matching condition',
        icon: Split,
        color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
        create: (): AutomationAction => ({
          id: `act_choose_${Date.now().toString(36)}`,
          type: 'choose',
          choices: [],
          default: []
        })
      },
      {
        id: 'flow_waitfor',
        title: 'Wait (Condition or Delay)',
        desc: 'Pause until a button or condition is met, or pause for a specified delay duration',
        icon: Clock,
        color: 'text-purple-600 dark:text-purple-400 bg-purple-500/15 border-purple-500/40',
        create: (): AutomationAction => ({
          id: `act_wait_${Date.now().toString(36)}`,
          type: 'wait_for',
          timeout_ms: 10000,
          delay_ms: 2000,
          interval_ms: 50,
          condition: {
            id: `cond_wait_${Date.now().toString(36)}`,
            type: 'ble_button',
            ble_button: 'any',
            ble_action: 'press'
          }
        })
      },
      {
        id: 'flow_repeat_until',
        title: 'Repeat Until (Loop)',
        desc: 'Repeat a sequence of actions on an interval until a stop condition or timeout is met',
        icon: Repeat,
        color: 'text-warning bg-warning-soft border-warning/30',
        create: (): AutomationAction => ({
          id: `act_repeat_${Date.now().toString(36)}`,
          type: 'repeat_until',
          interval_ms: 1000,
          timeout_ms: 30000,
          sequence: [],
          conditions: []
        })
      },
      {
        id: 'act_can_tx',
        title: 'Custom CAN Transmit',
        desc: 'Specify custom CAN frames with repeat and delay timing',
        icon: Radio,
        color: 'text-success bg-success-soft border-success/30',
        create: (): AutomationAction => ({
          id: `act_can_${Date.now().toString(36)}`,
          type: 'can_tx',
          can_id: '',
          bus: 0,
          payload: '',
          repeat: 1,
          delay_ms: 0
        })
      },
      {
        id: 'act_popup',
        title: 'Cluster Popup (OSD)',
        desc: 'Show notification vehicle cluster or CAN Do UI',
        icon: MessageSquare,
        color: 'text-accent bg-accent-soft border-accent/30',
        create: (): AutomationAction => ({
          id: `act_pop_${Date.now().toString(36)}`,
          type: 'track_popup',
          level: 'info',
          text: ''
        })
      },
      {
        id: 'hud_nav',
        title: 'HUD / Cluster Navigation Guidance',
        desc: 'Project turn-by-turn maneuver icon, distance (ft/mi or m/km), street name, and lane guidance on the HUD & Cluster',
        icon: Navigation,
        color: 'text-accent bg-accent-soft border-accent/30',
        create: (): AutomationAction => ({
          id: `act_hud_${Date.now().toString(36)}`,
          type: 'hud_nav',
          nav_action: 'update',
          icon: 1,
          distance_meters: 200,
          bars: 4,
          street: '',
          num_lanes: 0,
          lane_directions: [],
          lane_recommended: []
        })
      },
      {
        id: 'climate_target',
        title: 'Remote Climate Target',
        desc: 'Start remote cabin climate conditioning with target temperature (°C/°F), front defrost, and duration',
        icon: Thermometer,
        color: 'text-danger bg-danger-soft border-danger/30',
        create: (): AutomationAction => ({
          id: `act_clim_${Date.now().toString(36)}`,
          type: 'climate_target',
          target_temp_c: 22.0,
          defrost: false,
          duration_minutes: 15
        })
      },
      {
        id: 'cycle_entity',
        title: 'Cycle Entity State (Stepper)',
        desc: 'Cycle through levels/states (e.g. Off -> Low -> Med -> High) with optional Notification',
        icon: RotateCw,
        color: 'text-warning bg-warning-soft border-warning/30',
        create: (): AutomationAction => ({
          id: `act_cycle_${Date.now().toString(36)}`,
          type: 'cycle_entity',
          entity_id: 'drivers_seat_comfort',
          states: ['Off', 'Low Heat', 'Medium Heat', 'High Heat'],
          direction: 'forward',
          wrap: true,
          show_popup: true,
          popup_prefix: 'Driver Seat: '
        })
      },
      {
        id: 'precondition',
        title: 'Battery Preconditioning',
        desc: 'Trigger battery preconditioning',
        icon: Zap,
        color: 'text-warning bg-warning-soft border-warning/30',
        create: (): AutomationAction => ({
          id: `act_precon_${Date.now().toString(36)}`,
          type: 'precondition',
          precon_mode: 'persistent',
          precon_action: 'start'
        })
      }
    ];
  }, [target.type, availableTriggers]);

  // Filter building blocks
  const filteredBlocks = useMemo(() => {
    return buildingBlocks.filter(
      b => !query || b.title.toLowerCase().includes(query) || b.desc.toLowerCase().includes(query)
    );
  }, [buildingBlocks, query]);

  // Filter catalog commands
  const filteredCatalog = useMemo(() => {
    return (catalog?.commands || []).filter(cmd => {
      const cmdName = cmd.name || cmd.ha_metadata?.name || cmd.id || '';
      const cmdId = cmd.id || '';
      const stateCanId = cmd.state_can_id || cmd.network?.state_can_id || '';
      const actionCanId = cmd.action_can_id || cmd.network?.action_can_id || '';
      const matchesSearch =
        !query ||
        cmdName.toLowerCase().includes(query) ||
        cmdId.toLowerCase().includes(query) ||
        stateCanId.toLowerCase().includes(query) ||
        actionCanId.toLowerCase().includes(query) ||
        (cmd.options || []).some(o => o.label.toLowerCase().includes(query));
      const matchesCat = selectedCategory === 'all' || cmd.category === selectedCategory;
      return matchesSearch && matchesCat;
    });
  }, [catalog, query, selectedCategory]);

  const getBlockAvailability = (block: BuildingBlockDef): CommandAvailability | null => {
    if (target.type !== 'action') return null;
    if (block.id === 'act_can_tx') {
      const wired = getConnectedBuses(canTopology);
      if (wired.size === 0) {
        return {
          available: false,
          rxAvailable: false,
          txAvailable: false,
          rxBuses: [],
          txBuses: ['m_can'],
          dimmedReason: 'No CAN bus connected',
          txDimmedReason: 'No CAN bus connected',
          requiredBus: 'm_can',
          requiredBuses: ['m_can'],
          busWired: false,
          rxBusWired: false,
          txBusWired: false,
          missingBuses: ['m_can'],
          mitmSatisfied: true,
          reasonKind: 'bus',
        };
      }
      return null;
    }
    if (block.id === 'act_popup') {
      return getAutomationActionAvailability({ type: 'track_popup' }, catalog, canTopology, mitmBridgeEnabled);
    }
    if (block.id === 'hud_nav') {
      return getAutomationActionAvailability({ type: 'hud_nav' }, catalog, canTopology, mitmBridgeEnabled);
    }
    if (block.id === 'climate_target') {
      return getAutomationActionAvailability({ type: 'climate_target' }, catalog, canTopology, mitmBridgeEnabled);
    }
    if (block.id === 'precondition') {
      return getAutomationActionAvailability({ type: 'precondition' }, catalog, canTopology, mitmBridgeEnabled);
    }
    if (block.id === 'cycle_entity') {
      return getAutomationActionAvailability(
        { type: 'cycle_entity', entity_id: 'drivers_seat_comfort' },
        catalog,
        canTopology,
        mitmBridgeEnabled
      );
    }
    return null;
  };

  const handleSelectBlock = (block: BuildingBlockDef) => {
    const avail = getBlockAvailability(block);
    if (avail && !avail.available) return;
    target.onAdd(block.create());
    handleClose();
  };

  const handleSelectCatalogItem = (cmd: Command, opt?: CommandOption) => {
    const avail = getCommandAvailability(cmd, canTopology, mitmBridgeEnabled);
    if (target.type === 'action' && !avail.txAvailable) return;
    if ((target.type === 'trigger' || target.type === 'condition') && !avail.rxAvailable) return;
    if (target.type === 'trigger') {
      target.onAdd(commandToTrigger(cmd, opt));
    } else if (target.type === 'condition') {
      target.onAdd(commandToCondition(cmd, opt));
    } else {
      target.onAdd(commandToAction(cmd, opt));
    }
    handleClose();
  };

  const handleGoToBusSettings = (e: React.MouseEvent) => {
    e.stopPropagation();
    handleClose();
    onNavigateToSettings?.();
  };

  const defaultTitle = {
    trigger: 'Add Trigger',
    condition: 'Add Condition',
    action: 'Add Action'
  }[target.type];

  return (
    <div
      onClick={handleClose}
      className={`fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-backdrop backdrop-blur-sm transition-opacity duration-200 ease-out ${isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
    >
      <div
        onClick={e => e.stopPropagation()}
        className={`relative w-full max-w-2xl bg-overlay text-overlay-foreground border border-border rounded-2xl shadow-overlay overflow-hidden flex flex-col max-h-[88vh] transition-all duration-200 ease-out transform ${isOpen ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-95 translate-y-3'
          }`}
      >
        {/* Header */}
        <div className="p-4 border-b border-separator flex items-center justify-between gap-3 bg-surface pr-12">
          <div>
            <h3 className="text-sm font-bold text-foreground leading-snug">
              {target.title || defaultTitle}
            </h3>
            <p className="text-[11px] text-muted">
              {target.contextHint || 'Select a building block or vehicle catalog command'}
            </p>
          </div>
        </div>

        {/* Upper Right Close Button */}
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close modal"
          className="absolute top-3.5 right-3.5 z-20 w-8 h-8 rounded-full bg-surface-secondary hover:bg-surface-tertiary text-muted hover:text-foreground flex items-center justify-center transition border border-border/50 shadow-sm"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Search Bar & Nav Filter */}
        <div className="p-3 border-b border-separator bg-surface flex flex-col gap-2">
          <div className="relative w-full">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={`Search ${target.type} elements or catalog commands...`}
              autoFocus
              className="w-full h-9 bg-surface-secondary border border-border rounded-xl pl-8 pr-8 text-xs text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus transition"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
            <Tabs
              selectedKey={activeTab}
              onSelectionChange={key => setActiveTab(key as 'all' | 'blocks' | 'catalog')}
              className="w-fit max-w-full min-w-0"
            >
              <Tabs.ListContainer className="rounded-xl bg-surface-secondary border border-border">
                <Tabs.List aria-label="Filter Elements" className="gap-1 p-1">
                  <Tabs.Tab
                    id="all"
                    className="relative w-auto h-7 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 text-muted hover:text-foreground data-[selected=true]:text-accent-foreground data-[selected=true]:hover:text-accent-foreground"
                  >
                    <span>All</span>
                    <Tabs.Indicator className="rounded-lg bg-accent shadow-sm" />
                  </Tabs.Tab>

                  <Tabs.Tab
                    id="blocks"
                    className="relative w-auto h-7 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 text-muted hover:text-foreground data-[selected=true]:text-accent-foreground data-[selected=true]:hover:text-accent-foreground"
                  >
                    <span>Blocks ({filteredBlocks.length})</span>
                    <Tabs.Indicator className="rounded-lg bg-accent shadow-sm" />
                  </Tabs.Tab>

                  <Tabs.Tab
                    id="catalog"
                    className="relative w-auto h-7 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 text-muted hover:text-foreground data-[selected=true]:text-accent-foreground data-[selected=true]:hover:text-accent-foreground"
                  >
                    <span>Catalog ({filteredCatalog.length})</span>
                    <Tabs.Indicator className="rounded-lg bg-accent shadow-sm" />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>

            {activeTab !== 'blocks' && categories.length > 0 && (
              <select
                value={selectedCategory}
                onChange={e => setSelectedCategory(e.target.value)}
                aria-label="Filter by category"
                className="h-9 max-w-full sm:max-w-[200px] bg-surface-secondary border border-border rounded-xl px-2.5 text-xs text-foreground focus:outline-none focus:border-focus"
              >
                <option value="all">All Categories</option>
                {categories.map(c => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Scrollable Content Body */}
        <div className="p-4 overflow-y-auto space-y-5 flex-1">
          {/* Section 1: Building Blocks */}
          {(activeTab === 'all' || activeTab === 'blocks') && filteredBlocks.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <span>Building Blocks &amp; Flow Control</span>
                <span className="text-muted font-mono">({filteredBlocks.length})</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {filteredBlocks.map(block => {
                  const Icon = block.icon;
                  const avail = getBlockAvailability(block);
                  const isDimmed = Boolean(avail && !avail.available);
                  return (
                    <div
                      key={block.id}
                      className={`group p-3 rounded-xl bg-surface-secondary border border-border transition text-left flex items-start gap-2.5 ${
                        isDimmed
                          ? 'opacity-55 border-warning/35'
                          : 'hover:border-accent hover:bg-surface-tertiary cursor-pointer'
                      }`}
                      onClick={() => {
                        if (!isDimmed) handleSelectBlock(block);
                      }}
                      role="button"
                      tabIndex={isDimmed ? -1 : 0}
                      aria-disabled={isDimmed}
                      onKeyDown={e => {
                        if (!isDimmed && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          handleSelectBlock(block);
                        }
                      }}
                    >
                      <div className={`p-2 rounded-lg border flex-shrink-0 ${block.color}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-xs font-bold text-foreground group-hover:text-accent transition flex items-center justify-between gap-1">
                          <span className="truncate">{block.title}</span>
                          {!isDimmed && (
                            <ChevronRight className="w-3.5 h-3.5 text-muted group-hover:text-accent transition shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-muted line-clamp-2 leading-relaxed">
                          {block.desc}
                        </p>
                        {isDimmed && avail?.dimmedReason && (
                          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-warning-soft/75 text-warning-soft-foreground border border-warning/40">
                              <AlertTriangle className="w-2.5 h-2.5 text-warning shrink-0" />
                              <span>{avail.dimmedReason}</span>
                            </span>
                            {onNavigateToSettings && (
                              <button
                                type="button"
                                onClick={handleGoToBusSettings}
                                className="text-[10px] font-semibold text-accent hover:underline cursor-pointer"
                              >
                                Bus Settings
                              </button>
                            )}
                          </div>
                        )}
                        {!isDimmed && avail?.warningBadge && (
                          <div className="pt-0.5">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-warning-soft/55 text-warning-soft-foreground border border-warning/35">
                              <span>{avail.warningBadge}</span>
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Section 2: Vehicle Catalog Presets */}
          {(activeTab === 'all' || activeTab === 'catalog') && (
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <span>Vehicle Catalog Commands</span>
                <span className="text-muted font-mono">({filteredCatalog.length})</span>
              </div>

              {filteredCatalog.length === 0 ? (
                <div className="p-6 rounded-xl bg-surface-secondary border border-dashed border-border text-center text-xs text-muted">
                  No catalog commands match your search query.
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredCatalog.map(rawCmd => {
                    const cmd = resolveVariant(rawCmd, null);
                    const hasOptions = cmd.options && cmd.options.length > 0;
                    const avail = getCommandAvailability(cmd, canTopology, mitmBridgeEnabled);
                    const isActionTarget = target.type === 'action';
                    const roleBuses = isActionTarget ? avail.txBuses : avail.rxBuses;
                    const busLabel = roleBuses.length > 0
                      ? formatBusListLabel(roleBuses)
                      : getBusLabel(avail.requiredBus, true);
                    const isRoleWired = isActionTarget ? avail.txAvailable : avail.rxAvailable;
                    const isRoleBlocked = !isRoleWired;
                    const roleDimmedReason = isActionTarget ? avail.txDimmedReason : avail.rxDimmedReason;
                    return (
                      <div
                        key={cmd.id}
                        className={`p-3 rounded-xl bg-surface-secondary border transition flex flex-col gap-2 ${
                          isRoleBlocked
                            ? 'opacity-55 border-warning/35'
                            : 'border-border hover:border-border-secondary'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-bold text-foreground truncate">
                                {cmd.name || cmd.ha_metadata?.name || cmd.id}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-tertiary text-muted font-mono border border-border">
                                {cmd.category}
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                                  isRoleWired
                                    ? 'bg-surface-tertiary text-foreground border-border'
                                    : 'bg-warning-soft/60 text-warning-soft-foreground border-warning/40'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    isRoleWired ? 'bg-success' : 'bg-warning'
                                  }`}
                                />
                                <span>{busLabel}</span>
                              </span>
                              {isRoleBlocked && roleDimmedReason && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-warning-soft/75 text-warning-soft-foreground border border-warning/45">
                                  <AlertTriangle className="w-2.5 h-2.5 text-warning shrink-0" />
                                  <span>{roleDimmedReason}</span>
                                </span>
                              )}
                              {!isRoleBlocked && isActionTarget && avail.warningBadge && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-warning-soft/55 text-warning-soft-foreground border border-warning/35">
                                  <span>{avail.warningBadge}</span>
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-[10px] text-muted font-mono mt-0.5">
                              {(cmd.state_can_id || cmd.network?.state_can_id) && (
                                <span>RX: {cmd.state_can_id || cmd.network?.state_can_id}</span>
                              )}
                              {(cmd.action_can_id || cmd.network?.action_can_id) && (
                                <span>TX: {cmd.action_can_id || cmd.network?.action_can_id}</span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isRoleBlocked && onNavigateToSettings && (
                              <button
                                type="button"
                                onClick={handleGoToBusSettings}
                                className="px-2 py-1 rounded-lg text-[11px] font-semibold text-accent hover:underline cursor-pointer"
                              >
                                Bus Settings
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isRoleBlocked}
                              onClick={() => handleSelectCatalogItem(cmd)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                                isRoleBlocked
                                  ? 'bg-surface-tertiary text-muted border border-border cursor-not-allowed'
                                  : 'bg-accent text-accent-foreground hover:bg-accent-hover cursor-pointer'
                              }`}
                            >
                              Select Command
                            </button>
                          </div>
                        </div>

                        {/* Direct Option/State selection */}
                        {hasOptions && (
                          <div className={`pt-2 border-t border-separator flex items-center gap-1.5 flex-wrap ${isRoleBlocked ? 'pointer-events-none' : ''}`}>
                            <span className="text-[10px] text-muted font-medium">Or pick state:</span>
                            {cmd.options!.map((opt, optIdx) => (
                              <button
                                key={optIdx}
                                type="button"
                                disabled={isRoleBlocked}
                                onClick={() => handleSelectCatalogItem(cmd, opt)}
                                className="px-2 py-0.5 rounded text-[10px] font-mono text-accent bg-surface-tertiary hover:bg-accent-soft hover:text-accent-soft-foreground border border-border hover:border-accent/40 transition"
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
