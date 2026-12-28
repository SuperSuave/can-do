export interface AbrpGpsFix {
  lat: number;
  lon: number;
  elevation?: number;
  heading?: number;
  speedKph?: number;
}

export interface AbrpTelemetryPayload {
  utc: number;
  soc: number;
  power?: number;
  voltage?: number;
  current?: number;
  batt_temp?: number;
  speed?: number;
  is_charging?: 0 | 1;
  is_dcfc?: 0 | 1;
  is_parked?: 0 | 1;
  ext_temp?: number;
  odometer?: number;
  lat?: number;
  lon?: number;
  elevation?: number;
  heading?: number;
}

export interface AbrpRelayConfig {
  enabled: boolean;
  userToken: string;
  apiKey?: string;
  intervalSec: number;
  includeGps: boolean;
}

export interface AbrpSendNowOverrides {
  userToken?: string;
  apiKey?: string;
  includeGps?: boolean;
}

export interface AbrpRelayStats {
  enabled: boolean;
  active: boolean;
  sentCount: number;
  lastSentAtMs: number | null;
  lastError: string | null;
  lastPayload: AbrpTelemetryPayload | null;
}

export const ABRP_TELEMETRY_ENTITIES = [
  'bms_display_soc',
  'cond_hv_battery_soc',
  'bms_hv_power_kw',
  'bms_hv_voltage',
  'bms_hv_current',
  'bms_temp_min_c',
  'bms_temp_max_c',
  'cluster_vehicle_speed',
  'cond_charging',
  'ev_charge_type_active',
  'vehicle_gear_state',
  'outdoor_temperature',
  'vehicle_odometer',
] as const;

export const ABRP_TELEMETRY_ENTITY_SET = new Set<string>(ABRP_TELEMETRY_ENTITIES);
export const BMS_AUTO_ENTITY_SET = new Set<string>([
  'bms_hv_power_kw',
  'bms_temp_min_c',
  'bms_temp_max_c',
]);

export const DEFAULT_ABRP_ENDPOINT = 'https://api.iternio.com/1/tlm/send';
export const DEFAULT_ABRP_API_KEY =
  typeof __DEFAULT_ABRP_API_KEY__ === 'string' ? __DEFAULT_ABRP_API_KEY__.trim() : '';

export function resolveEffectiveAbrpApiKey(
  customKey?: string | null,
  defaultKey: string = DEFAULT_ABRP_API_KEY
): string {
  const custom = (customKey ?? '').trim();
  if (custom.length > 0) return custom;
  return (defaultKey ?? '').trim();
}

export function isVehicleActiveForAbrp(entityStates: Record<string, string>): boolean {
  const gear = (entityStates.vehicle_gear_state ?? '').trim().toUpperCase();
  if (gear === 'D' || gear === 'R' || gear === 'N') {
    return true;
  }
  const speed = parseNumericValue(entityStates.cluster_vehicle_speed);
  if (speed !== null && speed > 0.5) {
    return true;
  }
  const chargeRaw = (entityStates.cond_charging ?? '').trim().toLowerCase();
  const chargeType = (entityStates.ev_charge_type_active ?? '').trim().toLowerCase();
  if (
    (chargeRaw.includes('charging') && !chargeRaw.includes('not charging')) ||
    ((chargeType.includes('dc') || chargeType.includes('ac') || chargeType.includes('ccs') || chargeType.includes('800v')) &&
      !chargeType.includes('not charging'))
  ) {
    return true;
  }
  const power = parseNumericValue(entityStates.bms_hv_power_kw);
  return power !== null && Math.abs(power) >= 0.8;
}

export function parseNumericValue(raw?: string | null): number | null {
  if (!raw) return null;
  const match = raw.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const val = Number.parseFloat(match[0]);
  return Number.isFinite(val) ? val : null;
}

