export type BackgroundTransportMode = 'ble' | 'lan' | 'mqtt';

export interface BackgroundServiceStatusLike {
  running: boolean;
  standby?: boolean;
  authenticated: boolean;
  bleActive?: boolean;
  remoteActive?: boolean;
  transportMode?: BackgroundTransportMode | string;
}

export function isRemoteBackgroundMode(mode?: string | null): boolean {
  return mode === 'lan' || mode === 'mqtt';
}

/** Short status label for the background service row in Companion settings. */
export function describeBackgroundServiceStatus(status: BackgroundServiceStatusLike): string {
  if (!status.running) return 'App open';
  if (status.standby) return 'Standby (ready)';
  if (status.authenticated) return 'Waiting far';
  if (isRemoteBackgroundMode(status.transportMode)) {
    const remoteLabel = status.transportMode === 'lan' ? 'LAN' : 'MQTT';
    return status.bleActive ? `PaaK + ${remoteLabel}` : `Remote (${remoteLabel})`;
  }
  return 'Listening';
}
