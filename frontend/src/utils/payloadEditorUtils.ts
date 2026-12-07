import { ByteMap } from '../types/catalog';
import { compileToByteMap } from './automationConverters';

export const EMPTY_PAYLOAD_TOKENS: readonly string[] = ['*', '*', '*', '*', '*', '*', '*', '*'];
export const EMPTY_PAYLOAD_STRING = '* * * * * * * *';

/**
 * Parse a payload value (space-separated string, continuous hex string,
 * D1:0x.. key-value string, JSON object string, ByteMap, or { hex } object)
 * into exactly 8 display tokens (D1..D8), using '*' for empty/wildcard slots.
 */
export function parsePayloadToTokens(input?: string | Record<string, string> | null): string[] {
  if (!input) return [...EMPTY_PAYLOAD_TOKENS];

  if (typeof input === 'object') {
    if ('hex' in input && typeof input.hex === 'string') {
      const clean = input.hex.replace(/\s+/g, '').replace(/^0x/i, '');
      const bytes: string[] = [];
      for (let i = 0; i < clean.length && bytes.length < 8; i += 2) {
        bytes.push('0x' + clean.slice(i, i + 2).toUpperCase());
      }
      while (bytes.length < 8) bytes.push('*');
      return bytes.slice(0, 8);
    }
    const keys = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];
    return keys.map(k => {
      const val = input[k] ?? input[k.toLowerCase()];
      return val !== undefined && String(val).trim() !== '' ? String(val).trim() : '*';
    });
  }

  const str = String(input).trim();
  if (!str) return [...EMPTY_PAYLOAD_TOKENS];

  // Support JSON object strings like {"D1":"0x02","D3":"0x10"}
  if (str.startsWith('{')) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsePayloadToTokens(parsed as Record<string, string>);
      }
    } catch {
      // fall through
    }
  }

  // Support D1:0x02 D3:0x10 or D1=0x02 notation
  const splitTokens = str.split(/\s+/);
  if (splitTokens.some(t => /^D[1-8][:=]/i.test(t))) {
    const out = [...EMPTY_PAYLOAD_TOKENS];
    for (const tok of splitTokens) {
      const m = tok.match(/^D([1-8])[:=](.+)$/i);
      if (m) {
        const idx = parseInt(m[1], 10) - 1;
        const val = m[2].trim();
        out[idx] = val === '' ? '*' : val;
      }
    }
    return out;
  }

  // Support continuous hex string like "0011223344556677" or "0x00112233"
  const noPrefix = str.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{4,16}$/.test(noPrefix) && noPrefix.length % 2 === 0 && !str.includes(' ')) {
    const tokens: string[] = [];
    for (let i = 0; i < noPrefix.length && tokens.length < 8; i += 2) {
      tokens.push('0x' + noPrefix.slice(i, i + 2).toUpperCase());
    }
    while (tokens.length < 8) tokens.push('*');
    return tokens;
  }

  const result: string[] = [];
  for (let i = 0; i < 8; i++) {
    const tok = splitTokens[i];
    result.push(tok !== undefined && tok.trim() !== '' ? tok.trim() : '*');
  }
  return result;
}

/**
 * Format any payload input into a clean space-separated 8-token string
 * suitable for the Raw Text input (never producing unparseable D1:0x.. strings).
 */
export function formatPayloadForRawText(input?: string | Record<string, string> | null): string {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return '';
    // If string is JSON or D1:0x.. format, convert to space-separated tokens
    if (trimmed.startsWith('{') || /(?:^|\s)D[1-8][:=]/i.test(trimmed)) {
      return parsePayloadToTokens(trimmed).join(' ');
    }
    return input;
  }
  if (input && typeof input === 'object') {
    const tokens = parsePayloadToTokens(input);
    if (tokens.every(t => t === '*')) return '';
    return tokens.join(' ');
  }
  return '';
}

/**
 * Normalize a single byte token when the user finishes editing a D1..D8 box (on blur).
 * Never called on every keystroke so users can freely type "0", "0x", "0x1F", "1F", "*", "0*", "!0x00", etc.
 */
