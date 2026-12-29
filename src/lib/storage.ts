import { DEFAULT_TIMEZONE } from './dates';
import type { ISODate } from './dates';
import {
  DEFAULT_SETTINGS,
  evaluateRegistration,
  logicalKey,
  sanitizeRecord,
} from './expiry';
import type { Registration, Settings } from './expiry';

export type UpsertOp = { id: string; type: 'upsert'; record: Registration; rev: number };
export type DeleteOp = { id: string; type: 'delete'; rev: number };
export type QueueOp = UpsertOp | DeleteOp;
export interface DeletionTombstone { id: string; deleted_at: string; }

export interface SyncMeta {
  rev: number;
  remoteRevision: number;
  queueReviewRequired: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface AppState {
  records: Registration[];
  queue: QueueOp[];
  legacyQueue: QueueOp[];
  settings: Settings;
  meta: SyncMeta;
}

const STORAGE_KEY = 'expiry-pwa:v1';
const CORRUPT_BACKUP_KEY = 'expiry-pwa:v1.corrupt-backup';
const RECOVERY_CONNECTION_KEY = 'expiry-pwa:recovery-connection';
let corruptStoragePreserved = false;

export interface RecoveryConnection { sheetUrl: string; syncToken: string; }

/** Connection details are kept separately so a malformed main state can still attempt cloud recovery. */
export function loadRecoveryConnection(): RecoveryConnection | null {
  if (!storageAvailable()) return null;
  try {
    const raw = localStorage.getItem(RECOVERY_CONNECTION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoveryConnection>;
    const savedUrl = typeof parsed.sheetUrl === 'string' ? parsed.sheetUrl.trim() : '';
    if (!savedUrl.startsWith('https://') && !savedUrl.startsWith('http://')) return null;
    return { sheetUrl: savedUrl, syncToken: typeof parsed.syncToken === 'string' ? parsed.syncToken : '' };
  } catch { return null; }
}

/** True when malformed original data is preserved and normal writes are blocked. */
export function hasCorruptStorageBackup(): boolean {
  return corruptStoragePreserved;
}

/** Call only after the user explicitly chooses a full Replace import. The backup remains. */
export function allowExplicitCorruptStorageReplacement(): void {
  corruptStoragePreserved = false;
}

/** Commit a cloud-recovered state only after a successful remote read; keep the corrupt backup untouched. */
export function saveRecoveredState(state: AppState): boolean {
  if (!corruptStoragePreserved) return saveState(state);
  corruptStoragePreserved = false;
  const saved = saveState(state);
  if (!saved) corruptStoragePreserved = true;
  return saved;
}

export function createDefaultState(): AppState {
  return {
    records: [],
    queue: [],
    legacyQueue: [],
    settings: { ...DEFAULT_SETTINGS },
    meta: { rev: 0, remoteRevision: 0, queueReviewRequired: false, lastSyncAt: null, lastError: null },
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
  let originalRaw: string | null = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    originalRaw = raw;
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw) as Partial<AppState> | null;
    if (!parsed || typeof parsed !== 'object') throw new Error('Stored state is not a valid object.');

    const settingsRaw = (parsed.settings ?? {}) as Partial<Settings>;
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      timezone: DEFAULT_TIMEZONE,
      rthOrgTradingDays: 5,
      ndogTradingDays: 5,
      pfvgTradingDays: 3,
      nwogWeeks: [5, 7, 8],
      autoRegisterLookbackDays: 14,
      nyGapCutoff: '18:00',
      nySessionCutoff: '09:30',
      autoRegisterDue: Boolean(settingsRaw.autoRegisterDue ?? DEFAULT_SETTINGS.autoRegisterDue),
      autoDeleteExpired: Boolean(settingsRaw.autoDeleteExpired ?? DEFAULT_SETTINGS.autoDeleteExpired),
      sheetUrl: typeof settingsRaw.sheetUrl === 'string' ? settingsRaw.sheetUrl.trim() : '',
      syncToken: typeof settingsRaw.syncToken === 'string' ? settingsRaw.syncToken.trim() : '',
    };

    const records: Registration[] = [];
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    if (Array.isArray(parsed.records)) {
      for (const rawRecord of parsed.records) {
        const record = sanitizeRecord(rawRecord);
        if (!record) continue;
        const key = logicalKey(record.kind, record.registered_date);
        if (seenIds.has(record.id) || seenKeys.has(key)) continue;
        seenIds.add(record.id);
        seenKeys.add(key);
        records.push(record);
      }
    }

    // Existing persisted operations are quarantined once as legacy work.
    // After migration, only the explicit legacyQueue remains quarantined;
    // the regular queue is reserved for new, independently syncable changes.
    const parseQueue = (rawItems: unknown[]): QueueOp[] => {
      const byId = new Map<string, QueueOp>();
      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const candidate = item as Record<string, unknown>;
        const id = typeof candidate.id === 'string' ? candidate.id : '';
        const rev = typeof candidate.rev === 'number' && Number.isFinite(candidate.rev)
          ? Math.trunc(candidate.rev) : 0;
        if (!id || rev <= 0) continue;
        if (candidate.type === 'upsert') {
          const record = sanitizeRecord(candidate.record);
          if (!record || record.id !== id) continue;
          const existing = byId.get(id);
          if (!existing || rev > existing.rev) byId.set(id, { id, type: 'upsert', record, rev });
        } else if (candidate.type === 'delete') {
          const existing = byId.get(id);
          if (!existing || rev > existing.rev) byId.set(id, { id, type: 'delete', rev });
        }
      }
      return Array.from(byId.values()).sort((a, b) => a.rev - b.rev);
    };
    const alreadyMigrated = Array.isArray((parsed as Record<string, unknown>).legacyQueue);
    const queue = alreadyMigrated
      ? parseQueue(Array.isArray(parsed.queue) ? parsed.queue : [])
      : [];
    const legacyQueue = alreadyMigrated
      ? parseQueue(Array.isArray((parsed as Record<string, unknown>).legacyQueue)
        ? (parsed as Record<string, unknown>).legacyQueue as unknown[] : [])
      : parseQueue(Array.isArray(parsed.queue) ? parsed.queue : []);
    const maxQueueRev = [...queue, ...legacyQueue].reduce((max, op) => Math.max(max, op.rev), 0);

