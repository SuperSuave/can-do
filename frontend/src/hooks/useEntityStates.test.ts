import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LiveEntityStateStore } from './useEntityStates';

describe('LiveEntityStateStore', () => {
  it('buffers updates and applies them on flush', () => {
    const store = new LiveEntityStateStore({ startSources: false });
    let calls = 0;
    store.subscribeEntity('door_locks', () => {
      calls += 1;
    });
    store.ingest('door_locks', 'Locked');
    store.ingest('door_locks', 'Unlocked');
    // Throttled: nothing applied before flush.
    assert.equal(store.getSnapshot('door_locks'), undefined);
    assert.equal(calls, 0);
    store.flushNow();
    assert.equal(store.getSnapshot('door_locks'), 'Unlocked');
    assert.equal(calls, 1);
  });

  it('does not notify when the state value does not change', () => {
    const store = new LiveEntityStateStore({ startSources: false });
    let calls = 0;
    store.subscribeEntity('door_locks', () => {
      calls += 1;
    });
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    assert.equal(calls, 1);
  });

  it('notifies only listeners of the changed entity', () => {
    const store = new LiveEntityStateStore({ startSources: false });
    let doorCalls = 0;
    let seatCalls = 0;
    store.subscribeEntity('door_locks', () => {
      doorCalls += 1;
    });
    store.subscribeEntity('drivers_seat_comfort', () => {
      seatCalls += 1;
    });
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    assert.equal(doorCalls, 1);
    assert.equal(seatCalls, 0);
  });

  it('keeps pending updates while the page is hidden and flushes after it is visible', () => {
    let hidden = true;
    const store = new LiveEntityStateStore({
      startSources: false,
      isHidden: () => hidden,
    });
    store.subscribeEntity('door_locks', () => {});
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    assert.equal(store.getSnapshot('door_locks'), undefined);
    hidden = false;
    store.flushNow();
    assert.equal(store.getSnapshot('door_locks'), 'Locked');
  });

  it('drops updates before the store is ever started', () => {
    const store = new LiveEntityStateStore({ startSources: false });
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    assert.equal(store.getSnapshot('door_locks'), undefined);
  });

  it('keeps cached states fresh while all listeners unmount and re-mount', () => {
    const store = new LiveEntityStateStore({ startSources: false });
    const unsub = store.subscribeEntity('door_locks', () => {});
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    assert.equal(store.getSnapshot('door_locks'), 'Locked');

    // Navigate away from Catalog (all listeners unmount).
    unsub();

    // Live update arrives while on another tab -> cache updates in-place with no stale data.
    store.ingest('door_locks', 'Unlocked');
    assert.equal(store.getSnapshot('door_locks'), 'Unlocked');

    // Navigate back to Catalog -> immediately reads fresh state.
    let reNotify = 0;
    const unsub2 = store.subscribeEntity('door_locks', () => {
      reNotify += 1;
    });
    assert.equal(store.getSnapshot('door_locks'), 'Unlocked');
    assert.equal(reNotify, 0);
    unsub2();
  });

  it('loads initial states from /api/states via fetchImpl', async () => {
    let fetchCount = 0;
    const store = new LiveEntityStateStore({
      startSources: false,
      fetchImpl: (async () => {
        fetchCount += 1;
        return {
          ok: true,
          json: async () => [
            { entity: 'door_locks', state: 'Locked' },
            { entity: 'auto_hold_status', state: 'Standby (White Lamp)' },
          ],
        } as unknown as Response;
      }) as typeof fetch,
    });
    const unsub = store.subscribeEntity('auto_hold_status', () => {});
    await store.loadInitialStates();
    store.flushNow();
    assert.equal(fetchCount, 1);
    assert.equal(store.getSnapshot('auto_hold_status'), 'Standby (White Lamp)');
    assert.equal(store.getSnapshot('door_locks'), 'Locked');
    unsub();
  });
});
