import React from 'react';
import { Chip, Badge, Card, Button } from '@heroui/react';
import { Command, CommandRole } from '../types/catalog';
import { CanTopologyConfig } from '../types/settings';
import {
  areBusListsEqual,
  formatBusListLabel,
  getCommandAvailability,
} from '../utils/busTopology';
import { useRelayReadyMap } from './relays/useRelays';
import { useEntityState } from '../hooks/useEntityStates';
import {
  canShowLiveState,
  formatLiveStateLabel,
  isValidLiveState,
} from '../utils/liveStateRules';
import {
  Radio,
  Sliders,
  Play,
  Edit3,
  Zap,
  Sparkles,
  ShieldAlert
} from 'lucide-react';

interface CommandCardProps {
  command: Command;
  onSelect: (cmd: Command) => void;
  isModified?: boolean;
  isNew?: boolean;
  onAddToAutomation?: (cmd: Command, role?: CommandRole) => void;
  canTopology?: CanTopologyConfig;
  mitmBridgeEnabled?: boolean;
}

const ROLE_ORDER: CommandRole[] = ['trigger', 'condition', 'action'];

const ROLE_CONFIG: Record<
  CommandRole,
  { label: string; color: 'warning' | 'accent' | 'success'; pillClass: string; Icon: React.FC<{ className?: string }> }
> = {
  trigger: { label: 'Trigger', color: 'warning', pillClass: 'trig-pill', Icon: Radio },
  condition: { label: 'Condition', color: 'accent', pillClass: 'cond-pill', Icon: Sliders },
  action: { label: 'Action', color: 'success', pillClass: 'act-pill', Icon: Play }
};

const getLeftBorderGradient = (command: Command) => {
  const roleOrder: CommandRole[] = ['trigger', 'condition', 'action'];
  const activeRoles = roleOrder.filter(r => command.roles?.includes(r));

  let colors: string[] = [];
  if (activeRoles.length === 0) {
    if (command.type === 'choose') colors = ['#a855f7'];
    else if (command.type === 'ifthen') colors = ['var(--accent)'];
    else {
      // Non-core or omitted roles fall back to the Trigger pill, so match the trigger ribbon color.
      colors = ['var(--warning)'];
    }
  } else {
    const roleColors: Record<CommandRole, string> = {
      trigger: 'var(--warning)',
      condition: 'var(--accent)',
      action: 'var(--success)'
    };
    colors = activeRoles.map(r => roleColors[r]);
  }

  const fadePct = colors.length === 1 ? 25 : Math.max(12, Math.round(30 / colors.length));
  const bottomFadePct = 100 - fadePct;

  if (colors.length === 1) {
    const col = colors[0];
    return `linear-gradient(to bottom, var(--surface) 0%, ${col} ${fadePct}%, ${col} ${bottomFadePct}%, var(--surface) 100%)`;
  }

  const stops: string[] = [`var(--surface) 0%`, `${colors[0]} ${fadePct}%`];
  const step = 100 / colors.length;
  const blendHalf = 2.5;
  colors.forEach((col, idx) => {
    const start = idx * step;
    const end = (idx + 1) * step;
    if (idx > 0) {
      const blendStart = Math.max(fadePct, Math.round((start + blendHalf) * 10) / 10);
      stops.push(`${col} ${blendStart}%`);
    }
    if (idx < colors.length - 1) {
      const blendEnd = Math.min(bottomFadePct, Math.round((end - blendHalf) * 10) / 10);
      stops.push(`${col} ${blendEnd}%`);
    }
  });

  stops.push(`${colors[colors.length - 1]} ${bottomFadePct}%`, `var(--surface) 100%`);
  return `linear-gradient(to bottom, ${stops.join(', ')})`;
};

