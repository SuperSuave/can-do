import {
  ADV_FLAG_AWAKE,
  ADV_FLAG_PAIRING,
  ADV_FLAG_UNPROV,
  ADV_FLAG_WIFI,
  type DriverProfileId,
  normalizeDriverProfile,
  GATT_CHAR_AUTH_UUID,
  GATT_CHAR_CATALOG_UUID,
  GATT_CHAR_CMD_UUID,
  GATT_CHAR_INFO_UUID,
  GATT_CHAR_PROV_UUID,
  GATT_CHAR_STATE_UUID,
  GATT_PROTO_VER,
  bytesToHex,
  computeAuthMac,
  encodeFramedChunks,
  parseAdvFlags,
  utf8Decode,
  utf8Encode,
  type CatalogSummaryEntity,
  type DeviceInfo,
  type KnownWifiNetwork,
  type ScannedCanDoDevice,
  type WifiScanAp,
} from './protocol';
import type { BleTransport } from './transport';

export type MockScenario = 'unprovisioned' | 'paired';

export interface MockBleOptions {
  scenario?: MockScenario;
  deviceId?: string;
  bleDeviceId?: string;
  catalogVersion?: string;
  mtu?: number;
  latencyMs?: number;
  preEnrolledPhone?: { phoneId: string; keyHex: string; name: string };
  can0?: string;
  can1?: string;
}

