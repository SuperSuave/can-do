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
        <div
          className="mb-4 rounded-xl px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 border"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
          }}
        >
          <span className="font-medium flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            Browser Preview (Mock ESP32-S3)
          </span>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => onSwitchMockScenario('unprovisioned')}
              className="px-2.5 py-1 rounded-lg font-medium transition-colors"
              style={{
                backgroundColor: mockScenario === 'unprovisioned' ? 'var(--accent)' : 'var(--surface-secondary)',
                color: mockScenario === 'unprovisioned' ? '#fff' : 'var(--foreground)',
              }}
            >
              Unprovisioned
            </button>
            <button
              type="button"
              onClick={() => onSwitchMockScenario('paired')}
              className="px-2.5 py-1 rounded-lg font-medium transition-colors"
              style={{
                backgroundColor: mockScenario === 'paired' ? 'var(--accent)' : 'var(--surface-secondary)',
                color: mockScenario === 'paired' ? '#fff' : 'var(--foreground)',
              }}
            >
              Paired Car
            </button>
          </div>
        </div>
      )}

      <header className="pt-4 pb-6 text-center">
        <div
          className="w-16 h-16 mx-auto rounded-2xl flex items-center justify-center mb-4"
          style={{
            backgroundColor: 'color-mix(in oklch, var(--accent) 16%, transparent)',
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
          Connect directly to your E-GMP vehicle over Bluetooth LE — no Home Assistant required.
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
          Nearby CAN Do Modules ({devices.length})
        </h2>
        <button
          type="button"
          onClick={onScan}
          disabled={scanning}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg disabled:opacity-60"
          style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--border)',
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Scanning…' : 'Rescan'}
        </button>
      </div>

      <div className="space-y-3 flex-1">
        {devices.length === 0 ? (
          <div
            className="rounded-2xl p-8 text-center border"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
            }}
          >
            <p className="text-sm font-medium">
              {scanning ? 'Searching for CAN Do GATT service…' : 'No CAN Do modules found nearby'}
            </p>
            <p className="text-xs mt-1.5" style={{ color: 'var(--muted)' }}>
              Make sure your ESP32-S3 CAN Do module is powered and within Bluetooth range.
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
                className="w-full text-left rounded-2xl p-4 border transition-transform active:scale-[0.99] disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                }}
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
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'var(--surface-secondary)',
                            color: 'var(--muted)',
                          }}
                        >
                          <Wifi className="w-3 h-3" />
                          Wi-Fi
                        </span>
                      )}
                      {dev.advFlags?.vehicleAwake && (
                        <span
                          className="text-[11px] px-2 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'var(--surface-secondary)',
                            color: 'var(--muted)',
                          }}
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

        {/* Away-from-Home Remote Control Card */}
        <div
          className="rounded-2xl p-4 border mt-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold flex items-center gap-1.5">
                {remoteSettings.mode === 'lan' ? (
                  <Globe className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                ) : (
                  <Radio className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                )}
                Away-from-Home Remote Control
              </p>
              <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--muted)' }}>
                {remoteReady
                  ? remoteSettings.mode === 'mqtt'
                    ? `MQTT · ${remoteSettings.deviceId}`
                    : `LAN / VPN · ${remoteSettings.lanBaseUrl}`
                  : 'Connect via Bring Your Own MQTT or Tailscale/LAN when out of BLE range.'}
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenRemoteSettings}
              aria-label="Configure Remote Access"
              className="p-2 rounded-xl border shrink-0"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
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
                className="flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Cloud className="w-3.5 h-3.5" />
                {remoteConnecting ? 'Connecting Remotely…' : 'Connect Remotely'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenRemoteSettings}
                className="flex-1 py-2 px-3 rounded-xl text-xs font-semibold border"
                style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
              >
                Configure Remote Access
              </button>
            )}
          </div>
        </div>
      </div>

      <footer className="pt-6 pb-2 text-center text-xs" style={{ color: 'var(--muted)' }}>
        BLE GATT Service · CA11D000-0001-4E47-4D50-43414E444F00
      </footer>
    </div>
  );
}