const CommandCardComponent: React.FC<CommandCardProps> = ({
  command,
  onSelect,
  isModified,
  isNew,
  onAddToAutomation,
  canTopology,
  mitmBridgeEnabled = false
}) => {
  const relayReady = useRelayReadyMap();
  const liveState = useEntityState(command.id, canShowLiveState(command));
  const liveStateText = isValidLiveState(liveState)
    ? formatLiveStateLabel(String(liveState), 26)
    : null;
  const orderedRoles = ROLE_ORDER.filter(r => command.roles?.includes(r));
  const rolesToDisplay: CommandRole[] = orderedRoles.length > 0 ? orderedRoles : ['trigger'];
  const availability = getCommandAvailability(command, canTopology, mitmBridgeEnabled, undefined, relayReady);
  const hasRx = availability.rxBuses.length > 0;
  const hasTx = availability.txBuses.length > 0;
  const isSplitBus = hasRx && hasTx && !areBusListsEqual(availability.rxBuses, availability.txBuses);

  const rxLabel = formatBusListLabel(availability.rxBuses);
  const txLabel = formatBusListLabel(availability.txBuses);
  const unifiedLabel = hasRx ? rxLabel : txLabel;
  const unifiedWired = hasRx ? availability.rxAvailable : availability.txAvailable;

  const isActionOnly =
    Boolean(command.roles?.includes('action')) &&
    !command.roles?.includes('trigger') &&
    !command.roles?.includes('condition');
  const isAddDisabled = isActionOnly
    ? !availability.txAvailable
    : !availability.rxAvailable && !availability.txAvailable;
  const isCardDimmed = isActionOnly
    ? !availability.txAvailable
    : !availability.rxAvailable && (!hasTx || !availability.txAvailable);

  return (
    <Card
      onClick={() => onSelect(command)}
      className={`group relative flex flex-col justify-between gap-3 min-h-[160px] rounded-xl dash-tactile-card p-4 pl-5 transition duration-200 hover:-translate-y-0.5 cursor-pointer min-w-0 ${
        isNew
          ? 'ring-1 ring-success/55'
          : isModified
          ? 'ring-1 ring-warning/55'
          : ''
      } ${isCardDimmed ? 'opacity-75 hover:opacity-100' : ''}`}
    >
      {/* Dynamic multi-role split left border indicator */}
      <div
        className="absolute left-[6px] top-[12px] bottom-[12px] w-[5px] pointer-events-none"
        style={{ background: getLeftBorderGradient(command) }}
      />

      {/* Draft badge indicator */}
      {(isNew || isModified) && (
        <div className="absolute -top-2.5 right-3 shadow">
          {isNew ? (
            <Badge
              size="sm"
              color="success"
              variant="soft"
              className="text-[11px] font-bold uppercase tracking-wider bg-overlay border border-success/50 text-success-soft-foreground"
            >
              <Sparkles className="w-3 h-3 mr-1" /> New
            </Badge>
          ) : (
            <Badge
              size="sm"
              color="warning"
              variant="soft"
              className="text-[11px] font-bold uppercase tracking-wider bg-overlay border border-warning/50 text-warning-soft-foreground"
            >
              <Edit3 className="w-3 h-3 mr-1" /> Modified
            </Badge>
          )}
        </div>
      )}

      {/* Top content: Role pills + full command name */}
      <div className="flex flex-col gap-2.5 min-w-0">
        <div className="flex flex-wrap items-center gap-1 min-w-0">
          {rolesToDisplay.map(role => {
            const { label, color, pillClass, Icon } = ROLE_CONFIG[role];
            return (
              <Chip
                key={role}
                size="sm"
                color={color}
                variant="soft"
                className={`${pillClass} inline-flex items-center gap-1 rounded-full !px-1.5 !py-0.5 text-[11px] font-bold uppercase tracking-wide leading-none shrink-0`}
              >
                <Icon className="w-2.5 h-2.5 shrink-0" />
                <span>{label}</span>
              </Chip>
            );
          })}
        </div>

        <h3 className="text-[15px] font-semibold text-foreground group-hover:text-accent transition-colors leading-snug break-words">
          {command.name || command.ha_metadata?.name || command.id}
        </h3>

        {liveStateText && (
          <span
            className="inline-flex items-center gap-1.5 self-start max-w-full rounded-full px-2 py-0.5 text-[11px] font-semibold bg-accent-soft text-accent-soft-foreground border border-accent/30"
            title={`Current state: ${liveState}`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
            <span className="truncate">{liveStateText}</span>
          </span>
        )}
      </div>

      {/* Bottom row: Bus wiring pill(s) + MITM status + Quick Add to Automation */}
      <div className="flex items-center justify-between gap-2 pt-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          {isSplitBus ? (
            <span
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold dash-tactile-well shrink-0"
              title={`Reads: ${rxLabel} (${availability.rxAvailable ? 'connected' : 'not connected'}) · Sends: ${txLabel} (${availability.txAvailable ? 'connected' : availability.txDimmedReason || 'not connected'})`}
            >
              <span className={`inline-flex items-center gap-1 ${availability.rxAvailable ? 'text-foreground' : 'text-warning-soft-foreground'}`}>
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${availability.rxAvailable ? 'bg-success' : 'bg-warning'}`} />
                <span>Reads: {rxLabel}</span>
              </span>
              <span className="text-muted">·</span>
              <span className={`inline-flex items-center gap-1 ${availability.txAvailable ? 'text-foreground' : 'text-warning-soft-foreground'}`}>
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${availability.txAvailable ? 'bg-success' : 'bg-warning'}`} />
                <span>Sends: {txLabel}</span>
              </span>
            </span>
          ) : (
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold shrink-0 ${
                unifiedWired
                  ? 'dash-tactile-well text-foreground'
                  : 'bg-warning-soft/50 text-warning-soft-foreground border border-warning/40'
              }`}
              title={
                unifiedWired
                  ? `${unifiedLabel} is connected on your current wiring`
                  : `${unifiedLabel} is not wired on CAN 0 or CAN 1`
              }
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  unifiedWired ? 'bg-success' : 'bg-warning'
                }`}
              />
              <span>{unifiedLabel}</span>
            </span>
          )}

          {availability.mitmRequirement === 'required' && !availability.mitmSatisfied && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-danger-soft/60 text-danger-soft-foreground border border-danger/35 shrink-0"
              title={availability.txDimmedReason || availability.dimmedReason}
            >
              <ShieldAlert className="w-2.5 h-2.5 shrink-0" />
              <span>Bridge needed</span>
            </span>
          )}

          {availability.warningBadge && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-warning-soft/60 text-warning-soft-foreground border border-warning/35 shrink-0"
              title={availability.warningBadge}
            >
              <span>
                {availability.relayOfflineBadge && availability.warningBadge === availability.relayOfflineBadge
                  ? availability.relayOfflineBadge
                  : 'Bridge suggested'}
              </span>
            </span>
          )}
        </div>

        {onAddToAutomation && (
          <div onClick={e => e.stopPropagation()} className="shrink-0">
            <Button
              size="sm"
              variant="outline"
              isDisabled={isAddDisabled}
              onPress={() => onAddToAutomation(command)}
              aria-label={
                isAddDisabled && (availability.txDimmedReason || availability.rxDimmedReason)
                  ? `${command.name || command.ha_metadata?.name || command.id} unavailable: ${availability.txDimmedReason || availability.rxDimmedReason}`
                  : `Add ${command.name || command.ha_metadata?.name || command.id} to automation`
              }
              className={`h-7 min-w-0 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition ${
                isAddDisabled
                  ? 'opacity-50 cursor-not-allowed text-muted'
                  : 'text-accent hover:text-accent'
              }`}
            >
              <Zap className="w-3 h-3 fill-current shrink-0" />
              <span>Add</span>
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
};

export const CommandCard = React.memo(CommandCardComponent);
