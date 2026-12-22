import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatAgeShort, formatUpdatedAgo } from './freshness';

describe('freshness', () => {
  const now = 1_700_000_000_000;
  const min = 60_000;

  it('formats relative ages for snapshots', () => {
    assert.equal(formatAgeShort(now - 10_000, now), 'just now');
    assert.equal(formatAgeShort(now - min, now), '1 min ago');
    assert.equal(formatAgeShort(now - 14 * min, now), '14 min ago');
    assert.equal(formatAgeShort(now - 60 * min, now), '1 hr ago');
    assert.equal(formatAgeShort(now - 150 * min, now), '2 hr ago');
    assert.equal(formatAgeShort(now - 24 * 60 * min, now), '1 day ago');
    assert.equal(formatAgeShort(now - 3 * 24 * 60 * min, now), '3 days ago');
  });

  it('handles missing timestamps and future clock skew', () => {
    assert.equal(formatAgeShort(null, now), 'unknown');
    assert.equal(formatAgeShort(undefined, now), 'unknown');
    assert.equal(formatUpdatedAgo(null, now), 'Last update time unknown');
    assert.equal(formatAgeShort(now + 5 * min, now), 'just now');
    assert.equal(formatUpdatedAgo(now - 14 * min, now), 'Updated 14 min ago');
  });
});
