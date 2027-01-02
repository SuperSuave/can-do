import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Tabs,
  Card,
  Switch,
  Tooltip,
  ProgressBar,
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
  ModalHeader,
  ModalHeading,
  ModalBody,
  ModalFooter
} from '@heroui/react';
import { Catalog, Command, Vehicle } from '../types/catalog';
import {
  CanTopologyConfig,
  DEFAULT_REMOTE_CLIMATE_HANDOFF,
  FeatureOverridesConfig,
  normalizeRemoteClimateHandoff,
  RemoteClimateHandoffPreferences,
} from '../types/settings';
import { isRunningOnDevice, resolveDeviceBaseUrl } from '../utils/hostUtils';
import { resolveDashboardCommandRequest } from '../utils/dashboardCommands';
import { CommandAvailability, getCommandAvailability, isBusConnected } from '../utils/busTopology';
import { useRelayReadyMap } from './relays/useRelays';
import { resolveEffectiveVehicleFeatures } from '../utils/featureOverrides';
import { evaluatePowerGateStatus, SystemStatusSnapshot } from '../utils/systemStatus';
import {
  decodeAirflowEntityState,
  decodeAutoModeLevel,
  decodeFanSpeedEntityState,
  decodeRearSeatEntityUpdate,
  decodeSeatLevel,
  getAmbientColorHex,
  isSameAmbientColor,
  OptimisticHoldTracker,
  AMBIENT_DYNAMIC_EFFECTS,
  AMBIENT_LIGHT_THEMES,
  AMBIENT_PALETTE_64,
  AMBIENT_QUICK_COLORS,
  isAmbientDynamicEffect,
  displayTempToFahrenheit,
  fahrenheitToDisplayTemp,
  formatOdometerFromKm,
  parseBooleanEntityState,
  parseChargingEntityState,
  parseOdometerStateToKm,
  parsePluggedInEntityState,
  parseSingleCabinTempToF,
  smoothSpeedKph,
  type CockpitAutoModeLevel,
  type SpeedSmootherState,
  AIRFLOW_MODE_COMMAND_LABELS,
} from '../utils/cockpitDecoders';
import { deviceWs } from '../services/deviceWs';
import { remoteMqtt, type RemoteMqttSnapshot } from '../services/remoteMqtt';
import { RemoteMqttModal } from './RemoteMqttModal';
import {
  buildRemoteClimateStartPayload,
  buildRemoteClimateStopPayload,
  classifyRemoteClimateRelease,
  computeRemoteClimateHoldProgress,
  cycleRemoteClimateSeatCool,
  cycleRemoteClimateSeatHeat,
  formatRemainingCountdown,
  formatRemoteClimateSeatLevel,
  formatRemoteClimateSummary,
  formatRemoteClimateTemp,
  loadRemoteClimateSettings,
  matchesRemoteClimatePreset,
  REMOTE_CLIMATE_DURATIONS,
  REMOTE_CLIMATE_HOLD_MS,
  REMOTE_CLIMATE_PRESETS,
  REMOTE_CLIMATE_RING_DELAY_MS,
  RemoteClimateSeatLevel,
  RemoteClimateSettings,
  sanitizeRemoteClimateSettings,
  saveRemoteClimateSettings,
  stepRemoteClimateTempC,
} from '../utils/remoteClimateConfig';
import {
  computeQuickDockVisibility,
  resolveChargePortAction,
  decodeIgnitionEntityState,
  decodeLiftgateStatus,
  decodeSunroofBlindState,
  decodeSunroofState,
  decodeWindowPositionState,
  formatSunroofButtonSublabel,
  formatWindowButtonSublabel,
  getSunroofModeLabel,
  getWindowPresetLabel,
  isAnyWindowOpen,
  loadSunroofDefaultMode,
  loadWindowDefaultPreset,
  resolveCombinedWindowState,
  resolveSunroofBlindCommandLabel,
  resolveSunroofCommandLabel,
  resolveWindowCommandLabel,
  saveSunroofDefaultMode,
  saveWindowDefaultPreset,
  supportsRemoteLiftgateClose,
  type SunroofBlindState,
  type SunroofOpenMode,
  type SunroofState,
  type WindowPosition,
  type WindowPreset,
} from '../utils/apertureControls';
import {
  getDrivingBlockReason,
  type DrivingContext,
} from '../utils/drivingSafety';
import { formatUpdatedAgo } from '../utils/freshness';
import {
  FrontWindowsIcon,
  SunroofBottomSheet,
  SunroofBottomSheetFooter,
  SunroofIcon,
  WindowsBottomSheet,
  WindowsBottomSheetFooter,
} from './ApertureBottomSheets';
import {
  buildExternalMapsUrl,
  formatCoordinates,
  formatLocationAge,
  isLocationFresh,
  parseLocationApiResponse,
  parseLocationEntityState,
  type VehicleLocation,
} from '../utils/vehicleLocation';
import {
  Cloud,
  CloudOff,
  BatteryCharging,
  BatteryWarning,
  Fan,
  Wind,
  Flame,
  Snowflake,
  Lock,
  Unlock,
  AlertTriangle,
  Info,
  Sun,
  CheckCircle2,
  Link2,
  User,
  Sparkles,
  Palette,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  PlugZap,
  Play,
  Square,
  Minus,
  Plus,
  SlidersHorizontal,
  Timer,
  X,
  MapPin,
  ExternalLink,
  RefreshCw,
  Power,
} from 'lucide-react';
import {
  EgmpModel,
  FrontFasciaHeadlightSignature,
  VehicleRearChargingView
} from './VehicleOutlines';
import {
  AirflowDirectionIcon,
  AIRFLOW_MODE_LABELS,
  FrontDefrostIcon,
  RearDefrostIcon,
  HeatedWheelIcon
} from './AirflowIcons';

export type CommandConfirmationState = 'confirmed' | 'unconfirmed';

export const OFFLINE_COMMAND_REASON = 'Offline — reconnect to send commands';

export interface DashboardCommandResult {
  ok: boolean;
  /** Resolves when the car state confirms the command, or times out as unconfirmed. */
  confirmation?: Promise<CommandConfirmationState>;
}

export interface DashboardExternalTransport {
  connected: boolean;
  label?: string;
  sendCommand: (
    entity: string,
    command: string,
    description?: string
  ) => Promise<boolean | DashboardCommandResult>;
  subscribeStates: (cb: (entity: string, state: string) => void) => () => void;
  initialStates?: Record<string, string>;
  disableLanPolling?: boolean;
}

export interface VehicleDashboardProps {
  catalog: Catalog;
  activeVehicle?: Vehicle;
  featureOverrides?: FeatureOverridesConfig;
  unitSystem?: 'imperial' | 'metric';
  demoTelemetryEnabled?: boolean;
  ambientColor?: string | null;
  ambientBrightness?: number | null;
  onAmbientColorChange?: (colorLabel: string) => void;
  onAmbientBrightnessChange?: (brightness: number) => void;
  onSelectVehicle?: (vehicleId: string) => void;
  onNavigateToCatalog?: (searchQuery?: string) => void;
  onNavigateToAutomations?: () => void;
  canTopology?: CanTopologyConfig;
  mitmBridgeEnabled?: boolean;
  systemStatus?: SystemStatusSnapshot | null;
  min12vGateVoltage?: number;
  min12vGateEnabled?: boolean;
  onNavigateToSettings?: () => void;
  onNavigateToPowerSettings?: () => void;
  remoteClimateHandoff?: RemoteClimateHandoffPreferences;
  onUpdateRemoteClimateHandoff?: (next: RemoteClimateHandoffPreferences) => void;
  externalTransport?: DashboardExternalTransport;
  onHoldFeedback?: (phase: HoldFeedbackPhase) => void;
  /** Time of the last live state update. Used to show an honest offline age. */
  lastUpdatedAtMs?: number | null;
}

// Seat comfort level
export type SeatLevel = 'off' | 'heat_low' | 'heat_med' | 'heat_high' | 'cool_low' | 'cool_med' | 'cool_high';
export type SteeringHeatLevel = 'off' | 'on' | 'low' | 'high';
export type GearMode = 'P' | 'R' | 'N' | 'D';
export type LightMode = 'off' | 'parking' | 'low' | 'high' | 'auto';
export type AirflowMode = 'auto' | 'face' | 'face_feet' | 'feet' | 'defrost';

function detectEgmpModel(vehicle?: Vehicle): EgmpModel {
  if (!vehicle) return 'ev6';
  const str = `${vehicle.id || ''} ${vehicle.name || ''} ${vehicle.model || ''} ${vehicle.make || ''}`.toLowerCase();
  if (str.includes('ev6')) return 'ev6';
  if (str.includes('ioniq 6') || str.includes('hi6')) return 'ioniq6';
  if (str.includes('gv60')) return 'gv60';
  return 'ioniq5';
}

function getSeatHeatLevel(state: SeatLevel | null): number {
  if (!state || !state.startsWith('heat_')) return 0;
  if (state === 'heat_low') return 1;
  if (state === 'heat_med') return 2;
  if (state === 'heat_high') return 3;
  return 0;
}

function getSeatCoolLevel(state: SeatLevel | null): number {
  if (!state || !state.startsWith('cool_')) return 0;
  if (state === 'cool_low') return 1;
  if (state === 'cool_med') return 2;
  if (state === 'cool_high') return 3;
  return 0;
}

export type HoldFeedbackPhase = 'start' | 'complete';

const HOLD_RING_RADIUS = 44;
const HOLD_RING_CIRCUMFERENCE = 2 * Math.PI * HOLD_RING_RADIUS;

// Liftgate close wait: first wait for a Closing/Latching/Closed status, then allow full travel (~6.2 s).
const LIFTGATE_CLOSE_CONFIRM_MS = 3000;
const LIFTGATE_CLOSE_FINISH_MS = 10000;

function HoldRing({
  progress,
  color,
  glow,
}: {
  progress: number;
  color: string;
  glow?: string;
}) {
  if (progress <= 0) return null;
  return (
    <div className="pointer-events-none absolute -inset-2.5 sm:-inset-3.5" aria-hidden="true">
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90 overflow-visible">
        <circle
          cx="50"
          cy="50"
          r={HOLD_RING_RADIUS}
          fill="none"
          stroke="rgba(148,163,184,0.3)"
          strokeWidth="6.5"
        />
        <circle
          cx="50"
          cy="50"
          r={HOLD_RING_RADIUS}
          fill="none"
          stroke={color}
          strokeWidth="6.5"
          strokeLinecap="round"
          strokeDasharray={HOLD_RING_CIRCUMFERENCE}
          strokeDashoffset={HOLD_RING_CIRCUMFERENCE * (1 - progress / 100)}
          style={glow ? { filter: `drop-shadow(0 0 4px ${glow})` } : undefined}
        />
      </svg>
    </div>
  );
}

function HoldBubble() {
  return (
    <span className="quick-hold-bubble pointer-events-none absolute bottom-full left-1/2 z-30 mb-4 -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-overlay px-2.5 py-1 text-[11px] font-semibold leading-none text-overlay-foreground shadow-overlay">
      Keep holding…
    </span>
  );
}

interface HoldGestureOptions {
  disabled?: boolean;
  holdDisabled?: boolean;
  onComplete: () => void;
  onTap: () => void;
  onAbortedHold: () => void;
  onFeedback?: (phase: HoldFeedbackPhase) => void;
}

