export type BackgroundTransportMode = 'ble' | 'lan' | 'mqtt';

export interface BackgroundServiceStatusLike {
  running: boolean;
  authenticated: boolean;
  transportMode?: BackgroundTransportMode | string;
}

export function isRemoteBackgroundMode(mode?: string | null): boolean {
  return mode === 'lan' || mode === 'mqtt';
}

/** Short status label for the background service row in Companion settings. */
export function describeBackgroundServiceStatus(status: BackgroundServiceStatusLike): string {
  if (!status.running) return 'App open';
  if (isRemoteBackgroundMode(status.transportMode)) {
    return status.transportMode === 'lan' ? 'Remote (LAN)' : 'Remote (MQTT)';
  }
  return status.authenticated ? 'Waiting far' : 'Listening';
}
