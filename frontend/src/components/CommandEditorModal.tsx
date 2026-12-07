import React, { useState, useEffect, useMemo } from 'react';
import {
  Tabs,
  Button,
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
  ModalHeader,
  ModalHeading,
  ModalBody,
  ModalFooter
} from '@heroui/react';
import { Command, CommandRole, CommandNetwork, CommandMitmConfig, MitmMode, MitmDirection, MitmRequirement, VehicleBusId, Catalog, CommandOption, CommandStep, ContributorInfo, getCommandContributors, ByteMap } from '../types/catalog';
import { validateCommand, getAllKnownFeatures } from '../utils/canValidator';
import { parseCanCaptureNote } from '../utils/canCaptureParser';
import { compileToByteMap } from '../utils/automationConverters';
import { cleanMitmConfig, isRangeCommand, physicalToRawByte, rawByteToPhysical, getDefaultPhysicalValue } from '../utils/catalogUtils';
import { EGMP_BUSES, getCommandRxBuses, getCommandTxBuses, getCommandMitmBus, getBusLabel } from '../utils/busTopology';
import { PayloadByteVisualizer } from './PayloadByteVisualizer';
import { PayloadByteEditor } from './PayloadByteEditor';
import { DraftNumberInput } from './DraftNumberInput';
import { StateDefinitionsEditor } from './StateDefinitionsEditor';
import { MdiIcon, COMMON_HA_DOMAINS, SUGGESTED_MDI_ICONS, getHaDomainBadgeStyle } from './MdiIcon';
import {
  X,
  Plus,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Info,
  Layers,
  Sparkles,
  Github,
  User,
  Car,
  FileText,
  ChevronDown,
  ChevronUp,
  Home,
  Sliders
} from 'lucide-react';

interface CommandEditorModalProps {
  initialCommand?: Command | null;
  catalog: Catalog;
  isOpen: boolean;
  onClose: () => void;
  onSave: (cmd: Command, isNew: boolean, originalId?: string) => void;
  onDelete?: (cmdId: string) => void;
  onOpenCanCapture?: () => void;
}

const COMMON_CATEGORIES = [
  'Steering Wheel',
  'Dashboard / Center Console',
  'Comfort & Climate',
  'Vehicle State & Safety',
  'Battery Preconditioning',
  'Cluster OSD Popups',
  'EV Charging Limits',
  'Seats & Steering Wheel Comfort',
  'Cabin Climate Control',
  'Vehicle Actuators & Features',
  'Home Assistant & Cloud',
  'Environment & Weather',
  'Battery & Power',
  'Schedule & Calendar'
];

const COMMAND_TYPES = [
  'can_tx',
  'can_state',
  'popup',
  'precondition',
  'climate_target',
  'param_range',
  'voltage',
  'speed_zero',
  'day_of_week',
  'time_window',
  'mqtt'
];

