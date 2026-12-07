import React, { useState, useEffect, useRef } from 'react';
import {
  EMPTY_PAYLOAD_STRING,
  parsePayloadToTokens,
  formatPayloadForRawText,
  normalizeByteTokenOnBlur,
  tokensToPayloadString,
  normalizeRawTextForEmit,
  getPayloadSemanticSignature,
} from '../utils/payloadEditorUtils';

interface PayloadByteEditorProps {
  value?: string | Record<string, string>;
  onChange: (newValue: string) => void;
  label?: string;
  placeholder?: string;
}

const toBoxDrafts = (tokens: string[]): string[] =>
  tokens.map(t => (t === '*' ? '' : t));

export const PayloadByteEditor: React.FC<PayloadByteEditorProps> = ({
  value,
  onChange,
  label
}) => {
  const [isAdvanced, setIsAdvanced] = useState(false);

  const [draftTokens, setDraftTokens] = useState<string[]>(() =>
    toBoxDrafts(parsePayloadToTokens(value))
  );
  const [rawDraft, setRawDraft] = useState<string>(() =>
    formatPayloadForRawText(value)
  );

  const focusedBoxRef = useRef<number | null>(null);
  const isRawFocusedRef = useRef<boolean>(false);
  const lastEmittedSigRef = useRef<string | null>(null);
  const lastExternalSigRef = useRef<string>(getPayloadSemanticSignature(value));

  // Sync local drafts when `value` changes externally (e.g. switching commands or clicking Quick Paste),
  // while NEVER clobbering in-progress user typing when a parent echoes back a compiled ByteMap.
  useEffect(() => {
    const incomingSig = getPayloadSemanticSignature(value);
    if (incomingSig === lastEmittedSigRef.current) {
      lastExternalSigRef.current = incomingSig;
      return;
    }
    if (focusedBoxRef.current !== null || isRawFocusedRef.current) {
      return;
    }
    if (incomingSig !== lastExternalSigRef.current) {
      lastExternalSigRef.current = incomingSig;
      const parsed = parsePayloadToTokens(value);
      setDraftTokens(toBoxDrafts(parsed));
      setRawDraft(formatPayloadForRawText(value));
    }
  }, [value]);

  const emitPayload = (payloadStr: string) => {
    const emittedSig = getPayloadSemanticSignature(payloadStr);
    lastEmittedSigRef.current = emittedSig;
    lastExternalSigRef.current = emittedSig;
    onChange(payloadStr);
  };

  const handleBoxChange = (index: number, rawInput: string) => {
    const trimmed = rawInput.trim();
    // Support pasting a multi-byte payload (e.g. "00 02 08 A0 00 00 00 00") directly into any box
    if (trimmed.includes(' ')) {
      const pastedParts = trimmed.split(/\s+/).filter(Boolean);
      const next = [...draftTokens];
      for (let i = 0; i < pastedParts.length && index + i < 8; i++) {
        const norm = normalizeByteTokenOnBlur(pastedParts[i]);
        next[index + i] = norm === '*' ? '' : norm;
      }
      setDraftTokens(next);
      const payloadStr = tokensToPayloadString(next);
      setRawDraft(payloadStr);
      emitPayload(payloadStr);
      return;
    }

    const next = [...draftTokens];
    next[index] = rawInput;
    setDraftTokens(next);
    const payloadStr = tokensToPayloadString(next);
    setRawDraft(payloadStr);
    emitPayload(payloadStr);
  };

  const handleBoxBlur = (index: number) => {
    focusedBoxRef.current = null;
    const normalized = normalizeByteTokenOnBlur(draftTokens[index] ?? '');
    const displayVal = normalized === '*' ? '' : normalized;
    if (displayVal !== draftTokens[index]) {
      const next = [...draftTokens];
      next[index] = displayVal;
      setDraftTokens(next);
      const payloadStr = tokensToPayloadString(next);
      setRawDraft(payloadStr);
      emitPayload(payloadStr);
    }
  };

  const handleRawChange = (nextRaw: string) => {
    setRawDraft(nextRaw);
    const emitStr = normalizeRawTextForEmit(nextRaw);
    setDraftTokens(toBoxDrafts(parsePayloadToTokens(emitStr)));
    emitPayload(emitStr);
  };

  const handleRawBlur = () => {
    isRawFocusedRef.current = false;
  };

  const handleSwitchMode = (advanced: boolean) => {
    if (advanced === isAdvanced) return;
    if (advanced) {
      const payloadStr = tokensToPayloadString(draftTokens);
      setRawDraft(payloadStr === EMPTY_PAYLOAD_STRING ? '' : payloadStr);
    } else {
      setDraftTokens(toBoxDrafts(parsePayloadToTokens(rawDraft)));
    }
    setIsAdvanced(advanced);
  };

  const handleClear = () => {
    focusedBoxRef.current = null;
    isRawFocusedRef.current = false;
    setDraftTokens(Array(8).fill(''));
    setRawDraft('');
    emitPayload(EMPTY_PAYLOAD_STRING);
  };

  return (
    <div className="space-y-2 p-3 rounded-xl bg-surface-secondary border border-border">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {label && (
          <span className="text-xs font-semibold uppercase tracking-wider text-foreground">
            {label}
          </span>
        )}
        <div className="flex items-center gap-2.5 ml-auto">
          <button
            type="button"
            onClick={handleClear}
            className="text-xs text-muted hover:text-foreground underline transition-colors"
          >
            Reset all to *
          </button>
          <div className="inline-flex items-center p-0.5 rounded-lg bg-surface-tertiary border border-border shrink-0">
            <button
              type="button"
              onClick={() => handleSwitchMode(false)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                !isAdvanced
                  ? 'bg-accent-soft text-accent-soft-foreground border border-accent/40 font-semibold shadow-sm'
                  : 'text-muted hover:text-foreground border border-transparent'
              }`}
            >
              D1–D8 Boxes
            </button>
            <button
              type="button"
              onClick={() => handleSwitchMode(true)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                isAdvanced
                  ? 'bg-accent-soft text-accent-soft-foreground border border-accent/40 font-semibold shadow-sm'
                  : 'text-muted hover:text-foreground border border-transparent'
              }`}
            >
              Raw Text
            </button>
          </div>
        </div>
      </div>

      {isAdvanced ? (
        <div className="space-y-1.5">
          <input
            type="text"
            aria-label={label ? `${label} raw text` : 'Raw payload text'}
            value={rawDraft}
            onFocus={() => {
              isRawFocusedRef.current = true;
            }}
            onChange={e => handleRawChange(e.target.value)}
            onBlur={handleRawBlur}
            placeholder="e.g. * * * * * F8 * *"
            className="w-full px-3 py-2 rounded-lg bg-surface-tertiary border border-border font-mono text-sm text-accent focus:outline-none focus:border-focus"
          />
          <p className="text-[10px] text-muted">
            Enter space-separated hex bytes or wildcards (<code className="text-warning">*</code>).
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-8 gap-1 sm:gap-1.5 w-full py-0.5">
          {draftTokens.map((token, idx) => {
            const hasValue = token.trim() !== '' && token.trim() !== '*';
            return (
              <div key={idx} className="flex flex-col items-center gap-1 min-w-0">
                <span className="text-[10px] font-mono font-bold text-accent">
                  D{idx + 1}
                </span>
                <input
                  type="text"
                  aria-label={`Byte D${idx + 1}`}
                  value={token}
                  onFocus={() => {
                    focusedBoxRef.current = idx;
                  }}
                  onChange={e => handleBoxChange(idx, e.target.value)}
                  onBlur={() => handleBoxBlur(idx)}
                  placeholder="*"
                  maxLength={32}
                  title={`Byte D${idx + 1} (leave empty for *)`}
                  className={`w-full text-center px-0.5 sm:px-1 py-1.5 rounded-lg font-mono text-xs transition border focus:outline-none min-w-0 ${
                    hasValue
                      ? 'bg-accent-soft text-accent-soft-foreground border-accent/60 font-semibold'
                      : 'bg-surface-tertiary text-muted border-border hover:border-border-secondary placeholder:text-muted/60'
                  }`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
