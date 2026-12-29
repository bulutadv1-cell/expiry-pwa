import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { AddRegistration } from './components/AddRegistration';
import {
  CloseIcon,
  DownloadIcon,
  LogoMark,
  SettingsIcon,
  SyncIcon,
} from './components/Icons';
import { RadarChart } from './components/RadarChart';
import { RegistrationCard } from './components/RegistrationCard';
import { SettingsModal } from './components/SettingsModal';
import {
  formatDateTimeInTimeZone,
  longDate,
  shortDateWithYear,
  todayISOInTimeZone,
} from './lib/dates';
import type { ISODate } from './lib/dates';
import {
  collectKinds,
  countByStatus,
  createRegistrationWithSettings,
  DEFAULT_LIST_CONTROLS,
  evaluateRegistration,
  filterAndSortViews,
  logicalKey,
  validateRegistrationInput,
  sanitizeRecord,
} from './lib/expiry';
import type { Kind, ListControls, Registration, Settings, StatusFilter } from './lib/expiry';
import { applyRemote, listRemote, listRemoteChanges } from './lib/sheets';
import {
  allowExplicitCorruptStorageReplacement,
  applySettings,
  createDefaultState,
  enqueueDelete,
  enqueueUpsert,
  hasCorruptStorageBackup,
  loadRecoveryConnection,
  loadState,
  mergeRemoteIntoState,
  purgeExpiredLocally,
  reconcilePausedQueueWithSnapshot,
  saveState,
  saveRecoveredState,
} from './lib/storage';
import { runAutoRegister, type AutoRegisterResult } from './lib/autoRegister';
import type { AppState } from './lib/storage';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function pl(count: number, noun: string): string {
  return `${noun}${count === 1 ? '' : 's'}`;
}

/** Load persisted state and apply auto-delete expired once, on open, if enabled. */
function loadInitialState(): { state: AppState; initialPurgeCount: number } {
  const loaded = loadState();
  // Any queue that survives a page restart must be reviewed before it can be replayed.
  // Persist the pause before startup effects or automatic expiry cleanup can run.
  if (loaded.queue.length > 0 && !loaded.meta.queueReviewRequired) {
    loaded.meta = { ...loaded.meta, queueReviewRequired: true };
    saveState(loaded);
  }
  const queueNeedsReview = loaded.meta.queueReviewRequired || loaded.queue.length > 0;
  if (!loaded.settings.autoDeleteExpired || queueNeedsReview) return { state: loaded, initialPurgeCount: 0 };
  const t = todayISOInTimeZone('America/New_York');
  const purged = purgeExpiredLocally(loaded, t);
  if (purged.removed.length === 0) return { state: loaded, initialPurgeCount: 0 };
  saveState(purged.state);
  return { state: purged.state, initialPurgeCount: purged.removed.length };
}

interface StatTileProps {
  label: string;
  value: number;
  hint: string;
  alert?: boolean;
  muted?: boolean;
}

function StatTile({ label, value, hint, alert = false, muted = false }: StatTileProps) {
  return (
    <div className={`stat${alert ? ' stat--alert' : ''}${muted ? ' stat--muted' : ''}`}>
      <div className="stat__label">
        <span className="stat__dot" aria-hidden="true" />
        {label}
      </div>
      <div className="stat__value">{value}</div>
      <div className="stat__hint">{hint}</div>
    </div>
  );
}

