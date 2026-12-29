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

  it('drops updates when nobody is subscribed', () => {
    const store = new LiveEntityStateStore({ startSources: false });
    store.ingest('door_locks', 'Locked');
    store.flushNow();
    assert.equal(store.getSnapshot('door_locks'), undefined);
  });
});
