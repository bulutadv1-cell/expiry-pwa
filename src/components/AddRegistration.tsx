import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { shortDateWithYear } from '../lib/dates';
import type { ISODate } from '../lib/dates';
import {
  KINDS,
  kindRuleText,
  kindShortRule,
  logicalKey,
  previewRegistration,
  validateRegistrationInput,
} from '../lib/expiry';
import type { Kind, Registration } from '../lib/expiry';
import { PlusIcon } from './Icons';
import { StatusChip, StatusDot } from './StatusChip';

interface Props {
  rthOrgTradingDays: number;
  autoDeleteExpired: boolean;
  today: ISODate;
  existing: Registration[];
  onAdd: (kind: Kind, registeredDate: ISODate) => string | null;
}

export function AddRegistration({
  rthOrgTradingDays,
  autoDeleteExpired,
  today,
  existing,
  onAdd,
}: Props) {
  const [kind, setKind] = useState<Kind>('NDOG');
  const [date, setDate] = useState('');
  const [error, setError] = useState<string | null>(null);

  const dateError = date ? validateRegistrationInput(kind, date) : null;

  const preview = useMemo(() => {
    if (!date || validateRegistrationInput(kind, date)) return null;
    return previewRegistration(kind, date, rthOrgTradingDays, today);
  }, [kind, date, rthOrgTradingDays, today]);

  const duplicate = Boolean(
    preview &&
      existing.some(
        (record) => logicalKey(record.kind, record.registered_date) === logicalKey(kind, date),
      ),
  );

  const blockedByAutoDelete = Boolean(
    preview && autoDeleteExpired && preview.isExpired && !duplicate,
  );

  const chooseKind = (nextKind: Kind) => {
    setKind(nextKind);
    setError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!date) {
      setError('Pick a registration date first.');
      return;
    }
    const addError = onAdd(kind, date);
    if (addError) {
      setError(addError);
      return;
    }
    setError(null);
    setDate('');
  };

  const disabled =
    !date || Boolean(dateError) || duplicate || blockedByAutoDelete;

  return (
    <form className="panel add-form" onSubmit={handleSubmit} noValidate>
      <div className="panel__head">
        <div>
          <span className="eyebrow">NEW REGISTRATION</span>
          <h2 className="panel__title">Add expiration</h2>
        </div>
        <span className="panel__meta">Unique key · kind + date</span>
      </div>

      <div className="field">
        <span className="field__label">TYPE</span>
        <div className="kind-grid" role="group" aria-label="Registration type">
          {KINDS.map((option) => (
            <button
              key={option}
              type="button"
              className={`kind-option${kind === option ? ' is-active' : ''}`}
              aria-pressed={kind === option}
              onClick={() => chooseKind(option)}
            >
              <span className="kind-option__code">{option}</span>
              <span className="kind-option__short">
                {kindShortRule(option, rthOrgTradingDays)}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label className="field__label" htmlFor="reg-date">
          REGISTRATION DATE
          {kind === 'NWOG' && <span className="field__tag">SUNDAY ONLY</span>}
        </label>
        <input
          id="reg-date"
          className="input input--date"
          type="date"
          value={date}
          onChange={(event) => {
            setDate(event.target.value);
            setError(null);
          }}
          aria-invalid={Boolean(dateError)}
        />
        {dateError && <p className="form-error">{dateError}</p>}
      </div>

      <div className="preview" aria-live="polite">
        <div className="preview__head">
          <span className="eyebrow">
            {preview && preview.legs.length > 1 ? 'CALCULATED EXPIRATIONS' : 'CALCULATED EXPIRATION'}
          </span>
          {preview && (
            <StatusChip
              status={preview.legs.length > 1 ? preview.overallStatus : preview.legs[0].status}
            />
          )}
        </div>

        {!date ? (
          <p className="preview__empty">Pick a date to preview the expiration schedule.</p>
        ) : dateError ? (
          <p className="preview__empty">No preview until the date is valid.</p>
        ) : preview ? (
          <>
            <div className="preview__legs">
              {preview.legs.map((leg) => (
                <div className="preview__leg" key={leg.label}>
                  <span className="preview__label">{leg.label}</span>
                  <span className="preview__date">{shortDateWithYear(leg.date)}</span>
                  <span className="preview__status">
                    <StatusDot status={leg.status} />
                    {leg.statusLabel}
                  </span>
                </div>
              ))}
            </div>
            {duplicate && (
              <p className="form-warning">
                This {kind} date is already registered. Kind + date must be unique.
              </p>
            )}
            {blockedByAutoDelete && !duplicate && (
              <p className="form-warning">
                Auto-delete expired is on, and this registration is already expired.
              </p>
            )}
          </>
        ) : null}
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <button type="submit" className="btn btn--primary btn--full" disabled={disabled}>
        <PlusIcon width={16} height={16} />
        Add registration
      </button>

      <p className="form-rule">{kindRuleText(kind, rthOrgTradingDays)}</p>
    </form>
  );
}
