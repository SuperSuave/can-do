import {
  FramedNotificationReassembler,
  GATT_CHAR_AUTH_UUID,
  GATT_CHAR_CATALOG_UUID,
  GATT_CHAR_CMD_UUID,
  GATT_CHAR_INFO_UUID,
  GATT_CHAR_PROV_UUID,
  GATT_CHAR_STATE_UUID,
  computeAuthMac,
  decodeFramedJson,
  utf8Decode,
  utf8Encode,
  type AuthChallenge,
  type AuthNotifyMessage,
  type CatalogNotifyMessage,
  type CatalogScope,
  type CatalogSummaryEntity,
  type ClusterNotifyLevel,
  type DeviceInfo,
  type DriverProfileId,
  normalizeDriverProfile,
  type HudNavPayload,
  type ProvisionNotifyMessage,
  type ScannedCanDoDevice,
  type StateNotifyMessage,
  type WifiScanAp,
  type WifiStatusMessage,
} from './protocol';
import {
  buildPhoneLocationCommand,
  isValidPhoneLocationFix,
  type PhoneLocationFix,
} from './parkedLocation';
import type { AppStateStore, CredentialStore, PairedCredential } from './storage';
import type { BleTransport } from './transport';

export interface ConnectOptions {
  /**
   * Silent background PaaK reconnect: subscribes ONLY to AUTH, reads the nonce,
   * and completes HMAC-SHA256 authentication without subscribing to EVENT_STATE,
   * PROVISION, or CATALOG_SUMMARY so the ESP32 stays in low-power STANDBY_FAR
   * (POWER_TIER_STANDBY) until RSSI crosses the NEAR threshold.
   */
  silentBackground?: boolean;
}

export interface ConnectResult {
  deviceInfo: DeviceInfo;
  authenticated: boolean;
  pairingOpen: boolean;
  needsPairing: boolean;
  interactive: boolean;
  phoneId?: string;
  phoneName?: string;
  authError?: string;
}

export interface PaakConfigPatch {
  phoneId?: string;
  name?: string;
  paakEnabled?: boolean;
  autoLock?: boolean;
  autoUnlock?: boolean;
  driverProfile?: DriverProfileId;
  enterRssi?: number;
  exitRssi?: number;
  exitTimeoutS?: number;
}

export interface PaakConfigResult {
  phoneId: string;
  name: string;
  paakEnabled: boolean;
  autoLock: boolean;
  autoUnlock: boolean;
  driverProfile: DriverProfileId;
  enterRssi: number;
  exitRssi: number;
  exitTimeoutS: number;
}

export interface CatalogSyncResult {
  version: string;
  entities: CatalogSummaryEntity[];
  fromCache: boolean;
}

export interface PingResult {
  rssi: number;
  paak: string;
}

export type StateUpdateListener = (entityId: string, value: string, allStates: Record<string, string>) => void;
export type DisconnectListener = (deviceId: string | null) => void;