export function normalizeByteTokenOnBlur(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*' || trimmed === '**' || trimmed === '?' || trimmed === '??') {
    return '*';
  }
  if (trimmed.toLowerCase() === '{value}') {
    return '{value}';
  }
  // Nibble wildcard: e.g. "0*", "*f", "0x0*"
  const nibbleWild = trimmed.replace(/^0x/i, '');
  if (/^([0-9a-fA-F]\*|\*[0-9a-fA-F])$/.test(nibbleWild)) {
    return nibbleWild.toUpperCase();
  }
  // Negated hex byte: "!0", "!00", "!0x0", "!0xF8"
  if (trimmed.startsWith('!')) {
    const inner = trimmed.slice(1).trim().replace(/^0x/i, '');
    if (/^[0-9a-fA-F]{1,2}$/.test(inner)) {
      return `!0x${inner.toUpperCase().padStart(2, '0')}`;
    }
    return trimmed.toUpperCase();
  }
  // Standard 1-2 hex digits with or without 0x prefix
  const hex = trimmed.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{1,2}$/.test(hex)) {
    return `0x${hex.toUpperCase().padStart(2, '0')}`;
  }
  return trimmed.toUpperCase();
}

/**
 * Convert an array of 8 box draft values (where empty string means wildcard)
 * into a canonical space-separated payload string.
 */
export function tokensToPayloadString(draftTokens: string[]): string {
  const normalized: string[] = [];
  for (let i = 0; i < 8; i++) {
    const t = (draftTokens[i] ?? '').trim();
    normalized.push(t === '' ? '*' : t);
  }
  return normalized.join(' ');
}

/**
 * Convert a Raw Text string (which may be space-separated, continuous hex, JSON, or D1:0x.. pairs)
 * into a normalized space-separated string suitable for callers that run compileToByteMap.
 */
export function normalizeRawTextForEmit(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return EMPTY_PAYLOAD_STRING;
  if (trimmed.startsWith('{') || /(?:^|\s)D[1-8][:=]/i.test(trimmed)) {
    return parsePayloadToTokens(trimmed).join(' ');
  }
  return raw;
}

/**
 * Compute a semantic signature for a payload value so PayloadByteEditor can tell
 * whether an incoming `value` prop is merely the parent echoing back our own edit
 * (possibly compiled to a ByteMap) vs. a genuine external change (e.g. preset click or command switch).
 */
export function getPayloadSemanticSignature(input?: string | Record<string, string> | null): string {
  const tokens = parsePayloadToTokens(input);
  const compiled: ByteMap = compileToByteMap(tokens.join(' '), true);
  return JSON.stringify({
    compiled,
    // Keep non-byte special tokens (nibble wildcards, {value}) in signature so Quick Paste presets always sync
    specials: tokens.map(t => (t === '*' || /^!?(?:0x)?[0-9a-fA-F]{1,2}$/i.test(t) ? '' : t.toUpperCase())),
  });
}

/**
 * Normalize a CAN ID string on blur (e.g. "448" -> "0x448", "0x4a2" -> "0x4A2", "" -> undefined).
 */
export function normalizeCanIdOnBlur(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const stripped = trimmed.replace(/^0x/i, '').toUpperCase();
  if (!stripped) return undefined;
  return `0x${stripped}`;
}

/**
 * Parse and clamp a numeric draft string on commit/blur.
 */
export function commitNumericDraft(
  draft: string,
  options: {
    min?: number;
    max?: number;
    integer?: boolean;
    fallback: number;
  }
): number {
  const trimmed = draft.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
    return options.fallback;
  }
  const parsed = options.integer ? parseInt(trimmed, 10) : parseFloat(trimmed);
  if (!Number.isFinite(parsed)) {
    return options.fallback;
  }
  let result = options.integer ? Math.trunc(parsed) : parsed;
  if (options.min !== undefined && result < options.min) result = options.min;
  if (options.max !== undefined && result > options.max) result = options.max;
  return result;
}
