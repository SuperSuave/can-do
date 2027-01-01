import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreferencesSyncScheduler } from './preferencesSync.ts';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('coalesces rapid updates and notifies only the latest callback on success', async () => {
  const pushed: Array<{ val: number; host?: string | null }> = [];
  const results: Array<{ id: string; ok: boolean }> = [];

  const scheduler = createPreferencesSyncScheduler<number>(async (val, host) => {
    pushed.push({ val, host });
    return true;
  }, 15);

  scheduler.schedule(1, '192.168.1.10', ok => results.push({ id: 'first', ok }));
  scheduler.schedule(2, '192.168.1.11', ok => results.push({ id: 'second', ok }));

  await sleep(45);
  assert.deepEqual(pushed, [{ val: 2, host: '192.168.1.11' }]);
  assert.deepEqual(results, [{ id: 'second', ok: true }]);
});

test('reports false when device push returns false', async () => {
  const results: boolean[] = [];
  const scheduler = createPreferencesSyncScheduler<{ cutoff: number }>(
    async () => false,
    10
  );

  scheduler.schedule({ cutoff: 0 }, 'can-do.local', ok => results.push(ok));
  await sleep(35);
  assert.deepEqual(results, [false]);
});

test('reports false instead of swallowing rejected push promises', async () => {
  const results: boolean[] = [];
  const scheduler = createPreferencesSyncScheduler<{ cutoff: number }>(
    async () => {
      throw new Error('network down');
    },
    10
  );

  scheduler.schedule({ cutoff: 0 }, 'can-do.local', ok => results.push(ok));
  await sleep(35);
  assert.deepEqual(results, [false]);
});

test('cancel prevents pending push and stale in-flight callback from firing', async () => {
  let pushCount = 0;
  const results: boolean[] = [];
  let resolveInFlight: ((v: boolean) => void) | null = null;

  const scheduler = createPreferencesSyncScheduler<number>(() => {
    pushCount += 1;
    return new Promise<boolean>(resolve => {
      resolveInFlight = resolve;
    });
  }, 10);

  // Cancel before debounce timer fires
  scheduler.schedule(1, null, ok => results.push(ok));
  scheduler.cancel();
  await sleep(30);
  assert.equal(pushCount, 0);
  assert.deepEqual(results, []);

  // Cancel while push promise is in flight
  scheduler.schedule(2, null, ok => results.push(ok));
  await sleep(25);
  assert.equal(pushCount, 1);
  scheduler.cancel();
  resolveInFlight?.(false);
  await sleep(15);
  assert.deepEqual(results, []);
});
