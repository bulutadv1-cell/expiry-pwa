import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { deviceTimeZone, formatDateTimeInTimeZone, isValidTimeZone } from '../lib/dates';
import {
  AUTO_REGISTER_LOOKBACK_DEFAULT,
  DEFAULT_SETTINGS,
  MAX_AUTO_REGISTER_LOOKBACK,
  MAX_NWOG_WEEK,
  MAX_TRADING_DAYS,
  MIN_AUTO_REGISTER_LOOKBACK,
  MIN_NWOG_WEEK,
  MIN_RTH_ORG_TRADING_DAYS,
  TIMEZONE_OPTIONS,
  normalizeCutoff,
} from '../lib/expiry';
import type { Settings } from '../lib/expiry';
import { isHttpUrl } from '../lib/sheets';
import {
  CalendarIcon,
  CloseIcon,
  DownloadIcon,
  RefreshIcon,
  SheetIcon,
  SyncIcon,
} from './Icons';

interface Props {
  settings: Settings;
  queueLength: number;
  lastSyncAt: string | null;
  lastError: string | null;
  syncing: boolean;
  online: boolean;
  installAvailable: boolean;
  onClose: () => void;
  onSave: (next: Settings) => void;
  onInstall: () => void;
  onSyncNow: () => void;
}

