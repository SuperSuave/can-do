import React, { useEffect, useState } from 'react';
import {
  Button,
  Modal,
  ModalBackdrop,
  ModalContainer,
  ModalDialog,
} from '@heroui/react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  Loader2,
  X,
} from 'lucide-react';
import {
  loadRemoteMqttConfig,
  remoteMqtt,
  type RemoteMqttSnapshot,
} from '../services/remoteMqtt';

export interface RemoteMqttModalProps {
  isOpen: boolean;
  status: RemoteMqttSnapshot;
  onClose: () => void;
}

export const RemoteMqttModal: React.FC<RemoteMqttModalProps> = ({
  isOpen,
  status,
  onClose,
}) => {
  const [wsUrl, setWsUrl] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const saved = loadRemoteMqttConfig();
    setWsUrl(saved.wsUrl || '');
    setDeviceId(saved.deviceId || '');
    setUser(saved.user || '');
    setPass(saved.pass || '');
    setFormError(null);
  }, [isOpen]);

  const handleConnect = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const res = remoteMqtt.connect({
      wsUrl,
      deviceId,
      user,
      pass,
      autoConnect: true,
    });
    if (!res.ok) {
      setFormError(res.error || 'Could not connect to the MQTT broker');
    }
  };

  const handleDisconnect = () => {
    setFormError(null);
    remoteMqtt.disconnect(true);
  };

  const activeError = formError || status.lastError;

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <ModalBackdrop variant="blur" className="bg-backdrop backdrop-blur-md">
        <ModalContainer placement="center" className="p-4">
          <ModalDialog className="relative w-full max-w-md p-5 sm:p-6 rounded-3xl border text-foreground space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                  status.brokerConnected
                    ? 'bg-success-soft border-success/45 text-success'
                    : 'bg-surface-secondary border-border text-accent'
                }`}>
                  <Cloud className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground leading-tight">
                    Remote MQTT control
                  </h3>
                  <p className="text-xs text-muted">
                    Control your car over mobile data with MQTT (secure WebSocket).
                  </p>
                </div>
              </div>
              <Button
                isIconOnly
                variant="secondary"
                size="sm"
                onPress={onClose}
                aria-label="Close remote MQTT dialog"
                className="w-9 h-9 rounded-full text-muted hover:text-foreground shrink-0"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Live Connection Status Banner */}
            <div className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-xs ${
              status.brokerConnected
                ? status.deviceOnline === false
                  ? 'bg-warning-soft/60 border-warning/45 text-warning-soft-foreground'
                  : 'bg-success-soft/60 border-success/45 text-success-soft-foreground'
                : status.connecting
                  ? 'bg-accent-soft/60 border-accent/45 text-accent-soft-foreground'
                  : 'bg-surface-secondary border-border text-muted'
            }`}>
              <div className="flex items-center gap-2 min-w-0">
                {status.connecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : status.brokerConnected ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <CloudOff className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="font-medium truncate">
                  {status.connecting
                    ? 'Connecting to the MQTT broker...'
                    : status.brokerConnected
                      ? status.deviceOnline === true
                        ? `Connected · ${status.deviceId} online`
                        : status.deviceOnline === false
                          ? `Connected · ${status.deviceId} offline`
                          : `Connected · waiting for ${status.deviceId}`
                      : 'Not connected'}
                </span>
              </div>
              {status.brokerConnected && (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="text-[11px] font-semibold underline hover:opacity-80 shrink-0 cursor-pointer"
                >
                  Disconnect
                </button>
              )}
            </div>

            {activeError && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-danger-soft/80 border border-danger/40 text-danger text-xs">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="break-words">{activeError}</span>
              </div>
            )}

            <form onSubmit={handleConnect} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="remote-mqtt-url" className="block text-xs font-medium text-foreground">
                  Broker address (WebSocket URL)
                </label>
                <input
                  id="remote-mqtt-url"
                  type="text"
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                  placeholder="wss://your-cluster.hivemq.cloud:8884/mqtt"
                  autoComplete="off"
                  spellCheck={false}
                  className="input w-full px-3 py-2 rounded-xl text-xs font-mono text-foreground placeholder:text-muted focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="remote-mqtt-device-id" className="block text-xs font-medium text-foreground">
                  CAN Do device ID
                </label>
                <input
                  id="remote-mqtt-device-id"
                  type="text"
                  value={deviceId}
                  onChange={(e) => setDeviceId(e.target.value)}
                  placeholder="can-do-9560"
                  autoComplete="off"
                  spellCheck={false}
                  className="input w-full px-3 py-2 rounded-xl text-xs font-mono text-foreground placeholder:text-muted focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label htmlFor="remote-mqtt-user" className="block text-xs font-medium text-foreground">
                    Username
                  </label>
                  <input
                    id="remote-mqtt-user"
                    type="text"
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    placeholder="optional"
                    autoComplete="username"
                    className="input w-full px-3 py-2 rounded-xl text-xs text-foreground placeholder:text-muted focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="remote-mqtt-pass" className="block text-xs font-medium text-foreground">
                    Password
                  </label>
                  <input
                    id="remote-mqtt-pass"
                    type="password"
                    value={pass}
                    onChange={(e) => setPass(e.target.value)}
                    placeholder="optional"
                    autoComplete="current-password"
                    className="input w-full px-3 py-2 rounded-xl text-xs text-foreground placeholder:text-muted focus:outline-none"
                  />
                </div>
              </div>

              <p className="text-xs text-muted leading-relaxed">
                Uses topics <code className="font-mono text-foreground/80">cando/&lt;device_id&gt;/state/+</code> and{' '}
                <code className="font-mono text-foreground/80">cando/&lt;device_id&gt;/set/&lt;entity&gt;</code>.
                Settings are saved in this browser and shared with the automation builder.
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  onPress={onClose}
                  className="min-h-[40px] px-4 rounded-full text-xs font-bold"
                >
                  Close
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isDisabled={status.connecting}
                  className="min-h-[40px] px-5 rounded-full text-xs font-bold"
                >
                  {status.connecting
                    ? 'Connecting...'
                    : status.brokerConnected
                      ? 'Reconnect'
                      : 'Connect'}
                </Button>
              </div>
            </form>
          </ModalDialog>
        </ModalContainer>
      </ModalBackdrop>
    </Modal>
  );
};
