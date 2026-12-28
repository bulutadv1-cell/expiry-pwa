import { DEFAULT_TIMEZONE, isValidTimeZone } from './dates';
import type { ISODate } from './dates';
import {
  DEFAULT_SETTINGS,
  evaluateRegistration,
  logicalKey,
  normalizeRthDays,
  sanitizeRecord,
  singleExpirationFor,
} from './expiry';
import type { Registration, Settings } from './expiry';

export type UpsertOp = { id: string; type: 'upsert'; record: Registration; rev: number };
export type DeleteOp = { id: string; type: 'delete'; rev: number };
export type QueueOp = UpsertOp | DeleteOp;

export interface SyncMeta {
  rev: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface AppState {
  records: Registration[];
  queue: QueueOp[];
  settings: Settings;
  meta: SyncMeta;
}

const STORAGE_KEY = 'expiry-pwa:v1';

export function createDefaultState(): AppState {
  return {
    records: [],
    queue: [],
    settings: { ...DEFAULT_SETTINGS },
    meta: { rev: 0, lastSyncAt: null, lastError: null },
  };
}

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadState(): AppState {
  if (!storageAvailable()) return createDefaultState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw) as Partial<AppState> | null;
    if (!parsed || typeof parsed !== 'object') return createDefaultState();

    const settingsRaw = (parsed.settings ?? {}) as Partial<Settings>;
    const timezone =
      typeof settingsRaw.timezone === 'string' && isValidTimeZone(settingsRaw.timezone)
        ? settingsRaw.timezone
        : DEFAULT_TIMEZONE;
    const settings: Settings = {
      timezone,
      rthOrgTradingDays: normalizeRthDays(
        Number(settingsRaw.rthOrgTradingDays ?? DEFAULT_SETTINGS.rthOrgTradingDays),
      ),
      autoDeleteExpired: Boolean(settingsRaw.autoDeleteExpired ?? DEFAULT_SETTINGS.autoDeleteExpired),
      sheetUrl: typeof settingsRaw.sheetUrl === 'string' ? settingsRaw.sheetUrl.trim() : '',
      syncToken: typeof settingsRaw.syncToken === 'string' ? settingsRaw.syncToken.trim() : '',
    };

    const records: Registration[] = [];
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    if (Array.isArray(parsed.records)) {
      for (const rawRecord of parsed.records) {
        const record = sanitizeRecord(rawRecord, settings.rthOrgTradingDays);
        if (!record) continue;
        const key = logicalKey(record.kind, record.registered_date);
        if (seenIds.has(record.id) || seenKeys.has(key)) continue;
        seenIds.add(record.id);
        seenKeys.add(key);
        records.push(record);
      }
    }

    // Keep at most one operation per id (the newest revision).
    const queueById = new Map<string, QueueOp>();
    const rawQueue = Array.isArray(parsed.queue) ? parsed.queue : [];
    for (const item of rawQueue) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Record<string, unknown>;
      const id = typeof candidate.id === 'string' ? candidate.id : '';
      const rev =
        typeof candidate.rev === 'number' && Number.isFinite(candidate.rev)
          ? Math.trunc(candidate.rev)
          : 0;
      if (!id || rev <= 0) continue;

      if (candidate.type === 'upsert') {
        const record = sanitizeRecord(candidate.record, settings.rthOrgTradingDays);
        if (!record || record.id !== id) continue;
        const existing = queueById.get(id);
        if (!existing || rev > existing.rev) {
          queueById.set(id, { id, type: 'upsert', record, rev });
        }
      } else if (candidate.type === 'delete') {
        const existing = queueById.get(id);
        if (!existing || rev > existing.rev) {
          queueById.set(id, { id, type: 'delete', rev });
        }
      }
    }
    const queue = Array.from(queueById.values()).sort((a, b) => a.rev - b.rev);
    const maxQueueRev = queue.reduce((max, op) => Math.max(max, op.rev), 0);

    const metaRaw = (parsed.meta ?? {}) as Partial<SyncMeta>;
    const metaRev = typeof metaRaw.rev === 'number' && Number.isFinite(metaRaw.rev) ? Math.trunc(metaRaw.rev) : 0;
    const meta: SyncMeta = {
      rev: Math.max(metaRev, maxQueueRev),
      lastSyncAt: typeof metaRaw.lastSyncAt === 'string' ? metaRaw.lastSyncAt : null,
      lastError: typeof metaRaw.lastError === 'string' ? metaRaw.lastError : null,
    };

    return { records, queue, settings, meta };
  } catch {
    return createDefaultState();
  }
}

export function saveState(state: AppState): void {
  if (!storageAvailable()) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage can be full or blocked (private mode); the app keeps working in memory.
  }
}

// ---------------------------------------------------------------------------
// Sync queue
// ---------------------------------------------------------------------------

export function enqueueUpsert(state: AppState, record: Registration): AppState {
  const rev = state.meta.rev + 1;
  const queue = state.queue.filter((op) => op.id !== record.id);
  queue.push({ id: record.id, type: 'upsert', record, rev });
  return { ...state, queue, meta: { ...state.meta, rev } };
}

export function enqueueDelete(state: AppState, id: string): AppState {
  const rev = state.meta.rev + 1;
  const queue = state.queue.filter((op) => op.id !== id);
  queue.push({ id, type: 'delete', rev });
  return { ...state, queue, meta: { ...state.meta, rev } };
}

