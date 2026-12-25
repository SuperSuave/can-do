import React from 'react';
import {
  Bluetooth,
  BluetoothSearching,
  CheckCircle2,
  Cloud,
  Cpu,
  Globe,
  Radio,
  RefreshCw,
  Settings,
  Signal,
  Wifi,
} from 'lucide-react';
import type { ScannedCanDoDevice } from '../ble/protocol';
import type { MockScenario } from '../ble/mockTransport';
import type { RemoteAccessSettings } from '../ble/storage';
import { rssiToBars } from '../data/dashboardConfig';

interface DeviceScannerProps {
  devices: ScannedCanDoDevice[];
  savedDeviceIds: string[];
  scanning: boolean;
  connectingId: string | null;
  error: string | null;
  isMock: boolean;
  mockScenario: MockScenario;
  remoteSettings: RemoteAccessSettings;
  remoteReady: boolean;
  remoteConnecting: boolean;
  onScan: () => void;
  onConnect: (device: ScannedCanDoDevice) => void;
  onConnectRemote: () => void;
  onOpenRemoteSettings: () => void;
  onSwitchMockScenario: (scenario: MockScenario) => void;
}

export function DeviceScanner({
  devices,
  savedDeviceIds,
  scanning,
  connectingId,
  error,
  isMock,
  mockScenario,
  remoteSettings,
  remoteReady,
  remoteConnecting,
  onScan,
  onConnect,
  onConnectRemote,
  onOpenRemoteSettings,
  onSwitchMockScenario,
}: DeviceScannerProps) {
  return (
    <div className="min-h-dvh flex flex-col px-4 safe-top safe-bottom max-w-lg mx-auto">
      {isMock && (
        <div className="dash-tactile-card mb-4 rounded-2xl px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            Browser preview (demo device)
          </span>
          <div className="dash-tactile-well inline-flex gap-1 rounded-xl p-1">
            <button
              type="button"
              onClick={() => onSwitchMockScenario('unprovisioned')}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                mockScenario === 'unprovisioned' ? 'mobile-primary-btn' : ''
              }`}
              style={{
                color: mockScenario === 'unprovisioned' ? 'var(--accent-foreground)' : 'var(--muted)',
              }}
            >
              New device
            </button>
            <button
              type="button"
              onClick={() => onSwitchMockScenario('paired')}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                mockScenario === 'paired' ? 'mobile-primary-btn' : ''
              }`}
              style={{
                color: mockScenario === 'paired' ? 'var(--accent-foreground)' : 'var(--muted)',
              }}
            >
              Paired Car
            </button>
          </div>
        </div>
      )}

      <header className="pt-4 pb-6 text-center">
        <div
          className="mobile-icon-cap w-16 h-16 mx-auto rounded-2xl flex items-center justify-center mb-4"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--accent) 16%, var(--tactile-card-bg))',
            borderColor: 'color-mix(in oklch, var(--accent) 28%, var(--tactile-btn-rim-mid))',
            color: 'var(--accent)',
          }}
        >
          {scanning ? (
            <BluetoothSearching className="w-8 h-8 animate-pulse" />
          ) : (
            <Bluetooth className="w-8 h-8" />
          )}
        </div>
        <h1 className="text-2xl font-bold tracking-tight">CAN Do Companion</h1>
        <p className="text-sm mt-1.5 max-w-xs mx-auto" style={{ color: 'var(--muted)' }}>
          Connect directly to your car over Bluetooth. No Home Assistant needed.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-xl px-4 py-3 text-sm border"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--danger) 12%, transparent)',
            borderColor: 'color-mix(in oklch, var(--danger) 35%, transparent)',
            color: 'var(--danger)',
          }}
        >
          {error}
        </div>
      )}

      <div className="flex items-center justify-between mb-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
          Nearby CAN Do devices ({devices.length})
        </h2>
        <button
          type="button"
          onClick={onScan}
          disabled={scanning}
          className="dash-tactile-btn inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Scanning…' : 'Rescan'}
        </button>
      </div>

      <div className="space-y-3 flex-1">
        {devices.length === 0 ? (
          <div className="dash-tactile-card rounded-2xl p-8 text-center">
            <p className="text-sm font-medium">
              {scanning ? 'Searching for CAN Do devices...' : 'No CAN Do devices found nearby'}
            </p>
            <p className="text-xs mt-1.5" style={{ color: 'var(--muted)' }}>
              Make sure your CAN Do device is on and within Bluetooth range.
            </p>
          </div>
        ) : (
          devices.map((dev) => {
            const isSaved = savedDeviceIds.includes(dev.name);
            const isConnecting = connectingId === dev.bleDeviceId;
            const bars = rssiToBars(dev.rssi);

            return (
              <button
                key={dev.bleDeviceId}
                type="button"
                disabled={Boolean(connectingId)}
                onClick={() => onConnect(dev)}
                className="dash-tactile-card dash-tactile-card-interactive w-full text-left rounded-2xl p-4 active:scale-[0.99] disabled:opacity-60"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-base truncate">{dev.name}</span>
                      {isSaved && (
                        <span
                          className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'color-mix(in oklch, var(--success) 16%, transparent)',
                            color: 'var(--success)',
                          }}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          Paired
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {dev.advFlags?.unprovisioned && (
                        <span
                          className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'color-mix(in oklch, var(--accent) 16%, transparent)',
                            color: 'var(--accent)',
                          }}
                        >
                          New Setup
                        </span>
                      )}
                      {dev.advFlags?.pairingOpen && (
                        <span
                          className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'color-mix(in oklch, var(--warning) 18%, transparent)',
                            color: 'var(--warning)',
                          }}
                        >
                          Pairing Open
                        </span>
                      )}
                      {dev.advFlags?.wifiConnected && (
                        <span
                          className="dash-tactile-well inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full"
                          style={{ color: 'var(--muted)' }}
                        >
                          <Wifi className="w-3 h-3" />
                          Wi-Fi
                        </span>
                      )}
                      {dev.advFlags?.vehicleAwake && (
                        <span
                          className="dash-tactile-well text-[11px] px-2 py-0.5 rounded-full"
                          style={{ color: 'var(--muted)' }}
                        >
                          Car Awake
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="flex items-center justify-end gap-1 text-xs" style={{ color: 'var(--muted)' }}>
                      <Signal className="w-3.5 h-3.5" />
                      <span>{dev.rssi} dBm</span>
                    </div>
                    <div className="flex items-end justify-end gap-0.5 mt-1 h-3">
                      {[1, 2, 3, 4].map((b) => (
                        <span
                          key={b}
                          className="w-1 rounded-full"
                          style={{
                            height: `${b * 25}%`,
                            backgroundColor: b <= bars ? 'var(--accent)' : 'var(--border)',
                          }}
                        />
                      ))}
                    </div>
                    {isConnecting && (
                      <span className="block text-xs font-medium mt-1" style={{ color: 'var(--accent)' }}>
                        Connecting…
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}

        {/* Remote control when away Card */}
        <div className="dash-tactile-card rounded-2xl p-4 mt-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold flex items-center gap-1.5">
                {remoteSettings.mode === 'lan' ? (
                  <Globe className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                ) : (
                  <Radio className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                )}
                Remote control when away
              </p>
              <p className="text-xs mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
                {remoteReady
                  ? remoteSettings.mode === 'mqtt'
                    ? `MQTT · ${remoteSettings.deviceId}`
                    : `Local Wi-Fi · ${remoteSettings.lanBaseUrl}`
                  : 'Use your own MQTT server or Local Wi-Fi (LAN) when Bluetooth is out of range.'}
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenRemoteSettings}
              aria-label="Configure Remote Access"
              className="dash-tactile-icon-btn p-2 rounded-xl shrink-0"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
          <div className="mt-3 flex gap-2">
            {remoteReady ? (
              <button
                type="button"
                disabled={remoteConnecting || Boolean(connectingId)}
                onClick={onConnectRemote}
                className="mobile-primary-btn flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Cloud className="w-3.5 h-3.5" />
                {remoteConnecting ? 'Connecting Remotely…' : 'Connect Remotely'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenRemoteSettings}
                className="dash-tactile-btn flex-1 py-2 px-3 rounded-xl text-xs font-semibold"
              >
                Configure Remote Access
              </button>
            )}
          </div>
        </div>
      </div>

      <footer className="pt-6 pb-2 text-center text-xs" style={{ color: 'var(--muted)' }}>
        Bluetooth service ID · CA11D000-0001-4E47-4D50-43414E444F00
      </footer>
    </div>
  );
}
