import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Cable,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  Lock,
  Radio,
  RefreshCw,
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
  Spinner,
  Switch,
} from '@heroui/react';
import { CanPortBusId, Catalog } from '../types/catalog';
import { CanTopologyConfig } from '../types/settings';
import {
  BusProbeResponse,
  PortWiringVerification,
  evaluateBusProbeResponse,
} from '../utils/busProbe';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';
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

const MCAN_MITM_HARNESS_URL =
  'https://electroniqbuttons.com/products/hyundai-kia-can-to-obd-dongle-pre-order';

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
  catalog?: Catalog | null;
  getApiUrl?: (endpoint: string) => string;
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
  catalog,
  getApiUrl,
  onChangeTopology,
  onChangeMitmEnabled,
  compact = false,
}) => {
  const mitmEligible = isMitmEligible(topology);
  const effectiveMitmEnabled = Boolean(mitmEnabled) && mitmEligible;
  const vehiclePort: 0 | 1 = topology.mitm_vehicle_port === 1 ? 1 : 0;

  const [verifyingWiring, setVerifyingWiring] = useState(false);
  const [lastProbeData, setLastProbeData] = useState<BusProbeResponse | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const verificationReport = useMemo(() => {
    if (!lastProbeData) return null;
    return evaluateBusProbeResponse(lastProbeData, topology, catalog);
  }, [lastProbeData, topology, catalog]);

  const resolveProbeEndpoint = (): string => {
    if (getApiUrl) return getApiUrl('/api/can/bus_probe');
    try {
      const savedHost =
        typeof localStorage !== 'undefined' ? localStorage.getItem('cando_device_host') : null;
      if (savedHost && savedHost.trim() && savedHost.trim() !== 'auto') {
        const base = resolveDeviceBaseUrl(savedHost).replace(/\/+$/, '');
        return `${base}/api/can/bus_probe`;
      }
    } catch {}
    return '/api/can/bus_probe';
  };

  const handleVerifyWiring = async () => {
    setVerifyingWiring(true);
    setProbeError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(resolveProbeEndpoint(), {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error('This firmware does not support the wiring check.');
        }
        throw new Error(`The device returned an error (HTTP ${res.status}).`);
      }
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        throw new Error('Device not reachable (offline preview).');
      }
      const data = (await res.json()) as BusProbeResponse;
      setLastProbeData(data);
    } catch (err: any) {
      const msg =
        err?.name === 'AbortError'
          ? 'The device did not answer. Check that you are connected to it.'
          : err?.message || 'Could not reach the device to check the CAN buses.';
      setProbeError(msg);
      setLastProbeData(null);
    } finally {
      window.clearTimeout(timer);
      setVerifyingWiring(false);
    }
  };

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
        className={`rounded-xl transition-colors ${
          hasConflict
            ? 'border border-danger/60 bg-danger-soft/20'
            : 'dash-tactile-well'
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
                  <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-accent-soft text-accent border border-accent/30">
                    {sideBadge}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-muted truncate">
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
                className="text-[11px] font-semibold h-5 px-2"
              >
                Classic 500k
              </Chip>
            )}
            {fdCapable === true && (
              <Chip
                size="sm"
                variant="soft"
                color="success"
                className="text-[11px] font-semibold h-5 px-2"
              >
                CAN FD Ready
              </Chip>
            )}
            {isOfflinePreview && (
              <Chip
                size="sm"
                variant="soft"
                color="default"
                className="text-[11px] font-medium h-5 px-2 text-muted"
              >
                Offline Preview
              </Chip>
            )}
          </div>
        </div>

        <Select
          aria-label={`CAN ${port} vehicle bus`}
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
          <Select.Trigger className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-left cursor-pointer">
            <Select.Value className="flex items-center gap-2 min-w-0 text-xs font-semibold text-foreground">
              {() => (
                <span className="flex items-center gap-2 min-w-0 truncate">
                  <span className="truncate">
                    {selectedBus === 'none' ? NONE_BUS_OPTION.label : getBusLabel(selectedBus)}
                  </span>
                  {selectedDef?.isFd && (
                    <span className="px-1.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-accent-soft text-accent border border-accent/30 shrink-0">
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
                    className={`px-2.5 py-2 rounded-lg text-xs transition-colors outline-none flex items-center justify-between gap-2 ${
                      isBlockedFd
                        ? 'opacity-45 cursor-not-allowed text-muted'
                        : 'cursor-pointer hover:bg-surface-secondary data-[focused=true]:bg-surface-secondary data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus data-[selected=true]:bg-accent-soft/70 data-[selected=true]:text-foreground'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold truncate">{item.label}</span>
                        {item.isFd && !isBlockedFd && (
                          <span className="px-1.5 py-0.2 rounded text-[11px] font-bold uppercase tracking-wider bg-accent-soft text-accent border border-accent/30 shrink-0">
                            FD
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted truncate">{item.notes}</div>
                    </div>

                    {isBlockedFd ? (
                      <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-warning-soft text-warning-soft-foreground border border-warning/30 whitespace-nowrap shrink-0">
                        CAN FD · Use CAN 1
                      </span>
                    ) : item.group === 'classic' ? (
                      <span className="text-[11px] font-mono text-muted shrink-0">500k</span>
                    ) : item.group === 'fd' ? (
                      <span className="text-[11px] font-mono text-accent shrink-0">500k/2M</span>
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
                <strong className="font-semibold text-danger">CAN FD conflict on CAN {port}:</strong>{' '}
                This port only supports Classic 500k speeds. CAN Do will switch to listen-only mode to protect{' '}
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
          <p className="text-xs text-muted leading-relaxed">
            This port supports Classic 500k buses only (<span className="font-mono">M/B/I/D-CAN</span>). Use CAN 1 for CAN FD buses.
          </p>
        ) : isOfflinePreview && isFdBus(selectedBus) ? (
          <p className="text-xs text-accent/90 leading-relaxed flex items-start gap-1.5">
            <Zap className="w-3 h-3 shrink-0 mt-0.5" />
            <span>
              You selected a <strong>CAN FD</strong> bus in offline preview. Make sure CAN {port} has a CAN FD transceiver (for example, MCP2518FD on CAN 1).
            </span>
          </p>
        ) : isOfflinePreview ? (
          <p className="text-xs text-muted leading-relaxed">
            Offline preview: you can select all 8 E-GMP buses. Buses marked <span className="font-semibold text-accent">FD</span> need a port that supports CAN FD.
          </p>
        ) : (
          <p className="text-xs text-muted leading-relaxed">
            {selectedDef
              ? `Automatic speed: ${selectedDef.defaultPhyLabel} (${selectedDef.notes}).`
              : 'Port not connected. Select a bus when it is wired.'}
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
                    <span>In-line bridge (MITM) active</span>
                    <Chip size="sm" variant="soft" color="accent" className="text-[11px] h-5 px-2 font-mono">
                      {getBusLabel(topology.can0, true)}
                    </Chip>
                  </div>
                  <p className="text-xs text-muted">
                    CAN Do forwards and filters messages between CAN 0 and CAN 1.
                  </p>
                </div>
              </div>

              <Switch
                aria-label="Toggle in-line bridge (MITM)"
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
                    Both ports are on {getBusLabel(topology.can0, true)}. Turn on the in-line bridge (MITM)?
                  </div>
                  <p className="text-xs text-muted leading-relaxed">
                    The in-line bridge reads and filters messages between the two ports. It turns on actions that need it, such as HUD turn-by-turn, and reduces message collisions.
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
                Turn on bridge
              </Button>
            </div>

            {mitmLockedBySniffer && (
              <p className="text-xs text-warning font-medium">
                Turn off the live sniffer before you turn on the bridge.
              </p>
            )}

            <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-warning-soft/60 border border-warning/40 text-[11px] text-warning-soft-foreground">
              <ShieldAlert className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
              <span className="leading-relaxed">
                {MITM_UNCUT_BUS_WARNING}{' '}
                <a
                  href={MCAN_MITM_HARNESS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-semibold text-foreground underline underline-offset-2 hover:text-accent transition-colors"
                >
                  <span>Plug-and-play M-CAN harness (no wire cutting)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                </a>
              </span>
            </div>
          </div>
        )
      ) : (
        <div className="rounded-xl dash-tactile-well px-3.5 py-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Lock className="w-4 h-4 text-muted shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-foreground/80">In-line bridge (MITM)</div>
                <div className="text-[11px] text-muted">{MITM_MISMATCH_LOCK_REASON}</div>
              </div>
            </div>
            <Switch
              aria-label="In-line bridge unavailable"
              isSelected={false}
              isDisabled={true}
            >
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch>
          </div>

          <div className="pt-2.5 border-t border-separator/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
            <span>
              Want M-CAN MITM without cutting factory wires?
            </span>
            <a
              href={MCAN_MITM_HARNESS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-accent hover:underline underline-offset-2 shrink-0"
            >
              <span>Electroniq Buttons plug-and-play harness</span>
              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
            </a>
          </div>
        </div>
      )}

      {/* Passive Bus Wiring Verification */}
      <div className="rounded-xl dash-tactile-well p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <Activity className="w-4 h-4 text-accent shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-bold text-foreground">Check bus wiring</div>
              <p className="text-xs text-muted leading-relaxed">
                Reads live CAN messages on CAN 0 and CAN 1 for 5 seconds and compares them with known bus data. It sends nothing.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={verifyingWiring || saving}
            onPress={handleVerifyWiring}
            className="h-8 px-3 text-xs font-semibold shrink-0 inline-flex items-center gap-1.5"
          >
            {verifyingWiring ? (
              <>
                <Spinner size="sm" />
                <span>Checking…</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{verificationReport ? 'Check wiring again' : 'Check wiring'}</span>
              </>
            )}
          </Button>
        </div>

        {probeError && (
          <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-warning-soft/45 border border-warning/35 text-[11px] text-warning-soft-foreground">
            <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
            <span>{probeError}</span>
          </div>
        )}

        {verificationReport && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {([verificationReport.can0, verificationReport.can1] as PortWiringVerification[]).map(res => {
              const portStatus = res.port === 0 ? can0Status : can1Status;
              const canApplyDetected =
                res.status === 'mismatch' &&
                Boolean(res.detectedBus) &&
                !hasTwaiFdConflict(res.detectedBus, portStatus?.fd_capable);

              const cardStyle =
                res.status === 'match'
                  ? 'border-success/45 bg-success-soft/20'
                  : res.status === 'mismatch'
                  ? 'border-warning/55 bg-warning-soft/25'
                  : res.status === 'no_traffic'
                  ? 'border-warning/35 bg-surface'
                  : res.status === 'offline'
                  ? 'border-danger/40 bg-danger-soft/15'
                  : res.status === 'traffic_unknown'
                  ? 'border-accent/40 bg-accent-soft/15'
                  : 'border-border bg-surface/60';

              const icon =
                res.status === 'match' ? (
                  <CheckCircle2 className="w-4 h-4 text-success shrink-0 mt-0.5" />
                ) : res.status === 'mismatch' || res.status === 'offline' ? (
                  <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                ) : res.status === 'traffic_unknown' ? (
                  <HelpCircle className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                ) : (
                  <Radio className="w-4 h-4 text-muted shrink-0 mt-0.5" />
                );

              return (
                <div key={res.port} className={`rounded-lg border p-2.5 space-y-1.5 ${cardStyle}`}>
                  <div className="flex items-start gap-2">
                    {icon}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-[11px] font-bold text-foreground leading-snug">
                        {res.headline}
                      </div>
                      <p className="text-xs text-muted leading-relaxed">{res.detail}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="text-[11px] font-mono text-muted">
                      {res.totalRecentIds > 0
                        ? `${res.totalRecentIds} ID${res.totalRecentIds !== 1 ? 's' : ''} · ${res.recentFrames} frames / ${Math.round(verificationReport.windowMs / 1000)}s`
                        : `0 frames / ${Math.round(verificationReport.windowMs / 1000)}s`}
                    </span>
                    {canApplyDetected && res.detectedBus && (
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={saving}
                        onPress={() => handlePortChange(res.port, res.detectedBus!)}
                        className="h-6 px-2 text-[11px] font-semibold"
                      >
                        Switch CAN {res.port} to {getBusLabel(res.detectedBus, true)}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