export default function App() {
  const initialLoad = useMemo(() => loadInitialState(), []);
  const [state, setState] = useState<AppState>(initialLoad.state);
  const stateRef = useRef(state);
  const initialPurgeDoneRef = useRef(initialLoad.initialPurgeCount > 0);
  const recoveryAttemptedRef = useRef(false);

  const [today, setToday] = useState<ISODate>(() => todayISOInTimeZone('America/New_York'));
  const todayRef = useRef(today);

  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const rerunRef = useRef(false);
  const rerunPullRef = useRef(false);
  const rerunAnnounceRef = useRef(false);

  const [listControls, setListControls] = useState<ListControls>(DEFAULT_LIST_CONTROLS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [queueReviewExpanded, setQueueReviewExpanded] = useState(true);
  const [queueExportedForReview, setQueueExportedForReview] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(
    null,
  );
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (hasCorruptStorageBackup()) {
      setNotice({ tone: 'error', text: 'Local data is malformed. The original data has been preserved in a recovery backup and automatic writes are blocked. Use a full Replace import only after reviewing your backup.' });
    }
  }, []);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const updateState = useCallback((updater: (prev: AppState) => AppState) => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    if (!saveState(next)) setNotice({ tone: 'error', text: 'Local storage write failed. Your latest changes are NOT saved on this device. Check browser storage and permissions.' });
  }, []);

  const refreshToday = useCallback((): ISODate => {
    const nextToday = todayISOInTimeZone('America/New_York');
    if (nextToday !== todayRef.current) {
      todayRef.current = nextToday;
      setToday(nextToday);
    }
    return nextToday;
  }, []);

  // -------------------------------------------------------------------------
  // Sync queue: push pending ops, pull remote, merge. No polling / no timers.
  // -------------------------------------------------------------------------

  const flushQueue = useCallback(async (): Promise<void> => {
    const current = stateRef.current;
    const url = current.settings.sheetUrl.trim();
    if (!url || current.queue.length === 0 || current.meta.queueReviewRequired) return;
    if (!navigator.onLine) {
      throw new Error('You are offline. Pending changes will sync when the connection returns.');
    }

    const snapshot = current.queue.slice();
    const upserts: Registration[] = [];
    const deletes: string[] = [];
    for (const op of snapshot) {
      if (op.type === 'upsert') upserts.push(op.record);
      else deletes.push(op.id);
    }

    await applyRemote(url, current.settings.syncToken, upserts, deletes);

    updateState((prev) => ({
      ...prev,
      queue: prev.queue.filter((op) => {
        const sent = snapshot.find((item) => item.id === op.id);
        return !sent || sent.rev !== op.rev;
      }),
      meta: { ...prev.meta, lastError: null },
    }));
  }, [updateState]);

  const performSyncRef = useRef<(pull: boolean, announce?: boolean) => Promise<void>>(async () => {});

  const performSync = useCallback(async (pull: boolean, announce = false): Promise<void> => {
    if (!stateRef.current.settings.sheetUrl.trim()) return;
    const current = stateRef.current;
    const queueNeedsReview = current.meta.queueReviewRequired
      || ((current.meta.remoteRevision || 0) <= 0 && current.queue.length > 0);
    // Safe Mode is a hard stop: do not push, pull, or merge cloud changes.
    if (queueNeedsReview) {
      if (announce) setNotice({ tone: 'info', text: 'Sync is locked while pending operations await review. Export the queue first; no cloud data has been merged or changed.' });
      return;
    }
    if (syncingRef.current) {
      rerunRef.current = true;
      rerunPullRef.current = rerunPullRef.current || pull;
      rerunAnnounceRef.current = rerunAnnounceRef.current || announce;
      return;
    }
    if (!navigator.onLine) return;

    syncingRef.current = true;
    setSyncing(true);
    try {
      const t = refreshToday();

      // Never mutate records automatically while legacy queued operations await review.
      const queueNeedsReview = stateRef.current.meta.queueReviewRequired
        || ((stateRef.current.meta.remoteRevision || 0) <= 0 && stateRef.current.queue.length > 0);

      // Local auto-delete happens before pushing, so deletes go out in this pass.
      if (!queueNeedsReview && stateRef.current.settings.autoDeleteExpired) {
        const purged = purgeExpiredLocally(stateRef.current, t);
        if (purged.removed.length > 0) updateState(() => purged.state);
      }

      const needsLegacyQueueReview = pull && (stateRef.current.meta.remoteRevision || 0) <= 0 && stateRef.current.queue.length > 0;
      if (!needsLegacyQueueReview) await flushQueue();

      if (pull) {
        const url = stateRef.current.settings.sheetUrl.trim();
        const token = stateRef.current.settings.syncToken;
        const cursor = stateRef.current.meta.remoteRevision || 0;
        const pulledToday = refreshToday();
        if (cursor <= 0) {
          // One-time bootstrap for a new device: obtain a full snapshot and its revision.
          const snapshot = await listRemote(url, token);
          updateState((prev) => {
            const merged = mergeRemoteIntoState(prev, snapshot.records, pulledToday, snapshot.tombstones, true);
            return { ...merged, meta: { ...merged.meta, remoteRevision: snapshot.revision, queueReviewRequired: prev.queue.length > 0 || prev.meta.queueReviewRequired } };
          });
        } else {
          // Normal operation: fetch only events newer than this device's cursor.
          const delta = await listRemoteChanges(url, token, cursor);
          const latestById = new Map<string, (typeof delta.changes)[number]>();
          for (const change of delta.changes) latestById.set(change.id, change);
          const latest = [...latestById.values()];
          const changedRecords = latest.filter((change) => change.type === 'upsert' && change.record).map((change) => change.record);
          const changedTombstones = latest.filter((change) => change.type === 'delete').map((change) => ({ id: change.id, deleted_at: change.changed_at }));
          updateState((prev) => {
            const merged = mergeRemoteIntoState(prev, changedRecords, pulledToday, changedTombstones, false);
            return { ...merged, meta: { ...merged.meta, remoteRevision: delta.revision } };
          });
        }
        // Legacy offline operations are held until the user explicitly reviews and approves them.
        if (stateRef.current.meta.queueReviewRequired) {
          setNotice({ tone: 'info', text: `Cloud snapshot loaded. ${stateRef.current.queue.length} older pending operations were preserved and paused to prevent overwriting newer cloud data. Review the records before using Sync now.` });
        } else {
          await flushQueue();
        }
      }

      updateState((prev) => ({
        ...prev,
        meta: { ...prev.meta, lastSyncAt: new Date().toISOString(), lastError: null },
      }));
      if (announce) {
        setNotice({ tone: 'success', text: 'Synced with Google Sheets.' });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateState((prev) => ({
        ...prev,
        meta: {
          ...prev.meta,
          lastError: message,
          // A failed push must not be retried automatically on a later startup.
          queueReviewRequired: prev.queue.length > 0 ? true : prev.meta.queueReviewRequired,
        },
      }));
      if (announce) {
        setNotice({ tone: 'error', text: `Sync failed: ${message}` });
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      if (rerunRef.current) {
        rerunRef.current = false;
        const shouldPull = rerunPullRef.current;
        const shouldAnnounce = rerunAnnounceRef.current;
        rerunPullRef.current = false;
        rerunAnnounceRef.current = false;
        void performSyncRef.current(shouldPull, shouldAnnounce);
      }
    }
  }, [flushQueue, refreshToday, updateState]);

  useEffect(() => {
    performSyncRef.current = performSync;
  }, [performSync]);

  const applyAutoDeleteLocal = useCallback((): number => {
    const current = stateRef.current;
    const queueNeedsReview = current.meta.queueReviewRequired
      || ((current.meta.remoteRevision || 0) <= 0 && current.queue.length > 0);
    if (!current.settings.autoDeleteExpired || queueNeedsReview) return 0;
    const t = refreshToday();
    const purged = purgeExpiredLocally(current, t);
    if (purged.removed.length === 0) return 0;
    updateState(() => purged.state);
    return purged.removed.length;
  }, [refreshToday, updateState]);

  // Unified startup / reconnect / visibility trigger:
  //   1. refresh today
  //   2. auto-register (backfill) — if enabled
  //   3. auto-delete expired — if enabled
  //   4. sync with sheet — if configured and online
  const handleStartupTriggers = useCallback(async (announce = false): Promise<void> => {
    // Do not mutate or sync the empty fallback state while corrupt local data is awaiting recovery.
    if (hasCorruptStorageBackup()) return;
    refreshToday();

    // Safe Mode blocks every automatic mutation and every cloud pull/merge.
    const queueNeedsReview = stateRef.current.meta.queueReviewRequired
      || ((stateRef.current.meta.remoteRevision || 0) <= 0 && stateRef.current.queue.length > 0);
    if (queueNeedsReview) return;

    // A trigger arriving during an in-flight sync must not mutate the queue
    // or records. Ask the sync coordinator to coalesce the trigger instead.
    if (syncingRef.current) return;

    // 2. Auto-register first (backfill), before expired purge.
    if (!queueNeedsReview && stateRef.current.settings.autoRegisterDue) {
      const result: AutoRegisterResult = runAutoRegister(
        stateRef.current,
        stateRef.current.settings,
      );
      if (result.created.length > 0) {
        updateState(() => result.state);
      }
    }

    // 3. Auto-delete expired locally.
    // On the very first mount, loadInitialState() already purged — just show the
    // toast for that initial count and skip a redundant second purge.
    if (initialPurgeDoneRef.current) {
      initialPurgeDoneRef.current = false;
      const count = initialLoad.initialPurgeCount;
      if (count > 0 && !announce) {
        setNotice({
          tone: 'success',
          text: `Removed ${count} expired ${pl(count, 'registration')}.`,
        });
      }
    } else {
      // Subsequent triggers (visibility, online): silently purge any newly
      // expired records without showing a toast every time.
      applyAutoDeleteLocal();
    }

    // 4. Sync with sheet if configured and online.
    if (stateRef.current.settings.sheetUrl.trim() && navigator.onLine) {
      void performSyncRef.current(true, announce);
    }
  }, [refreshToday, applyAutoDeleteLocal, updateState, initialLoad.initialPurgeCount]);

  // If the main LocalStorage document is malformed, try a read-only cloud recovery
  // using the separately persisted connection. The corrupt bytes remain in the backup.
  useEffect(() => {
    if (!hasCorruptStorageBackup() || recoveryAttemptedRef.current) return;
    recoveryAttemptedRef.current = true;
    let cancelled = false;
    const connection = loadRecoveryConnection();
    if (!connection) {
      setNotice({ tone: 'error', text: 'Cloud recovery is unavailable because no separate Apps Script connection was saved. The original data is preserved; use a reviewed Replace import or restore the connection after recovery.' });
      return () => { cancelled = true; };
    }
    void (async () => {
      try {
        const remote = await listRemote(connection.sheetUrl, connection.syncToken);
        const records: Registration[] = [];
        const ids = new Set<string>();
        const keys = new Set<string>();
        for (const raw of remote.records) {
          const record = sanitizeRecord(raw);
          if (!record) continue;
          const key = logicalKey(record.kind, record.registered_date);
          if (ids.has(record.id) || keys.has(key)) continue;
          ids.add(record.id);
          keys.add(key);
          records.push(record);
        }
        if (cancelled) return;
        if (records.length === 0) {
          setNotice({ tone: 'error', text: 'Google Sheets was reached, but it returned no valid registrations. Your corrupt original is still preserved; no local data was replaced.' });
          return;
        }
        const recovered = createDefaultState();
        recovered.records = records;
        recovered.settings.sheetUrl = connection.sheetUrl;
        recovered.settings.syncToken = connection.syncToken;
        recovered.meta.lastSyncAt = new Date().toISOString();
        recovered.meta.remoteRevision = remote.revision;
        if (!saveRecoveredState(recovered)) throw new Error('Recovered records could not be saved to LocalStorage.');
        stateRef.current = recovered;
        setState(recovered);
        setNotice({ tone: 'success', text: `Recovered ${records.length} registrations from Google Sheets. The original corrupt data remains in the recovery backup.` });
        void handleStartupTriggers(false);
      } catch (error) {
        if (cancelled) return;
        setNotice({ tone: 'error', text: `Cloud recovery failed: ${error instanceof Error ? error.message : String(error)}. The original corrupt data remains preserved.` });
      }
    })();
    return () => { cancelled = true; };
  }, [handleStartupTriggers]);

  // On open.
  useEffect(() => {
    void handleStartupTriggers(false);
  }, [handleStartupTriggers]);

  // Event-driven triggers only: reconnect and returning to the app.
  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      void handleStartupTriggers(false);
    };

    const handleOffline = () => setOnline(false);

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      setOnline(navigator.onLine);
      void handleStartupTriggers(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [handleStartupTriggers]);

  // PWA install prompt (browser event, no timers).
  useEffect(() => {
    const handlePrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', handlePrompt);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handlePrompt);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  // -------------------------------------------------------------------------
  // Derived data
  // -------------------------------------------------------------------------

  const views = useMemo(
    () => state.records.map((record) => evaluateRegistration(record, today, state.settings)),
    [state.records, today, state.settings],
  );
  const counts = useMemo(() => countByStatus(views), [views]);

  const availableKinds = useMemo(() => collectKinds(views), [views]);

  const updateControl = useCallback(<K extends keyof ListControls>(key: K, value: ListControls[K]) => {
    setListControls((prev) => ({ ...prev, [key]: value }));
  }, []);

  const resetControls = useCallback(() => setListControls(DEFAULT_LIST_CONTROLS), []);

  const hasActiveFilters = listControls.kindFilter !== 'ALL' ||
    listControls.statusFilter !== 'ALL' ||
    listControls.sortDirection !== DEFAULT_LIST_CONTROLS.sortDirection;

  const visibleViews = useMemo(
    () => filterAndSortViews(views, listControls),
    [views, listControls],
  );

  const sheetUrl = state.settings.sheetUrl.trim();
  const pendingCount = state.queue.length;

  type BadgeTone = 'local' | 'ok' | 'pending' | 'busy' | 'offline' | 'error';
  let badge: { tone: BadgeTone; label: string; detail: string };
  if (!sheetUrl) {
    badge = {
      tone: 'local',
      label: 'LOCAL ONLY',
      detail: pendingCount > 0 ? `${pendingCount} queued` : 'On this device',
    };
  } else if (!online) {
    badge = {
      tone: 'offline',
      label: 'OFFLINE',
      detail: pendingCount > 0 ? `${pendingCount} pending` : 'Waiting for network',
    };
  } else if (syncing) {
    badge = {
      tone: 'busy',
      label: 'SYNCING',
      detail: pendingCount > 0 ? `${pendingCount} pending` : '',
    };
  } else if (state.meta.lastError) {
    badge = {
      tone: 'error',
      label: 'SYNC ERROR',
      detail: pendingCount > 0 ? `${pendingCount} pending` : 'Retry',
    };
  } else if (pendingCount > 0) {
    badge = { tone: 'pending', label: 'PENDING', detail: `${pendingCount} queued` };
  } else {
    badge = {
      tone: 'ok',
      label: 'SYNCED',
      detail: state.meta.lastSyncAt
        ? formatDateTimeInTimeZone(state.meta.lastSyncAt, 'America/New_York')
        : 'Connected',
    };
  }

  // -------------------------------------------------------------------------
  // Local actions
  // -------------------------------------------------------------------------

  const handleAdd = useCallback((kind: Kind, registeredDate: ISODate): string | null => {
    const t = refreshToday();
    const validation = validateRegistrationInput(kind, registeredDate);
    if (validation) return validation;

    const current = stateRef.current;
    if (syncingRef.current) return 'A sync is in progress. Wait until it finishes before changing records.';
    if (current.meta.queueReviewRequired || ((current.meta.remoteRevision || 0) <= 0 && current.queue.length > 0)) {
      return 'Pending operations are under review. Export and review the queue before making more record changes.';
    }
    const key = logicalKey(kind, registeredDate);
    if (current.records.some((record) => logicalKey(record.kind, record.registered_date) === key)) {
      return `${kind} for ${shortDateWithYear(registeredDate)} is already registered.`;
    }

    const record = createRegistrationWithSettings(kind, registeredDate, current.settings);
    if (current.settings.autoDeleteExpired && evaluateRegistration(record, t, current.settings).isExpired) {
      return 'This registration is already expired and auto-delete expired is on.';
    }

    updateState((prev) => enqueueUpsert({ ...prev, records: [record, ...prev.records] }, record));
    setNotice({ tone: 'success', text: `${record.display_name} added.` });
    if (stateRef.current.settings.sheetUrl.trim() && navigator.onLine) {
      void performSyncRef.current(false);
    }
    return null;
  }, [refreshToday, updateState]);

  const handleDelete = useCallback((record: Registration) => {
    const current = stateRef.current;
    if (syncingRef.current) {
      setNotice({ tone: 'info', text: 'A sync is in progress. Wait until it finishes before deleting records.' });
      return;
    }
    if (current.meta.queueReviewRequired || ((current.meta.remoteRevision || 0) <= 0 && current.queue.length > 0)) {
      setNotice({ tone: 'info', text: 'Delete is paused while pending operations are under review.' });
      return;
    }
    updateState((prev) => {
      const without = { ...prev, records: prev.records.filter((item) => item.id !== record.id) };
      return enqueueDelete(without, record.id);
    });
    setNotice({ tone: 'success', text: `${record.display_name} deleted.` });
    if (stateRef.current.settings.sheetUrl.trim() && navigator.onLine) {
      void performSyncRef.current(false);
    }
  }, [updateState]);

  const handleSaveSettings = useCallback((nextSettings: Settings) => {
    if (syncingRef.current) {
      setNotice({ tone: 'info', text: 'A sync is in progress. Wait until it finishes before changing settings.' });
      return;
    }
    updateState((prev) => applySettings(prev, nextSettings));
    const t = refreshToday();
    setSettingsOpen(false);
    setNotice({ tone: 'success', text: 'Settings saved.' });

    const queueNeedsReview = stateRef.current.meta.queueReviewRequired
      || ((stateRef.current.meta.remoteRevision || 0) <= 0 && stateRef.current.queue.length > 0);
    if (!queueNeedsReview && stateRef.current.settings.autoDeleteExpired) {
      const purged = purgeExpiredLocally(stateRef.current, t);
      if (purged.removed.length > 0) {
        updateState(() => purged.state);
        setNotice({
          tone: 'success',
          text: `Settings saved. Removed ${purged.removed.length} expired ${pl(purged.removed.length, 'registration')}.`,
        });
      }
    }

    if (stateRef.current.settings.sheetUrl.trim() && navigator.onLine) {
      void handleStartupTriggers(true);
    }
  }, [refreshToday, updateState, handleStartupTriggers]);

  const handleManualSync = useCallback(() => {
    if (!stateRef.current.settings.sheetUrl.trim()) {
      setSettingsOpen(true);
      setNotice({ tone: 'info', text: 'Connect a Google Sheets Apps Script URL in Settings to enable sync.' });
      return;
    }
    if (!navigator.onLine) {
      setNotice({ tone: 'error', text: 'You are offline. Pending changes will sync when the connection returns.' });
      return;
    }
    const current = stateRef.current;
    if (current.meta.queueReviewRequired || ((current.meta.remoteRevision || 0) <= 0 && current.queue.length > 0)) {
      setSettingsOpen(false);
      setNotice({ tone: 'info', text: 'Sync is locked while older pending operations await review. Export the queue first; no pending operation has been sent.' });
      return;
    }
    void handleStartupTriggers(true);
  }, [handleStartupTriggers]);

  const handleExportQueue = useCallback(() => {
    const current = stateRef.current;
    const payload = JSON.stringify({
      format: 'expiry-pwa-pending-queue',
      version: 1,
      exported_at: new Date().toISOString(),
      queue_review_required: current.meta.queueReviewRequired,
      remote_revision: current.meta.remoteRevision,
      pending_count: current.queue.length,
      operations: current.queue,
    }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `expiry-pending-queue-${todayRef.current}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setQueueExportedForReview(true);
    setNotice({ tone: 'success', text: 'Pending queue backup exported. The queue remains unchanged and paused.' });
  }, []);

  const handleReconcileQueue = useCallback(async () => {
    const current = stateRef.current;
    if (!current.settings.sheetUrl.trim()) {
      setNotice({ tone: 'error', text: 'Connect the Google Sheets Apps Script URL before reconciling.' });
      return;
    }
    if (!queueExportedForReview) {
      setNotice({ tone: 'info', text: 'Export the pending queue JSON first. Reconciliation will not send any queued operation.' });
      return;
    }
    if (!navigator.onLine) {
      setNotice({ tone: 'error', text: 'You are offline. The queue remains unchanged and paused.' });
      return;
    }
    if (syncingRef.current) return;

    syncingRef.current = true;
    setSyncing(true);
    try {
      const snapshot = await listRemote(current.settings.sheetUrl.trim(), current.settings.syncToken);
      if (!Array.isArray(snapshot.records) || !Array.isArray(snapshot.tombstones)) {
        throw new Error('The cloud snapshot was incomplete. No local data or queue was changed.');
      }
      const latest = stateRef.current;
      if (snapshot.records.length === 0 && latest.records.length > 0) {
        throw new Error('Google Sheets returned zero registrations while this device has local records. Reconciliation was cancelled; nothing changed.');
      }
      const reconciled = reconcilePausedQueueWithSnapshot(
        latest,
        snapshot.records,
        snapshot.tombstones,
        snapshot.revision,
      );
      updateState(() => reconciled);
      setQueueExportedForReview(false);
      if (reconciled.queue.length === 0) {
        setNotice({ tone: 'success', text: 'Read-only reconciliation complete. Every pending operation was already reflected in Google Sheets. Nothing was uploaded or deleted.' });
      } else {
        setNotice({ tone: 'info', text: `Read-only reconciliation complete. ${reconciled.queue.length} unresolved operations remain paused. Nothing was uploaded or deleted.` });
      }
    } catch (error) {
      setNotice({ tone: 'error', text: `Reconciliation failed: ${error instanceof Error ? error.message : String(error)}. The existing queue was preserved.` });
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [queueExportedForReview, updateState]);

  const handleExport = useCallback(() => {
    const payload = JSON.stringify({ format: 'expiry-pwa-export', version: 1, exported_at: new Date().toISOString(), records: stateRef.current.records }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `expiry-pwa-${todayRef.current}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice({ tone: 'success', text: 'Export file generated.' });
  }, []);

  const handleImportFile = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const current = stateRef.current;
    if (syncingRef.current) {
      setNotice({ tone: 'info', text: 'A sync is in progress. Wait until it finishes before importing records.' });
      return;
    }
    if (current.meta.queueReviewRequired || ((current.meta.remoteRevision || 0) <= 0 && current.queue.length > 0)) {
      setNotice({ tone: 'info', text: 'Import is paused while pending operations are under review. Export the queue before making record changes.' });
      return;
    }
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (syncingRef.current) throw new Error('A sync started while the file was being read. Import was cancelled without changing records.');
      const rawRecords = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown[] }).records) ? (parsed as { records: unknown[] }).records : null;
      if (!rawRecords) throw new Error('The JSON file must contain a records array.');
      const mode = window.prompt('Import mode: type REPLACE to replace all current records, or MERGE to add records that do not already exist (kind + date).');
      if (!mode) return;
      const selectedMode = mode.trim().toUpperCase();
      if (selectedMode !== 'REPLACE' && selectedMode !== 'MERGE') throw new Error('Import cancelled. Enter REPLACE or MERGE.');
      const imported: Registration[] = [];
      const seenKeys = new Set<string>();
      const seenIds = new Set<string>();
      for (const raw of rawRecords) {
        const sanitized = sanitizeRecord(raw);
        if (!sanitized) continue;
        // Import is an intentional user edit; give it a fresh timestamp so LWW accepts it.
        const record: Registration = { ...sanitized, updated_at: new Date().toISOString() };
        const key = logicalKey(record.kind, record.registered_date);
        if (seenKeys.has(key) || seenIds.has(record.id)) continue;
        seenKeys.add(key); seenIds.add(record.id); imported.push(record);
      }
      if (rawRecords.length > 0 && imported.length === 0) throw new Error('No valid unique registrations were found in the file.');
      if (selectedMode === 'REPLACE') allowExplicitCorruptStorageReplacement();
      let added = 0;
      let skipped = 0;
      updateState(prev => {
        let next = prev;
        let records = selectedMode === 'REPLACE' ? [] as Registration[] : [...prev.records];
        if (selectedMode === 'REPLACE') {
          for (const oldRecord of prev.records) next = enqueueDelete(next, oldRecord.id);
        }
        for (const record of imported) {
          const key = logicalKey(record.kind, record.registered_date);
          if (records.some(item => logicalKey(item.kind, item.registered_date) === key || item.id === record.id)) { skipped += 1; continue; }
          records = [record, ...records];
          next = enqueueUpsert(next, record);
          added += 1;
        }
        return { ...next, records };
      });
      setNotice({ tone: 'success', text: `${selectedMode} import complete: ${added} added, ${skipped} duplicates skipped.` });
      if (stateRef.current.settings.sheetUrl.trim() && navigator.onLine) void performSyncRef.current(false);
    } catch (error) {
      setNotice({ tone: 'error', text: `Import failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }, [updateState]);

  const handleInstall = useCallback(async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }, [installPrompt]);

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar__inner">
          <a
            className="brand"
            href="./"
            aria-label="Expiry home"
            onClick={(event) => {
              event.preventDefault();
              resetControls();
              setNotice(null);
              window.scrollTo(0, 0);
            }}
          >
            <span className="brand__mark" aria-hidden="true">
              <LogoMark />
            </span>
            <span className="brand__text">
              <span className="brand__name">EXPIRY</span>
              <span className="brand__sub">Trading expiration desk</span>
            </span>
          </a>

          <div className="topbar__actions">
            <span className={`sync-badge sync-badge--${badge.tone}`} title={badge.detail} aria-live="polite">
              <span className="sync-badge__dot" aria-hidden="true" />
              <span className="sync-badge__label">{badge.label}</span>
              {badge.detail && <span className="sync-badge__detail">{badge.detail}</span>}
            </span>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleManualSync}
              disabled={syncing}
              title={sheetUrl ? 'Push queued changes and pull the sheet' : 'Connect a Google Sheet in Settings'}
            >
              <SyncIcon width={15} height={15} /> {syncing ? 'Syncing…' : 'Sync now'}
            </button>
            {installPrompt && (
              <button type="button" className="btn btn--ghost" onClick={() => void handleInstall()}>
                <DownloadIcon width={15} height={15} /> Install
              </button>
            )}
            <button type="button" className="btn btn--ghost" onClick={handleExport}>Export</button>
            <button type="button" className="btn btn--ghost" onClick={() => importInputRef.current?.click()}>Import</button>
            <input ref={importInputRef} type="file" accept="application/json,.json" hidden onChange={handleImportFile} />
            <button type="button" className="btn btn--ghost" onClick={() => setSettingsOpen(true)}>
              <SettingsIcon width={15} height={15} /> Settings
            </button>
          </div>
        </div>
      </header>

      <main className="page">
        <section className="hero" aria-label="Overview">
          <div className="hero__intro">
            <span className="eyebrow">CHARCOAL EXPIRATION DESK</span>
            <h1 className="hero__title">
              Trading expirations, <span>under control.</span>
            </h1>
            <p className="hero__text">
              Track NDOG, NWOG, 1ST P.FVG and RTH/ORG expiry windows on a local-first desk.
              Today is <strong>{longDate(today)}</strong> in America/New_York.
            </p>
          </div>
          <div className="hero__today">
            <span className="eyebrow">TODAY</span>
            <span className="hero__date">{shortDateWithYear(today)}</span>
            <span className="hero__tz">America/New_York</span>
          </div>
        </section>

        {(pendingCount > 0 || state.meta.queueReviewRequired) && (
          <section className="panel" aria-labelledby="queue-review-title" style={{ marginBottom: 20 }}>
            <div className="panel__head">
              <div>
                <span className="eyebrow">SAFE MODE · READ ONLY</span>
                <h2 id="queue-review-title" className="panel__title">Pending queue review</h2>
                <p className="field__hint">{pendingCount} pending operations are preserved on this device. Automatic changes and cloud writes are paused.</p>
              </div>
              <div className="panel__actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn--ghost" onClick={handleExportQueue} disabled={syncing}>Export queue JSON</button>
                <button type="button" className="btn btn--primary" onClick={() => void handleReconcileQueue()} disabled={!queueExportedForReview || syncing || !online || !sheetUrl}>
                  {syncing ? 'Checking cloud…' : 'Reconcile read-only'}
                </button>
              </div>
            </div>
            <details open={queueReviewExpanded} onToggle={(event) => setQueueReviewExpanded(event.currentTarget.open)}>
              <summary className="field__label" style={{ cursor: 'pointer', padding: '10px 0' }}>View {pendingCount} pending operations</summary>
              <div className="sync-board">
                {state.queue.map((op) => (
                  <div className="sync-board__row" key={`${op.id}-${op.rev}`}>
                    <span>{op.type === 'upsert' ? 'UPSERT' : 'DELETE'} · rev {op.rev}</span>
                    <strong>{op.type === 'upsert' ? `${op.record.display_name} · ${op.record.registered_date}` : `Record ID: ${op.id}`}</strong>
                  </div>
                ))}
                {pendingCount === 0 && <div className="sync-board__row"><span>No pending operations</span><strong>Queue is empty</strong></div>}
              </div>
            </details>
            <p className="field__hint">First export the queue. Reconcile read-only then fetches a full cloud snapshot and removes only operations already confirmed by the server (for example, a delete with a matching tombstone and no remaining row). Unresolved operations stay paused. This action never uploads or deletes cloud records.</p>
          </section>
        )}

        <section className="stats" aria-label="Status summary">
          <StatTile label="ACTIVE" value={counts.active} hint="More than 1 trading day left" />
          <StatTile
            label="EXPIRING SOON"
            value={counts.expiringSoon}
            hint="Exactly 1 trading day left"
            alert
          />
          <StatTile label="EXPIRATION DAY" value={counts.expirationDay} hint="Expires today" />
          <StatTile label="EXPIRED" value={counts.expired} hint="Past expiration" muted />
        </section>

        <div className="workspace">
          <div className="stack">
            <RadarChart views={views} today={today} />
            <AddRegistration
              settings={state.settings}
              autoDeleteExpired={state.settings.autoDeleteExpired}
              today={today}
              existing={state.records}
              onAdd={handleAdd}
            />
          </div>

          <section className="panel list-panel" aria-labelledby="registrations-title">
            <div className="panel__head">
              <div>
                <span className="eyebrow">REGISTRATIONS</span>
                <h2 id="registrations-title" className="panel__title">
                  {visibleViews.length} shown
                </h2>
              </div>
              <span className="panel__meta">
                {counts.open} open · {counts.expired} expired
              </span>
            </div>

            {/* Quick filter & sort controls */}
            <div className="list-controls">
              <div className="list-controls__bar">
                <div className="segmented" role="group" aria-label="Status filter">
                  {([
                    ['ALL', 'All'],
                    ['ACTIVE', 'Active'],
                    ['EXPIRING_SOON', 'Near expiry'],
                  ] as [StatusFilter, string][]).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`segmented__btn${listControls.statusFilter === val ? ' is-active' : ''}`}
                      onClick={() => updateControl('statusFilter', val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => updateControl('sortDirection', listControls.sortDirection === 'asc' ? 'desc' : 'asc')}
                  title={listControls.sortDirection === 'asc' ? 'Ascending' : 'Descending'}
                  aria-label="Toggle sort direction"
                >
                  {listControls.sortDirection === 'asc' ? '↑' : '↓'}
                </button>
                {hasActiveFilters && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={resetControls}
                    title="Reset all filters"
                  >
                    Reset
                  </button>
                )}
                <div className="chip-row" role="group" aria-label="Type filter">
                  <button
                    type="button"
                    className={`filter-chip${listControls.kindFilter === 'ALL' ? ' is-active' : ''}`}
                    onClick={() => updateControl('kindFilter', 'ALL')}
                  >
                    All types
                  </button>
                  {availableKinds.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className={`filter-chip${listControls.kindFilter === k ? ' is-active' : ''}`}
                      onClick={() => updateControl('kindFilter', k)}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {visibleViews.length === 0 ? (
              <div className="empty">
                <span className="empty__title">
                  {views.length === 0 ? 'No registrations yet' : 'No matches'}
                </span>
                <span>
                  {views.length === 0
                    ? 'Add your first NDOG, NWOG, 1ST P.FVG or RTH/ORG date using the form.'
                    : 'Try adjusting filters.'}
                </span>
              </div>
            ) : (
              <div className="cards">
                {visibleViews.map((view) => (
                  <RegistrationCard
                    key={view.record.id}
                    view={view}
                    rthOrgTradingDays={state.settings.rthOrgTradingDays}
                    ndogTradingDays={state.settings.ndogTradingDays}
                    pfvgTradingDays={state.settings.pfvgTradingDays}
                    nwogWeeks={state.settings.nwogWeeks}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            )}
          </section>
        </div>

        <footer className="footer">
          Local-first PWA · Data stays in this browser unless you connect Google Sheets · No
          polling, no background timers.
        </footer>
      </main>

      {settingsOpen && (
        <SettingsModal
          settings={state.settings}
          queueLength={state.queue.length}
          lastSyncAt={state.meta.lastSyncAt}
          lastError={state.meta.lastError}
          syncing={syncing}
          online={online}
          installAvailable={Boolean(installPrompt)}
          onClose={closeSettings}
          onSave={handleSaveSettings}
          onInstall={() => void handleInstall()}
          onSyncNow={handleManualSync}
        />
      )}

      {notice && (
        <div className={`notice notice--${notice.tone}`} role="status">
          <span className="notice__text">{notice.text}</span>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label="Dismiss message"
            onClick={() => setNotice(null)}
          >
            <CloseIcon width={14} height={14} />
          </button>
        </div>
      )}
    </div>
  );
}