export function buildAbrpTelemetryPayload(
  entityStates: Record<string, string>,
  gps?: AbrpGpsFix | null,
  nowSec = Math.floor(Date.now() / 1000)
): AbrpTelemetryPayload | null {
  const soc =
    parseNumericValue(entityStates.bms_display_soc) ??
    parseNumericValue(entityStates.cond_hv_battery_soc);
  if (soc === null || soc < 0 || soc > 100) {
    return null;
  }

  const payload: AbrpTelemetryPayload = {
    utc: Math.floor(nowSec),
    soc: Math.round(soc * 10) / 10,
  };

  const power = parseNumericValue(entityStates.bms_hv_power_kw);
  if (power !== null) {
    payload.power = Math.round(power * 100) / 100;
  }

  const voltage = parseNumericValue(entityStates.bms_hv_voltage);
  if (voltage !== null && voltage > 50) {
    payload.voltage = Math.round(voltage * 10) / 10;
  }

  const current = parseNumericValue(entityStates.bms_hv_current);
  if (current !== null) {
    payload.current = Math.round(current * 10) / 10;
  }

  const tMin = parseNumericValue(entityStates.bms_temp_min_c);
  const tMax = parseNumericValue(entityStates.bms_temp_max_c);
  if (tMin !== null && tMax !== null) {
    payload.batt_temp = Math.round(((tMin + tMax) / 2) * 10) / 10;
  } else if (tMax !== null) {
    payload.batt_temp = Math.round(tMax * 10) / 10;
  } else if (tMin !== null) {
    payload.batt_temp = Math.round(tMin * 10) / 10;
  }

  const speed = parseNumericValue(entityStates.cluster_vehicle_speed);
  if (speed !== null && speed >= 0) {
    payload.speed = Math.round(speed * 10) / 10;
  } else if (gps && typeof gps.speedKph === 'number' && Number.isFinite(gps.speedKph) && gps.speedKph >= 0) {
    payload.speed = Math.round(gps.speedKph * 10) / 10;
  }

  const chargeRaw = (entityStates.cond_charging ?? '').toLowerCase();
  const chargeTypeRaw = (entityStates.ev_charge_type_active ?? '').toLowerCase();
  const gearRaw = (entityStates.vehicle_gear_state ?? '').trim().toUpperCase();

  const isParked = gearRaw === 'P';
  if (gearRaw === 'P' || gearRaw === 'D' || gearRaw === 'N' || gearRaw === 'R') {
    payload.is_parked = isParked ? 1 : 0;
  }

  const isDcfc =
    (chargeTypeRaw.includes('dc') || chargeTypeRaw.includes('ccs') || chargeTypeRaw.includes('800v')) &&
    !chargeTypeRaw.includes('not charging');
  const isCharging =
    isDcfc ||
    (chargeRaw.includes('charging') && !chargeRaw.includes('not charging')) ||
    (isParked && power !== null && power < -0.5);

  if (chargeRaw || chargeTypeRaw || isCharging) {
    payload.is_charging = isCharging ? 1 : 0;
    payload.is_dcfc = isDcfc ? 1 : 0;
  }

  const extTemp = parseNumericValue(entityStates.outdoor_temperature);
  if (extTemp !== null) {
    payload.ext_temp = Math.round(extTemp * 10) / 10;
  }

  const odo = parseNumericValue(entityStates.vehicle_odometer);
  if (odo !== null && odo >= 0) {
    payload.odometer = Math.round(odo * 10) / 10;
  }

  if (gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lon)) {
    payload.lat = Math.round(gps.lat * 1_000_000) / 1_000_000;
    payload.lon = Math.round(gps.lon * 1_000_000) / 1_000_000;
    if (typeof gps.elevation === 'number' && Number.isFinite(gps.elevation)) {
      payload.elevation = Math.round(gps.elevation);
    }
    if (typeof gps.heading === 'number' && Number.isFinite(gps.heading)) {
      payload.heading = Math.round(gps.heading);
    }
  }

  return payload;
}

export class AbrpTelemetryRelay {
  private readonly fetchImpl: typeof fetch;
  private readonly nowMsFn: () => number;
  private readonly endpointUrl: string;
  private readonly defaultApiKey: string;

  private config: AbrpRelayConfig = {
    enabled: false,
    userToken: '',
    apiKey: '',
    intervalSec: 5,
    includeGps: true,
  };
  private stats: AbrpRelayStats = {
    enabled: false,
    active: false,
    sentCount: 0,
    lastSentAtMs: null,
    lastError: null,
    lastPayload: null,
  };
  private inFlight = false;
  private nextAllowedAtMs = 0;
  private backoffMs = 0;
  private listeners = new Set<(stats: AbrpRelayStats) => void>();

  constructor(opts?: {
    fetchImpl?: typeof fetch;
    nowMsFn?: () => number;
    endpointUrl?: string;
    defaultApiKey?: string;
  }) {
    this.fetchImpl = opts?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.nowMsFn = opts?.nowMsFn ?? (() => Date.now());
    this.endpointUrl = opts?.endpointUrl ?? DEFAULT_ABRP_ENDPOINT;
    this.defaultApiKey = (opts?.defaultApiKey ?? DEFAULT_ABRP_API_KEY).trim();
  }

  private effectiveApiKey(overrideKey?: string): string {
    const custom = overrideKey !== undefined ? overrideKey : this.config.apiKey;
    return resolveEffectiveAbrpApiKey(custom, this.defaultApiKey);
  }

