import React from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Cable,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  Button,
  Chip,
  ListBox,
  ListBoxItem,
  Select,
  Switch,
} from '@heroui/react';
import { CanPortBusId } from '../types/catalog';
import { CanTopologyConfig } from '../types/settings';
import {
  CLASSIC_EGMP_BUSES,
  FD_EGMP_BUSES,
  MITM_MISMATCH_LOCK_REASON,
  MITM_UNCUT_BUS_WARNING,
  NONE_BUS_OPTION,
  getBusDefinition,
  getBusLabel,
  hasTwaiFdConflict,
  isFdBus,
  isMitmEligible,
} from '../utils/busTopology';

export interface CanPortHardwareInfo {
  fd_capable?: boolean;
  online?: boolean;
  driver?: string;
  listen_only?: boolean;
  bus_off?: boolean;
  mode?: string;
  assigned_bus?: string;
  last_rx_age_ms?: number | null;
}

export interface CanBusWiringSectionProps {
  topology: CanTopologyConfig;
  mitmEnabled: boolean;
  can0Status?: CanPortHardwareInfo | null;
  can1Status?: CanPortHardwareInfo | null;
  mitmLockedBySniffer?: boolean;
  saving?: boolean;
  onChangeTopology: (next: CanTopologyConfig) => void;
  onChangeMitmEnabled: (enabled: boolean) => void;
  compact?: boolean;
}

const ALL_PORT_ITEMS: Array<{
  id: CanPortBusId;
  label: string;
  shortLabel: string;
  notes: string;
  isFd: boolean;
  group: 'none' | 'classic' | 'fd';
}> = [
  {
    id: 'none',
    label: NONE_BUS_OPTION.label,
    shortLabel: NONE_BUS_OPTION.shortLabel,
    notes: NONE_BUS_OPTION.notes,
    isFd: false,
    group: 'none',
  },
  ...CLASSIC_EGMP_BUSES.map(b => ({
    id: b.id as CanPortBusId,
    label: b.label,
    shortLabel: b.shortLabel,
    notes: b.notes,
    isFd: false,
    group: 'classic' as const,
  })),
  ...FD_EGMP_BUSES.map(b => ({
    id: b.id as CanPortBusId,
    label: b.label,
    shortLabel: b.shortLabel,
    notes: b.notes,
    isFd: true,
    group: 'fd' as const,
  })),
];

