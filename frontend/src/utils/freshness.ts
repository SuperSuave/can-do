/**
 * Relative time labels for last-known vehicle snapshots.
 */

function normalizeAgeMs(timestampMs: number, nowMs: number): number {
  if (!Number.isFinite(timestampMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, nowMs - timestampMs);
}

/** Short age label: 'just now', '14 min ago', '2 hr ago', '3 days ago', 'unknown'. */
export function formatAgeShort(
  timestampMs: number | null | undefined,
  nowMs: number = Date.now()
): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return 'unknown';
  const diffMs = normalizeAgeMs(timestampMs, nowMs);
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const days = Math.floor(hr / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** Full label for banners and cards: 'Updated 14 min ago' or 'Last update time unknown'. */
export function formatUpdatedAgo(
  timestampMs: number | null | undefined,
  nowMs: number = Date.now()
): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    return 'Last update time unknown';
  }
  return `Updated ${formatAgeShort(timestampMs, nowMs)}`;
}
