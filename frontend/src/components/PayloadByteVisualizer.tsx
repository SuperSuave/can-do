import React from 'react';

type ByteInput = string | Record<string, string> | undefined;

interface PayloadByteVisualizerProps {
  payload?: ByteInput;
  fromPayload?: ByteInput;
  toPayload?: ByteInput;
  matchPayload?: ByteInput;
  compact?: boolean;
  basePayload?: (string | number)[];
  targetByte?: string;
  numericRange?: { min: number; max: number; unit?: string };
}

export const PayloadByteVisualizer: React.FC<PayloadByteVisualizerProps> = ({
  payload,
  fromPayload,
  toPayload,
  matchPayload,
  compact = false,
  basePayload,
  targetByte,
  numericRange
}) => {
  const parseTokens = (input?: ByteInput): string[] => {
    if (!input) return [];
    if (typeof input === 'object') {
      if ('hex' in input && typeof input.hex === 'string') {
        const clean = input.hex.replace(/\s+/g, '').replace(/^0x/i, '');
        const bytes: string[] = [];
        for (let i = 0; i < clean.length; i += 2) {
          bytes.push('0x' + clean.slice(i, i + 2).toUpperCase());
        }
        return bytes;
      }
      const keys = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];
      return keys.map(k => input[k] ?? '*');
    }
    const trimmed = input.trim();
    if (trimmed === '') return [];
    const noPrefix = trimmed.replace(/^0x/i, '');
    if (/^[0-9a-fA-F]{4,16}$/.test(noPrefix) && noPrefix.length % 2 === 0 && !trimmed.includes(' ')) {
      const bytes: string[] = [];
      for (let i = 0; i < noPrefix.length && bytes.length < 8; i += 2) {
        bytes.push('0x' + noPrefix.slice(i, i + 2).toUpperCase());
      }
      return bytes;
    }
    return trimmed.split(/\s+/);
  };

  const getByteStyle = (token: string) => {
    if (token === '*') {
      return 'bg-surface-tertiary text-muted border-border font-mono';
    }
    if (token === 'VAR') {
      return 'bg-accent/20 text-accent border-accent/60 font-mono font-bold ring-1 ring-accent/30';
    }
    if (token.startsWith('!')) {
      return 'bg-danger-soft text-danger-soft-foreground border-danger/40 font-mono font-semibold';
    }
    if (token.includes('*')) {
      return 'bg-warning-soft text-warning-soft-foreground border-warning/40 font-mono';
    }
    return 'bg-accent-soft text-accent-soft-foreground border-accent/40 font-mono font-semibold';
  };

  const renderByteRow = (tokens: string[], label?: string) => {
    // Pad to up to 8 bytes for visualization
    const displayTokens = [...tokens];
    while (displayTokens.length < 8) {
      displayTokens.push('*');
    }
    const totalCols = 8;

    return (
      <div className="flex flex-col gap-2 w-full pb-1">
        {label && (
          <span className="text-xs font-semibold uppercase tracking-wider text-muted">
            {label}
          </span>
        )}
        <div className="grid grid-cols-8 gap-1.5 sm:gap-2 items-center w-full pt-1">
          {Array.from({ length: totalCols }).map((_, idx) => {
            const token = displayTokens[idx] !== undefined ? displayTokens[idx] : '*';

            return (
              <div key={idx} className="flex flex-col items-center gap-1">
                <div
                  className={`w-full flex items-center justify-center rounded-lg border ${getByteStyle(
                    token
                  )} transition-colors ${
                    compact
                      ? 'h-8 text-xs font-semibold'
                      : 'h-10 sm:h-11 text-sm font-bold'
                  }`}
                  title={`Byte D${idx + 1}: ${token}`}
                >
                  <span className="font-mono">{token}</span>
                </div>
                <span className="font-mono font-bold text-accent text-[11px] sm:text-[11px]">
                  D{idx + 1}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // Case 1: Transition (from -> to)
  if (fromPayload || toPayload) {
    const fromTokens = parseTokens(fromPayload);
    const toTokens = parseTokens(toPayload);

    return (
      <div className={`flex ${compact ? 'flex-col' : 'flex-col lg:flex-row'} items-start ${compact ? '' : 'lg:items-center'} gap-2 sm:gap-3 bg-surface-secondary p-2 sm:p-2.5 rounded-lg border border-border min-w-0`}>
        <div className="flex-1 w-full min-w-0">
          {renderByteRow(fromTokens, 'From (Idle / Off)')}
        </div>
        {!compact && <div className="text-muted font-bold px-1 hidden lg:block">→</div>}
        <div className={`text-muted font-bold py-0.5 ${compact ? 'text-xs' : 'lg:hidden'}`}>↓</div>
        <div className="flex-1 w-full min-w-0">
          {renderByteRow(toTokens, 'To (Active / Trigger)')}
        </div>
      </div>
    );
  }

  // Case 2: Match payload
  if (matchPayload) {
    const matchTokens = parseTokens(matchPayload);
    return (
      <div className="bg-surface-secondary p-2.5 rounded-lg border border-border">
        {renderByteRow(matchTokens, 'Match Pattern')}
      </div>
    );
  }

  // Case 3: Single static payload
  if (payload) {
    const tokens = parseTokens(payload);
    return (
      <div className="bg-surface-secondary p-2.5 rounded-lg border border-border">
        {renderByteRow(tokens, 'TX Payload')}
      </div>
    );
  }

  // Case 4: Base payload with dynamic target byte (continuous numeric range)
  if (basePayload && basePayload.length === 8) {
    const tokens = basePayload.map((val, idx) => {
      const dKey = `D${idx + 1}`;
      if (dKey === targetByte) return 'VAR';
      if (typeof val === 'string') return val.startsWith('0x') || val.startsWith('0X') ? val : `0x${val}`;
      return `0x${(Number(val) & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`;
    });
    return (
      <div className="bg-surface-secondary p-2.5 rounded-lg border border-border space-y-2">
        {numericRange && (
          <div className="flex items-center justify-between text-xs font-mono text-accent-soft-foreground px-1">
            <span>Range: {numericRange.min}{numericRange.unit || ''} to {numericRange.max}{numericRange.unit || ''}</span>
            <span className="text-muted">Target: <strong className="text-accent font-bold">{targetByte || 'D1'}</strong></span>
          </div>
        )}
        {renderByteRow(tokens, 'Base Frame (Dynamic VAR Byte)')}
      </div>
    );
  }

  return (
    <div className="text-xs text-muted italic py-1">
      No raw frame payload defined (virtual command or variable status)
    </div>
  );
};
