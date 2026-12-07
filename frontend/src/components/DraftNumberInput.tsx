import React, { useState, useEffect, useRef } from 'react';
import { commitNumericDraft } from '../utils/payloadEditorUtils';

export interface DraftNumberInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'min' | 'max' | 'step'> {
  value: number | undefined;
  onCommit: (next: number) => void;
  fallback?: number;
  min?: number;
  max?: number;
  step?: number | 'any';
  integer?: boolean;
}

/**
 * A numeric input that keeps a local text draft while focused so users can freely
 * backspace, clear, type leading "-" for negative numbers, type "0.5" decimals,
 * or type multi-digit numbers without premature clamping or snapping to a default.
 */
export const DraftNumberInput: React.FC<DraftNumberInputProps> = ({
  value,
  onCommit,
  fallback = 0,
  min,
  max,
  step,
  integer = false,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}) => {
  const formatVal = (v: number | undefined): string =>
    v !== undefined && Number.isFinite(v) ? String(v) : '';

  const [draft, setDraft] = useState<string>(() => formatVal(value));
  const isFocusedRef = useRef(false);

  useEffect(() => {
    if (!isFocusedRef.current) {
      setDraft(formatVal(value));
    }
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraft(raw);

    // Commit live ONLY if the draft is a complete valid number already within bounds
    // (never overwrite `draft` during typing so intermediate states like "", "-", "0.", "5" on the way to "500" stay intact)
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.' || trimmed.endsWith('.')) {
      return;
    }
    const parsed = integer ? parseInt(trimmed, 10) : parseFloat(trimmed);
    if (!Number.isFinite(parsed)) return;
    if (integer && !/^-?\d+$/.test(trimmed)) return;
    if (min !== undefined && parsed < min) return;
    if (max !== undefined && parsed > max) return;
    onCommit(parsed);
  };

  const finalize = () => {
    const committed = commitNumericDraft(draft, {
      min,
      max,
      integer,
      fallback,
    });
    setDraft(String(committed));
    if (committed !== value) {
      onCommit(committed);
    }
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      value={draft}
      onFocus={e => {
        isFocusedRef.current = true;
        onFocus?.(e);
      }}
      onChange={handleChange}
      onBlur={e => {
        isFocusedRef.current = false;
        finalize();
        onBlur?.(e);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          finalize();
        }
        onKeyDown?.(e);
      }}
    />
  );
};
