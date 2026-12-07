import React, { useState, useEffect, useRef } from 'react';
import { ByteMap } from '../types/catalog';
import { compileToByteMap } from '../utils/automationConverters';
import { formatPayloadForRawText, normalizeRawTextForEmit } from '../utils/payloadEditorUtils';

export interface DraftPayloadInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: string | ByteMap | undefined;
  allowNegated?: boolean;
  onCommit: (compiled: ByteMap, rawText: string) => void;
}

function serializeForDisplay(val: string | ByteMap | undefined): string {
  if (!val) return '';
  if (typeof val === 'object') {
    if (Object.keys(val).length === 0) return '';
    return formatPayloadForRawText(val);
  }
  return val;
}

/**
 * Draft-buffered text input for CAN payloads / target matches (D1..D8).
 * Accepts space-separated hex ("02 01", "* * 0x10"), D1:0x.. pairs, or JSON ByteMaps
 * without snapping mid-keystroke to '{"D1":"0x00"}'.
 */
export const DraftPayloadInput: React.FC<DraftPayloadInputProps> = ({
  value,
  allowNegated = false,
  onCommit,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}) => {
  const [draft, setDraft] = useState<string>(() => serializeForDisplay(value));
  const isFocusedRef = useRef(false);

  useEffect(() => {
    if (!isFocusedRef.current) {
      setDraft(serializeForDisplay(value));
    }
  }, [value]);

  const emitDraft = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      onCommit({}, '');
      return;
    }
    const normalized = normalizeRawTextForEmit(raw);
    const compiled = compileToByteMap(normalized, allowNegated);
    onCommit(compiled, raw);
  };

  return (
    <input
      {...rest}
      type="text"
      value={draft}
      onFocus={e => {
        isFocusedRef.current = true;
        onFocus?.(e);
      }}
      onChange={e => {
        const next = e.target.value;
        setDraft(next);
        emitDraft(next);
      }}
      onBlur={e => {
        isFocusedRef.current = false;
        emitDraft(draft);
        onBlur?.(e);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          emitDraft(draft);
        }
        onKeyDown?.(e);
      }}
    />
  );
};