    const metaRaw = (parsed.meta ?? {}) as Partial<SyncMeta>;
    const metaRev = typeof metaRaw.rev === 'number' && Number.isFinite(metaRaw.rev) ? Math.trunc(metaRaw.rev) : 0;
    const remoteRevision = typeof metaRaw.remoteRevision === 'number' && Number.isFinite(metaRaw.remoteRevision) ? Math.max(0, Math.trunc(metaRaw.remoteRevision)) : 0;
    const meta: SyncMeta = {
      rev: Math.max(metaRev, maxQueueRev),
      remoteRevision,
      // Legacy work is quarantined separately and never blocks new operations.
      queueReviewRequired: false,
      lastSyncAt: typeof metaRaw.lastSyncAt === 'string' ? metaRaw.lastSyncAt : null,
      lastError: typeof metaRaw.lastError === 'string' ? metaRaw.lastError : null,
    };

    return { records, queue, legacyQueue, settings, meta };
  } catch {
    if (originalRaw !== null) {
      corruptStoragePreserved = true;
      try { localStorage.setItem(CORRUPT_BACKUP_KEY, originalRaw); } catch { /* Keep original key untouched even if backup storage is full. */ }
    }
    return createDefaultState();
  }
}

export function saveState(state: AppState): boolean {
  if (!storageAvailable() || corruptStoragePreserved) return false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    try {
      localStorage.setItem(RECOVERY_CONNECTION_KEY, JSON.stringify({
        sheetUrl: state.settings.sheetUrl.trim(),
        syncToken: state.settings.syncToken.trim(),
      }));
    } catch { /* Main state is saved; retain the previous recovery connection if quota is tight. */ }
    return true;
  } catch {
    return false;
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
    if (evaluateRegistration(record, today, DEFAULT_SETTINGS).isExpired) expired.push(record);
    else kept.push(record);
  }
  if (expired.length === 0) return { state, removed: [] };

  let next: AppState = { ...state, records: kept };
  for (const record of expired) next = enqueueDelete(next, record.id);
  return { state: next, removed: expired };
}

/**
 * Apply new settings. When any coefficient changes, existing records of the
 * affected kind(s) are recalculated and queued for upsert.
 */
