import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  DEFAULT_REMOTE_CLIMATE_SETTINGS,
  buildRemoteClimateStartPayload,
  buildRemoteClimateStopPayload,
  sanitizeRemoteClimateSettings,
  type RemoteClimateSettings,
} from '@frontend/utils/remoteClimateConfig';
import { PRIMARY_DASHBOARD_ENTITY_IDS, parsePercentValue } from '../data/dashboardConfig';
import { parseDoorLockState } from './feedback';
import type { DeviceInfo } from './protocol';

export type QuickAccessActionId =
  | 'lock'
  | 'unlock'
  | 'toggle_lock'
  | 'climate_start'
  | 'climate_stop'
  | 'toggle_climate'
  | 'precon_start'
  | 'precon_stop'
  | 'toggle_precon'
  | 'comfort_warmers'
  | 'sync_state';

export type QuickTileId = 'lock' | 'climate' | 'precondition';

export type QuickDoorLockState = 'locked' | 'unlocked' | 'unknown';

export interface QuickAccessSnapshot {
  deviceId: string;
  bleDeviceId: string;
  vehicleTitle: string;
  socText: string;
  vbatVolts: number;
  doorLockState: QuickDoorLockState;
  climateActive: boolean;
  preconActive: boolean;
  comfortActive: boolean;
  unitSystem: 'imperial' | 'metric';
  climateSettings: RemoteClimateSettings;
  updatedAtMs: number;
}

export interface QuickAccessCapabilities {
  platform: 'android' | 'ios' | 'web';
  supportsQuickTiles: boolean;
  supportsPinTile: boolean;
  supportsHomeWidget: boolean;
  supportsPinWidget: boolean;
  supportsSiriShortcuts: boolean;
}

export interface ForegroundQuickActionEvent {
  requestId: string;
  action: QuickAccessActionId;
  entity: string;
  command: string;
}

export interface QuickAccessCommandTarget {
  entity: string;
  command: string;
  resolvedAction: QuickAccessActionId;
}

export const QUICK_ACCESS_STATE_ENTITIES = [
  PRIMARY_DASHBOARD_ENTITY_IDS.doorLocks,
  PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateState,
  PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningState,
  PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd,
  PRIMARY_DASHBOARD_ENTITY_IDS.socPrimary,
  PRIMARY_DASHBOARD_ENTITY_IDS.socFallback,
  PRIMARY_DASHBOARD_ENTITY_IDS.vbatState,
  PRIMARY_DASHBOARD_ENTITY_IDS.comfortProfile,
] as const;

export const QUICK_ACCESS_STATE_ENTITY_SET = new Set<string>(QUICK_ACCESS_STATE_ENTITIES);

const VALID_ACTIONS = new Set<QuickAccessActionId>([
  'lock',
  'unlock',
  'toggle_lock',
  'climate_start',
  'climate_stop',
  'toggle_climate',
  'precon_start',
  'precon_stop',
  'toggle_precon',
  'comfort_warmers',
  'sync_state',
]);

export function parseClimateActive(raw?: string | null): boolean {
  if (!raw) return false;
  const lower = raw.trim().toLowerCase();
  if (!lower) return false;
  if (lower.includes('off') || lower.includes('inactive') || lower === 'false' || lower === '0') {
    return false;
  }
  return lower.includes('active') || lower.includes('on') || lower.includes('running') || lower === 'true' || lower === '1';
}

export function parsePreconditioningActive(stateRaw?: string | null, modeRaw?: string | null): boolean {
  if (stateRaw) {
    const lower = stateRaw.trim().toLowerCase();
    if (lower.includes('active') || lower.includes('heating') || lower.includes('starting') || lower.includes('handshake')) {
      return true;
    }
    if (lower.includes('off') || lower.includes('idle') || lower.includes('cancel')) {
      return false;
    }
  }
  if (modeRaw) {
    const lower = modeRaw.trim().toLowerCase();
    if (lower.includes('cancel') || lower.includes('off')) {
      return false;
    }
    return lower.includes('persistent') || lower.includes('continuous') || lower.includes('single') || lower.includes('once');
  }
  return false;
}