export const CommandEditorModal: React.FC<CommandEditorModalProps> = ({
  initialCommand,
  catalog,
  isOpen,
  onClose,
  onSave,
  onDelete,
  onOpenCanCapture
}) => {
  const isNew = !initialCommand;
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [formData, setFormData] = useState<Partial<Command>>({
    id: '',
    name: '',
    category: 'Steering Wheel',
    roles: ['trigger'],
    state_can_id: '0x448',
    bus: 0,
    from_payload: '',
    to_payload: '',
    match_payload: '',
    type: 'can_tx',
    requires_feature: '',
    tags: [],
    options: [],
    steps: [],
    popup_message: '',
    delay_ms: 20,
    ha_domain: 'event',
    icon: 'mdi:steering',
    mdi: 'mdi:steering',
    device_class: ''
  });

  const [tagsInput, setTagsInput] = useState('');
  const [activePayloadMode, setActivePayloadMode] = useState<'transition' | 'match' | 'options' | 'steps' | 'range'>('transition');
  const [rangeEncodingMode, setRangeEncodingMode] = useState<'raw_bounds' | 'factor_offset'>('raw_bounds');
  const [basePayloadInput, setBasePayloadInput] = useState('');
  const [mitmBlockIdsInput, setMitmBlockIdsInput] = useState('');
  const [mitmReverseBlockIdsInput, setMitmReverseBlockIdsInput] = useState('');
  const [mitmMatchInput, setMitmMatchInput] = useState('');
  const [isIdManuallyEdited, setIsIdManuallyEdited] = useState(false);
  const [contributorsList, setContributorsList] = useState<ContributorInfo[]>([
    { name: '', github: '', notes: '', tested_vehicle: '', role: '' }
  ]);

  const formatMitmMatchString = (match?: ByteMap): string => {
    if (!match || typeof match !== 'object') return '';
    return Object.entries(match)
      .filter(([k, v]) => Boolean(k && v))
      .map(([k, v]) => `${k}:${v}`)
      .join(' ');
  };

  const parseMitmMatchString = (raw: string): ByteMap | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const out: ByteMap = {};
    const tokens = trimmed.split(/[\s,;]+/).filter(Boolean);
    for (const tok of tokens) {
      const m = tok.match(/^(D[1-8])[:=]((?:0x)?[0-9a-fA-F]{1,2})$/i);
      if (m) {
        const key = m[1].toUpperCase();
        const hex = m[2].replace(/^0x/i, '').toUpperCase().padStart(2, '0');
        out[key] = `0x${hex}`;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const handleAddContributor = () => {
    setContributorsList(prev => [...prev, { name: '', github: '', notes: '', tested_vehicle: '', role: '' }]);
  };

  const handleUpdateContributor = (index: number, field: keyof ContributorInfo, value: string) => {
    setContributorsList(prev => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const handleRemoveContributor = (index: number) => {
    setContributorsList(prev => {
      if (prev.length <= 1) {
        return [{ name: '', github: '', notes: '', role: '' }];
      }
      return prev.filter((_, i) => i !== index);
    });
  };

  const [showCaptureBox, setShowCaptureBox] = useState(false);
  const [captureNoteText, setCaptureNoteText] = useState('');

  const captureParseResult = useMemo(() => {
    if (!captureNoteText.trim()) return null;
    return parseCanCaptureNote(captureNoteText);
  }, [captureNoteText]);

  const handleApplyCaptureNote = () => {
    if (!captureParseResult?.command) return;
    const cmd = captureParseResult.command;
    setFormData(prev => ({
      ...prev,
      id: cmd.id || prev.id,
      name: cmd.name || prev.name,
      category: cmd.category || prev.category,
      subcategory: cmd.subcategory || prev.subcategory,
      can_id: cmd.can_id || prev.can_id,
      state_can_id: cmd.state_can_id || prev.state_can_id,
      action_can_id: cmd.action_can_id || prev.action_can_id,
      options: cmd.options || prev.options,
      steps: cmd.steps || prev.steps,
      tags: Array.from(new Set([...(prev.tags || []), ...(cmd.tags || [])]))
    }));
    if (cmd.id) setIsIdManuallyEdited(true);
    if (cmd.options && cmd.options.length > 0) {
      setActivePayloadMode('options');
    }
    setShowCaptureBox(false);
  };

  // Compute all available categories from default presets plus active catalog commands
  const availableCategories = useMemo(() => {
    const cats = new Set([
      ...COMMON_CATEGORIES,
      ...catalog.commands.map(c => c.category).filter(Boolean)
    ]);
    return Array.from(cats).sort();
  }, [catalog.commands]);

  // Compute available subcategories (optionally filtered by current category)
  const availableSubcategories = useMemo(() => {
    const subcats = new Set(
      catalog.commands
        .filter(c => !formData.category || c.category.toLowerCase() === formData.category.toLowerCase())
        .map(c => c.subcategory)
        .filter(Boolean) as string[]
    );
    return Array.from(subcats).sort();
  }, [catalog.commands, formData.category]);

  // Populate when modal opens
  useEffect(() => {
    if (initialCommand) {
      const stateCan = initialCommand.state_can_id || initialCommand.network?.state_can_id || initialCommand.can_id || '';
      const actionCan = initialCommand.action_can_id || initialCommand.network?.action_can_id || '';
      const resolvedIcon = initialCommand.icon || initialCommand.mdi || initialCommand.ha_metadata?.icon || 'mdi:steering';
      const hydratedRxBuses = getCommandRxBuses(initialCommand);
      const hydratedTxBuses = getCommandTxBuses(initialCommand);
      const existingMitm = initialCommand.network?.mitm;
      const hydratedMitm: CommandMitmConfig | undefined =
        existingMitm && existingMitm.mode && existingMitm.mode !== 'none'
          ? {
              ...existingMitm,
              bus: existingMitm.bus ?? getCommandMitmBus(initialCommand),
              direction:
                existingMitm.direction ??
                (existingMitm.source_bus === 0 && existingMitm.target_bus === 1
                  ? 'vehicle_to_module'
                  : 'module_to_vehicle'),
              requirement: existingMitm.requirement ?? 'none',
            }
          : undefined;
      setFormData({
        ...initialCommand,
        name: initialCommand.name || initialCommand.ha_metadata?.name || '',
        ha_domain: initialCommand.ha_domain || initialCommand.ha_metadata?.domain || 'event',
        icon: resolvedIcon,
        mdi: initialCommand.mdi || resolvedIcon,
        device_class: initialCommand.device_class || (initialCommand.ha_metadata as any)?.device_class || '',
        state_can_id: stateCan,
        action_can_id: actionCan,
        bus: initialCommand.bus ?? initialCommand.network?.bus,
        action_bus: initialCommand.action_bus ?? initialCommand.network?.action_bus,
        network: {
          ...(initialCommand.network || {}),
          rx_buses: hydratedRxBuses,
          ...(hydratedTxBuses.length > 0 ? { tx_buses: hydratedTxBuses } : {}),
          ...(hydratedMitm ? { mitm: hydratedMitm } : {}),
        },
      });
      setIsIdManuallyEdited(true);
      setTagsInput(initialCommand.tags?.join(', ') || '');
      const initialMitm = initialCommand.network?.mitm;
      setMitmBlockIdsInput(initialMitm?.block_can_ids?.join(', ') || '');
      setMitmReverseBlockIdsInput(initialMitm?.reverse_block_can_ids?.join(', ') || '');
      setMitmMatchInput(formatMitmMatchString(initialMitm?.match));
      const bp = initialCommand.network?.base_payload;
      setBasePayloadInput(
        Array.isArray(bp)
          ? bp.map(v => typeof v === 'string' ? v.replace(/^0x/i, '').toUpperCase().padStart(2, '0') : Number(v).toString(16).toUpperCase().padStart(2, '0')).join(' ')
          : ''
      );
      const usesFactorOffset = initialCommand.network?.raw_min === undefined && (initialCommand.network?.factor !== undefined || initialCommand.network?.offset !== undefined);
      setRangeEncodingMode(usesFactorOffset ? 'factor_offset' : 'raw_bounds');
      const contribs = getCommandContributors(initialCommand);
      if (contribs.length > 0) {
        setContributorsList(
          contribs.map(c => ({
            name: c.name || '',
            github: c.github || '',
            notes: c.notes || initialCommand.notes || '',
            tested_vehicle: c.tested_vehicle || initialCommand.tested_vehicle || '',
            role: c.role || ''
          }))
        );
      } else {
        setContributorsList([{
          name: '',
          github: '',
          notes: initialCommand.notes || '',
          tested_vehicle: initialCommand.tested_vehicle || '',
          role: ''
        }]);
      }
      if (isRangeCommand(initialCommand)) {
        setActivePayloadMode('range');
      } else if (initialCommand.options && initialCommand.options.length > 0) {
        setActivePayloadMode('options');
      } else if (initialCommand.steps && initialCommand.steps.length > 0) {
        setActivePayloadMode('steps');
      } else if (initialCommand.match_payload || initialCommand.match) {
        setActivePayloadMode('match');
      } else {
        setActivePayloadMode('transition');
      }
    } else {
      setFormData({
        id: '',
        name: '',
        category: 'Steering Wheel',
        roles: ['trigger'],
        state_can_id: '0x',
        bus: undefined,
        action_bus: undefined,
        network: {
          rx_buses: ['m_can'],
        },
        from_payload: '* * * * * 0*',
        to_payload: '* * * * * 1*',
        match_payload: '',
        type: 'can_tx',
        requires_feature: '',
        tags: [],
        options: [],
        steps: [],
        popup_message: '',
        delay_ms: 20,
        ha_domain: 'event',
        icon: 'mdi:steering',
        mdi: 'mdi:steering',
        device_class: ''
      });
      setIsIdManuallyEdited(false);
      setTagsInput('');
      setBasePayloadInput('');
      setMitmBlockIdsInput('');
      setMitmReverseBlockIdsInput('');
      setMitmMatchInput('');
      setRangeEncodingMode('raw_bounds');
      setActivePayloadMode('transition');

      // Pre-fill author info from saved local storage if available
      try {
        const saved = localStorage.getItem('can_do_last_contributor');
        if (saved) {
          const parsed = JSON.parse(saved);
          setContributorsList([
            {
              name: parsed.name || '',
              github: parsed.github || '',
              notes: parsed.notes || '',
              tested_vehicle: parsed.tested_vehicle || '',
              role: parsed.role || ''
            }
          ]);
        } else {
          setContributorsList([{ name: '', github: '', notes: '', tested_vehicle: '', role: '' }]);
        }
      } catch {
        setContributorsList([{ name: '', github: '', notes: '', tested_vehicle: '', role: '' }]);
      }
    }
  }, [initialCommand, isOpen]);

  if (!isOpen) return null;

  const knownFeatures = Array.from(getAllKnownFeatures(catalog));
  const issues = validateCommand(formData, catalog, isNew, initialCommand?.id);
  const errors = issues.filter(i => i.type === 'error');
  const warnings = issues.filter(i => i.type === 'warning');
  const canSave = errors.length === 0 && (formData.id?.trim() !== '') && (formData.name?.trim() !== '');

  const handleRoleToggle = (role: CommandRole) => {
    const current = formData.roles || [];
    if (current.includes(role)) {
      if (current.length > 1) {
        setFormData({ ...formData, roles: current.filter(r => r !== role) });
      }
    } else {
      setFormData({ ...formData, roles: [...current, role] });
    }
  };

  const handleNameChange = (name: string) => {
    // If new command and ID hasn't been manually heavily edited, generate a friendly slug
    if (isNew && !isIdManuallyEdited) {
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      setFormData(prev => ({ ...prev, name, id: slug || 'new_command' }));
    } else {
      setFormData(prev => ({ ...prev, name }));
    }
  };

  const handleIdChange = (raw: string) => {
    setIsIdManuallyEdited(true);
    // Strictly enforce lowercase letters, numbers, and underscores
    // Convert whitespace and hyphens into underscores, strip everything else
    const sanitized = raw
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
      .replace(/[^a-z0-9_]/g, '');
    setFormData(prev => ({ ...prev, id: sanitized }));
  };

  const handleRegenerateIdFromName = () => {
    if (!formData.name) return;
    const slug = formData.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    setFormData(prev => ({ ...prev, id: slug || 'new_command' }));
    setIsIdManuallyEdited(true);
  };

  const handleTagsChange = (val: string) => {
    setTagsInput(val);
    const split = val
      .split(',')
      .map(t => t.trim().toLowerCase().replace(/[^a-z0-9_]/g, ''))
      .filter(t => t.length > 0);
    setFormData(prev => ({ ...prev, tags: split }));
  };

  // Option row helpers
  const handleAddOption = () => {
    const newOpt: CommandOption = {
      label: `Option ${(formData.options?.length || 0) + 1}`,
      payload: '00 00 00 00 00 00 00 00',
      default: formData.options?.length === 0
    };
    setFormData(prev => ({
      ...prev,
      options: [...(prev.options || []), newOpt]
    }));
  };

  const handleUpdateOption = (index: number, updated: Partial<CommandOption>) => {
    const updatedOptions = [...(formData.options || [])];
    updatedOptions[index] = { ...updatedOptions[index], ...updated };
    if (updated.default) {
      // Unset other defaults
      updatedOptions.forEach((opt, idx) => {
        if (idx !== index) opt.default = false;
      });
    }
    setFormData(prev => ({ ...prev, options: updatedOptions }));
  };

  const handleRemoveOption = (index: number) => {
    const updatedOptions = (formData.options || []).filter((_, idx) => idx !== index);
    setFormData(prev => ({ ...prev, options: updatedOptions }));
  };

  // Step row helpers
  const handleAddStep = () => {
    const newStep: CommandStep = {
      payload: '* * * * * * * *',
      repeat: 3
    };
    setFormData(prev => ({
      ...prev,
      steps: [...(prev.steps || []), newStep]
    }));
  };

  const handleUpdateStep = (index: number, updated: Partial<CommandStep>) => {
    const updatedSteps = [...(formData.steps || [])];
    updatedSteps[index] = { ...updatedSteps[index], ...updated };
    setFormData(prev => ({ ...prev, steps: updatedSteps }));
  };

  const handleRemoveStep = (index: number) => {
    const updatedSteps = (formData.steps || []).filter((_, idx) => idx !== index);
    setFormData(prev => ({ ...prev, steps: updatedSteps }));
  };

  const updateNetworkRange = (patch: Partial<CommandNetwork>) => {
    setFormData(prev => ({
      ...prev,
      network: {
        bus: prev.bus ?? 0,
        ...(prev.network || {}),
        ...patch
      }
    }));
  };

  const activateRangeMode = (extraUpdates: Partial<Command> = {}) => {
    setActivePayloadMode('range');
    setFormData(prev => {
      const existingNet = prev.network || {};
      const nextNet: CommandNetwork = {
        bus: prev.bus ?? 0,
        state_byte: 'D1',
        mask: '0xFF',
        min: 0,
        max: 100,
        step: 1,
        ...existingNet,
      };
      if (nextNet.raw_min === undefined && nextNet.factor === undefined && nextNet.offset === undefined) {
        nextNet.raw_min = '0x00';
        nextNet.raw_max = '0x64';
      }
      const nextHaDomain = (!prev.ha_domain || prev.ha_domain === 'event' || prev.ha_domain === 'button')
        ? (prev.roles?.includes('action') ? 'number' : 'sensor')
        : prev.ha_domain;
      return {
        ...prev,
        type: 'param_range',
        ha_domain: nextHaDomain,
        ...extraUpdates,
        network: nextNet,
      };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;

    const cleanedId = (formData.id || '').trim().replace(/^_+|_+$/g, '');

    // Clean up fields based on activePayloadMode
    const cleaned: Command = {
      ...formData,
      id: cleanedId,
      name: formData.name!.trim(),
      category: formData.category!.trim(),
      roles: formData.roles || ['trigger'],
      bus: formData.bus ?? 0,
    } as Command;

    if (formData.subcategory && formData.subcategory.trim() !== '') {
      cleaned.subcategory = formData.subcategory.trim();
    } else {
      delete cleaned.subcategory;
    }

    const formatCanId = (id?: string) => {
      if (!id) return undefined;
      const t = id.trim();
      if (!t) return undefined;
      return t.toLowerCase().startsWith('0x') ? `0x${t.slice(2).toUpperCase()}` : `0x${t.toUpperCase()}`;
    };

    if (formData.state_can_id && formData.state_can_id.trim() !== '') {
      cleaned.state_can_id = formatCanId(formData.state_can_id);
    } else {
      delete cleaned.state_can_id;
    }
    if (formData.action_can_id && formData.action_can_id.trim() !== '') {
      cleaned.action_can_id = formatCanId(formData.action_can_id);
    } else {
      delete cleaned.action_can_id;
    }
    delete cleaned.can_id;

    // Range helper: update network fields cleanly
    const isRange = activePayloadMode === 'range' || cleaned.type === 'param_range';

    // Ensure network structure is preserved and synchronized with logical buses
    const isTxCapable = Boolean(
      cleaned.roles?.includes('action') ||
      cleaned.action_can_id ||
      (cleaned.steps && cleaned.steps.length > 0) ||
      cleaned.options?.some(o => (o.steps && o.steps.length > 0) || o.payload)
    );
    const rxBuses =
      formData.network?.rx_buses && formData.network.rx_buses.length > 0
        ? Array.from(new Set(formData.network.rx_buses))
        : getCommandRxBuses(cleaned);
    const txBuses = isTxCapable
      ? (formData.network?.tx_buses && formData.network.tx_buses.length > 0
          ? Array.from(new Set(formData.network.tx_buses))
          : rxBuses.length > 0
            ? [rxBuses[0]]
            : (['m_can'] as VehicleBusId[]))
      : [];

    const normalizedMitm = cleanMitmConfig(formData.network?.mitm);
    const nextNetwork: CommandNetwork = {
      ...(formData.network || {}),
      type: isRange
        ? (cleaned.action_can_id ? (cleaned.state_can_id ? 'can_rx_tx' : 'can_tx') : 'can_rx')
        : (cleaned.type || formData.network?.type || (cleaned.action_can_id ? 'can_rx_tx' : 'can_rx')),
      ...(cleaned.state_can_id ? { state_can_id: cleaned.state_can_id } : {}),
      ...(cleaned.action_can_id ? { action_can_id: cleaned.action_can_id } : {}),
      ...(rxBuses.length > 0 ? { rx_buses: rxBuses } : {}),
      ...(normalizedMitm ? { mitm: normalizedMitm } : {}),
    };
    if (isTxCapable && txBuses.length > 0) {
      nextNetwork.tx_buses = txBuses;
    } else {
      delete nextNetwork.tx_buses;
    }
    delete nextNetwork.bus;
    delete nextNetwork.action_bus;
    delete nextNetwork.vehicle_bus;
    delete cleaned.bus;
    delete cleaned.action_bus;
    if (!normalizedMitm) {
      delete nextNetwork.mitm;
    }
    cleaned.network = nextNetwork;

    if (isRange) {
      cleaned.type = 'param_range';
      if (!cleaned.network.state_byte && !cleaned.network.byte) {
        cleaned.network.state_byte = 'D1';
      }
      if (cleaned.network.delay_ms === undefined) {
        cleaned.network.delay_ms = cleaned.delay_ms ?? 20;
      }
      const parsedBase = basePayloadInput
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .slice(0, 8)
        .map(tok => {
          const cleanHex = tok.replace(/^0x/i, '').toUpperCase().padStart(2, '0');
          return /^[0-9A-F]{2}$/.test(cleanHex) ? `0x${cleanHex}` : '0x00';
        });
      if (parsedBase.length > 0) {
        while (parsedBase.length < 8) parsedBase.push('0x00');
        cleaned.network.base_payload = parsedBase;
      } else {
        delete cleaned.network.base_payload;
      }
      delete cleaned.from_payload;
      delete cleaned.to_payload;
      delete cleaned.match_payload;
      delete cleaned.match;
      delete cleaned.options;
      if (!cleaned.steps || cleaned.steps.length === 0) delete cleaned.steps;
    } else if (activePayloadMode === 'transition') {
      delete cleaned.match_payload;
      delete cleaned.options;
      delete cleaned.steps;
    } else if (activePayloadMode === 'match') {
      delete cleaned.from_payload;
      delete cleaned.to_payload;
      delete cleaned.options;
      delete cleaned.steps;
    } else if (activePayloadMode === 'options') {
      delete cleaned.from_payload;
      delete cleaned.to_payload;
      delete cleaned.match_payload;
      delete cleaned.steps;
    } else if (activePayloadMode === 'steps') {
      delete cleaned.from_payload;
      delete cleaned.to_payload;
      delete cleaned.match_payload;
      delete cleaned.options;
    }

    if (formData.ha_domain && formData.ha_domain.trim() !== '') {
      cleaned.ha_domain = formData.ha_domain.trim();
    } else {
      delete cleaned.ha_domain;
    }

    const iconVal = (formData.icon || formData.mdi || '').trim();
    if (iconVal) {
      const formattedIcon = iconVal.startsWith('mdi:') ? iconVal : `mdi:${iconVal}`;
      cleaned.icon = formattedIcon;
      cleaned.mdi = formattedIcon;
    } else {
      delete cleaned.icon;
      delete cleaned.mdi;
    }

    if (formData.device_class && formData.device_class.trim() !== '') {
      cleaned.device_class = formData.device_class.trim();
    } else {
      delete cleaned.device_class;
    }

    // Keep ha_metadata synchronized with the edited top-level name, domain, and icon
    cleaned.ha_metadata = {
      ...(cleaned.ha_metadata || {}),
      name: cleaned.name,
      ...(cleaned.ha_domain ? { domain: cleaned.ha_domain } : {}),
      ...(cleaned.icon ? { icon: cleaned.icon } : {}),
    };

    const validContributors = contributorsList
      .map(c => ({
        name: c.name?.trim() || undefined,
        github: c.github?.trim().replace(/^@/, '') || undefined,
        notes: c.notes?.trim() || undefined,
        tested_vehicle: c.tested_vehicle?.trim() || undefined,
        role: c.role?.trim() || undefined
      }))
      .filter(c => Boolean(c.name || c.github || c.notes || c.tested_vehicle || c.role));

    if (validContributors.length > 0) {
      cleaned.contributors = validContributors;
      cleaned.contributor = validContributors[0]; // backward compatibility
      if (validContributors[0].tested_vehicle) {
        cleaned.tested_vehicle = validContributors[0].tested_vehicle;
      } else {
        delete cleaned.tested_vehicle;
      }
      if (validContributors[0].notes) {
        cleaned.notes = validContributors[0].notes;
      } else {
        delete cleaned.notes;
      }
      try {
        localStorage.setItem(
          'can_do_last_contributor',
          JSON.stringify(validContributors[0])
        );
      } catch { }
    } else {
      delete cleaned.contributors;
      delete cleaned.contributor;
      delete cleaned.tested_vehicle;
      delete cleaned.notes;
    }

    onSave(cleaned, isNew, initialCommand?.id);
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-sm">
        <ModalContainer placement="center" scroll="inside" className="p-4 sm:p-6">
          <ModalDialog className="relative w-full max-w-3xl rounded-[16px] border border-border bg-overlay text-overlay-foreground shadow-overlay overflow-hidden my-auto p-0 flex flex-col max-h-[90vh]">
            {/* Header */}
            <ModalHeader className="p-5 border-b border-separator bg-surface">
              <div className="pr-10">
                <ModalHeading className="text-lg md:text-xl font-bold text-foreground flex items-center gap-2">
                  {isNew ? (
                    <>
                      <Sparkles className="w-5 h-5 text-success shrink-0" />
                      <span>Add New CAN Command</span>
                    </>
                  ) : (
                    <>
                      <Layers className="w-5 h-5 text-warning shrink-0" />
                      <span>Edit Command: <span className="font-mono text-accent">{formData.id}</span></span>
                    </>
                  )}
                </ModalHeading>
                <p className="text-xs text-muted mt-0.5">
                  Specify the command details, CAN identifiers, and payload patterns.
                </p>
              </div>
            </ModalHeader>

            {/* Upper Right Close Button */}
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              onPress={onClose}
              aria-label="Close modal"
              className="absolute top-4 right-4 z-20 !rounded-full w-8 h-8 flex items-center justify-center p-0 !bg-surface-secondary hover:!bg-surface-tertiary text-muted hover:text-foreground border border-border/50 shadow-sm transition-colors"
            >
              <X className="w-4 h-4" />
            </Button>

            {isNew && (
              <div className="border-b border-separator bg-accent-soft/40">
                <div className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-foreground">
                    <FileText className="w-4 h-4 text-accent shrink-0" />
                    <span>Have a raw capture note (<code className="font-mono text-warning">!cancapture</code> D1-D8 notation)?</span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() => setShowCaptureBox(!showCaptureBox)}
                    className="px-3 py-1.5 rounded-lg bg-surface hover:bg-default-hover border border-accent/40 text-accent font-semibold transition shadow-sm flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <span>{showCaptureBox ? 'Hide Importer' : 'Paste & Parse Capture Note'}</span>
                    {showCaptureBox ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </Button>
                </div>

                {showCaptureBox && (
                  <div className="p-4 pt-0 space-y-3">
                    <textarea
                      rows={5}
                      value={captureNoteText}
                      onChange={e => setCaptureNoteText(e.target.value)}
                      placeholder="Paste !cancapture note here..."
                      className="w-full font-mono text-xs p-3 rounded-xl bg-surface-secondary border border-border text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                    />

                    {captureParseResult && (
                      <div className="p-3.5 rounded-xl bg-surface-secondary border border-accent/40 text-xs space-y-3">
                        <div className="flex items-center justify-between text-accent font-semibold">
                          <span>Parsed: {captureParseResult.inferredName}</span>
                          <span className="font-mono text-[10px] bg-accent-soft px-2 py-0.5 rounded text-accent-soft-foreground border border-accent/30">
                            {captureParseResult.command.options?.length || 0} Options / States
                          </span>
                        </div>
                        <div className="text-[11px] text-muted flex flex-wrap gap-x-4 gap-y-1">
                          <span><strong className="text-foreground">Category:</strong> {captureParseResult.category}</span>
                          <span><strong className="text-foreground">Command CAN ID:</strong> {captureParseResult.commandCanId || 'N/A'}</span>
                          <span><strong className="text-foreground">State CAN ID:</strong> {captureParseResult.stateCanId || 'N/A'}</span>
                        </div>

                        {/* D1-D8 Byte Boxes Preview */}
                        {captureParseResult.command.options && captureParseResult.command.options.length > 0 && (
                          <div className="space-y-2 pt-3 border-t border-separator">
                            <span className="text-[10px] font-semibold text-accent uppercase tracking-wider">
                              Decoded Byte Payload Preview:
                            </span>
                            <div className="space-y-2 max-h-[220px] overflow-y-auto pr-1">
                              {captureParseResult.command.options.map((opt, idx) => (
                                <div key={idx} className="p-2 rounded-lg bg-surface-tertiary border border-border text-xs space-y-1.5">
                                  <span className="font-bold text-foreground flex items-center gap-1.5">
                                    <span className="w-1.5 h-1.5 rounded-full bg-accent"></span>
                                    {opt.label}
                                  </span>
                                  {opt.steps && opt.steps.map((st, sIdx) => (
                                    <div key={sIdx} className="space-y-1">
                                      <span className="text-[10px] font-mono text-success">Tx Step:</span>
                                      <PayloadByteVisualizer payload={st.payload} compact={true} />
                                      {st.repeat && st.repeat > 1 && (
                                        <span className="text-[10px] text-warning font-mono">x{st.repeat}</span>
                                      )}
                                    </div>
                                  ))}
                                  {opt.match_payload && (
                                    <div className="space-y-1 pt-1">
                                      <span className="text-[10px] font-mono text-accent">State Match:</span>
                                      <PayloadByteVisualizer matchPayload={opt.match_payload} compact={true} />
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onPress={() => setShowCaptureBox(false)}
                        className="dash-outline-btn px-3 py-1.5 text-xs"
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        isDisabled={!captureParseResult}
                        onPress={handleApplyCaptureNote}
                        className="px-4 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-bold transition shadow-md disabled:opacity-50"
                      >
                        Apply Note to Form & Tweak
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Form Body */}
            <form onSubmit={handleSubmit} className="flex flex-col min-h-0 flex-1">
              <ModalBody className="p-6 max-h-[70vh] overflow-y-auto space-y-5">
                {/* Row 1: Name & ID */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                      Command Name <span className="text-danger">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Steering Wheel Star Button"
                      value={formData.name || ''}
                      onChange={e => handleNameChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-[8px] bg-surface-secondary border border-border text-sm text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-semibold uppercase tracking-wider text-muted">
                        Command ID (Slug) <span className="text-danger">*</span>
                      </label>
                      <span className="text-[10px] text-muted font-mono tracking-tight">
                        lowercase_with_underscores
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        required
                        placeholder="e.g. sw_star"
                        value={formData.id || ''}
                        onChange={e => handleIdChange(e.target.value)}
                        className="w-full pl-3 pr-8 py-2 rounded-[8px] font-mono text-sm bg-surface-secondary border border-border text-accent placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                      />
                      {formData.name && (
                        <Button
                          variant="ghost"
                          size="sm"
                          isIconOnly
                          onPress={handleRegenerateIdFromName}
                          aria-label="Regenerate slug from command name"
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted hover:text-accent rounded transition"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                    {!isNew && initialCommand?.id && formData.id && formData.id !== initialCommand.id && (
                      <p className="text-[11px] text-warning mt-1 flex items-center gap-1 font-mono">
                        Renaming: <span className="text-muted line-through">{initialCommand.id}</span> → <span className="text-accent font-semibold">{formData.id}</span>
                      </p>
                    )}
                  </div>
                </div>

                {/* Row 2: Category, Subcategory & Roles */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                      Category <span className="text-danger">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        list="category-suggestions"
                        required
                        value={formData.category || ''}
                        onChange={e => setFormData({ ...formData, category: e.target.value })}
                        className="w-full px-3 py-2 rounded-[8px] bg-surface-secondary border border-border text-sm text-foreground focus:outline-none focus:border-focus"
                      />
                      <datalist id="category-suggestions">
                        {availableCategories.map(cat => (
                          <option key={cat} value={cat} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                      Subsystem / Group <span className="text-muted font-normal text-[11px]">(Optional)</span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        list="subcategory-suggestions"
                        placeholder="e.g. Driver Seat Comfort"
                        value={formData.subcategory || ''}
                        onChange={e => setFormData({ ...formData, subcategory: e.target.value })}
                        className="w-full px-3 py-2 rounded-[8px] bg-surface-secondary border border-border text-sm text-foreground focus:outline-none focus:border-focus placeholder:text-field-placeholder"
                      />
                      <datalist id="subcategory-suggestions">
                        {availableSubcategories.map(subcat => (
                          <option key={subcat} value={subcat} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                      Roles <span className="text-danger">*</span>
                    </label>
                    <div className="flex items-center gap-2 pt-1">
                      {(['trigger', 'condition', 'action'] as CommandRole[]).map(role => {
                        const isSelected = formData.roles?.includes(role);
                        return (
                          <button
                            key={role}
                            type="button"
                            onClick={() => handleRoleToggle(role)}
                            className={`flex-1 py-1.5 px-3 rounded-full text-xs font-semibold border capitalize transition ${isSelected
                              ? role === 'trigger'
                                ? 'bg-warning-soft text-warning-soft-foreground border-warning shadow-sm'
                                : role === 'condition'
                                  ? 'bg-accent-soft text-accent-soft-foreground border-accent shadow-sm'
                                  : 'bg-success-soft text-success-soft-foreground border-success shadow-sm'
                              : 'bg-surface-secondary border-border text-muted hover:border-border-secondary hover:text-foreground'
                              }`}
                          >
                            {role}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Row 3: CAN ID, Command Type, Logical Rx/Tx Buses */}
                <div className="space-y-3 p-4 rounded-[12px] bg-surface-secondary border border-border">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1">
                        {formData.action_can_id ? 'State / Rx CAN ID' : 'CAN ID (Hex)'}
                      </label>
                      <input
                        type="text"
                        placeholder="0x448 or 0x438"
                        value={formData.state_can_id || ''}
                        onChange={e => setFormData({ ...formData, state_can_id: e.target.value })}
                        className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-sm text-accent focus:outline-none focus:border-focus"
                      />
                      <div className="flex items-center justify-between text-[10px] text-muted mt-1">
                        <span>11-bit (&le;0x7FF) or 29-bit</span>
                        {formData.options && formData.options.length > 0 && (
                          <span className="text-accent font-medium">
                            {formData.options.length} states mapped
                          </span>
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1">
                        Command Type
                      </label>
                      <select
                        value={formData.type || 'can_tx'}
                        onChange={e => {
                          const newType = e.target.value;
                          if (newType === 'param_range') {
                            activateRangeMode();
                            return;
                          }
                          const updates: Partial<typeof formData> = { type: newType };
                          if (newType === 'popup' && (!formData.ha_domain || formData.ha_domain === 'event' || formData.ha_domain === 'button')) {
                            updates.ha_domain = 'notify';
                            if (!formData.icon || formData.icon === 'mdi:steering') {
                              updates.icon = 'mdi:message-badge';
                              updates.mdi = 'mdi:message-badge';
                            }
                          }
                          if (activePayloadMode === 'range') {
                            setActivePayloadMode('options');
                          }
                          setFormData({ ...formData, ...updates });
                        }}
                        className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border text-sm text-foreground focus:outline-none focus:border-focus"
                      >
                        {COMMAND_TYPES.map(t => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                      <span className="text-[10px] text-muted mt-1 block">
                        Handler protocol type
                      </span>
                    </div>
                  </div>

                  {/* Logical Rx Buses (Readable On) */}
                  <div className="pt-2 border-t border-separator space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-xs font-semibold text-foreground">
                        Rx Buses (Readable On)
                      </label>
                      <span className="text-[10px] text-muted">
                        Select every E-GMP bus where this state/trigger frame can be observed
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {EGMP_BUSES.map(bus => {
                        const selectedRx = formData.network?.rx_buses ?? [];
                        const isSelected = selectedRx.includes(bus.id);
                        return (
                          <button
                            key={bus.id}
                            type="button"
                            onClick={() => {
                              const nextRx = isSelected
                                ? selectedRx.filter(id => id !== bus.id)
                                : [...selectedRx, bus.id];
                              setFormData(prev => ({
                                ...prev,
                                network: {
                                  ...(prev.network || {}),
                                  rx_buses: nextRx,
                                },
                              }));
                            }}
                            title={`${bus.label} — ${bus.notes}`}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold border transition cursor-pointer ${
                              isSelected
                                ? 'bg-accent-soft text-accent-soft-foreground border-accent'
                                : 'bg-surface-tertiary text-muted border-border hover:text-foreground'
                            }`}
                          >
                            <span>{bus.shortLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Action CAN ID & Logical Tx Buses when action role is enabled or action_can_id is set */}
                  {(formData.roles?.includes('action') || formData.action_can_id) && (
                    <div className="pt-3 border-t border-separator space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-success mb-1 flex items-center justify-between">
                          <span>Action / Tx CAN ID (Hex)</span>
                          <span className="text-[10px] font-normal text-muted">Optional separate Tx ID</span>
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. 0x4A2 (for command transmission)"
                          value={formData.action_can_id || ''}
                          onChange={e => setFormData({ ...formData, action_can_id: e.target.value })}
                          className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-success/40 font-mono text-sm text-success focus:outline-none focus:border-success"
                        />
                        <span className="text-[10px] text-muted mt-1 block">
                          Use when sending commands (Tx) on a different CAN ID than the state sensor (Rx, e.g. 0x4A2 vs 0x438).
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-xs font-semibold text-success">
                            Tx Buses (Transmittable On)
                          </label>
                          <span className="text-[10px] text-muted">
                            First selected bus is preferred; click a fallback chip below to promote it
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {EGMP_BUSES.map(bus => {
                            const selectedTx = formData.network?.tx_buses ?? [];
                            const idx = selectedTx.indexOf(bus.id);
                            const isSelected = idx !== -1;
                            return (
                              <button
                                key={bus.id}
                                type="button"
                                onClick={() => {
                                  const nextTx = isSelected
                                    ? selectedTx.filter(id => id !== bus.id)
                                    : [...selectedTx, bus.id];
                                  setFormData(prev => ({
                                    ...prev,
                                    network: {
                                      ...(prev.network || {}),
                                      tx_buses: nextTx,
                                    },
                                  }));
                                }}
                                title={`${bus.label} — ${bus.notes}`}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold border transition cursor-pointer ${
                                  isSelected
                                    ? 'bg-success-soft text-success-soft-foreground border-success'
                                    : 'bg-surface-tertiary text-muted border-border hover:text-foreground'
                                }`}
                              >
                                <span>{bus.shortLabel}</span>
                                {idx === 0 && selectedTx.length > 1 && (
                                  <span className="text-[9px] px-1 rounded bg-success/20 text-success font-sans font-bold">
                                    1st
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                        {(formData.network?.tx_buses?.length ?? 0) > 1 && (
                          <div className="flex items-center gap-1.5 flex-wrap text-[10px] text-muted pt-0.5">
                            <span>TX priority order:</span>
                            {(formData.network?.tx_buses ?? []).map((busId, idx) => (
                              <button
                                key={busId}
                                type="button"
                                disabled={idx === 0}
                                onClick={() => {
                                  const current = formData.network?.tx_buses ?? [];
                                  const reordered = [busId, ...current.filter(id => id !== busId)];
                                  setFormData(prev => ({
                                    ...prev,
                                    network: { ...(prev.network || {}), tx_buses: reordered },
                                  }));
                                }}
                                title={idx === 0 ? 'Preferred TX bus' : 'Click to make preferred TX bus'}
                                className={`px-1.5 py-0.5 rounded font-mono border ${
                                  idx === 0
                                    ? 'bg-success-soft text-success-soft-foreground border-success/40 cursor-default'
                                    : 'bg-surface-tertiary text-foreground border-border hover:border-success cursor-pointer'
                                }`}
                              >
                                {idx + 1}. {getBusLabel(busId, true)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Dual-CAN MITM Blocking Rules */}
                  <div className="pt-3 border-t border-separator space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <label className="block text-xs font-semibold text-foreground">
                          Dual-CAN MITM Bridge Blocking
                        </label>
                        <span className="text-[10px] text-muted block">
                          Suppresses stock ECU/Head-Unit frames across the inline MITM bridge when active.
                        </span>
                      </div>
                      <select
                        value={formData.network?.mitm?.mode || 'none'}
                        onChange={e => {
                          const mode = e.target.value as MitmMode;
                          const prevMitm = formData.network?.mitm;
                          const nextNet: CommandNetwork = { ...(formData.network || {}) };
                          if (mode === 'none') {
                            delete nextNet.mitm;
                          } else {
                            const defaultBus =
                              prevMitm?.bus ??
                              nextNet.tx_buses?.[0] ??
                              nextNet.rx_buses?.[0] ??
                              'm_can';
                            nextNet.mitm = {
                              mode,
                              bus: defaultBus,
                              direction: prevMitm?.direction ?? 'module_to_vehicle',
                              requirement: prevMitm?.requirement ?? 'none',
                              ...(prevMitm?.block_can_ids ? { block_can_ids: prevMitm.block_can_ids } : {}),
                              ...(prevMitm?.reverse_block_can_ids ? { reverse_block_can_ids: prevMitm.reverse_block_can_ids } : {}),
                              ...(prevMitm?.match ? { match: prevMitm.match } : {}),
                              ...(prevMitm?.mask ? { mask: prevMitm.mask } : {}),
                              ...(mode === 'on_demand' ? { hold_ms: prevMitm?.hold_ms ?? 5000 } : {}),
                            };
                          }
                          setFormData({ ...formData, network: nextNet });
                        }}
                        className="px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border text-xs font-medium text-foreground focus:outline-none focus:border-focus"
                      >
                        <option value="none">Disabled (Pass-Through)</option>
                        <option value="on_demand">On-Demand (While Command Active)</option>
                        <option value="always">Always Block on Bridge</option>
                      </select>
                    </div>

                    {formData.network?.mitm && formData.network.mitm.mode !== 'none' && (
                      <div className="space-y-3 p-3 rounded-[10px] bg-surface-tertiary/60 border border-border">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              MITM Bus
                            </label>
                            <select
                              value={formData.network.mitm.bus || getCommandMitmBus(formData as Command)}
                              onChange={e => {
                                const bus = e.target.value as VehicleBusId;
                                setFormData({
                                  ...formData,
                                  network: {
                                    ...(formData.network || {}),
                                    mitm: {
                                      ...formData.network!.mitm!,
                                      bus,
                                    }
                                  }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            >
                              {EGMP_BUSES.map(b => (
                                <option key={b.id} value={b.id}>
                                  {b.shortLabel}
                                </option>
                              ))}
                            </select>
                            <span className="text-[10px] text-muted mt-0.5 block">
                              Logical bus bridged inline
                            </span>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              Blocked Direction
                            </label>
                            <select
                              value={formData.network.mitm.direction || 'module_to_vehicle'}
                              onChange={e => {
                                const direction = e.target.value as MitmDirection;
                                const nextMitm: CommandMitmConfig = {
                                  ...formData.network!.mitm!,
                                  direction,
                                };
                                delete nextMitm.source_bus;
                                delete nextMitm.target_bus;
                                setFormData({
                                  ...formData,
                                  network: { ...(formData.network || {}), mitm: nextMitm }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                            >
                              <option value="module_to_vehicle">Module -&gt; Vehicle</option>
                              <option value="vehicle_to_module">Vehicle -&gt; Module</option>
                            </select>
                            <span className="text-[10px] text-muted mt-0.5 block">
                              Mapped via Vehicle/Module side
                            </span>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              MITM Requirement
                            </label>
                            <select
                              value={formData.network.mitm.requirement || 'none'}
                              onChange={e => {
                                const requirement = e.target.value as MitmRequirement;
                                setFormData({
                                  ...formData,
                                  network: {
                                    ...(formData.network || {}),
                                    mitm: {
                                      ...formData.network!.mitm!,
                                      requirement,
                                    }
                                  }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                            >
                              <option value="none">None (Optional)</option>
                              <option value="recommended">Recommended</option>
                              <option value="required">Required</option>
                            </select>
                            <span className="text-[10px] text-muted mt-0.5 block">
                              Controls UI gating badge
                            </span>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              Hold Window (ms)
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="500"
                              disabled={formData.network.mitm.mode === 'always'}
                              placeholder={formData.network.mitm.mode === 'always' ? 'Permanent' : '5000'}
                              value={formData.network.mitm.mode === 'always' ? '' : (formData.network.mitm.hold_ms ?? '')}
                              onChange={e => {
                                const raw = e.target.value;
                                const nextMitm: CommandMitmConfig = { ...formData.network!.mitm! };
                                if (raw === '') {
                                  delete nextMitm.hold_ms;
                                } else {
                                  const num = parseInt(raw, 10);
                                  nextMitm.hold_ms = Number.isNaN(num) ? 0 : num;
                                }
                                setFormData({
                                  ...formData,
                                  network: { ...(formData.network || {}), mitm: nextMitm }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus disabled:opacity-50"
                            />
                            <span className="text-[10px] text-muted mt-0.5 block">
                              {formData.network.mitm.mode === 'always' ? 'Active whenever bridge is enabled' : 'Duration after trigger (e.g. 5000)'}
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              Forward Block CAN IDs (Source -&gt; Target)
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. 0x6E0 or 0x4E8, 0x4CC"
                              value={mitmBlockIdsInput}
                              onChange={e => {
                                const val = e.target.value;
                                setMitmBlockIdsInput(val);
                                const parsed = val.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
                                const nextMitm: CommandMitmConfig = { ...formData.network!.mitm! };
                                if (parsed.length > 0) {
                                  nextMitm.block_can_ids = parsed;
                                } else {
                                  delete nextMitm.block_can_ids;
                                }
                                setFormData({
                                  ...formData,
                                  network: { ...(formData.network || {}), mitm: nextMitm }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-accent focus:outline-none focus:border-focus"
                            />
                            <span className="text-[10px] text-muted mt-0.5 block">
                              Comma-separated hex IDs blocked from Source Bus to Target Bus.
                            </span>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              Reverse Block CAN IDs (Target -&gt; Source, Optional)
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. 0x6BE (ISO-TP Flow Control)"
                              value={mitmReverseBlockIdsInput}
                              onChange={e => {
                                const val = e.target.value;
                                setMitmReverseBlockIdsInput(val);
                                const parsed = val.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
                                const nextMitm: CommandMitmConfig = { ...formData.network!.mitm! };
                                if (parsed.length > 0) {
                                  nextMitm.reverse_block_can_ids = parsed;
                                } else {
                                  delete nextMitm.reverse_block_can_ids;
                                }
                                setFormData({
                                  ...formData,
                                  network: { ...(formData.network || {}), mitm: nextMitm }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                            <span className="text-[10px] text-muted mt-0.5 block">
                              Optional return-path IDs blocked (e.g. 0x6BE / 0x6C0 FC frames).
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              Optional Payload Match Filter (1-Based D1..D8)
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. D1:0x10 D2:0x02 (leave empty to match any payload)"
                              value={mitmMatchInput}
                              onChange={e => {
                                const val = e.target.value;
                                setMitmMatchInput(val);
                                const parsed = parseMitmMatchString(val);
                                const nextMitm: CommandMitmConfig = { ...formData.network!.mitm! };
                                if (parsed) {
                                  nextMitm.match = parsed;
                                } else {
                                  delete nextMitm.match;
                                }
                                setFormData({
                                  ...formData,
                                  network: { ...(formData.network || {}), mitm: nextMitm }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-foreground mb-1">
                              Match Mask (Optional)
                            </label>
                            <input
                              type="text"
                              placeholder="0xFF"
                              value={formData.network.mitm.mask || ''}
                              onChange={e => {
                                const val = e.target.value.trim();
                                const nextMitm: CommandMitmConfig = { ...formData.network!.mitm! };
                                if (val) {
                                  nextMitm.mask = val;
                                } else {
                                  delete nextMitm.mask;
                                }
                                setFormData({
                                  ...formData,
                                  network: { ...(formData.network || {}), mitm: nextMitm }
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Row 4: Payload Mode Selector */}
                <div id="payload-pattern-config-section" className="space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold uppercase tracking-wider text-muted flex items-center gap-1.5">
                        <span>Payload Pattern Configuration</span>
                        {formData.state_can_id && (
                          <span className="text-[10px] text-accent font-mono font-semibold">
                            ({formData.state_can_id})
                          </span>
                        )}
                      </label>
                    </div>
                    <div className="w-full p-1 rounded-xl bg-surface-secondary border border-border text-xs font-medium">
                      <div className="w-full grid grid-cols-2 sm:grid-cols-5 gap-1">
                        <button
                          type="button"
                          onClick={() => setActivePayloadMode('options')}
                          className={`relative px-2.5 py-2 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${activePayloadMode === 'options'
                            ? 'bg-accent text-accent-foreground font-semibold shadow-sm'
                            : 'text-muted hover:text-foreground hover:bg-surface-tertiary'
                            }`}
                        >
                          <Layers className="w-3.5 h-3.5 shrink-0" />
                          <span>State Definitions</span>
                          {formData.options && formData.options.length > 0 && (
                            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-bold shrink-0 ${activePayloadMode === 'options'
                              ? 'bg-accent-foreground/20 text-accent-foreground'
                              : 'bg-accent-soft text-accent-soft-foreground border border-accent/30'
                              }`}>
                              {formData.options.length}
                            </span>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => activateRangeMode()}
                          className={`relative px-2.5 py-2 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${activePayloadMode === 'range'
                            ? 'bg-accent text-accent-foreground font-semibold shadow-sm'
                            : 'text-muted hover:text-foreground hover:bg-surface-tertiary'
                            }`}
                        >
                          <Sliders className="w-3.5 h-3.5 shrink-0" />
                          <span>Numeric Range</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setActivePayloadMode('transition')}
                          className={`relative px-2.5 py-2 rounded-lg text-xs font-medium transition-colors flex items-center justify-center whitespace-nowrap ${activePayloadMode === 'transition'
                            ? 'bg-accent text-accent-foreground font-semibold shadow-sm'
                            : 'text-muted hover:text-foreground hover:bg-surface-tertiary'
                            }`}
                        >
                          <span>From / To Transition</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setActivePayloadMode('match')}
                          className={`relative px-2.5 py-2 rounded-lg text-xs font-medium transition-colors flex items-center justify-center whitespace-nowrap ${activePayloadMode === 'match'
                            ? 'bg-accent text-accent-foreground font-semibold shadow-sm'
                            : 'text-muted hover:text-foreground hover:bg-surface-tertiary'
                            }`}
                        >
                          <span>Single Match</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setActivePayloadMode('steps')}
                          className={`relative px-2.5 py-2 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${activePayloadMode === 'steps'
                            ? 'bg-accent text-accent-foreground font-semibold shadow-sm'
                            : 'text-muted hover:text-foreground hover:bg-surface-tertiary'
                            }`}
                        >
                          <span>Burst Steps</span>
                          {formData.steps && formData.steps.length > 0 && (
                            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-bold shrink-0 ${activePayloadMode === 'steps'
                              ? 'bg-accent-foreground/20 text-accent-foreground'
                              : 'bg-accent-soft text-accent-soft-foreground border border-accent/30'
                              }`}>
                              {formData.steps.length}
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Mode 1: Transition */}
                  {activePayloadMode === 'transition' && (
                    <div className="p-4 rounded-[12px] bg-surface-secondary border border-border space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <PayloadByteEditor
                          label="From Payload (Idle / Released)"
                          value={formData.from_payload || '* * * * * * * *'}
                          onChange={val => setFormData({ ...formData, from_payload: val })}
                        />
                        <PayloadByteEditor
                          label="To Payload (Triggered / Pressed)"
                          value={formData.to_payload || '* * * * * * * *'}
                          onChange={val => setFormData({ ...formData, to_payload: val })}
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted pt-1">
                        <span className="text-muted">Syntax Quick Paste:</span>
                        <button
                          type="button"
                          onClick={() =>
                            setFormData({
                              ...formData,
                              from_payload: '* * * * * * * 0*',
                              to_payload: '* * * * * * * 1*'
                            })
                          }
                          className="px-2 py-0.5 rounded-[6px] bg-surface-tertiary border border-border hover:bg-default-hover text-foreground font-mono transition"
                        >
                          D8 Bit Trigger
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setFormData({
                              ...formData,
                              from_payload: '00 00 00 00 00 00 00 00',
                              to_payload: '00 00 01 00 00 00 00 00'
                            })
                          }
                          className="px-2 py-0.5 rounded-[6px] bg-surface-tertiary border border-border hover:bg-default-hover text-foreground font-mono transition"
                        >
                          D3 Pulse
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setFormData({
                              ...formData,
                              from_payload: '* * * * * 00 * *',
                              to_payload: '* * * * * F8 * *'
                            })
                          }
                          className="px-2 py-0.5 rounded-[6px] bg-surface-tertiary border border-border hover:bg-default-hover text-foreground font-mono transition"
                        >
                          D6 Seat Pulse
                        </button>
                      </div>

                      {/* Real-time Visualizer */}
                      <div className="pt-2">
                        <PayloadByteVisualizer
                          fromPayload={formData.from_payload}
                          toPayload={formData.to_payload}
                        />
                      </div>
                    </div>
                  )}

                  {/* Mode 2: Match */}
                  {activePayloadMode === 'match' && (
                    <div className="p-4 rounded-[12px] bg-surface-secondary border border-border space-y-3">
                      <PayloadByteEditor
                        label="Match Payload (Sensor / State Condition)"
                        value={formData.match_payload !== undefined ? formData.match_payload : (formData.match || '* * * * * * * *')}
                        onChange={val => setFormData({ ...formData, match_payload: val, match: compileToByteMap(val, true) })}
                      />

                      <div className="pt-2">
                        <PayloadByteVisualizer matchPayload={formData.match || formData.match_payload} />
                      </div>
                    </div>
                  )}

                  {/* Mode 3: State Definitions ("What State is What") */}
                  {activePayloadMode === 'options' && (
                    <StateDefinitionsEditor
                      options={formData.options || []}
                      stateCanId={formData.state_can_id}
                      bus={formData.bus ?? 0}
                      actionCanId={formData.action_can_id}
                      knownFeatures={knownFeatures}
                      onChange={newOptions => setFormData(prev => ({ ...prev, options: newOptions }))}
                    />
                  )}

                  {/* Mode 4: Burst Steps */}
                  {activePayloadMode === 'steps' && (
                    <div className="p-4 rounded-[12px] bg-surface-secondary border border-border space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-muted">
                          Sequential Frame Steps ({formData.steps?.length || 0})
                        </span>
                        <button
                          type="button"
                          onClick={handleAddStep}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-accent hover:bg-accent-hover text-accent-foreground text-xs transition font-medium"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add Step
                        </button>
                      </div>

                      <div className="space-y-2">
                        {formData.steps?.map((step, idx) => (
                          <div
                            key={idx}
                            className="p-3 rounded-[10px] bg-surface-tertiary border border-border space-y-2 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-foreground flex items-center gap-1.5">
                                <span className="w-5 h-5 rounded-full bg-surface border border-border flex items-center justify-center font-mono text-muted text-[10px]">
                                  {idx + 1}
                                </span>
                                Step Payload
                              </span>
                              <div className="flex items-center gap-2">
                                <span className="text-muted">Repeat:</span>
                                <DraftNumberInput
                                  min={1}
                                  max={50}
                                  integer
                                  fallback={1}
                                  value={step.repeat || 1}
                                  onCommit={repeat => handleUpdateStep(idx, { repeat })}
                                  aria-label={`Burst step ${idx + 1} repeat count`}
                                  className="w-16 px-2 py-1 rounded-[6px] bg-surface border border-border font-mono text-foreground text-center text-xs focus:outline-none focus:border-focus"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleRemoveStep(idx)}
                                  className="p-1 hover:text-danger text-muted rounded transition"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                            <PayloadByteEditor
                              label=""
                              value={step.payload || '* * * * * * * *'}
                              onChange={val => handleUpdateStep(idx, { payload: val })}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Mode 5: Numeric Range (param_range) */}
                  {activePayloadMode === 'range' && (() => {
                    const net = formData.network || {};
                    const stateByte = net.state_byte || net.byte || 'D1';
                    const actionByte = net.action_byte || stateByte;
                    const minVal = net.min ?? 0;
                    const maxVal = net.max ?? 100;
                    const stepVal = net.step ?? 1;
                    const midVal = getDefaultPhysicalValue(net);
                    const minRaw = physicalToRawByte(minVal, net);
                    const midRaw = physicalToRawByte(midVal, net);
                    const maxRaw = physicalToRawByte(maxVal, net);
                    const unitStr = net.unit || '';

                    return (
                      <div className="p-4 rounded-[12px] bg-surface-secondary border border-border space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-separator">
                          <div>
                            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                              <Sliders className="w-3.5 h-3.5 text-accent" />
                              Numeric Range Scaling (<span className="font-mono text-accent">param_range</span>)
                            </span>
                            <p className="text-[11px] text-muted mt-0.5">
                              Maps a single byte (<code className="font-mono">D1</code>–<code className="font-mono">D8</code>) across a continuous numeric range instead of discrete options.
                            </p>
                          </div>
                        </div>

                        {/* Row A: Bytes & Mask */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-muted mb-1">
                              State / Rx Byte
                            </label>
                            <select
                              value={stateByte}
                              onChange={e => updateNetworkRange({ state_byte: e.target.value })}
                              className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            >
                              {['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'].map(b => (
                                <option key={b} value={b}>{b}</option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-muted mb-1">
                              Byte Mask (Hex)
                            </label>
                            <input
                              type="text"
                              placeholder="0xFF"
                              value={net.mask ?? '0xFF'}
                              onChange={e => updateNetworkRange({ mask: e.target.value })}
                              className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>

                          {(formData.roles?.includes('action') || formData.action_can_id) && (
                            <div>
                              <label className="block text-[11px] font-semibold text-success mb-1">
                                Action / Tx Byte
                              </label>
                              <select
                                value={actionByte}
                                onChange={e => updateNetworkRange({ action_byte: e.target.value })}
                                className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-success/40 font-mono text-xs text-success focus:outline-none focus:border-success"
                              >
                                {['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'].map(b => (
                                  <option key={b} value={b}>{b}</option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>

                        {/* Row B: Physical Range */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-muted mb-1">Min Value</label>
                            <DraftNumberInput
                              fallback={0}
                              value={minVal}
                              onCommit={min => updateNetworkRange({ min })}
                              aria-label="Min Value"
                              className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-muted mb-1">Max Value</label>
                            <DraftNumberInput
                              fallback={100}
                              value={maxVal}
                              onCommit={max => updateNetworkRange({ max })}
                              aria-label="Max Value"
                              className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-muted mb-1">Step</label>
                            <DraftNumberInput
                              min={0.001}
                              fallback={1}
                              value={stepVal}
                              onCommit={step => updateNetworkRange({ step })}
                              aria-label="Step"
                              className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-muted mb-1">Unit</label>
                            <input
                              type="text"
                              list="range-unit-suggestions"
                              placeholder="°F, %, V..."
                              value={unitStr}
                              onChange={e => updateNetworkRange({ unit: e.target.value })}
                              className="w-full px-3 py-1.5 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                            />
                            <datalist id="range-unit-suggestions">
                              {['°F', '°C', '%', 'V', 'kW', 'km/h', 'mph', 'psi', 'dB'].map(u => (
                                <option key={u} value={u} />
                              ))}
                            </datalist>
                          </div>
                        </div>

                        {/* Row C: Raw Scaling Mode */}
                        <div className="p-3 rounded-[10px] bg-surface-tertiary border border-border space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-muted">
                              Raw CAN Byte Mapping
                            </span>
                            <div className="inline-flex rounded-lg bg-surface-secondary border border-border p-0.5 text-[11px]">
                              <button
                                type="button"
                                onClick={() => {
                                  setRangeEncodingMode('raw_bounds');
                                  updateNetworkRange({
                                    factor: undefined,
                                    offset: undefined,
                                    raw_min: net.raw_min ?? '0x00',
                                    raw_max: net.raw_max ?? '0x64'
                                  });
                                }}
                                className={`px-2.5 py-1 rounded-md font-medium transition ${rangeEncodingMode === 'raw_bounds'
                                  ? 'bg-accent text-accent-foreground shadow-sm'
                                  : 'text-muted hover:text-foreground'
                                  }`}
                              >
                                Raw Hex Bounds (raw_min / raw_max)
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRangeEncodingMode('factor_offset');
                                  updateNetworkRange({
                                    raw_min: undefined,
                                    raw_max: undefined,
                                    factor: net.factor ?? 1,
                                    offset: net.offset ?? 0
                                  });
                                }}
                                className={`px-2.5 py-1 rounded-md font-medium transition ${rangeEncodingMode === 'factor_offset'
                                  ? 'bg-accent text-accent-foreground shadow-sm'
                                  : 'text-muted hover:text-foreground'
                                  }`}
                              >
                                Linear Formula (raw * factor + offset)
                              </button>
                            </div>
                          </div>

                          {rangeEncodingMode === 'raw_bounds' ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-[11px] font-semibold text-muted mb-1">
                                  Raw Min (Hex, at Min Physical)
                                </label>
                                <input
                                  type="text"
                                  placeholder="0x06"
                                  value={net.raw_min !== undefined ? String(net.raw_min) : '0x00'}
                                  onChange={e => updateNetworkRange({ raw_min: e.target.value })}
                                  className="w-full px-3 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-accent focus:outline-none focus:border-focus"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-muted mb-1">
                                  Raw Max (Hex, at Max Physical)
                                </label>
                                <input
                                  type="text"
                                  placeholder="0x1A"
                                  value={net.raw_max !== undefined ? String(net.raw_max) : '0x64'}
                                  onChange={e => updateNetworkRange({ raw_max: e.target.value })}
                                  className="w-full px-3 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-accent focus:outline-none focus:border-focus"
                                />
                              </div>
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-[11px] font-semibold text-muted mb-1">
                                  Factor (Multiplier per raw count)
                                </label>
                                <DraftNumberInput
                                  fallback={1}
                                  value={net.factor ?? 1}
                                  onCommit={factor => updateNetworkRange({ factor })}
                                  aria-label="Factor"
                                  className="w-full px-3 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-accent focus:outline-none focus:border-focus"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-muted mb-1">
                                  Offset (added after multiplying)
                                </label>
                                <DraftNumberInput
                                  fallback={0}
                                  value={net.offset ?? 0}
                                  onCommit={offset => updateNetworkRange({ offset })}
                                  aria-label="Offset"
                                  className="w-full px-3 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-accent focus:outline-none focus:border-focus"
                                />
                              </div>
                            </div>
                          )}

                          {/* Optional Base Tx Payload */}
                          {(formData.roles?.includes('action') || formData.action_can_id) && (
                            <div>
                              <label className="block text-[11px] font-semibold text-muted mb-1">
                                Base Tx Frame Bytes <span className="font-normal">(Optional 8 space-separated hex bytes; {actionByte} is replaced dynamically)</span>
                              </label>
                              <input
                                type="text"
                                placeholder="e.g. 00 00 00 00 00 00 00 00 (leave blank for single-byte payload)"
                                value={basePayloadInput}
                                onChange={e => setBasePayloadInput(e.target.value)}
                                className="w-full px-3 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                              />
                            </div>
                          )}

                          {/* Follow-up Latch / Multi-step Burst */}
                          {(formData.roles?.includes('action') || formData.action_can_id) && (
                            <div className="pt-2 border-t border-separator space-y-2">
                              <div className="flex items-center justify-between">
                                <label className="text-[11px] font-semibold text-muted">
                                  Tx Burst Steps <span className="font-normal">(optional — steps without <code className="font-mono text-accent">{'{value}'}</code> are sent as follow-up latch frames after the base frame above; or put <code className="font-mono text-accent">{'{value}'}</code> in a step to define the command frame yourself)</span>
                                </label>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const idx = (formData.steps?.length || 0);
                                    const bytes = Array.from({ length: 8 }, (_, i) => `D${i + 1}` === actionByte ? '{value}' : '00').join(' ');
                                    setFormData(prev => ({
                                      ...prev,
                                      steps: [...(prev.steps || []), { payload: idx === 0 ? bytes : '00 00 00 00 00 00 00 00', repeat: 3, delay_ms: 25 }]
                                    }));
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-accent hover:bg-accent-hover text-accent-foreground text-[11px] font-medium transition"
                                >
                                  <Plus className="w-3 h-3" /> {formData.steps && formData.steps.length > 0 ? 'Add Latch / Next Step' : 'Add Burst Step'}
                                </button>
                              </div>
                              {formData.steps?.map((step, idx) => (
                                <div key={idx} className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-surface border border-border">
                                  <span className="w-5 h-5 rounded-full bg-surface-secondary border border-border flex items-center justify-center font-mono text-muted text-[10px]">{idx + 1}</span>
                                  <input
                                    type="text"
                                    value={typeof step.payload === 'string' ? step.payload : ''}
                                    placeholder="00 02 08 A0 {value} 00 00 00"
                                    onChange={e => handleUpdateStep(idx, { payload: e.target.value })}
                                    className="flex-1 min-w-[200px] px-2 py-1 rounded-[6px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                                  />
                                  <span className="text-[10px] text-muted">x</span>
                                  <DraftNumberInput
                                    min={1}
                                    max={50}
                                    integer
                                    fallback={1}
                                    value={step.repeat || 1}
                                    onCommit={repeat => handleUpdateStep(idx, { repeat })}
                                    aria-label={`Range step ${idx + 1} repeat`}
                                    className="w-14 px-2 py-1 rounded-[6px] bg-surface-tertiary border border-border font-mono text-xs text-center focus:outline-none focus:border-focus"
                                  />
                                  <span className="text-[10px] text-muted">delay ms</span>
                                  <DraftNumberInput
                                    min={0}
                                    max={1000}
                                    integer
                                    fallback={0}
                                    value={step.delay_ms ?? 25}
                                    onCommit={delay_ms => handleUpdateStep(idx, { delay_ms })}
                                    aria-label={`Range step ${idx + 1} delay ms`}
                                    className="w-16 px-2 py-1 rounded-[6px] bg-surface-tertiary border border-border font-mono text-xs text-center focus:outline-none focus:border-focus"
                                  />
                                  <button type="button" onClick={() => handleRemoveStep(idx)} className="p-1 text-muted hover:text-danger rounded transition">
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Live Preview */}
                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-separator text-[11px]">
                            <span className="text-muted font-medium">Preview:</span>
                            {[
                              { label: 'Min', phys: minVal, raw: minRaw },
                              { label: 'Default', phys: midVal, raw: midRaw },
                              { label: 'Max', phys: maxVal, raw: maxRaw }
                            ].map(item => (
                              <span
                                key={item.label}
                                className="px-2 py-0.5 rounded bg-surface border border-border font-mono text-foreground"
                              >
                                {item.label}: {rawByteToPhysical(item.raw, net).val}{unitStr} ↔{' '}
                                <span className="text-accent">0x{item.raw.toString(16).toUpperCase().padStart(2, '0')}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Row 5: Required Feature, Tags, Delay */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-muted mb-1">
                      Requires Feature (Vehicle Trim)
                    </label>
                    <select
                      value={formData.requires_feature || ''}
                      onChange={e => setFormData({ ...formData, requires_feature: e.target.value })}
                      className="w-full px-3 py-2 rounded-[8px] bg-surface-secondary border border-border text-xs text-foreground focus:outline-none focus:border-focus"
                    >
                      <option value="">None (Available on all models)</option>
                      {knownFeatures.map(feat => (
                        <option key={feat} value={feat}>
                          {feat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted mb-1">
                      Tags (comma separated)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. kia_ev6, ioniq5"
                      value={tagsInput}
                      onChange={e => handleTagsChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-[8px] bg-surface-secondary border border-border text-xs text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted mb-1">
                      Delay Between Frames (ms)
                    </label>
                    <DraftNumberInput
                      min={0}
                      max={1000}
                      integer
                      fallback={0}
                      value={formData.delay_ms ?? 20}
                      onCommit={delay_ms =>
                        setFormData(prev => ({ ...prev, delay_ms }))
                      }
                      aria-label="Delay Between Frames (ms)"
                      className="w-full px-3 py-2 rounded-[8px] bg-surface-secondary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus"
                    />
                  </div>
                </div>

                {/* Home Assistant & MDI Integration */}
                <div className="p-4 rounded-xl bg-surface-secondary border border-border space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 rounded-md bg-accent-soft border border-accent/30 flex items-center justify-center text-accent">
                        <Home className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                        Home Assistant Integration
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    {/* HA Domain */}
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-muted">
                          Home Assistant Domain
                        </label>
                        {formData.ha_domain && (() => {
                          const domainStyle = getHaDomainBadgeStyle(formData.ha_domain);
                          return (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded border font-mono ${domainStyle.bg} ${domainStyle.text} ${domainStyle.border}`}>
                              {formData.ha_domain}
                            </span>
                          );
                        })()}
                      </div>
                      <div className="relative">
                        <input
                          type="text"
                          list="ha-domain-suggestions"
                          placeholder="e.g. event, sensor, binary_sensor"
                          value={formData.ha_domain || ''}
                          onChange={e => setFormData({ ...formData, ha_domain: e.target.value })}
                          className="w-full px-3 py-2 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-accent placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                        />
                        <datalist id="ha-domain-suggestions">
                          {COMMON_HA_DOMAINS.map(d => (
                            <option key={d.id} value={d.id}>
                              {d.label} — {d.description}
                            </option>
                          ))}
                        </datalist>
                      </div>
                    </div>

                    {/* MDI Icon with live preview */}
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-muted">
                          MDI Icon (mdi / icon)
                        </label>
                        <span className="text-[10px] text-muted font-mono">mdi:icon-name</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div
                          className="w-9 h-9 rounded-lg bg-accent-soft border border-accent/30 flex items-center justify-center text-accent shrink-0 shadow-sm"
                          title={formData.icon || formData.mdi || 'No icon set'}
                        >
                          <MdiIcon icon={formData.icon || formData.mdi} className="w-5 h-5" />
                        </div>
                        <div className="relative flex-1">
                          <input
                            type="text"
                            list="mdi-icon-suggestions"
                            placeholder="e.g. mdi:steering"
                            value={formData.icon || formData.mdi || ''}
                            onChange={e => {
                              const val = e.target.value;
                              setFormData({ ...formData, icon: val, mdi: val });
                            }}
                            className="w-full px-3 py-2 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-accent placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                          />
                          <datalist id="mdi-icon-suggestions">
                            {SUGGESTED_MDI_ICONS.map(i => (
                              <option key={i.id} value={i.id}>
                                {i.label} ({i.category})
                              </option>
                            ))}
                          </datalist>
                        </div>
                      </div>
                    </div>

                    {/* Device Class */}
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-muted">
                          Device Class
                        </label>
                        <span className="text-[10px] text-muted">HA component class</span>
                      </div>
                      <input
                        type="text"
                        list="device-class-suggestions"
                        placeholder="e.g. door, window, battery"
                        value={formData.device_class || ''}
                        onChange={e => setFormData({ ...formData, device_class: e.target.value })}
                        className="w-full px-3 py-2 rounded-[8px] bg-surface-tertiary border border-border font-mono text-xs text-foreground focus:outline-none focus:border-focus placeholder:text-field-placeholder"
                      />
                      <datalist id="device-class-suggestions">
                        {['door', 'window', 'battery', 'battery_charging', 'power', 'temperature', 'speed', 'lock', 'motion', 'problem', 'plug', 'heat'].map(dc => (
                          <option key={dc} value={dc} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                </div>

                {/* Contributor Attribution */}
                <div className="p-4 rounded-xl bg-surface-secondary border border-border space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Github className="w-4 h-4 text-accent" />
                      <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                        Community Contributor Attribution
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-muted hidden sm:inline">
                        Credited on card & detail modal
                      </span>
                      <Button
                        variant="primary"
                        size="sm"
                        onPress={handleAddContributor}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-accent-soft hover:opacity-90 border border-accent/40 text-accent-soft-foreground text-xs font-semibold transition"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Contributor</span>
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {contributorsList.map((contrib, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-lg bg-surface-tertiary border border-border space-y-2.5 relative"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-muted uppercase tracking-wider flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5 text-accent" />
                            Contributor #{idx + 1}
                          </span>
                          {contributorsList.length > 1 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              isIconOnly
                              onPress={() => handleRemoveContributor(idx)}
                              className="p-1 text-muted hover:text-danger hover:bg-danger-soft rounded transition"
                              aria-label="Remove contributor"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-[10.5px] font-semibold text-muted mb-1">
                              Name / Alias
                            </label>
                            <div className="relative">
                              <User className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                              <input
                                type="text"
                                placeholder="e.g. Jane Doe"
                                value={contrib.name || ''}
                                onChange={e => handleUpdateContributor(idx, 'name', e.target.value)}
                                className="w-full pl-8 pr-2 py-1.5 rounded-[8px] bg-surface border border-border text-xs text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                              />
                            </div>
                          </div>

                          <div>
                            <label className="block text-[10.5px] font-semibold text-muted mb-1">
                              GitHub Username
                            </label>
                            <div className="relative">
                              <span className="text-muted absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono">@</span>
                              <input
                                type="text"
                                placeholder="username"
                                value={contrib.github || ''}
                                onChange={e => handleUpdateContributor(idx, 'github', e.target.value.replace(/^@/, ''))}
                                className="w-full pl-7 pr-2 py-1.5 rounded-[8px] bg-surface border border-border font-mono text-xs text-accent placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                              />
                            </div>
                          </div>

                          <div>
                            <label className="block text-[10.5px] font-semibold text-muted mb-1">
                              Role / Tag
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. Discovery, Tester"
                              value={contrib.role || ''}
                              onChange={e => handleUpdateContributor(idx, 'role', e.target.value)}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-border text-xs text-foreground placeholder:text-field-placeholder focus:outline-none focus:border-focus"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2.5 border-t border-separator">
                          <div>
                            <label className="block text-[10.5px] font-semibold text-success mb-1 flex items-center gap-1.5">
                              <Car className="w-3.5 h-3.5 text-success" />
                              <span>Tested Vehicle</span>
                            </label>
                            <div className="relative">
                              <select
                                value={contrib.tested_vehicle || ''}
                                onChange={e => handleUpdateContributor(idx, 'tested_vehicle', e.target.value)}
                                className="w-full pl-2.5 pr-8 py-1.5 rounded-[8px] bg-surface border border-success/40 focus:border-success text-xs text-success focus:outline-none appearance-none cursor-pointer"
                              >
                                <option value="" className="bg-overlay text-muted">
                                  -- Select tested vehicle from catalog --
                                </option>
                                {contrib.tested_vehicle && !catalog.vehicles?.some(v => {
                                  const label = v.make === 'Universal'
                                    ? (v.name || 'All Gen5W Models')
                                    : `${v.make} ${v.model}${v.trim ? ` ${v.trim}` : ''}${v.region && v.region !== 'universal' ? ` (${v.region.toUpperCase()})` : ''}`;
                                  return contrib.tested_vehicle === label || contrib.tested_vehicle === v.id || contrib.tested_vehicle === v.name;
                                }) && (
                                    <option value={contrib.tested_vehicle} className="bg-overlay text-success">
                                      {contrib.tested_vehicle} (Custom)
                                    </option>
                                  )}
                                {catalog.vehicles?.map(v => {
                                  const label = v.make === 'Universal'
                                    ? (v.name || 'All Gen5W Models')
                                    : `${v.make} ${v.model}${v.trim ? ` ${v.trim}` : ''}${v.region && v.region !== 'universal' ? ` (${v.region.toUpperCase()})` : ''}`;
                                  return (
                                    <option key={v.id} value={label} className="bg-overlay text-overlay-foreground">
                                      {label}
                                    </option>
                                  );
                                })}
                              </select>
                              <ChevronDown className="w-3.5 h-3.5 text-success absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            </div>
                          </div>

                          <div>
                            <label className="block text-[10.5px] font-semibold text-accent mb-1 flex items-center gap-1.5">
                              <FileText className="w-3.5 h-3.5 text-accent" />
                              <span>Notes</span>
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. Decoded from CAN-FD frame 463; requires ACC mode"
                              value={contrib.notes || ''}
                              onChange={e => handleUpdateContributor(idx, 'notes', e.target.value)}
                              className="w-full px-2.5 py-1.5 rounded-[8px] bg-surface border border-accent/40 focus:border-focus text-xs text-foreground placeholder:text-field-placeholder focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Live Validation Box */}
                <div className="p-3 rounded-[10px] bg-surface-secondary border border-border text-xs">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      {errors.length === 0 ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-success" />
                          <span className="text-success">Catalog Validation: Valid</span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="w-4 h-4 text-danger" />
                          <span className="text-danger">
                            {errors.length} Error{errors.length > 1 ? 's' : ''} must be resolved
                          </span>
                        </>
                      )}
                    </span>
                    {warnings.length > 0 && (
                      <span className="text-warning font-medium">
                        {warnings.length} Warning{warnings.length > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>

                  {errors.map((err, i) => (
                    <div key={i} className="text-danger pl-5">
                      • {err.message}
                    </div>
                  ))}
                  {warnings.map((w, i) => (
                    <div key={i} className="text-warning pl-5">
                      • {w.message}
                    </div>
                  ))}
                </div>
              </ModalBody>

              {/* Modal Footer */}
              <ModalFooter className="flex items-center justify-between p-4 px-6 border-t border-separator bg-surface shrink-0">
                <div>
                  {!isNew && onDelete && initialCommand && (
                    confirmDelete ? (
                      <div className="flex items-center gap-1.5 bg-danger-soft border border-danger/40 px-2.5 py-1 rounded-lg">
                        <span className="text-xs font-semibold text-danger-soft-foreground">Delete this command?</span>
                        <Button
                          variant="danger"
                          size="sm"
                          onPress={() => {
                            onDelete(initialCommand.id);
                            onClose();
                          }}
                          className="px-2 py-0.5 bg-danger hover:bg-danger-hover text-danger-foreground rounded font-bold text-xs transition"
                        >
                          Confirm
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onPress={() => setConfirmDelete(false)}
                          className="px-2 py-0.5 bg-surface-secondary hover:bg-default-hover text-foreground border border-border rounded text-xs transition"
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onPress={() => setConfirmDelete(true)}
                        className="dash-outline-btn inline-flex items-center gap-1.5 text-xs py-2 px-3 text-muted hover:text-danger hover:border-danger/40"
                        aria-label="Delete this command"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete Command
                      </Button>
                    )
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={onClose}
                    className="dash-outline-btn px-4 py-2 text-xs font-semibold"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    isDisabled={!canSave}
                    className={`px-5 py-2 rounded-full text-xs font-semibold shadow transition ${canSave
                      ? 'bg-accent hover:bg-accent-hover text-accent-foreground'
                      : 'bg-surface-secondary text-muted cursor-not-allowed'
                      }`}
                  >
                    {isNew ? 'Add to Catalog' : 'Save Changes'}
                  </Button>
                </div>
              </ModalFooter>
            </form>
          </ModalDialog>
        </ModalContainer>
      </ModalBackdrop>
    </Modal>
  );
};
