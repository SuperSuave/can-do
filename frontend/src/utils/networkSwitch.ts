/**
 * Pure state-machine & validation logic for Wi-Fi network switching
 * (onboarding deferred connection, Device Dashboard Wi-Fi switches,
 * and unsolicited device roaming notifications).
 */

export interface OnboardingWifiConfig {
  ssid: string;
  password: string;
  priority: number;
}

export type NetworkSwitchSource = 'onboarding' | 'settings' | 'device_roam';

export type NetworkSwitchPhase = 'saving' | 'switching' | 'connected' | 'failed';

export type ApFallbackModeString = 'auto' | 'always_on' | 'disabled';

export interface NetworkSwitchSession {
  source: NetworkSwitchSource;
  targetSsid: string;
  previousSsid?: string;
  wasOnSoftAp: boolean;
  apMode?: ApFallbackModeString;
  phase: NetworkSwitchPhase;
  newIp?: string;
  mdnsHost?: string;
  apStopping?: boolean;
  errorMessage?: string;
  lostPreviousLink?: boolean;
  startedAt: number;
}

export interface WifiStatusPayload {
  sta_connected?: boolean;
  sta_ssid?: string;
  sta_ip?: string;
  ap_active?: boolean;
  ap_ip?: string;
  ap_mode?: string;
  switching?: boolean;
  target_ssid?: string;
  switch_state?: string;
  switch_error?: string;
  ap_stopping?: boolean;
  mdns_host?: string;
  device_id?: string;
}

export interface WifiSwitchWsEvent {
  type: 'wifi_switch';
  event: 'switching' | 'connected' | 'failed' | string;
  ssid?: string;
  ip?: string;
  mdns_host?: string;
  ap_active?: boolean;
  ap_stopping?: boolean;
  reason?: string;
}

export interface NetworkSwitchGuidance {
  headline: string;
  summary: string;
  nextSteps: string[];
}

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length;
  }
  return unescape(encodeURIComponent(value)).length;
}

export function validateWifiCredentials(
  rawSsid: string,
  rawPassword: string
): string | null {
  const ssid = rawSsid.trim();
  if (!ssid) {
    if (rawPassword.length > 0) {
      return 'Enter a Network Name (SSID) or clear the password to skip Wi-Fi setup.';
    }
    return null;
  }

  if (utf8ByteLength(ssid) > 32) {
    return 'Network Name (SSID) must be 32 bytes or fewer.';
  }

  const pwdBytes = utf8ByteLength(rawPassword);
  if (pwdBytes > 64) {
    return 'Wi-Fi password must be 64 characters or fewer.';
  }
  if (pwdBytes > 0 && pwdBytes < 8) {
    return 'WPA2/WPA3 passwords must be at least 8 characters (or leave blank for an open network).';
  }

  return null;
}

export function normalizeOnboardingWifi(
  rawSsid: string,
  rawPassword: string,
  priority = 100
): OnboardingWifiConfig | null {
  const ssid = rawSsid.trim();
  if (!ssid) return null;
  const validationError = validateWifiCredentials(ssid, rawPassword);
  if (validationError) return null;
  return {
    ssid,
    password: rawPassword,
    priority: Math.max(1, Math.min(100, Math.round(priority))),
  };
}

export function normalizeApMode(mode?: string): ApFallbackModeString | undefined {
  if (mode === 'auto' || mode === 'always_on' || mode === 'disabled') {
    return mode;
  }
  return undefined;
}

export function isValidStationIp(ip?: string): boolean {
  if (!ip) return false;
  const trimmed = ip.trim();
  if (!trimmed || trimmed === '0.0.0.0' || trimmed === '--') return false;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed);
}

