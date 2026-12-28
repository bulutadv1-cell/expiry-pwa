import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { deviceTimeZone, formatDateTimeInTimeZone, isValidTimeZone } from '../lib/dates';
import {
  MAX_RTH_ORG_TRADING_DAYS,
  MIN_RTH_ORG_TRADING_DAYS,
  TIMEZONE_OPTIONS,
  normalizeRthDays,
} from '../lib/expiry';
import type { Settings, StatusCounts } from '../lib/expiry';
import { isHttpUrl } from '../lib/sheets';
import { CalendarIcon, CloseIcon, DownloadIcon, SheetIcon, SyncIcon, TrashIcon } from './Icons';

interface Props {
  settings: Settings;
  counts: StatusCounts;
  queueLength: number;
  lastSyncAt: string | null;
  lastError: string | null;
  syncing: boolean;
  online: boolean;
  installAvailable: boolean;
  onClose: () => void;
  onSave: (next: Settings) => void;
  onDeleteExpired: () => void;
  onInstall: () => void;
  onSyncNow: () => void;
}

export function SettingsModal({
  settings,
  counts,
  queueLength,
  lastSyncAt,
  lastError,
  syncing,
  online,
  installAvailable,
  onClose,
  onSave,
  onDeleteExpired,
  onInstall,
  onSyncNow,
}: Props) {
  const [timezone, setTimezone] = useState(settings.timezone);
  const [rthDays, setRthDays] = useState(String(settings.rthOrgTradingDays));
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

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedDays = Number(rthDays);
    if (
      !Number.isInteger(parsedDays) ||
      parsedDays < MIN_RTH_ORG_TRADING_DAYS ||
      parsedDays > MAX_RTH_ORG_TRADING_DAYS
    ) {
      setError(
        `RTH/ORG trading days must be a whole number from ${MIN_RTH_ORG_TRADING_DAYS} to ${MAX_RTH_ORG_TRADING_DAYS}.`,
      );
      return;
    }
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
      rthOrgTradingDays: normalizeRthDays(parsedDays),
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
                  placeholder="IANA timezone, e.g. Asia/Tehran"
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
                  Today&apos;s date is computed in this IANA timezone. Default: Asia/Tehran
                  (UTC+03:30).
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
                  max={MAX_RTH_ORG_TRADING_DAYS}
                  step={1}
                  value={rthDays}
                  onChange={(event) => setRthDays(event.target.value)}
                />
                <p className="field__hint">
                  Default 3. Changing this recalculates existing RTH/ORG expirations.
                </p>
              </div>
            </div>
          </section>

          <section className="settings-section">
            <h3 className="settings-section__title">
              <TrashIcon width={15} height={15} /> Expired cleanup
            </h3>
            <div className="toggle-row">
              <div>
                <span className="toggle-row__title" id="auto-delete-label">
                  Auto-delete expired
                </span>
                <p className="toggle-row__desc">
                  When the app opens or syncs, expired registrations are removed from this device
                  and from the connected Google Sheet. NWOG expires only after its 5, 7 and 8-week
                  dates have all passed.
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
            <div className="cleanup-row">
              <span className="field__hint">
                {counts.expired === 0
                  ? 'No expired registrations right now.'
                  : counts.expired === 1
                    ? '1 expired registration is stored.'
                    : `${counts.expired} expired registrations are stored.`}
              </span>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={onDeleteExpired}
                disabled={counts.expired === 0}
              >
                <TrashIcon width={14} height={14} /> Delete expired now
              </button>
            </div>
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
            <button type="submit" className="btn btn--primary">
              <SyncIcon width={15} height={15} /> Save &amp; sync
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
