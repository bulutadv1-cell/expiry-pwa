import { describe, expect, it } from 'vitest';
import { createRegistration } from './expiry';
import type { Settings } from './expiry';
import {
  applySettings,
  createDefaultState,
  enqueueDelete,
  enqueueUpsert,
  mergeRemoteIntoState,
  purgeExpiredLocally,
} from './storage';
import type { AppState } from './storage';

function stateWith(overrides: Partial<Settings> = {}): AppState {
  const state = createDefaultState();
  return { ...state, settings: { ...state.settings, ...overrides } };
}

describe('sync queue', () => {
  it('coalesces operations by id and keeps increasing revisions', () => {
    const record = createRegistration('NDOG', '2026-08-18', 3, 'r1', '');
    let state = enqueueUpsert(stateWith(), record);
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]).toMatchObject({ id: 'r1', type: 'upsert', rev: 1 });

    const updated = { ...record, registered_date: '2026-08-19', updated_at: '2026-08-19T00:00:00.000Z' };
    state = enqueueUpsert(state, updated);
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]).toMatchObject({ id: 'r1', type: 'upsert', rev: 2 });

    state = enqueueDelete(state, 'r1');
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]).toMatchObject({ id: 'r1', type: 'delete', rev: 3 });
  });
});

describe('purgeExpiredLocally', () => {
  it('removes expired single registrations and queues deletes', () => {
    const expired = createRegistration('NDOG', '2026-08-18', 3, 'old', ''); // expires Aug 25
    const active = createRegistration('NDOG', '2026-08-20', 3, 'new', ''); // expires Aug 27
    const state: AppState = { ...stateWith(), records: [expired, active] };

    const result = purgeExpiredLocally(state, '2026-08-26');
    expect(result.removed.map((row) => row.id)).toEqual(['old']);
    expect(result.state.records.map((row) => row.id)).toEqual(['new']);
    expect(result.state.queue).toEqual([{ id: 'old', type: 'delete', rev: 1 }]);
  });

  it('keeps NWOG until all 5/7/8-week dates have passed', () => {
    const nwog = createRegistration('NWOG', '2026-08-16', 3, 'nw', ''); // Sep 18 / Oct 2 / Oct 9
    const state: AppState = { ...stateWith(), records: [nwog] };

    expect(purgeExpiredLocally(state, '2026-10-09').removed).toHaveLength(0);
    const after = purgeExpiredLocally(state, '2026-10-10');
    expect(after.removed.map((row) => row.id)).toEqual(['nw']);
    expect(after.state.queue[0]).toMatchObject({ id: 'nw', type: 'delete' });
  });
});

describe('applySettings', () => {
  it('recalculates RTH/ORG records and queues upserts when the rule changes', () => {
    const rth = createRegistration('RTH/ORG', '2026-08-18', 3, 'rth', '2026-08-18T00:00:00.000Z');
    const ndog = createRegistration('NDOG', '2026-08-18', 3, 'ndog', '2026-08-18T00:00:00.000Z');
    const state: AppState = { ...stateWith({ rthOrgTradingDays: 3 }), records: [rth, ndog] };

    const next = applySettings(state, { ...state.settings, rthOrgTradingDays: 5 });
    expect(next.settings.rthOrgTradingDays).toBe(5);
    expect(next.records.find((row) => row.id === 'rth')?.ndog_expiration).toBe('2026-08-24');
    expect(next.records.find((row) => row.id === 'ndog')?.ndog_expiration).toBe('2026-08-25');
    expect(next.queue).toHaveLength(1);
    expect(next.queue[0]).toMatchObject({ id: 'rth', type: 'upsert' });
  });

  it('clamps RTH/ORG days and keeps unchanged records out of the queue', () => {
    const rth = createRegistration('RTH/ORG', '2026-08-18', 3, 'rth', '');
    const state: AppState = { ...stateWith({ rthOrgTradingDays: 3 }), records: [rth] };

    const next = applySettings(state, { ...state.settings, rthOrgTradingDays: 99 });
    expect(next.settings.rthOrgTradingDays).toBe(20);
    const same = applySettings(state, { ...state.settings, rthOrgTradingDays: 3 });
    expect(same.queue).toHaveLength(0);
  });
});