export const CanBusWiringSection: React.FC<CanBusWiringSectionProps> = ({
  topology,
  mitmEnabled,
  can0Status,
  can1Status,
  mitmLockedBySniffer = false,
  saving = false,
  onChangeTopology,
  onChangeMitmEnabled,
  compact = false,
}) => {
  const mitmEligible = isMitmEligible(topology);
  const effectiveMitmEnabled = Boolean(mitmEnabled) && mitmEligible;
  const vehiclePort: 0 | 1 = topology.mitm_vehicle_port === 1 ? 1 : 0;

  const handlePortChange = (port: 0 | 1, nextBus: CanPortBusId) => {
    const nextTopology: CanTopologyConfig = {
      ...topology,
      can0: port === 0 ? nextBus : topology.can0,
      can1: port === 1 ? nextBus : topology.can1,
    };
    onChangeTopology(nextTopology);
    if (mitmEnabled && !(nextTopology.can0 !== 'none' && nextTopology.can0 === nextTopology.can1)) {
      onChangeMitmEnabled(false);
    }
  };

  const handleMoveConflictToCan1 = () => {
    if (!isFdBus(topology.can0)) return;
    const movedBus = topology.can0;
    const nextTopology: CanTopologyConfig = {
      ...topology,
      can0: topology.can1 === movedBus || isFdBus(topology.can1) ? 'm_can' : topology.can1,
      can1: movedBus,
    };
    onChangeTopology(nextTopology);
    if (mitmEnabled && !(nextTopology.can0 !== 'none' && nextTopology.can0 === nextTopology.can1)) {
      onChangeMitmEnabled(false);
    }
  };

  const handleSwapMitmSides = () => {
    onChangeTopology({
      ...topology,
      mitm_vehicle_port: vehiclePort === 0 ? 1 : 0,
    });
  };

  const renderPortSelector = (port: 0 | 1) => {
    const selectedBus: CanPortBusId = port === 0 ? topology.can0 : topology.can1;
    const status = port === 0 ? can0Status : can1Status;
    const fdCapable = status?.fd_capable; // true | false | undefined (offline)
    const isTwaiClassicOnly = fdCapable === false;
    const isOfflinePreview = fdCapable === undefined;
    const hasConflict = hasTwaiFdConflict(selectedBus, fdCapable);
    const selectedDef = getBusDefinition(selectedBus);

    const disabledKeys = isTwaiClassicOnly
      ? FD_EGMP_BUSES.map(b => b.id)
      : [];

    const sideBadge =
      effectiveMitmEnabled
        ? vehiclePort === port
          ? 'Vehicle Side'
          : 'Module Side'
        : null;

    return (
      <div
        className={`rounded-xl border transition-colors ${
          hasConflict
            ? 'border-danger/60 bg-danger-soft/20'
            : 'border-border bg-surface-secondary/70'
        } ${compact ? 'p-3 space-y-2' : 'p-4 space-y-3'}`}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-accent-soft border border-accent/30 text-accent font-mono text-xs font-bold shrink-0">
              C{port}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <span>CAN {port}</span>
                {sideBadge && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-accent-soft text-accent border border-accent/30">
                    {sideBadge}
                  </span>
                )}
              </div>
              <div className="text-[10px] text-muted truncate">
                {status?.driver
                  ? status.driver.toUpperCase()
                  : port === 0
                  ? 'Primary Port'
                  : 'Secondary Port'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isTwaiClassicOnly && (
              <Chip
                size="sm"
                variant="soft"
                color="warning"
                className="text-[10px] font-semibold h-5 px-2"
              >
                Classic 500k
              </Chip>
            )}
            {fdCapable === true && (
              <Chip
                size="sm"
                variant="soft"
                color="success"
                className="text-[10px] font-semibold h-5 px-2"
              >
                CAN FD Ready
              </Chip>
            )}
            {isOfflinePreview && (
              <Chip
                size="sm"
                variant="soft"
                color="default"
                className="text-[10px] font-medium h-5 px-2 text-muted"
              >
                Offline Preview
              </Chip>
            )}
          </div>
        </div>

        <Select
          aria-label={`CAN ${port} Logical Vehicle Bus`}
          selectedKey={selectedBus}
          isDisabled={saving}
          onSelectionChange={key => {
            if (key === null || key === undefined) return;
            const nextVal = String(key) as CanPortBusId;
            if (isTwaiClassicOnly && isFdBus(nextVal)) return;
            handlePortChange(port, nextVal);
          }}
          className="w-full"
        >
          <Select.Trigger className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-surface border border-border hover:border-border-secondary text-left transition cursor-pointer">
            <Select.Value className="flex items-center gap-2 min-w-0 text-xs font-semibold text-foreground">
              {() => (
                <span className="flex items-center gap-2 min-w-0 truncate">
                  <span className="truncate">
                    {selectedBus === 'none' ? NONE_BUS_OPTION.label : getBusLabel(selectedBus)}
                  </span>
                  {selectedDef?.isFd && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-accent-soft text-accent border border-accent/30 shrink-0">
                      FD
                    </span>
                  )}
                </span>
              )}
            </Select.Value>
            <Select.Indicator className="text-muted shrink-0" />
          </Select.Trigger>
          <Select.Popover className="bg-overlay border border-border rounded-xl shadow-xl p-1.5 max-h-80 overflow-y-auto z-50">
            <ListBox disabledKeys={disabledKeys} className="space-y-0.5 outline-none">
              {ALL_PORT_ITEMS.map(item => {
                const isBlockedFd = isTwaiClassicOnly && item.isFd;
                return (
                  <ListBoxItem
                    key={item.id}
                    id={item.id}
                    textValue={`${item.label} ${item.notes}`}
                    isDisabled={isBlockedFd}
                    className={`px-2.5 py-2 rounded-lg text-xs transition outline-none flex items-center justify-between gap-2 ${
                      isBlockedFd
                        ? 'opacity-45 cursor-not-allowed text-muted'
                        : 'cursor-pointer hover:bg-surface-secondary data-[selected=true]:bg-accent-soft/70 data-[selected=true]:text-foreground'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold truncate">{item.label}</span>
                        {item.isFd && !isBlockedFd && (
                          <span className="px-1.5 py-0.2 rounded text-[9px] font-bold uppercase tracking-wider bg-accent-soft text-accent border border-accent/30 shrink-0">
                            FD
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-muted truncate">{item.notes}</div>
                    </div>

                    {isBlockedFd ? (
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-warning-soft text-warning-soft-foreground border border-warning/30 whitespace-nowrap shrink-0">
                        CAN FD · Use CAN 1
                      </span>
                    ) : item.group === 'classic' ? (
                      <span className="text-[10px] font-mono text-muted shrink-0">500k</span>
                    ) : item.group === 'fd' ? (
                      <span className="text-[10px] font-mono text-accent shrink-0">500k/2M</span>
                    ) : null}
                  </ListBoxItem>
                );
              })}
            </ListBox>
          </Select.Popover>
        </Select>

        {/* Per-port conflict banner or contextual capability hint */}
        {hasConflict ? (
          <div className="p-2.5 rounded-lg bg-danger-soft/60 border border-danger/50 text-[11px] text-danger-soft-foreground space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
              <div className="leading-relaxed">
                <strong className="font-semibold text-danger">CAN FD Conflict on CAN {port}:</strong>{' '}
                This TWAI port only supports Classic 500k. Firmware forces Listen-Only mode to protect{' '}
                <strong>{getBusLabel(selectedBus, true)}</strong>. Move this bus to CAN 1.
              </div>
            </div>
            {port === 0 && can1Status?.fd_capable !== false && (
              <Button
                size="sm"
                variant="secondary"
                onPress={handleMoveConflictToCan1}
                className="h-7 px-2.5 text-[11px] font-semibold"
              >
                Move {getBusLabel(selectedBus, true)} to CAN 1
              </Button>
            )}
          </div>
        ) : isTwaiClassicOnly ? (
          <p className="text-[10px] text-muted leading-relaxed">
            TWAI hardware supports Classic 500k buses (<span className="font-mono">M/B/I/D-CAN</span>). Use CAN 1 for CAN FD buses.
          </p>
        ) : isOfflinePreview && isFdBus(selectedBus) ? (
          <p className="text-[10px] text-accent/90 leading-relaxed flex items-start gap-1.5">
            <Zap className="w-3 h-3 shrink-0 mt-0.5" />
            <span>
              <strong>FD</strong> bus selected in offline preview — ensure CAN {port} has a CAN FD transceiver (e.g., MCP2518FD on CAN 1).
            </span>
          </p>
        ) : isOfflinePreview ? (
          <p className="text-[10px] text-muted leading-relaxed">
            Offline preview: all 8 E-GMP buses selectable. Buses marked <span className="font-semibold text-accent">FD</span> require a CAN FD capable port.
          </p>
        ) : (
          <p className="text-[10px] text-muted leading-relaxed">
            {selectedDef
              ? `Auto-PHY: ${selectedDef.defaultPhyLabel} (${selectedDef.notes}).`
              : 'Port disabled — assign a bus when wired.'}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {/* Port Selectors */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {renderPortSelector(0)}
        {renderPortSelector(1)}
      </div>

      {/* Smart MITM Bridge Offer / Active Swap / Mismatch Lockout */}
      {mitmEligible ? (
        effectiveMitmEnabled ? (
          <div className="rounded-xl border border-accent/45 bg-accent-soft/20 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-accent shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-foreground flex items-center gap-1.5 flex-wrap">
                    <span>Inline MITM Bridge Active</span>
                    <Chip size="sm" variant="soft" color="accent" className="text-[10px] h-5 px-2 font-mono">
                      {getBusLabel(topology.can0, true)}
                    </Chip>
                  </div>
                  <p className="text-[11px] text-muted">
                    Forwarding and filtering frames inline between CAN 0 and CAN 1.
                  </p>
                </div>
              </div>

              <Switch
                aria-label="Toggle MITM Bridge"
                isSelected={true}
                isDisabled={saving || mitmLockedBySniffer}
                onChange={checked => onChangeMitmEnabled(checked)}
              >
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch>
            </div>

            {/* Vehicle ⇄ Module Direction & Swap */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-surface border border-border">
              <div className="flex items-center gap-2 text-xs font-mono font-semibold text-foreground flex-wrap">
                <span className="px-2 py-0.5 rounded bg-surface-secondary border border-border">
                  CAN 0: <span className="text-accent">{vehiclePort === 0 ? 'Vehicle' : 'Module'}</span>
                </span>
                <ArrowLeftRight className="w-3.5 h-3.5 text-muted shrink-0" />
                <span className="px-2 py-0.5 rounded bg-surface-secondary border border-border">
                  CAN 1: <span className="text-accent">{vehiclePort === 1 ? 'Vehicle' : 'Module'}</span>
                </span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={saving}
                onPress={handleSwapMitmSides}
                className="h-7 px-2.5 text-[11px] font-semibold inline-flex items-center gap-1.5"
              >
                <ArrowLeftRight className="w-3 h-3" />
                Swap
              </Button>
            </div>

            {/* Uncut-bus warning reminder */}
            <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-warning-soft/45 border border-warning/35 text-[11px] text-warning-soft-foreground">
              <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
              <span className="leading-relaxed">{MITM_UNCUT_BUS_WARNING}</span>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-warning/45 bg-warning-soft/20 p-3.5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <Cable className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <div className="text-xs font-bold text-foreground">
                    Both ports are wired to {getBusLabel(topology.can0, true)} — Enable MITM Bridge?
                  </div>
                  <p className="text-[11px] text-muted leading-relaxed">
                    Enabling MITM Bridge intercepts and filters frames inline (unlocking MITM-required actions like HUD Turn-by-Turn and reducing message collisions).
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="primary"
                isDisabled={saving || mitmLockedBySniffer}
                onPress={() => onChangeMitmEnabled(true)}
                className="h-8 px-3 text-xs font-semibold shrink-0"
              >
                Enable MITM Bridge
              </Button>
            </div>

            {mitmLockedBySniffer && (
              <p className="text-[11px] text-warning font-medium">
                Disable Live Sniffer before enabling MITM Bridge.
              </p>
            )}

            <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-warning-soft/60 border border-warning/40 text-[11px] text-warning-soft-foreground">
              <ShieldAlert className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
              <span className="leading-relaxed">{MITM_UNCUT_BUS_WARNING}</span>
            </div>
          </div>
        )
      ) : (
        <div className="rounded-xl border border-border bg-surface-secondary/40 px-3.5 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Lock className="w-4 h-4 text-muted shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground/80">MITM Bridge</div>
              <div className="text-[11px] text-muted">{MITM_MISMATCH_LOCK_REASON}</div>
            </div>
          </div>
          <Switch
            aria-label="MITM Bridge unavailable"
            isSelected={false}
            isDisabled={true}
          >
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch>
        </div>
      )}
    </div>
  );
};
