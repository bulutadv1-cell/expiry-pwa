import { useState } from 'react';
import { shortDateWithYear, weekdayName } from '../lib/dates';
import type { Registration, RegistrationView } from '../lib/expiry';
import { TrashIcon } from './Icons';
import { StatusChip, StatusDot, statusClass } from './StatusChip';

interface Props {
  view: RegistrationView;
  rthOrgTradingDays: number;
  ndogTradingDays: number;
  pfvgTradingDays: number;
  nwogWeeks: [number, number, number];
  onDelete: (record: Registration) => void;
}

function ruleNote(kind: Registration['kind'], rthDays: number, ndogDays: number, pfvgDays: number, nwogW: [number, number, number]): string {
  if (kind === 'NDOG') return `${ndogDays} TRADING DAYS AFTER REGISTRATION`;
  if (kind === '1ST P.FVG') return `${pfvgDays} TRADING DAYS (INCL. REG DAY)`;
  if (kind === 'RTH/ORG') return `${rthDays} TRADING DAYS (INCL. REG DAY)`;
  return `${nwogW[0]} \u00b7 ${nwogW[1]} \u00b7 ${nwogW[2]} WEEKS FROM SUNDAY`;
}

export function RegistrationCard({ view, rthOrgTradingDays, ndogTradingDays, pfvgTradingDays, nwogWeeks, onDelete }: Props) {
  const { record, legs, status, isExpired } = view;
  const [confirming, setConfirming] = useState(false);
  const cardStatus = statusClass(status);

  return (
    <article
      className={`reg-card reg-card--${cardStatus}`}
      aria-label={`${record.display_name} — ${view.statusLabel}`}
    >
      <div className="reg-card__top">
        <div className="reg-card__identity">
          <span className="kind-badge">{record.kind}</span>
          <h3 className="reg-card__name">{record.display_name}</h3>
        </div>
        <StatusChip status={status} />
      </div>

      <div className="date-grid">
        {record.kind === 'NDOG' && view.startDate && (
          <div className="date-cell">
            <span className="date-cell__label">START</span>
            <span className="date-cell__value">{shortDateWithYear(view.startDate)}</span>
            <span className="date-cell__sub">{weekdayName(view.startDate)}</span>
          </div>
        )}
        <div className="date-cell">
          <span className="date-cell__label">REGISTERED</span>
          <span className="date-cell__value">{shortDateWithYear(record.registered_date)}</span>
          <span className="date-cell__sub">{weekdayName(record.registered_date)}</span>
        </div>
        {record.kind === 'NWOG' && view.weekOneStart ? (
          <div className="date-cell">
            <span className="date-cell__label">WEEK 1 START</span>
            <span className="date-cell__value">{shortDateWithYear(view.weekOneStart)}</span>
            <span className="date-cell__sub">{weekdayName(view.weekOneStart)}</span>
          </div>
        ) : (
          <div className="date-cell">
            <span className="date-cell__label">EXPIRATION</span>
            <span className="date-cell__value">{shortDateWithYear(view.primaryLeg.date)}</span>
            <span className="date-cell__sub">{weekdayName(view.primaryLeg.date)}</span>
          </div>
        )}
      </div>

      {record.kind === 'NWOG' && (
        <div className="legs" aria-label="NWOG weekly expirations">
          {legs.map((leg) => (
            <div key={leg.field} className={`leg${leg.isExpired ? ' is-expired' : ''}`}>
              <StatusDot status={leg.status} />
              <span className="leg__label">{leg.label}</span>
              <span className="leg__date">{shortDateWithYear(leg.date)}</span>
              <span className={`leg__status leg__status--${statusClass(leg.status)}`}>
                {leg.statusLabel}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="countdown">
        <div className="countdown__main">
          <span className="countdown__primary">{view.countdownPrimary}</span>
          {view.countdownSecondary && (
            <span className="countdown__secondary">{view.countdownSecondary}</span>
          )}
        </div>
        {record.kind === 'NWOG' && !isExpired && (
          <span className="countdown__note">NEXT · {view.primaryLeg.label}</span>
        )}
      </div>

      <div className="progress" aria-hidden="true">
        <span
          className={`progress__fill${status === 'EXPIRING_SOON' ? ' progress__fill--alert' : ''}`}
          style={{ width: `${Math.round(view.progress * 100)}%` }}
        />
      </div>

      <div className="reg-card__footer">
        <span className="reg-card__rule">{ruleNote(record.kind, rthOrgTradingDays, ndogTradingDays, pfvgTradingDays, nwogWeeks)}</span>
        {isExpired ? (
          <button
            type="button"
            className="btn btn--ghost btn--sm btn--delete"
            onClick={() => onDelete(record)}
          >
            <TrashIcon width={14} height={14} /> Delete expired
          </button>
        ) : confirming ? (
          <span className="confirm-row">
            <span className="confirm-row__text">Delete this registration?</span>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm btn--strong"
              onClick={() => {
                setConfirming(false);
                onDelete(record);
              }}
            >
              Confirm
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setConfirming(true)}
          >
            <TrashIcon width={14} height={14} /> Delete
          </button>
        )}
      </div>
    </article>
  );
}