export function buildQuickAccessSnapshot(params: {
  deviceInfo: Pick<DeviceInfo, 'id' | 'vbat'> | null;
  bleDeviceId: string;
  vehicleTitle: string;
  entityStates: Record<string, string>;
  unitSystem: 'imperial' | 'metric';
  climateSettings?: Partial<RemoteClimateSettings> | null;
  nowMs?: number;
}): QuickAccessSnapshot {
  const { deviceInfo, bleDeviceId, vehicleTitle, entityStates, unitSystem, climateSettings, nowMs } = params;

  const lockParsed = parseDoorLockState(entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.doorLocks]);
  const doorLockState: QuickDoorLockState = lockParsed ?? 'unknown';
  const climateActive = parseClimateActive(entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateState]);
  const preconActive = parsePreconditioningActive(
    entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningState],
    entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd]
  );
  const comfortRaw = (entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.comfortProfile] ?? '').trim().toLowerCase();
  const comfortActive = Boolean(comfortRaw) && !comfortRaw.includes('off');

  const socVal =
    parsePercentValue(entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.socPrimary]) ??
    parsePercentValue(entityStates[PRIMARY_DASHBOARD_ENTITY_IDS.socFallback]);
  const socText = socVal !== null ? `${Math.round(socVal)}%` : '--%';

  return {
    deviceId: deviceInfo?.id ?? '',
    bleDeviceId: bleDeviceId || '',
    vehicleTitle: vehicleTitle.trim() || 'CAN Do',
    socText,
    vbatVolts: typeof deviceInfo?.vbat === 'number' && Number.isFinite(deviceInfo.vbat) ? deviceInfo.vbat : 0,
    doorLockState,
    climateActive,
    preconActive,
    comfortActive,
    unitSystem,
    climateSettings: sanitizeRemoteClimateSettings(climateSettings ?? DEFAULT_REMOTE_CLIMATE_SETTINGS),
    updatedAtMs: nowMs ?? Date.now(),
  };
}

export function resolveQuickActionCommand(
  action: QuickAccessActionId,
  snapshot: Pick<
    QuickAccessSnapshot,
    'doorLockState' | 'climateActive' | 'preconActive' | 'comfortActive' | 'climateSettings'
  >
): QuickAccessCommandTarget | null {
  switch (action) {
    case 'sync_state':
      return null;
    case 'lock':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.doorLocks,
        command: 'lock',
        resolvedAction: 'lock',
      };
    case 'unlock':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.doorLocks,
        command: 'unlock',
        resolvedAction: 'unlock',
      };
    case 'toggle_lock': {
      const next = snapshot.doorLockState === 'locked' ? 'unlock' : 'lock';
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.doorLocks,
        command: next,
        resolvedAction: next,
      };
    }
    case 'climate_start':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateCmd,
        command: buildRemoteClimateStartPayload(snapshot.climateSettings),
        resolvedAction: 'climate_start',
      };
    case 'climate_stop':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateCmd,
        command: buildRemoteClimateStopPayload(),
        resolvedAction: 'climate_stop',
      };
    case 'toggle_climate':
      return snapshot.climateActive
        ? {
            entity: PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateCmd,
            command: buildRemoteClimateStopPayload(),
            resolvedAction: 'climate_stop',
          }
        : {
            entity: PRIMARY_DASHBOARD_ENTITY_IDS.remoteClimateCmd,
            command: buildRemoteClimateStartPayload(snapshot.climateSettings),
            resolvedAction: 'climate_start',
          };
    case 'precon_start':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd,
        command: JSON.stringify({ mode: 'persistent', action: 'start' }),
        resolvedAction: 'precon_start',
      };
    case 'precon_stop':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd,
        command: JSON.stringify({ mode: 'cancel', action: 'stop' }),
        resolvedAction: 'precon_stop',
      };
    case 'toggle_precon':
      return snapshot.preconActive
        ? {
            entity: PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd,
            command: JSON.stringify({ mode: 'cancel', action: 'stop' }),
            resolvedAction: 'precon_stop',
          }
        : {
            entity: PRIMARY_DASHBOARD_ENTITY_IDS.preconditioningCmd,
            command: JSON.stringify({ mode: 'persistent', action: 'start' }),
            resolvedAction: 'precon_start',
          };
    case 'comfort_warmers':
      return {
        entity: PRIMARY_DASHBOARD_ENTITY_IDS.comfortProfile,
        command: snapshot.comfortActive
          ? 'All Warmers Off'
          : 'Driver Seat Level 2 + Heated Wheel On',
        resolvedAction: 'comfort_warmers',
      };
  }
}