export const MOCK_DEFAULT_CATALOG: CatalogSummaryEntity[] = [
  {
    id: 'door_locks',
    name: 'Door Locks',
    category: 'Doors, Access & Security',
    domain: 'lock',
    controllable: true,
    options: ['Unlocked / Unlock', 'Locked / Lock'],
  },
  {
    id: 'telematics_remote_door_locks',
    name: 'Telematics Remote Door Lock & Horn Command',
    category: 'Doors, Access & Security',
    domain: 'lock',
    controllable: true,
    options: ['Lock Doors', 'Unlock Doors', 'Flash Hazards & Honk Horn'],
  },
  {
    id: 'remote_climate_tmu',
    name: 'Telematics Unit Remote Climate & Preconditioning',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Remote Climate On', 'Remote Climate Off'],
  },
  {
    id: 'remote_climate_state',
    name: 'Remote Climate Execution State',
    category: 'Climate & Comfort',
    domain: 'binary_sensor',
    controllable: false,
  },
  {
    id: 'charge_port_door',
    name: 'Charge Port Door',
    category: 'High Voltage & Charging',
    domain: 'cover',
    controllable: true,
    options: ['Opened / Open', 'Closed / Shut'],
  },
  {
    id: 'battery_preconditioning',
    name: 'Battery Preconditioning Control',
    category: 'High Voltage & Charging',
    domain: 'select',
    controllable: true,
    options: ['Persistent', 'Continuous', 'Single Cycle', 'Cancel / Off'],
  },
  {
    id: 'battery_preconditioning_state',
    name: 'Battery Preconditioning State',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'drivers_seat_comfort',
    name: 'Driver Seat Comfort',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: ['Off', 'Low Heat', 'Medium Heat', 'High Heat', 'Low Cool', 'Medium Cool', 'High Cool'],
  },
  {
    id: 'passengers_seat_comfort',
    name: 'Passenger Seat Comfort',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: ['Off', 'Low Heat', 'Medium Heat', 'High Heat', 'Low Cool', 'Medium Cool', 'High Cool'],
  },
  {
    id: 'comfort_profile_seats_wheel',
    name: 'Seat Warmers & Steering Wheel Comfort Profile',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: [
      'All Warmers Off',
      'Both Front Seats Level 2 + Heated Wheel On',
      'Driver Seat Level 2 + Heated Wheel On',
      'Driver Seat Level 2 Only',
      'Heated Steering Wheel On',
    ],
  },
  {
    id: 'bms_display_soc',
    name: 'BMS Real State of Charge',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'cond_hv_battery_soc',
    name: 'High Voltage (HV) Battery SOC',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'cond_aux_12v_battery',
    name: '12V Auxiliary Battery Voltage',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'climate_rear_defrost',
    name: 'Rear Defroster & Heated Mirrors',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Defroster & Mirrors On', 'Defroster & Mirrors Off'],
  },
  {
    id: 'climate_front_defrost',
    name: 'Front Windshield Defrost',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Front Defrost Off', 'Front Defrost On'],
  },
  {
    id: 'climate_recirc_on',
    name: 'Cabin Air Recirculation',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Recirculation On', 'Recirculation Off'],
  },
  {
    id: 'climate_power',
    name: 'Cabin Climate Power',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Climate Off', 'Climate On (Auto)'],
  },
  {
    id: 'climate_auto_mode',
    name: 'Climate Auto Mode',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: ['Off', 'Auto Low', 'Auto Medium', 'Auto High'],
  },
  {
    id: 'climate_blower_speed_direct',
    name: 'Blower Fan Speed Direct',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: ['Climate Off', 'Speed 1', 'Speed 2', 'Speed 3', 'Speed 4', 'Speed 5', 'Speed 6', 'Speed 7', 'Speed 8 (Max)'],
  },
  {
    id: 'climate_smart_ventilation',
    name: 'Smart Ventilation',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Smart Ventilation Off', 'Smart Ventilation On'],
  },
  {
    id: 'climate_after_blow',
    name: 'After-Blow',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['After-Blow Off', 'After-Blow On'],
  },
  {
    id: 'rear_left_seat_comfort',
    name: 'Rear Left Seat Heat',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: ['Off', 'Low Heat', 'High Heat'],
  },
  {
    id: 'rear_right_seat_comfort',
    name: 'Rear Right Seat Heat',
    category: 'Climate & Comfort',
    domain: 'select',
    controllable: true,
    options: ['Off', 'Low Heat', 'High Heat'],
  },
  {
    id: 'ev_charge_port_lock_mode',
    name: 'Charge Port Lock Mode',
    category: 'High Voltage & Charging',
    domain: 'select',
    controllable: true,
    options: ['Always Locked (Plugged In)', 'Locked While Charging (Auto-Unlock at Full)', 'Do Not Lock Connector'],
  },
  {
    id: 'driver_seat_memory',
    name: 'Driver Seat Memory',
    category: 'Cockpit & Controls',
    domain: 'select',
    controllable: true,
    options: [
      'Easy Access Exit (Slide All Way Back)',
      'Driving Position Entry (Slide Forward)',
      'Recall Memory Profile 1',
      'Recall Memory Profile 2',
    ],
  },
  {
    id: 'climate_driver_only_toggle',
    name: 'Climate Driver Only Mode',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Driver Only Off', 'Driver Only On'],
  },
  {
    id: 'climate_auto_defrost',
    name: 'Auto Defrost',
    category: 'Climate & Comfort',
    domain: 'switch',
    controllable: true,
    options: ['Auto Defrost Off', 'Auto Defrost On'],
  },
  {
    id: 'ac_charging_limit',
    name: 'AC Charging Limit',
    category: 'High Voltage & Charging',
    domain: 'select',
    controllable: true,
    options: ['50%', '60%', '70%', '80%', '90%', '100%'],
  },
  {
    id: 'cond_charging',
    name: 'Vehicle Plugged In / EV Charging Status',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
    options: ['Charging In Progress', 'Not Charging / Disconnected'],
  },
  {
    id: 'ev_charge_type_active',
    name: 'EV Charging Power Type & Source',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
    options: [
      'Standard AC Charging (Level 2)',
      'DC Fast Charging (CCS / 800V)',
      'Not Charging / Disconnected',
    ],
  },
  {
    id: 'ev_charging_power',
    name: 'Live EV Charging Power',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'remaining_charge_time_ac',
    name: 'AC Normal Charge Remaining Time',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'remaining_charge_time_dc',
    name: 'DC Fast Charge Remaining Time',
    category: 'High Voltage & Charging',
    domain: 'sensor',
    controllable: false,
  },
  {
    id: 'vehicle_gear_state',
    name: 'Gear Shift State',
    category: 'Vehicle State & Telematics',
    domain: 'sensor',
    controllable: false,
    options: ['P', 'D', 'N', 'R'],
  },
  {
    id: 'cluster_vehicle_speed',
    name: 'Cluster Vehicle Speed',
    category: 'Vehicle State & Telematics',
    domain: 'sensor',
    controllable: false,
    options: [
      'Vehicle Stopped (0 kph)',
      'Vehicle In Motion (> 0 kph)',
      'City Speed (> 40 kph / ~25 mph)',
      'Highway Speed (> 100 kph / ~62 mph)',
    ],
  },
];

const MOCK_WIFI_APS: WifiScanAp[] = [
  { ssid: 'GarageMesh_5G', rssi: -52, auth: 3, known: false },
  { ssid: 'HomeNet', rssi: -61, auth: 3, known: false },
  { ssid: 'EV_Charger_IoT', rssi: -68, auth: 3, known: false },
  { ssid: 'Neighbor_WiFi', rssi: -79, auth: 3, known: false },
  { ssid: 'GuestOpen', rssi: -83, auth: 0, known: false },
  { ssid: 'Workshop_24', rssi: -71, auth: 3, known: false },
  { ssid: 'StudioNet', rssi: -74, auth: 3, known: false },
  { ssid: 'PatioExtender', rssi: -76, auth: 3, known: false },
  { ssid: 'DrivewayCam', rssi: -81, auth: 3, known: false },
  { ssid: 'BasementAP', rssi: -85, auth: 3, known: false },
];