export function applySettings(state: AppState, nextSettings: Settings): AppState {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    timezone: DEFAULT_TIMEZONE,
    rthOrgTradingDays: 5,
    ndogTradingDays: 5,
    pfvgTradingDays: 3,
    nwogWeeks: [5, 7, 8],
    autoRegisterLookbackDays: 14,
    nyGapCutoff: '18:00',
    nySessionCutoff: '09:30',
    autoRegisterDue: Boolean(nextSettings.autoRegisterDue),
    autoDeleteExpired: Boolean(nextSettings.autoDeleteExpired),
    sheetUrl: nextSettings.sheetUrl.trim(),
    syncToken: nextSettings.syncToken.trim(),
  };

  return { ...state, settings };
}

/**
 * Reconcile a paused queue against a full cloud snapshot without sending writes.
 * Only operations already reflected by the server (or superseded by a newer
 * server tombstone) are removed. Unresolved operations remain paused.
 */
export function reconcilePausedQueueWithSnapshot(
  state: AppState,
  remoteRaw: unknown[],
  tombstones: DeletionTombstone[],
  remoteRevision: number,
): AppState {
  const remoteRecords: Registration[] = [];
  const remoteById = new Map<string, Registration>();
  const remoteLogicalKeys = new Set<string>();
  for (const raw of remoteRaw) {
    const record = sanitizeRecord(raw);
    if (!record || remoteById.has(record.id)) continue;
    remoteById.set(record.id, record);
    remoteLogicalKeys.add(logicalKey(record.kind, record.registered_date));
    remoteRecords.push(record);
  }

  const tombstonesById = new Map<string, number>();
  for (const item of tombstones) {
    const deletedAt = Date.parse(item.deleted_at || '');
    if (item.id && Number.isFinite(deletedAt)) {
      tombstonesById.set(item.id, Math.max(tombstonesById.get(item.id) ?? 0, deletedAt));
    }
  }

  const queue = state.legacyQueue.filter((op) => {
    const remote = remoteById.get(op.id);
    const deletedAt = tombstonesById.get(op.id);
    if (op.type === 'delete') {
      // A delete is complete only when the row is absent and the server has
      // an explicit tombstone for that exact ID.
      return remote !== undefined || deletedAt === undefined;
    }
    const localTime = Date.parse(op.record.updated_at || '');
    if (remote) {
      const remoteTime = Date.parse(remote.updated_at || '');
      return !(Number.isFinite(localTime) && Number.isFinite(remoteTime) && remoteTime >= localTime);
    }
    // A newer server tombstone supersedes a stale pending upsert.
    if (deletedAt !== undefined && Number.isFinite(localTime) && localTime <= deletedAt) return false;
    return true;
  });

  const records: Registration[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();

  // Preserve local records unless a newer/equal server tombstone proves they
  // were deleted. When the same ID exists remotely, keep the newer version.
  for (const local of state.records) {
    const deletedAt = tombstonesById.get(local.id);
    const localTime = Date.parse(local.updated_at || '');
    if (deletedAt !== undefined && Number.isFinite(localTime) && localTime <= deletedAt) continue;

    const remote = remoteById.get(local.id);
    const remoteTime = remote ? Date.parse(remote.updated_at || '') : Number.NaN;
    const chosen = remote && Number.isFinite(remoteTime) &&
      (!Number.isFinite(localTime) || remoteTime >= localTime) ? remote : local;
    const key = logicalKey(chosen.kind, chosen.registered_date);
    if (seenIds.has(chosen.id) || seenKeys.has(key)) continue;
    seenIds.add(chosen.id);
    seenKeys.add(key);
    records.push(chosen);
  }

  // Add cloud rows that do not conflict with a local ID or logical key.
  for (const remote of remoteRecords) {
    if (seenIds.has(remote.id)) continue;
    const deletedAt = tombstonesById.get(remote.id);
    const remoteTime = Date.parse(remote.updated_at || '');
    if (deletedAt !== undefined && (!Number.isFinite(remoteTime) || remoteTime <= deletedAt)) continue;
    const key = logicalKey(remote.kind, remote.registered_date);
    if (seenKeys.has(key)) continue;
    seenIds.add(remote.id);
    seenKeys.add(key);
    records.push(remote);
  }

  let rev = state.meta.rev;
  const reconciledQueue = [...queue];
  // Local-only records are retained and scheduled for upload, but remain
  // paused for review. This function never creates delete operations.
  for (const record of records) {
    if (
      remoteById.has(record.id) ||
      remoteLogicalKeys.has(logicalKey(record.kind, record.registered_date)) ||
      reconciledQueue.some((op) => op.id === record.id)
    ) continue;
    rev += 1;
    reconciledQueue.push({ id: record.id, type: 'upsert', record, rev });
  }

  reconciledQueue.sort((left, right) => left.rev - right.rev);
  return {
    ...state,
    records,
    legacyQueue: reconciledQueue,
    meta: {
      ...state.meta,
      rev,
      remoteRevision: Math.max(0, Math.trunc(remoteRevision)),
      queueReviewRequired: reconciledQueue.length > 0,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
    },
  };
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
  tombstones: DeletionTombstone[] = [],
  isSnapshot = true,
): AppState {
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

  // Server deletion tombstones prevent stale offline devices from resurrecting records.
  for (const tombstone of tombstones) {
    const deletedAt = Date.parse(tombstone.deleted_at || '');
    if (!tombstone.id || !Number.isFinite(deletedAt)) continue;
    const local = records.find((record) => record.id === tombstone.id);
    const pending = queue.find((op) => op.id === tombstone.id);
    const candidateTime = local ? Date.parse(local.updated_at || '') :
      pending?.type === 'upsert' ? Date.parse(pending.record.updated_at || '') : Number.NaN;
    if (!Number.isFinite(candidateTime) || candidateTime <= deletedAt) {
      removeLocal(tombstone.id);
      queue = queue.filter((op) => op.id !== tombstone.id);
    } else if (local) {
      // A genuinely newer edit is allowed to recreate the record and supersedes any queued delete.
      upsertOp(local);
    }
  }

  const remoteRecords: Registration[] = [];
  const seenRemoteIds = new Set<string>();
  for (const raw of remoteRaw) {
    const record = sanitizeRecord(raw);
    if (!record || seenRemoteIds.has(record.id)) continue;
    seenRemoteIds.add(record.id);
    remoteRecords.push(record);
  }

  for (const remote of remoteRecords) {
    const remoteTombstone = tombstones.find((item) => item.id === remote.id);
    if (remoteTombstone) {
      const remoteTime = Date.parse(remote.updated_at || '');
      const deletedAt = Date.parse(remoteTombstone.deleted_at || '');
      // Missing/invalid timestamps are never sufficient evidence to resurrect a deleted id.
      if (!Number.isFinite(remoteTime) || !Number.isFinite(deletedAt) || remoteTime <= deletedAt) continue;
    }
    // A local delete is already queued for this id.
    if (hasOp(remote.id, 'delete')) continue;

    // Auto-delete expired rows that only exist in the sheet.
    if (autoDelete && evaluateRegistration(remote, today, DEFAULT_SETTINGS).isExpired) {
      deleteOp(remote.id);
      removeLocal(remote.id);
      continue;
    }

    const local = records.find((record) => record.id === remote.id);
    if (local) {
      const pendingUpsert = queue.find((op) => op.id === remote.id && op.type === 'upsert');
      const localTime = pendingUpsert?.type === 'upsert'
        ? Date.parse(pendingUpsert.record.updated_at || '')
        : Date.parse(local.updated_at || '');
      const remoteTime = Date.parse(remote.updated_at || '');
      // If the server already has an equal/newer version, the pending local
      // upsert is resolved by the remote state and must not be retried forever.
      if (pendingUpsert && Number.isFinite(localTime) && Number.isFinite(remoteTime) && remoteTime >= localTime) {
        queue = queue.filter((op) => op.id !== remote.id);
        records = records.map((record) => record.id === remote.id ? remote : record);
        continue;
      }
      if (pendingUpsert) continue;

      if (Number.isFinite(remoteTime) && (!Number.isFinite(localTime) || remoteTime >= localTime)) {
        const key = logicalKey(remote.kind, remote.registered_date);
        const collides = records.some(
          (record) => record.id !== local.id && logicalKey(record.kind, record.registered_date) === key,
        );
        if (collides) {
          deleteOp(remote.id);
        } else {
          records = records.map((record) => (record.id === local.id ? remote : record));
        }
      } else if (Number.isFinite(localTime) && (!Number.isFinite(remoteTime) || localTime > remoteTime)) {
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
      if (!evaluateRegistration(local, today, DEFAULT_SETTINGS).isExpired) continue;
      if (!hasOp(local.id, 'delete')) deleteOp(local.id);
      removeLocal(local.id);
    }
  }

  // Keep the sheet as a mirror: re-queue local records missing from the sheet.
  const remoteIds = new Set(remoteRecords.map((record) => record.id));
  if (isSnapshot) for (const local of records) {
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
