import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { formatDateTimeInTimeZone } from '../lib/dates';
import type { Settings } from '../lib/expiry';
import { isHttpUrl } from '../lib/sheets';
import { CalendarIcon, CloseIcon, DownloadIcon, SheetIcon, SyncIcon } from './Icons';

interface Props {
  settings: Settings; queueLength: number; lastSyncAt: string | null; lastError: string | null;
  syncing: boolean; online: boolean; installAvailable: boolean;
  onClose: () => void; onSave: (next: Settings) => void; onInstall: () => void; onSyncNow: () => void;
}

export function SettingsModal({ settings, queueLength, lastSyncAt, lastError, syncing, online, installAvailable, onClose, onSave, onInstall, onSyncNow }: Props) {
  const [autoRegister, setAutoRegister] = useState(settings.autoRegisterDue);
  const [autoDelete, setAutoDelete] = useState(settings.autoDeleteExpired);
  const [sheetUrl, setSheetUrl] = useState(settings.sheetUrl);
  const [syncToken, setSyncToken] = useState(settings.syncToken);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', handleKeyDown); document.body.style.overflow = previousOverflow; };
  }, [onClose]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUrl = sheetUrl.trim();
    if (trimmedUrl && !isHttpUrl(trimmedUrl)) { setError('The Apps Script URL must start with https:// (or http://).'); return; }
    onSave({
      ...settings, timezone: 'America/New_York', rthOrgTradingDays: 5, ndogTradingDays: 5,
      pfvgTradingDays: 3, nwogWeeks: [5, 7, 8], autoRegisterLookbackDays: 14,
      nyGapCutoff: '18:00', nySessionCutoff: '09:30', autoRegisterDue: autoRegister,
      autoDeleteExpired: autoDelete, sheetUrl: trimmedUrl, syncToken: syncToken.trim(),
    });
  };

  return (
    <div className="modal-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="modal__head">
          <div><span className="eyebrow">WORKSPACE</span><h2 id="settings-title" className="modal__title">Settings</h2></div>
          <button type="button" className="icon-btn" aria-label="Close settings" onClick={onClose}><CloseIcon /></button>
        </div>
        <form className="modal__form" onSubmit={handleSubmit} noValidate>
          <section className="settings-section">
            <h3 className="settings-section__title"><CalendarIcon width={15} height={15} /> Fixed expiration rules</h3>
            <div className="sync-board">
              <div className="sync-board__row"><span>Timezone</span><strong>America/New_York (EST / EDT)</strong></div>
              <div className="sync-board__row"><span>NDOG</span><strong>5 trading days · Mon–Thu registration</strong></div>
              <div className="sync-board__row"><span>NWOG</span><strong>5 / 7 / 8 weeks · Sundays only</strong></div>
              <div className="sync-board__row"><span>1ST P.FVG</span><strong>3 trading days</strong></div>
              <div className="sync-board__row"><span>RTH/ORG</span><strong>5 trading days</strong></div>
              <div className="sync-board__row"><span>Trading calendar</span><strong>Monday–Friday; no holiday exclusions</strong></div>
              <div className="sync-board__row"><span>Auto-register lookback</span><strong>Fixed at 14 days</strong></div>
            </div>
            <div className="toggle-row">
              <div><span className="toggle-row__title" id="auto-register-label">Auto-register due</span><p className="toggle-row__desc">Backfill missed registrations on app open, visibility change, reconnect and manual sync. No background schedule.</p></div>
              <button type="button" role="switch" aria-checked={autoRegister} aria-labelledby="auto-register-label" className={`switch${autoRegister ? ' is-on' : ''}`} onClick={() => setAutoRegister(v => !v)}><span className="switch__knob" /></button>
            </div>
            <div className="toggle-row">
              <div><span className="toggle-row__title" id="auto-delete-label">Auto-delete expired</span><p className="toggle-row__desc">When enabled, expired registrations are permanently removed locally and queued for deletion from Google Sheets.</p></div>
              <button type="button" role="switch" aria-checked={autoDelete} aria-labelledby="auto-delete-label" className={`switch${autoDelete ? ' is-on' : ''}`} onClick={() => setAutoDelete(v => !v)}><span className="switch__knob" /></button>
            </div>
          </section>
          <section className="settings-section">
            <h3 className="settings-section__title"><SheetIcon width={15} height={15} /> Google Sheets sync</h3>
            <div className="field">
              <label className="field__label" htmlFor="settings-url">APPS SCRIPT WEB APP URL</label>
              <input id="settings-url" className="input input--mono" type="url" inputMode="url" spellCheck={false} autoComplete="off" placeholder="https://script.google.com/macros/s/…/exec" value={sheetUrl} onChange={event => setSheetUrl(event.target.value)} />
              <p className="field__hint">Deploy <code>apps-script/Code.gs</code> as a Web App (execute as you, access: Anyone) and paste its /exec URL.</p>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="settings-token">ACCESS TOKEN <span className="field__tag">OPTIONAL</span></label>
              <input id="settings-token" className="input input--mono" type="text" spellCheck={false} autoComplete="off" placeholder="Matches SYNC_TOKEN script property" value={syncToken} onChange={event => setSyncToken(event.target.value)} />
              <p className="field__hint">Token remains optional. Without one, anyone who has the Web App URL may access the endpoint.</p>
            </div>
            <div className="sync-board">
              <div className="sync-board__row"><span>Connection</span><strong>{settings.sheetUrl ? (online ? 'Configured' : 'Configured · offline') : 'Local only'}</strong></div>
              <div className="sync-board__row"><span>Pending operations</span><strong>{queueLength}</strong></div>
              <div className="sync-board__row"><span>Last successful sync (ET)</span><strong>{formatDateTimeInTimeZone(lastSyncAt, 'America/New_York')}</strong></div>
              {lastError && <div className="sync-board__error" role="status"><span>Last error</span><strong>{lastError}</strong></div>}
            </div>
            <div className="cleanup-row"><span className="field__hint">Changes sync immediately when online. Offline changes remain queued and retry on reconnect or manual sync.</span>
              <div className="cleanup-row__actions">
                {settings.sheetUrl && <a href="https://docs.google.com/spreadsheets/d/1lXdrCxtj3B_28fGhk0qDtCTIQRoG63s_F-ISRqLwoAg/edit?gid=1136039503#gid=1136039503" target="_blank" rel="noopener noreferrer" className="btn btn--ghost btn--sm open-sheet-link" title="Open Google Sheet"><SheetIcon width={14} height={14} /> Open Sheet</a>}
                <button type="button" className="btn btn--ghost btn--sm" onClick={onSyncNow} disabled={!settings.sheetUrl || syncing || !online}><SyncIcon width={14} height={14} /> {syncing ? 'Syncing…' : 'Sync now'}</button>
              </div>
            </div>
          </section>
          {installAvailable && <section className="settings-section"><h3 className="settings-section__title"><DownloadIcon width={15} height={15} /> Install</h3><div className="cleanup-row"><span className="field__hint">Install Expiry as a standalone app on this device.</span><button type="button" className="btn btn--ghost btn--sm" onClick={onInstall}><DownloadIcon width={14} height={14} /> Install app</button></div></section>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="modal__actions"><button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button><button type="submit" className="btn btn--primary"><SyncIcon width={15} height={15} /> Save &amp; sync</button></div>
        </form>
      </div>
    </div>
  );
}