/** Remove locally expired records and queue a remote delete for each one. */
export function purgeExpiredLocally(
  state: AppState,
  today: ISODate,
): { state: AppState; removed: Registration[] } {
  const expired: Registration[] = [];
  const kept: Registration[] = [];
  for (const record of state.records) {
    if (evaluateRegistration(record, today).isExpired) expired.push(record);
    else kept.push(record);
  }
  if (expired.length === 0) return { state, removed: [] };

  let next: AppState = { ...state, records: kept };
  for (const record of expired) next = enqueueDelete(next, record.id);
  return { state: next, removed: expired };
}

/** Apply new settings; changing RTH/ORG days recalculates existing RTH/ORG expirations. */
export function applySettings(state: AppState, nextSettings: Settings): AppState {
  const days = normalizeRthDays(nextSettings.rthOrgTradingDays);
  const settings: Settings = {
    ...nextSettings,
    timezone: isValidTimeZone(nextSettings.timezone) ? nextSettings.timezone : DEFAULT_TIMEZONE,
    rthOrgTradingDays: days,
    sheetUrl: nextSettings.sheetUrl.trim(),
    syncToken: nextSettings.syncToken.trim(),
  };

  let next: AppState = { ...state, settings };

  if (state.settings.rthOrgTradingDays !== days) {
    const timestamp = new Date().toISOString();
    const recalculated = state.records.map((record) => {
      if (record.kind !== 'RTH/ORG') return record;
      const expiration = singleExpirationFor('RTH/ORG', record.registered_date, days);
      if (expiration === record.ndog_expiration) return record;
      return { ...record, ndog_expiration: expiration, updated_at: timestamp };
    });
    next = { ...next, records: recalculated };
    recalculated.forEach((record, index) => {
      if (record !== state.records[index]) next = enqueueUpsert(next, record);
    });
  }

  return next;
}

/**
 * Merge the remote sheet snapshot into local state.
 * - Local pending operations win until they are pushed.
 * - Newer updated_at wins for the same id.
 * - Logical duplicates (kind + registered_date) keep the local owner and
 *   queue the duplicate remote id for deletion.
 * - With auto-delete enabled, expired remote rows are queued for deletion too.
 * - Local records missing from the sheet are queued as upserts so the sheet
 *   remains a mirror of this device.
 */
export function mergeRemoteIntoState(
  state: AppState,
  remoteRaw: unknown[],
  today: ISODate,
): AppState {
  const rthDays = state.settings.rthOrgTradingDays;
  const autoDelete = state.settings.autoDeleteExpired;

  let records = [...state.records];
  let queue = [...state.queue];
  let rev = state.meta.rev;

  const hasOp = (id: string, type: QueueOp['type']): boolean =>
    queue.some((op) => op.id === id && op.type === type);

  const upsertOp = (record: Registration): void => {
    rev += 1;
    queue = queue.filter((op) => op.id !== record.id);
    queue.push({ id: record.id, type: 'upsert', record, rev });
  };

  const deleteOp = (id: string): void => {
    rev += 1;
    queue = queue.filter((op) => op.id !== id);
    queue.push({ id, type: 'delete', rev });
  };

  const removeLocal = (id: string): void => {
    records = records.filter((record) => record.id !== id);
  };

  const remoteRecords: Registration[] = [];
  const seenRemoteIds = new Set<string>();
  for (const raw of remoteRaw) {
    const record = sanitizeRecord(raw, rthDays);
    if (!record || seenRemoteIds.has(record.id)) continue;
    seenRemoteIds.add(record.id);
    remoteRecords.push(record);
  }

  for (const remote of remoteRecords) {
    // A local delete is already queued for this id.
    if (hasOp(remote.id, 'delete')) continue;

    // Auto-delete expired rows that only exist in the sheet.
    if (autoDelete && evaluateRegistration(remote, today).isExpired) {
      deleteOp(remote.id);
      removeLocal(remote.id);
      continue;
    }

    const local = records.find((record) => record.id === remote.id);
    if (local) {
      // Local edits that have not been pushed yet always win.
      if (hasOp(remote.id, 'upsert')) continue;

      const localTime = local.updated_at || '';
      const remoteTime = remote.updated_at || '';
      if (remoteTime > localTime) {
        const key = logicalKey(remote.kind, remote.registered_date);
        const collides = records.some(
          (record) => record.id !== local.id && logicalKey(record.kind, record.registered_date) === key,
        );
        if (collides) {
          deleteOp(remote.id);
        } else {
          records = records.map((record) => (record.id === local.id ? remote : record));
        }
      } else if (localTime > remoteTime) {
        upsertOp(local);
      }
      continue;
    }

    // A different local record already owns this (kind, registered_date) key.
    const key = logicalKey(remote.kind, remote.registered_date);
    const owner = records.find((record) => logicalKey(record.kind, record.registered_date) === key);
    if (owner) {
      deleteOp(remote.id);
    } else {
      records = [...records, remote];
    }
  }

  // Safety net: purge any expired local records when auto-delete is on.
  if (autoDelete) {
    for (const local of [...records]) {
      if (!evaluateRegistration(local, today).isExpired) continue;
      if (!hasOp(local.id, 'delete')) deleteOp(local.id);
      removeLocal(local.id);
    }
  }

  // Keep the sheet as a mirror: re-queue local records missing from the sheet.
  const remoteIds = new Set(remoteRecords.map((record) => record.id));
  for (const local of records) {
    if (remoteIds.has(local.id)) continue;
    if (hasOp(local.id, 'delete')) continue;
    if (hasOp(local.id, 'upsert')) continue;
    upsertOp(local);
  }

  return {
    ...state,
    records,
    queue,
    meta: { ...state.meta, rev },
  };
}