function randomHex(byteCount: number): string {
  const buf = new Uint8Array(byteCount);
  globalThis.crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

/**
 * Protocol-accurate in-memory ESP32-S3 BLE GATT peripheral simulator.
 * Runs real HMAC-SHA256 verification and 2-byte [seq, flags] chunk framing.
 */
export class MockBleTransport implements BleTransport {
  readonly isMock = true;

  private readonly deviceId: string;
  private readonly bleDeviceId: string;
  private readonly catalogVersion: string;
  private mtu: number;
  private readonly latencyMs: number;

  private connected = false;
  private authenticated = false;
  private pairingOpen = true;
  private nonceHex = randomHex(16);
  private txSeq = 0;

  private wifiConnected = false;
  private wifiSsid = '';
  private wifiIp = '';
  private knownNetworks: KnownWifiNetwork[] = [];
  private vbat = 12.64;
  private min12vGateEnabled = true;
  private min12vGateVoltage = 12.2;
  private lowVbatCutoffVolts = 11.5;
  private can0 = 'm_can';
  private can1 = 'i_can';

  private enrolled = new Map<
    string,
    {
      phoneId: string;
      keyHex: string;
      name: string;
      paakEnabled: boolean;
      autoLock: boolean;
      autoUnlock: boolean;
      driverProfile: DriverProfileId;
      enterRssi: number;
      exitRssi: number;
      exitTimeoutS: number;
    }
  >();
  private activePhoneId: string | null = null;
  private simulatedRssi = -58;
  private notifyHandlers = new Map<string, (data: Uint8Array) => void>();
  private txChains = new Map<string, Promise<void>>();
  private onDisconnectCb: (() => void) | null = null;
  public lastNavPayload: Record<string, unknown> | null = null;
  public lastNotifyPayload: Record<string, unknown> | null = null;
  public lastLocationPayload: Record<string, unknown> | null = null;

  private liveStates: Record<string, string> = {
    bms_display_soc: '78.5%',
    cond_hv_battery_soc: '78%',
    cond_aux_12v_battery: 'Healthy (> 12.4V)',
    door_locks: 'Locked / Lock',
    charge_port_door: 'Closed / Shut',
    remote_climate_state: 'Remote Climate Off',
    remote_climate_tmu: 'Remote Climate Off',
    battery_preconditioning: 'Cancel / Off',
    battery_preconditioning_state: 'Preconditioning Off / Idle',
    drivers_seat_comfort: 'Off',
    passengers_seat_comfort: 'Off',
    rear_left_seat_comfort: 'Off',
    rear_right_seat_comfort: 'Off',
    climate_rear_defrost: 'Defroster & Mirrors Off',
    climate_front_defrost: 'Front Defrost Off',
    climate_recirc_on: 'Recirculation Off',
    climate_power: 'Climate Off',
    climate_auto_mode: 'Off',
    climate_blower_speed_direct: 'Climate Off',
    climate_smart_ventilation: 'Smart Ventilation On',
    climate_auto_defrost: 'Auto Defrost On',
    climate_after_blow: 'After-Blow On',
    vehicle_gear_state: 'P',
    cluster_vehicle_speed: 'Vehicle Stopped (0 kph)',
    cond_charging: 'Not Charging / Disconnected',
    ev_charge_type_active: 'Not Charging / Disconnected',
    ev_charging_power: '0 kW',
    remaining_charge_time_ac: 'Under 30 Minutes',
    remaining_charge_time_dc: 'Under 10 Minutes (Near 80%)',
    ac_charging_limit: '80%',
  };

  constructor(options: MockBleOptions = {}) {
    this.deviceId = options.deviceId ?? 'can-do-e6a4';
    this.bleDeviceId = options.bleDeviceId ?? 'mock-can-do-e6a4';
    this.catalogVersion = options.catalogVersion ?? '2026.12.14-r004';
    this.mtu = options.mtu ?? 247;
    this.latencyMs = options.latencyMs ?? 10;
    this.can0 = options.can0 ?? 'm_can';
    this.can1 = options.can1 ?? 'i_can';

    if (options.preEnrolledPhone) {
      this.enrolled.set(options.preEnrolledPhone.phoneId, {
        ...options.preEnrolledPhone,
        paakEnabled: true,
        autoLock: true,
        autoUnlock: false,
        driverProfile: 'none',
        enterRssi: -64,
        exitRssi: -82,
        exitTimeoutS: 10,
      });
    }

    this.applyScenario(options.scenario ?? 'unprovisioned');
  }

  applyScenario(scenario: MockScenario, preEnrolledPhone?: { phoneId: string; keyHex: string; name: string }): void {
    this.connected = false;
    this.authenticated = false;
    this.notifyHandlers.clear();
    if (scenario === 'unprovisioned') {
      this.enrolled.clear();
      this.pairingOpen = true;
      this.wifiConnected = false;
      this.wifiSsid = '';
      this.wifiIp = '';
      this.knownNetworks = [];
    } else {
      if (preEnrolledPhone) {
        this.enrolled.set(preEnrolledPhone.phoneId, {
          ...preEnrolledPhone,
          paakEnabled: true,
          autoLock: true,
          autoUnlock: false,
          driverProfile: 'none',
          enterRssi: -64,
          exitRssi: -82,
          exitTimeoutS: 10,
        });
      }
      this.pairingOpen = false;
      this.wifiConnected = true;
      this.wifiSsid = 'GarageMesh_5G';
      this.wifiIp = '192.168.1.42';
      this.knownNetworks = [{ ssid: 'GarageMesh_5G', priority: 80 }];
    }
  }

  getDeviceId(): string {
    return this.deviceId;
  }

  getBleDeviceId(): string {
    return this.bleDeviceId;
  }

  setPairingOpen(open: boolean): void {
    this.pairingOpen = open;
  }

  setMtu(mtu: number): void {
    this.mtu = mtu;
  }

  setSimulatedRssi(rssi: number): void {
    this.simulatedRssi = Math.max(-100, Math.min(-30, Math.round(rssi)));
  }

  isSubscribed(charUuid: string): boolean {
    return this.notifyHandlers.has(charUuid);
  }

  /**
   * Simulates an unsolicited CAN bus state change pushed over EVENT_STATE.
   */
  emitStateUpdate(entityId: string, value: string): void {
    this.liveStates[entityId] = value;
    if (this.connected && this.authenticated) {
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'st', e: entityId, v: value });
    }
  }

  simulateDisconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.authenticated = false;
    const cb = this.onDisconnectCb;
    this.onDisconnectCb = null;
    cb?.();
  }

  private async delay(): Promise<void> {
    if (this.latencyMs <= 0) return;
    await new Promise((r) => setTimeout(r, this.latencyMs));
  }

  private buildDeviceInfo(): DeviceInfo {
    const hasPhones = this.enrolled.size > 0;
    const unprov = !hasPhones && !this.wifiConnected && this.knownNetworks.length === 0;
    return {
      v: GATT_PROTO_VER,
      fw: '2026.12.14-r004',
      cat_ver: this.catalogVersion,
      id: this.deviceId,
      paired: hasPhones,
      pairing: this.pairingOpen,
      unprov,
      wifi: this.wifiConnected,
      ip: this.wifiConnected ? this.wifiIp : '',
      mdns: `${this.deviceId}.local`,
      vbat: this.vbat,
      min_12v_gate_enabled: this.min12vGateEnabled,
      min_12v_gate_voltage: this.min12vGateVoltage,
      low_vbat_cutoff_volts: this.min12vGateEnabled ? this.lowVbatCutoffVolts : 0,
      can0: this.can0,
      can1: this.can1,
    };
  }

  set12vGateConfig(config: {
    enabled?: boolean;
    minGateVoltage?: number;
    lowVbatCutoffVolts?: number;
    vbat?: number;
  }): void {
    if (typeof config.enabled === 'boolean') this.min12vGateEnabled = config.enabled;
    if (typeof config.minGateVoltage === 'number') this.min12vGateVoltage = config.minGateVoltage;
    if (typeof config.lowVbatCutoffVolts === 'number') this.lowVbatCutoffVolts = config.lowVbatCutoffVolts;
    if (typeof config.vbat === 'number') this.vbat = config.vbat;
  }

  private buildAdvMfg(): Uint8Array {
    const info = this.buildDeviceInfo();
    let flags = ADV_FLAG_AWAKE;
    if (info.unprov) flags |= ADV_FLAG_UNPROV;
    if (info.pairing) flags |= ADV_FLAG_PAIRING;
    if (info.wifi) flags |= ADV_FLAG_WIFI;
    return new Uint8Array([0xff, 0xff, GATT_PROTO_VER, flags]);
  }

  private emitRaw(charUuid: string, obj: unknown): void {
    const cb = this.notifyHandlers.get(charUuid);
    if (!cb) return;
    const bytes = utf8Encode(JSON.stringify(obj));
    setTimeout(() => cb(bytes), this.latencyMs);
  }

  private emitFramed(charUuid: string, obj: unknown): void {
    const seq = this.txSeq++ & 0xff;
    const chunks = encodeFramedChunks(utf8Encode(JSON.stringify(obj)), seq, this.mtu);
    // Serialize framed messages per characteristic (mirrors firmware synchronous ble_worker_task)
    const prev = this.txChains.get(charUuid) ?? Promise.resolve();
    const next = prev.then(async () => {
      for (const chunk of chunks) {
        if (!this.connected) return;
        if (this.latencyMs > 0) {
          await new Promise((r) => setTimeout(r, 1));
        }
        const cb = this.notifyHandlers.get(charUuid);
        cb?.(chunk);
      }
    });
    this.txChains.set(charUuid, next);
  }

  async initialize(): Promise<void> {
    await this.delay();
  }

  async scan(onDevice: (device: ScannedCanDoDevice) => void): Promise<void> {
    await this.delay();
    onDevice({
      bleDeviceId: this.bleDeviceId,
      name: this.deviceId,
      rssi: -58,
      advFlags: parseAdvFlags(this.buildAdvMfg()),
      lastSeenMs: Date.now(),
    });
  }

  async stopScan(): Promise<void> {
    // No-op in mock
  }

  async connect(bleDeviceId: string, onDisconnect?: () => void): Promise<void> {
    await this.delay();
    if (bleDeviceId !== this.bleDeviceId) {
      throw new Error(`Unknown mock device: ${bleDeviceId}`);
    }
    this.connected = true;
    this.authenticated = false;
    this.activePhoneId = null;
    this.nonceHex = randomHex(16);
    this.onDisconnectCb = onDisconnect ?? null;
  }

  async disconnect(bleDeviceId: string): Promise<void> {
    if (bleDeviceId === this.bleDeviceId) {
      this.connected = false;
      this.authenticated = false;
      this.notifyHandlers.clear();
      this.onDisconnectCb = null;
    }
  }

  async requestMtu(_bleDeviceId: string, mtu: number): Promise<number> {
    this.mtu = Math.min(this.mtu, Math.max(23, mtu));
    return this.mtu;
  }

  async read(_bleDeviceId: string, charUuid: string): Promise<Uint8Array> {
    await this.delay();
    if (!this.connected) throw new Error('Not connected');
    if (charUuid === GATT_CHAR_INFO_UUID) {
      return utf8Encode(JSON.stringify(this.buildDeviceInfo()));
    }
    if (charUuid === GATT_CHAR_AUTH_UUID) {
      return utf8Encode(JSON.stringify({ nonce: this.nonceHex, pairing: this.pairingOpen }));
    }
    throw new Error(`Characteristic ${charUuid} is not readable`);
  }

  async write(_bleDeviceId: string, charUuid: string, data: Uint8Array): Promise<void> {
    await this.delay();
    if (!this.connected) throw new Error('Not connected');
    const msg = JSON.parse(utf8Decode(data)) as Record<string, unknown>;

    if (charUuid === GATT_CHAR_AUTH_UUID) {
      await this.handleAuthWrite(msg);
      return;
    }
    if (!this.authenticated) {
      return;
    }
    if (charUuid === GATT_CHAR_CMD_UUID) {
      this.handleCmdWrite(msg);
      return;
    }
    if (charUuid === GATT_CHAR_PROV_UUID) {
      this.handleProvWrite(msg);
      return;
    }
    if (charUuid === GATT_CHAR_CATALOG_UUID) {
      this.handleCatalogWrite(msg);
    }
  }

  async startNotifications(
    _bleDeviceId: string,
    charUuid: string,
    callback: (data: Uint8Array) => void
  ): Promise<void> {
    this.notifyHandlers.set(charUuid, callback);
  }

  async stopNotifications(_bleDeviceId: string, charUuid: string): Promise<void> {
    this.notifyHandlers.delete(charUuid);
  }

  private async handleAuthWrite(msg: Record<string, unknown>): Promise<void> {
    const op = String(msg.op ?? '');
    if (op === 'pair') {
      if (!this.pairingOpen) {
        this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'pair_err', reason: 'pairing_closed' });
        return;
      }
      const phoneId = randomHex(6);
      const keyHex = randomHex(32);
      const name = String(msg.name ?? 'Phone').slice(0, 32) || 'Phone';
      this.enrolled.set(phoneId, {
        phoneId,
        keyHex,
        name,
        paakEnabled: true,
        autoLock: true,
        autoUnlock: false,
        driverProfile: 'none',
        enterRssi: -64,
        exitRssi: -82,
        exitTimeoutS: 10,
      });
      this.authenticated = true;
      this.activePhoneId = phoneId;
      this.pairingOpen = false;
      this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'pair_ok', phone_id: phoneId, key: keyHex });
      return;
    }
    if (op === 'auth') {
      const phoneId = String(msg.phone_id ?? '');
      const mac = String(msg.mac ?? '');
      const rec = this.enrolled.get(phoneId);
      if (!rec) {
        this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'auth_err', reason: 'invalid_mac' });
        return;
      }
      const expected = await computeAuthMac(rec.keyHex, this.nonceHex);
      if (expected === mac.toLowerCase()) {
        this.authenticated = true;
        this.activePhoneId = rec.phoneId;
        this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'auth_ok', phone_id: rec.phoneId, name: rec.name });
      } else {
        this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'auth_err', reason: 'invalid_mac' });
      }
      return;
    }
    if (op === 'unpair') {
      const targetId = String(msg.phone_id ?? '');
      if (!this.authenticated) {
        this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'auth_err', reason: 'not_authenticated' });
        return;
      }
      const ok = this.enrolled.delete(targetId);
      this.emitRaw(GATT_CHAR_AUTH_UUID, { t: ok ? 'unpair_ok' : 'unpair_err', phone_id: targetId });
      return;
    }
    this.emitRaw(GATT_CHAR_AUTH_UUID, { t: 'auth_err', reason: 'unknown_op' });
  }

  private handleCmdWrite(msg: Record<string, unknown>): void {
    const op = String(msg.op ?? '');
    const id = Number(msg.id ?? 0);

    if (op === 'ping') {
      const rec = this.activePhoneId ? this.enrolled.get(this.activePhoneId) : undefined;
      const enterRssi = rec?.enterRssi ?? -64;
      const exitRssi = rec?.exitRssi ?? -82;
      const paak =
        this.simulatedRssi >= enterRssi ? 'near' : this.simulatedRssi <= exitRssi ? 'away' : 'far';
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'pong', id, rssi: this.simulatedRssi, paak });
      return;
    }
    if (op === 'state_sync') {
      const filter = Array.isArray(msg.entities) ? msg.entities.map(String) : [];
      const states: Record<string, string> = {};
      if (filter.length > 0) {
        for (const k of filter) {
          if (k in this.liveStates) states[k] = this.liveStates[k];
        }
      } else {
        Object.assign(states, this.liveStates);
      }
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'sync', id, states });
      return;
    }
    if (op === 'cmd') {
      const entity = String(msg.entity ?? '');
      const command = String(msg.command ?? '');
      const mode = typeof msg.mode === 'string' ? msg.mode : '';
      const action = typeof msg.action === 'string' ? msg.action : '';
      const ok = entity.length > 0;
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'ack', id, ok });
      if (ok) {
        this.applySimulatedCommand(entity, command, mode, action);
      }
      return;
    }
    if (op === 'location') {
      const lat = Number(msg.lat);
      const lon = Number(msg.lon);
      const rawAcc = msg.accuracy ?? msg.accuracy_m;
      const acc = rawAcc === undefined ? Number.NaN : Number(rawAcc);
      const valid =
        Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
      if (valid) {
        this.lastLocationPayload = { ...msg };
        const updates: Array<[string, string]> = [
          ['phone_location', `${lat.toFixed(5)},${lon.toFixed(5)}`],
          ['phone_latitude', lat.toFixed(5)],
          ['phone_longitude', lon.toFixed(5)],
        ];
        if (Number.isFinite(acc) && acc >= 0) {
          updates.push(['phone_location_accuracy', String(Math.round(acc))]);
        }
        for (const [e, v] of updates) {
          this.liveStates[e] = v;
          setTimeout(() => this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'st', e, v }), this.latencyMs + 15);
        }
      }
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'ack', id, ok: valid });
      return;
    }
    if (op === 'nav') {
      this.lastNavPayload = { ...msg };
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'ack', id, ok: true });
      return;
    }
    if (op === 'notify') {
      this.lastNotifyPayload = { ...msg };
      const message = String(msg.message ?? msg.text ?? '');
      this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'ack', id, ok: message.length > 0 });
      return;
    }
    this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'ack', id, ok: false });
  }

  private applySimulatedCommand(entity: string, command: string, mode: string, action: string): void {
    const push = (e: string, v: string) => {
      this.liveStates[e] = v;
      setTimeout(() => this.emitFramed(GATT_CHAR_STATE_UUID, { t: 'st', e, v }), this.latencyMs + 15);
    };

    if (entity === 'door_locks' || entity === 'telematics_remote_door_locks') {
      const unlock = command.toLowerCase().includes('unlock');
      push('door_locks', unlock ? 'Unlocked / Unlock' : 'Locked / Lock');
      return;
    }
    if (entity === 'charge_port_door') {
      const open = command.toLowerCase().includes('open');
      push('charge_port_door', open ? 'Opened / Open' : 'Closed / Shut');
      return;
    }
    if (entity === 'remote_climate_tmu' || entity === 'remote_climate') {
      let isStart = !command.toLowerCase().includes('off') && !command.toLowerCase().includes('stop');
      if (command.startsWith('{')) {
        try {
          const parsed = JSON.parse(command) as { action?: string };
          if (parsed.action === 'stop' || parsed.action === 'off') isStart = false;
        } catch {
          // ignore
        }
      }
      push('remote_climate_state', isStart ? 'Remote Climate Active' : 'Remote Climate Off');
      push('remote_climate_tmu', isStart ? 'Remote Climate On' : 'Remote Climate Off');
      return;
    }
    if (entity === 'battery_preconditioning') {
      const stop =
        action === 'stop' ||
        mode === 'cancel' ||
        command.toLowerCase().includes('cancel') ||
        command.toLowerCase().includes('off');
      push('battery_preconditioning', stop ? 'Cancel / Off' : mode || command || 'Persistent');
      push(
        'battery_preconditioning_state',
        stop ? 'Preconditioning Off / Idle' : 'Preconditioning Active / Heating Running'
      );
      return;
    }
    push(entity, command || 'ON');
  }

  private handleProvWrite(msg: Record<string, unknown>): void {
    const op = String(msg.op ?? '');
    const id = Number(msg.id ?? 0);

    if (op === 'wifi_scan') {
      this.emitFramed(GATT_CHAR_PROV_UUID, { t: 'wifi_scan', id, state: 'scanning' });
      const aps = MOCK_WIFI_APS.map((ap) => ({
        ...ap,
        known: this.knownNetworks.some((k) => k.ssid === ap.ssid),
      })).sort((a, b) => b.rssi - a.rssi);
      const pageSize = 8;
      const pages = Math.max(1, Math.ceil(aps.length / pageSize));
      for (let p = 0; p < pages; p++) {
        setTimeout(() => {
          this.emitFramed(GATT_CHAR_PROV_UUID, {
            t: 'wifi_scan_result',
            id,
            page: p,
            pages,
            done: p + 1 === pages,
            networks: aps.slice(p * pageSize, (p + 1) * pageSize),
          });
        }, this.latencyMs + 25 + p * 25);
      }
      return;
    }

    if (op === 'wifi_add') {
      const ssid = String(msg.ssid ?? '');
      const password = String(msg.password ?? '');
      const priority = Number(msg.priority ?? 50);
      if (!ssid || ssid.length > 32 || password.length > 64) {
        this.emitFramed(GATT_CHAR_PROV_UUID, { t: 'wifi_add_err', id, reason: 'invalid_params' });
        return;
      }
      if (!this.knownNetworks.some((k) => k.ssid === ssid)) {
        this.knownNetworks.push({ ssid, priority });
      }
      this.emitFramed(GATT_CHAR_PROV_UUID, {
        t: 'wifi_status',
        id,
        state: 'connecting',
        ssid,
        ip: '',
        rssi: 0,
        mdns: `${this.deviceId}.local`,
        ap_active: true,
        ap_ssid: `CAN-Do-${this.deviceId.slice(-4)}`,
      });
      setTimeout(() => {
        if (password === 'wrongpass') {
          this.wifiConnected = false;
          this.emitFramed(GATT_CHAR_PROV_UUID, {
            t: 'wifi_status',
            id,
            state: 'failed',
            ssid,
            ip: '',
            rssi: 0,
            mdns: `${this.deviceId}.local`,
            ap_active: true,
            ap_ssid: `CAN-Do-${this.deviceId.slice(-4)}`,
            error: 'Authentication failed — check your Wi-Fi password',
          });
        } else {
          this.wifiConnected = true;
          this.wifiSsid = ssid;
          this.wifiIp = '192.168.1.42';
          this.emitFramed(GATT_CHAR_PROV_UUID, {
            t: 'wifi_status',
            id,
            state: 'connected',
            ssid,
            ip: this.wifiIp,
            rssi: -56,
            mdns: `${this.deviceId}.local`,
            ap_active: false,
            ap_ssid: `CAN-Do-${this.deviceId.slice(-4)}`,
          });
        }
      }, this.latencyMs + 40);
      return;
    }

    if (op === 'wifi_status') {
      this.emitFramed(GATT_CHAR_PROV_UUID, {
        t: 'wifi_status',
        id,
        state: this.wifiConnected ? 'connected' : 'disconnected',
        ssid: this.wifiSsid,
        ip: this.wifiConnected ? this.wifiIp : '',
        rssi: this.wifiConnected ? -56 : 0,
        mdns: `${this.deviceId}.local`,
        ap_active: !this.wifiConnected,
        ap_ssid: `CAN-Do-${this.deviceId.slice(-4)}`,
        known: this.knownNetworks,
      });
      return;
    }

    if (op === 'get_paak') {
      const targetPid = String(msg.phone_id ?? '') || this.activePhoneId || '';
      const rec = this.enrolled.get(targetPid);
      if (!rec) {
        this.emitFramed(GATT_CHAR_PROV_UUID, { t: 'paak_err', id, reason: 'phone_not_found' });
        return;
      }
      this.emitFramed(GATT_CHAR_PROV_UUID, {
        t: 'paak_ok',
        id,
        phone_id: rec.phoneId,
        name: rec.name,
        paak_enabled: rec.paakEnabled,
        auto_lock: rec.autoLock,
        auto_unlock: rec.autoUnlock,
        driver_profile: rec.driverProfile,
        enter_rssi: rec.enterRssi,
        exit_rssi: rec.exitRssi,
        exit_timeout_s: rec.exitTimeoutS,
      });
      return;
    }

    if (op === 'set_paak') {
      const targetPid = String(msg.phone_id ?? '') || this.activePhoneId || '';
      const rec = this.enrolled.get(targetPid);
      if (!rec) {
        this.emitFramed(GATT_CHAR_PROV_UUID, { t: 'paak_err', id, reason: 'phone_not_found' });
        return;
      }
      if (typeof msg.name === 'string' && msg.name.trim()) {
        rec.name = msg.name.trim().slice(0, 32);
      }
      if (typeof msg.paak_enabled === 'boolean') {
        rec.paakEnabled = msg.paak_enabled;
      }
      if (typeof msg.auto_lock === 'boolean') {
        rec.autoLock = msg.auto_lock;
      }
      if (typeof msg.auto_unlock === 'boolean') {
        rec.autoUnlock = msg.auto_unlock;
      }
      if (msg.driver_profile !== undefined) {
        rec.driverProfile = normalizeDriverProfile(msg.driver_profile);
      }
      if (typeof msg.enter_rssi === 'number') {
        rec.enterRssi = Math.max(-95, Math.min(-35, Math.round(msg.enter_rssi)));
      }
      if (typeof msg.exit_rssi === 'number') {
        rec.exitRssi = Math.max(-100, Math.min(-45, Math.round(msg.exit_rssi)));
      }
      if (typeof msg.exit_timeout_s === 'number') {
        rec.exitTimeoutS = Math.max(3, Math.min(120, Math.round(msg.exit_timeout_s)));
      }
      this.emitFramed(GATT_CHAR_PROV_UUID, {
        t: 'paak_ok',
        id,
        phone_id: rec.phoneId,
        name: rec.name,
        paak_enabled: rec.paakEnabled,
        auto_lock: rec.autoLock,
        auto_unlock: rec.autoUnlock,
        driver_profile: rec.driverProfile,
        enter_rssi: rec.enterRssi,
        exit_rssi: rec.exitRssi,
        exit_timeout_s: rec.exitTimeoutS,
      });
      return;
    }

    this.emitFramed(GATT_CHAR_PROV_UUID, { t: 'prov_err', id, reason: 'unknown_op' });
  }

  private handleCatalogWrite(msg: Record<string, unknown>): void {
    const op = String(msg.op ?? (msg.page !== undefined ? 'page' : ''));
    const id = Number(msg.id ?? 0);

    if (op === 'meta' || op === 'version') {
      const ctrl = MOCK_DEFAULT_CATALOG.filter((e) => e.controllable).length;
      this.emitFramed(GATT_CHAR_CATALOG_UUID, {
        t: 'catalog_meta',
        id,
        can_do_version: this.catalogVersion,
        total: MOCK_DEFAULT_CATALOG.length,
        controllable: ctrl,
        all: MOCK_DEFAULT_CATALOG.length,
      });
      return;
    }

    if (op === 'page' || op === 'get') {
      const page = Math.max(0, Number(msg.page ?? 0));
      const pageSize = Math.max(1, Math.min(16, Number(msg.page_size ?? 8)));
      const scope = String(msg.scope ?? 'dashboard');
      const ifVersion = String(msg.if_version ?? '');
      const matching =
        scope === 'controllable'
          ? MOCK_DEFAULT_CATALOG.filter((e) => e.controllable)
          : MOCK_DEFAULT_CATALOG;

      if (ifVersion && ifVersion === this.catalogVersion) {
        this.emitFramed(GATT_CHAR_CATALOG_UUID, {
          t: 'catalog_not_modified',
          id,
          can_do_version: this.catalogVersion,
          scope,
          total: matching.length,
        });
        return;
      }

      const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
      const start = page * pageSize;
      this.emitFramed(GATT_CHAR_CATALOG_UUID, {
        t: 'catalog_page',
        id,
        can_do_version: this.catalogVersion,
        scope,
        page,
        page_size: pageSize,
        total: matching.length,
        total_pages: totalPages,
        done: page + 1 >= totalPages,
        entities: matching.slice(start, start + pageSize),
      });
      return;
    }

    this.emitFramed(GATT_CHAR_CATALOG_UUID, { t: 'catalog_err', id, reason: 'unknown_op' });
  }
}
