import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRegistration } from './expiry';
import { applySettings, createDefaultState, enqueueDelete, enqueueUpsert, mergeRemoteIntoState, reconcilePausedQueueWithSnapshot, loadState } from './storage';

describe('local sync queue', () => {
  it('coalesces updates and permanent deletes by id', () => {
    const record=createRegistration('NDOG','2026-08-18',5,'r1','');
    let state=enqueueUpsert(createDefaultState(),record);
    expect(state.queue).toHaveLength(1);
    state=enqueueDelete(state,'r1');
    expect(state.queue).toEqual([{id:'r1',type:'delete',rev:2}]);
  });
});

describe('fixed settings', () => {
  it('normalizes legacy custom expiry preferences to fixed values', () => {
    const state=createDefaultState();
    const next=applySettings(state,{...state.settings,timezone:'Asia/Tehran',rthOrgTradingDays:2,ndogTradingDays:2,pfvgTradingDays:1,nwogWeeks:[2,3,4],autoRegisterLookbackDays:2});
    expect(next.settings.timezone).toBe('America/New_York');
    expect(next.settings.rthOrgTradingDays).toBe(5);
    expect(next.settings.ndogTradingDays).toBe(5);
    expect(next.settings.pfvgTradingDays).toBe(3);
    expect(next.settings.nwogWeeks).toEqual([5,7,8]);
    expect(next.settings.autoRegisterLookbackDays).toBe(14);
  });
});

describe('Last Write Wins merge', () => {
  it('prefers a newer remote updated_at timestamp', () => {
    const local=createRegistration('NDOG','2026-08-18',5,'same','2026-08-18T00:00:00.000Z');
    const remote={...createRegistration('NDOG','2026-08-18',5,'same','2026-08-19T00:00:00.000Z'),display_name:'REMOTE NEWER'};
    const merged=mergeRemoteIntoState({...createDefaultState(),records:[local]},[remote],'2026-08-20');
    expect(merged.records[0].display_name).toBe('REMOTE NEWER');
  });
  it('clears a pending upsert when the cloud already has an equal or newer version', () => {
    const local = createRegistration('NDOG', '2026-08-18', 5, 'same-id', '2026-08-19T00:00:00.000Z');
    const pending = enqueueUpsert({ ...createDefaultState(), records: [local] }, local);
    const remote = { ...local, display_name: 'REMOTE NEWER', updated_at: '2026-08-20T00:00:00.000Z' };
    const merged = mergeRemoteIntoState(pending, [remote], '2026-08-21', [], false);
    expect(merged.queue.some((op) => op.id === local.id)).toBe(false);
    expect(merged.records[0].display_name).toBe('REMOTE NEWER');
  });

  it('does not resurrect a local record older than a server deletion tombstone', () => {
    const stale = createRegistration('NDOG', '2026-08-18', 5, 'deleted-id', '2026-08-18T00:00:00.000Z');
    const merged = mergeRemoteIntoState(
      { ...createDefaultState(), records: [stale] },
      [],
      '2026-08-20',
      [{ id: 'deleted-id', deleted_at: '2026-08-19T00:00:00.000Z' }],
    );
    expect(merged.records).toHaveLength(0);
    expect(merged.queue.some((op) => op.id === 'deleted-id')).toBe(false);
  });

  it('does not let a remote row with a missing timestamp bypass a tombstone', () => {
    const merged = mergeRemoteIntoState(
      createDefaultState(),
      [{ id: 'deleted-id', kind: 'NDOG', registered_date: '2026-08-18', display_name: 'stale', updated_at: '' }],
      '2026-08-20',
      [{ id: 'deleted-id', deleted_at: '2026-08-19T00:00:00.000Z' }],
    );
    expect(merged.records).toHaveLength(0);
    expect(merged.queue.some((op) => op.id === 'deleted-id')).toBe(false);
  });

  it('allows a genuinely newer local edit to supersede a tombstone', () => {
    const newer = createRegistration('NDOG', '2026-08-18', 5, 'deleted-id', '2026-08-20T00:00:00.000Z');
    const merged = mergeRemoteIntoState(
      { ...createDefaultState(), records: [newer] },
      [],
      '2026-08-20',
      [{ id: 'deleted-id', deleted_at: '2026-08-19T00:00:00.000Z' }],
    );
    expect(merged.records.map((record) => record.id)).toEqual(['deleted-id']);
    expect(merged.queue.some((op) => op.id === 'deleted-id' && op.type === 'upsert')).toBe(true);
  });

  it('queues a remote logical duplicate for deletion', () => {
    const local=createRegistration('NDOG','2026-08-18',5,'local','2026-08-18T00:00:00.000Z');
    const duplicate=createRegistration('NDOG','2026-08-18',5,'remote-duplicate','2026-08-19T00:00:00.000Z');
    const merged=mergeRemoteIntoState({...createDefaultState(),records:[local]},[local,duplicate],'2026-08-20');
    expect(merged.records.map(row=>row.id)).toEqual(['local']);
    expect(merged.queue.some(op=>op.type==='delete'&&op.id==='remote-duplicate')).toBe(true);
  });
  it('does not treat absent rows in a delta as missing from the full sheet', () => {
    const local = createRegistration('NDOG', '2026-08-18', 5, 'local-only', '2026-08-18T00:00:00.000Z');
    const state = { ...createDefaultState(), records: [local] };
    const merged = mergeRemoteIntoState(state, [], '2026-08-20', [], false);
    expect(merged.records.map((record) => record.id)).toEqual(['local-only']);
    expect(merged.queue).toHaveLength(0);
  });

});

