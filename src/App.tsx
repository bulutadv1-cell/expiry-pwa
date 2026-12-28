import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddRegistration } from './components/AddRegistration';
import {
  CloseIcon,
  DownloadIcon,
  HomeIcon,
  LogoMark,
  MenuIcon,
  MoonIcon,
  PinIcon,
  SettingsIcon,
  SunIcon,
  SyncIcon,
  TrashIcon,
  XIcon,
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
  KINDS,
  countByStatus,
  createRegistration,
  evaluateRegistration,
  logicalKey,
  sortViews,
  validateRegistrationInput,
} from './lib/expiry';
import type { Kind, Registration, Settings } from './lib/expiry';
import { applyRemote, listRemote } from './lib/sheets';
import {
  applySettings,
  enqueueDelete,
  enqueueUpsert,
  loadState,
  mergeRemoteIntoState,
  purgeExpiredLocally,
  saveState,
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
function loadInitialState(): AppState {
  const loaded = loadState();
  if (!loaded.settings.autoDeleteExpired) return loaded;
  const t = todayISOInTimeZone(loaded.settings.timezone);
  const purged = purgeExpiredLocally(loaded, t);
  if (purged.removed.length === 0) return loaded;
  saveState(purged.state);
  return purged.state;
}

function loadTheme(): 'dark' | 'light' {
  if (typeof localStorage === 'undefined') return 'dark';
  try {
    const raw = localStorage.getItem('expiry-pwa:theme');
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // fall through to default
  }
  return 'dark';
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
  const [state, setState] = useState<AppState>(() => loadInitialState());
  const stateRef = useRef(state);

  const [today, setToday] = useState<ISODate>(() => todayISOInTimeZone(state.settings.timezone));
  const todayRef = useRef(today);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadTheme());
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const rerunRef = useRef(false);
  const rerunPullRef = useRef(false);
  const rerunAnnounceRef = useRef(false);

  const [filterTab, setFilterTab] = useState<'open' | 'expired' | 'all'>('open');
  const [kindFilter, setKindFilter] = useState<'ALL' | Kind>('ALL');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(
    null,
  );
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const updateState = useCallback((updater: (prev: AppState) => AppState) => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    saveState(next);
  }, []);

  const refreshToday = useCallback((): ISODate => {
    const nextToday = todayISOInTimeZone(stateRef.current.settings.timezone);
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
    if (!url || current.queue.length === 0) return;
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

      // Local auto-delete happens before pushing, so deletes go out in this pass.
      if (stateRef.current.settings.autoDeleteExpired) {
        const purged = purgeExpiredLocally(stateRef.current, t);
        if (purged.removed.length > 0) updateState(() => purged.state);
      }

      await flushQueue();

      if (pull) {
        const url = stateRef.current.settings.sheetUrl.trim();
        const remote = await listRemote(url, stateRef.current.settings.syncToken);
        const pulledToday = refreshToday();
        updateState((prev) => mergeRemoteIntoState(prev, remote, pulledToday));
        // Pushing again sends deletes/upserts generated by the merge
        // (expired sheet rows, duplicate keys, missing local records).
        await flushQueue();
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
      updateState((prev) => ({ ...prev, meta: { ...prev.meta, lastError: message } }));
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
    if (!current.settings.autoDeleteExpired) return 0;
    const t = refreshToday();
    const purged = purgeExpiredLocally(current, t);
    if (purged.removed.length === 0) return 0;
    updateState(() => purged.state);
    return purged.removed.length;
  }, [refreshToday, updateState]);

  // Persist theme and apply data-theme attribute.
  useEffect(() => {
    try {
      localStorage.setItem('expiry-pwa:theme', theme);
    } catch {
      // ignore
    }
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Unified startup / reconnect / visibility trigger:
  //   1. refresh today
  //   2. auto-register (backfill) — if enabled
  //   3. auto-delete expired — if enabled
  //   4. sync with sheet — if configured and online
  const handleStartupTriggers = useCallback(async (announce = false): Promise<void> => {
    refreshToday();

    // 2. Auto-register first (backfill), before expired purge.
    if (stateRef.current.settings.autoRegisterDue) {
      const result: AutoRegisterResult = runAutoRegister(
        stateRef.current,
        stateRef.current.settings,
      );
      if (result.created.length > 0) {
        updateState(() => result.state);
      }
    }

    // 3. Auto-delete expired locally.
    const removed = applyAutoDeleteLocal();
    if (removed > 0 && !announce) {
      setNotice({
        tone: 'success',
        text: `Removed ${removed} expired ${pl(removed, 'registration')}.`,
      });
    }

    // 4. Sync with sheet if configured and online.
    if (stateRef.current.settings.sheetUrl.trim() && navigator.onLine) {
      void performSyncRef.current(true, announce);
    }
  }, [refreshToday, applyAutoDeleteLocal, updateState]);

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
    () => state.records.map((record) => evaluateRegistration(record, today)),
    [state.records, today],
  );
  const counts = useMemo(() => countByStatus(views), [views]);

  const visibleViews = useMemo(() => {
    const filtered = views.filter((view) => {
      if (kindFilter !== 'ALL' && view.record.kind !== kindFilter) return false;
      if (filterTab === 'open') return !view.isExpired;
      if (filterTab === 'expired') return view.isExpired;
      return true;
    });
    return sortViews(filtered);
  }, [filterTab, kindFilter, views]);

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
        ? formatDateTimeInTimeZone(state.meta.lastSyncAt, state.settings.timezone)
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
    const key = logicalKey(kind, registeredDate);
    if (current.records.some((record) => logicalKey(record.kind, record.registered_date) === key)) {
      return `${kind} for ${shortDateWithYear(registeredDate)} is already registered.`;
    }

    const record = createRegistration(kind, registeredDate, current.settings.rthOrgTradingDays);
    if (current.settings.autoDeleteExpired && evaluateRegistration(record, t).isExpired) {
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
    updateState((prev) => applySettings(prev, nextSettings));
    const t = refreshToday();
    setSettingsOpen(false);
    setNotice({ tone: 'success', text: 'Settings saved.' });

    if (stateRef.current.settings.autoDeleteExpired) {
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

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const toggleSidebar = useCallback(() => setSidebarOpen((prev) => !prev), []);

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
    void handleStartupTriggers(true);
  }, [handleStartupTriggers]);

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
              setFilterTab('open');
              setKindFilter('ALL');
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
            <button
              type="button"
              className="btn btn--ghost"
              aria-label="Toggle sidebar"
              onClick={toggleSidebar}
              title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            >
              <MenuIcon width={15} height={15} />
            </button>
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
            <button
              type="button"
              className="btn btn--ghost"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
              {theme === 'dark' ? <SunIcon width={15} height={15} /> : <MoonIcon width={15} height={15} />}
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setSettingsOpen(true)}>
              <SettingsIcon width={15} height={15} /> Settings
            </button>
          </div>
        </div>
      </header>

      <nav
        className={`sidebar ${sidebarOpen ? 'is-open' : ''}`}
        aria-label="Main navigation"
      >
        <div className="sidebar__head">
          <button
            type="button"
            className="sidebar__close"
            aria-label="Close sidebar"
            onClick={() => setSidebarOpen(false)}
            hidden={!sidebarOpen}
          >
            <XIcon width={16} height={16} />
          </button>
          <div className="sidebar__brand">
            <span className="sidebar__brand__name">EXPIRY</span>
            <span className="sidebar__brand__sub">Desk</span>
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--sm sidebar__keep"
            onClick={() => setSidebarOpen(true)}
            title="Keep sidebar open"
          >
            <PinIcon width={14} height={14} /> Keep open
          </button>
        </div>

        <div className="sidebar__nav">
          <button
            type="button"
            className={`nav-item${filterTab === 'open' ? ' is-active' : ''}`}
            onClick={() => setFilterTab('open')}
            title="Open registrations"
          >
            <HomeIcon width={16} height={16} />
            <span className="nav-item__label">Open</span>
            <span className="nav-item__count">{counts.open}</span>
          </button>
          <button
            type="button"
            className={`nav-item${filterTab === 'expired' ? ' is-active' : ''}`}
            onClick={() => setFilterTab('expired')}
            title="Expired registrations"
          >
            <TrashIcon width={16} height={16} />
            <span className="nav-item__label">Expired</span>
            <span className="nav-item__count">{counts.expired}</span>
          </button>
          <button
            type="button"
            className={`nav-item${filterTab === 'all' ? ' is-active' : ''}`}
            onClick={() => setKindFilter('ALL')}
            title="All registrations"
          >
            <DownloadIcon width={16} height={16} />
            <span className="nav-item__label">All</span>
            <span className="nav-item__count">{counts.total}</span>
          </button>
        </div>

        <div className="sidebar__divider" />

        <div className="sidebar__kinds" role="group" aria-label="Filter by type">
          <button
            type="button"
            className={`kind-item${kindFilter === 'ALL' ? ' is-active' : ''}`}
            aria-pressed={kindFilter === 'ALL'}
            onClick={() => setKindFilter('ALL')}
          >
            <span className="kind-item__dot" aria-hidden="true" />
            <span className="kind-item__label">ALL</span>
          </button>
          {KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`kind-item${kindFilter === kind ? ' is-active' : ''}`}
              aria-pressed={kindFilter === kind}
              onClick={() => setKindFilter(kind)}
            >
              <span className="kind-item__dot" aria-hidden="true" />
              <span className="kind-item__label">{kind}</span>
            </button>
          ))}
        </div>

        <div className="sidebar__foot">
          <button
            type="button"
            className="btn btn--ghost btn--full"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? <SunIcon width={14} height={14} /> : <MoonIcon width={14} height={14} />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--full"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon width={14} height={14} /> Settings
          </button>
        </div>
      </nav>

      <main className="page">
        <section className="hero" aria-label="Overview">
          <div className="hero__intro">
            <span className="eyebrow">CHARCOAL EXPIRATION DESK</span>
            <h1 className="hero__title">
              Trading expirations, <span>under control.</span>
            </h1>
            <p className="hero__text">
              Track NDOG, NWOG, 1ST P.FVG and RTH/ORG expiry windows on a local-first desk.
              Today is <strong>{longDate(today)}</strong> in {state.settings.timezone}.
            </p>
          </div>
          <div className="hero__today">
            <span className="eyebrow">TODAY</span>
            <span className="hero__date">{shortDateWithYear(today)}</span>
            <span className="hero__tz">{state.settings.timezone}</span>
          </div>
        </section>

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
            <AddRegistration
              settings={state.settings}
              autoDeleteExpired={state.settings.autoDeleteExpired}
              today={today}
              existing={state.records}
              onAdd={handleAdd}
            />
            <RadarChart views={views} today={today} />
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

            {visibleViews.length === 0 ? (
              <div className="empty">
                <span className="empty__title">
                  {views.length === 0 ? 'No registrations yet' : 'No matches'}
                </span>
                <span>
                  {views.length === 0
                    ? 'Add your first NDOG, NWOG, 1ST P.FVG or RTH/ORG date using the form.'
                    : 'Try another status or type filter.'}
                </span>
              </div>
            ) : (
              <div className="cards">
                {visibleViews.map((view) => (
                  <RegistrationCard
                    key={view.record.id}
                    view={view}
                    rthOrgTradingDays={state.settings.rthOrgTradingDays}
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