  configure(cfg: AbrpRelayConfig): void {
    this.config = {
      ...cfg,
      userToken: cfg.userToken.trim(),
      apiKey: (cfg.apiKey ?? '').trim(),
      intervalSec: Math.max(5, Math.min(60, Math.round(cfg.intervalSec || 5))),
    };
    this.backoffMs = 0;
    this.nextAllowedAtMs = 0;
    const hasApiKey = this.effectiveApiKey().length > 0;
    this.stats = {
      ...this.stats,
      enabled: this.config.enabled,
      active: this.config.enabled && this.config.userToken.length > 0 && hasApiKey,
      lastError: !this.config.enabled
        ? null
        : this.config.userToken.length > 0 && !hasApiKey
          ? 'ABRP API key required (no default key bundled in this build).'
          : this.stats.lastError,
    };
    this.emit();
  }

  getStats(): AbrpRelayStats {
    return { ...this.stats };
  }

  onStatsChange(cb: (stats: AbrpRelayStats) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(): void {
    const snap = this.getStats();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch {
        // Ignore
      }
    }
  }

  async updateTelemetry(
    entityStates: Record<string, string>,
    gps?: AbrpGpsFix | null
  ): Promise<boolean> {
    if (!this.config.enabled || !this.config.userToken || this.inFlight) {
      return false;
    }
    const apiKey = this.effectiveApiKey();
    if (!apiKey) {
      const msg = 'ABRP API key required (no default key bundled in this build).';
      if (this.stats.lastError !== msg) {
        this.stats = { ...this.stats, active: false, lastError: msg };
        this.emit();
      }
      return false;
    }
    const now = this.nowMsFn();
    if (now < this.nextAllowedAtMs) {
      return false;
    }
    return this.pushPayload(
      entityStates,
      this.config.includeGps ? gps : null,
      this.config.userToken,
      apiKey
    );
  }

  async sendNow(
    entityStates: Record<string, string>,
    gps?: AbrpGpsFix | null,
    overrides?: AbrpSendNowOverrides
  ): Promise<{ ok: boolean; error?: string }> {
    const userToken =
      overrides?.userToken !== undefined ? overrides.userToken.trim() : this.config.userToken;
    if (!userToken) {
      return { ok: false, error: 'Enter your ABRP User Token first.' };
    }
    const apiKey = this.effectiveApiKey(overrides?.apiKey);
    if (!apiKey) {
      return {
        ok: false,
        error: 'Enter an ABRP API key (no default CAN Do key is bundled in this build).',
      };
    }
    const includeGps = overrides?.includeGps ?? this.config.includeGps;
    const ok = await this.pushPayload(entityStates, includeGps ? gps : null, userToken, apiKey);
    return ok ? { ok: true } : { ok: false, error: this.stats.lastError ?? 'Upload failed' };
  }

  private async pushPayload(
    entityStates: Record<string, string>,
    gps: AbrpGpsFix | null | undefined,
    userToken: string,
    apiKey: string
  ): Promise<boolean> {
    const nowMs = this.nowMsFn();
    const payload = buildAbrpTelemetryPayload(entityStates, gps, Math.floor(nowMs / 1000));
    if (!payload) {
      this.stats = {
        ...this.stats,
        lastError: 'Waiting for battery data before sending to ABRP.',
      };
      this.emit();
      return false;
    }

    this.inFlight = true;
    const params = new URLSearchParams();
    params.set('token', userToken);
    params.set('api_key', apiKey);
    params.set('tlm', JSON.stringify(payload));

    const url = `${this.endpointUrl}?${params.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        signal: controller.signal,
      });
      if (!res.ok) {
        let detail = '';
        try {
          const text = await res.text();
          const parsed = JSON.parse(text) as { errortext?: string; error?: string };
          detail = (parsed.errortext || parsed.error || '').trim();
        } catch {
          // Ignore non-JSON error body
        }
        throw new Error(detail ? `ABRP HTTP ${res.status}: ${detail}` : `ABRP HTTP ${res.status}`);
      }
      this.backoffMs = 0;
      this.nextAllowedAtMs = nowMs + this.config.intervalSec * 1_000;
      this.stats = {
        ...this.stats,
        enabled: this.config.enabled,
        active: this.config.enabled && this.config.userToken.length > 0 && this.effectiveApiKey().length > 0,
        sentCount: this.stats.sentCount + 1,
        lastSentAtMs: nowMs,
        lastError: null,
        lastPayload: payload,
      };
      this.emit();
      return true;
    } catch (err) {
      this.backoffMs = this.backoffMs === 0 ? 15_000 : Math.min(60_000, this.backoffMs * 2);
      this.nextAllowedAtMs = nowMs + this.backoffMs;
      this.stats = {
        ...this.stats,
        lastError: err instanceof Error ? err.message : 'ABRP upload failed',
      };
      this.emit();
      return false;
    } finally {
      clearTimeout(timer);
      this.inFlight = false;
    }
  }
}