describe('paused queue reconciliation', () => {
  it('clears a pending delete only when the row is absent and its tombstone exists', () => {
    const state = enqueueDelete(createDefaultState(), 'already-deleted');
    const result = reconcilePausedQueueWithSnapshot(
      { ...state, queue: [], legacyQueue: state.queue, meta: { ...state.meta, queueReviewRequired: true } },
      [],
      [{ id: 'already-deleted', deleted_at: '2026-08-19T00:00:00.000Z' }],
      42,
    );
    expect(result.legacyQueue).toHaveLength(0);
    expect(result.meta.queueReviewRequired).toBe(false);
    expect(result.meta.remoteRevision).toBe(42);
  });

  it('keeps a delete paused if the cloud has no matching tombstone', () => {
    const state = enqueueDelete(createDefaultState(), 'unknown-delete');
    const result = reconcilePausedQueueWithSnapshot({ ...state, queue: [], legacyQueue: state.queue }, [], [], 42);
    expect(result.legacyQueue).toHaveLength(1);
    expect(result.meta.queueReviewRequired).toBe(true);
  });

  it('clears an upsert only when the cloud has the same ID at an equal or newer timestamp', () => {
    const local = createRegistration('NDOG', '2026-08-18', 5, 'same', '2026-08-19T00:00:00.000Z');
    const state = enqueueUpsert(createDefaultState(), local);
    const remote = { ...local, updated_at: '2026-08-20T00:00:00.000Z' };
    const result = reconcilePausedQueueWithSnapshot({ ...state, queue: [], legacyQueue: state.queue }, [remote], [], 43);
    expect(result.legacyQueue).toHaveLength(0);
    expect(result.records[0].updated_at).toBe(remote.updated_at);
    expect(result.meta.queueReviewRequired).toBe(false);
  });

  it('preserves unresolved local-only records as paused upserts and never queues deletes', () => {
    const local = createRegistration('NDOG', '2026-08-18', 5, 'local-only', '2026-08-18T00:00:00.000Z');
    const state = { ...createDefaultState(), records: [local], meta: { ...createDefaultState().meta, queueReviewRequired: true } };
    const result = reconcilePausedQueueWithSnapshot({ ...state, queue: [], legacyQueue: [] }, [], [], 44);
    expect(result.records.map((item) => item.id)).toContain('local-only');
    expect(result.legacyQueue).toEqual([{ id: 'local-only', type: 'upsert', record: local, rev: 1 }]);
    expect(result.meta.queueReviewRequired).toBe(true);
    expect(result.legacyQueue.every((op) => op.type !== 'delete')).toBe(true);
  });

  it('does not queue a remote logical duplicate for deletion during read-only reconciliation', () => {
    const local = createRegistration('NDOG', '2026-08-18', 5, 'local', '2026-08-18T00:00:00.000Z');
    const remoteDuplicate = createRegistration('NDOG', '2026-08-18', 5, 'remote-duplicate', '2026-08-19T00:00:00.000Z');
    const result = reconcilePausedQueueWithSnapshot(
      { ...createDefaultState(), records: [local] },
      [remoteDuplicate],
      [],
      45,
    );
    expect(result.records.map((item) => item.id)).toEqual(['local']);
    expect(result.legacyQueue).toHaveLength(0);
  });
});

describe('legacy queue isolation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('migrates a persisted pre-split queue into legacyQueue without making it sendable', () => {
    const oldDelete = { id: 'old-delete', type: 'delete', rev: 19 };
    const stored = {
      records: [], queue: [oldDelete], settings: {}, meta: { rev: 19, remoteRevision: 5, queueReviewRequired: true },
    };
    const values = new Map([['expiry-pwa:v1', JSON.stringify(stored)]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const loaded = loadState();
    expect(loaded.queue).toEqual([]);
    expect(loaded.legacyQueue).toEqual([oldDelete]);
    expect(loaded.meta.queueReviewRequired).toBe(false);
  });

  it('keeps new queue operations separate while reconciling legacy operations', () => {
    const legacy = enqueueDelete(createDefaultState(), 'legacy-id');
    const fresh = enqueueUpsert(createDefaultState(), createRegistration('NDOG', '2026-08-18', 5, 'new-id', '2026-08-20T00:00:00.000Z'));
    const combined = {
      ...legacy,
      queue: fresh.queue,
      legacyQueue: legacy.queue,
    };
    const result = reconcilePausedQueueWithSnapshot(
      combined,
      [],
      [{ id: 'legacy-id', deleted_at: '2026-08-21T00:00:00.000Z' }],
      46,
    );
    expect(result.queue).toEqual(fresh.queue);
    expect(result.legacyQueue).toEqual([]);
  });
});