export function detectSoftApConnection(
  originHost: string,
  wifiStatus?: Pick<WifiStatusPayload, 'ap_active' | 'sta_connected' | 'ap_ip'> | null
): boolean {
  const cleanHost = (originHost || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .trim()
    .toLowerCase();

  const apIp = (wifiStatus?.ap_ip || '192.168.4.1').trim().toLowerCase();
  if (cleanHost === apIp || cleanHost === '192.168.4.1') {
    return true;
  }
  if (wifiStatus && wifiStatus.ap_active === true && wifiStatus.sta_connected === false) {
    return true;
  }
  return false;
}

export function resolveMdnsHost(mdnsHost?: string, deviceId?: string): string | undefined {
  const direct = (mdnsHost || '').trim();
  if (direct) {
    return direct.endsWith('.local') ? direct : `${direct}.local`;
  }
  const id = (deviceId || '').trim();
  if (id) {
    return id.endsWith('.local') ? id : `${id}.local`;
  }
  return undefined;
}

export function buildSwitchTargetUrls(session: Pick<NetworkSwitchSession, 'newIp' | 'mdnsHost'>): string[] {
  const urls: string[] = [];
  if (isValidStationIp(session.newIp)) {
    urls.push(`http://${session.newIp!.trim()}`);
  }
  if (session.mdnsHost && session.mdnsHost.trim()) {
    const cleanMdns = session.mdnsHost.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const mdnsUrl = `http://${cleanMdns}`;
    if (!urls.includes(mdnsUrl)) {
      urls.push(mdnsUrl);
    }
  }
  return urls;
}

export function createNetworkSwitchSession(params: {
  source: NetworkSwitchSource;
  targetSsid: string;
  previousSsid?: string;
  wasOnSoftAp: boolean;
  apMode?: string;
  mdnsHost?: string;
  deviceId?: string;
  phase?: NetworkSwitchPhase;
  now?: number;
}): NetworkSwitchSession {
  return {
    source: params.source,
    targetSsid: params.targetSsid.trim(),
    previousSsid: params.previousSsid?.trim() || undefined,
    wasOnSoftAp: params.wasOnSoftAp,
    apMode: normalizeApMode(params.apMode),
    phase: params.phase ?? 'switching',
    mdnsHost: resolveMdnsHost(params.mdnsHost, params.deviceId),
    startedAt: params.now ?? Date.now(),
  };
}

export function reconcileWifiStatusIntoSession(
  session: NetworkSwitchSession,
  status: WifiStatusPayload
): NetworkSwitchSession {
  const mdnsHost = resolveMdnsHost(status.mdns_host, status.device_id) || session.mdnsHost;
  const apMode = normalizeApMode(status.ap_mode) || session.apMode;
  const targetMatchesStatus =
    !status.target_ssid || status.target_ssid === session.targetSsid;

  // 1. Explicit connected state for our target SSID
  if (
    status.sta_connected &&
    status.sta_ssid === session.targetSsid &&
    isValidStationIp(status.sta_ip)
  ) {
    return {
      ...session,
      phase: 'connected',
      newIp: status.sta_ip!.trim(),
      mdnsHost,
      apMode,
      apStopping: Boolean(status.ap_stopping || (session.wasOnSoftAp && apMode !== 'always_on')),
      errorMessage: undefined,
      lostPreviousLink: false,
    };
  }

  // 2. Explicit failure reported by firmware for our target SSID
  if (status.switch_state === 'failed' && targetMatchesStatus && !status.switching) {
    return {
      ...session,
      phase: 'failed',
      mdnsHost,
      apMode,
      apStopping: false,
      errorMessage:
        (status.switch_error || '').trim() ||
        `Could not connect to "${session.targetSsid}". Verify the password and 2.4 GHz signal.`,
    };
  }

  // 3. Still switching (or firmware hasn't started the switch yet)
  return {
    ...session,
    phase: session.phase === 'saving' ? 'switching' : session.phase,
    mdnsHost,
    apMode,
    apStopping: Boolean(status.ap_stopping),
  };
}

export function reconcileWsWifiSwitchEvent(
  current: NetworkSwitchSession | null,
  msg: WifiSwitchWsEvent,
  context: {
    originHost: string;
    currentSsid?: string;
    apMode?: string;
    deviceId?: string;
    now?: number;
  }
): NetworkSwitchSession | null {
  if (!msg || msg.type !== 'wifi_switch') {
    return current;
  }

  const targetSsid = (msg.ssid || current?.targetSsid || '').trim();
  const mdnsHost = resolveMdnsHost(msg.mdns_host, context.deviceId) || current?.mdnsHost;
  const wasOnSoftAp =
    current?.wasOnSoftAp ??
    detectSoftApConnection(context.originHost, {
      ap_active: msg.ap_active,
      sta_connected: Boolean(context.currentSsid),
    });

  if (msg.event === 'switching') {
    if (!targetSsid) return current;
    if (current && current.targetSsid === targetSsid && current.phase !== 'failed') {
      return {
        ...current,
        phase: 'switching',
        mdnsHost,
        errorMessage: undefined,
      };
    }
    return createNetworkSwitchSession({
      source: 'device_roam',
      targetSsid,
      previousSsid: context.currentSsid,
      wasOnSoftAp,
      apMode: context.apMode,
      mdnsHost,
      phase: 'switching',
      now: context.now,
    });
  }

  if (msg.event === 'connected') {
    if (!current) {
      // Only open a modal for an unexpected connected event if we were actively switching
      return null;
    }
    if (targetSsid && targetSsid !== current.targetSsid) {
      return current;
    }
    return {
      ...current,
      phase: 'connected',
      newIp: isValidStationIp(msg.ip) ? msg.ip!.trim() : current.newIp,
      mdnsHost,
      apStopping: Boolean(msg.ap_stopping),
      errorMessage: undefined,
      lostPreviousLink: false,
    };
  }

  if (msg.event === 'failed') {
    if (!current) {
      return null;
    }
    if (targetSsid && targetSsid !== current.targetSsid) {
      return current;
    }
    return {
      ...current,
      phase: 'failed',
      mdnsHost,
      apStopping: false,
      errorMessage:
        (msg.reason || '').trim() ||
        `Could not connect to "${current.targetSsid}".`,
    };
  }

  return current;
}

export function formatSwitchGuidance(session: NetworkSwitchSession): NetworkSwitchGuidance {
  const mdnsUrl = session.mdnsHost ? `http://${session.mdnsHost}` : null;
  const ipUrl = isValidStationIp(session.newIp) ? `http://${session.newIp}` : null;
  const bestAddress = ipUrl || mdnsUrl || 'your router’s DHCP address for CAN Do';

  if (session.phase === 'saving') {
    return {
      headline: `Saving "${session.targetSsid}"...`,
      summary: 'Storing your Wi-Fi credentials securely on CAN Do before switching networks.',
      nextSteps: [],
    };
  }

  if (session.phase === 'switching') {
    if (session.lostPreviousLink) {
      return {
        headline: `Handing Off to "${session.targetSsid}"`,
        summary: session.wasOnSoftAp
          ? `CAN Do's setup hotspot has disconnected because the device is joining "${session.targetSsid}". This is expected.`
          : `The previous Wi-Fi link dropped while CAN Do switches to "${session.targetSsid}". This is expected.`,
        nextSteps: [
          `Switch your phone or computer to "${session.targetSsid}".`,
          mdnsUrl
            ? `Open CAN Do at ${mdnsUrl} (or check your router for its new IP).`
            : 'Open CAN Do at its new local IP address.',
        ],
      };
    }

    return {
      headline: `Switching to "${session.targetSsid}"`,
      summary: session.wasOnSoftAp
        ? `CAN Do is connecting to "${session.targetSsid}". Once connected, the CAN Do setup hotspot (192.168.4.1) will turn off automatically and your browser will disconnect from it.`
        : session.previousSsid && session.previousSsid !== session.targetSsid
          ? `CAN Do is switching from "${session.previousSsid}" to "${session.targetSsid}". Your connection will briefly interrupt while it joins the new network.`
          : `CAN Do is connecting to "${session.targetSsid}". Your connection may briefly interrupt while it acquires an IP address.`,
      nextSteps: [
        'Keep this window open while CAN Do completes the handshake.',
        'If the connection fails, CAN Do will stay on its setup hotspot so you won’t lose access.',
      ],
    };
  }

  if (session.phase === 'connected') {
    const softApTurningOff = session.wasOnSoftAp && (session.apStopping || session.apMode !== 'always_on');
    return {
      headline: `Connected to "${session.targetSsid}"`,
      summary: softApTurningOff
        ? `CAN Do is now online on "${session.targetSsid}" and its setup hotspot is shutting down.`
        : `CAN Do is now connected to "${session.targetSsid}" and ready to use at its new network address.`,
      nextSteps: softApTurningOff
        ? [
            `Reconnect your phone or computer to "${session.targetSsid}".`,
            `Open CAN Do at ${bestAddress}${ipUrl && mdnsUrl ? ` (or ${mdnsUrl})` : ''}.`,
          ]
        : [
            `Ensure your phone or computer is on "${session.targetSsid}".`,
            `Open CAN Do at ${bestAddress}.`,
          ],
    };
  }

  // failed
  return {
    headline: `Couldn't Connect to "${session.targetSsid}"`,
    summary:
      session.errorMessage ||
      `CAN Do could not join "${session.targetSsid}". Remember that ESP32 hardware connects to 2.4 GHz Wi-Fi networks only.`,
    nextSteps: [
      session.wasOnSoftAp
        ? 'CAN Do kept its setup hotspot (192.168.4.1) active so you stay connected.'
        : 'Double-check the network name, password, and 2.4 GHz band availability.',
      'Open Wi-Fi Settings to edit credentials or pick a nearby scanned network.',
    ],
  };
}