export function SettingsModal({
  settings,
  queueLength,
  lastSyncAt,
  lastError,
  syncing,
  online,
  installAvailable,
  onClose,
  onSave,
  onInstall,
  onSyncNow,
}: Props) {
  const [timezone, setTimezone] = useState(settings.timezone);
  const [rthDays, setRthDays] = useState(String(settings.rthOrgTradingDays));
  const [ndogDays, setNdogDays] = useState(String(settings.ndogTradingDays));
  const [pfvgDays, setPfvgDays] = useState(String(settings.pfvgTradingDays));
  const [nwogW5, setNwogW5] = useState(String(settings.nwogWeeks[0]));
  const [nwogW7, setNwogW7] = useState(String(settings.nwogWeeks[1]));
  const [nwogW8, setNwogW8] = useState(String(settings.nwogWeeks[2]));
  const [lookbackDays, setLookbackDays] = useState(String(settings.autoRegisterLookbackDays));
  const [nyGapCutoff, setNyGapCutoff] = useState(settings.nyGapCutoff);
  const [nySessionCutoff, setNySessionCutoff] = useState(settings.nySessionCutoff);
  const [autoRegister, setAutoRegister] = useState(settings.autoRegisterDue);
  const [autoDelete, setAutoDelete] = useState(settings.autoDeleteExpired);
  const [sheetUrl, setSheetUrl] = useState(settings.sheetUrl);
  const [syncToken, setSyncToken] = useState(settings.syncToken);
  const [error, setError] = useState<string | null>(null);

  const timezoneOptions = useMemo(() => {
    const options = [...TIMEZONE_OPTIONS];
    const device = deviceTimeZone();
    if (device && !options.some((option) => option.value === device)) {
      options.push({ value: device, label: `${device} — Device local` });
    }
    return options;
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const clampDays = (value: string, def: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(MAX_TRADING_DAYS, Math.max(MIN_RTH_ORG_TRADING_DAYS, Math.trunc(n))) : def;
  };

  const clampWeek = (value: string, def: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(MAX_NWOG_WEEK, Math.max(MIN_NWOG_WEEK, Math.trunc(n))) : def;
  };

  const clampLookback = (value: string): number => {
    const n = Number(value);
    return Number.isFinite(n)
      ? Math.min(MAX_AUTO_REGISTER_LOOKBACK, Math.max(MIN_AUTO_REGISTER_LOOKBACK, Math.trunc(n)))
      : AUTO_REGISTER_LOOKBACK_DEFAULT;
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const parsedRth = clampDays(rthDays, settings.rthOrgTradingDays);
    const parsedNdog = clampDays(ndogDays, settings.ndogTradingDays);
    const parsedPfvg = clampDays(pfvgDays, settings.pfvgTradingDays);
    const parsedW5 = clampWeek(nwogW5, settings.nwogWeeks[0]);
    const parsedW7 = clampWeek(nwogW7, settings.nwogWeeks[1]);
    const parsedW8 = clampWeek(nwogW8, settings.nwogWeeks[2]);
    const parsedLookback = clampLookback(lookbackDays);
    const parsedGap = normalizeCutoff(nyGapCutoff, DEFAULT_SETTINGS.nyGapCutoff);
    const parsedSession = normalizeCutoff(nySessionCutoff, DEFAULT_SETTINGS.nySessionCutoff);

    const trimmedTimezone = timezone.trim();
    if (!isValidTimeZone(trimmedTimezone)) {
      setError('Enter a valid IANA timezone, for example Asia/Tehran or UTC.');
      return;
    }
    const trimmedUrl = sheetUrl.trim();
    if (trimmedUrl && !isHttpUrl(trimmedUrl)) {
      setError('The Apps Script URL must start with https:// (or http://).');
      return;
    }
    onSave({
      timezone: trimmedTimezone,
      rthOrgTradingDays: parsedRth,
      ndogTradingDays: parsedNdog,
      pfvgTradingDays: parsedPfvg,
      nwogWeeks: [parsedW5, parsedW7, parsedW8],
      autoRegisterLookbackDays: parsedLookback,
      nyGapCutoff: parsedGap,
      nySessionCutoff: parsedSession,
      autoRegisterDue: autoRegister,
      autoDeleteExpired: autoDelete,
      sheetUrl: trimmedUrl,
      syncToken: syncToken.trim(),
    });
  };

  return (
    <div
      className="modal-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="modal__head">
          <div>
            <span className="eyebrow">WORKSPACE</span>
            <h2 id="settings-title" className="modal__title">
              Settings
            </h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close settings" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <form className="modal__form" onSubmit={handleSubmit} noValidate>
          <section className="settings-section">
            <h3 className="settings-section__title">
              <CalendarIcon width={15} height={15} /> Calendar &amp; rules
            </h3>
            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="settings-tz">
                  TIMEZONE FOR TODAY
                </label>
                <input
                  id="settings-tz"
                  className="input input--mono"
                  type="text"
                  list="timezone-options"
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="IANA timezone, e.g. America/New_York"
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                />
                <datalist id="timezone-options">
                  {timezoneOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </datalist>
                <p className="field__hint">
                  All expiration math, cutoffs, and auto-register use America/New_York.
                  This setting controls the display timezone for today&apos;s date.
                  Default: America/New_York (EST/EDT).
                </p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="settings-rth">
                  RTH/ORG TRADING DAYS
                </label>
                <input
                  id="settings-rth"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_RTH_ORG_TRADING_DAYS}
                  max={MAX_TRADING_DAYS}
                  step={1}
                  value={rthDays}
                  onChange={(event) => setRthDays(event.target.value)}
                />
                <p className="field__hint">
                  Default 5. Changing this recalculates existing RTH/ORG expirations.
                </p>
              </div>
            </div>
          </section>

          <section className="settings-section">
            <h3 className="settings-section__title">
              <RefreshIcon width={15} height={15} /> Logic rules
            </h3>
            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="settings-ndog">
                  NDOG TRADING DAYS
                </label>
                <input
                  id="settings-ndog"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_RTH_ORG_TRADING_DAYS}
                  max={MAX_TRADING_DAYS}
                  step={1}
                  value={ndogDays}
                  onChange={(event) => setNdogDays(event.target.value)}
                />
                <p className="field__hint">
                  Default 5. Used for NDOG expiration and auto-register backfill.
                </p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="settings-pfvg">
                  1ST P.FVG TRADING DAYS
                </label>
                <input
                  id="settings-pfvg"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_RTH_ORG_TRADING_DAYS}
                  max={MAX_TRADING_DAYS}
                  step={1}
                  value={pfvgDays}
                  onChange={(event) => setPfvgDays(event.target.value)}
                />
                <p className="field__hint">
                  Default 3. Used for 1ST P.FVG expiration and auto-register backfill.
                </p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="settings-lookback">
                  AUTO-REGISTER LOOKBACK (DAYS)
                </label>
                <input
                  id="settings-lookback"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_AUTO_REGISTER_LOOKBACK}
                  max={MAX_AUTO_REGISTER_LOOKBACK}
                  step={1}
                  value={lookbackDays}
                  onChange={(event) => setLookbackDays(event.target.value)}
                />
                <p className="field__hint">
                  Default 14. How far back auto-register fills missed dates.
                </p>
              </div>
            </div>
            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="settings-nwog-w5">
                  NWOG WEEK 5
                </label>
                <input
                  id="settings-nwog-w5"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_NWOG_WEEK}
                  max={MAX_NWOG_WEEK}
                  step={1}
                  value={nwogW5}
                  onChange={(event) => setNwogW5(event.target.value)}
                />
                <p className="field__hint">Default 5.</p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="settings-nwog-w7">
                  NWOG WEEK 7
                </label>
                <input
                  id="settings-nwog-w7"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_NWOG_WEEK}
                  max={MAX_NWOG_WEEK}
                  step={1}
                  value={nwogW7}
                  onChange={(event) => setNwogW7(event.target.value)}
                />
                <p className="field__hint">Default 7.</p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="settings-nwog-w8">
                  NWOG WEEK 8
                </label>
                <input
                  id="settings-nwog-w8"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_NWOG_WEEK}
                  max={MAX_NWOG_WEEK}
                  step={1}
                  value={nwogW8}
                  onChange={(event) => setNwogW8(event.target.value)}
                />
                <p className="field__hint">Default 8.</p>
              </div>
            </div>
            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="settings-ny-gap">
                  NY GAP CUTOFF (HH:MM)
                </label>
                <input
                  id="settings-ny-gap"
                  className="input input--mono"
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="18:00"
                  value={nyGapCutoff}
                  onChange={(event) => setNyGapCutoff(event.target.value)}
                />
                <p className="field__hint">
                  Default 18:00 America/New_York. NDOG/NWOG backfill starts after this time.
                </p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="settings-ny-session">
                  NY SESSION CUTOFF (HH:MM)
                </label>
                <input
                  id="settings-ny-session"
                  className="input input--mono"
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="09:30"
                  value={nySessionCutoff}
                  onChange={(event) => setNySessionCutoff(event.target.value)}
                />
                <p className="field__hint">
                  Default 09:30 America/New_York. 1ST P.FVG/RTH/ORG backfill starts after this time.
                </p>
              </div>
            </div>
            <div className="toggle-row">
              <div>
                <span className="toggle-row__title" id="auto-register-label">
                  Auto-register due
                </span>
                <p className="toggle-row__desc">
                  When on, missed registrations are backfilled on app open, visibility change,
                  reconnect, and manual sync — before expired cleanup runs.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoRegister}
                aria-labelledby="auto-register-label"
                className={`switch${autoRegister ? ' is-on' : ''}`}
                onClick={() => setAutoRegister((value) => !value)}
              >
                <span className="switch__knob" />
              </button>
            </div>
            <div className="toggle-row">
              <div>
                <span className="toggle-row__title" id="auto-delete-label">
                  Auto-delete expired
                </span>
                <p className="toggle-row__desc">
                  When on, expired registrations are removed on app open and sync — before changes
                  are pushed to the sheet. NWOG expires only after its 5, 7 and 8-week dates have
                  all passed.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoDelete}
                aria-labelledby="auto-delete-label"
                className={`switch${autoDelete ? ' is-on' : ''}`}
                onClick={() => setAutoDelete((value) => !value)}
              >
                <span className="switch__knob" />
              </button>
            </div>
            <p className="field__hint">
              Changing any coefficient recalculates existing records of the affected kind(s) and
              queues them for sync. Backfill only creates records whose (kind + date) key is not
              already present.
            </p>
          </section>

          <section className="settings-section">
            <h3 className="settings-section__title">
              <SheetIcon width={15} height={15} /> Google Sheets sync
            </h3>
            <div className="field">
              <label className="field__label" htmlFor="settings-url">
                APPS SCRIPT WEB APP URL
              </label>
              <input
                id="settings-url"
                className="input input--mono"
                type="url"
                inputMode="url"
                spellCheck={false}
                autoComplete="off"
                placeholder="https://script.google.com/macros/s/…/exec"
                value={sheetUrl}
                onChange={(event) => setSheetUrl(event.target.value)}
              />
              <p className="field__hint">
                Deploy <code>apps-script/Code.gs</code> as a Web App (execute as you, access:
                Anyone) and paste its /exec URL.
              </p>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="settings-token">
                ACCESS TOKEN <span className="field__tag">OPTIONAL</span>
              </label>
              <input
                id="settings-token"
                className="input input--mono"
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder="Matches SYNC_TOKEN script property"
                value={syncToken}
                onChange={(event) => setSyncToken(event.target.value)}
              />
            </div>

            <div className="sync-board">
              <div className="sync-board__row">
                <span>Connection</span>
                <strong>
                  {settings.sheetUrl ? (online ? 'Configured' : 'Configured · offline') : 'Local only'}
                </strong>
              </div>
              <div className="sync-board__row">
                <span>Pending operations</span>
                <strong>{queueLength}</strong>
              </div>
              <div className="sync-board__row">
                <span>Last sync</span>
                <strong>{formatDateTimeInTimeZone(lastSyncAt, settings.timezone)}</strong>
              </div>
              {lastError && (
                <div className="sync-board__error" role="status">
                  <span>Last error</span>
                  <strong>{lastError}</strong>
                </div>
              )}
            </div>

            <div className="cleanup-row">
              <span className="field__hint">
                Queue lives in this browser and flushes on changes, app open, visibility, reconnect
                or manual sync — no polling, no timers.
              </span>
              {settings.sheetUrl && settings.sheetUrl.startsWith('http') && (
                <a
                  href="https://docs.google.com/spreadsheets/d/1lXdrCxtj3B_28fGhk0qDtCTIQRoG63s_F-ISRqLwoAg/edit?gid=1136039503#gid=1136039503"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn--ghost btn--sm open-sheet-link"
                  title="Open Google Sheet"
                >
                  <SheetIcon width={14} height={14} /> Open Sheet
                </a>
              )}
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={onSyncNow}
                disabled={!settings.sheetUrl || syncing || !online}
              >
                <SyncIcon width={14} height={14} /> {syncing ? 'Syncing…' : 'Sync now'}
              </button>
            </div>
          </section>

          {installAvailable && (
            <section className="settings-section">
              <h3 className="settings-section__title">
                <DownloadIcon width={15} height={15} /> Install
              </h3>
              <div className="cleanup-row">
                <span className="field__hint">Install Expiry as a standalone app on this device.</span>
                <button type="button" className="btn btn--ghost btn--sm" onClick={onInstall}>
                  <DownloadIcon width={14} height={14} /> Install app
                </button>
              </div>
            </section>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setTimezone(DEFAULT_SETTINGS.timezone);
                setRthDays(String(DEFAULT_SETTINGS.rthOrgTradingDays));
                setNdogDays(String(DEFAULT_SETTINGS.ndogTradingDays));
                setPfvgDays(String(DEFAULT_SETTINGS.pfvgTradingDays));
                setNwogW5(String(DEFAULT_SETTINGS.nwogWeeks[0]));
                setNwogW7(String(DEFAULT_SETTINGS.nwogWeeks[1]));
                setNwogW8(String(DEFAULT_SETTINGS.nwogWeeks[2]));
                setLookbackDays(String(DEFAULT_SETTINGS.autoRegisterLookbackDays));
                setNyGapCutoff(DEFAULT_SETTINGS.nyGapCutoff);
                setNySessionCutoff(DEFAULT_SETTINGS.nySessionCutoff);
                setAutoRegister(DEFAULT_SETTINGS.autoRegisterDue);
                setAutoDelete(DEFAULT_SETTINGS.autoDeleteExpired);
                setSheetUrl(DEFAULT_SETTINGS.sheetUrl);
                setSyncToken(DEFAULT_SETTINGS.syncToken);
                setError(null);
              }}
            >
              <RefreshIcon width={14} height={14} /> Reset defaults
            </button>
            <button type="submit" className="btn btn--primary">
              <SyncIcon width={15} height={15} /> Save &amp; sync
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