export function parseQuickActionDeepLink(url: string): QuickAccessActionId | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'io.cando.companion:') return null;
    if (parsed.hostname !== 'quick-action') return null;
    const raw = parsed.searchParams.get('action')?.trim() as QuickAccessActionId | undefined;
    if (!raw || !VALID_ACTIONS.has(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

interface QuickAccessPlugin {
  syncSnapshot(options: {
    deviceId: string;
    bleDeviceId: string;
    vehicleTitle: string;
    socText: string;
    vbatVolts: number;
    doorLockState: QuickDoorLockState;
    climateActive: boolean;
    preconActive: boolean;
    unitSystem: 'imperial' | 'metric';
    climateTempC: number;
    climateFrontDefrost: boolean;
    climateRearDefrost: boolean;
    climateSteeringHeat: boolean;
    climateDurationMin: number;
    updatedAtMs: number;
  }): Promise<{ synced: boolean }>;
  setForegroundConnected(options: { connected: boolean; ble?: boolean }): Promise<{ connected: boolean }>;
  getCapabilities(): Promise<QuickAccessCapabilities>;
  requestPinWidget(): Promise<{ requested: boolean; supported: boolean }>;
  requestAddQuickTile(options: { tile: QuickTileId }): Promise<{ requested: boolean; supported: boolean; status?: string }>;
  completeForegroundAction(options: {
    requestId: string;
    ok: boolean;
    message: string;
  }): Promise<{ completed: boolean }>;
  addListener(
    eventName: 'foregroundQuickAction',
    listenerFunc: (event: ForegroundQuickActionEvent) => void
  ): Promise<PluginListenerHandle>;
}

const NativeQuickAccess = registerPlugin<QuickAccessPlugin>('QuickAccess');

const WEB_FALLBACK_CAPABILITIES: QuickAccessCapabilities = {
  platform: 'web',
  supportsQuickTiles: false,
  supportsPinTile: false,
  supportsHomeWidget: false,
  supportsPinWidget: false,
  supportsSiriShortcuts: false,
};

export const QuickAccessBridge = {
  isNativeSupported(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('QuickAccess');
  },

  async syncSnapshot(snapshot: QuickAccessSnapshot): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativeQuickAccess.syncSnapshot({
        deviceId: snapshot.deviceId,
        bleDeviceId: snapshot.bleDeviceId,
        vehicleTitle: snapshot.vehicleTitle,
        socText: snapshot.socText,
        vbatVolts: snapshot.vbatVolts,
        doorLockState: snapshot.doorLockState,
        climateActive: snapshot.climateActive,
        preconActive: snapshot.preconActive,
        unitSystem: snapshot.unitSystem,
        climateTempC: snapshot.climateSettings.tempC,
        climateFrontDefrost: snapshot.climateSettings.frontDefrost,
        climateRearDefrost: snapshot.climateSettings.rearDefrost,
        climateSteeringHeat: snapshot.climateSettings.steeringHeat,
        climateDurationMin: snapshot.climateSettings.durationMinutes,
        updatedAtMs: snapshot.updatedAtMs,
      });
      return Boolean(res?.synced);
    } catch {
      return false;
    }
  },

  async setForegroundConnected(connected: boolean, ble: boolean = connected): Promise<void> {
    if (!this.isNativeSupported()) return;
    try {
      await NativeQuickAccess.setForegroundConnected({ connected, ble });
    } catch {
      // Ignore on unsupported platforms
    }
  },

  async getCapabilities(): Promise<QuickAccessCapabilities> {
    if (!this.isNativeSupported()) return { ...WEB_FALLBACK_CAPABILITIES };
    try {
      return await NativeQuickAccess.getCapabilities();
    } catch {
      return { ...WEB_FALLBACK_CAPABILITIES };
    }
  },

  async requestPinWidget(): Promise<{ requested: boolean; supported: boolean }> {
    if (!this.isNativeSupported()) return { requested: false, supported: false };
    try {
      return await NativeQuickAccess.requestPinWidget();
    } catch {
      return { requested: false, supported: false };
    }
  },

  async requestAddQuickTile(
    tile: QuickTileId
  ): Promise<{ requested: boolean; supported: boolean; status?: string }> {
    if (!this.isNativeSupported()) return { requested: false, supported: false };
    try {
      return await NativeQuickAccess.requestAddQuickTile({ tile });
    } catch {
      return { requested: false, supported: false };
    }
  },

  async completeForegroundAction(requestId: string, ok: boolean, message: string): Promise<void> {
    if (!this.isNativeSupported()) return;
    try {
      await NativeQuickAccess.completeForegroundAction({ requestId, ok, message });
    } catch {
      // Ignore
    }
  },

  async addForegroundActionListener(
    cb: (event: ForegroundQuickActionEvent) => void
  ): Promise<() => Promise<void>> {
    if (!this.isNativeSupported()) {
      return async () => {};
    }
    try {
      const handle = await NativeQuickAccess.addListener('foregroundQuickAction', cb);
      return async () => {
        await handle.remove();
      };
    } catch {
      return async () => {};
    }
  },
};
