import React from 'react';
import { Button, Switch } from '@heroui/react';
import { Check, Info, RefreshCw } from 'lucide-react';
import type { Catalog } from '../../types/catalog';
import type { MqttConfig } from '../DeviceDashboard';
import { MonitoredCanIdSelector } from '../MonitoredCanIdSelector';

export interface MqttSettingsViewProps {
  catalog?: Catalog;
  mqttConfig: MqttConfig;
  mqttLoading: boolean;
  mqttSaving: boolean;
  mqttPasswordInput: string;
  mqttSaveStatus: string;
  monitoredIds: string[];
  activeBusIds: string[];
  isCustomizedMonitored: boolean;
  monitoredLoading: boolean;
  onChangeMqttConfig: React.Dispatch<React.SetStateAction<MqttConfig>>;
  onChangeMqttPasswordInput: (val: string) => void;
  onSaveMqtt: (e?: React.FormEvent) => void;
  onRefreshMqtt: () => void;
  onSaveMonitoredIds: (idsToSave: string[]) => Promise<void>;
  onResetMonitoredIds: () => Promise<void>;
  onRefreshMonitoredIds: () => Promise<void>;
}

export const MqttSettingsView: React.FC<MqttSettingsViewProps> = ({
  catalog,
  mqttConfig,
  mqttLoading,
  mqttSaving,
  mqttPasswordInput,
  mqttSaveStatus,
  monitoredIds,
  activeBusIds,
  isCustomizedMonitored,
  monitoredLoading,
  onChangeMqttConfig,
  onChangeMqttPasswordInput,
  onSaveMqtt,
  onRefreshMqtt,
  onSaveMonitoredIds,
  onResetMonitoredIds,
  onRefreshMonitoredIds,
}) => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-separator">
        <div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Home Assistant & MQTT
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Stream vehicle telemetry to Home Assistant and control which CAN IDs are monitored on the bus
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              mqttConfig.connected
                ? 'text-success'
                : mqttConfig.enabled
                ? 'text-warning'
                : 'text-muted'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                mqttConfig.connected
                  ? 'bg-success'
                  : mqttConfig.enabled
                  ? 'bg-warning'
                  : 'bg-muted/50'
              }`}
            />
            <span>
              {mqttConfig.connected
                ? 'Connected to Broker'
                : mqttConfig.enabled
                ? 'Connecting / Disconnected'
                : 'Disabled'}
            </span>
          </span>

          <Button
            variant="outline"
            size="sm"
            isIconOnly
            onPress={onRefreshMqtt}
            isDisabled={mqttLoading}
            className="p-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-muted hover:text-foreground border border-border transition"
            aria-label="Refresh MQTT Status"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${mqttLoading ? 'animate-spin text-accent' : ''}`} />
          </Button>
        </div>
      </div>

      {/* Two-Column Layout: CAN Selector (Left) & MQTT Broker Settings (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-4">
          <MonitoredCanIdSelector
            catalog={catalog}
            monitoredIds={monitoredIds}
            activeBusIds={activeBusIds}
            isCustomized={isCustomizedMonitored}
            onSaveMonitoredIds={onSaveMonitoredIds}
            onResetDefaults={onResetMonitoredIds}
            onRefresh={onRefreshMonitoredIds}
            loading={monitoredLoading}
          />
        </div>

        <div className="xl:col-span-5 xl:sticky xl:top-6">
          <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-5">
            <div className="pb-3 border-b border-separator">
              <h3 className="text-sm font-semibold text-foreground">
                MQTT Broker Settings
              </h3>
              <p className="text-xs text-muted mt-0.5">
                Connection parameters for Home Assistant and live telemetry
              </p>
            </div>

            <form onSubmit={onSaveMqtt} className="space-y-4">
              {/* Toggle Rows separated cleanly */}
              <div className="divide-y divide-separator border border-border rounded-lg overflow-hidden">
                <div className="flex items-center justify-between gap-3 p-3 bg-surface-secondary/40">
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-foreground block">
                      Enable MQTT Client
                    </span>
                    <span className="text-[11px] text-muted">
                      Connect to broker and publish real-time vehicle states
                    </span>
                  </div>
                  <Switch
                    id="chk-mqtt-en"
                    isSelected={mqttConfig.enabled}
                    onChange={isSelected => onChangeMqttConfig(prev => ({ ...prev, enabled: isSelected }))}
                    size="sm"
                    aria-label="Enable MQTT Client"
                  >
                    <Switch.Content>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 bg-surface-secondary/40">
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-foreground block">
                      Broadcast Generic Discovery
                    </span>
                    <span className="text-[11px] text-muted">
                      Legacy <code className="text-accent font-mono">homeassistant/.../config</code> topics. Leave off when using the native CAN Do HA integration.
                    </span>
                  </div>
                  <Switch
                    id="chk-mqtt-disco"
                    isSelected={!!mqttConfig.ha_discovery}
                    onChange={isSelected => onChangeMqttConfig(prev => ({ ...prev, ha_discovery: isSelected }))}
                    size="sm"
                    aria-label="Broadcast Generic MQTT Auto-Discovery"
                  >
                    <Switch.Content>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                </div>
              </div>

              {/* Broker Inputs */}
              <div className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">
                    Broker URL (URI)
                  </label>
                  <input
                    type="text"
                    value={mqttConfig.broker_url}
                    onChange={e => onChangeMqttConfig(prev => ({ ...prev, broker_url: e.target.value }))}
                    placeholder="mqtt://homeassistant.local:1883"
                    className="w-full px-3 py-2 text-xs rounded-lg bg-surface-secondary border border-border text-foreground focus:outline-none focus:border-focus font-mono"
                    required
                  />
                  <span className="text-[11px] text-muted mt-1 block">
                    Supports <code className="text-accent">mqtt(s)://host:1883</code> or <code className="text-accent">ws(s)://host/mqtt</code>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Username <span className="text-[11px] font-normal text-muted">(optional)</span>
                    </label>
                    <input
                      type="text"
                      value={mqttConfig.username}
                      onChange={e => onChangeMqttConfig(prev => ({ ...prev, username: e.target.value }))}
                      placeholder="homeassistant"
                      className="w-full px-3 py-2 text-xs rounded-lg bg-surface-secondary border border-border text-foreground focus:outline-none focus:border-focus font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Password{' '}
                      {mqttConfig.has_password && (
                        <span className="text-success text-[11px] font-normal">(Saved)</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={mqttPasswordInput}
                      onChange={e => onChangeMqttPasswordInput(e.target.value)}
                      placeholder={mqttConfig.has_password ? '•••••••• (keep existing)' : 'Enter broker password'}
                      className="w-full px-3 py-2 text-xs rounded-lg bg-surface-secondary border border-border text-foreground focus:outline-none focus:border-focus font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Topic Layout Reference */}
              <div className="p-3 rounded-lg bg-surface-secondary/50 border border-border text-[11px] text-muted space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Info className="w-3.5 h-3.5 text-accent" />
                  <span>MQTT Topic Layout</span>
                </div>
                <p className="leading-relaxed">
                  Publishes states to <code className="text-accent font-mono">cando/&lt;device_id&gt;/state/&lt;entity_id&gt;</code> (raw frames to <code className="text-accent font-mono">.../state/0x&lt;ID&gt;</code>) and listens for commands on <code className="text-accent font-mono">cando/&lt;device_id&gt;/set/&lt;entity_id&gt;</code>.
                </p>
              </div>

              {/* Submit Row */}
              <div className="flex items-center justify-between pt-1 gap-3">
                <span
                  className={`text-xs font-medium ${
                    mqttSaveStatus.includes('Error') || mqttSaveStatus.includes('Failed')
                      ? 'text-danger'
                      : 'text-success'
                  }`}
                >
                  {mqttSaveStatus}
                </span>

                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isDisabled={mqttSaving}
                  className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {mqttSaving ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Save & Connect</span>
                    </>
                  )}
                </Button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
};