function useHoldGesture({
  disabled = false,
  holdDisabled = false,
  onComplete,
  onTap,
  onAbortedHold,
  onFeedback,
}: HoldGestureOptions) {
  const [progress, setProgress] = useState(0);
  const [pressed, setPressed] = useState(false);
  const [done, setDone] = useState(false);
  const startRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const triggeredRef = useRef(false);
  const feedbackStartedRef = useRef(false);
  const lastInteractionRef = useRef(-Infinity);
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handlersRef = useRef({ disabled, holdDisabled, onComplete, onTap, onAbortedHold, onFeedback });
  handlersRef.current = { disabled, holdDisabled, onComplete, onTap, onAbortedHold, onFeedback };

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (doneTimerRef.current) clearTimeout(doneTimerRef.current);
    };
  }, []);

  const start = () => {
    if (handlersRef.current.disabled || startRef.current !== null) return;
    lastInteractionRef.current = performance.now();
    if (handlersRef.current.holdDisabled) {
      handlersRef.current.onTap();
      return;
    }
    if (doneTimerRef.current) {
      clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
    setDone(false);
    triggeredRef.current = false;
    feedbackStartedRef.current = false;
    const startTs = performance.now();
    startRef.current = startTs;
    setPressed(true);

    const step = (now: number) => {
      if (startRef.current === null) return;
      const elapsed = now - startTs;
      if (!feedbackStartedRef.current && elapsed >= REMOTE_CLIMATE_RING_DELAY_MS) {
        feedbackStartedRef.current = true;
        handlersRef.current.onFeedback?.('start');
      }
      setProgress(computeRemoteClimateHoldProgress(elapsed));
      if (elapsed >= REMOTE_CLIMATE_HOLD_MS) {
        triggeredRef.current = true;
        startRef.current = null;
        rafRef.current = null;
        setProgress(0);
        setPressed(false);
        handlersRef.current.onFeedback?.('complete');
        handlersRef.current.onComplete();
        setDone(true);
        doneTimerRef.current = setTimeout(() => {
          doneTimerRef.current = null;
          setDone(false);
        }, 900);
        return;
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  };

  const end = (allowTap: boolean) => {
    lastInteractionRef.current = performance.now();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const startedAt = startRef.current;
    const wasTriggered = triggeredRef.current;
    startRef.current = null;
    triggeredRef.current = false;
    setProgress(0);
    setPressed(false);
    if (!allowTap || startedAt === null) return;
    const elapsedMs = performance.now() - startedAt;
    const outcome = classifyRemoteClimateRelease(elapsedMs, wasTriggered);
    if (outcome === 'tap') {
      handlersRef.current.onTap();
    } else if (outcome === 'aborted_hold') {
      handlersRef.current.onAbortedHold();
    }
  };

  // Assistive-tech click fallback; ignores the click that follows a pointer/key tap or hold.
  const click = () => {
    if (handlersRef.current.disabled) return;
    if (performance.now() - lastInteractionRef.current < 600) return;
    handlersRef.current.onTap();
  };

  return { progress, pressed, done, start, end, click };
}

export const VehicleDashboard: React.FC<VehicleDashboardProps> = ({
  catalog,
  activeVehicle,
  featureOverrides,
  unitSystem = 'imperial',
  demoTelemetryEnabled = false,
  ambientColor: externalAmbientColor,
  ambientBrightness: externalAmbientBrightness,
  onAmbientColorChange,
  onAmbientBrightnessChange,
  onNavigateToCatalog,
  onNavigateToAutomations,
  canTopology,
  mitmBridgeEnabled = false,
  systemStatus = null,
  min12vGateVoltage = 12.2,
  min12vGateEnabled = true,
  onNavigateToSettings,
  onNavigateToPowerSettings,
  remoteClimateHandoff,
  onUpdateRemoteClimateHandoff,
  externalTransport,
  onHoldFeedback,
  lastUpdatedAtMs = null,
}) => {
  // 0. Model Architecture
  const [selectedModel, setSelectedModel] = useState<EgmpModel>(() => detectEgmpModel(activeVehicle));
  const relayReady = useRelayReadyMap();

  // Sync state when activeVehicle changes externally
  useEffect(() => {
    if (activeVehicle) {
      setSelectedModel(detectEgmpModel(activeVehicle));
    }
  }, [activeVehicle]);

  // 1. Vehicle Telemetry State
  const [gear, setGear] = useState<GearMode>('P');
  const [speedMph, setSpeedMph] = useState<number>(0);
  const [odometer, setOdometer] = useState<number | null>(null);
  const [tripEfficiency, setTripEfficiency] = useState<{ value: number; unit: 'mi/kWh' | 'km/kWh' | 'kWh/100km' } | null>(null);
  const [accumulatedEfficiency, setAccumulatedEfficiency] = useState<{ value: number; unit: 'mi/kWh' | 'km/kWh' | 'kWh/100km' } | null>(null);
  const [ambientTempC, setAmbientTempC] = useState<number | null>(null);
  const [tempUnit, setTempUnit] = useState<'F' | 'C'>(() => (unitSystem === 'metric' ? 'C' : 'F'));
  const odometerKmRef = useRef<number | null>(null);
  const driverTempFRef = useRef<number | null>(null);
  const passengerTempFRef = useRef<number | null>(null);

  const prevUnitRef = useRef(unitSystem);
  useEffect(() => {
    if (unitSystem) {
      const nextUnit: 'F' | 'C' = unitSystem === 'metric' ? 'C' : 'F';
      setTempUnit(nextUnit);
      if (prevUnitRef.current && prevUnitRef.current !== unitSystem) {
        if (odometerKmRef.current !== null) {
          setOdometer(formatOdometerFromKm(odometerKmRef.current, unitSystem));
        } else {
          setOdometer(prev => {
            if (prev === null) return null;
            const km = unitSystem === 'metric' ? prev / 0.621371192 : prev;
            return formatOdometerFromKm(km, unitSystem);
          });
        }
        if (driverTempFRef.current !== null) {
          const convertedDriver = fahrenheitToDisplayTemp(driverTempFRef.current, nextUnit);
          driverTempRef.current = convertedDriver;
          setDriverTemp(convertedDriver);
        } else {
          setDriverTemp(prev => {
            if (prev === null) return null;
            const f = displayTempToFahrenheit(prev, nextUnit === 'C' ? 'F' : 'C');
            const converted = fahrenheitToDisplayTemp(f, nextUnit);
            driverTempRef.current = converted;
            return converted;
          });
        }
        if (passengerTempFRef.current !== null) {
          const convertedPassenger = fahrenheitToDisplayTemp(passengerTempFRef.current, nextUnit);
          passengerTempRef.current = convertedPassenger;
          setPassengerTemp(convertedPassenger);
        } else {
          setPassengerTemp(prev => {
            if (prev === null) return null;
            const f = displayTempToFahrenheit(prev, nextUnit === 'C' ? 'F' : 'C');
            const converted = fahrenheitToDisplayTemp(f, nextUnit);
            passengerTempRef.current = converted;
            return converted;
          });
        }
      }
      prevUnitRef.current = unitSystem;
    }
  }, [unitSystem]);

  // Closures
  const [doors, setDoors] = useState({
    frontLeft: false,
    frontRight: false,
    rearLeft: false,
    rearRight: false,
  });
  const [hoodOpen, setHoodOpen] = useState(false);
  const [trunkOpen, setTrunkOpen] = useState(false);
  const [trunkClosing, setTrunkClosing] = useState(false);
  const [trunkCloseUnsupported, setTrunkCloseUnsupported] = useState(false);
  const [chargePortOpen, setChargePortOpen] = useState(false);
  const [chargeCablePlugged, setChargeCablePlugged] = useState(false);
  const [chargeCommandBusy, setChargeCommandBusy] = useState<'start' | 'stop' | null>(null);
  const [locked, setLocked] = useState(true);
  const [powerStateOn, setPowerStateOn] = useState<boolean>(false);
  const [evSystemReady, setEvSystemReady] = useState<boolean>(false);
  const [driverWindow, setDriverWindow] = useState<WindowPosition>('closed');
  const [passengerWindow, setPassengerWindow] = useState<WindowPosition>('closed');
  const [rearLeftWindow, setRearLeftWindow] = useState<WindowPosition>('closed');
  const [rearRightWindow, setRearRightWindow] = useState<WindowPosition>('closed');
  const [sunroofState, setSunroofState] = useState<SunroofState>('closed');
  const [sunroofBlindState, setSunroofBlindState] = useState<SunroofBlindState>('closed');
  const [vehicleLocation, setVehicleLocation] = useState<VehicleLocation | null>(null);
  const vehicleLocationAccRef = useRef<number | undefined>(undefined);

  // Exterior Lighting
  const [lights, setLights] = useState<LightMode>('auto');
  const [hazards, setHazards] = useState(false);
  const [turnSignal, setTurnSignal] = useState<'off' | 'left' | 'right'>('off');

  // High Voltage Battery & 12V Auxiliary
  const [soc, setSoc] = useState<number | null>(() => {
    const saved = localStorage.getItem('cando_last_soc');
    return saved ? parseFloat(saved) : null;
  });
  const [isCharging, setIsCharging] = useState(false);
  const [chargeRateKw, setChargeRateKw] = useState<number>(0);
  const [chargeType, setChargeType] = useState<'ac' | 'dc' | null>(null);
  const [remainingChargeMinAc, setRemainingChargeMinAc] = useState<number | null>(null);
  const [remainingChargeMinDc, setRemainingChargeMinDc] = useState<number | null>(null);
  const [remainingChargeMin120v, setRemainingChargeMin120v] = useState<number | null>(null);
  const [distanceToEmptyKm, setDistanceToEmptyKm] = useState<number | null>(() => {
    const saved = localStorage.getItem('cando_last_dte_km');
    if (!saved) return null;
    const parsed = parseFloat(saved);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 1500 ? parsed : null;
  });
  const [acCurrentLimit, setAcCurrentLimit] = useState<'100%' | '90%' | '60%' | null>(null);
  const [acChargeLimit, setAcChargeLimit] = useState<number | null>(null);
  const [dcChargeLimit, setDcChargeLimit] = useState<number | null>(null);
  const [batteryMinTempC, setBatteryMinTempC] = useState<number | null>(null);
  const [batteryMaxTempC, setBatteryMaxTempC] = useState<number | null>(null);
  const [aux12V, setAux12V] = useState<number | null>(() => {
    const saved = localStorage.getItem('cando_last_aux12v');
    return saved ? parseFloat(saved) : null;
  });

  // Deep BMS Telemetry (Safe UDS Engine)
  const [hvPowerKw, setHvPowerKw] = useState<number | null>(null);
  const [hvVoltage, setHvVoltage] = useState<number | null>(null);
  const [hvCurrent, setHvCurrent] = useState<number | null>(null);
  const [cellDeltaMv, setCellDeltaMv] = useState<number | null>(null);

  // Climate & Comfort
  const [hvacPower, setHvacPower] = useState<boolean | null>(null);
  const [cabinClimateOn, setCabinClimateOn] = useState<boolean | null>(null);
  const [autoModeLevel, setAutoModeLevel] = useState<CockpitAutoModeLevel | null>(null);
  const [blowerAuto, setBlowerAuto] = useState<boolean>(false);
  const [heatActive, setHeatActive] = useState<boolean | null>(null);
  const [acActive, setAcActive] = useState<boolean | null>(null);
  const [driverTemp, setDriverTemp] = useState<number | null>(null); // in F or C depending on tempUnit
  const [passengerTemp, setPassengerTemp] = useState<number | null>(null);
  const [fanSpeed, setFanSpeed] = useState<number | null>(null); // 0-8
  const [airflow, setAirflow] = useState<AirflowMode | null>(null);
  const [driverOnly, setDriverOnly] = useState<boolean | null>(null);
  const [recirc, setRecirc] = useState<boolean | null>(null);
  const [rearDefrost, setRearDefrost] = useState<boolean | null>(null);
  const [frontDefrost, setFrontDefrost] = useState<boolean | null>(null);
  const [smartVent, setSmartVent] = useState<boolean | null>(null);
  const [autoDefrost, setAutoDefrost] = useState<boolean | null>(null);
  const [afterBlow, setAfterBlow] = useState<boolean | null>(null);
  const [driverSeat, setDriverSeat] = useState<SeatLevel | null>(null);
  const [passengerSeat, setPassengerSeat] = useState<SeatLevel | null>(null);
  const [rearLeftSeat, setRearLeftSeat] = useState<SeatLevel | null>(null);
  const [rearRightSeat, setRearRightSeat] = useState<SeatLevel | null>(null);
  const [steeringWheelHeat, setSteeringWheelHeat] = useState<SteeringHeatLevel | null>(null);
  const [climateSync, setClimateSync] = useState<boolean | null>(null);

  // Optimistic command hold tracker + synchronous refs so rapid taps & periodic CAN frames never clash
  const optimisticHoldRef = useRef(new OptimisticHoldTracker());
  const syncHold = (key: string, expectedValue: string, ttlMs = 1800) => {
    optimisticHoldRef.current.setHold(key, expectedValue, ttlMs);
  };
  const acceptTelemetry = (key: string, incomingValue: string): boolean => {
    return optimisticHoldRef.current.shouldAccept(key, incomingValue);
  };

  const driverSeatRef = useRef<SeatLevel | null>(null);
  const passengerSeatRef = useRef<SeatLevel | null>(null);
  const rearLeftSeatRef = useRef<SeatLevel | null>(null);
  const rearRightSeatRef = useRef<SeatLevel | null>(null);
  const steeringWheelHeatRef = useRef<SteeringHeatLevel | null>(null);
  const lockedRef = useRef<boolean>(true);
  const trunkOpenRef = useRef<boolean>(false);
  const trunkClosingRef = useRef<boolean>(false);
  const trunkClosingProgressRef = useRef<boolean>(false);
  const trunkCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chargePortOpenRef = useRef<boolean>(false);
  const chargeCommandBusyRef = useRef<'start' | 'stop' | null>(null);
  const chargeCommandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const driverWindowRef = useRef<WindowPosition>('closed');
  const passengerWindowRef = useRef<WindowPosition>('closed');
  const rearLeftWindowRef = useRef<WindowPosition>('closed');
  const rearRightWindowRef = useRef<WindowPosition>('closed');
  const sunroofStateRef = useRef<SunroofState>('closed');
  const sunroofBlindStateRef = useRef<SunroofBlindState>('closed');
  const driverOnlyRef = useRef<boolean | null>(null);
  const heatActiveRef = useRef<boolean | null>(null);
  const acActiveRef = useRef<boolean | null>(null);
  const rearDefrostRef = useRef<boolean | null>(null);
  const frontDefrostRef = useRef<boolean | null>(null);
  const recircRef = useRef<boolean | null>(null);
  const fanSpeedRef = useRef<number | null>(null);
  const autoModeLevelRef = useRef<CockpitAutoModeLevel | null>(null);
  const smartVentRef = useRef<boolean | null>(null);
  const autoDefrostRef = useRef<boolean | null>(null);
  const afterBlowRef = useRef<boolean | null>(null);
  const climateSyncRef = useRef<boolean | null>(null);
  const hvacPowerRef = useRef<boolean | null>(null);
  const cabinClimateOnRef = useRef<boolean | null>(null);
  const driverTempRef = useRef<number | null>(null);
  const passengerTempRef = useRef<number | null>(null);
  const airflowRef = useRef<AirflowMode | null>(null);
  const acChargeLimitRef = useRef<number | null>(null);
  const dcChargeLimitRef = useRef<number | null>(null);

  // Remote Climate Tap-to-Configure / Hold-to-Quick-Start + Kia Startup Animation
  const [remoteClimateConfig, setRemoteClimateConfig] = useState<RemoteClimateSettings>(() =>
    loadRemoteClimateSettings()
  );
  const remoteClimateConfigRef = useRef<RemoteClimateSettings>(remoteClimateConfig);
  const [activeRemoteSession, setActiveRemoteSession] = useState<{
    settings: RemoteClimateSettings;
    startedAtMs: number;
  } | null>(null);
  const [sessionNowMs, setSessionNowMs] = useState<number>(() => Date.now());
  const [climateTab, setClimateTab] = useState<'comfort' | 'vents'>('comfort');

  // Windows & Sunroof Default Presets
  const [windowDefaultPreset, setWindowDefaultPreset] = useState<WindowPreset>(() =>
    loadWindowDefaultPreset()
  );
  const windowDefaultPresetRef = useRef<WindowPreset>(windowDefaultPreset);

  const [sunroofDefaultMode, setSunroofDefaultMode] = useState<SunroofOpenMode>(() =>
    loadSunroofDefaultMode()
  );
  const sunroofDefaultModeRef = useRef<SunroofOpenMode>(sunroofDefaultMode);

  const updateWindowDefaultPreset = (preset: WindowPreset) => {
    windowDefaultPresetRef.current = preset;
    setWindowDefaultPreset(preset);
    saveWindowDefaultPreset(preset);
  };

  const updateSunroofDefaultMode = (mode: SunroofOpenMode) => {
    sunroofDefaultModeRef.current = mode;
    setSunroofDefaultMode(mode);
    saveSunroofDefaultMode(mode);
  };

  const updateRemoteClimateConfig = (
    updater: RemoteClimateSettings | ((prev: RemoteClimateSettings) => RemoteClimateSettings)
  ) => {
    setRemoteClimateConfig(prev => {
      const nextRaw = typeof updater === 'function' ? updater(prev) : updater;
      const next = sanitizeRemoteClimateSettings(nextRaw);
      remoteClimateConfigRef.current = next;
      saveRemoteClimateSettings(next);
      return next;
    });
  };

  useEffect(() => {
    if (hvacPower === false) {
      setActiveRemoteSession(null);
    }
  }, [hvacPower]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (trunkCloseTimerRef.current) clearTimeout(trunkCloseTimerRef.current);
      if (chargeCommandTimerRef.current) clearTimeout(chargeCommandTimerRef.current);
      Object.values(commandTimersRef.current).forEach((t) => clearTimeout(t));
    };
  }, []);

  // Switching vehicles clears any liftgate close wait and learned close limit.
  useEffect(() => {
    if (trunkCloseTimerRef.current) {
      clearTimeout(trunkCloseTimerRef.current);
      trunkCloseTimerRef.current = null;
    }
    trunkClosingRef.current = false;
    trunkClosingProgressRef.current = false;
    setTrunkClosing(false);
    setTrunkCloseUnsupported(false);
  }, [activeVehicle?.id]);

  const startRemoteClimate = (overrideSettings?: RemoteClimateSettings) => {
    const avail = getEntityAvailability('remote_climate_tmu');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN + I-CAN', 'error');
      return;
    }
    const driveBlock = getDrivingBlockReason('remote_climate_tmu', 'start', drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }

    const remoteFeatOpts = {
      hasHeatedWheel: equippedFeatures.has('heated_wheel'),
      hasHeatedSeats: equippedFeatures.has('heated_seats'),
      hasVentilatedSeats: equippedFeatures.has('ventilated_seats'),
    };
    const cfg = sanitizeRemoteClimateSettings(
      overrideSettings ?? remoteClimateConfigRef.current,
      remoteFeatOpts
    );
    if (overrideSettings) {
      remoteClimateConfigRef.current = cfg;
      setRemoteClimateConfig(cfg);
      saveRemoteClimateSettings(cfg);
    }

    hvacPowerRef.current = true;
    setHvacPower(true);
    syncHold('remote_climate', 'true', 12500);
    setActiveRemoteSession({ settings: cfg, startedAtMs: Date.now() });
    setSessionNowMs(Date.now());

    const targetF = Math.round((cfg.tempC * 9) / 5 + 32);
    const displayT = tempUnit === 'C' ? cfg.tempC : targetF;
    if (driverTempRef.current === null) {
      driverTempRef.current = displayT;
      passengerTempRef.current = displayT;
      setDriverTemp(displayT);
      setPassengerTemp(displayT);
      driverTempFRef.current = targetF;
      passengerTempFRef.current = targetF;
    }
    if (fanSpeed === null) {
      setFanSpeed(3);
    }

    const summary = formatRemoteClimateSummary(cfg, tempUnit, remoteFeatOpts);
    dispatchCommand(
      'remote_climate_tmu',
      buildRemoteClimateStartPayload(cfg, remoteFeatOpts),
      `Remote Climate Started (${summary})`,
      0,
      'remote_climate'
    );
  };

  const stopRemoteClimate = () => {
    const avail = getEntityAvailability('remote_climate_tmu');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN + I-CAN', 'error');
      return;
    }

    hvacPowerRef.current = false;
    setHvacPower(false);
    syncHold('remote_climate', 'false', 12500);
    setActiveRemoteSession(null);

    dispatchCommand(
      'remote_climate_tmu',
      buildRemoteClimateStopPayload(),
      'Cabin Climate Turned OFF',
      0,
      'remote_climate'
    );
  };

  const executeRemoteClimateToggle = () => {
    if (hvacPowerRef.current === true) {
      stopRemoteClimate();
    } else {
      startRemoteClimate();
    }
  };

  const setCabinClimatePower = (on: boolean) => {
    cabinClimateOnRef.current = on;
    setCabinClimateOn(on);
    syncHold('climate_power', String(on));
    if (on) {
      autoModeLevelRef.current = 'low';
      setAutoModeLevel('low');
      setBlowerAuto(true);
      airflowRef.current = 'auto';
      setAirflow('auto');
      syncHold('climate_auto_mode', 'low');
      syncHold('climate_airflow_direction', 'auto');
      syncHold('climate_blower_speed_direct', 'auto');
    } else {
      fanSpeedRef.current = 0;
      setFanSpeed(0);
      setBlowerAuto(false);
      autoModeLevelRef.current = 'off';
      setAutoModeLevel('off');
      syncHold('climate_blower_speed_direct', '0');
      syncHold('climate_auto_mode', 'off');
    }
    dispatchCommand(
      'climate_power',
      on ? 'Climate On (Auto)' : 'Climate Off',
      on ? 'Cabin Climate On (Auto)' : 'Cabin Climate Turned Off'
    );
  };

  const cycleAutoMode = () => {
    const cur = autoModeLevelRef.current;
    const next: CockpitAutoModeLevel =
      cur === 'low' ? 'medium' : cur === 'medium' ? 'high' : 'low';
    autoModeLevelRef.current = next;
    setAutoModeLevel(next);
    setBlowerAuto(true);
    cabinClimateOnRef.current = true;
    setCabinClimateOn(true);
    airflowRef.current = 'auto';
    setAirflow('auto');
    syncHold('climate_auto_mode', next);
    syncHold('climate_power', 'true');
    syncHold('climate_airflow_direction', 'auto');
    syncHold('climate_blower_speed_direct', 'auto');
    const label = next === 'high' ? 'Auto High' : next === 'medium' ? 'Auto Medium' : 'Auto Low';
    dispatchCommand('climate_auto_mode', label, `Climate ${label}`);
  };

  const setDirectFanSpeed = (step: number) => {
    fanSpeedRef.current = step;
    setFanSpeed(step);
    setBlowerAuto(false);
    autoModeLevelRef.current = 'off';
    setAutoModeLevel('off');
    cabinClimateOnRef.current = true;
    setCabinClimateOn(true);
    syncHold('climate_blower_speed_direct', String(step));
    syncHold('climate_auto_mode', 'off');
    syncHold('climate_power', 'true');
    dispatchCommand(
      'climate_blower_speed_direct',
      step === 8 ? 'Speed 8 (Max)' : `Speed ${step}`,
      `Fan Speed: Level ${step}`
    );
  };

  const toggleRecirculation = () => {
    const next = !(recircRef.current === true);
    recircRef.current = next;
    setRecirc(next);
    syncHold('climate_recirc_on', String(next));
    dispatchCommand(
      'climate_recirc_on',
      next ? 'Recirculation On' : 'Recirculation Off',
      next ? 'Cabin Air Recirculation On' : 'Fresh Air Intake'
    );
  };

  const applyFrontWindowsPosition = (pos: WindowPosition) => {
    const avail = getEntityAvailability('front_windows');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN', 'error');
      return;
    }
    const label = resolveWindowCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('front_windows', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    driverWindowRef.current = pos;
    passengerWindowRef.current = pos;
    setDriverWindow(pos);
    setPassengerWindow(pos);
    syncHold('front_windows', pos, 4500);
    syncHold('driver_window', pos, 4500);
    syncHold('passenger_window', pos, 4500);
    const desc =
      pos === 'closed'
        ? 'Closing Both Front Windows'
        : `Front Windows: ${label}`;
    dispatchCommand('front_windows', label, desc, 0, 'front_windows');
  };

  const applyDriverWindowPosition = (pos: WindowPosition) => {
    const avail = getEntityAvailability('driver_window');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN', 'error');
      return;
    }
    const label = resolveWindowCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('driver_window', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    driverWindowRef.current = pos;
    setDriverWindow(pos);
    syncHold('driver_window', pos, 4500);
    dispatchCommand('driver_window', label, `Driver Window: ${label}`, 0, 'driver_window');
  };

  const applyPassengerWindowPosition = (pos: WindowPosition) => {
    const avail = getEntityAvailability('passenger_window');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN', 'error');
      return;
    }
    const label = resolveWindowCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('passenger_window', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    passengerWindowRef.current = pos;
    setPassengerWindow(pos);
    syncHold('passenger_window', pos, 4500);
    dispatchCommand('passenger_window', label, `Passenger Window: ${label}`, 0, 'passenger_window');
  };

  const applyAllWindowsPosition = (pos: WindowPosition) => {
    const avail = getEntityAvailability('all_windows');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires rear auto windows', 'error');
      return;
    }
    const label = resolveWindowCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('all_windows', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    driverWindowRef.current = pos;
    passengerWindowRef.current = pos;
    rearLeftWindowRef.current = pos;
    rearRightWindowRef.current = pos;
    setDriverWindow(pos);
    setPassengerWindow(pos);
    setRearLeftWindow(pos);
    setRearRightWindow(pos);
    syncHold('all_windows', pos, 4500);
    syncHold('front_windows', pos, 4500);
    syncHold('driver_window', pos, 4500);
    syncHold('passenger_window', pos, 4500);
    syncHold('rear_left_window', pos, 4500);
    syncHold('rear_right_window', pos, 4500);
    const desc =
      pos === 'closed'
        ? 'Closing All 4 Windows'
        : `All 4 Windows: ${label}`;
    dispatchCommand('all_windows', label, desc, 0, 'all_windows');
  };

  const applyRearLeftWindowPosition = (pos: WindowPosition) => {
    const avail = getEntityAvailability('rear_left_window');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires rear auto windows', 'error');
      return;
    }
    const label = resolveWindowCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('rear_left_window', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    rearLeftWindowRef.current = pos;
    setRearLeftWindow(pos);
    syncHold('rear_left_window', pos, 4500);
    dispatchCommand('rear_left_window', label, `Rear Left Window: ${label}`, 0, 'rear_left_window');
  };

  const applyRearRightWindowPosition = (pos: WindowPosition) => {
    const avail = getEntityAvailability('rear_right_window');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires rear auto windows', 'error');
      return;
    }
    const label = resolveWindowCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('rear_right_window', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    rearRightWindowRef.current = pos;
    setRearRightWindow(pos);
    syncHold('rear_right_window', pos, 4500);
    dispatchCommand('rear_right_window', label, `Rear Right Window: ${label}`, 0, 'rear_right_window');
  };

  const executeFrontWindowsToggle = () => {
    if (hasRearAutoWindows && allWindowsAvail.available) {
      const anyOpen = isAnyWindowOpen(
        driverWindowRef.current,
        passengerWindowRef.current,
        rearLeftWindowRef.current,
        rearRightWindowRef.current
      );
      applyAllWindowsPosition(anyOpen ? 'closed' : windowDefaultPresetRef.current);
      return;
    }
    const anyOpen = isAnyWindowOpen(driverWindowRef.current, passengerWindowRef.current);
    applyFrontWindowsPosition(anyOpen ? 'closed' : windowDefaultPresetRef.current);
  };

  const applySunroofPosition = (pos: 'closed' | SunroofOpenMode) => {
    const avail = getEntityAvailability('sunroof');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN', 'error');
      return;
    }
    const label = resolveSunroofCommandLabel(pos);
    const driveBlock = getDrivingBlockReason('sunroof', label, drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    sunroofStateRef.current = pos;
    setSunroofState(pos);
    syncHold('sunroof', pos, 4500);
    const desc = pos === 'closed' ? 'Closing Sunroof' : `Sunroof: ${label}`;
    dispatchCommand('sunroof', label, desc, 0, 'sunroof');
  };

  const applySunroofBlindPosition = (pos: 'closed' | 'open') => {
    const avail = getEntityAvailability('sunroof_blind');
    if (!avail.available) {
      triggerNotice(avail.dimmedReason || 'Requires M-CAN', 'error');
      return;
    }
    sunroofBlindStateRef.current = pos;
    setSunroofBlindState(pos);
    syncHold('sunroof_blind', pos, 4500);
    const label = resolveSunroofBlindCommandLabel(pos);
    dispatchCommand('sunroof_blind', label, `Sunroof Shade: ${label}`, 0, 'sunroof_blind');
  };

  const executeSunroofToggle = () => {
    const isOpen = sunroofStateRef.current !== 'closed';
    applySunroofPosition(isOpen ? 'closed' : sunroofDefaultModeRef.current);
  };

  // Ambient Mood Lighting
  const [ambientBrightness, setAmbientBrightnessState] = useState<number | null>(() => {
    if (externalAmbientBrightness !== undefined) return externalAmbientBrightness;
    try {
      const saved = localStorage.getItem('cando_ambient_brightness');
      if (saved !== null) return parseInt(saved, 10);
    } catch { }
    return 7;
  });
  const [ambientColor, setAmbientColorState] = useState<string | null>(() => {
    if (externalAmbientColor !== undefined && externalAmbientColor !== null) return externalAmbientColor;
    try {
      const saved = localStorage.getItem('cando_ambient_color');
      if (saved) return saved;
    } catch { }
    return 'Color 24: Deep Purple / Violet';
  });
  const [ambientPaletteExpanded, setAmbientPaletteExpanded] = useState<boolean>(false);
  const ambientColorRef = useRef<string | null>(ambientColor);
  ambientColorRef.current = ambientColor;
  const lastStaticAmbientColorRef = useRef<string>(
    ambientColor && !isAmbientDynamicEffect(ambientColor)
      ? ambientColor
      : 'Color 24: Deep Purple / Violet'
  );
  const ambientBrightnessRef = useRef<number | null>(ambientBrightness);
  const prevAmbientBrightnessRef = useRef<number>(
    ambientBrightness !== null && ambientBrightness > 0 ? ambientBrightness : 7
  );

  useEffect(() => {
    if (externalAmbientColor !== undefined && externalAmbientColor !== null && externalAmbientColor !== ambientColor) {
      if (!acceptTelemetry('ambient_light_colors', externalAmbientColor.trim().toLowerCase())) {
        return;
      }
      ambientColorRef.current = externalAmbientColor;
      if (!isAmbientDynamicEffect(externalAmbientColor)) {
        lastStaticAmbientColorRef.current = externalAmbientColor;
      }
      setAmbientColorState(externalAmbientColor);
    }
  }, [externalAmbientColor]);

  useEffect(() => {
    if (externalAmbientBrightness !== undefined && externalAmbientBrightness !== null && externalAmbientBrightness !== ambientBrightness) {
      if (!acceptTelemetry('ambient_light_brightness', String(externalAmbientBrightness))) {
        return;
      }
      ambientBrightnessRef.current = externalAmbientBrightness;
      if (externalAmbientBrightness > 0) {
        prevAmbientBrightnessRef.current = externalAmbientBrightness;
      }
      setAmbientBrightnessState(externalAmbientBrightness);
    }
  }, [externalAmbientBrightness]);

  const setAmbientColor = (nextColor: string | null) => {
    ambientColorRef.current = nextColor;
    if (nextColor && !isAmbientDynamicEffect(nextColor)) {
      lastStaticAmbientColorRef.current = nextColor;
    }
    setAmbientColorState(nextColor);
    if (nextColor) {
      try { localStorage.setItem('cando_ambient_color', nextColor); } catch { }
      onAmbientColorChange?.(nextColor);
    }
  };

  const setAmbientBrightness = (nextBrightness: number | null) => {
    ambientBrightnessRef.current = nextBrightness;
    if (nextBrightness !== null && nextBrightness > 0) {
      prevAmbientBrightnessRef.current = nextBrightness;
    }
    setAmbientBrightnessState(nextBrightness);
    if (nextBrightness !== null) {
      try { localStorage.setItem('cando_ambient_brightness', String(nextBrightness)); } catch { }
      onAmbientBrightnessChange?.(nextBrightness);
    }
  };

  // TPMS (PSI)
  const [tpms, setTpms] = useState<{
    fl: number | null;
    fr: number | null;
    rl: number | null;
    rr: number | null;
  }>({
    fl: null,
    fr: null,
    rl: null,
    rr: null
  });

  // UI / Overlay Sheets
  type CockpitOverlay = 'climate' | 'remote_climate' | 'charging' | 'ambient' | 'windows' | 'sunroof' | null;

  const [activeOverlay, setActiveOverlay] = useState<CockpitOverlay>(null);

  useEffect(() => {
    if (activeOverlay !== 'remote_climate' || hvacPower !== true || !activeRemoteSession) return;
    setSessionNowMs(Date.now());
    const id = setInterval(() => setSessionNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeOverlay, hvacPower, activeRemoteSession]);
  const [hasReceivedFrames, setHasReceivedFrames] = useState<boolean>(false);
  const [speedKph, setSpeedKph] = useState<number>(0);
  const speedSmootherRef = useRef<SpeedSmootherState | null>(null);
  const drivingContextRef = useRef<DrivingContext>({ gear: 'P', speedKph: 0, ignitionOn: false });
  drivingContextRef.current = { gear, speedKph, ignitionOn: powerStateOn || evSystemReady };
  const [connectedDevice, setConnectedDevice] = useState<boolean>(() => deviceWs.getConnected());
  const [remoteMqttStatus, setRemoteMqttStatus] = useState<RemoteMqttSnapshot>(() => remoteMqtt.getSnapshot());
  const [remoteMqttModalOpen, setRemoteMqttModalOpen] = useState<boolean>(false);
  const remoteMqttActive = remoteMqttStatus.brokerConnected;
  const externalTransportRef = useRef(externalTransport);
  externalTransportRef.current = externalTransport;
  const externalOffline = externalTransport !== undefined && !externalTransport.connected;
  const [offlineNowMs, setOfflineNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!externalOffline) return;
    setOfflineNowMs(Date.now());
    const id = setInterval(() => setOfflineNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [externalOffline]);
  const isLiveConnected = Boolean(externalTransport?.connected) || connectedDevice || remoteMqttActive;
  const [feedbackNotice, setFeedbackNotice] = useState<{ msg: string; type: 'success' | 'error' | 'info' } | null>(null);
  const appliedDemoRef = useRef<boolean>(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commandTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const activeVehicleRef = useRef(activeVehicle);
  activeVehicleRef.current = activeVehicle;
  const connectedDeviceRef = useRef(isLiveConnected);
  connectedDeviceRef.current = isLiveConnected;

  useEffect(() => {
    if (isRunningOnDevice()) {
      try {
        const currentHost = localStorage.getItem('cando_device_host');
        if (currentHost !== 'auto') {
          localStorage.setItem('cando_device_host', 'auto');
          deviceWs.reconnect();
        }
      } catch { }
    }
  }, []);

  // Dynamically resolve effective vehicle features: (trim.features ∪ overrides.add) \ overrides.remove
  const equippedFeatures = useMemo(
    () => resolveEffectiveVehicleFeatures(activeVehicle, featureOverrides),
    [activeVehicle, featureOverrides]
  );
  const hasRearAutoWindows = equippedFeatures.has('rear_auto_windows');

  const combinedWindowState = hasRearAutoWindows
    ? resolveCombinedWindowState(driverWindow, passengerWindow, rearLeftWindow, rearRightWindow)
    : resolveCombinedWindowState(driverWindow, passengerWindow);
  const anyWindowOpen = hasRearAutoWindows
    ? isAnyWindowOpen(driverWindow, passengerWindow, rearLeftWindow, rearRightWindow)
    : isAnyWindowOpen(driverWindow, passengerWindow);
  const isSunroofOpen = sunroofState !== 'closed';
  const trunkRemoteCloseSupported = supportsRemoteLiftgateClose(activeVehicle);
  const trunkRemoteCloseAllowed = trunkRemoteCloseSupported && !trunkCloseUnsupported;

  const openClosureLabels = [
    doors.frontLeft ? 'Driver Door' : null,
    doors.frontRight ? 'Pass. Door' : null,
    doors.rearLeft ? 'Rear Left Door' : null,
    doors.rearRight ? 'Rear Right Door' : null,
    hoodOpen ? 'Frunk' : null,
    trunkOpen ? 'Liftgate' : null,
    driverWindow !== 'closed' && passengerWindow !== 'closed'
      ? 'Front Windows'
      : driverWindow !== 'closed'
        ? 'Driver Window'
        : passengerWindow !== 'closed'
          ? 'Pass. Window'
          : null,
    hasRearAutoWindows
      ? rearLeftWindow !== 'closed' && rearRightWindow !== 'closed'
        ? 'Rear Windows'
        : rearLeftWindow !== 'closed'
          ? 'Rear Left Window'
          : rearRightWindow !== 'closed'
            ? 'Rear Right Window'
            : null
      : null,
    isSunroofOpen ? 'Sunroof' : null,
  ].filter(Boolean) as string[];

  const openClosureCount = openClosureLabels.length;
  const hasClosureAlert = openClosureCount > 0 || (chargePortOpen && !isCharging);
  const showRearChargingView = isCharging || chargePortOpen;

  const cycleLightsPreview = () => {
    runPreviewOrReadOnly('Headlight Signature', () => {
      const order: LightMode[] = ['auto', 'parking', 'low', 'high', 'off'];
      setLights(prev => {
        const next = order[(order.indexOf(prev) + 1) % order.length];
        const label =
          next === 'auto'
            ? 'Auto'
            : next === 'parking'
              ? 'DRL / Parking'
              : next === 'low'
                ? 'Low Beam'
                : next === 'high'
                  ? 'High Beam'
                  : 'Off';
        triggerNotice(`Lights Preview: ${label}`);
        return next;
      });
    });
  };

  // Sync optional Settings > Demo Telemetry preference cleanly without a dashboard button
  useEffect(() => {
    if (connectedDevice && hasReceivedFrames) return;
    if (demoTelemetryEnabled && !appliedDemoRef.current) {
      appliedDemoRef.current = true;
      setSoc(78);
      setDistanceToEmptyKm(380);
      setTripEfficiency({ value: 3.9, unit: 'mi/kWh' });
      setAccumulatedEfficiency({ value: 3.7, unit: 'mi/kWh' });
      setAmbientTempC(20);
      driverTempFRef.current = 72;
      passengerTempFRef.current = 72;
      setDriverTemp(fahrenheitToDisplayTemp(72, tempUnit));
      setPassengerTemp(fahrenheitToDisplayTemp(72, tempUnit));
      setClimateSync(true);
      setFanSpeed(3);
      setAirflow('auto');
      setBatteryMinTempC(21);
      setBatteryMaxTempC(24);
      setAux12V(12.9);
      setHvVoltage(742);
      setTpms({ fl: 38, fr: 38, rl: 38, rr: 38 });
      setAcChargeLimit(80);
      setDcChargeLimit(80);
    } else if (!demoTelemetryEnabled && appliedDemoRef.current) {
      appliedDemoRef.current = false;
      setSoc(null);
      setDistanceToEmptyKm(null);
      setTripEfficiency(null);
      setAccumulatedEfficiency(null);
      setAmbientTempC(null);
      setDriverTemp(null);
      setPassengerTemp(null);
      setFanSpeed(null);
      setBatteryMinTempC(null);
      setBatteryMaxTempC(null);
      setAux12V(null);
      setHvVoltage(null);
      setTpms({ fl: null, fr: null, rl: null, rr: null });
      setAcChargeLimit(null);
      setDcChargeLimit(null);
      setIsCharging(false);
      setChargeRateKw(0);
    }
  }, [demoTelemetryEnabled, connectedDevice, hasReceivedFrames, tempUnit]);

  // Calculated ambient temp display
  const displayAmbient = useMemo(() => {
    if (ambientTempC === null) return '--';
    if (tempUnit === 'F') {
      return `${Math.round(ambientTempC * 1.8 + 32)}°F`;
    }
    return `${ambientTempC.toFixed(1)}°C`;
  }, [ambientTempC, tempUnit]);

  const activeColorHex = useMemo(() => {
    return getAmbientColorHex(ambientColor);
  }, [ambientColor]);

  // Vehicle-reported driving range from ev_distance_to_empty (stored internally in km)
  const reportedRange = useMemo(() => {
    if (distanceToEmptyKm === null || distanceToEmptyKm <= 0) return null;
    if (unitSystem === 'metric') {
      return Math.round(distanceToEmptyKm);
    }
    return Math.round(distanceToEmptyKm * 0.621371);
  }, [distanceToEmptyKm, unitSystem]);

  // Evaluate 12V safety-gate & power-tier gating for UDS / Remote Climate
  const powerGate = useMemo(
    () => evaluatePowerGateStatus(systemStatus, min12vGateVoltage, aux12V, min12vGateEnabled),
    [systemStatus, min12vGateVoltage, aux12V, min12vGateEnabled]
  );

  // Resolve dynamic ambient light effects from active catalog definitions
  const ambientLightEffects = useMemo(() => {
    const list = (catalog?.commands || (catalog as any)?.features || []) as Command[];
    return list.find(c => c.id === 'ambient_light_colors')?.effects || AMBIENT_DYNAMIC_EFFECTS;
  }, [catalog]);

  // Temporary feedback toast
  const triggerNotice = (msg: string, type: 'success' | 'error' | 'info' = 'success') => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }
    setFeedbackNotice({ msg, type });
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setFeedbackNotice(null);
    }, type === 'error' ? 4000 : type === 'info' ? 1800 : 2800);
  };

  // Bench preview helper for telemetry-only cockpit items that have no CAN TX actuator
  const runPreviewOrReadOnly = (label: string, previewFn: () => void) => {
    if (connectedDevice || externalTransportRef.current?.connected) {
      triggerNotice(`${label}: Read-only data (no control command)`);
      return;
    }
    previewFn();
  };

  // Bench preview cycler for outdoor ambient temperature
  const cycleAmbientTempPreview = () => {
    runPreviewOrReadOnly('Outdoor Temperature', () => {
      const presets = [-5, 10, 21.5, 32];
      setAmbientTempC(prev => {
        if (prev === null) return presets[0];
        const nextIdx = (presets.findIndex(p => Math.round(p) === Math.round(prev)) + 1) % presets.length;
        const nextC = presets[nextIdx];
        const f = Math.round(nextC * 1.8 + 32);
        triggerNotice(`Outdoor Temp Preview: ${tempUnit === 'F' ? `${f}°F` : `${nextC}°C`}`);
        return nextC;
      });
    });
  };

  const setDirectAcLimit = (next: number) => {
    acChargeLimitRef.current = next;
    setAcChargeLimit(next);
    syncHold('ac_charging_limit', String(next));
    dispatchCommand('ac_charging_limit', `${next}%`, `AC Charge Limit: ${next}%`);
  };

  const setDirectDcLimit = (next: number) => {
    dcChargeLimitRef.current = next;
    setDcChargeLimit(next);
    syncHold('dc_charging_limit', String(next));
    dispatchCommand('dc_charging_limit', `${next}%`, `DC Fast Charge Limit: ${next}%`);
  };

  const setDirectAcCurrentLimit = (next: '100%' | '90%' | '60%') => {
    const labelMap: Record<'100%' | '90%' | '60%', string> = {
      '100%': 'Maximum (100% Full Rating)',
      '90%': 'Reduced (90% Current Draw)',
      '60%': 'Minimum (60% Current Draw)',
    };
    setAcCurrentLimit(next);
    syncHold('ac_charging_current_limit', next);
    dispatchCommand('ac_charging_current_limit', labelMap[next], `AC Current Limit: ${next}`);
  };

  const applyChargePortOpen = (next: boolean) => {
    const driveBlock = getDrivingBlockReason(
      'charge_port_door',
      next ? 'Opened / Open' : 'Closed / Shut',
      drivingContextRef.current
    );
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    chargePortOpenRef.current = next;
    setChargePortOpen(next);
    syncHold('charge_port_door', String(next));
    dispatchCommand(
      'charge_port_door',
      next ? 'Opened / Open' : 'Closed / Shut',
      next ? 'Charge Port Opened' : 'Charge Port Closed'
    );
  };

  const clearChargeCommandBusy = () => {
    if (chargeCommandTimerRef.current) {
      clearTimeout(chargeCommandTimerRef.current);
      chargeCommandTimerRef.current = null;
    }
    chargeCommandBusyRef.current = null;
    setChargeCommandBusy(null);
  };

  const applyRemoteChargeToggle = (stopping: boolean) => {
    if (chargeCommandBusyRef.current !== null) return;
    const nextBusy = stopping ? 'stop' : 'start';
    chargeCommandBusyRef.current = nextBusy;
    setChargeCommandBusy(nextBusy);
    if (chargeCommandTimerRef.current) clearTimeout(chargeCommandTimerRef.current);
    chargeCommandTimerRef.current = setTimeout(() => {
      chargeCommandTimerRef.current = null;
      chargeCommandBusyRef.current = null;
      setChargeCommandBusy(null);
    }, 20000);
    dispatchCommand(
      'remote_charging_tmu',
      stopping ? 'Stop Charging' : 'Start Charging',
      stopping ? 'Stopping Charging' : 'Starting Charging',
      0,
      undefined,
      clearChargeCommandBusy
    );
  };

  const handleToggleAmbientPower = () => {
    const isCurrentlyOff = ambientBrightnessRef.current === null || ambientBrightnessRef.current === 0;
    const nextLvl = isCurrentlyOff ? prevAmbientBrightnessRef.current : 0;
    if (nextLvl === 0 && isAmbientDynamicEffect(ambientColorRef.current)) {
      setAmbientColor(lastStaticAmbientColorRef.current);
    }
    setAmbientBrightness(nextLvl);
    syncHold('ambient_light_brightness', String(nextLvl));
    const cmdLabel = nextLvl === 0 ? 'Off' : nextLvl === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${nextLvl}`;
    dispatchCommand('ambient_light_brightness', cmdLabel, nextLvl === 0 ? 'Ambient Light Turned OFF' : `Ambient Light: Level ${nextLvl}`);
  };

  const cycleRearSeat = (isLeft: boolean) => {
    const current = isLeft ? rearLeftSeatRef.current : rearRightSeatRef.current;
    const cycle: SeatLevel[] = ['off', 'heat_low', 'heat_high'];
    const currentEffective = current || 'off';
    const nextIdx = (cycle.indexOf(currentEffective) + 1) % cycle.length;
    const next = cycle[nextIdx];
    const optionCmd = next === 'heat_high' ? 'High Heat' : next === 'heat_low' ? 'Low Heat' : 'Off';
    if (isLeft) {
      rearLeftSeatRef.current = next;
      setRearLeftSeat(next);
      syncHold('rear_left_seat_comfort', next);
      dispatchCommand('rear_left_seat_comfort', optionCmd, `Rear Left Seat: ${optionCmd}`);
    } else {
      rearRightSeatRef.current = next;
      setRearRightSeat(next);
      syncHold('rear_right_seat_comfort', next);
      dispatchCommand('rear_right_seat_comfort', optionCmd, `Rear Right Seat: ${optionCmd}`);
    }
  };

  // Resolve per-entity TX availability from catalog bus/MITM/feature metadata + active wiring topology
  const getEntityAvailability = (entityId: string): CommandAvailability => {
    const cmds = catalog?.commands || [];
    const aliasIds =
      entityId === 'remote_climate'
        ? ['remote_climate_tmu', 'remote_climate']
        : [entityId];
    const matchedCmd = cmds.find(c => aliasIds.includes(c.id));
    const base = getCommandAvailability(matchedCmd, canTopology, mitmBridgeEnabled, equippedFeatures, relayReady);
    const ext = externalTransportRef.current;
    if (ext && !ext.connected && base.available) {
      return { ...base, available: false, dimmedReason: OFFLINE_COMMAND_REASON };
    }
    return base;
  };

  const doorLocksAvail = useMemo(() => getEntityAvailability('door_locks'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const remoteClimateAvail = useMemo(() => getEntityAvailability('remote_climate_tmu'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const trunkAvail = useMemo(() => getEntityAvailability('trunk'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const chargePortAvail = useMemo(() => getEntityAvailability('charge_port_door'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const remoteChargingAvail = useMemo(() => getEntityAvailability('remote_charging_tmu'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const frontWindowsAvail = useMemo(() => getEntityAvailability('front_windows'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const driverWindowAvail = useMemo(() => getEntityAvailability('driver_window'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const passengerWindowAvail = useMemo(() => getEntityAvailability('passenger_window'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const allWindowsAvail = useMemo(() => getEntityAvailability('all_windows'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const rearLeftWindowAvail = useMemo(() => getEntityAvailability('rear_left_window'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const rearRightWindowAvail = useMemo(() => getEntityAvailability('rear_right_window'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const sunroofAvail = useMemo(() => getEntityAvailability('sunroof'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const sunroofBlindAvail = useMemo(() => getEntityAvailability('sunroof_blind'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const driverTempAvail = useMemo(() => getEntityAvailability('climate_driver_temp'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const acChargeAvail = useMemo(() => getEntityAvailability('ac_charging_limit'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const dcChargeAvail = useMemo(() => getEntityAvailability('dc_charging_limit'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);
  const acCurrentLimitAvail = useMemo(() => getEntityAvailability('ac_charging_current_limit'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline, relayReady]);

  const dockVisibility = useMemo(
    () =>
      computeQuickDockVisibility({
        ignitionOn: powerStateOn || evSystemReady,
        gear,
        hasSunroof: equippedFeatures.has('sunroof'),
        // Unknown wiring (no topology passed) keeps Remote Climate visible.
        hasICanWiring: canTopology ? isBusConnected('i_can', canTopology) : undefined,
      }),
    [powerStateOn, evSystemReady, gear, equippedFeatures, canTopology]
  );

  const chargePortActionMode = resolveChargePortAction({
    pluggedIn: chargeCablePlugged,
    charging: isCharging,
    remoteChargeAvailable: remoteChargingAvail.available,
  });
  const chargePortActionAvail =
    chargePortActionMode === 'door' ? chargePortAvail : remoteChargingAvail;
  const chargePortBusy = chargePortActionMode !== 'door' && chargeCommandBusy !== null;
  const chargePortActionDisabled = !chargePortActionAvail.available || chargePortBusy;

  useEffect(() => {
    if (!dockVisibility.showRemoteClimate && activeOverlay === 'remote_climate') {
      setActiveOverlay(null);
    } else if (!dockVisibility.showSunroof && activeOverlay === 'sunroof') {
      setActiveOverlay(null);
    }
  }, [dockVisibility.showRemoteClimate, dockVisibility.showSunroof, activeOverlay]);

  useEffect(() => {
    if (chargeCommandBusy === 'start' && isCharging) {
      clearChargeCommandBusy();
    } else if (chargeCommandBusy === 'stop' && !isCharging) {
      clearChargeCommandBusy();
    }
  }, [chargeCommandBusy, isCharging]);

  useEffect(() => {
    if (chargePortActionMode === 'door' && chargeCommandBusy) {
      clearChargeCommandBusy();
    }
  }, [chargePortActionMode, chargeCommandBusy]);

  const activeRemainingChargeMin = useMemo(() => {
    if (!isCharging) return null;
    if (chargeType === 'dc') {
      return remainingChargeMinDc && remainingChargeMinDc > 0 ? remainingChargeMinDc : null;
    }
    if (chargeType === 'ac') {
      if (remainingChargeMinAc && remainingChargeMinAc > 0) return remainingChargeMinAc;
      if (chargeRateKw > 0 && chargeRateKw <= 2.0 && remainingChargeMin120v && remainingChargeMin120v > 0) {
        return remainingChargeMin120v;
      }
      return null;
    }
    if (remainingChargeMinAc && remainingChargeMinAc > 0) return remainingChargeMinAc;
    if (remainingChargeMinDc && remainingChargeMinDc > 0) return remainingChargeMinDc;
    if (remainingChargeMin120v && remainingChargeMin120v > 0) return remainingChargeMin120v;
    return null;
  }, [isCharging, chargeType, chargeRateKw, remainingChargeMinAc, remainingChargeMinDc, remainingChargeMin120v]);

  const formatChargeDuration = (mins: number): string => {
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    if (h <= 0) return `${m}m`;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  };

  const formatChargeEta = (mins: number): string => {
    const done = new Date(Date.now() + mins * 60_000);
    return done.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };

  const formattedDte = useMemo(() => {
    if (reportedRange === null) return null;
    return `${reportedRange} ${unitSystem === 'metric' ? 'km' : 'mi'}`;
  }, [reportedRange, unitSystem]);
  const ambientBrightnessAvail = useMemo(() => getEntityAvailability('ambient_light_brightness'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline]);
  const ambientColorAvail = useMemo(() => getEntityAvailability('ambient_light_colors'), [catalog, canTopology, mitmBridgeEnabled, equippedFeatures, externalOffline]);

  const renderAvailabilityPill = (avail: CommandAvailability, compact = false) => {
    if (!avail.available && avail.dimmedReason) {
      const pillReason = avail.dimmedReason === OFFLINE_COMMAND_REASON ? 'Offline' : avail.dimmedReason;
      const pillClasses = `inline-flex items-center gap-1 rounded-full border font-semibold transition ${
        compact ? 'px-1.5 py-0.5 text-[11px] leading-tight' : 'px-2 py-0.5 text-[11px]'
      } bg-warning-soft/70 text-warning-soft-foreground border-warning/45 ${
        onNavigateToSettings ? 'hover:bg-warning-soft cursor-pointer' : ''
      }`;
      if (onNavigateToSettings) {
        return (
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              setActiveOverlay(null);
              onNavigateToSettings();
            }}
            className={pillClasses}
            title={`${avail.dimmedReason} — click to configure CAN bus wiring`}
          >
            <AlertTriangle className="w-2.5 h-2.5 shrink-0 text-warning" />
            <span className="truncate max-w-[160px]">{pillReason}</span>
          </button>
        );
      }
      return (
        <span className={pillClasses} title={avail.dimmedReason}>
          <AlertTriangle className="w-2.5 h-2.5 shrink-0 text-warning" />
          <span className="truncate max-w-[160px]">{pillReason}</span>
        </span>
      );
    }

    if (avail.available && avail.warningBadge) {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-full border font-medium bg-warning-soft/50 text-warning-soft-foreground border-warning/35 ${
            compact ? 'px-1.5 py-0.5 text-[11px] leading-tight' : 'px-2 py-0.5 text-[11px]'
          }`}
          title={avail.warningBadge}
        >
          <span className="truncate max-w-[140px]">{avail.warningBadge}</span>
        </span>
      );
    }

    return null;
  };

  // Hardware command dispatcher with per-entity debouncing (prevents slider/rapid-click HTTP flooding)
  const dispatchCommand = (
    entity: string,
    cmd: string,
    fallbackDesc: string,
    debounceMs = 150,
    holdKey?: string,
    onFailed?: () => void
  ) => {
    const activeHoldKey = holdKey || entity;

    // Driving-safe mode: block opening the tailgate or charge port while moving.
    const driveBlock = getDrivingBlockReason(entity, cmd, drivingContextRef.current);
    if (driveBlock) {
      optimisticHoldRef.current.clearHold(activeHoldKey);
      onFailed?.();
      triggerNotice(driveBlock, 'error');
      return;
    }

    if (externalOffline) {
      optimisticHoldRef.current.clearHold(activeHoldKey);
      onFailed?.();
      triggerNotice(OFFLINE_COMMAND_REASON, 'error');
      return;
    }

    const avail = getEntityAvailability(entity);
    if (!avail.available) {
      onFailed?.();
      triggerNotice(avail.dimmedReason || 'A needed CAN bus is not connected', 'error');
      return;
    }

    const requestPayload = resolveDashboardCommandRequest(
      entity,
      cmd,
      catalogRef.current,
      activeVehicleRef.current
    );
    optimisticHoldRef.current.extendHold(activeHoldKey, 1800);

    if (!connectedDeviceRef.current) {
      triggerNotice(fallbackDesc, 'success');
    }

    if (commandTimersRef.current[entity]) {
      clearTimeout(commandTimersRef.current[entity]);
      delete commandTimersRef.current[entity];
    }
    const send = async () => {
      delete commandTimersRef.current[entity];
      optimisticHoldRef.current.extendHold(activeHoldKey, 1800);

      const ext = externalTransportRef.current;
      if (ext && !ext.connected) {
        optimisticHoldRef.current.clearHold(activeHoldKey);
        onFailed?.();
        triggerNotice(OFFLINE_COMMAND_REASON, 'error');
        return;
      }
      if (ext?.connected) {
        triggerNotice(`${fallbackDesc} · Sending…`, 'info');
        try {
          const result = await ext.sendCommand(requestPayload.entity, requestPayload.command, fallbackDesc);
          const ok = typeof result === 'boolean' ? result : result.ok;
          if (!ok) {
            optimisticHoldRef.current.clearHold(activeHoldKey);
            onFailed?.();
            triggerNotice(`Command failed: ${fallbackDesc}`, 'error');
            return;
          }
          const confirmation = typeof result === 'boolean' ? undefined : result.confirmation;
          if (confirmation) {
            let confirmationState: CommandConfirmationState = 'unconfirmed';
            try {
              confirmationState = await confirmation;
            } catch {
              confirmationState = 'unconfirmed';
            }
            if (confirmationState === 'confirmed') {
              triggerNotice(`${fallbackDesc} · Confirmed`, 'success');
            } else {
              optimisticHoldRef.current.clearHold(activeHoldKey);
              onFailed?.();
              triggerNotice(`${fallbackDesc} · Sent · No response from car`, 'error');
            }
            return;
          }
          triggerNotice(`${fallbackDesc} · Sent`, 'success');
        } catch (err: any) {
          optimisticHoldRef.current.clearHold(activeHoldKey);
          onFailed?.();
          const lbl = ext.label || 'Bluetooth';
          triggerNotice(`${lbl} failed (${err?.message || 'error'}): ${fallbackDesc}`, 'error');
        }
        return;
      }

      if (!deviceWs.getConnected() && remoteMqtt.isBrokerConnected()) {
        try {
          await remoteMqtt.publishEntityCommand(requestPayload.entity, requestPayload.command);
          triggerNotice(`${fallbackDesc} (via remote access)`, 'success');
        } catch (err: any) {
          optimisticHoldRef.current.clearHold(activeHoldKey);
          onFailed?.();
          triggerNotice(`Remote access failed (${err?.message || 'error'}): ${fallbackDesc}`, 'error');
        }
        return;
      }

      try {
        const baseUrl = resolveDeviceBaseUrl(localStorage.getItem('cando_device_host'));
        const res = await fetch(`${baseUrl}/api/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestPayload)
        });
        if (!res.ok) {
          optimisticHoldRef.current.clearHold(activeHoldKey);
          onFailed?.();
          let errDetail = `HTTP ${res.status}`;
          try {
            const txt = await res.text();
            if (txt && txt.length < 120) errDetail = txt;
          } catch { }
          triggerNotice(`Command failed (${errDetail}): ${fallbackDesc}`, 'error');
          return;
        }
        triggerNotice(fallbackDesc, 'success');
      } catch {
        optimisticHoldRef.current.clearHold(activeHoldKey);
        onFailed?.();
        if (connectedDeviceRef.current) {
          triggerNotice(`Device unreachable: ${fallbackDesc}`, 'error');
        }
      }
    };
    if (debounceMs > 0) {
      commandTimersRef.current[entity] = setTimeout(send, debounceMs);
    } else {
      send();
    }
  };

  const clearTrunkCloseWait = () => {
    if (trunkCloseTimerRef.current) {
      clearTimeout(trunkCloseTimerRef.current);
      trunkCloseTimerRef.current = null;
    }
    trunkClosingRef.current = false;
    trunkClosingProgressRef.current = false;
    setTrunkClosing(false);
  };

  const armTrunkCloseTimeout = (waitMs: number) => {
    if (trunkCloseTimerRef.current) clearTimeout(trunkCloseTimerRef.current);
    trunkCloseTimerRef.current = setTimeout(() => {
      trunkCloseTimerRef.current = null;
      if (!trunkClosingRef.current) return;
      const stillOpen = trunkOpenRef.current;
      const sawProgress = trunkClosingProgressRef.current;
      clearTrunkCloseWait();
      if (!stillOpen) return;
      if (!sawProgress) {
        // The car never reported Closing/Latching/Closed, so it ignored the close command.
        setTrunkCloseUnsupported(true);
      }
      triggerNotice('Close the liftgate by hand to allow auto lock');
    }, waitMs);
  };

  // Parser for high-level catalog entity states (broadcast via WebSocket or fetched via /api/states)
  const handleIncomingEntityState = (entity: string, stateStr: string) => {
    const trimmed = stateStr.trim();
    const normState = trimmed.toLowerCase();
    if (!trimmed || normState === 'unknown' || trimmed === '--') {
      return;
    }
    if (!hasReceivedFrames) {
      setHasReceivedFrames(true);
    }
    if (entity === 'doors_status') {
      if (normState.includes('all doors closed')) {
        setDoors({ frontLeft: false, frontRight: false, rearLeft: false, rearRight: false });
      } else if (normState.includes('all doors opened')) {
        setDoors({ frontLeft: true, frontRight: true, rearLeft: true, rearRight: true });
      } else {
        if (normState.includes('driver door opened')) setDoors(d => ({ ...d, frontLeft: true }));
        else if (normState.includes('driver door closed')) setDoors(d => ({ ...d, frontLeft: false }));
        if (normState.includes('passenger door opened')) setDoors(d => ({ ...d, frontRight: true }));
        else if (normState.includes('passenger door closed')) setDoors(d => ({ ...d, frontRight: false }));
        if (normState.includes('rear left door opened')) setDoors(d => ({ ...d, rearLeft: true }));
        else if (normState.includes('rear left door closed')) setDoors(d => ({ ...d, rearLeft: false }));
        if (normState.includes('rear right door opened')) setDoors(d => ({ ...d, rearRight: true }));
        else if (normState.includes('rear right door closed')) setDoors(d => ({ ...d, rearRight: false }));
      }
    } else if (entity === 'door_locks') {
      if (normState.includes('unlock') || normState.includes('lock')) {
        const nextLocked = normState.includes('lock') && !normState.includes('unlock');
        if (acceptTelemetry('door_locks', String(nextLocked))) {
          lockedRef.current = nextLocked;
          setLocked(nextLocked);
        }
      }
    } else if (entity === 'trunk' || entity === 'telematics_remote_tailgate' || entity === 'ptgm_tailgate_status') {
      const liftgateStatus = decodeLiftgateStatus(trimmed);
      if (liftgateStatus === 'closed') {
        clearTrunkCloseWait();
        if (acceptTelemetry('trunk', 'false')) {
          trunkOpenRef.current = false;
          setTrunkOpen(false);
        }
      } else if (liftgateStatus === 'closing' || liftgateStatus === 'latching') {
        // Still open until the car reports Closed / Shut.
        trunkOpenRef.current = true;
        setTrunkOpen(true);
        if (trunkClosingRef.current && !trunkClosingProgressRef.current) {
          trunkClosingProgressRef.current = true;
          armTrunkCloseTimeout(LIFTGATE_CLOSE_FINISH_MS);
        }
      } else if (liftgateStatus === 'open' || liftgateStatus === 'opening') {
        if (!trunkClosingRef.current && acceptTelemetry('trunk', 'true')) {
          trunkOpenRef.current = true;
          setTrunkOpen(true);
        }
      }
    } else if (entity === 'hood') {
      if (normState.includes('open') || normState.includes('close')) {
        setHoodOpen(normState.includes('open') && !normState.includes('close'));
      }
    } else if (entity === 'charge_port_door' || entity === 'charge_port') {
      if (normState.includes('open') || normState.includes('close')) {
        const nextOpen = normState.includes('open') && !normState.includes('close');
        if (acceptTelemetry('charge_port_door', String(nextOpen))) {
          chargePortOpenRef.current = nextOpen;
          setChargePortOpen(nextOpen);
        }
      }
    } else if (entity === 'power_state') {
      const nextOn = decodeIgnitionEntityState(entity, stateStr);
      if (nextOn !== null) {
        setPowerStateOn(nextOn);
      }
    } else if (entity === 'ev_system_ready' || entity === 'car_ready_state') {
      const nextReady = decodeIgnitionEntityState(entity, stateStr);
      if (nextReady !== null) {
        setEvSystemReady(nextReady);
      }
    } else if (entity === 'front_windows') {
      const nextPos = decodeWindowPositionState(stateStr);
      if (nextPos && acceptTelemetry('front_windows', nextPos)) {
        driverWindowRef.current = nextPos;
        passengerWindowRef.current = nextPos;
        setDriverWindow(nextPos);
        setPassengerWindow(nextPos);
      }
    } else if (entity === 'driver_window') {
      const nextPos = decodeWindowPositionState(stateStr);
      if (nextPos && acceptTelemetry('driver_window', nextPos)) {
        driverWindowRef.current = nextPos;
        setDriverWindow(nextPos);
      }
    } else if (entity === 'passenger_window') {
      const nextPos = decodeWindowPositionState(stateStr);
      if (nextPos && acceptTelemetry('passenger_window', nextPos)) {
        passengerWindowRef.current = nextPos;
        setPassengerWindow(nextPos);
      }
    } else if (entity === 'all_windows') {
      const nextPos = decodeWindowPositionState(stateStr);
      if (nextPos && acceptTelemetry('all_windows', nextPos)) {
        driverWindowRef.current = nextPos;
        passengerWindowRef.current = nextPos;
        rearLeftWindowRef.current = nextPos;
        rearRightWindowRef.current = nextPos;
        setDriverWindow(nextPos);
        setPassengerWindow(nextPos);
        setRearLeftWindow(nextPos);
        setRearRightWindow(nextPos);
      }
    } else if (entity === 'rear_left_window') {
      const nextPos = decodeWindowPositionState(stateStr);
      if (nextPos && acceptTelemetry('rear_left_window', nextPos)) {
        rearLeftWindowRef.current = nextPos;
        setRearLeftWindow(nextPos);
      }
    } else if (entity === 'rear_right_window') {
      const nextPos = decodeWindowPositionState(stateStr);
      if (nextPos && acceptTelemetry('rear_right_window', nextPos)) {
        rearRightWindowRef.current = nextPos;
        setRearRightWindow(nextPos);
      }
    } else if (entity === 'sunroof') {
      const nextSr = decodeSunroofState(stateStr);
      if (nextSr && acceptTelemetry('sunroof', nextSr)) {
        sunroofStateRef.current = nextSr;
        setSunroofState(nextSr);
      }
    } else if (entity === 'sunroof_blind') {
      const nextBlind = decodeSunroofBlindState(stateStr);
      if (nextBlind && acceptTelemetry('sunroof_blind', nextBlind)) {
        sunroofBlindStateRef.current = nextBlind;
        setSunroofBlindState(nextBlind);
      }
    } else if (entity === 'vehicle_gear_state' || entity === 'gear_shifter_dial' || entity === 'selected_gear') {
      if (normState.includes('park') || normState === 'p' || normState.includes('(p)')) setGear('P');
      else if (normState.includes('reverse') || normState === 'r' || normState.includes('(r)')) setGear('R');
      else if (normState.includes('neutral') || normState === 'n' || normState.includes('(n)')) setGear('N');
      else if (normState.includes('drive') || normState === 'd' || normState.includes('(d)')) setGear('D');
    } else if (entity === 'ev_charge_cable_connected') {
      setChargeCablePlugged(parsePluggedInEntityState(stateStr));
    } else if (entity === 'cond_charging') {
      const charging = parseChargingEntityState(stateStr);
      setIsCharging(charging);
      if (!charging) {
        setChargeRateKw(0);
        setChargeType(null);
      }
    } else if (entity === 'ev_charge_type_active') {
      if (normState.includes('dc') || normState.includes('fast') || normState.includes('ccs')) {
        setChargeType('dc');
      } else if (normState.includes('ac') || normState.includes('level')) {
        setChargeType('ac');
      } else if (normState.includes('not charging') || normState.includes('disconnected') || normState === 'inactive') {
        setChargeType(null);
      }
    } else if (entity === 'remaining_charge_time_ac') {
      const match = stateStr.match(/(\d+)/);
      if (match) {
        const mins = parseInt(match[1], 10);
        setRemainingChargeMinAc(mins > 0 && mins < 65535 ? mins : null);
      }
    } else if (entity === 'remaining_charge_time_dc') {
      const match = stateStr.match(/(\d+)/);
      if (match) {
        const mins = parseInt(match[1], 10);
        setRemainingChargeMinDc(mins > 0 && mins < 65535 ? mins : null);
      }
    } else if (entity === 'remaining_charge_time_120v') {
      const match = stateStr.match(/(\d+)/);
      if (match) {
        const mins = parseInt(match[1], 10);
        setRemainingChargeMin120v(mins > 0 && mins < 65535 ? mins : null);
      }
    } else if (entity === 'ev_distance_to_empty') {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) {
        const val = parseFloat(match[1]);
        if (val > 0 && val <= 1500) {
          const km = !normState.includes('km') && /\bmi\b/.test(normState) ? val / 0.621371 : val;
          setDistanceToEmptyKm(km);
          try { localStorage.setItem('cando_last_dte_km', String(km)); } catch { }
        }
      }
    } else if (entity === 'ac_charging_current_limit') {
      let nextCurr: '100%' | '90%' | '60%' | null = null;
      if (normState.includes('100') || normState.includes('maximum')) nextCurr = '100%';
      else if (normState.includes('90') || normState.includes('reduced')) nextCurr = '90%';
      else if (normState.includes('60') || normState.includes('minimum')) nextCurr = '60%';
      if (nextCurr && acceptTelemetry('ac_charging_current_limit', nextCurr)) {
        setAcCurrentLimit(nextCurr);
      }
    } else if (entity === 'ev_charging_power') {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) {
        const kw = parseFloat(match[1]);
        if (kw >= 0 && kw <= 400) setChargeRateKw(kw);
      }
    } else if (entity === 'ac_charging_limit') {
      const match = stateStr.match(/(\d+)/);
      if (match) {
        const val = parseInt(match[1], 10);
        if (acceptTelemetry('ac_charging_limit', String(val))) {
          acChargeLimitRef.current = val;
          setAcChargeLimit(val);
        }
      }
    } else if (entity === 'dc_charging_limit') {
      const match = stateStr.match(/(\d+)/);
      if (match) {
        const val = parseInt(match[1], 10);
        if (acceptTelemetry('dc_charging_limit', String(val))) {
          dcChargeLimitRef.current = val;
          setDcChargeLimit(val);
        }
      }
    } else if (entity === 'drivers_seat_comfort') {
      const lvl = decodeSeatLevel(stateStr);
      if (acceptTelemetry('drivers_seat_comfort', lvl)) {
        driverSeatRef.current = lvl;
        setDriverSeat(lvl);
      }
    } else if (entity === 'passengers_seat_comfort') {
      const lvl = decodeSeatLevel(stateStr);
      if (acceptTelemetry('passengers_seat_comfort', lvl)) {
        passengerSeatRef.current = lvl;
        setPassengerSeat(lvl);
      }
    } else if (entity === 'rear_seats_comfort' || entity === 'rear_left_seat_comfort' || entity === 'rear_right_seat_comfort') {
      const rearUpdate = decodeRearSeatEntityUpdate(entity, stateStr);
      if (rearUpdate.left !== undefined && acceptTelemetry('rear_left_seat_comfort', rearUpdate.left)) {
        rearLeftSeatRef.current = rearUpdate.left;
        setRearLeftSeat(rearUpdate.left);
      }
      if (rearUpdate.right !== undefined && acceptTelemetry('rear_right_seat_comfort', rearUpdate.right)) {
        rearRightSeatRef.current = rearUpdate.right;
        setRearRightSeat(rearUpdate.right);
      }
    } else if (entity === 'climate_driver_temp') {
      const tempF = parseSingleCabinTempToF(stateStr);
      if (tempF !== null && acceptTelemetry('climate_driver_temp', String(tempF))) {
        driverTempFRef.current = tempF;
        const disp = fahrenheitToDisplayTemp(tempF, tempUnit);
        driverTempRef.current = disp;
        setDriverTemp(disp);
      }
    } else if (entity === 'climate_passenger_temp') {
      const tempF = parseSingleCabinTempToF(stateStr);
      if (tempF !== null && acceptTelemetry('climate_passenger_temp', String(tempF))) {
        passengerTempFRef.current = tempF;
        const disp = fahrenheitToDisplayTemp(tempF, tempUnit);
        passengerTempRef.current = disp;
        setPassengerTemp(disp);
      }
    } else if (entity === 'heated_steering_wheel_toggle' || entity === 'heated_wheel_btn') {
      const lvl: SteeringHeatLevel = parseBooleanEntityState(stateStr) ? 'on' : 'off';
      if (acceptTelemetry('heated_steering_wheel_toggle', lvl)) {
        steeringWheelHeatRef.current = lvl;
        setSteeringWheelHeat(lvl);
      }
    } else if (entity === 'hazard_lights') {
      setHazards(parseBooleanEntityState(stateStr));
    } else if (entity === 'turn_signal_left') {
      if (parseBooleanEntityState(stateStr)) setTurnSignal('left');
      else setTurnSignal(prev => prev === 'left' ? 'off' : prev);
    } else if (entity === 'turn_signal_right') {
      if (parseBooleanEntityState(stateStr)) setTurnSignal('right');
      else setTurnSignal(prev => prev === 'right' ? 'off' : prev);
    } else if (entity === 'headlight_mode' || entity === 'lights') {
      if (normState.includes('off')) setLights('off');
      else if (normState.includes('parking') || normState.includes('park')) setLights('parking');
      else if (normState.includes('high')) setLights('high');
      else if (normState.includes('low')) setLights('low');
      else if (normState.includes('auto')) setLights('auto');
    } else if (entity === 'turn_signal') {
      if (normState.includes('left')) setTurnSignal('left');
      else if (normState.includes('right')) setTurnSignal('right');
      else setTurnSignal('off');
    } else if (entity === 'climate_rear_defrost' || entity === 'climate_rear_defog') {
      const nextDef = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_rear_defrost', String(nextDef))) {
        rearDefrostRef.current = nextDef;
        setRearDefrost(nextDef);
      }
    } else if (entity === 'climate_front_defrost' || entity === 'front_defrost') {
      const nextFrontDef = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_front_defrost', String(nextFrontDef))) {
        frontDefrostRef.current = nextFrontDef;
        setFrontDefrost(nextFrontDef);
      }
    } else if (
      entity === 'climate_blower_fan_status' ||
      entity === 'climate_blower_speed_direct' ||
      entity === 'climate_fan_speed_level' ||
      entity === 'fan_speed'
    ) {
      const decodedFan = decodeFanSpeedEntityState(stateStr);
      if (decodedFan) {
        const holdVal = decodedFan.isAuto ? 'auto' : String(decodedFan.speed ?? '');
        if (acceptTelemetry('climate_blower_speed_direct', holdVal)) {
          setBlowerAuto(decodedFan.isAuto);
          if (decodedFan.speed !== null) {
            fanSpeedRef.current = decodedFan.speed;
            setFanSpeed(decodedFan.speed);
          }
        }
      }
    } else if (entity === 'climate_auto_mode') {
      const lvl = decodeAutoModeLevel(stateStr);
      if (lvl !== null && acceptTelemetry('climate_auto_mode', lvl)) {
        autoModeLevelRef.current = lvl;
        setAutoModeLevel(lvl);
        if (lvl !== 'off') {
          setBlowerAuto(true);
        }
      }
    } else if (entity === 'climate_airflow_direction' || entity === 'airflow_direction') {
      const decodedAf = decodeAirflowEntityState(stateStr);
      if (decodedAf && acceptTelemetry('climate_airflow_direction', decodedAf)) {
        airflowRef.current = decodedAf;
        setAirflow(decodedAf);
      }
    } else if (entity === 'climate_driver_only_toggle' || entity === 'driver_only') {
      const isDo = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_driver_only_toggle', String(isDo))) {
        driverOnlyRef.current = isDo;
        setDriverOnly(isDo);
      }
    } else if (entity === 'climate_heat_toggle' || entity === 'heat_toggle' || entity === 'cabin_heat') {
      const isHeat = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_heat_toggle', String(isHeat))) {
        heatActiveRef.current = isHeat;
        setHeatActive(isHeat);
      }
    } else if (entity === 'climate_ac_toggle' || entity === 'ac_toggle' || entity === 'cabin_ac') {
      const isAc = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_ac_toggle', String(isAc))) {
        acActiveRef.current = isAc;
        setAcActive(isAc);
      }
    } else if (entity === 'climate_recirc_on') {
      const nextRecirc = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_recirc_on', String(nextRecirc))) {
        recircRef.current = nextRecirc;
        setRecirc(nextRecirc);
      }
    } else if (entity === 'climate_smart_ventilation') {
      const nextSmart = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_smart_ventilation', String(nextSmart))) {
        smartVentRef.current = nextSmart;
        setSmartVent(nextSmart);
      }
    } else if (entity === 'climate_auto_defrost') {
      const nextAutoDef = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_auto_defrost', String(nextAutoDef))) {
        autoDefrostRef.current = nextAutoDef;
        setAutoDefrost(nextAutoDef);
      }
    } else if (entity === 'climate_after_blow') {
      const nextAfterBlow = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_after_blow', String(nextAfterBlow))) {
        afterBlowRef.current = nextAfterBlow;
        setAfterBlow(nextAfterBlow);
      }
    } else if (entity === 'climate_sync_toggle') {
      if (normState.includes('sync') || normState.includes('split') || normState.includes('on') || normState.includes('off')) {
        const isSynced = !normState.includes('off') && !normState.includes('split');
        if (acceptTelemetry('climate_sync_toggle', String(isSynced))) {
          climateSyncRef.current = isSynced;
          setClimateSync(isSynced);
        }
      }
    } else if (entity === 'climate_power' || entity === 'climate_fan_active') {
      const active = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('climate_power', String(active))) {
        cabinClimateOnRef.current = active;
        setCabinClimateOn(active);
        if (!active) {
          fanSpeedRef.current = 0;
          setFanSpeed(0);
          setBlowerAuto(false);
          autoModeLevelRef.current = 'off';
          setAutoModeLevel('off');
        }
      }
    } else if (
      entity.includes('climate_start') ||
      entity === 'remote_climate_state' ||
      entity === 'remote_climate_tmu'
    ) {
      const active = parseBooleanEntityState(stateStr);
      if (acceptTelemetry('remote_climate', String(active))) {
        hvacPowerRef.current = active;
        setHvacPower(active);
      }
    } else if (entity === 'outdoor_temperature' || entity === 'cond_ambient_temperature' || entity === 'ambient_temperature') {
      const match = stateStr.match(/(-?\d+(\.\d+)?)/);
      if (match) {
        const val = parseFloat(match[1]);
        if (val >= -40 && val <= 60) setAmbientTempC(val);
      }
    } else if (
      entity === 'tpms_pressure_fl' ||
      entity === 'tpms_pressure_fr' ||
      entity === 'tpms_pressure_rl' ||
      entity === 'tpms_pressure_rr'
    ) {
      const match = stateStr.match(/(\d+(?:\.\d+)?)/);
      if (match) {
        const val = Math.round(parseFloat(match[1]));
        if (val > 0 && val < 255) {
          const corner = entity.slice(-2) as 'fl' | 'fr' | 'rl' | 'rr';
          setTpms((prev) => (prev[corner] === val ? prev : { ...prev, [corner]: val }));
        }
      }
    } else if (entity === 'tpms_tire_pressures' || entity === 'tpms') {
      const match = stateStr.match(/fl:\s*(\d+).*fr:\s*(\d+).*rl:\s*(\d+).*rr:\s*(\d+)/i);
      if (match) {
        setTpms({
          fl: parseInt(match[1], 10),
          fr: parseInt(match[2], 10),
          rl: parseInt(match[3], 10),
          rr: parseInt(match[4], 10),
        });
      }
    } else if (entity === 'cond_hv_battery_soc' || entity === 'bms_display_soc' || entity.includes('battery_soc')) {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) {
        const s = parseFloat(match[1]);
        if (s >= 0 && s <= 100) {
          setSoc(s);
          try { localStorage.setItem('cando_last_soc', String(s)); } catch { }
        }
      }
    } else if (entity === 'cond_aux_12v_battery' || entity.includes('12v') || entity === 'aux_12v') {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) {
        const v = parseFloat(match[1]);
        if (v >= 8 && v <= 16.5) {
          setAux12V(v);
          try { localStorage.setItem('cando_last_aux12v', String(v)); } catch { }
        }
      }
    } else if (entity === 'bms_temp_min_c') {
      const match = stateStr.match(/(-?\d+(\.\d+)?)/);
      if (match) {
        const val = parseFloat(match[1]);
        if (val >= -40 && val <= 100) setBatteryMinTempC(val);
      }
    } else if (entity === 'bms_temp_max_c') {
      const match = stateStr.match(/(-?\d+(\.\d+)?)/);
      if (match) {
        const val = parseFloat(match[1]);
        if (val >= -40 && val <= 100) setBatteryMaxTempC(val);
      }
    } else if (entity === 'hv_battery_temperatures') {
      const match = stateStr.match(/min:\s*(-?\d+(\.\d+)?).*max:\s*(-?\d+(\.\d+)?)/i);
      if (match) {
        setBatteryMinTempC(parseFloat(match[1]));
        setBatteryMaxTempC(parseFloat(match[3]));
      }
    } else if (entity === 'cluster_vehicle_speed' || entity === 'vehicle_speed') {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) {
        const rawKph = parseFloat(match[1]);
        if (Number.isFinite(rawKph)) {
          // Smooth fast live speed updates so the readout does not flicker.
          const now = Date.now();
          const smoothedKph = smoothSpeedKph(speedSmootherRef.current, rawKph, now);
          speedSmootherRef.current = { valueKph: smoothedKph, atMs: now };
          setSpeedKph(Math.round(smoothedKph));
          setSpeedMph(Math.round(smoothedKph * 0.621371));
        }
      }
    } else if (entity === 'vehicle_odometer') {
      const km = parseOdometerStateToKm(stateStr);
      if (km !== null) {
        odometerKmRef.current = km;
        setOdometer(formatOdometerFromKm(km, unitSystem));
      }
    } else if (entity === 'ev_trip_efficiency' || entity === 'ev_accumulated_efficiency') {
      const effMatch = stateStr.trim().match(/^(\d+(?:\.\d+)?)\s*(mi\/kwh|km\/kwh|kwh\/100km)$/i);
      if (effMatch) {
        const val = parseFloat(effMatch[1]);
        const unitRaw = effMatch[2].toLowerCase();
        const canonicalUnit: 'mi/kWh' | 'km/kWh' | 'kWh/100km' =
          unitRaw === 'mi/kwh' ? 'mi/kWh' : unitRaw === 'kwh/100km' ? 'kWh/100km' : 'km/kWh';
        if (Number.isFinite(val) && val > 0) {
          if (entity === 'ev_trip_efficiency') {
            setTripEfficiency({ value: val, unit: canonicalUnit });
          } else {
            setAccumulatedEfficiency({ value: val, unit: canonicalUnit });
          }
        }
      }
    } else if (entity === 'bms_hv_power_kw' || entity === 'bms_hv_kw') {
      const match = stateStr.match(/(-?\d+(\.\d+)?)/);
      if (match) setHvPowerKw(parseFloat(match[1]));
    } else if (entity === 'bms_hv_voltage' || entity === 'bms_hv_v') {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) setHvVoltage(parseFloat(match[1]));
    } else if (entity === 'bms_hv_current' || entity === 'bms_hv_a') {
      const match = stateStr.match(/(-?\d+(\.\d+)?)/);
      if (match) setHvCurrent(parseFloat(match[1]));
    } else if (entity === 'bms_cell_delta_mv') {
      const match = stateStr.match(/(\d+(\.\d+)?)/);
      if (match) setCellDeltaMv(parseFloat(match[1]));
    } else if (entity === 'ambient_light_colors' || entity === 'ambient_mood_lighting') {
      const matched =
        AMBIENT_DYNAMIC_EFFECTS.find(e => isSameAmbientColor(e.label, trimmed)) ||
        AMBIENT_LIGHT_THEMES.find(t => isSameAmbientColor(t.label, trimmed)) ||
        AMBIENT_PALETTE_64.find(p => isSameAmbientColor(p.label, trimmed));
      const canonical = matched ? matched.label : trimmed;
      if (acceptTelemetry('ambient_light_colors', canonical.toLowerCase())) {
        setAmbientColor(canonical);
      }
    } else if (entity === 'ambient_light_brightness') {
      const match = stateStr.match(/(\d+)/);
      const lvl = match ? Math.max(0, Math.min(10, parseInt(match[1], 10))) : normState.includes('off') ? 0 : null;
      if (lvl !== null && acceptTelemetry('ambient_light_brightness', String(lvl))) {
        setAmbientBrightness(lvl);
      }
    } else if (entity === 'phone_location_accuracy') {
      const acc = parseFloat(trimmed);
      if (Number.isFinite(acc) && acc >= 0) {
        const rounded = Math.round(acc);
        vehicleLocationAccRef.current = rounded;
        setVehicleLocation(prev => (prev ? { ...prev, accuracyM: rounded } : prev));
      }
    } else if (entity === 'phone_location') {
      const parsed = parseLocationEntityState(trimmed, vehicleLocationAccRef.current);
      if (parsed) {
        setVehicleLocation(parsed);
      }
    }
  };

  const handleIncomingEntityStateRef = useRef(handleIncomingEntityState);
  handleIncomingEntityStateRef.current = handleIncomingEntityState;
  const fetchCurrentStatesRef = useRef<() => Promise<void>>(async () => { });

  // 0. Optional External Transport (e.g. BLE GATT in mobile companion app)
  const lastAppliedExtStatesRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const initialStates = externalTransport?.initialStates;
    if (!initialStates) return;
    const prev = lastAppliedExtStatesRef.current;
    for (const [ent, st] of Object.entries(initialStates)) {
      if (ent && st && prev[ent] !== st) {
        prev[ent] = st;
        handleIncomingEntityStateRef.current(ent, st);
      }
    }
  }, [externalTransport?.initialStates]);

  useEffect(() => {
    const subscribeStates = externalTransport?.subscribeStates;
    if (!subscribeStates) return;
    const unsub = subscribeStates((ent, st) => {
      if (ent && st) {
        lastAppliedExtStatesRef.current[ent] = st;
        handleIncomingEntityStateRef.current(ent, st);
      }
    });
    return () => {
      unsub();
    };
  }, [externalTransport?.subscribeStates]);

  // 1. Initial State Synchronization & Fallback Polling via /api/states REST endpoint
  useEffect(() => {
    if (externalTransport?.disableLanPolling) return;
    let cancelled = false;
    const fetchCurrentStates = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const baseUrl = resolveDeviceBaseUrl(localStorage.getItem('cando_device_host'));
      try {
        const res = await fetch(`${baseUrl}/api/states`);
        if (res.ok && !cancelled) {
          const states: Array<{ entity: string; state: string }> = await res.json();
          if (Array.isArray(states)) {
            states.forEach(item => {
              if (item?.entity && item?.state) {
                handleIncomingEntityStateRef.current(item.entity, item.state);
              }
            });
          }
        }
      } catch {
        // Device offline or standalone browser preview
      }
      try {
        const locRes = await fetch(`${baseUrl}/api/location`);
        if (locRes.ok && !cancelled) {
          const locData = await locRes.json();
          const parsed = parseLocationApiResponse(locData);
          if (parsed) {
            if (parsed.accuracyM !== undefined) {
              vehicleLocationAccRef.current = parsed.accuracyM;
            }
            setVehicleLocation(parsed);
          }
        }
      } catch {
        // Offline or older firmware without GET /api/location
      }
    };
    fetchCurrentStatesRef.current = fetchCurrentStates;
    fetchCurrentStates();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fallback 3-second REST poll only while WebSocket and Remote MQTT are disconnected
  useEffect(() => {
    if (externalTransport?.disableLanPolling) return;
    if (isLiveConnected) return;
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && !isRunningOnDevice()) {
      return;
    }
    const syncInterval = setInterval(() => {
      if (!deviceWs.getConnected() && !remoteMqtt.isBrokerConnected()) {
        fetchCurrentStatesRef.current();
      }
    }, 3000);
    return () => {
      clearInterval(syncInterval);
    };
  }, [isLiveConnected]);

  // 2. Real-time WebSocket connection to physical CAN Do device via singleton
  useEffect(() => {
    if (externalTransport?.disableLanPolling) return;
    const unsubscribeConn = deviceWs.onConnectionChange((conn) => {
      setConnectedDevice(conn);
      if (conn) {
        triggerNotice('Connected to live vehicle data');
        fetchCurrentStatesRef.current();
      }
    });

    const unsubscribeMsgs = deviceWs.subscribe((data) => {
      if (data.type === 'state' && (data as any).entity && (data as any).state) {
        handleIncomingEntityStateRef.current((data as any).entity, (data as any).state);
      }
    });

    return () => {
      unsubscribeConn();
      unsubscribeMsgs();
    };
  }, []);

  // 3. Remote MQTT-over-WSS telemetry & command bridge (for GitHub Pages / cellular access)
  useEffect(() => {
    if (externalTransport?.disableLanPolling) return;
    if (!isRunningOnDevice()) {
      remoteMqtt.ensureAutoConnect();
    }

    // Hydrate any retained states already received before this view mounted
    remoteMqtt.getCachedStates().forEach(({ entity, state }) => {
      handleIncomingEntityStateRef.current(entity, state);
    });

    let prevConnected = remoteMqtt.isBrokerConnected();
    const unsubStatus = remoteMqtt.onStatusChange((snap) => {
      setRemoteMqttStatus(snap);
      if (snap.brokerConnected && !prevConnected) {
        triggerNotice(`Connected via remote access (${snap.deviceId})`);
      }
      prevConnected = snap.brokerConnected;
    });

    const unsubState = remoteMqtt.onEntityState((entity, state) => {
      if (!deviceWs.getConnected()) {
        handleIncomingEntityStateRef.current(entity, state);
      }
    });

    return () => {
      unsubStatus();
      unsubState();
    };
  }, []);

  // Smooth simulation loop when in preview/bench mode and no live vehicle CAN traffic
  useEffect(() => {
    if (isLiveConnected && hasReceivedFrames) return;
    if (gear !== 'D') return;

    const interval = setInterval(() => {
      setSpeedMph(prev => Math.min(75, Math.max(35, prev + Math.floor(Math.random() * 3 - 1))));
      setSpeedKph(prev => Math.min(120, Math.max(56, prev + Math.floor(Math.random() * 5 - 2))));
    }, 1200);

    return () => clearInterval(interval);
  }, [isLiveConnected, hasReceivedFrames, gear]);

  // Turn signal hazard blinker timer
  const [blinkState, setBlinkState] = useState(false);
  useEffect(() => {
    if (hazards || turnSignal !== 'off') {
      const t = setInterval(() => setBlinkState(b => !b), 400);
      return () => clearInterval(t);
    }
    setBlinkState(false);
  }, [hazards, turnSignal]);

  const cycleSeatHeat = (_current: SeatLevel | null, isDriver: boolean) => {
    if (!equippedFeatures.has('heated_seats')) {
      triggerNotice('This car does not have seat heating');
      return;
    }

    const cycle: SeatLevel[] = ['off', 'heat_low', 'heat_med', 'heat_high'];
    const liveCurrent = isDriver ? driverSeatRef.current : passengerSeatRef.current;
    const currentEffective = (liveCurrent && liveCurrent.startsWith('heat')) ? liveCurrent : 'off';
    const nextIdx = (cycle.indexOf(currentEffective) + 1) % cycle.length;
    const next = cycle[nextIdx];
    const seatOptionMap: Record<SeatLevel, string> = {
      off: 'Off',
      heat_low: 'Low Heat',
      heat_med: 'Medium Heat',
      heat_high: 'High Heat',
      cool_low: 'Low Cool',
      cool_med: 'Medium Cool',
      cool_high: 'High Cool',
    };
    const optionCmd = seatOptionMap[next] || next;
    if (isDriver) {
      driverSeatRef.current = next;
      setDriverSeat(next);
      syncHold('drivers_seat_comfort', next);
      dispatchCommand('drivers_seat_comfort', optionCmd, `Driver Seat Heat: ${next === 'off' ? 'OFF' : next.replace('heat_', '').toUpperCase()}`);
    } else {
      passengerSeatRef.current = next;
      setPassengerSeat(next);
      syncHold('passengers_seat_comfort', next);
      dispatchCommand('passengers_seat_comfort', optionCmd, `Passenger Seat Heat: ${next === 'off' ? 'OFF' : next.replace('heat_', '').toUpperCase()}`);
    }
  };

  const cycleSeatCool = (_current: SeatLevel | null, isDriver: boolean) => {
    if (!equippedFeatures.has('ventilated_seats')) {
      triggerNotice('This car does not have seat ventilation');
      return;
    }

    const cycle: SeatLevel[] = ['off', 'cool_low', 'cool_med', 'cool_high'];
    const liveCurrent = isDriver ? driverSeatRef.current : passengerSeatRef.current;
    const currentEffective = (liveCurrent && liveCurrent.startsWith('cool')) ? liveCurrent : 'off';
    const nextIdx = (cycle.indexOf(currentEffective) + 1) % cycle.length;
    const next = cycle[nextIdx];
    const seatOptionMap: Record<SeatLevel, string> = {
      off: 'Off',
      heat_low: 'Low Heat',
      heat_med: 'Medium Heat',
      heat_high: 'High Heat',
      cool_low: 'Low Cool',
      cool_med: 'Medium Cool',
      cool_high: 'High Cool',
    };
    const optionCmd = seatOptionMap[next] || next;
    if (isDriver) {
      driverSeatRef.current = next;
      setDriverSeat(next);
      syncHold('drivers_seat_comfort', next);
      dispatchCommand('drivers_seat_comfort', optionCmd, `Driver Seat Vent: ${next === 'off' ? 'OFF' : next.replace('cool_', '').toUpperCase()}`);
    } else {
      passengerSeatRef.current = next;
      setPassengerSeat(next);
      syncHold('passengers_seat_comfort', next);
      dispatchCommand('passengers_seat_comfort', optionCmd, `Passenger Seat Vent: ${next === 'off' ? 'OFF' : next.replace('cool_', '').toUpperCase()}`);
    }
  };

  const cycleSteeringHeat = () => {
    if (!equippedFeatures.has('heated_wheel')) {
      triggerNotice('This car does not have a heated steering wheel');
      return;
    }
    const cur = steeringWheelHeatRef.current;
    const isCurrentlyOn = cur === 'on' || cur === 'high' || cur === 'low';
    const next: SteeringHeatLevel = isCurrentlyOn ? 'off' : 'on';
    steeringWheelHeatRef.current = next;
    setSteeringWheelHeat(next);
    syncHold('heated_steering_wheel_toggle', next);
    dispatchCommand(
      'heated_steering_wheel_toggle',
      next === 'off' ? 'Heated Steering Wheel Off' : 'Heated Steering Wheel On',
      `Heated Steering Wheel: ${next.toUpperCase()}`
    );
  };

  const adjustTemp = (isDriver: boolean, delta: number) => {
    const minT = tempUnit === 'C' ? 17 : 62;
    const maxT = tempUnit === 'C' ? 27.5 : 82;
    const step = tempUnit === 'C' ? (delta > 0 ? 0.5 : -0.5) : delta;
    const baseDefault = tempUnit === 'C' ? 21 : 70;
    if (isDriver) {
      const cur = driverTempRef.current !== null ? driverTempRef.current : baseDefault;
      const next = Math.max(minT, Math.min(maxT, tempUnit === 'C' ? Math.round((cur + step) * 2) / 2 : cur + step));
      driverTempRef.current = next;
      setDriverTemp(next);
      const targetF = Math.max(62, Math.min(82, displayTempToFahrenheit(next, tempUnit)));
      driverTempFRef.current = targetF;
      syncHold('climate_driver_temp', String(targetF));
      if (climateSyncRef.current !== false) {
        passengerTempRef.current = next;
        setPassengerTemp(next);
        passengerTempFRef.current = targetF;
        syncHold('climate_passenger_temp', String(targetF));
      }
      dispatchCommand('climate_driver_temp', `${targetF}°F`, `Driver Target Temp: ${next}°${tempUnit}`);
    } else {
      const cur = passengerTempRef.current !== null ? passengerTempRef.current : baseDefault;
      const next = Math.max(minT, Math.min(maxT, tempUnit === 'C' ? Math.round((cur + step) * 2) / 2 : cur + step));
      passengerTempRef.current = next;
      setPassengerTemp(next);
      climateSyncRef.current = false;
      setClimateSync(false);
      syncHold('climate_sync_toggle', 'false');
      const targetF = Math.max(62, Math.min(82, displayTempToFahrenheit(next, tempUnit)));
      passengerTempFRef.current = targetF;
      syncHold('climate_passenger_temp', String(targetF));
      dispatchCommand('climate_passenger_temp', `${targetF}°F`, `Passenger Target Temp: ${next}°${tempUnit}`);
    }
  };

  const applyTrunkOpen = (next: boolean) => {
    const driveBlock = getDrivingBlockReason(
      'trunk',
      next ? 'Opened / Open' : 'Closed / Shut',
      drivingContextRef.current
    );
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    trunkOpenRef.current = next;
    setTrunkOpen(next);
    syncHold('trunk', String(next));
    dispatchCommand(
      'trunk',
      next ? 'Opened / Open' : 'Closed / Shut',
      next ? 'Power Tailgate Opening' : 'Power Tailgate Closing',
      150,
      'trunk'
    );
  };

  const requestTrunkClose = () => {
    if (!trunkOpenRef.current || trunkClosingRef.current) return;
    const driveBlock = getDrivingBlockReason('trunk', 'Closed / Shut', drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    if (!trunkRemoteCloseAllowed) {
      triggerNotice('Close the liftgate by hand to allow auto lock');
      return;
    }
    trunkClosingRef.current = true;
    trunkClosingProgressRef.current = false;
    setTrunkClosing(true);
    optimisticHoldRef.current.clearHold('trunk');
    armTrunkCloseTimeout(LIFTGATE_CLOSE_CONFIRM_MS);
    dispatchCommand(
      'trunk',
      'Closed / Shut',
      'Power Tailgate Closing',
      150,
      'trunk',
      clearTrunkCloseWait
    );
  };

  const applyDoorLocks = (next: boolean) => {
    const driveBlock = getDrivingBlockReason('door_locks', next ? 'lock' : 'unlock', drivingContextRef.current);
    if (driveBlock) {
      triggerNotice(driveBlock, 'error');
      return;
    }
    lockedRef.current = next;
    setLocked(next);
    syncHold('door_locks', String(next));
    if (next) {
      setDoors({ frontLeft: false, frontRight: false, rearLeft: false, rearRight: false });
      setHoodOpen(false);
      trunkOpenRef.current = false;
      setTrunkOpen(false);
    }
    dispatchCommand(
      'door_locks',
      next ? 'lock' : 'unlock',
      next ? 'All Doors Locked & Secured' : 'Vehicle Unlocked'
    );
  };

  // Hero quick-action hold gestures: press and hold 1.2 s to act; tap to close/lock, or open controls.
  const handleHoldFeedback = (phase: HoldFeedbackPhase) => {
    onHoldFeedback?.(phase);
  };

  const {
    progress: lockHoldProgress,
    pressed: lockHoldPressed,
    done: lockHoldDone,
    start: startLockHold,
    end: endLockHold,
    click: clickLock,
  } = useHoldGesture({
    disabled: !doorLocksAvail.available,
    onComplete: () => applyDoorLocks(!lockedRef.current),
    onTap: () => {
      if (lockedRef.current) {
        triggerNotice('Hold to unlock the car');
      } else {
        applyDoorLocks(true);
      }
    },
    onAbortedHold: () => {
      triggerNotice(lockedRef.current ? 'Keep holding to unlock the car' : 'Keep holding to lock the car');
    },
    onFeedback: handleHoldFeedback,
  });

  const {
    progress: windowHoldProgress,
    pressed: windowHoldPressed,
    done: windowHoldDone,
    start: startWindowHold,
    end: endWindowHold,
    click: clickWindow,
  } = useHoldGesture({
    disabled: !frontWindowsAvail.available,
    onComplete: executeFrontWindowsToggle,
    onTap: () => {
      if (hasRearAutoWindows && allWindowsAvail.available) {
        if (isAnyWindowOpen(driverWindowRef.current, passengerWindowRef.current, rearLeftWindowRef.current, rearRightWindowRef.current)) {
          applyAllWindowsPosition('closed');
        } else {
          setActiveOverlay('windows');
        }
        return;
      }
      if (isAnyWindowOpen(driverWindowRef.current, passengerWindowRef.current)) {
        applyFrontWindowsPosition('closed');
      } else {
        setActiveOverlay('windows');
      }
    },
    onAbortedHold: () => {
      const anyOpen = hasRearAutoWindows
        ? isAnyWindowOpen(driverWindowRef.current, passengerWindowRef.current, rearLeftWindowRef.current, rearRightWindowRef.current)
        : isAnyWindowOpen(driverWindowRef.current, passengerWindowRef.current);
      const presetLabel = getWindowPresetLabel(windowDefaultPresetRef.current).toLowerCase();
      triggerNotice(
        anyOpen
          ? hasRearAutoWindows ? 'Keep holding to close all windows' : 'Keep holding to close both windows'
          : `Keep holding to open windows (${presetLabel}), or tap for controls`
      );
    },
    onFeedback: handleHoldFeedback,
  });

  const {
    progress: climateHoldProgress,
    pressed: climateHoldPressed,
    done: climateHoldDone,
    start: startClimateHold,
    end: endClimateHold,
    click: clickClimate,
  } = useHoldGesture({
    disabled: !remoteClimateAvail.available,
    onComplete: executeRemoteClimateToggle,
    onTap: () => setActiveOverlay('remote_climate'),
    onAbortedHold: () => {
      const summary = formatRemoteClimateSummary(remoteClimateConfigRef.current, tempUnit, {
        hasHeatedWheel: equippedFeatures.has('heated_wheel'),
        hasHeatedSeats: equippedFeatures.has('heated_seats'),
        hasVentilatedSeats: equippedFeatures.has('ventilated_seats'),
      });
      triggerNotice(
        hvacPowerRef.current === true
          ? 'Keep holding to stop, or tap for status'
          : `Keep holding to start (${summary}), or tap for settings`
      );
    },
    onFeedback: handleHoldFeedback,
  });

  const {
    progress: sunroofHoldProgress,
    pressed: sunroofHoldPressed,
    done: sunroofHoldDone,
    start: startSunroofHold,
    end: endSunroofHold,
    click: clickSunroof,
  } = useHoldGesture({
    disabled: !sunroofAvail.available,
    onComplete: executeSunroofToggle,
    onTap: () => {
      if (sunroofStateRef.current !== 'closed') {
        applySunroofPosition('closed');
      } else {
        setActiveOverlay('sunroof');
      }
    },
    onAbortedHold: () => {
      const isOpen = sunroofStateRef.current !== 'closed';
      const modeLabel = getSunroofModeLabel(sunroofDefaultModeRef.current).toLowerCase();
      triggerNotice(
        isOpen
          ? 'Keep holding to close the sunroof'
          : `Keep holding to ${modeLabel} the sunroof, or tap for controls`
      );
    },
    onFeedback: handleHoldFeedback,
  });

  const {
    progress: trunkHoldProgress,
    pressed: trunkHoldPressed,
    done: trunkHoldDone,
    start: startTrunkHold,
    end: endTrunkHold,
    click: clickTrunk,
  } = useHoldGesture({
    disabled: !trunkAvail.available,
    holdDisabled: (trunkOpen && !trunkRemoteCloseAllowed) || trunkClosing,
    onComplete: () => {
      if (trunkOpenRef.current) {
        requestTrunkClose();
      } else {
        applyTrunkOpen(true);
      }
    },
    onTap: () => {
      if (trunkOpenRef.current) {
        requestTrunkClose();
      } else {
        triggerNotice('Hold to open the liftgate');
      }
    },
    onAbortedHold: () => {
      triggerNotice(trunkOpenRef.current ? 'Keep holding to close the liftgate' : 'Keep holding to open the liftgate');
    },
    onFeedback: handleHoldFeedback,
  });

  const {
    progress: portHoldProgress,
    pressed: portHoldPressed,
    done: portHoldDone,
    start: startPortHold,
    end: endPortHold,
    click: clickPort,
  } = useHoldGesture({
    disabled: chargePortActionDisabled,
    holdDisabled: chargePortActionMode !== 'door',
    onComplete: () => {
      if (chargePortActionMode === 'door') {
        applyChargePortOpen(!chargePortOpenRef.current);
      }
    },
    onTap: () => {
      if (chargePortActionMode !== 'door') {
        applyRemoteChargeToggle(chargePortActionMode === 'stop');
        return;
      }
      if (chargePortOpenRef.current) {
        applyChargePortOpen(false);
      } else {
        triggerNotice('Hold to open the charge port door');
      }
    },
    onAbortedHold: () => {
      if (chargePortActionMode !== 'door') return;
      triggerNotice(
        chargePortOpenRef.current
          ? 'Keep holding to close the charge port door'
          : 'Keep holding to open the charge port door'
      );
    },
    onFeedback: handleHoldFeedback,
  });

  const chargePortChargeMode = chargePortActionMode !== 'door';
  const chargePortMainLabel = chargePortChargeMode
    ? chargePortBusy
      ? chargeCommandBusy === 'start'
        ? 'Starting…'
        : 'Stopping…'
      : chargePortActionMode === 'stop'
        ? 'Stop'
        : 'Start'
    : portHoldProgress > 0
      ? 'Keep holding…'
      : portHoldDone
        ? 'Done'
        : chargePortOpen
          ? 'Port Open'
          : 'Port';
  const chargePortAriaLabel = !chargePortActionAvail.available
    ? chargePortChargeMode
      ? 'Charging unavailable'
      : 'Charge port unavailable'
    : chargePortChargeMode
      ? chargePortBusy
        ? chargePortActionMode === 'stop'
          ? 'Stopping charging'
          : 'Starting charging'
        : chargePortActionMode === 'stop'
          ? 'Stop charging'
          : 'Start charging'
      : chargePortOpen
        ? 'Charge port open. Tap to close'
        : 'Charge port closed. Hold to open';
  const chargePortTitle = !chargePortActionAvail.available
    ? chargePortActionAvail.dimmedReason
    : chargePortChargeMode
      ? chargePortActionMode === 'stop'
        ? 'Stop charging'
        : 'Start charging'
      : chargePortOpen
        ? 'Tap to close the charge port door'
        : 'Hold to open the charge port door';

  const setPresetTemp = (displayVal: number) => {
    const targetF = Math.max(62, Math.min(82, displayTempToFahrenheit(displayVal, tempUnit)));
    driverTempRef.current = displayVal;
    setDriverTemp(displayVal);
    driverTempFRef.current = targetF;
    syncHold('climate_driver_temp', String(targetF));
    if (climateSyncRef.current !== false) {
      climateSyncRef.current = true;
      setClimateSync(true);
      passengerTempRef.current = displayVal;
      setPassengerTemp(displayVal);
      passengerTempFRef.current = targetF;
      syncHold('climate_passenger_temp', String(targetF));
    }
    dispatchCommand(
      'climate_driver_temp',
      `${targetF}°F`,
      driverOnlyRef.current === true
        ? `Driver Target Temp: ${displayVal}°${tempUnit}`
        : `Cabin Target Temp: ${displayVal}°${tempUnit}`
    );
  };

  const isThermalBannerActive = hvacPower === true;
  const isCabinClimateActive = cabinClimateOn === true || hvacPower === true;
  const isCoolingBanner = acActive === true && heatActive !== true;
  const isSyncedMode = climateSync !== false;
  const isSingleTempLayout = isSyncedMode || driverOnly === true;
  const displayTargetTemp =
    driverTemp !== null
      ? `${driverTemp}°${tempUnit}`
      : tempUnit === 'C'
        ? '22°C'
        : '72°F';

  const seatLevelLabel = (lvl: SeatLevel | null) => {
    if (!lvl || lvl === 'off') return 'Off';
    return lvl.replace('_', ' ').replace(/\b\w/g, ch => ch.toUpperCase());
  };

  const formatChargeSummary = () => {
    if (isCharging) return 'Charging';
    if (gear === 'P') return 'Parked';
    if (gear === 'R') return 'Reverse';
    if (gear === 'N') return 'Neutral';
    if (gear === 'D') return 'Drive';
    return `Gear ${gear}`;
  };

  const chargeLimitPresets = [60, 70, 80, 90, 100];
  const tempPresets = tempUnit === 'C' ? [19, 21, 22, 24] : [68, 70, 72, 74];

  return (
    <div id="vehicle-live-dashboard" className="space-y-5 select-none animate-fadeIn">

      {/* Offline banner: honest last-known state when the external link is down */}
      {externalOffline && (
        <div
          role="status"
          data-testid="dashboard-offline-banner"
          className="max-w-3xl mx-auto flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--warning) 10%, transparent)',
            borderColor: 'color-mix(in oklch, var(--warning) 32%, transparent)',
          }}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="min-w-0">
            <p className="font-semibold leading-snug">
              Offline · {formatUpdatedAgo(lastUpdatedAtMs, offlineNowMs)}
            </p>
            <p className="leading-snug" style={{ color: 'var(--muted)' }}>
              Showing last known values. Commands are off until you reconnect.
            </p>
          </div>
        </div>
      )}

      {/* Toast Notice */}
      {feedbackNotice && (
        <div
          className={`fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl bg-overlay text-overlay-foreground text-xs shadow-overlay animate-slideUp border ${feedbackNotice.type === 'error'
            ? 'border-danger/60 text-danger'
            : feedbackNotice.type === 'info'
              ? 'border-border text-muted'
              : 'border-accent/40'
            }`}
        >
          {feedbackNotice.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 text-danger shrink-0" />
          ) : feedbackNotice.type === 'info' ? (
            <Info className="w-4 h-4 text-muted shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />
          )}
          <span className="font-medium">{feedbackNotice.msg}</span>
        </div>
      )}

      {/* Rivian-Style Main Cockpit Canvas */}
      <div className={`max-w-3xl mx-auto space-y-4 transition-opacity ${externalOffline ? 'opacity-60 saturate-50' : ''}`}>
        <div className="space-y-4">
          {/* HERO VEHICLE STAGE & QUICK ACTIONS CARD */}
          <Card
            id="unified-vehicle-cockpit-card"
            className="overflow-hidden rounded-3xl border"
          >
            {/* Dynamic Thermal Banner (Slides open when Remote Climate / HVAC is running, Rivian 3.0 style) */}
            {isThermalBannerActive && (
              <div
                id="climate-running-banner"
                className="px-5 py-5 text-white transition duration-300"
                style={{
                  background: isCoolingBanner
                    ? 'linear-gradient(135deg, #135582 0%, #1d70a6 100%)'
                    : 'linear-gradient(135deg, #c84b28 0%, #e0633c 100%)'
                }}
              >
                <div className="flex flex-col items-center text-center gap-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-white/90">
                    <Fan className="w-4 h-4 animate-spin" style={{ animationDuration: '1.8s' }} />
                    <span>{isCoolingBanner ? 'Cooling Cabin' : 'Conditioning Cabin'}</span>
                  </div>

                  {/* Direct In-Banner Temp Stepper */}
                  <div className="flex items-center justify-center gap-4 mt-1">
                    <button
                      type="button"
                      onClick={() => adjustTemp(true, -1)}
                      aria-label="Decrease target cabin temperature"
                      className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <div className="text-4xl sm:text-5xl font-bold font-mono tabular-nums tracking-tight leading-none min-w-[110px]">
                      {displayTargetTemp}
                    </div>
                    <button
                      type="button"
                      onClick={() => adjustTemp(true, 1)}
                      aria-label="Increase target cabin temperature"
                      className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>

                  <p className="text-sm font-semibold mt-0.5">Climate is running</p>
                  <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-white/85">
                    <span>
                      Target {displayTargetTemp}
                      {ambientTempC !== null ? ` · Outside ${displayAmbient}` : ''}
                      {driverOnly === true ? ' · Driver Only' : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={stopRemoteClimate}
                      className="underline font-semibold hover:text-white cursor-pointer"
                    >
                      Turn Off
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="px-3 py-4 sm:p-6 space-y-4 sm:space-y-5">
              {/* Remote MQTT Status / Connect Pill (shown on external hosts like GitHub Pages or when active) */}
              {(!externalTransport?.disableLanPolling || remoteMqttActive) &&
                (!isRunningOnDevice() || remoteMqttActive || remoteMqttStatus.connecting) && (
                <div className="flex items-center justify-end -mb-2">
                  <button
                    type="button"
                    onClick={() => setRemoteMqttModalOpen(true)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium transition cursor-pointer ${
                      remoteMqttActive
                        ? remoteMqttStatus.deviceOnline === false
                          ? 'border bg-warning-soft/70 text-warning-soft-foreground border-warning/40 hover:bg-warning-soft dash-tactile-raised-accent'
                          : 'border bg-success-soft/70 text-success-soft-foreground border-success/40 hover:bg-success-soft dash-tactile-raised-accent'
                        : remoteMqttStatus.connecting
                          ? 'border bg-accent-soft/70 text-accent-soft-foreground border-accent/40'
                          : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                    }`}
                  >
                    {remoteMqttActive || remoteMqttStatus.connecting ? (
                      <Cloud className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <CloudOff className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>
                      {remoteMqttStatus.connecting
                        ? 'Connecting to remote access...'
                        : remoteMqttActive
                          ? remoteMqttStatus.deviceOnline === true
                            ? `Remote access · ${remoteMqttStatus.deviceId}`
                            : remoteMqttStatus.deviceOnline === false
                              ? `Remote offline · ${remoteMqttStatus.deviceId}`
                              : `Remote access · ${remoteMqttStatus.deviceId}`
                          : 'Connect remote access'}
                    </span>
                  </button>
                </div>
              )}

              {/* Centered Rivian 3.0 Range Hero Anchor */}
              <div className="flex flex-col items-center text-center space-y-1.5 pt-1">
                <div className="flex items-baseline justify-center gap-2">
                  <span className="text-5xl sm:text-6xl font-bold tracking-tight text-foreground font-mono tabular-nums leading-none">
                    {reportedRange !== null ? reportedRange : '--'}
                  </span>
                  <span className="text-xl sm:text-2xl font-semibold text-muted">
                    {unitSystem === 'metric' ? 'km' : 'mi'}
                  </span>
                </div>
                {/* One font for the whole row so every item has the same size and baseline */}
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted">
                  <span className="tabular-nums font-semibold text-foreground">
                    {soc !== null ? `${soc}%` : '--%'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className={isCharging ? 'text-success font-semibold' : ''}>
                    {formatChargeSummary()}
                  </span>
                  <span aria-hidden="true">·</span>
                  {/* Fixed-width, right-aligned slot anchors "MPH"; speed digits grow to the left */}
                  <span className="inline-flex justify-end min-w-[3.5rem] whitespace-nowrap tabular-nums text-foreground">
                    {unitSystem === 'metric' ? `${speedKph} km/h` : `${speedMph} MPH`}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className={locked ? 'text-foreground' : 'text-warning font-semibold'}>
                    {locked ? 'Secured' : 'Unlocked'}
                  </span>
                  {odometer !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {odometer.toLocaleString()} {unitSystem === 'metric' ? 'km' : 'mi'}
                      </span>
                    </>
                  )}
                </div>

                {/* Compact Centered SoC Progress Bar */}
                <div className="w-full max-w-sm pt-1.5">
                  <ProgressBar
                    value={soc ?? 0}
                    aria-label="Battery charge level"
                    className="w-full"
                  >
                    <ProgressBar.Track className="w-full rounded-full h-1.5 overflow-hidden">
                      <ProgressBar.Fill
                        className={`${soc !== null && soc <= 20
                          ? 'bg-danger'
                          : isCharging
                            ? 'bg-success charge-bar-active'
                            : 'bg-accent'
                          } h-1.5 rounded-full transition duration-300`}
                      />
                    </ProgressBar.Track>
                  </ProgressBar>
                </div>

                {(tripEfficiency !== null || accumulatedEfficiency !== null) && (() => {
                  const fmtEff = (eff: { value: number; unit: 'mi/kWh' | 'km/kWh' | 'kWh/100km' }): string => {
                    const KM_PER_MI = 1.609375;
                    if (unitSystem === 'imperial') {
                      if (eff.unit === 'mi/kWh') return `${eff.value.toFixed(1)} mi/kWh`;
                      const kmPerKwh = eff.unit === 'kWh/100km' ? 100 / eff.value : eff.value;
                      return `${(kmPerKwh / KM_PER_MI).toFixed(1)} mi/kWh`;
                    }
                    if (eff.unit === 'km/kWh' || eff.unit === 'kWh/100km') {
                      return `${eff.value.toFixed(1)} ${eff.unit}`;
                    }
                    return `${(eff.value * KM_PER_MI).toFixed(1)} km/kWh`;
                  };
                  return (
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5 text-[11px] text-muted tabular-nums">
                      {tripEfficiency !== null && (
                        <span>
                          Trip <span className="font-semibold text-foreground">{fmtEff(tripEfficiency)}</span>
                        </span>
                      )}
                      {tripEfficiency !== null && accumulatedEfficiency !== null && (
                        <span aria-hidden="true">·</span>
                      )}
                      {accumulatedEfficiency !== null && (
                        <span>
                          Avg <span className="font-semibold text-foreground">{fmtEff(accumulatedEfficiency)}</span>
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Contextual Closure Alert Strip (charging alone is not an alert) */}
              {hasClosureAlert && (
                <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl dash-tactile-well text-xs text-foreground min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-warning" />
                  <span className="font-medium truncate">
                    {openClosureCount > 0
                      ? `${openClosureLabels.join(' · ')} open`
                      : 'Charge port door open'}
                  </span>
                </div>
              )}

              {/* Automatic Vehicle Stage: Front Nose (Default) or Rear View (Charging / Charge Port Open) */}
              {showRearChargingView ? (
                <div className="py-1 flex flex-col items-center justify-center px-2">
                  <div className="w-full max-w-[480px] space-y-1.5">
                    <VehicleRearChargingView
                      model={selectedModel}
                      soc={soc}
                      chargeRateKw={chargeRateKw}
                      lights={lights}
                      trunkOpen={trunkOpen}
                      isCharging={isCharging}
                      hazards={hazards}
                      turnSignal={turnSignal}
                      blinkState={blinkState}
                      onClick={() => setActiveOverlay('charging')}
                    />
                    <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted font-mono tabular-nums">
                      {/* Fixed-width, right-aligned rate slot anchors "kW DC"; digits grow to the left */}
                      <span
                        className={`inline-flex justify-end min-w-[5.25rem] whitespace-nowrap ${
                          isCharging ? 'text-success font-semibold' : 'text-warning font-semibold'
                        }`}
                      >
                        {isCharging
                          ? chargeRateKw > 0
                            ? `+${chargeRateKw} kW${chargeType === 'dc' ? ' DC' : chargeType === 'ac' ? ' AC' : ''}`
                            : 'Charging on'
                          : 'Charge port open'}
                      </span>
                      {activeRemainingChargeMin && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="whitespace-nowrap text-foreground font-semibold">
                            {formatChargeDuration(activeRemainingChargeMin)} left
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="whitespace-nowrap">
                        {soc !== null ? `${soc}%` : '--%'} → {(chargeType === 'dc' ? dcChargeLimit : acChargeLimit) ?? 80}% limit
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-2 flex flex-col items-center justify-center px-2">
                  <div className="w-full max-w-[360px]">
                    <FrontFasciaHeadlightSignature
                      model={selectedModel}
                      lights={lights}
                      gear={gear}
                      hazards={hazards}
                      turnSignal={turnSignal}
                      blinkState={blinkState}
                      hoodOpen={hoodOpen}
                      onClick={cycleLightsPreview}
                    />
                  </div>
                </div>
              )}

              {/* Quick Actions Dock + Zero-Friction Single-Tap EV Start Button */}
              <div className="relative pb-3.5 px-2 sm:px-3 border-t border-separator/80 bg-transparent">
                {/* Colored rail around the icon row: same open-top bowl shape as the top nav bar.
                    The neutral divider above is the top line; the sides and bottom use the ambient color. */}
                <div
                  aria-hidden="true"
                  className="hero-dock-rail pointer-events-none absolute inset-x-0 top-0 h-16 border-x border-b sm:h-[76px]"
                  style={{
                    borderColor:
                      ambientBrightness === null || ambientBrightness > 0
                        ? `color-mix(in oklab, ${activeColorHex} 46%, var(--tactile-card-rim-top, var(--border)))`
                        : 'var(--tactile-card-rim-mid, var(--border))',
                    background:
                      ambientBrightness === null || ambientBrightness > 0
                        ? `linear-gradient(180deg, transparent 20%, color-mix(in oklab, ${activeColorHex} 5%, transparent) 100%)`
                        : 'transparent',
                    boxShadow:
                      ambientBrightness === null || ambientBrightness > 0
                        ? `inset 0 -8px 16px -12px color-mix(in oklab, ${activeColorHex} 30%, transparent), 0 6px 18px -8px color-mix(in oklab, ${activeColorHex} 30%, transparent)`
                        : undefined,
                  }}
                />

                <div
                  data-testid="quick-actions-grid"
                  className={`relative z-10 grid items-start justify-items-center gap-1.5 sm:gap-2 ${
                    dockVisibility.visibleCount === 5
                      ? 'grid-cols-5'
                      : dockVisibility.visibleCount === 3
                        ? 'grid-cols-3'
                        : 'grid-cols-4'
                  }`}
                >
                  {/* 1. Lock / Unlock (Hold to toggle; tap to lock when unlocked) */}
                  <div className="relative flex w-full flex-col items-center gap-1.5 min-w-0">
                    <div className="relative mt-2 mb-2 flex items-center justify-center sm:mt-[6px] sm:mb-2">
                      <HoldRing progress={lockHoldProgress} color="var(--accent)" glow="var(--accent)" />
                      <button
                        type="button"
                        id="lock-all-btn"
                        disabled={!doorLocksAvail.available}
                        aria-label={!doorLocksAvail.available ? 'Door locks unavailable' : locked ? 'Locked. Hold to unlock' : 'Unlocked. Tap to lock'}
                        aria-pressed={locked}
                        onClick={() => clickLock()}
                        onPointerDown={() => startLockHold()}
                        onPointerUp={() => endLockHold(true)}
                        onPointerLeave={() => endLockHold(false)}
                        onPointerCancel={() => endLockHold(false)}
                        onBlur={() => endLockHold(false)}
                        onKeyDown={(e) => {
                          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                            e.preventDefault();
                            startLockHold();
                          }
                        }}
                        onKeyUp={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault();
                            endLockHold(true);
                          }
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                        className={`w-11 h-11 sm:w-14 sm:h-14 rounded-full flex items-center justify-center transition duration-150 select-none touch-pan-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                          !doorLocksAvail.available
                            ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                            : locked
                            ? `cursor-pointer dash-tactile-lock-active ${lockHoldPressed ? 'scale-110' : ''}`
                            : `cursor-pointer bg-warning-soft text-warning-soft-foreground border border-warning/45 hover:bg-warning/20 dash-tactile-raised-accent ${lockHoldPressed ? 'scale-110' : ''}`
                        }`}
                        title={!doorLocksAvail.available ? doorLocksAvail.dimmedReason : locked ? 'Hold to unlock the car' : 'Tap to lock the car'}
                      >
                        {locked ? <Lock className="w-5 h-5" /> : <Unlock className="w-5 h-5" />}
                      </button>
                    </div>
                    <span className={`text-[11px] font-medium whitespace-nowrap ${!doorLocksAvail.available ? 'text-muted opacity-60' : lockHoldDone ? 'text-success' : 'text-foreground'} ${lockHoldProgress > 0 ? 'quick-hold-label' : ''}`}>
                      {lockHoldProgress > 0 ? 'Keep holding…' : lockHoldDone ? 'Done' : locked ? 'Locked' : 'Unlocked'}
                    </span>
                    {lockHoldProgress > 0 && <HoldBubble />}
                    {doorLocksAvail.available && (
                      <span className="quick-sublabel text-muted whitespace-nowrap leading-none -mt-0.5">
                        {lockHoldProgress > 0 ? (locked ? 'Unlocking…' : 'Locking…') : locked ? 'Hold unlock' : 'Tap lock'}
                      </span>
                    )}
                    {renderAvailabilityPill(doorLocksAvail, true)}
                  </div>

                  {/* 2. Front Windows (Hold to open/close; tap to close when open, or open controls when closed) */}
                  <div className="relative flex w-full flex-col items-center gap-1.5 min-w-0">
                    <Tooltip>
                      <Tooltip.Trigger>
                        <div className="relative mt-2 mb-2 flex items-center justify-center sm:mt-[6px] sm:mb-2">
                          <HoldRing progress={windowHoldProgress} color="var(--accent)" glow="var(--accent)" />
                          <button
                            type="button"
                            id="quick-windows-btn"
                            disabled={!frontWindowsAvail.available}
                            aria-label={
                              !frontWindowsAvail.available
                                ? 'Windows unavailable'
                                : anyWindowOpen
                                  ? 'Front windows open. Tap to close, hold to toggle'
                                  : `Front windows closed. Hold to open ${getWindowPresetLabel(windowDefaultPreset).toLowerCase()}`
                            }
                            aria-pressed={anyWindowOpen}
                            onClick={() => clickWindow()}
                            onPointerDown={() => startWindowHold()}
                            onPointerUp={() => endWindowHold(true)}
                            onPointerLeave={() => endWindowHold(false)}
                            onPointerCancel={() => endWindowHold(false)}
                            onBlur={() => endWindowHold(false)}
                            onKeyDown={(e) => {
                              if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                                e.preventDefault();
                                startWindowHold();
                              }
                            }}
                            onKeyUp={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault();
                                endWindowHold(true);
                              }
                            }}
                            onContextMenu={(e) => e.preventDefault()}
                            className={`w-11 h-11 sm:w-14 sm:h-14 rounded-full flex items-center justify-center transition duration-150 select-none touch-pan-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                              !frontWindowsAvail.available
                                ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                                : anyWindowOpen
                                  ? `cursor-pointer bg-warning-soft text-warning-soft-foreground border border-warning/60 dash-tactile-raised-accent ${windowHoldPressed ? 'scale-110' : ''}`
                                  : `cursor-pointer dash-tactile-icon-btn text-foreground ${windowHoldPressed ? 'scale-110' : ''}`
                            }`}
                          >
                            <FrontWindowsIcon className="w-5 h-5" />
                          </button>
                        </div>
                      </Tooltip.Trigger>
                      <Tooltip.Content className="px-2.5 py-1 text-xs rounded-md bg-overlay border border-border text-overlay-foreground shadow-overlay z-50">
                        {anyWindowOpen
                          ? 'Tap to close both windows · Hold also closes'
                          : `Tap for window controls · Hold to open (${getWindowPresetLabel(windowDefaultPreset)})`}
                      </Tooltip.Content>
                    </Tooltip>
                    <span className={`text-[11px] font-medium whitespace-nowrap ${!frontWindowsAvail.available ? 'text-muted opacity-60' : windowHoldDone ? 'text-success' : anyWindowOpen ? 'text-foreground font-semibold' : 'text-muted'} ${windowHoldProgress > 0 ? 'quick-hold-label' : ''}`}>
                      {windowHoldProgress > 0 ? 'Keep holding…' : windowHoldDone ? 'Done' : 'Windows'}
                    </span>
                    {windowHoldProgress > 0 && <HoldBubble />}
                    {frontWindowsAvail.available && (
                      <span className="quick-sublabel text-muted whitespace-nowrap leading-none -mt-0.5">
                        {formatWindowButtonSublabel(
                          combinedWindowState,
                          windowDefaultPreset,
                          windowHoldProgress > 0,
                          anyWindowOpen
                        )}
                      </span>
                    )}
                    {renderAvailabilityPill(frontWindowsAvail, true)}
                  </div>

                  {/* 3. Remote Climate (centered; hidden when ignition is on / driving) */}
                  {dockVisibility.showRemoteClimate && (
                    <div className="relative flex w-full flex-col items-center gap-1.5 min-w-0">
                      <Tooltip>
                        <Tooltip.Trigger>
                          <div className="relative mt-1.5 mb-1.5 flex items-center justify-center sm:mt-[2px] sm:mb-1">
                            {/* Press-and-Hold Radial Progress Ring */}
                            <HoldRing progress={climateHoldProgress} color={activeColorHex} glow={activeColorHex} />

                            <button
                              type="button"
                              id="hvac-power-toggle"
                              disabled={!remoteClimateAvail.available}
                              aria-label={
                                !remoteClimateAvail.available
                                  ? 'Remote Climate unavailable'
                                  : 'Remote Climate'
                              }
                              aria-pressed={hvacPower === true}
                              onClick={() => clickClimate()}
                              onPointerDown={() => startClimateHold()}
                              onPointerUp={() => endClimateHold(true)}
                              onPointerLeave={() => endClimateHold(false)}
                              onPointerCancel={() => endClimateHold(false)}
                              onBlur={() => endClimateHold(false)}
                              onKeyDown={(e) => {
                                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                                  e.preventDefault();
                                  startClimateHold();
                                }
                              }}
                              onKeyUp={(e) => {
                                if (e.key === ' ' || e.key === 'Enter') {
                                  e.preventDefault();
                                  endClimateHold(true);
                                }
                              }}
                              onContextMenu={(e) => e.preventDefault()}
                              style={{
                                borderColor: activeColorHex,
                                boxShadow:
                                  climateHoldPressed
                                    ? `0 0 26px ${activeColorHex}, 0 0 14px #38bdf8, inset 0 0 10px rgba(0,0,0,0.9)`
                                    : hvacPower === true
                                      ? `0 0 18px ${activeColorHex}, 0 0 6px ${activeColorHex}, inset 0 0 8px rgba(0,0,0,0.85)`
                                      : ambientBrightness === null || ambientBrightness > 0
                                        ? `0 0 10px color-mix(in oklab, ${activeColorHex} 45%, transparent), inset 0 1px 2px rgba(255,255,255,0.2)`
                                        : 'inset 0 1px 2px rgba(255,255,255,0.15)'
                              }}
                              className={`group relative w-12 h-12 sm:w-16 sm:h-16 rounded-full border-2 p-1 select-none touch-pan-y transition duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent bg-gradient-to-b from-zinc-800 via-zinc-950 to-black flex items-center justify-center ${
                                !remoteClimateAvail.available
                                  ? 'opacity-50 pointer-events-none'
                                  : `cursor-pointer ${climateHoldPressed ? 'scale-110' : ''}`
                              }`}
                            >
                              <span
                                className="w-full h-full rounded-full p-[3px] flex items-center justify-center transition-transform duration-200 group-hover:scale-[1.02]"
                                style={{
                                  background:
                                    'linear-gradient(135deg, #f4f4f6 0%, #a1a1aa 28%, #52525b 55%, #d4d4d8 82%, #71717a 100%)',
                                  boxShadow: 'inset 0 1px 2px rgba(255,255,255,0.65), 0 2px 5px rgba(0,0,0,0.8)'
                                }}
                              >
                                <span
                                  className="relative w-full h-full rounded-full flex items-center justify-center overflow-hidden"
                                  style={{
                                    background:
                                      'radial-gradient(circle at 35% 28%, #3f3f46 0%, #18181b 48%, #09090b 85%, #000000 100%)',
                                    boxShadow:
                                      'inset 0 3px 6px rgba(0,0,0,0.85), inset 0 -1px 3px rgba(255,255,255,0.12)'
                                  }}
                                >
                                  <span
                                    className="pointer-events-none absolute -top-1 -left-1 w-8 h-5 rounded-full opacity-25 blur-[1px] -rotate-12"
                                    style={{
                                      background: 'linear-gradient(180deg, rgba(255,255,255,0.75) 0%, transparent 100%)'
                                    }}
                                  />

                                  <svg
                                    viewBox="0 0 64 64"
                                    className={`w-7 h-7 sm:w-9 sm:h-9 transition duration-300 ${climateHoldPressed ? 'scale-105' : ''
                                      }`}
                                    style={{
                                      filter:
                                        hvacPower === true || climateHoldPressed
                                          ? `drop-shadow(0 0 7px ${activeColorHex}) drop-shadow(0 0 3px #ffffff)`
                                          : 'drop-shadow(0 0 2px rgba(255,255,255,0.35))'
                                    }}
                                    aria-hidden="true"
                                  >
                                    <line
                                      x1="32"
                                      y1="10"
                                      x2="32"
                                      y2="23"
                                      stroke={hvacPower === true || climateHoldPressed ? '#ffffff' : '#e4e4e7'}
                                      strokeWidth="4.2"
                                      strokeLinecap="round"
                                    />
                                    <path
                                      d="M 22.5 15.2 A 19 19 0 1 0 41.5 15.2"
                                      fill="none"
                                      stroke={hvacPower === true || climateHoldPressed ? '#ffffff' : '#e4e4e7'}
                                      strokeWidth="4.2"
                                      strokeLinecap="round"
                                    />
                                    <text
                                      x="32"
                                      y="37.5"
                                      textAnchor="middle"
                                      fill={hvacPower === true || climateHoldPressed ? '#ffffff' : '#e4e4e7'}
                                      fontSize="13.5"
                                      fontWeight="800"
                                      letterSpacing="0.8"
                                      fontFamily="system-ui, -apple-system, sans-serif"
                                    >
                                      EV
                                    </text>
                                  </svg>
                                </span>
                              </span>
                            </button>
                          </div>
                        </Tooltip.Trigger>
                        <Tooltip.Content className="px-2.5 py-1 text-xs rounded-md bg-overlay border border-border text-overlay-foreground shadow-overlay z-50">
                          {hvacPower === true
                            ? 'Tap for session status · Hold to stop'
                            : `Tap for settings · Hold to start (${formatRemoteClimateSummary(remoteClimateConfig, tempUnit, {
                                hasHeatedWheel: equippedFeatures.has('heated_wheel'),
                                hasHeatedSeats: equippedFeatures.has('heated_seats'),
                                hasVentilatedSeats: equippedFeatures.has('ventilated_seats'),
                              })})`}
                        </Tooltip.Content>
                      </Tooltip>

                      <span className={`text-[11px] font-semibold whitespace-nowrap ${!remoteClimateAvail.available ? 'text-muted opacity-60' : climateHoldDone ? 'text-success' : 'text-foreground'} ${climateHoldProgress > 0 ? 'quick-hold-label' : ''}`}>
                        {climateHoldProgress > 0
                          ? 'Keep holding…'
                          : climateHoldDone
                            ? 'Done'
                            : hvacPower === true
                              ? 'Climate ON'
                              : 'Climate'}
                      </span>
                      {climateHoldProgress > 0 && <HoldBubble />}
                      {remoteClimateAvail.available && climateHoldProgress === 0 && (
                        <span className="quick-sublabel text-muted font-mono tabular-nums whitespace-nowrap leading-none -mt-0.5 max-w-full truncate">
                          {hvacPower === true
                            ? 'Tap · Hold off'
                            : formatRemoteClimateSummary(remoteClimateConfig, tempUnit, {
                                hasHeatedWheel: equippedFeatures.has('heated_wheel'),
                                hasHeatedSeats: equippedFeatures.has('heated_seats'),
                                hasVentilatedSeats: equippedFeatures.has('ventilated_seats'),
                              })}
                        </span>
                      )}
                      {renderAvailabilityPill(remoteClimateAvail, true)}
                      {powerGate.isGated && powerGate.shortBadgeText && (
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            (onNavigateToPowerSettings || onNavigateToSettings)?.();
                          }}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] leading-tight font-semibold border transition cursor-pointer ${
                            powerGate.is12vGated
                              ? 'bg-danger-soft text-danger border-danger/45 hover:bg-danger/20'
                              : 'bg-warning-soft text-warning-soft-foreground border-warning/45 hover:bg-warning/20'
                          }`}
                          title={powerGate.badgeText || powerGate.shortBadgeText}
                        >
                          <BatteryWarning className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate max-w-[125px]">{powerGate.shortBadgeText}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* 4. Sunroof (Hold to open/close; tap to close when open, or open controls when closed) */}
                  {dockVisibility.showSunroof && (
                    <div className="relative flex w-full flex-col items-center gap-1.5 min-w-0">
                      <Tooltip>
                        <Tooltip.Trigger>
                          <div className="relative mt-2 mb-2 flex items-center justify-center sm:mt-[6px] sm:mb-2">
                            <HoldRing progress={sunroofHoldProgress} color="var(--accent)" glow="var(--accent)" />
                            <button
                              type="button"
                              id="quick-sunroof-btn"
                              disabled={!sunroofAvail.available}
                              aria-label={
                                !sunroofAvail.available
                                  ? 'Sunroof unavailable'
                                  : isSunroofOpen
                                    ? 'Sunroof open. Tap to close, hold to toggle'
                                    : `Sunroof closed. Hold to ${getSunroofModeLabel(sunroofDefaultMode).toLowerCase()}`
                              }
                              aria-pressed={isSunroofOpen}
                              onClick={() => clickSunroof()}
                              onPointerDown={() => startSunroofHold()}
                              onPointerUp={() => endSunroofHold(true)}
                              onPointerLeave={() => endSunroofHold(false)}
                              onPointerCancel={() => endSunroofHold(false)}
                              onBlur={() => endSunroofHold(false)}
                              onKeyDown={(e) => {
                                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                                  e.preventDefault();
                                  startSunroofHold();
                                }
                              }}
                              onKeyUp={(e) => {
                                if (e.key === ' ' || e.key === 'Enter') {
                                  e.preventDefault();
                                  endSunroofHold(true);
                                }
                              }}
                              onContextMenu={(e) => e.preventDefault()}
                              className={`w-11 h-11 sm:w-14 sm:h-14 rounded-full flex items-center justify-center transition duration-150 select-none touch-pan-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                !sunroofAvail.available
                                  ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                                  : isSunroofOpen
                                    ? `cursor-pointer bg-warning-soft text-warning-soft-foreground border border-warning/60 dash-tactile-raised-accent ${sunroofHoldPressed ? 'scale-110' : ''}`
                                    : `cursor-pointer dash-tactile-icon-btn text-foreground ${sunroofHoldPressed ? 'scale-110' : ''}`
                              }`}
                            >
                              <SunroofIcon className="w-5 h-5" />
                            </button>
                          </div>
                        </Tooltip.Trigger>
                        <Tooltip.Content className="px-2.5 py-1 text-xs rounded-md bg-overlay border border-border text-overlay-foreground shadow-overlay z-50">
                          {isSunroofOpen
                            ? 'Tap to close the sunroof · Hold also closes'
                            : `Tap for sunroof controls · Hold to ${getSunroofModeLabel(sunroofDefaultMode).toLowerCase()}`}
                        </Tooltip.Content>
                      </Tooltip>
                      <span className={`text-[11px] font-medium whitespace-nowrap ${!sunroofAvail.available ? 'text-muted opacity-60' : sunroofHoldDone ? 'text-success' : isSunroofOpen ? 'text-foreground font-semibold' : 'text-muted'} ${sunroofHoldProgress > 0 ? 'quick-hold-label' : ''}`}>
                        {sunroofHoldProgress > 0 ? 'Keep holding…' : sunroofHoldDone ? 'Done' : 'Sunroof'}
                      </span>
                      {sunroofHoldProgress > 0 && <HoldBubble />}
                      {sunroofAvail.available && (
                        sunroofHoldProgress > 0 ? (
                          <span className="quick-sublabel text-muted whitespace-nowrap leading-none -mt-0.5">
                            {formatSunroofButtonSublabel(sunroofState, sunroofDefaultMode, true)}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setActiveOverlay('sunroof')}
                            aria-label="Open sunroof controls"
                            title="Sunroof controls"
                            className="quick-controls-link inline-flex min-h-6 -my-1 items-center gap-0.5 rounded-full px-1.5 text-muted hover:text-foreground hover:bg-surface-tertiary/70 transition-colors cursor-pointer whitespace-nowrap leading-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                          >
                            <span>{formatSunroofButtonSublabel(sunroofState, sunroofDefaultMode, false)}</span>
                            <ChevronDown className="w-2.5 h-2.5" aria-hidden="true" />
                          </button>
                        )
                      )}
                      {renderAvailabilityPill(sunroofAvail, true)}
                    </div>
                  )}

                  {/* 5. Liftgate / Trunk (Hold to open; close remotely outside US-market trims) */}
                  <div className="relative flex w-full flex-col items-center gap-1.5 min-w-0">
                    <div className="relative mt-2 mb-2 flex items-center justify-center sm:mt-[6px] sm:mb-2">
                      <HoldRing progress={trunkHoldProgress} color="var(--accent)" glow="var(--accent)" />
                      <button
                        type="button"
                        id="quick-trunk-btn"
                        disabled={!trunkAvail.available}
                        aria-label={
                          !trunkAvail.available
                            ? 'Liftgate unavailable'
                            : trunkOpen
                              ? trunkClosing
                                ? 'Liftgate closing'
                                : trunkRemoteCloseAllowed
                                  ? 'Liftgate open. Tap to close'
                                  : 'Liftgate open. Close by hand'
                              : 'Liftgate closed. Hold to open'
                        }
                        aria-pressed={trunkOpen}
                        onClick={() => clickTrunk()}
                        onPointerDown={() => startTrunkHold()}
                        onPointerUp={() => endTrunkHold(true)}
                        onPointerLeave={() => endTrunkHold(false)}
                        onPointerCancel={() => endTrunkHold(false)}
                        onBlur={() => endTrunkHold(false)}
                        onKeyDown={(e) => {
                          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                            e.preventDefault();
                            startTrunkHold();
                          }
                        }}
                        onKeyUp={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault();
                            endTrunkHold(true);
                          }
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                        className={`w-11 h-11 sm:w-14 sm:h-14 rounded-full flex items-center justify-center transition duration-150 select-none touch-pan-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                          !trunkAvail.available
                            ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                            : trunkOpen
                              ? `cursor-pointer bg-warning-soft text-warning-soft-foreground border border-warning/60 dash-tactile-raised-accent ${trunkHoldPressed ? 'scale-110' : ''}`
                              : `cursor-pointer dash-tactile-icon-btn text-foreground ${trunkHoldPressed ? 'scale-110' : ''}`
                        }`}
                        title={
                          !trunkAvail.available
                            ? trunkAvail.dimmedReason
                            : trunkOpen
                              ? trunkClosing
                                ? 'Closing the liftgate'
                                : trunkRemoteCloseAllowed
                                  ? 'Tap to close the liftgate'
                                  : 'Close the liftgate by hand'
                              : 'Hold to open the liftgate'
                        }
                      >
                        <ChevronUp className={`w-5 h-5 transition-transform ${trunkOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </div>
                    <span className={`text-[11px] font-medium whitespace-nowrap ${!trunkAvail.available ? 'text-muted opacity-60' : trunkHoldDone ? 'text-success' : trunkOpen ? 'text-foreground font-semibold' : 'text-muted'} ${trunkHoldProgress > 0 ? 'quick-hold-label' : ''}`}>
                      {trunkHoldProgress > 0 ? 'Keep holding…' : trunkHoldDone ? 'Done' : trunkOpen ? 'Trunk Open' : 'Liftgate'}
                    </span>
                    {trunkHoldProgress > 0 && <HoldBubble />}
                    {trunkAvail.available && (
                      <span className="quick-sublabel text-muted whitespace-nowrap leading-none -mt-0.5">
                        {trunkClosing || trunkHoldProgress > 0
                          ? trunkOpen ? 'Closing…' : 'Opening…'
                          : trunkOpen
                            ? trunkRemoteCloseAllowed ? 'Tap close' : 'Close by hand'
                            : 'Hold open'}
                      </span>
                    )}
                    {renderAvailabilityPill(trunkAvail, true)}
                  </div>

                  {/* 6. Charge Port (Hold to open/close; tap to close when open; Start/Stop charging when plugged in; hidden when not parked) */}
                  {dockVisibility.showChargePort && (
                    <div className="relative flex w-full flex-col items-center gap-1.5 min-w-0">
                      <div className="relative mt-2 mb-2 flex items-center justify-center sm:mt-[6px] sm:mb-2">
                        <HoldRing progress={portHoldProgress} color="var(--accent)" glow="var(--accent)" />
                        <button
                          type="button"
                          id="quick-charge-port-btn"
                          disabled={chargePortActionDisabled}
                          aria-label={chargePortAriaLabel}
                          aria-pressed={chargePortChargeMode ? isCharging : chargePortOpen}
                          onClick={() => clickPort()}
                          onPointerDown={() => startPortHold()}
                          onPointerUp={() => endPortHold(true)}
                          onPointerLeave={() => endPortHold(false)}
                          onPointerCancel={() => endPortHold(false)}
                          onBlur={() => endPortHold(false)}
                          onKeyDown={(e) => {
                            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                              e.preventDefault();
                              startPortHold();
                            }
                          }}
                          onKeyUp={(e) => {
                            if (e.key === ' ' || e.key === 'Enter') {
                              e.preventDefault();
                              endPortHold(true);
                            }
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                          className={`w-11 h-11 sm:w-14 sm:h-14 rounded-full flex items-center justify-center transition duration-150 select-none touch-pan-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                            !chargePortActionAvail.available || chargePortBusy
                              ? 'opacity-60 pointer-events-none bg-surface-secondary text-muted border border-border'
                              : chargePortChargeMode
                                ? chargePortActionMode === 'stop'
                                  ? `cursor-pointer bg-warning-soft text-warning-soft-foreground border border-warning/60 dash-tactile-raised-accent ${portHoldPressed ? 'scale-110' : ''}`
                                  : `cursor-pointer bg-success-soft text-success-soft-foreground border border-success/60 dash-tactile-raised-accent ${portHoldPressed ? 'scale-110' : ''}`
                                : chargePortOpen
                                  ? `cursor-pointer bg-warning-soft text-warning-soft-foreground border border-warning/60 dash-tactile-raised-accent ${portHoldPressed ? 'scale-110' : ''}`
                                  : `cursor-pointer dash-tactile-icon-btn text-foreground ${portHoldPressed ? 'scale-110' : ''}`
                          }`}
                          title={chargePortTitle}
                        >
                          {chargePortChargeMode ? (
                            chargePortActionMode === 'stop' ? (
                              <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                            ) : (
                              <Play className="w-5 h-5 fill-current" aria-hidden="true" />
                            )
                          ) : (
                            <PlugZap className="w-5 h-5" />
                          )}
                        </button>
                      </div>
                      <span className={`text-[11px] font-medium whitespace-nowrap ${!chargePortActionAvail.available ? 'text-muted opacity-60' : chargePortChargeMode ? chargePortActionMode === 'start' ? 'text-success font-semibold' : 'text-foreground font-semibold' : portHoldDone ? 'text-success' : 'text-muted'} ${portHoldProgress > 0 ? 'quick-hold-label' : ''}`}>
                        {chargePortMainLabel}
                      </span>
                      {portHoldProgress > 0 && <HoldBubble />}
                      {chargePortActionAvail.available && (
                        <span className="quick-sublabel text-muted whitespace-nowrap leading-none -mt-0.5">
                          {chargePortChargeMode
                            ? 'Charging'
                            : portHoldProgress > 0
                              ? chargePortOpen ? 'Closing…' : 'Opening…'
                              : chargePortOpen ? 'Tap close' : 'Hold open'}
                        </span>
                      )}
                      {renderAvailabilityPill(chargePortActionAvail, true)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </Card>

          {/* SQUARES: CLIMATE (LEFT) & CHARGING (RIGHT) */}
          <div className="grid grid-cols-2 gap-3.5 sm:gap-4">
            {/* LEFT SQUARE: CLIMATE (Tap opens full Climate overlay) */}
            <div
              id="climate-summary-square"
              className="rounded-3xl dash-tactile-card dash-tactile-card-interactive flex flex-col justify-between p-4 sm:p-5 min-h-[176px]"
            >
              <button
                type="button"
                onClick={() => setActiveOverlay('climate')}
                className="w-full text-left space-y-2.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-xl"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${isCabinClimateActive
                        ? isCoolingBanner
                          ? 'border bg-accent-soft text-accent border-accent/45 dash-tactile-raised-accent'
                          : 'border bg-warning-soft text-warning border-warning/45 dash-tactile-raised-accent'
                        : 'dash-tactile-badge text-muted'
                        }`}
                    >
                      <Wind className="w-4 h-4" />
                    </span>
                    <span className="text-sm font-bold text-foreground truncate">Climate</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted shrink-0" />
                </div>

                <div>
                  <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums tracking-tight text-foreground leading-none">
                    {driverTemp !== null
                      ? isSingleTempLayout || passengerTemp === null || passengerTemp === driverTemp
                        ? `${driverTemp}°${tempUnit}`
                        : `${driverTemp}° / ${passengerTemp}°`
                      : ''}
                  </div>
                  <p className="text-xs text-muted mt-1.5 leading-snug">
                    {[
                      isCabinClimateActive ? 'Running' : 'Standby',
                      ambientTempC !== null ? `Outside ${displayAmbient}` : null,
                      heatActive === true ? 'Heat' : acActive === true ? 'A/C' : null,
                      driverSeat && driverSeat !== 'off' ? 'Seat' : null,
                      steeringWheelHeat && steeringWheelHeat !== 'off' ? 'Wheel' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </button>

              <div className="pt-3 mt-2 border-t border-separator/60 flex items-center justify-between gap-2 flex-wrap">
                <div className={`flex items-center gap-2 ${!driverTempAvail.available ? 'opacity-50 pointer-events-none' : ''}`}>
                  <button
                    type="button"
                    disabled={!driverTempAvail.available}
                    onClick={() => adjustTemp(true, -1)}
                    aria-label="Decrease target temperature"
                    className="w-10 h-10 rounded-full dash-tactile-icon-btn flex items-center justify-center text-foreground cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!driverTempAvail.available}
                    onClick={() => adjustTemp(true, 1)}
                    aria-label="Increase target temperature"
                    className="w-10 h-10 rounded-full dash-tactile-icon-btn flex items-center justify-center text-foreground cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                {!driverTempAvail.available ? (
                  renderAvailabilityPill(driverTempAvail, true)
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveOverlay('climate')}
                    className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full dash-tactile-btn text-xs font-semibold text-foreground cursor-pointer whitespace-nowrap"
                  >
                    <span>Open</span>
                  </button>
                )}
              </div>
            </div>

            {/* RIGHT SQUARE: CHARGING & ENERGY (Tap opens full Charging overlay) */}
            <div
              id="energy-summary-square"
              className="rounded-3xl dash-tactile-card dash-tactile-card-interactive flex flex-col justify-between p-4 sm:p-5 min-h-[176px]"
            >
              <button
                type="button"
                onClick={() => setActiveOverlay('charging')}
                className="w-full text-left space-y-2.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-xl"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${isCharging
                        ? 'border bg-success-soft text-success border-success/45 dash-tactile-raised-accent'
                        : 'dash-tactile-badge text-success'
                        }`}
                    >
                      <BatteryCharging className="w-4 h-4" />
                    </span>
                    <span className="text-sm font-bold text-foreground truncate">Energy</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted shrink-0" />
                </div>

                <div>
                  <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums tracking-tight text-foreground leading-none">
                    {soc !== null ? `${soc}%` : '--%'}
                  </div>
                  <p className="text-xs text-muted mt-1.5 font-mono tabular-nums leading-snug">
                    {[
                      isCharging ? 'Charging' : `AC Max: ${acChargeLimit ?? "--"}%`,
                      formattedDte || (isCharging ? null : `DC Max: ${dcChargeLimit ?? "--"}%`),
                      (powerGate.hasValid12vReading && powerGate.vbatVolts !== null ? powerGate.vbatVolts : aux12V) !== null
                        ? `12V: ${(powerGate.hasValid12vReading && powerGate.vbatVolts !== null ? powerGate.vbatVolts : aux12V)!.toFixed(1)}V`
                        : null
                    ]
                      .filter((item): item is string => Boolean(item))
                      .map((item, index, items) => (
                        <React.Fragment key={item}>
                          <span className="whitespace-nowrap">
                            {item}
                            {index < items.length - 1 ? ' ·' : ''}
                          </span>
                          {index < items.length - 1 ? ' ' : null}
                        </React.Fragment>
                      ))}
                  </p>
                  {powerGate.isGated && powerGate.badgeText && (
                    <div
                      className={`mt-2 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border max-w-full ${
                        powerGate.is12vGated
                          ? 'bg-danger-soft text-danger border-danger/40'
                          : 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                      }`}
                      title={powerGate.badgeText}
                    >
                      <BatteryWarning className="w-3 h-3 shrink-0" />
                      <span className="truncate">{powerGate.badgeText}</span>
                    </div>
                  )}
                </div>
              </button>

              <div className="pt-3 mt-2 border-t border-separator/60 space-y-2">
                <div className="relative w-full h-1.5 rounded-full dash-tactile-well overflow-hidden">
                  <div
                    className={`h-full rounded-full transition duration-300 ${isCharging ? 'bg-success charge-bar-active' : 'bg-accent'}`}
                    style={{ width: `${Math.min(100, Math.max(0, soc ?? 0))}%` }}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute top-0 bottom-0 w-0.5 bg-foreground/60"
                    style={{ left: `${Math.min(99, acChargeLimit ?? 80)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted font-mono tabular-nums truncate">
                    {batteryMinTempC !== null && batteryMaxTempC !== null
                      ? `${batteryMinTempC}–${batteryMaxTempC}°C`
                      : 'Battery pack'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveOverlay('charging')}
                    className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full dash-tactile-btn text-xs font-semibold text-foreground cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>Open</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* SECONDARY ROWS BELOW THE 2 SQUARES */}
          <div className="rounded-3xl dash-tactile-card divide-y divide-separator/80 overflow-hidden">
            {/* Ambient Mood Lighting Row (Opens Overlay) */}
            <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5">
              <button
                type="button"
                id="ambient-lighting-row-btn"
                onClick={() => setActiveOverlay('ambient')}
                className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-xl py-0.5"
              >
                <span
                  className="w-9 h-9 rounded-full dash-tactile-badge flex items-center justify-center shrink-0"
                  style={{
                    boxShadow:
                      ambientBrightness && ambientBrightness > 0
                        ? `0 0 10px -2px color-mix(in oklab, ${activeColorHex} 50%, transparent)`
                        : undefined,
                  }}
                >
                  <span
                    className="w-4 h-4 rounded-full"
                    style={{
                      backgroundColor: activeColorHex,
                      opacity: ambientBrightness === 0 ? 0.45 : 0.92,
                    }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-foreground">Ambient lighting</div>
                  <div className="text-xs text-muted leading-snug break-words">
                    {ambientColor ? ambientColor.replace(/^Color \d+:\s*/i, '') : 'Default'} ·{' '}
                    {ambientBrightness === null ? '--' : ambientBrightness === 0 ? 'Off' : `${ambientBrightness * 10}%`}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-muted shrink-0" />
              </button>

              <div className="flex items-center gap-2 shrink-0">
                {renderAvailabilityPill(ambientBrightnessAvail, true)}
                <button
                  type="button"
                  id="ambient-light-power-toggle"
                  disabled={!ambientBrightnessAvail.available}
                  onClick={() => { if (ambientBrightnessAvail.available) handleToggleAmbientPower(); }}
                  style={
                    ambientBrightnessAvail.available && ambientBrightness !== null && ambientBrightness > 0
                      ? {
                          borderColor: `color-mix(in oklab, ${activeColorHex} 45%, var(--tactile-btn-rim-top, var(--border)))`,
                          background: `color-mix(in oklab, ${activeColorHex} 14%, var(--tactile-btn-bg, var(--surface-secondary)))`,
                        }
                      : undefined
                  }
                  className={`inline-flex items-center gap-2 px-4 min-h-[38px] rounded-full text-xs font-bold transition shrink-0 ${
                    !ambientBrightnessAvail.available
                      ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                      : ambientBrightness !== null && ambientBrightness > 0
                      ? 'cursor-pointer border text-foreground dash-tactile-raised-accent'
                      : 'cursor-pointer dash-tactile-btn text-foreground/85 hover:text-foreground'
                  }`}
                >
                  {ambientBrightness !== null && ambientBrightness > 0 && (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: activeColorHex }}
                    />
                  )}
                  <span>{ambientBrightness !== null && ambientBrightness > 0 ? 'On' : 'Off'}</span>
                </button>
              </div>
            </div>

            {/* Closures & Tire Pressure Summary Row */}
            <div className="w-full flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 text-left">
              <div className="min-w-0">
                <div className="text-sm font-bold text-foreground">Doors, trunk and tires</div>
                <div className="text-xs text-muted leading-snug break-words font-mono tabular-nums">
                  {openClosureCount > 0 ? `${openClosureLabels.join(' · ')} open` : 'All doors and flaps closed'}
                  {tpms.fl !== null || tpms.fr !== null || tpms.rl !== null || tpms.rr !== null
                    ? ` · Tire pressure ${tpms.fl ?? '--'}/${tpms.fr ?? '--'}/${tpms.rl ?? '--'}/${tpms.rr ?? '--'} PSI`
                    : ''}
                </div>
              </div>
              <span className={`text-xs font-semibold whitespace-nowrap shrink-0 ${openClosureCount > 0 ? 'text-warning' : 'text-muted'}`}>
                {openClosureCount > 0 ? `${openClosureCount} Open` : 'Closed'}
              </span>
            </div>

            {/* Last Known Location Row (shown when phone has published a fix) */}
            {vehicleLocation && (
              <div
                data-testid="dashboard-location-row"
                className="w-full flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 text-left"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span
                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                      isLocationFresh(vehicleLocation)
                        ? 'border bg-accent-soft border-accent/45 text-accent dash-tactile-raised-accent'
                        : 'dash-tactile-badge text-muted'
                    }`}
                  >
                    <MapPin className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-foreground flex items-center gap-2">
                      <span>Location</span>
                      <span className="text-[11px] font-medium text-muted">
                        {formatLocationAge(vehicleLocation)}
                      </span>
                    </div>
                    <div className="text-xs text-muted leading-snug break-words font-mono tabular-nums">
                      {formatCoordinates(vehicleLocation.lat, vehicleLocation.lon, 5)}
                      {vehicleLocation.accuracyM !== undefined ? ` · ±${vehicleLocation.accuracyM}m` : ''}
                    </div>
                  </div>
                </div>
                <a
                  href={buildExternalMapsUrl(vehicleLocation.lat, vehicleLocation.lon)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open last known vehicle location in Maps"
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-full text-xs font-semibold dash-tactile-btn text-foreground shrink-0 whitespace-nowrap"
                >
                  <span>Maps</span>
                  <ExternalLink className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIVIAN-STYLE FULL OVERLAY MODAL FOR CLIMATE / CHARGING / AMBIENT */}
      <Modal
        isOpen={activeOverlay !== null}
        onOpenChange={open => {
          if (!open) setActiveOverlay(null);
        }}
      >
        <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-sm">
          <ModalContainer placement="center" scroll="inside" className="p-2 sm:p-6 justify-end sm:justify-center items-center">
            <ModalDialog className="relative w-full max-w-xl rounded-t-3xl sm:rounded-3xl border text-foreground overflow-hidden my-0 sm:my-auto p-0 flex flex-col max-h-[88vh]">
              <ModalHeader className="px-5 py-4 pr-16 border-b border-separator/70 bg-transparent flex flex-row items-center gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${activeOverlay === 'charging'
                      ? isCharging
                        ? 'bg-success-soft text-success border border-success/45 dash-tactile-raised-accent'
                        : 'dash-tactile-badge text-success'
                      : activeOverlay === 'climate' || activeOverlay === 'remote_climate'
                        ? (activeOverlay === 'climate' ? isCabinClimateActive : hvacPower === true)
                          ? isCoolingBanner
                            ? 'bg-accent-soft text-accent border border-accent/45 dash-tactile-raised-accent'
                            : 'bg-warning-soft text-warning border border-warning/45 dash-tactile-raised-accent'
                          : 'dash-tactile-badge text-muted'
                        : activeOverlay === 'windows'
                          ? anyWindowOpen
                            ? 'bg-warning-soft text-warning-soft-foreground border border-warning/45 dash-tactile-raised-accent'
                            : 'dash-tactile-badge text-accent'
                          : activeOverlay === 'sunroof'
                            ? isSunroofOpen
                              ? 'bg-warning-soft text-warning-soft-foreground border border-warning/45 dash-tactile-raised-accent'
                              : 'dash-tactile-badge text-accent'
                            : 'dash-tactile-badge text-accent'
                      }`}
                  >
                    {activeOverlay === 'charging' ? (
                      <BatteryCharging className="w-5 h-5" />
                    ) : activeOverlay === 'climate' || activeOverlay === 'remote_climate' ? (
                      <Wind className="w-5 h-5" />
                    ) : activeOverlay === 'windows' ? (
                      <FrontWindowsIcon className="w-5 h-5" />
                    ) : activeOverlay === 'sunroof' ? (
                      <SunroofIcon className="w-5 h-5" />
                    ) : (
                      <Sparkles className="w-5 h-5" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <ModalHeading className="text-base font-bold text-foreground truncate">
                      {activeOverlay === 'charging'
                        ? 'Energy & Charging'
                        : activeOverlay === 'remote_climate'
                          ? 'Remote Climate'
                          : activeOverlay === 'climate'
                            ? 'Cabin Climate & Comfort'
                            : activeOverlay === 'windows'
                              ? 'Front Windows'
                              : activeOverlay === 'sunroof'
                                ? 'Sunroof'
                                : 'Ambient lighting'}
                    </ModalHeading>
                    <p className="text-xs text-muted truncate">
                      {activeOverlay === 'charging'
                        ? isCharging
                          ? (chargeType === 'dc' ? 'DC fast charge' : chargeType === 'ac' ? 'AC charge' : 'Charging')
                          : formattedDte
                            ? `Est. range ${formattedDte} · Traction battery and 12V battery`
                            : 'Traction battery and 12V battery'
                        : activeOverlay === 'remote_climate'
                          ? hvacPower === true
                            ? 'Running · Settings locked until you start again'
                            : 'Tap Start now, or hold the EV button anytime'
                          : activeOverlay === 'climate'
                            ? `Outside ${displayAmbient} · ${isCabinClimateActive ? 'Climate on' : 'Standby'}`
                            : activeOverlay === 'windows'
                              ? anyWindowOpen
                                ? 'Hold button to close both front windows'
                                : `Hold button to open (${getWindowPresetLabel(windowDefaultPreset)})`
                              : activeOverlay === 'sunroof'
                                ? isSunroofOpen
                                  ? 'Hold button to close sunroof'
                                  : `Hold button to ${getSunroofModeLabel(sunroofDefaultMode).toLowerCase()}`
                                : ambientColor
                                  ? ambientColor.replace(/^Color \d+:\s*/i, '')
                                  : 'Cabin lighting'}
                    </p>
                  </div>
                </div>
              </ModalHeader>

              <button
                type="button"
                onClick={() => setActiveOverlay(null)}
                aria-label="Close overlay"
                className="absolute top-4 right-4 z-20 w-10 h-10 rounded-full dash-tactile-icon-btn flex items-center justify-center text-muted hover:text-foreground cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>

              <ModalBody className="m-0 p-0 overflow-y-auto">
                {activeOverlay === 'remote_climate' && (() => {
                  const hasHeatedWheel = equippedFeatures.has('heated_wheel');
                  const hasHeatedSeats = equippedFeatures.has('heated_seats');
                  const hasVentilatedSeats = equippedFeatures.has('ventilated_seats');
                  const remoteFeatOpts = { hasHeatedWheel, hasHeatedSeats, hasVentilatedSeats };
                  const remainingSec = activeRemoteSession
                    ? Math.max(
                        0,
                        activeRemoteSession.settings.durationMinutes * 60 -
                          Math.floor((sessionNowMs - activeRemoteSession.startedAtMs) / 1000)
                      )
                    : null;
                  const activeLatchedTemp =
                    driverTemp !== null
                      ? `${driverTemp}°${tempUnit}`
                      : activeRemoteSession
                        ? formatRemoteClimateTemp(activeRemoteSession.settings.tempC, tempUnit)
                        : formatRemoteClimateTemp(remoteClimateConfig.tempC, tempUnit);
                  const wheelIsOn = steeringWheelHeat !== null && steeringWheelHeat !== 'off';

                  return (
                    <div id="remote-climate-sheet" className="p-5 space-y-4">
                      {!remoteClimateAvail.available && (
                        <div className="p-3 rounded-xl bg-warning-soft/50 border border-warning/40 flex flex-wrap items-center justify-between gap-2 text-xs text-warning-soft-foreground">
                          <span className="flex items-center gap-2 font-medium">
                            <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                            <span>Remote climate is not available ({remoteClimateAvail.dimmedReason || 'Needs M-CAN + I-CAN'}).</span>
                          </span>
                          {onNavigateToSettings && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveOverlay(null);
                                onNavigateToSettings();
                              }}
                              className="px-3 py-1 rounded-full bg-warning-soft/70 hover:bg-warning-soft border border-warning/45 text-warning-soft-foreground font-semibold text-[11px] cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                            >
                              Bus wiring settings
                            </button>
                          )}
                        </div>
                      )}

                      {hvacPower === true ? (
                        <div className="space-y-4">
                          <div className="p-4 rounded-2xl dash-tactile-well space-y-3">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-success-soft text-success-soft-foreground border border-success/40">
                                  <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" aria-hidden="true" />
                                  Running
                                </span>
                                {ambientTempC !== null && (
                                  <span className="text-xs text-muted font-mono tabular-nums">
                                    Outside {displayAmbient}
                                  </span>
                                )}
                              </div>
                              {remainingSec !== null && (
                                <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold tabular-nums text-foreground">
                                  <Timer className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
                                  {formatRemainingCountdown(remainingSec)} left
                                </span>
                              )}
                            </div>

                            <div className="flex items-baseline justify-between gap-3 pt-1">
                              <div>
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted block">
                                  Set temperature
                                </span>
                                <span className="text-3xl font-bold font-mono tabular-nums text-foreground">
                                  {activeLatchedTemp}
                                </span>
                              </div>
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {activeRemoteSession?.settings.frontDefrost && (
                                  <span className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-warning-soft text-warning-soft-foreground border border-warning/35">
                                    Front Defrost
                                  </span>
                                )}
                                {activeRemoteSession?.settings.rearDefrost && (
                                  <span className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-warning-soft text-warning-soft-foreground border border-warning/35">
                                    Rear &amp; Mirrors
                                  </span>
                                )}
                                {hasHeatedWheel && (wheelIsOn || activeRemoteSession?.settings.steeringHeat) && (
                                  <span className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-warning-soft text-warning-soft-foreground border border-warning/35">
                                    Heated Wheel
                                  </span>
                                )}
                                {([
                                  { label: 'Driver', level: activeRemoteSession?.settings.driverSeat, isRear: false },
                                  { label: 'Pass', level: activeRemoteSession?.settings.passengerSeat, isRear: false },
                                  { label: 'RL', level: activeRemoteSession?.settings.rearLeftSeat, isRear: true },
                                  { label: 'RR', level: activeRemoteSession?.settings.rearRightSeat, isRear: true },
                                ] as const)
                                  .filter(s => s.level && s.level !== 'none')
                                  .map(s => {
                                    const isCool = s.level!.startsWith('cool_');
                                    return (
                                      <span
                                        key={s.label}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                                          isCool
                                            ? 'bg-accent-soft text-accent-soft-foreground border-accent/35'
                                            : 'bg-warning-soft text-warning-soft-foreground border-warning/35'
                                        }`}
                                      >
                                        {s.label} {formatRemoteClimateSeatLevel(s.level, s.isRear)}
                                      </span>
                                    );
                                  })}
                              </div>
                            </div>

                            <p className="text-xs text-muted border-t border-separator/60 pt-2.5">
                              Temperature and defrost are fixed when the session starts.
                            </p>
                          </div>

                          {hasHeatedWheel && (
                            <div className="space-y-2">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted block">
                                Change while running
                              </span>
                              <button
                                type="button"
                                id="remote-climate-live-wheel-btn"
                                aria-pressed={wheelIsOn}
                                onClick={cycleSteeringHeat}
                                className={`w-full min-h-[48px] px-4 py-2.5 rounded-2xl flex items-center justify-between gap-3 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                  wheelIsOn
                                    ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-foreground'
                                }`}
                              >
                                <span className="flex items-center gap-2.5 text-sm font-semibold">
                                  <HeatedWheelIcon className="w-5 h-5 shrink-0" />
                                  <span>Heated Steering Wheel</span>
                                </span>
                                <span className="text-xs font-bold uppercase tracking-wide">
                                  {wheelIsOn ? 'On' : 'Off'}
                                </span>
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {/* Quick Presets */}
                          <div className="space-y-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted block">
                              Quick Presets
                            </span>
                            <div className="grid grid-cols-3 gap-2">
                              {REMOTE_CLIMATE_PRESETS.map(preset => {
                                const isSelected = matchesRemoteClimatePreset(
                                  remoteClimateConfig,
                                  preset.settings,
                                  remoteFeatOpts
                                );
                                return (
                                  <button
                                    key={preset.id}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() =>
                                      updateRemoteClimateConfig(
                                        sanitizeRemoteClimateSettings(preset.settings, remoteFeatOpts)
                                      )
                                    }
                                    className={`min-h-[40px] px-3 py-2 rounded-full text-xs font-semibold transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                      isSelected
                                        ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                        : 'dash-tactile-btn text-foreground/90 hover:text-foreground'
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Target Temperature Stepper */}
                          <div className="p-4 rounded-2xl dash-tactile-well">
                            <div className="flex items-center justify-between gap-2 mb-3">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                                Target Temperature
                              </span>
                              {ambientTempC !== null && (
                                <span className="text-xs font-mono tabular-nums text-muted">
                                  Outside {displayAmbient}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center justify-center gap-6">
                              <button
                                type="button"
                                id="remote-climate-temp-down"
                                aria-label="Decrease remote climate temperature"
                                onClick={() =>
                                  updateRemoteClimateConfig(prev => ({
                                    ...prev,
                                    tempC: stepRemoteClimateTempC(prev.tempC, -1, tempUnit),
                                  }))
                                }
                                className="min-w-[44px] min-h-[44px] rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                              >
                                <Minus className="w-4 h-4" />
                              </button>
                              <span className="text-4xl font-bold font-mono tabular-nums tracking-tight text-foreground min-w-[96px] text-center">
                                {formatRemoteClimateTemp(remoteClimateConfig.tempC, tempUnit)}
                              </span>
                              <button
                                type="button"
                                id="remote-climate-temp-up"
                                aria-label="Increase remote climate temperature"
                                onClick={() =>
                                  updateRemoteClimateConfig(prev => ({
                                    ...prev,
                                    tempC: stepRemoteClimateTempC(prev.tempC, 1, tempUnit),
                                  }))
                                }
                                className="min-w-[44px] min-h-[44px] rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                              >
                                <Plus className="w-4 h-4" />
                              </button>
                            </div>
                          </div>

                          {/* Start Options */}
                          <div className="space-y-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted block">
                              Start Options
                            </span>
                            <div className={`grid gap-2 ${hasHeatedWheel ? 'grid-cols-3' : 'grid-cols-2'}`}>
                              <button
                                type="button"
                                id="remote-climate-opt-front-defrost"
                                aria-pressed={remoteClimateConfig.frontDefrost}
                                onClick={() =>
                                  updateRemoteClimateConfig(prev => ({
                                    ...prev,
                                    frontDefrost: !prev.frontDefrost,
                                  }))
                                }
                                className={`min-h-[60px] px-2.5 py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                  remoteClimateConfig.frontDefrost
                                    ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                              >
                                <FrontDefrostIcon className="w-5 h-5" />
                                <span className="leading-tight text-center">Front Defrost</span>
                              </button>

                              <button
                                type="button"
                                id="remote-climate-opt-rear-defrost"
                                aria-pressed={remoteClimateConfig.rearDefrost}
                                onClick={() =>
                                  updateRemoteClimateConfig(prev => ({
                                    ...prev,
                                    rearDefrost: !prev.rearDefrost,
                                  }))
                                }
                                className={`min-h-[60px] px-2.5 py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                  remoteClimateConfig.rearDefrost
                                    ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                              >
                                <RearDefrostIcon className="w-5 h-5" />
                                <span className="leading-tight text-center">Rear &amp; Mirrors</span>
                              </button>

                              {hasHeatedWheel && (
                                <button
                                  type="button"
                                  id="remote-climate-opt-steering-heat"
                                  aria-pressed={remoteClimateConfig.steeringHeat}
                                  onClick={() =>
                                    updateRemoteClimateConfig(prev => ({
                                      ...prev,
                                      steeringHeat: !prev.steeringHeat,
                                    }))
                                  }
                                  className={`min-h-[60px] px-2.5 py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                    remoteClimateConfig.steeringHeat
                                      ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                      : 'dash-tactile-btn text-muted hover:text-foreground'
                                  }`}
                                >
                                  <HeatedWheelIcon className="w-5 h-5" />
                                  <span className="leading-tight text-center">Heated Wheel</span>
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Seat Comfort Options (sent on M-CAN 0x4A2 D5/D6 at start) */}
                          {(hasHeatedSeats || hasVentilatedSeats) && (() => {
                            const heatBars = (lvl?: RemoteClimateSeatLevel, isRear = false): number => {
                              if (lvl === 'heat_high') return isRear ? 2 : 3;
                              if (lvl === 'heat_med') return 2;
                              if (lvl === 'heat_low') return 1;
                              return 0;
                            };
                            const coolBars = (lvl?: RemoteClimateSeatLevel): number => {
                              if (lvl === 'cool_high') return 3;
                              if (lvl === 'cool_med') return 2;
                              if (lvl === 'cool_low') return 1;
                              return 0;
                            };
                            const frontSeats: Array<{
                              key: 'driverSeat' | 'passengerSeat';
                              id: string;
                              label: string;
                            }> = [
                              { key: 'driverSeat', id: 'driver', label: 'Driver' },
                              { key: 'passengerSeat', id: 'passenger', label: 'Passenger' },
                            ];
                            const rearSeats: Array<{
                              key: 'rearLeftSeat' | 'rearRightSeat';
                              id: string;
                              label: string;
                            }> = [
                              { key: 'rearLeftSeat', id: 'rear-left', label: 'Rear Left' },
                              { key: 'rearRightSeat', id: 'rear-right', label: 'Rear Right' },
                            ];
                            return (
                              <div className="space-y-1.5">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted block">
                                  Seat Comfort
                                </span>
                                <div className="grid grid-cols-2 gap-2">
                                  {frontSeats.map(seat => {
                                    const lvl = remoteClimateConfig[seat.key] ?? 'none';
                                    const hBars = heatBars(lvl, false);
                                    const cBars = coolBars(lvl);
                                    return (
                                      <div
                                        key={seat.key}
                                        className="p-2.5 rounded-2xl dash-tactile-well space-y-2"
                                      >
                                        <div className="flex items-center justify-between gap-1.5">
                                          <span className="text-xs font-semibold text-foreground">
                                            {seat.label}
                                          </span>
                                          <span
                                            className={`text-[10px] font-mono font-semibold uppercase tracking-wider ${
                                              hBars > 0
                                                ? 'text-warning'
                                                : cBars > 0
                                                  ? 'text-accent'
                                                  : 'text-muted'
                                            }`}
                                          >
                                            {formatRemoteClimateSeatLevel(lvl, false)}
                                          </span>
                                        </div>
                                        <div
                                          className={`grid gap-1.5 ${
                                            hasHeatedSeats && hasVentilatedSeats ? 'grid-cols-2' : 'grid-cols-1'
                                          }`}
                                        >
                                          {hasHeatedSeats && (
                                            <button
                                              type="button"
                                              id={`remote-climate-seat-${seat.id}-heat`}
                                              aria-pressed={hBars > 0}
                                              aria-label={`${seat.label} seat heat (${formatRemoteClimateSeatLevel(lvl, false)})`}
                                              onClick={() =>
                                                updateRemoteClimateConfig(prev => ({
                                                  ...prev,
                                                  [seat.key]: cycleRemoteClimateSeatHeat(prev[seat.key], false),
                                                }))
                                              }
                                              className={`min-h-[38px] px-2 py-1.5 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                                hBars > 0
                                                  ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                                  : 'dash-tactile-btn text-muted hover:text-foreground'
                                              }`}
                                            >
                                              <Flame className="w-3.5 h-3.5" />
                                              <span className="flex items-center gap-0.5" aria-hidden="true">
                                                {[1, 2, 3].map(n => (
                                                  <span
                                                    key={n}
                                                    className={`w-2 h-1 rounded-full ${
                                                      hBars >= n ? 'bg-warning' : 'bg-foreground/15'
                                                    }`}
                                                  />
                                                ))}
                                              </span>
                                            </button>
                                          )}
                                          {hasVentilatedSeats && (
                                            <button
                                              type="button"
                                              id={`remote-climate-seat-${seat.id}-cool`}
                                              aria-pressed={cBars > 0}
                                              aria-label={`${seat.label} seat ventilation (${formatRemoteClimateSeatLevel(lvl, false)})`}
                                              onClick={() =>
                                                updateRemoteClimateConfig(prev => ({
                                                  ...prev,
                                                  [seat.key]: cycleRemoteClimateSeatCool(prev[seat.key]),
                                                }))
                                              }
                                              className={`min-h-[38px] px-2 py-1.5 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                                cBars > 0
                                                  ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                                  : 'dash-tactile-btn text-muted hover:text-foreground'
                                              }`}
                                            >
                                              <Snowflake className="w-3.5 h-3.5" />
                                              <span className="flex items-center gap-0.5" aria-hidden="true">
                                                {[1, 2, 3].map(n => (
                                                  <span
                                                    key={n}
                                                    className={`w-2 h-1 rounded-full ${
                                                      cBars >= n ? 'bg-accent' : 'bg-foreground/15'
                                                    }`}
                                                  />
                                                ))}
                                              </span>
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}

                                  {hasHeatedSeats &&
                                    rearSeats.map(seat => {
                                      const lvl = remoteClimateConfig[seat.key] ?? 'none';
                                      const hBars = heatBars(lvl, true);
                                      return (
                                        <button
                                          key={seat.key}
                                          type="button"
                                          id={`remote-climate-seat-${seat.id}-heat`}
                                          aria-pressed={hBars > 0}
                                          aria-label={`${seat.label} seat heat (${formatRemoteClimateSeatLevel(lvl, true)})`}
                                          onClick={() =>
                                            updateRemoteClimateConfig(prev => ({
                                              ...prev,
                                              [seat.key]: cycleRemoteClimateSeatHeat(prev[seat.key], true),
                                            }))
                                          }
                                          className={`min-h-[44px] px-3 py-2 rounded-2xl flex items-center justify-between gap-2 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                            hBars > 0
                                              ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                              : 'dash-tactile-btn text-muted hover:text-foreground'
                                          }`}
                                        >
                                          <span className="text-xs font-semibold">{seat.label}</span>
                                          <span className="flex items-center gap-1.5">
                                            <Flame className="w-3.5 h-3.5" />
                                            <span className="flex items-center gap-0.5" aria-hidden="true">
                                              {[1, 2].map(n => (
                                                <span
                                                  key={n}
                                                  className={`w-2 h-1 rounded-full ${
                                                    hBars >= n ? 'bg-warning' : 'bg-foreground/15'
                                                  }`}
                                                />
                                              ))}
                                            </span>
                                          </span>
                                        </button>
                                      );
                                    })}
                                </div>
                              </div>
                            );
                          })()}

                          {/* Auto-Stop Duration */}
                          <div className="space-y-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted block">
                              Auto-Stop Timer
                            </span>
                            <div className="grid grid-cols-4 gap-2">
                              {REMOTE_CLIMATE_DURATIONS.map(mins => {
                                const active = remoteClimateConfig.durationMinutes === mins;
                                return (
                                  <button
                                    key={mins}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() =>
                                      updateRemoteClimateConfig(prev => ({
                                        ...prev,
                                        durationMinutes: mins,
                                      }))
                                    }
                                    className={`min-h-[40px] px-2 py-2 rounded-full text-xs font-bold font-mono tabular-nums transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                      active
                                        ? 'dash-tactile-lock-active'
                                        : 'dash-tactile-btn text-foreground/90 hover:text-foreground'
                                    }`}
                                  >
                                    {mins}m
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Drive Start Handoff (Carry Over on EV Ready) */}
                          {(() => {
                            const handoff = normalizeRemoteClimateHandoff(
                              remoteClimateHandoff ?? systemStatus?.remote_climate_handoff ?? DEFAULT_REMOTE_CLIMATE_HANDOFF
                            );
                            const updateHandoff = (patch: Partial<RemoteClimateHandoffPreferences>) => {
                              onUpdateRemoteClimateHandoff?.(normalizeRemoteClimateHandoff({ ...handoff, ...patch }));
                            };
                            const splitItems: Array<{
                              key: keyof Omit<RemoteClimateHandoffPreferences, 'enabled'>;
                              label: string;
                              visible?: boolean;
                            }> = [
                              { key: 'temperature', label: 'Cabin Temp' },
                              { key: 'steering_heat', label: 'Heated Wheel', visible: hasHeatedWheel },
                              { key: 'seats', label: 'Seat Comfort' },
                              { key: 'rear_defrost', label: 'Rear & Mirrors' },
                              { key: 'front_defrost', label: 'Front Defrost' },
                            ];
                            return (
                              <div className="p-3.5 rounded-2xl dash-tactile-well space-y-3">
                                <div className="flex items-center justify-between gap-3">
                                  <div className="min-w-0">
                                    <span className="text-xs font-semibold text-foreground block">
                                      Keep Settings on Drive Start
                                    </span>
                                    <span className="text-[11px] text-muted leading-snug block mt-0.5">
                                      Re-apply remote climate automatically when you press Start (EV Ready).
                                    </span>
                                  </div>
                                  <Switch
                                    id="remote-climate-handoff-master"
                                    isSelected={handoff.enabled}
                                    isDisabled={!onUpdateRemoteClimateHandoff}
                                    onChange={(isSelected) => updateHandoff({ enabled: isSelected })}
                                    size="sm"
                                    aria-label="Keep remote climate settings on drive start"
                                  >
                                    <Switch.Content>
                                      <Switch.Control>
                                        <Switch.Thumb />
                                      </Switch.Control>
                                    </Switch.Content>
                                  </Switch>
                                </div>

                                {handoff.enabled && (
                                  <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-separator/40">
                                    {splitItems
                                      .filter(it => it.visible !== false)
                                      .map(it => {
                                        const active = handoff[it.key];
                                        return (
                                          <button
                                            key={it.key}
                                            id={`remote-climate-handoff-${it.key}`}
                                            type="button"
                                            aria-pressed={active}
                                            disabled={!onUpdateRemoteClimateHandoff}
                                            onClick={() => updateHandoff({ [it.key]: !active })}
                                            className={`min-h-[36px] px-2.5 py-1.5 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                              active
                                                ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                            }`}
                                          >
                                            <span className="truncate">{it.label}</span>
                                            <span className="text-[10px] font-mono uppercase tracking-wider shrink-0">
                                              {active ? 'On' : 'Off'}
                                            </span>
                                          </button>
                                        );
                                      })}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          <p className="text-xs text-muted text-center">
                            Changes auto-save for press-and-hold quick start.
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {activeOverlay === 'windows' && (
                  <WindowsBottomSheet
                    defaultPreset={windowDefaultPreset}
                    driverWindow={driverWindow}
                    passengerWindow={passengerWindow}
                    rearLeftWindow={rearLeftWindow}
                    rearRightWindow={rearRightWindow}
                    hasRearAutoWindows={hasRearAutoWindows}
                    frontAvail={frontWindowsAvail}
                    driverAvail={driverWindowAvail}
                    passengerAvail={passengerWindowAvail}
                    allWindowsAvail={allWindowsAvail}
                    rearLeftAvail={rearLeftWindowAvail}
                    rearRightAvail={rearRightWindowAvail}
                    onChangeDefaultPreset={updateWindowDefaultPreset}
                    onSetFrontWindows={applyFrontWindowsPosition}
                    onSetDriverWindow={applyDriverWindowPosition}
                    onSetPassengerWindow={applyPassengerWindowPosition}
                    onSetAllWindows={applyAllWindowsPosition}
                    onSetRearLeftWindow={applyRearLeftWindowPosition}
                    onSetRearRightWindow={applyRearRightWindowPosition}
                    onNavigateToSettings={onNavigateToSettings}
                    onDismiss={() => setActiveOverlay(null)}
                  />
                )}

                {activeOverlay === 'sunroof' && (
                  <SunroofBottomSheet
                    defaultMode={sunroofDefaultMode}
                    sunroofState={sunroofState}
                    sunroofBlindState={sunroofBlindState}
                    sunroofAvail={sunroofAvail}
                    blindAvail={sunroofBlindAvail}
                    onChangeDefaultMode={updateSunroofDefaultMode}
                    onSetSunroof={applySunroofPosition}
                    onSetSunroofBlind={applySunroofBlindPosition}
                    onNavigateToSettings={onNavigateToSettings}
                    onDismiss={() => setActiveOverlay(null)}
                  />
                )}

                {activeOverlay === 'charging' && (
                  <div id="energy-charging-card">
                    <div className="p-5 space-y-4">
                      {isCharging && (
                        <div className="p-3.5 rounded-2xl bg-success-soft/45 border border-success/40 dash-tactile-raised-accent flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-success block">
                              {chargeType === 'dc' ? 'DC Fast Charging' : chargeType === 'ac' ? 'AC Level 2 Charging' : 'Charging Active'}
                            </span>
                            <div className="flex items-baseline gap-2 font-mono tabular-nums">
                              <span className="text-xl font-bold text-foreground inline-block min-w-[7rem] text-right whitespace-nowrap">
                                {chargeRateKw > 0 ? `+${chargeRateKw} kW` : 'Active'}
                              </span>
                              {hvVoltage !== null && hvCurrent !== null && Math.abs(hvCurrent) > 0 && (
                                <span className="text-xs text-muted">
                                  {Math.round(hvVoltage)}V · {Math.abs(hvCurrent).toFixed(1)}A
                                </span>
                              )}
                            </div>
                          </div>
                          {activeRemainingChargeMin && (
                            <div className="text-right font-mono tabular-nums min-w-[6.5rem]">
                              <span className="text-sm font-bold text-foreground block">
                                {formatChargeDuration(activeRemainingChargeMin)} left
                              </span>
                              <span className="text-[11px] text-muted block">
                                Est. done ~{formatChargeEta(activeRemainingChargeMin)}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Clean Hairline Telemetry Row */}
                      <div className="grid grid-cols-4 gap-3 pb-3.5 border-b border-separator/60 text-xs">
                        <div>
                          <span className="text-muted block">HV State</span>
                          <span className="text-base font-bold font-mono tabular-nums text-foreground mt-0.5 block">
                            {soc !== null ? `${soc}%` : '--%'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted block">12V Aux</span>
                          <span
                            className={`text-base font-bold font-mono tabular-nums mt-0.5 block ${
                              powerGate.is12vGated ? 'text-danger' : 'text-foreground'
                            }`}
                          >
                            {powerGate.vbatVolts !== null && powerGate.hasValid12vReading
                              ? `${powerGate.vbatVolts.toFixed(1)}V`
                              : aux12V !== null
                              ? `${aux12V.toFixed(1)}V`
                              : '--V'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted block">Pack Temp</span>
                          <span className="text-base font-bold font-mono tabular-nums text-foreground mt-0.5 block">
                            {batteryMinTempC !== null && batteryMaxTempC !== null
                              ? `${batteryMinTempC}–${batteryMaxTempC}°C`
                              : '--°C'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted block">HV Bus</span>
                          <span className="text-base font-bold font-mono tabular-nums text-foreground mt-0.5 block">
                            {hvVoltage !== null
                              ? `${Math.round(hvVoltage)}V`
                              : cellDeltaMv !== null
                                ? `Δ${cellDeltaMv}mV`
                                : '--'}
                          </span>
                        </div>
                      </div>

                      {powerGate.isGated && powerGate.badgeText && (
                        <div
                          className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
                            powerGate.is12vGated
                              ? 'bg-danger-soft text-danger-soft-foreground border-danger/40'
                              : 'bg-warning-soft text-warning-soft-foreground border-warning/40'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <BatteryWarning className={`w-4 h-4 shrink-0 ${powerGate.is12vGated ? 'text-danger' : 'text-warning'}`} />
                            <span className="font-semibold">{powerGate.badgeText}</span>
                          </div>
                          {(onNavigateToPowerSettings || onNavigateToSettings) && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveOverlay(null);
                                (onNavigateToPowerSettings || onNavigateToSettings)?.();
                              }}
                              className="px-3 py-1 rounded-full dash-tactile-btn text-foreground text-[11px] font-semibold transition cursor-pointer shrink-0"
                            >
                              Power Settings
                            </button>
                          )}
                        </div>
                      )}

                      {/* Direct 1-Tap AC & DC Charge Limit Selectors (Replaces 5-click cycling) */}
                      <div className="space-y-3 text-xs">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-muted flex items-center gap-2">
                              <span>AC Charge Limit</span>
                              {renderAvailabilityPill(acChargeAvail)}
                            </span>
                            <span className="font-mono tabular-nums font-bold text-foreground">
                              {acChargeLimit !== null ? `${acChargeLimit}%` : '80%'}
                            </span>
                          </div>
                          <div className={`grid grid-cols-5 gap-1 p-1 rounded-full dash-tactile-well ${!acChargeAvail.available ? 'opacity-50 pointer-events-none' : ''}`}>
                            {chargeLimitPresets.map(pct => {
                              const active = (acChargeLimit ?? 80) === pct;
                              return (
                                <button
                                  key={`ac-${pct}`}
                                  type="button"
                                  disabled={!acChargeAvail.available}
                                  id={pct === 80 ? 'cycle-ac-limit-btn' : `ac-limit-${pct}`}
                                  onClick={() => setDirectAcLimit(pct)}
                                  className={`py-2 rounded-full font-mono tabular-nums font-semibold transition cursor-pointer ${active
                                    ? 'border bg-success-soft text-success-soft-foreground border-success/45 dash-tactile-raised-accent'
                                    : 'text-muted hover:text-foreground hover:bg-foreground/5'
                                    }`}
                                >
                                  {pct}%
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-muted flex items-center gap-2">
                              <span>DC Fast Charge Limit</span>
                              {renderAvailabilityPill(dcChargeAvail)}
                            </span>
                            <span className="font-mono tabular-nums font-bold text-foreground">
                              {dcChargeLimit !== null ? `${dcChargeLimit}%` : '80%'}
                            </span>
                          </div>
                          <div className={`grid grid-cols-5 gap-1 p-1 rounded-full dash-tactile-well ${!dcChargeAvail.available ? 'opacity-50 pointer-events-none' : ''}`}>
                            {chargeLimitPresets.map(pct => {
                              const active = (dcChargeLimit ?? 80) === pct;
                              return (
                                <button
                                  key={`dc-${pct}`}
                                  type="button"
                                  disabled={!dcChargeAvail.available}
                                  id={pct === 80 ? 'cycle-dc-limit-btn' : `dc-limit-${pct}`}
                                  onClick={() => setDirectDcLimit(pct)}
                                  className={`py-2 rounded-full font-mono tabular-nums font-semibold transition cursor-pointer ${active
                                    ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                    : 'text-muted hover:text-foreground hover:bg-foreground/5'
                                    }`}
                                >
                                  {pct}%
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-muted flex items-center gap-2">
                              <span>AC Current Limit</span>
                              {renderAvailabilityPill(acCurrentLimitAvail)}
                            </span>
                            <span className="font-mono tabular-nums font-bold text-foreground">
                              {acCurrentLimit ?? '--'}
                            </span>
                          </div>
                          <div className={`grid grid-cols-3 gap-1 p-1 rounded-full dash-tactile-well ${!acCurrentLimitAvail.available ? 'opacity-50 pointer-events-none' : ''}`}>
                            {(['60%', '90%', '100%'] as const).map(pct => {
                              const active = acCurrentLimit === pct;
                              return (
                                <button
                                  key={`ac-curr-${pct}`}
                                  type="button"
                                  disabled={!acCurrentLimitAvail.available}
                                  onClick={() => setDirectAcCurrentLimit(pct)}
                                  className={`py-2 rounded-full font-mono tabular-nums font-semibold transition cursor-pointer ${active
                                    ? 'border bg-success-soft text-success-soft-foreground border-success/45 dash-tactile-raised-accent'
                                    : 'text-muted hover:text-foreground hover:bg-foreground/5'
                                    }`}
                                >
                                  {pct}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {activeOverlay === 'climate' && (
                  <div id="cabin-climate-card">
                    {!driverTempAvail.available && (
                      <div className="mx-5 mt-4 p-3 rounded-xl bg-warning-soft/50 border border-warning/40 flex flex-wrap items-center justify-between gap-2 text-xs text-warning-soft-foreground">
                        <span className="flex items-center gap-2 font-medium">
                          <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                          <span>Climate controls are unavailable ({driverTempAvail.dimmedReason}).</span>
                        </span>
                        {onNavigateToSettings && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveOverlay(null);
                              onNavigateToSettings();
                            }}
                            className="px-2.5 py-1 rounded-lg bg-warning/20 hover:bg-warning/30 border border-warning/40 font-semibold text-[11px] cursor-pointer transition"
                          >
                            Bus Wiring Settings
                          </button>
                        )}
                      </div>
                    )}
                    <div className={!driverTempAvail.available ? 'opacity-50 pointer-events-none' : ''}>
                    <div className="px-5 pt-4 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        id="cabin-outdoor-temp-btn"
                        onClick={cycleAmbientTempPreview}
                        title="Outdoor Ambient Temperature (Click in bench mode to preview)"
                        className="text-xs font-mono tabular-nums text-muted hover:text-foreground transition-colors cursor-pointer text-left"
                      >
                        Outside {displayAmbient}
                      </button>
                      {hvacPower === true ? (
                        <button
                          type="button"
                          id="cabin-climate-power-btn"
                          onClick={stopRemoteClimate}
                          className="px-3.5 py-1.5 rounded-full text-xs font-bold transition cursor-pointer border bg-warning-soft text-warning border-warning/50 dash-tactile-raised-accent"
                        >
                          Stop Remote Climate
                        </button>
                      ) : powerStateOn || evSystemReady || cabinClimateOn === true ? (
                        <button
                          type="button"
                          id="cabin-climate-power-btn"
                          onClick={() => setCabinClimatePower(!(cabinClimateOnRef.current === true))}
                          className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5 ${cabinClimateOn === true
                            ? 'border bg-warning-soft text-warning border-warning/50 dash-tactile-raised-accent'
                            : 'dash-tactile-btn text-foreground'
                            }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{cabinClimateOn === true ? 'Turn Climate Off' : 'Turn Climate On'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          id="cabin-climate-power-btn"
                          onClick={executeRemoteClimateToggle}
                          className="px-3.5 py-1.5 rounded-full text-xs font-bold transition cursor-pointer dash-tactile-btn text-foreground"
                        >
                          Start Remote Climate
                        </button>
                      )}
                    </div>

                    <div className="p-5 space-y-4">
                      {/* Unified or Split Temperature Dial + Quick Presets */}
                      {isSingleTempLayout ? (
                        <div className="p-3.5 rounded-2xl dash-tactile-well space-y-3">
                          <div className="flex items-center justify-center gap-4">
                            <button
                              type="button"
                              id="driver-temp-down"
                              onClick={() => adjustTemp(true, -1)}
                              aria-label={driverOnly === true ? 'Decrease driver temperature' : 'Decrease cabin temperature'}
                              className="w-10 h-10 rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0"
                            >
                              <Minus className="w-4 h-4" />
                            </button>

                            <div className="text-center min-w-[116px]">
                              <span className="text-[11px] font-medium text-muted block">
                                {driverOnly === true ? 'Driver Target (Driver Only)' : 'Cabin Target (Synced)'}
                              </span>
                              <span className="text-3xl font-bold font-mono tabular-nums text-foreground tracking-tight leading-tight">
                                {driverTemp !== null ? `${driverTemp}°${tempUnit}` : '--'}
                              </span>
                            </div>

                            <button
                              type="button"
                              id="driver-temp-up"
                              onClick={() => adjustTemp(true, 1)}
                              aria-label={driverOnly === true ? 'Increase driver temperature' : 'Increase cabin temperature'}
                              className="w-10 h-10 rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0"
                            >
                              <Plus className="w-4 h-4" />
                            </button>
                          </div>

                          {/* 1-Tap Temperature Quick Presets */}
                          <div className="grid grid-cols-4 gap-2 text-xs">
                            {tempPresets.map(tVal => {
                              const active = driverTemp === tVal;
                              return (
                                <button
                                  key={tVal}
                                  type="button"
                                  onClick={() => setPresetTemp(tVal)}
                                  className={`py-2 rounded-full font-mono tabular-nums font-semibold transition cursor-pointer ${active
                                    ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                                    }`}
                                >
                                  {tVal}°{tempUnit}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-3">
                          <div className="p-3 rounded-2xl dash-tactile-well flex flex-col items-center">
                            <span className="text-[11px] text-muted font-semibold mb-1.5">Driver</span>
                            <div className="flex items-center justify-center gap-2.5">
                              <button
                                type="button"
                                id="driver-temp-down"
                                aria-label="Decrease driver temperature"
                                onClick={() => adjustTemp(true, -1)}
                                className="w-11 h-11 sm:w-10 sm:h-10 rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="text-2xl font-bold font-mono tabular-nums text-foreground tracking-tight min-w-[68px] text-center">
                                {driverTemp !== null ? `${driverTemp}°${tempUnit}` : '--'}
                              </span>
                              <button
                                type="button"
                                id="driver-temp-up"
                                aria-label="Increase driver temperature"
                                onClick={() => adjustTemp(true, 1)}
                                className="w-11 h-11 sm:w-10 sm:h-10 rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="p-3 rounded-2xl dash-tactile-well flex flex-col items-center">
                            <span className="text-[11px] text-muted font-semibold mb-1.5">Passenger</span>
                            <div className="flex items-center justify-center gap-2.5">
                              <button
                                type="button"
                                id="pass-temp-down"
                                aria-label="Decrease passenger temperature"
                                onClick={() => adjustTemp(false, -1)}
                                className="w-11 h-11 sm:w-10 sm:h-10 rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="text-2xl font-bold font-mono tabular-nums text-foreground tracking-tight min-w-[68px] text-center">
                                {passengerTemp !== null ? `${passengerTemp}°${tempUnit}` : '--'}
                              </span>
                              <button
                                type="button"
                                id="pass-temp-up"
                                aria-label="Increase passenger temperature"
                                onClick={() => adjustTemp(false, 1)}
                                className="w-11 h-11 sm:w-10 sm:h-10 rounded-full dash-tactile-icon-btn text-foreground flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Zone & Sub-Tab Controls */}
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          id="driver-only-toggle-btn"
                          onClick={() => {
                            const next = !(driverOnlyRef.current === true);
                            driverOnlyRef.current = next;
                            setDriverOnly(next);
                            syncHold('climate_driver_only_toggle', String(next));
                            dispatchCommand(
                              'climate_driver_only_toggle',
                              next ? 'Driver Only On' : 'Driver Only Off',
                              next ? 'Driver-Only Climate Activated' : 'Driver-Only Climate Inactive'
                            );
                          }}
                          className={`px-3.5 py-2.5 rounded-full text-xs font-semibold whitespace-nowrap transition flex items-center justify-center gap-1.5 cursor-pointer ${driverOnly === true
                            ? 'border bg-accent-soft text-accent-soft-foreground border-accent/50 dash-tactile-raised-accent'
                            : 'dash-tactile-btn text-muted hover:text-foreground'
                            }`}
                        >
                          <User className={`w-3.5 h-3.5 shrink-0 ${driverOnly === true ? 'text-accent' : 'text-muted'}`} />
                          <span>Driver Only</span>
                        </button>

                        <button
                          type="button"
                          id="climate-sync-toggle-btn"
                          onClick={() => {
                            const next = !(climateSyncRef.current !== false);
                            climateSyncRef.current = next;
                            setClimateSync(next);
                            syncHold('climate_sync_toggle', String(next));
                            if (next && driverTempRef.current !== null) {
                              passengerTempRef.current = driverTempRef.current;
                              setPassengerTemp(driverTempRef.current);
                              passengerTempFRef.current = driverTempFRef.current;
                            }
                            dispatchCommand(
                              'climate_sync_toggle',
                              next ? 'Sync Passenger to Driver' : 'Dual Split / Sync Off',
                              next ? 'Dual Climate Synced' : 'Dual Climate Split'
                            );
                          }}
                          className={`px-3.5 py-2.5 rounded-full text-xs font-semibold whitespace-nowrap transition flex items-center justify-center gap-1.5 cursor-pointer ${isSyncedMode
                            ? 'border bg-accent-soft text-accent-soft-foreground border-accent/50 dash-tactile-raised-accent'
                            : 'dash-tactile-btn text-muted hover:text-foreground'
                            }`}
                        >
                          <Link2 className={`w-3.5 h-3.5 shrink-0 ${isSyncedMode ? 'text-accent' : 'text-muted'}`} />
                          <span>{isSyncedMode ? 'Zones Synced' : 'Split Zones'}</span>
                        </button>
                      </div>

                      {/* Clean Segmented Switch: Comfort vs Fan & Vents (Reduces visual overload) */}
                      <div className="grid grid-cols-2 gap-1 p-1 rounded-full dash-tactile-well text-xs">
                        <button
                          type="button"
                          onClick={() => setClimateTab('comfort')}
                          className={`py-2 px-3 rounded-full font-semibold transition cursor-pointer whitespace-nowrap ${climateTab === 'comfort'
                            ? 'dash-tactile-btn text-foreground'
                            : 'text-muted hover:text-foreground'
                            }`}
                        >
                          Comfort & Seats
                        </button>
                        <button
                          type="button"
                          onClick={() => setClimateTab('vents')}
                          className={`py-2 px-3 rounded-full font-semibold transition cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 ${climateTab === 'vents'
                            ? 'dash-tactile-btn text-foreground'
                            : 'text-muted hover:text-foreground'
                            }`}
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          <span>Fan & Vents</span>
                        </button>
                      </div>

                      {climateTab === 'comfort' ? (
                        <div className="space-y-4">
                          {/* Heat / A/C Toggles */}
                          <div className="grid grid-cols-2 gap-2 text-xs">
                            <button
                              type="button"
                              id="hvac-heat-toggle"
                              onClick={() => {
                                const next = !(heatActiveRef.current === true);
                                heatActiveRef.current = next;
                                setHeatActive(next);
                                syncHold('climate_heat_toggle', String(next));
                                dispatchCommand(
                                  'climate_heat_toggle',
                                  next ? 'Heat On' : 'Heat Off',
                                  next ? 'Cabin Heat Activated' : 'Cabin Heat Turned Off'
                                );
                              }}
                              aria-pressed={heatActive === true}
                              className={`h-12 px-4 rounded-full font-bold tracking-wide transition cursor-pointer flex items-center justify-center gap-2 ${heatActive === true
                                ? 'border bg-warning-soft text-warning border-warning/50 dash-tactile-raised-accent'
                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                            >
                              <Flame className={`w-4 h-4 ${heatActive === true ? 'text-warning' : 'text-muted'}`} />
                              <span>Heat</span>
                            </button>

                            <button
                              type="button"
                              id="hvac-ac-toggle"
                              onClick={() => {
                                const next = !(acActiveRef.current === true);
                                acActiveRef.current = next;
                                setAcActive(next);
                                syncHold('climate_ac_toggle', String(next));
                                dispatchCommand(
                                  'climate_ac_toggle',
                                  next ? 'A/C On' : 'A/C Off',
                                  next ? 'Cabin A/C Activated' : 'Cabin A/C Turned Off'
                                );
                              }}
                              aria-pressed={acActive === true}
                              className={`h-12 px-4 rounded-full font-bold tracking-wide transition cursor-pointer flex items-center justify-center gap-2 ${acActive === true
                                ? 'border bg-accent-soft text-accent border-accent/50 dash-tactile-raised-accent'
                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                            >
                              <Snowflake className={`w-4 h-4 ${acActive === true ? 'text-accent' : 'text-muted'}`} />
                              <span>A/C</span>
                            </button>
                          </div>

                          {/* Driver & Passenger Seat Comfort with Explicit Labels */}
                          <div className="grid grid-cols-2 gap-3 text-xs">
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between px-0.5">
                                <span className="font-semibold text-foreground">Driver Seat</span>
                                <span className="text-[11px] text-muted">{seatLevelLabel(driverSeat)}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  id="driver-seat-heat-btn"
                                  onClick={() => cycleSeatHeat(driverSeat, true)}
                                  title="Driver Seat Heating (Off/Low/Med/High)"
                                  className={`flex-1 h-12 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition cursor-pointer ${getSeatHeatLevel(driverSeat) > 0
                                    ? 'border bg-warning-soft text-warning border-warning/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                    }`}
                                >
                                  <Flame className={`w-4 h-4 ${getSeatHeatLevel(driverSeat) > 0 ? 'text-warning' : 'text-muted'}`} />
                                  <div className="flex gap-1">
                                    {[1, 2, 3].map(i => (
                                      <span
                                        key={i}
                                        className={`w-2 h-1 rounded-full ${i <= getSeatHeatLevel(driverSeat) ? 'bg-warning' : 'bg-foreground/15'
                                          }`}
                                      />
                                    ))}
                                  </div>
                                </button>

                                <button
                                  type="button"
                                  id="driver-seat-cool-btn"
                                  onClick={() => cycleSeatCool(driverSeat, true)}
                                  title="Driver Seat Ventilation (Off/Low/Med/High)"
                                  className={`flex-1 h-12 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition cursor-pointer ${getSeatCoolLevel(driverSeat) > 0
                                    ? 'border bg-accent-soft text-accent border-accent/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                    }`}
                                >
                                  <Snowflake className={`w-4 h-4 ${getSeatCoolLevel(driverSeat) > 0 ? 'text-accent' : 'text-muted'}`} />
                                  <div className="flex gap-1">
                                    {[1, 2, 3].map(i => (
                                      <span
                                        key={i}
                                        className={`w-2 h-1 rounded-full ${i <= getSeatCoolLevel(driverSeat) ? 'bg-accent' : 'bg-foreground/15'
                                          }`}
                                      />
                                    ))}
                                  </div>
                                </button>
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between px-0.5">
                                <span className="font-semibold text-foreground">Pass. Seat</span>
                                <span className="text-[11px] text-muted">{seatLevelLabel(passengerSeat)}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  id="pass-seat-heat-btn"
                                  onClick={() => cycleSeatHeat(passengerSeat, false)}
                                  title="Passenger Seat Heating (Off/Low/Med/High)"
                                  className={`flex-1 h-12 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition cursor-pointer ${getSeatHeatLevel(passengerSeat) > 0
                                    ? 'border bg-warning-soft text-warning border-warning/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                    }`}
                                >
                                  <Flame className={`w-4 h-4 ${getSeatHeatLevel(passengerSeat) > 0 ? 'text-warning' : 'text-muted'}`} />
                                  <div className="flex gap-1">
                                    {[1, 2, 3].map(i => (
                                      <span
                                        key={i}
                                        className={`w-2 h-1 rounded-full ${i <= getSeatHeatLevel(passengerSeat) ? 'bg-warning' : 'bg-foreground/15'
                                          }`}
                                      />
                                    ))}
                                  </div>
                                </button>

                                <button
                                  type="button"
                                  id="pass-seat-cool-btn"
                                  onClick={() => cycleSeatCool(passengerSeat, false)}
                                  title="Passenger Seat Ventilation (Off/Low/Med/High)"
                                  className={`flex-1 h-12 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition cursor-pointer ${getSeatCoolLevel(passengerSeat) > 0
                                    ? 'border bg-accent-soft text-accent border-accent/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                    }`}
                                >
                                  <Snowflake className={`w-4 h-4 ${getSeatCoolLevel(passengerSeat) > 0 ? 'text-accent' : 'text-muted'}`} />
                                  <div className="flex gap-1">
                                    {[1, 2, 3].map(i => (
                                      <span
                                        key={i}
                                        className={`w-2 h-1 rounded-full ${i <= getSeatCoolLevel(passengerSeat) ? 'bg-accent' : 'bg-foreground/15'
                                          }`}
                                      />
                                    ))}
                                  </div>
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Quick Comfort Toggles: Heated Wheel, Rear Defrost, Front Defrost */}
                          <div className="grid grid-cols-3 gap-2 pt-3 border-t border-separator/60 text-xs">
                            <button
                              type="button"
                              id="steering-wheel-heat-btn"
                              aria-pressed={Boolean(steeringWheelHeat && steeringWheelHeat !== 'off')}
                              onClick={cycleSteeringHeat}
                              className={`min-h-[64px] py-2 px-1 rounded-2xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${steeringWheelHeat && steeringWheelHeat !== 'off'
                                ? 'border bg-warning-soft text-warning border-warning/45 dash-tactile-raised-accent'
                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                            >
                              <HeatedWheelIcon className="w-auto max-w-full h-[30px]" />
                              <span className="text-[11px] font-medium whitespace-nowrap">Wheel</span>
                            </button>

                            <button
                              type="button"
                              id="rear-defrost-btn"
                              aria-pressed={rearDefrost === true}
                              onClick={() => {
                                const next = !(rearDefrostRef.current === true);
                                rearDefrostRef.current = next;
                                setRearDefrost(next);
                                syncHold('climate_rear_defrost', String(next));
                                dispatchCommand(
                                  'climate_rear_defrost',
                                  next ? 'Defroster & Mirrors On' : 'Defroster & Mirrors Off',
                                  next ? 'Rear Defrost Activated' : 'Rear Defrost Deactivated'
                                );
                              }}
                              className={`min-h-[64px] py-2 px-1 rounded-2xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${rearDefrost === true
                                ? 'border bg-warning-soft text-warning border-warning/45 dash-tactile-raised-accent'
                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                            >
                              <RearDefrostIcon className="w-auto max-w-full h-[30px]" />
                              <span className="text-[11px] font-medium whitespace-nowrap">Rear Defrost</span>
                            </button>

                            <button
                              type="button"
                              id="front-defrost-btn"
                              aria-pressed={frontDefrost === true}
                              onClick={() => {
                                const next = !(frontDefrostRef.current === true);
                                frontDefrostRef.current = next;
                                setFrontDefrost(next);
                                syncHold('climate_front_defrost', String(next));
                                dispatchCommand(
                                  'climate_front_defrost',
                                  next ? 'Front Defrost On' : 'Front Defrost Off',
                                  next ? 'Front Defrost Activated' : 'Front Defrost Deactivated'
                                );
                              }}
                              className={`min-h-[64px] py-2 px-1 rounded-2xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${frontDefrost === true
                                ? 'border bg-warning-soft text-warning border-warning/45 dash-tactile-raised-accent'
                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                            >
                              <FrontDefrostIcon className="w-auto max-w-full h-[30px]" />
                              <span className="text-[11px] font-medium whitespace-nowrap">Front Defrost</span>
                            </button>
                          </div>

                          {/* Rear Heated Seats Comfort */}
                          <div className="grid grid-cols-2 gap-2 pt-3 border-t border-separator/60 text-xs">
                            {([
                              {
                                id: 'rear-left-seat-comfort-btn',
                                label: 'Rear Left',
                                seat: rearLeftSeat,
                                isLeft: true,
                              },
                              {
                                id: 'rear-right-seat-comfort-btn',
                                label: 'Rear Right',
                                seat: rearRightSeat,
                                isLeft: false,
                              },
                            ] as const).map(({ id, label, seat, isLeft }) => {
                              const bars =
                                seat === 'heat_high' || seat === 'heat_med'
                                  ? 2
                                  : seat === 'heat_low'
                                    ? 1
                                    : 0;
                              const levelText = seat === null ? 'Off' : seatLevelLabel(seat);
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  id={id}
                                  aria-pressed={bars > 0}
                                  aria-label={`${label} seat heat (${levelText})`}
                                  onClick={() => cycleRearSeat(isLeft)}
                                  className={`min-h-[52px] px-3 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-left transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                    bars > 0
                                      ? 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent'
                                      : 'dash-tactile-btn text-muted hover:text-foreground'
                                  }`}
                                >
                                  <span className="min-w-0">
                                    <span className="text-xs font-semibold text-foreground block leading-tight">
                                      {label}
                                    </span>
                                    <span
                                      className={`text-[11px] font-medium block mt-0.5 leading-tight ${
                                        bars > 0 ? 'text-warning-soft-foreground/90' : 'text-muted'
                                      }`}
                                    >
                                      {levelText}
                                    </span>
                                  </span>
                                  <span className="flex flex-col items-center gap-1 shrink-0">
                                    <Flame
                                      className={`w-4 h-4 ${bars > 0 ? 'text-warning' : 'text-muted'}`}
                                    />
                                    <span className="flex items-center gap-1" aria-hidden="true">
                                      {[1, 2].map(n => (
                                        <span
                                          key={n}
                                          className={`w-2 h-1 rounded-full ${
                                            bars >= n ? 'bg-warning' : 'bg-foreground/15'
                                          }`}
                                        />
                                      ))}
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {/* Blower Fan Speed Stepper */}
                          <div className="space-y-2">
                            <div className="flex justify-between items-center text-xs gap-2">
                              <span className="text-muted flex items-center gap-1.5">
                                <Fan
                                  className={`w-3.5 h-3.5 ${(blowerAuto || (fanSpeed !== null && fanSpeed > 0)) && isCabinClimateActive ? 'text-accent animate-spin' : 'text-muted'}`}
                                  style={{ animationDuration: `${Math.max(0.4, 2.5 - (blowerAuto ? 4 : (fanSpeed || 0)) * 0.25)}s` }}
                                />
                                <span>Fan Speed</span>
                              </span>
                              <div className="flex items-center gap-2">
                                <span className="font-mono tabular-nums font-bold text-foreground">
                                  {cabinClimateOn === false || (!blowerAuto && fanSpeed === 0)
                                    ? 'Off'
                                    : autoModeLevel && autoModeLevel !== 'off'
                                      ? `Auto · ${autoModeLevel === 'high' ? 'High' : autoModeLevel === 'medium' ? 'Med' : 'Low'}`
                                      : blowerAuto
                                        ? 'Auto'
                                        : fanSpeed === null
                                          ? '--'
                                          : `Level ${fanSpeed}`}
                                </span>
                                {(cabinClimateOn === true || blowerAuto || (fanSpeed !== null && fanSpeed > 0)) && (
                                  <button
                                    type="button"
                                    id="hvac-cabin-off-btn"
                                    onClick={() => setCabinClimatePower(false)}
                                    aria-label="Turn cabin climate off"
                                    className="px-2 py-0.5 rounded-full text-[11px] font-semibold dash-tactile-btn text-muted hover:text-foreground cursor-pointer transition"
                                  >
                                    Off
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="grid grid-cols-8 gap-1 p-1 rounded-2xl dash-tactile-well">
                              {[1, 2, 3, 4, 5, 6, 7, 8].map(step => (
                                <button
                                  key={step}
                                  type="button"
                                  id={`hvac-fan-speed-${step}`}
                                  aria-pressed={!blowerAuto && fanSpeed === step}
                                  aria-label={`Set fan speed level ${step}`}
                                  onClick={() => setDirectFanSpeed(step)}
                                  className={`h-9 rounded-xl text-xs font-mono tabular-nums font-bold transition cursor-pointer ${!blowerAuto && fanSpeed !== null && fanSpeed >= step
                                    ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                    : 'text-muted hover:text-foreground hover:bg-foreground/5'
                                    }`}
                                >
                                  {step}
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Auto Mode (3-Level) & Cabin Air Recirculation */}
                          <div className="grid grid-cols-2 gap-2 text-xs">
                            {(() => {
                              const autoBars =
                                autoModeLevel === 'high'
                                  ? 3
                                  : autoModeLevel === 'medium'
                                    ? 2
                                    : autoModeLevel === 'low'
                                      ? 1
                                      : 0;
                              const autoLabel =
                                autoModeLevel === 'high'
                                  ? 'High'
                                  : autoModeLevel === 'medium'
                                    ? 'Medium'
                                    : autoModeLevel === 'low'
                                      ? 'Low'
                                      : blowerAuto
                                        ? 'On'
                                        : 'Off';
                              const autoActive = autoBars > 0 || blowerAuto;
                              return (
                                <button
                                  type="button"
                                  id="hvac-auto-mode-btn"
                                  aria-pressed={autoActive}
                                  aria-label={`Auto climate mode (${autoLabel})`}
                                  onClick={cycleAutoMode}
                                  className={`min-h-[52px] px-3 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-left transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${autoActive
                                    ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                    : 'dash-tactile-btn text-muted hover:text-foreground'
                                    }`}
                                >
                                  <span className="min-w-0">
                                    <span className="text-xs font-semibold text-foreground block leading-tight">
                                      Auto
                                    </span>
                                    <span
                                      className={`text-[11px] font-medium block mt-0.5 leading-tight ${autoActive ? 'text-accent-soft-foreground/90' : 'text-muted'}`}
                                    >
                                      {autoLabel}
                                    </span>
                                  </span>
                                  <span className="flex flex-col items-center gap-1 shrink-0">
                                    <Sparkles className={`w-4 h-4 ${autoActive ? 'text-accent' : 'text-muted'}`} />
                                    <span className="flex items-center gap-1" aria-hidden="true">
                                      {[1, 2, 3].map(n => (
                                        <span
                                          key={n}
                                          className={`w-2 h-1 rounded-full ${autoBars >= n ? 'bg-accent' : 'bg-foreground/15'}`}
                                        />
                                      ))}
                                    </span>
                                  </span>
                                </button>
                              );
                            })()}

                            <button
                              type="button"
                              id="hvac-recirc-toggle-btn"
                              aria-pressed={recirc === true}
                              aria-label={`Cabin air intake (${recirc === true ? 'Recirculate' : recirc === false ? 'Fresh Air' : 'Unknown'})`}
                              onClick={toggleRecirculation}
                              className={`min-h-[52px] px-3 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-left transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${recirc === true
                                ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                : 'dash-tactile-btn text-muted hover:text-foreground'
                                }`}
                            >
                              <span className="min-w-0">
                                <span className="text-xs font-semibold text-foreground block leading-tight">
                                  Air Intake
                                </span>
                                <span
                                  className={`text-[11px] font-medium block mt-0.5 leading-tight ${recirc === true ? 'text-accent-soft-foreground/90' : 'text-muted'}`}
                                >
                                  {recirc === true ? 'Recirculate' : recirc === false ? 'Fresh Air' : '--'}
                                </span>
                              </span>
                              {recirc === true ? (
                                <RefreshCw className="w-4 h-4 text-accent shrink-0" />
                              ) : (
                                <Wind className="w-4 h-4 text-muted shrink-0" />
                              )}
                            </button>
                          </div>

                          {/* Airflow Direction Modes */}
                          <Tabs
                            selectedKey={airflow || 'auto'}
                            onSelectionChange={key => {
                              const mode = key as AirflowMode;
                              airflowRef.current = mode;
                              setAirflow(mode);
                              syncHold('climate_airflow_direction', mode);
                              const cmdLabel = AIRFLOW_MODE_COMMAND_LABELS[mode] || 'Auto';
                              dispatchCommand(
                                'climate_airflow_direction',
                                cmdLabel,
                                `Airflow: ${AIRFLOW_MODE_LABELS[mode]}`
                              );
                            }}
                            aria-label="Airflow Direction Modes"
                            className="w-full"
                          >
                            <Tabs.ListContainer className="p-1 rounded-2xl dash-tactile-well text-xs w-full">
                              <Tabs.List className="!grid grid-cols-5 gap-1 !w-full !min-w-0 !p-0">
                                {(['auto', 'face', 'face_feet', 'feet', 'defrost'] as AirflowMode[]).map(mode => {
                                  const label = AIRFLOW_MODE_LABELS[mode];
                                  const shortLabel = mode === 'face_feet' ? 'Mix' : mode === 'feet' ? 'Floor' : mode.charAt(0).toUpperCase() + mode.slice(1);
                                  const isSelected = (airflow || 'auto') === mode;
                                  const activeColorClass = heatActive === true ? 'text-warning' : 'text-accent';
                                  const indicatorClass = heatActive === true ? 'bg-warning-soft border-warning/45' : 'bg-accent-soft border-accent/45';
                                  return (
                                    <Tabs.Tab
                                      key={mode}
                                      id={mode}
                                      data-testid={`airflow-btn-${mode}`}
                                      aria-label={`Airflow: ${label}`}
                                      className={`relative !min-w-0 w-full px-0.5 py-1.5 min-h-[58px] rounded-xl transition-colors cursor-pointer text-center flex flex-col items-center justify-center gap-0.5 ${isSelected ? activeColorClass : 'text-muted hover:text-foreground'
                                        }`}
                                    >
                                      <span title={label} className="relative z-10 w-full flex items-center justify-center">
                                        <AirflowDirectionIcon mode={mode} className="w-[44px] max-w-full h-[32px]" />
                                      </span>
                                      <span className="relative z-10 text-[11px] font-semibold leading-none">{shortLabel}</span>
                                      <Tabs.Indicator className={`rounded-xl border ${indicatorClass}`} />
                                    </Tabs.Tab>
                                  );
                                })}
                              </Tabs.List>
                            </Tabs.ListContainer>
                          </Tabs>

                          {/* Air Care & Auto Features (Live-Verified USM Toggles) */}
                          <div className="space-y-2 pt-3 border-t border-separator/60">
                            <span className="text-[11px] font-semibold text-muted block px-0.5">
                              Air Care &amp; Auto Features
                            </span>
                            <div className="grid grid-cols-3 gap-2 text-xs">
                              <button
                                type="button"
                                id="hvac-smart-vent-btn"
                                aria-pressed={smartVent === true}
                                onClick={() => {
                                  const next = !(smartVentRef.current === true);
                                  smartVentRef.current = next;
                                  setSmartVent(next);
                                  syncHold('climate_smart_ventilation', String(next));
                                  dispatchCommand(
                                    'climate_smart_ventilation',
                                    next ? 'Smart Ventilation On' : 'Smart Ventilation Off',
                                    next ? 'Smart Ventilation On' : 'Smart Ventilation Off'
                                  );
                                }}
                                className={`min-h-[52px] py-2 px-1.5 rounded-2xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${smartVent === true
                                  ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                  : 'dash-tactile-btn text-muted hover:text-foreground'
                                  }`}
                              >
                                <span className="text-[11px] font-semibold leading-tight text-center">Smart Vent</span>
                                <span className={`text-[10px] font-medium ${smartVent === true ? 'text-accent-soft-foreground/85' : 'text-muted'}`}>
                                  {smartVent === null ? '--' : smartVent ? 'On' : 'Off'}
                                </span>
                              </button>

                              <button
                                type="button"
                                id="hvac-auto-defrost-btn"
                                aria-pressed={autoDefrost === true}
                                onClick={() => {
                                  const next = !(autoDefrostRef.current === true);
                                  autoDefrostRef.current = next;
                                  setAutoDefrost(next);
                                  syncHold('climate_auto_defrost', String(next));
                                  dispatchCommand(
                                    'climate_auto_defrost',
                                    next ? 'Auto Defrost On' : 'Auto Defrost Off',
                                    next ? 'Auto Defog On' : 'Auto Defog Off'
                                  );
                                }}
                                className={`min-h-[52px] py-2 px-1.5 rounded-2xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${autoDefrost === true
                                  ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                  : 'dash-tactile-btn text-muted hover:text-foreground'
                                  }`}
                              >
                                <span className="text-[11px] font-semibold leading-tight text-center">Auto Defog</span>
                                <span className={`text-[10px] font-medium ${autoDefrost === true ? 'text-accent-soft-foreground/85' : 'text-muted'}`}>
                                  {autoDefrost === null ? '--' : autoDefrost ? 'On' : 'Off'}
                                </span>
                              </button>

                              <button
                                type="button"
                                id="hvac-after-blow-btn"
                                aria-pressed={afterBlow === true}
                                onClick={() => {
                                  const next = !(afterBlowRef.current === true);
                                  afterBlowRef.current = next;
                                  setAfterBlow(next);
                                  syncHold('climate_after_blow', String(next));
                                  dispatchCommand(
                                    'climate_after_blow',
                                    next ? 'After-Blow On' : 'After-Blow Off',
                                    next ? 'After-Blow On' : 'After-Blow Off'
                                  );
                                }}
                                className={`min-h-[52px] py-2 px-1.5 rounded-2xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${afterBlow === true
                                  ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                                  : 'dash-tactile-btn text-muted hover:text-foreground'
                                  }`}
                              >
                                <span className="text-[11px] font-semibold leading-tight text-center">After-Blow</span>
                                <span className={`text-[10px] font-medium ${afterBlow === true ? 'text-accent-soft-foreground/85' : 'text-muted'}`}>
                                  {afterBlow === null ? '--' : afterBlow ? 'On' : 'Off'}
                                </span>
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                    </div>
                  </div>
                )}

                {activeOverlay === 'ambient' && (
                  <div id="ambient-lighting-card" className="p-5 space-y-4">
                    {(!ambientBrightnessAvail.available || !ambientColorAvail.available) && (
                      <div className="p-3 rounded-xl bg-warning-soft/50 border border-warning/40 flex flex-wrap items-center justify-between gap-2 text-xs text-warning-soft-foreground">
                        <span className="flex items-center gap-2 font-medium">
                          <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                          <span>
                            Ambient lighting controls are unavailable ({ambientBrightnessAvail.dimmedReason || ambientColorAvail.dimmedReason}).
                          </span>
                        </span>
                        {onNavigateToSettings && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveOverlay(null);
                              onNavigateToSettings();
                            }}
                            className="px-3 py-1 rounded-full bg-warning-soft/70 hover:bg-warning-soft border border-warning/45 text-warning-soft-foreground font-semibold text-[11px] cursor-pointer transition"
                          >
                            Bus Wiring Settings
                          </button>
                        )}
                      </div>
                    )}
                    <div className={!ambientBrightnessAvail.available && !ambientColorAvail.available ? 'opacity-50 pointer-events-none space-y-4' : 'space-y-4'}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {ambientColor && (
                          <span className="inline-flex items-center gap-2 text-xs text-muted">
                            <span
                              className="w-3 h-3 rounded-full shrink-0"
                              style={{
                                backgroundColor: activeColorHex,
                                boxShadow: ambientBrightness && ambientBrightness > 0
                                  ? `0 0 8px -1px color-mix(in oklab, ${activeColorHex} 55%, transparent)`
                                  : 'none'
                              }}
                            />
                            <span className="font-semibold text-foreground">
                              {ambientColor.replace(/^Color \d+:\s*/i, '')}
                            </span>
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={handleToggleAmbientPower}
                        style={
                          ambientBrightness !== null && ambientBrightness > 0
                            ? {
                                borderColor: `color-mix(in oklab, ${activeColorHex} 45%, var(--tactile-btn-rim-top, var(--border)))`,
                                background: `color-mix(in oklab, ${activeColorHex} 14%, var(--tactile-btn-bg, var(--surface-secondary)))`,
                              }
                            : undefined
                        }
                        className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${ambientBrightness !== null && ambientBrightness > 0
                          ? 'border text-foreground dash-tactile-raised-accent'
                          : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                          }`}
                      >
                        {ambientBrightness !== null && ambientBrightness > 0 && (
                          <span
                            aria-hidden="true"
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: activeColorHex }}
                          />
                        )}
                        <span>{ambientBrightness !== null && ambientBrightness > 0 ? 'Turn Off' : 'Turn On'}</span>
                      </button>
                    </div>

                    {/* Smooth Brightness Slider + Steppers (Replaces 11 cramped boxes) */}
                    <div className="space-y-2">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-muted flex items-center gap-1.5">
                          <Sun className="w-3.5 h-3.5 text-muted" />
                          <span>Brightness</span>
                        </span>
                        <span className="font-mono tabular-nums font-bold text-foreground">
                          {ambientBrightness === null ? '--' : ambientBrightness === 0 ? 'Off' : `${ambientBrightness * 10}%`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          aria-label="Decrease ambient brightness"
                          onClick={() => {
                            const next = Math.max(0, (ambientBrightnessRef.current ?? prevAmbientBrightnessRef.current) - 1);
                            setAmbientBrightness(next);
                            syncHold('ambient_light_brightness', String(next));
                            const cmdLabel = next === 0 ? 'Off' : next === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${next}`;
                            dispatchCommand('ambient_light_brightness', cmdLabel, next === 0 ? 'Ambient Light Turned OFF' : `Ambient Light: Level ${next}`);
                          }}
                          className="w-11 h-11 sm:w-10 sm:h-10 rounded-full dash-tactile-icon-btn flex items-center justify-center text-foreground cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={10}
                          step={1}
                          aria-label="Ambient lighting brightness level"
                          value={ambientBrightness ?? 7}
                          onChange={e => {
                            const step = parseInt(e.target.value, 10);
                            setAmbientBrightness(step);
                            syncHold('ambient_light_brightness', String(step));
                            const cmdLabel = step === 0 ? 'Off' : step === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${step}`;
                            dispatchCommand('ambient_light_brightness', cmdLabel, step === 0 ? 'Ambient Light Turned OFF' : `Ambient Light: Level ${step}`);
                          }}
                          className="w-full h-2 accent-current cursor-pointer"
                          style={{ accentColor: activeColorHex }}
                        />
                        <button
                          type="button"
                          aria-label="Increase ambient brightness"
                          onClick={() => {
                            const next = Math.min(10, (ambientBrightnessRef.current ?? prevAmbientBrightnessRef.current) + 1);
                            setAmbientBrightness(next);
                            syncHold('ambient_light_brightness', String(next));
                            const cmdLabel = next === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${next}`;
                            dispatchCommand('ambient_light_brightness', cmdLabel, `Ambient Light: Level ${next}`);
                          }}
                          className="w-11 h-11 sm:w-10 sm:h-10 rounded-full dash-tactile-icon-btn flex items-center justify-center text-foreground cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Factory Themes (Single-Color OEM Presets) */}
                    <div className="space-y-1.5 pt-2 border-t border-separator/60">
                      <div className="flex items-center justify-between text-xs text-muted">
                        <span className="font-semibold">Factory Themes</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-xs">
                        {AMBIENT_LIGHT_THEMES.map(t => {
                          const isSelected = isSameAmbientColor(ambientColor, t.label);
                          return (
                            <button
                              key={t.label}
                              type="button"
                              id={`ambient-theme-${t.name.toLowerCase().replace(/\s+/g, '-')}`}
                              onClick={() => {
                                setAmbientColor(t.label);
                                syncHold('ambient_light_colors', t.label.toLowerCase());
                                if (ambientBrightnessRef.current === null || ambientBrightnessRef.current === 0) {
                                  const restoreLvl = Math.max(1, Math.min(10, prevAmbientBrightnessRef.current || 7));
                                  setAmbientBrightness(restoreLvl);
                                  syncHold('ambient_light_brightness', String(restoreLvl));
                                  const restoreCmd = restoreLvl === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${restoreLvl}`;
                                  dispatchCommand('ambient_light_brightness', restoreCmd, `Ambient Light: Level ${restoreLvl}`);
                                }
                                dispatchCommand('ambient_light_colors', t.label, `Theme: ${t.name}`);
                              }}
                              title={t.label}
                              className={`p-2.5 rounded-full flex items-center gap-2 transition cursor-pointer text-left ${isSelected
                                ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent font-bold'
                                : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                                }`}
                            >
                              <span
                                className="w-3.5 h-3.5 rounded-full flex-shrink-0 shadow-sm ring-1 ring-black/20"
                                style={{
                                  backgroundColor: t.hex,
                                  boxShadow: isSelected ? `0 0 8px ${t.hex}` : 'none'
                                }}
                              />
                              <span className="text-[11px] font-medium leading-tight truncate">{t.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Dynamic Effects (Offline Edge Animations) */}
                    <div className="space-y-1.5 pt-2 border-t border-separator/60">
                      <div className="flex items-center justify-between text-xs text-muted">
                        <span className="font-semibold flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-accent" />
                          <span>Dynamic Effects</span>
                        </span>
                        <span className="text-[11px] font-mono text-muted">Edge Offline</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                        {ambientLightEffects.map(eff => {
                          const isSelected = isSameAmbientColor(ambientColor, eff.label);
                          const effHex = eff.hex || '#00ffff';
                          const effName = eff.name || eff.label;
                          return (
                            <button
                              key={eff.label}
                              type="button"
                              id={`ambient-effect-${effName.toLowerCase().replace(/\s+/g, '-')}`}
                              onClick={() => {
                                setAmbientColor(eff.label);
                                syncHold('ambient_light_colors', eff.label.toLowerCase());
                                if (ambientBrightnessRef.current === null || ambientBrightnessRef.current === 0) {
                                  const restoreLvl = Math.max(1, Math.min(10, prevAmbientBrightnessRef.current || 7));
                                  setAmbientBrightness(restoreLvl);
                                  syncHold('ambient_light_brightness', String(restoreLvl));
                                  const restoreCmd = restoreLvl === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${restoreLvl}`;
                                  dispatchCommand('ambient_light_brightness', restoreCmd, `Ambient Light: Level ${restoreLvl}`);
                                }
                                dispatchCommand('ambient_light_colors', eff.label, `Effect: ${effName}`);
                              }}
                              title={eff.description ? `${eff.label} — ${eff.description}` : eff.label}
                              className={`p-2.5 rounded-full flex items-center gap-2 transition cursor-pointer text-left ${isSelected
                                ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent font-bold'
                                : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                                }`}
                            >
                              <span
                                className="w-3.5 h-3.5 rounded-full flex-shrink-0 shadow-sm ring-1 ring-black/20"
                                style={{
                                  backgroundColor: effHex,
                                  boxShadow: isSelected ? `0 0 8px ${effHex}` : 'none'
                                }}
                              />
                              <span className="text-[11px] font-medium leading-tight truncate">{effName}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Popular Colors */}
                    <div className="space-y-1.5 pt-2 border-t border-separator/60">
                      <div className="flex items-center justify-between text-xs text-muted">
                        <span className="font-semibold">Quick Colors</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {AMBIENT_QUICK_COLORS.map(c => {
                          const isSelected = isSameAmbientColor(ambientColor, c.label);
                          return (
                            <button
                              key={c.label}
                              type="button"
                              id={`ambient-quick-${c.name.toLowerCase().replace(/\s+/g, '-')}`}
                              onClick={() => {
                                setAmbientColor(c.label);
                                syncHold('ambient_light_colors', c.label.toLowerCase());
                                if (ambientBrightnessRef.current === null || ambientBrightnessRef.current === 0) {
                                  const restoreLvl = Math.max(1, Math.min(10, prevAmbientBrightnessRef.current || 7));
                                  setAmbientBrightness(restoreLvl);
                                  syncHold('ambient_light_brightness', String(restoreLvl));
                                  const restoreCmd = restoreLvl === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${restoreLvl}`;
                                  dispatchCommand('ambient_light_brightness', restoreCmd, `Ambient Light: Level ${restoreLvl}`);
                                }
                                dispatchCommand('ambient_light_colors', c.label, `Color: ${c.name}`);
                              }}
                              title={`${c.name} (${c.label})`}
                              className={`group relative flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition cursor-pointer ${isSelected
                                ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent font-bold'
                                : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
                                }`}
                            >
                              <span
                                className="w-3.5 h-3.5 rounded-full shadow-sm ring-1 ring-black/20"
                                style={{
                                  backgroundColor: c.hex,
                                  boxShadow: isSelected ? `0 0 8px ${c.hex}` : 'none'
                                }}
                              />
                              <span className="text-[11px]">{c.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Collapsible 64-Color OEM Palette */}
                    <div className="pt-2 border-t border-separator/60">
                      <button
                        type="button"
                        id="ambient-palette-toggle-btn"
                        onClick={() => setAmbientPaletteExpanded(prev => !prev)}
                        className="w-full flex items-center justify-between py-1.5 text-xs text-muted hover:text-foreground transition-colors cursor-pointer"
                      >
                        <span className="font-semibold text-[11px] flex items-center gap-1.5">
                          <Palette className="w-3.5 h-3.5 text-accent" />
                          <span>Full OEM Palette (64 Colors)</span>
                        </span>
                        <span className="flex items-center gap-1 text-[11px] text-muted font-mono">
                          <span>{ambientPaletteExpanded ? 'Collapse' : 'Expand'}</span>
                          {ambientPaletteExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </span>
                      </button>

                      {ambientPaletteExpanded && (
                        <div className="mt-2.5 p-2 rounded-xl dash-tactile-well space-y-2">
                          <div className="grid grid-cols-8 gap-1.5 max-h-[190px] overflow-y-auto p-1 scrollbar-thin">
                            {AMBIENT_PALETTE_64.map(p => {
                              const isSelected = isSameAmbientColor(ambientColor, p.label);
                              return (
                                <Tooltip key={p.step}>
                                  <Tooltip.Trigger>
                                    <button
                                      type="button"
                                      id={`ambient-palette-step-${p.step}`}
                                      onClick={() => {
                                        setAmbientColor(p.label);
                                        syncHold('ambient_light_colors', p.label.toLowerCase());
                                        if (ambientBrightnessRef.current === null || ambientBrightnessRef.current === 0) {
                                          const restoreLvl = Math.max(1, Math.min(10, prevAmbientBrightnessRef.current || 7));
                                          setAmbientBrightness(restoreLvl);
                                          syncHold('ambient_light_brightness', String(restoreLvl));
                                          const restoreCmd = restoreLvl === 10 ? 'Brightness Level 10 (Max)' : `Brightness Level ${restoreLvl}`;
                                          dispatchCommand('ambient_light_brightness', restoreCmd, `Ambient Light: Level ${restoreLvl}`);
                                        }
                                        dispatchCommand('ambient_light_colors', p.label, `Color: ${p.name}`);
                                      }}
                                      className={`w-full aspect-square rounded-md transition cursor-pointer relative flex items-center justify-center border ${isSelected
                                        ? 'ring-2 ring-accent scale-110 border-white z-10'
                                        : 'border-border/60 hover:scale-105 hover:border-foreground/40'
                                        }`}
                                      style={{
                                        backgroundColor: p.hex,
                                        boxShadow: isSelected ? `0 0 8px ${p.hex}` : 'none'
                                      }}
                                      aria-label={p.label}
                                    />
                                  </Tooltip.Trigger>
                                  <Tooltip.Content className="px-2 py-1 text-[11px] rounded bg-overlay border border-border text-overlay-foreground shadow-overlay z-50">
                                    {p.label}
                                  </Tooltip.Content>
                                </Tooltip>
                              );
                            })}
                          </div>
                          <div className="flex justify-between items-center text-[11px] text-muted px-1 font-mono">
                            <span>1: Lime Mint</span>
                            <span>32: Pink</span>
                            <span>64: Warm White</span>
                          </div>
                        </div>
                      )}
                    </div>
                    </div>
                  </div>
                )}
              </ModalBody>

              <ModalFooter className="px-5 py-3.5 border-t border-separator/70 bg-transparent flex items-center justify-end gap-2.5">
                {activeOverlay === 'remote_climate' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveOverlay(null)}
                      className="min-h-[44px] px-5 py-2 rounded-full dash-tactile-btn text-foreground text-xs font-bold cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Close
                    </button>
                    {hvacPower === true ? (
                      <button
                        type="button"
                        id="remote-climate-stop-btn"
                        disabled={!remoteClimateAvail.available}
                        onClick={() => {
                          stopRemoteClimate();
                          setActiveOverlay(null);
                        }}
                        className="flex-1 min-h-[44px] px-5 py-2.5 rounded-full border bg-danger-soft text-danger border-danger/45 text-xs font-bold dash-tactile-raised-accent disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        Stop Remote Climate
                      </button>
                    ) : (
                      <button
                        type="button"
                        id="remote-climate-start-btn"
                        disabled={!remoteClimateAvail.available}
                        onClick={() => {
                          startRemoteClimate(remoteClimateConfig);
                          setActiveOverlay(null);
                        }}
                        className="flex-1 min-h-[44px] px-5 py-2.5 rounded-full border bg-accent-soft text-accent-soft-foreground border-accent/45 text-xs font-bold dash-tactile-raised-accent disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        {`Start Remote Climate · ${formatRemoteClimateTemp(remoteClimateConfig.tempC, tempUnit)}`}
                      </button>
                    )}
                  </>
                ) : activeOverlay === 'windows' ? (
                  <WindowsBottomSheetFooter
                    defaultPreset={windowDefaultPreset}
                    driverWindow={driverWindow}
                    passengerWindow={passengerWindow}
                    rearLeftWindow={rearLeftWindow}
                    rearRightWindow={rearRightWindow}
                    hasRearAutoWindows={hasRearAutoWindows}
                    frontAvail={frontWindowsAvail}
                    allWindowsAvail={allWindowsAvail}
                    onSetFrontWindows={applyFrontWindowsPosition}
                    onSetAllWindows={applyAllWindowsPosition}
                    onDismiss={() => setActiveOverlay(null)}
                  />
                ) : activeOverlay === 'sunroof' ? (
                  <SunroofBottomSheetFooter
                    defaultMode={sunroofDefaultMode}
                    sunroofState={sunroofState}
                    sunroofAvail={sunroofAvail}
                    onSetSunroof={applySunroofPosition}
                    onDismiss={() => setActiveOverlay(null)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveOverlay(null)}
                    className="px-5 py-2 rounded-full dash-tactile-btn text-foreground text-xs font-bold cursor-pointer"
                  >
                    Done
                  </button>
                )}
              </ModalFooter>
            </ModalDialog>
          </ModalContainer>
        </ModalBackdrop>
      </Modal>

      <RemoteMqttModal
        isOpen={remoteMqttModalOpen}
        status={remoteMqttStatus}
        onClose={() => setRemoteMqttModalOpen(false)}
      />
    </div>
  );
};