describe('mergeRemoteIntoState', () => {
  const today = '2026-08-20';

  it('adds new remote records locally without queueing them', () => {
    const state = stateWith();
    const remote = createRegistration('NDOG', '2026-08-18', 3, 'remote-1', '2026-08-18T00:00:00.000Z');
    const merged = mergeRemoteIntoState(state, [remote], today);
    expect(merged.records.map((row) => row.id)).toEqual(['remote-1']);
    expect(merged.queue).toHaveLength(0);
  });

  it('queues local records that are missing from the sheet', () => {
    const local = createRegistration('NDOG', '2026-08-18', 3, 'local-1', '2026-08-18T00:00:00.000Z');
    const state: AppState = { ...stateWith(), records: [local] };
    const merged = mergeRemoteIntoState(state, [], today);
    expect(merged.queue).toEqual([
      { id: 'local-1', type: 'upsert', record: local, rev: 1 },
    ]);
  });

  it('lets newer remote rows win when no local edit is pending', () => {
    const local = createRegistration('NDOG', '2026-08-18', 3, 'same', '2026-08-18T00:00:00.000Z');
    const remote = {
      ...createRegistration('NDOG', '2026-08-18', 3, 'same', '2026-08-19T00:00:00.000Z'),
      display_name: 'NDOG FROM SHEET',
    };
    const state: AppState = { ...stateWith(), records: [local] };
    const merged = mergeRemoteIntoState(state, [remote], today);
    expect(merged.records[0].display_name).toBe('NDOG FROM SHEET');
    expect(merged.queue).toHaveLength(0);
  });

  it('keeps a pending local upsert even if the remote row is newer', () => {
    const local = createRegistration('NDOG', '2026-08-18', 3, 'same', '2026-08-18T00:00:00.000Z');
    let state: AppState = { ...stateWith(), records: [local] };
    state = enqueueUpsert(state, local);
    const remote = {
      ...createRegistration('NDOG', '2026-08-18', 3, 'same', '2026-08-19T00:00:00.000Z'),
      display_name: 'NDOG FROM SHEET',
    };
    const merged = mergeRemoteIntoState(state, [remote], today);
    expect(merged.records[0].display_name).toBe(local.display_name);
    expect(merged.queue[0]).toMatchObject({ id: 'same', type: 'upsert' });
  });

  it('deletes a remote duplicate that collides on (kind, registered_date)', () => {
    const local = createRegistration('NDOG', '2026-08-18', 3, 'local-1', '2026-08-18T00:00:00.000Z');
    const duplicate = createRegistration('NDOG', '2026-08-18', 3, 'remote-dup', '2026-08-19T00:00:00.000Z');
    const state: AppState = { ...stateWith(), records: [local] };
    const merged = mergeRemoteIntoState(state, [local, duplicate], today);
    expect(merged.records.map((row) => row.id)).toEqual(['local-1']);
    expect(merged.queue).toContainEqual({ id: 'remote-dup', type: 'delete', rev: 1 });
  });

  it('drops expired remote rows and queues their deletion when auto-delete is on', () => {
    const expiredRemote = createRegistration('NWOG', '2026-06-07', 3, 'remote-old', '2026-06-07T00:00:00.000Z');
    const state = stateWith({ autoDeleteExpired: true });
    const merged = mergeRemoteIntoState(state, [expiredRemote], today);
    expect(merged.records).toHaveLength(0);
    expect(merged.queue).toEqual([{ id: 'remote-old', type: 'delete', rev: 1 }]);
  });

  it('keeps expired remote rows when auto-delete is off', () => {
    const expiredRemote = createRegistration('NWOG', '2026-06-07', 3, 'remote-old', '2026-06-07T00:00:00.000Z');
    const merged = mergeRemoteIntoState(stateWith(), [expiredRemote], today);
    expect(merged.records.map((row) => row.id)).toEqual(['remote-old']);
    expect(merged.queue).toHaveLength(0);
  });

  it('does not auto-delete an NWOG before its 8-week date passes', () => {
    const nwog = createRegistration('NWOG', '2026-08-16', 3, 'nw', '2026-08-16T00:00:00.000Z');
    const state = stateWith({ autoDeleteExpired: true });
    const merged = mergeRemoteIntoState(state, [nwog], '2026-09-19');
    expect(merged.records.map((row) => row.id)).toEqual(['nw']);
    expect(merged.queue).toHaveLength(0);
  });

  it('purgeExpiredLocally then mergeRemoteIntoState keeps delete queue for shared expired id', () => {
    const today = '2026-08-26';
    // NDOG registered 2026-08-18 expires 2026-08-25 (5 trading days after).
    const expiredRecord = createRegistration('NDOG', '2026-08-18', 3, 'shared-id', '2026-08-18T00:00:00.000Z');

    // 1) Local purge: expired record is removed and a delete is queued.
    const baseState = stateWith({ autoDeleteExpired: true });
    const state: AppState = { ...baseState, records: [expiredRecord] };
    const purged = purgeExpiredLocally(state, today);
    expect(purged.removed.map((row) => row.id)).toEqual(['shared-id']);
    expect(purged.state.records).toHaveLength(0);
    expect(purged.state.queue).toEqual([{ id: 'shared-id', type: 'delete', rev: 1 }]);

    // 2) Merge remote: same id arrives from sheet as an expired row.
    const remoteSameId = {
      ...createRegistration('NDOG', '2026-08-18', 3, 'shared-id', '2026-08-19T00:00:00.000Z'),
      display_name: 'NDOG FROM SHEET',
    };
    const merged = mergeRemoteIntoState(purged.state, [remoteSameId], today);

    // Local delete must survive the merge: record stays out, delete stays in queue.
    expect(merged.records).toHaveLength(0);
    expect(merged.queue).toEqual([{ id: 'shared-id', type: 'delete', rev: 1 }]);
  });
});