type AuthWaiter = {
  resolve: (msg: AuthNotifyMessage) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ReqWaiter<T> = {
  resolve: (msg: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class CanDoBleClient {
  private readonly transport: BleTransport;
  private readonly credStore: CredentialStore;
  private readonly appStore: AppStateStore;

  // Separate reassemblers per framed characteristic (AUTH is unframed raw JSON!)
  private readonly stateReasm = new FramedNotificationReassembler();
  private readonly provReasm = new FramedNotificationReassembler();
  private readonly catalogReasm = new FramedNotificationReassembler();

  private activeBleDeviceId: string | null = null;
  private lastBleDeviceId: string | null = null;
  private deviceInfo: DeviceInfo | null = null;
  private authenticated = false;
  private interactiveSubscribed = false;
  private activePhoneId: string | null = null;
  private nextReqId = 1;
  private connectionGen = 0;

  private entityStates: Record<string, string> = {};
  private stateListeners = new Set<StateUpdateListener>();
  private disconnectListeners = new Set<DisconnectListener>();

  private authWaiter: AuthWaiter | null = null;
  private stateWaiters = new Map<number, ReqWaiter<StateNotifyMessage>>();
  private catalogWaiters = new Map<number, ReqWaiter<CatalogNotifyMessage>>();
  private provListeners = new Map<number, (msg: ProvisionNotifyMessage) => void>();

  constructor(transport: BleTransport, credStore: CredentialStore, appStore: AppStateStore) {
    this.transport = transport;
    this.credStore = credStore;
    this.appStore = appStore;
  }

  get isConnected(): boolean {
    return this.activeBleDeviceId !== null;
  }

  get isAuthenticated(): boolean {
    return this.authenticated;
  }

  get isInteractive(): boolean {
    return this.interactiveSubscribed;
  }

  get isMock(): boolean {
    return this.transport.isMock;
  }

  get currentDeviceInfo(): DeviceInfo | null {
    return this.deviceInfo;
  }

  get currentPhoneId(): string | null {
    return this.activePhoneId;
  }

  get currentStates(): Record<string, string> {
    return { ...this.entityStates };
  }

  onStateUpdate(listener: StateUpdateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onDisconnect(listener: DisconnectListener): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  async initialize(): Promise<void> {
    await this.transport.initialize();
  }

  async scan(onDevice: (device: ScannedCanDoDevice) => void, timeoutMs = 10_000): Promise<void> {
    await this.transport.scan(onDevice, timeoutMs);
  }

  async stopScan(): Promise<void> {
    await this.transport.stopScan();
  }

  async connect(bleDeviceId: string, options: ConnectOptions = {}): Promise<ConnectResult> {
    const silentBackground = Boolean(options.silentBackground);
    if (this.activeBleDeviceId && this.activeBleDeviceId !== bleDeviceId) {
      await this.disconnect();
    }

    const connGen = ++this.connectionGen;
    this.resetReassemblers();
    this.interactiveSubscribed = false;
    await this.transport.connect(bleDeviceId, () => {
      this.handleUnexpectedDisconnect(connGen);
    });
    if (connGen !== this.connectionGen) {
      await this.transport.disconnect(bleDeviceId).catch(() => {});
      throw new Error('Disconnected');
    }
    this.activeBleDeviceId = bleDeviceId;
    this.lastBleDeviceId = bleDeviceId;

    // Best-effort MTU negotiation (Android supports requestMtu; iOS negotiates automatically)
    await this.transport.requestMtu(bleDeviceId, 247).catch(() => 247);

    // 1. Read unencrypted DEVICE_INFO
    const info = await this.readDeviceInfo();

    // 2. Subscribe to AUTH before reading/writing AUTH.
    //    Interactive channels (EVENT_STATE / PROVISION / CATALOG_SUMMARY) are subscribed
    //    only after encryption + HMAC authentication succeed, avoiding CCCD writes racing
    //    SMP bonding and keeping silentBackground in low-power STANDBY_FAR.
    await this.transport.startNotifications(bleDeviceId, GATT_CHAR_AUTH_UUID, (data) =>
      this.handleAuthNotify(data)
    );

    // 3. Read encrypted AUTH challenge (triggers OS BLE link encryption/bonding automatically)
    const challengeRaw = await this.transport.read(bleDeviceId, GATT_CHAR_AUTH_UUID);
    const challengeText = utf8Decode(challengeRaw).trim();
    if (!challengeText) {
      throw new Error('BLE AUTH challenge returned empty payload (link encryption may have failed).');
    }
    let challenge: AuthChallenge;
    try {
      challenge = JSON.parse(challengeText) as AuthChallenge;
    } catch {
      throw new Error(`BLE AUTH challenge returned truncated JSON (${challengeRaw.byteLength} bytes).`);
    }
    if ('err' in challenge && challenge.err) {
      throw new Error(`BLE AUTH challenge failed: ${challenge.err}`);
    }
    if (!challenge.nonce) {
      throw new Error('BLE AUTH challenge missing nonce');
    }
    const challengeNonce = challenge.nonce;

    // 4. Auto-authenticate if we have stored Keychain/Keystore credentials for this CAN Do device
    const stored = await this.credStore.get(info.id);
    if (stored) {
      try {
        const mac = await computeAuthMac(stored.keyHex, challengeNonce);
        const resp = await this.writeAuthAndAwait(
          { op: 'auth', phone_id: stored.phoneId, mac },
          4_500
        );
        if (resp.t === 'auth_ok') {
          this.authenticated = true;
          this.activePhoneId = resp.phone_id;
          if (!silentBackground) {
            await this.subscribeInteractiveChannels(bleDeviceId);
          }
          await this.appStore.saveSettings({
            lastDeviceId: info.id,
            lastBleDeviceId: bleDeviceId,
          });
          return {
            deviceInfo: info,
            authenticated: true,
            pairingOpen: Boolean(challenge.pairing),
            needsPairing: false,
            interactive: this.interactiveSubscribed,
            phoneId: resp.phone_id,
            phoneName: resp.name,
          };
        }
        if (resp.t === 'auth_err' && resp.reason === 'invalid_mac') {
          await this.credStore.remove(info.id);
          return {
            deviceInfo: info,
            authenticated: false,
            pairingOpen: Boolean(challenge.pairing),
            needsPairing: true,
            interactive: this.interactiveSubscribed,
            authError: 'Stored phone pairing was rejected or removed. Pair the phone again.',
          };
        }
        return {
          deviceInfo: info,
          authenticated: false,
          pairingOpen: Boolean(challenge.pairing),
          needsPairing: true,
          interactive: this.interactiveSubscribed,
          authError: `Authentication failed (${resp.t === 'auth_err' ? resp.reason : resp.t})`,
        };
      } catch (err) {
        return {
          deviceInfo: info,
          authenticated: false,
          pairingOpen: Boolean(challenge.pairing),
          needsPairing: true,
          interactive: this.interactiveSubscribed,
          authError: err instanceof Error ? err.message : 'Authentication error',
        };
      }
    }

    return {
      deviceInfo: info,
      authenticated: false,
      pairingOpen: Boolean(challenge.pairing),
      needsPairing: true,
      interactive: this.interactiveSubscribed,
    };
  }

  /**
   * Subscribes to EVENT_STATE, PROVISION, and CATALOG_SUMMARY when transitioning
   * from silent background standby into an active foreground UI session.
   */
  async upgradeToInteractive(): Promise<void> {
    const bleId = this.requireBleDeviceId();
    if (this.interactiveSubscribed) return;
    await this.subscribeInteractiveChannels(bleId);
  }

  /**
   * Unsubscribes from EVENT_STATE, PROVISION, and CATALOG_SUMMARY while keeping
   * the authenticated BLE link alive so the ESP32 enters low-power STANDBY_FAR
   * (POWER_TIER_STANDBY) until PaaK proximity reaches NEAR.
   */
  async downgradeToStandby(): Promise<void> {
    const bleId = this.activeBleDeviceId;
    if (!bleId || !this.interactiveSubscribed) return;
    this.interactiveSubscribed = false;
    this.resetReassemblers();
    await Promise.allSettled([
      this.transport.stopNotifications(bleId, GATT_CHAR_STATE_UUID),
      this.transport.stopNotifications(bleId, GATT_CHAR_PROV_UUID),
      this.transport.stopNotifications(bleId, GATT_CHAR_CATALOG_UUID),
    ]);
  }

  private async subscribeInteractiveChannels(bleDeviceId: string): Promise<void> {
    await this.transport.startNotifications(bleDeviceId, GATT_CHAR_STATE_UUID, (data) =>
      this.handleStateNotify(data)
    );
    await this.transport.startNotifications(bleDeviceId, GATT_CHAR_PROV_UUID, (data) =>
      this.handleProvNotify(data)
    );
    await this.transport.startNotifications(bleDeviceId, GATT_CHAR_CATALOG_UUID, (data) =>
      this.handleCatalogNotify(data)
    );
    this.interactiveSubscribed = true;
  }

  async readDeviceInfo(): Promise<DeviceInfo> {
    if (!this.activeBleDeviceId && this.lastBleDeviceId) {
      const res = await this.connect(this.lastBleDeviceId);
      return res.deviceInfo;
    }
    const bleId = this.requireBleDeviceId();
    const raw = await this.transport.read(bleId, GATT_CHAR_INFO_UUID);
    const text = utf8Decode(raw).trim();
    if (text.length > 0) {
      try {
        const info = JSON.parse(text) as DeviceInfo;
        this.deviceInfo = info;
        return info;
      } catch {
        // Fall through to legacy firmware / truncated-payload recovery below
      }
    }

    // Legacy firmware (2026.12.28-r001..r005) had a 256-byte cap on GATT DEVICE_INFO that
    // caused NimBLE to return 0 bytes once remote_buses/mitm_bridge_enabled pushed the JSON
    // over 256 bytes. Recover using cached info or the saved credential for this BLE device
    // so paired phones can still authenticate, control the car, and update firmware.
    if (this.deviceInfo?.id) {
      return this.deviceInfo;
    }
    const savedIds = await this.credStore.listDeviceIds();
    for (const id of savedIds) {
      const cred = await this.credStore.get(id);
      if (cred && cred.bleDeviceId === bleId) {
        const fallbackInfo: DeviceInfo = {
          v: 1,
          fw: '',
          cat_ver: '',
          id: cred.deviceId,
          paired: true,
          pairing: false,
          unprov: false,
          wifi: false,
          ip: '',
          mdns: '',
          vbat: 0,
        };
        this.deviceInfo = fallbackInfo;
        return fallbackInfo;
      }
    }
    throw new Error(
      `BLE device info payload was empty or truncated (${raw.byteLength} bytes). Update ESP32 firmware to fix the 256-byte DEVICE_INFO limit.`
    );
  }

  async pair(phoneName: string): Promise<PairedCredential> {
    // ESP32 enforces a 5s AUTH_TIMEOUT_MS on unauthenticated connections;
    // if it kicked the idle pre-pair link while the user was typing, reconnect transparently.
    if (!this.activeBleDeviceId && this.lastBleDeviceId) {
      const reconn = await this.connect(this.lastBleDeviceId);
      if (reconn.authenticated) {
        const existing = await this.credStore.get(reconn.deviceInfo.id);
        if (existing) return existing;
      }
    }
    const bleId = this.requireBleDeviceId();
    const info = this.deviceInfo ?? (await this.readDeviceInfo());
    const cleanName = phoneName.trim().slice(0, 32) || 'CAN Do Phone';

    const resp = await this.writeAuthAndAwait({ op: 'pair', name: cleanName }, 6_000);
    if (resp.t !== 'pair_ok') {
      const reason = resp.t === 'pair_err' || resp.t === 'auth_err' ? resp.reason : resp.t;
      throw new Error(`Pairing failed: ${reason}`);
    }

    const cred: PairedCredential = {
      deviceId: info.id,
      bleDeviceId: bleId,
      phoneId: resp.phone_id,
      keyHex: resp.key,
      phoneName: cleanName,
      pairedAt: new Date().toISOString(),
    };

    await this.credStore.set(cred);
    this.authenticated = true;
    this.activePhoneId = cred.phoneId;
    if (!this.interactiveSubscribed) {
      await this.subscribeInteractiveChannels(bleId);
    }
    await this.appStore.saveSettings({
      lastDeviceId: info.id,
      lastBleDeviceId: bleId,
    });
    await this.readDeviceInfo().catch(() => {});
    return cred;
  }

  async unpair(phoneId?: string): Promise<boolean> {
    this.requireAuthenticated();
    const targetId = phoneId ?? this.activePhoneId;
    if (!targetId) return false;
    const resp = await this.writeAuthAndAwait({ op: 'unpair', phone_id: targetId }, 5_000);
    if (resp.t === 'unpair_ok') {
      if (this.deviceInfo && targetId === this.activePhoneId) {
        await this.credStore.remove(this.deviceInfo.id);
      }
      return true;
    }
    return false;
  }

  async ping(): Promise<PingResult> {
    this.requireAuthenticated();
    if (!this.interactiveSubscribed) {
      await this.upgradeToInteractive();
    }
    const id = this.nextId();
    const resp = await this.writeCmdAndAwait(id, { op: 'ping', id }, 5_000);
    if (resp.t !== 'pong') {
      throw new Error(`Unexpected ping response: ${resp.t}`);
    }
    return { rssi: resp.rssi, paak: resp.paak };
  }

  async syncState(
    entities?: readonly string[],
    options?: { notifyListeners?: boolean }
  ): Promise<Record<string, string>> {
    this.requireAuthenticated();
    if (!this.interactiveSubscribed) {
      await this.upgradeToInteractive();
    }
    const notifyListeners = options?.notifyListeners === true;
    const batches = this.buildStateSyncBatches(entities);
    let syncedAny = false;
    let lastError: unknown = null;
    for (const batch of batches) {
      try {
        const id = this.nextId();
        const payload: Record<string, unknown> = { op: 'state_sync', id };
        if (batch && batch.length > 0) {
          payload.entities = batch;
        }
        const resp = await this.writeCmdAndAwait(id, payload, 7_000);
        if (resp.t !== 'sync') {
          throw new Error(`Unexpected state_sync response: ${resp.t}`);
        }
        syncedAny = true;
        this.entityStates = { ...this.entityStates, ...resp.states };
        if (notifyListeners) {
          for (const [k, v] of Object.entries(resp.states)) {
            this.notifyStateListeners(k, v);
          }
        }
      } catch (err) {
        lastError = err;
        if (!this.activeBleDeviceId || !this.authenticated) {
          throw err;
        }
      }
    }
    if (!syncedAny && lastError) {
      throw lastError;
    }
    return { ...this.entityStates };
  }

  private buildStateSyncBatches(entities?: readonly string[]): Array<string[] | undefined> {
    if (!entities || entities.length === 0) {
      return [undefined];
    }
    // Keep each state_sync write <= 210 bytes (fits in a single ATT write at MTU 247
    // and well under firmware GATT_RX_MAX_PAYLOAD=512) so every reply stays small & untruncated.
    const maxWriteBytes = 210;
    const baseOverhead = 46; // {"op":"state_sync","id":65000,"entities":[]}
    const batches: string[][] = [];
    let current: string[] = [];
    let bytes = baseOverhead;

    for (const rawId of entities) {
      const entityId = rawId.trim();
      if (!entityId) continue;
      const entryCost = entityId.length + 3; // "id",
      if (current.length > 0 && bytes + entryCost > maxWriteBytes) {
        batches.push(current);
        current = [entityId];
        bytes = baseOverhead + entryCost;
      } else {
        current.push(entityId);
        bytes += entryCost;
      }
    }
    if (current.length > 0) {
      batches.push(current);
    }
    return batches.length > 0 ? batches : [undefined];
  }

  async sendCommand(
    entity: string,
    command: string,
    extra?: { mode?: string; action?: string }
  ): Promise<boolean> {
    this.requireAuthenticated();
    if (!this.interactiveSubscribed) {
      await this.upgradeToInteractive();
    }
    const id = this.nextId();
    const payload: Record<string, unknown> = {
      op: 'cmd',
      id,
      entity,
      command,
      ...(extra?.mode ? { mode: extra.mode } : {}),
      ...(extra?.action ? { action: extra.action } : {}),
    };
    const resp = await this.writeCmdAndAwait(id, payload, 6_000);
    if (resp.t !== 'ack') {
      throw new Error(`Unexpected command response: ${resp.t}`);
    }
    return resp.ok;
  }

  async sendNav(nav: HudNavPayload): Promise<boolean> {
    this.requireAuthenticated();
    const id = this.nextId();
    const payload: Record<string, unknown> = { op: 'nav', id, ...nav };
    const resp = await this.writeCmdAndAwait(id, payload, 5_000);
    if (resp.t !== 'ack') {
      throw new Error(`Unexpected nav response: ${resp.t}`);
    }
    return resp.ok;
  }

  async sendNotify(
    message: string,
    level: ClusterNotifyLevel = 'info',
    holdMs?: number
  ): Promise<boolean> {
    this.requireAuthenticated();
    const id = this.nextId();
    const payload: Record<string, unknown> = {
      op: 'notify',
      id,
      message,
      level,
      ...(typeof holdMs === 'number' && holdMs > 0 ? { hold_ms: Math.round(holdMs) } : {}),
    };
    const resp = await this.writeCmdAndAwait(id, payload, 5_000);
    if (resp.t !== 'ack') {
      throw new Error(`Unexpected notify response: ${resp.t}`);
    }
    return resp.ok;
  }

  async sendLocation(fix: PhoneLocationFix): Promise<boolean> {
    this.requireAuthenticated();
    if (!isValidPhoneLocationFix(fix)) {
      throw new Error('Invalid phone location');
    }
    const id = this.nextId();
    const payload = buildPhoneLocationCommand(id, fix);
    const resp = await this.writeCmdAndAwait(id, payload, 4_000);
    if (resp.t !== 'ack') {
      throw new Error(`Unexpected location response: ${resp.t}`);
    }
    return resp.ok;
  }

  async sendRawCmdJson(rawJson: string): Promise<boolean> {
    this.requireAuthenticated();
    const bleId = this.requireBleDeviceId();
    await this.transport.write(bleId, GATT_CHAR_CMD_UUID, utf8Encode(rawJson));
    return true;
  }

  async scanWifi(): Promise<WifiScanAp[]> {
    this.requireAuthenticated();
    const bleId = this.requireBleDeviceId();
    const id = this.nextId();

    return new Promise<WifiScanAp[]>((resolve, reject) => {
      const seen = new Map<string, WifiScanAp>();
      const timer = setTimeout(() => {
        this.provListeners.delete(id);
        reject(new Error('Wi-Fi scan timed out'));
      }, 15_000);

      this.provListeners.set(id, (msg) => {
        if (msg.t === 'wifi_scan') {
          if (msg.state === 'error') {
            clearTimeout(timer);
            this.provListeners.delete(id);
            reject(new Error(`Wi-Fi scan error: ${msg.reason ?? 'busy'}`));
          }
          return;
        }
        if (msg.t === 'wifi_scan_result') {
          for (const ap of msg.networks) {
            if (!ap.ssid) continue;
            const prev = seen.get(ap.ssid);
            if (!prev || ap.rssi > prev.rssi) {
              seen.set(ap.ssid, ap);
            }
          }
          if (msg.done) {
            clearTimeout(timer);
            this.provListeners.delete(id);
            const sorted = [...seen.values()].sort((a, b) => b.rssi - a.rssi);
            resolve(sorted);
          }
          return;
        }
        if (msg.t === 'prov_err') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(new Error(`Provisioning error: ${msg.reason}`));
        }
      });

      this.transport
        .write(bleId, GATT_CHAR_PROV_UUID, utf8Encode(JSON.stringify({ op: 'wifi_scan', id })))
        .catch((err) => {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  async connectWifi(
    ssid: string,
    password: string,
    priority = 80,
    onProgress?: (status: WifiStatusMessage) => void
  ): Promise<WifiStatusMessage> {
    this.requireAuthenticated();
    const bleId = this.requireBleDeviceId();
    const id = this.nextId();

    return new Promise<WifiStatusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.provListeners.delete(id);
        reject(new Error('Wi-Fi connection timed out'));
      }, 38_000);

      this.provListeners.set(id, (msg) => {
        if (msg.t === 'wifi_add_err' || msg.t === 'prov_err') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(new Error(`Wi-Fi configuration failed: ${msg.reason}`));
          return;
        }
        if (msg.t === 'wifi_status') {
          onProgress?.(msg);
          if (msg.state === 'connected' || msg.state === 'failed') {
            clearTimeout(timer);
            this.provListeners.delete(id);
            this.readDeviceInfo().catch(() => {});
            resolve(msg);
          }
        }
      });

      const payload = {
        op: 'wifi_add',
        id,
        ssid,
        password,
        priority,
        connect: true,
      };
      this.transport
        .write(bleId, GATT_CHAR_PROV_UUID, utf8Encode(JSON.stringify(payload)))
        .catch((err) => {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  async getWifiStatus(): Promise<WifiStatusMessage> {
    this.requireAuthenticated();
    const bleId = this.requireBleDeviceId();
    const id = this.nextId();

    return new Promise<WifiStatusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.provListeners.delete(id);
        reject(new Error('Wi-Fi status timed out'));
      }, 6_000);

      this.provListeners.set(id, (msg) => {
        if (msg.t === 'wifi_status') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          resolve(msg);
        } else if (msg.t === 'prov_err') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(new Error(`Provisioning error: ${msg.reason}`));
        }
      });

      this.transport
        .write(bleId, GATT_CHAR_PROV_UUID, utf8Encode(JSON.stringify({ op: 'wifi_status', id })))
        .catch((err) => {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  async getPaakConfig(phoneId?: string): Promise<PaakConfigResult> {
    this.requireAuthenticated();
    await this.upgradeToInteractive();
    const bleId = this.requireBleDeviceId();
    const id = this.nextId();

    const payload: Record<string, unknown> = { op: 'get_paak', id };
    if (phoneId) payload.phone_id = phoneId;

    return new Promise<PaakConfigResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.provListeners.delete(id);
        reject(new Error('Phone settings lookup timed out'));
      }, 6_000);

      this.provListeners.set(id, (msg) => {
        if (msg.t === 'paak_ok') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          resolve({
            phoneId: msg.phone_id,
            name: msg.name,
            paakEnabled: msg.paak_enabled,
            autoLock: msg.auto_lock ?? true,
            autoUnlock: msg.auto_unlock ?? false,
            driverProfile: normalizeDriverProfile(msg.driver_profile),
            enterRssi: msg.enter_rssi,
            exitRssi: msg.exit_rssi,
            exitTimeoutS: msg.exit_timeout_s,
          });
        } else if (msg.t === 'paak_err' || msg.t === 'prov_err') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(new Error(`Phone settings lookup failed: ${msg.reason}`));
        }
      });

      this.transport
        .write(bleId, GATT_CHAR_PROV_UUID, utf8Encode(JSON.stringify(payload)))
        .catch((err) => {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  async setPaakConfig(patch: PaakConfigPatch): Promise<PaakConfigResult> {
    this.requireAuthenticated();
    await this.upgradeToInteractive();
    const bleId = this.requireBleDeviceId();
    const id = this.nextId();

    const payload: Record<string, unknown> = { op: 'set_paak', id };
    if (patch.phoneId) payload.phone_id = patch.phoneId;
    if (patch.name) payload.name = patch.name;
    if (typeof patch.paakEnabled === 'boolean') payload.paak_enabled = patch.paakEnabled;
    if (typeof patch.autoLock === 'boolean') payload.auto_lock = patch.autoLock;
    if (typeof patch.autoUnlock === 'boolean') payload.auto_unlock = patch.autoUnlock;
    if (patch.driverProfile !== undefined) payload.driver_profile = patch.driverProfile;
    if (typeof patch.enterRssi === 'number') {
      payload.enter_rssi = Math.max(-95, Math.min(-35, Math.round(patch.enterRssi)));
    }
    if (typeof patch.exitRssi === 'number') {
      payload.exit_rssi = Math.max(-100, Math.min(-45, Math.round(patch.exitRssi)));
    }
    if (typeof patch.exitTimeoutS === 'number') {
      payload.exit_timeout_s = Math.max(3, Math.min(120, Math.round(patch.exitTimeoutS)));
    }

    return new Promise<PaakConfigResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.provListeners.delete(id);
        reject(new Error('Phone auto lock and unlock setup timed out'));
      }, 6_000);

      this.provListeners.set(id, (msg) => {
        if (msg.t === 'paak_ok') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          resolve({
            phoneId: msg.phone_id,
            name: msg.name,
            paakEnabled: msg.paak_enabled,
            autoLock: msg.auto_lock ?? (patch.autoLock ?? true),
            autoUnlock: msg.auto_unlock ?? (patch.autoUnlock ?? false),
            driverProfile:
              msg.driver_profile !== undefined
                ? normalizeDriverProfile(msg.driver_profile)
                : (patch.driverProfile ?? 'none'),
            enterRssi: msg.enter_rssi,
            exitRssi: msg.exit_rssi,
            exitTimeoutS: msg.exit_timeout_s,
          });
        } else if (msg.t === 'paak_err' || msg.t === 'prov_err') {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(new Error(`Phone auto lock and unlock setup failed: ${msg.reason}`));
        }
      });

      this.transport
        .write(bleId, GATT_CHAR_PROV_UUID, utf8Encode(JSON.stringify(payload)))
        .catch((err) => {
          clearTimeout(timer);
          this.provListeners.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  async syncCatalogSummary(scope: CatalogScope = 'dashboard'): Promise<CatalogSyncResult> {
    this.requireAuthenticated();
    if (!this.interactiveSubscribed) {
      await this.upgradeToInteractive();
    }
    const info = this.deviceInfo ?? (await this.readDeviceInfo());
    const cached = await this.appStore.getCatalogCache(info.id, scope);
    const ifVersion = cached?.version ?? '';

    const firstId = this.nextId();
    const firstResp = await this.writeCatalogAndAwait(
      firstId,
      { op: 'page', id: firstId, page: 0, page_size: 8, scope, if_version: ifVersion },
      8_000
    );

    if (firstResp.t === 'catalog_not_modified' && cached) {
      return {
        version: firstResp.can_do_version,
        entities: cached.entities,
        fromCache: true,
      };
    }

    if (firstResp.t !== 'catalog_page') {
      const reason = firstResp.t === 'catalog_err' ? firstResp.reason : firstResp.t;
      throw new Error(`Catalog sync failed: ${reason}`);
    }

    const version = firstResp.can_do_version;
    const collected: CatalogSummaryEntity[] = [...firstResp.entities];
    let done = firstResp.done;
    let page = 1;

    while (!done && page < Math.max(firstResp.total_pages, 64)) {
      const reqId = this.nextId();
      const nextResp = await this.writeCatalogAndAwait(
        reqId,
        { op: 'page', id: reqId, page, page_size: 8, scope },
        8_000
      );
      if (nextResp.t !== 'catalog_page') {
        const reason = nextResp.t === 'catalog_err' ? nextResp.reason : nextResp.t;
        throw new Error(`Catalog page ${page} failed: ${reason}`);
      }
      collected.push(...nextResp.entities);
      done = nextResp.done;
      page += 1;
    }

    await this.appStore.setCatalogCache(info.id, {
      version,
      scope,
      fetchedAt: new Date().toISOString(),
      entities: collected,
    });

    return { version, entities: collected, fromCache: false };
  }

  /**
   * Best-effort sync of selected vehicle_id to ESP32 /api/preferences when on LAN Wi-Fi.
   * Silently returns false in BLE-only mode or when phone is not on the same subnet.
   */
  async syncVehiclePreferenceOverLan(ip: string, vehicleId: string): Promise<boolean> {
    if (!ip || this.transport.isMock) return false;
    const baseUrl = `http://${ip}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
      let existing: Record<string, unknown> = {};
      try {
        const getRes = await fetch(`${baseUrl}/api/preferences`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (getRes.ok) {
          const parsed = await getRes.json();
          if (parsed && typeof parsed === 'object') {
            existing = parsed as Record<string, unknown>;
          }
        }
      } catch {
        // Proceed with minimal patch if GET fails
      }

      const postRes = await fetch(`${baseUrl}/api/preferences`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...existing,
          vehicle_id: vehicleId,
          onboarding_completed: true,
        }),
        signal: controller.signal,
      });
      return postRes.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async disconnect(): Promise<void> {
    ++this.connectionGen;
    const bleId = this.activeBleDeviceId;
    this.activeBleDeviceId = null;
    this.lastBleDeviceId = null;
    this.authenticated = false;
    this.interactiveSubscribed = false;
    this.activePhoneId = null;
    this.rejectAllPending(new Error('Disconnected'));
    this.resetReassemblers();

    if (bleId) {
      await Promise.allSettled([
        this.transport.stopNotifications(bleId, GATT_CHAR_AUTH_UUID),
        this.transport.stopNotifications(bleId, GATT_CHAR_STATE_UUID),
        this.transport.stopNotifications(bleId, GATT_CHAR_PROV_UUID),
        this.transport.stopNotifications(bleId, GATT_CHAR_CATALOG_UUID),
      ]);
      await this.transport.disconnect(bleId);
    }
  }

  private handleUnexpectedDisconnect(connGen: number): void {
    if (connGen !== this.connectionGen) {
      return;
    }
    const lastId = this.deviceInfo?.id ?? null;
    this.activeBleDeviceId = null;
    this.authenticated = false;
    this.interactiveSubscribed = false;
    this.activePhoneId = null;
    this.rejectAllPending(new Error('BLE connection lost'));
    this.resetReassemblers();
    for (const cb of this.disconnectListeners) {
      cb(lastId);
    }
  }

  private resetReassemblers(): void {
    this.stateReasm.reset();
    this.provReasm.reset();
    this.catalogReasm.reset();
  }

  private rejectAllPending(err: Error): void {
    if (this.authWaiter) {
      clearTimeout(this.authWaiter.timer);
      this.authWaiter.reject(err);
      this.authWaiter = null;
    }
    for (const w of this.stateWaiters.values()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.stateWaiters.clear();
    for (const w of this.catalogWaiters.values()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.catalogWaiters.clear();
    this.provListeners.clear();
  }

  private nextId(): number {
    const id = this.nextReqId;
    this.nextReqId = (this.nextReqId % 65_000) + 1;
    return id;
  }

  private requireBleDeviceId(): string {
    if (!this.activeBleDeviceId) {
      throw new Error('Not connected to a CAN Do module');
    }
    return this.activeBleDeviceId;
  }

  private requireAuthenticated(): void {
    this.requireBleDeviceId();
    if (!this.authenticated) {
      throw new Error('BLE session is not authenticated');
    }
  }

  private handleAuthNotify(data: Uint8Array): void {
    try {
      // AUTH notifications are unframed raw UTF-8 JSON (send_auth_notify in ble_gatt_srv.cpp)
      const msg = JSON.parse(utf8Decode(data)) as AuthNotifyMessage;
      const waiter = this.authWaiter;
      if (waiter) {
        clearTimeout(waiter.timer);
        this.authWaiter = null;
        waiter.resolve(msg);
      }
    } catch {
      // Ignore malformed notify
    }
  }

  private handleStateNotify(data: Uint8Array): void {
    try {
      const complete = this.stateReasm.feed(data);
      if (!complete) return;
      const msg = decodeFramedJson<StateNotifyMessage>(complete);
      if (msg.t === 'st') {
        this.entityStates[msg.e] = msg.v;
        this.notifyStateListeners(msg.e, msg.v);
        return;
      }
      const waiter = this.stateWaiters.get(msg.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.stateWaiters.delete(msg.id);
        waiter.resolve(msg);
      }
    } catch {
      this.stateReasm.reset();
    }
  }

  private handleProvNotify(data: Uint8Array): void {
    try {
      const complete = this.provReasm.feed(data);
      if (!complete) return;
      const msg = decodeFramedJson<ProvisionNotifyMessage>(complete);
      const listener = this.provListeners.get(msg.id);
      if (listener) {
        listener(msg);
      }
    } catch {
      this.provReasm.reset();
    }
  }

  private handleCatalogNotify(data: Uint8Array): void {
    try {
      const complete = this.catalogReasm.feed(data);
      if (!complete) return;
      const msg = decodeFramedJson<CatalogNotifyMessage>(complete);
      const waiter = this.catalogWaiters.get(msg.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.catalogWaiters.delete(msg.id);
        waiter.resolve(msg);
      }
    } catch {
      this.catalogReasm.reset();
    }
  }

  private notifyStateListeners(entityId: string, value: string): void {
    const snap = { ...this.entityStates };
    for (const cb of this.stateListeners) {
      cb(entityId, value, snap);
    }
  }

  private writeAuthAndAwait(payload: Record<string, unknown>, timeoutMs: number): Promise<AuthNotifyMessage> {
    const bleId = this.requireBleDeviceId();
    return new Promise<AuthNotifyMessage>((resolve, reject) => {
      if (this.authWaiter) {
        clearTimeout(this.authWaiter.timer);
        this.authWaiter.reject(new Error('Superseded by new AUTH request'));
      }
      const timer = setTimeout(() => {
        this.authWaiter = null;
        reject(new Error('AUTH notification timed out'));
      }, timeoutMs);
      this.authWaiter = { resolve, reject, timer };
      this.transport
        .write(bleId, GATT_CHAR_AUTH_UUID, utf8Encode(JSON.stringify(payload)))
        .catch((err) => {
          if (this.authWaiter) {
            clearTimeout(this.authWaiter.timer);
            this.authWaiter = null;
          }
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  private writeCmdAndAwait(
    id: number,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<StateNotifyMessage> {
    const bleId = this.requireBleDeviceId();
    return new Promise<StateNotifyMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stateWaiters.delete(id);
        reject(new Error(`COMMAND request ${id} timed out`));
      }, timeoutMs);
      this.stateWaiters.set(id, { resolve, reject, timer });
      this.transport
        .write(bleId, GATT_CHAR_CMD_UUID, utf8Encode(JSON.stringify(payload)))
        .catch((err) => {
          clearTimeout(timer);
          this.stateWaiters.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  private writeCatalogAndAwait(
    id: number,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<CatalogNotifyMessage> {
    const bleId = this.requireBleDeviceId();
    return new Promise<CatalogNotifyMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.catalogWaiters.delete(id);
        reject(new Error(`CATALOG request ${id} timed out`));
      }, timeoutMs);
      this.catalogWaiters.set(id, { resolve, reject, timer });
      this.transport
        .write(bleId, GATT_CHAR_CATALOG_UUID, utf8Encode(JSON.stringify(payload)))
        .catch((err) => {
          clearTimeout(timer);
          this.catalogWaiters.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }
}
