import { longDate, shortDateWithYear } from '../lib/dates';
import type { ISODate } from '../lib/dates';
import { buildWeeklyRadar } from '../lib/expiry';
import type { RegistrationView } from '../lib/expiry';
import { StatusDot } from './StatusChip';

interface Props {
  views: RegistrationView[];
  today: ISODate;
}

const MAX_BAR_HEIGHT = 112;

export function RadarChart({ views, today }: Props) {
  const radar = buildWeeklyRadar(views, today, 8);
  const midCount = Math.max(1, Math.round(radar.maxCount / 2));

  return (
    <section className="panel radar" aria-labelledby="radar-title">
      <div className="panel__head">
        <div>
          <span className="eyebrow">EXPIRATION RADAR</span>
          <h2 id="radar-title" className="panel__title">
            Next 8 weeks
          </h2>
        </div>
        <div className="legend" aria-label="Chart legend">
          <span className="legend__item">
            <i className="legend__swatch legend__swatch--idle" aria-hidden="true" />
            Scheduled
          </span>
          <span className="legend__item">
            <i className="legend__swatch legend__swatch--alert" aria-hidden="true" />
            Alert window
          </span>
        </div>
      </div>

      {radar.upcomingCount === 0 ? (
        <div className="empty empty--chart">
          <span className="empty__title">Nothing on the radar</span>
          <span>Add a registration and its upcoming expirations will appear here.</span>
        </div>
      ) : (
        <div
          className="radar-chart"
          role="img"
          aria-label={`Upcoming expirations over the next 8 weeks: ${radar.upcomingCount} total`}
        >
          <div className="radar-chart__axis" aria-hidden="true">
            <span>{radar.maxCount}</span>
            {radar.maxCount > 1 && <span>{midCount}</span>}
            <span>0</span>
          </div>
          <div className="radar-chart__main">
            <div className="radar-chart__area">
              <div className="radar-chart__grid" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <div className="radar-chart__bars">
                {radar.buckets.map((bucket) => {
                  const height =
                    bucket.count === 0
                      ? 3
                      : Math.max(8, (bucket.count / radar.maxCount) * MAX_BAR_HEIGHT);
                  const barClass =
                    bucket.count === 0
                      ? 'radar-col__bar radar-col__bar--empty'
                      : bucket.urgent
                        ? 'radar-col__bar radar-col__bar--alert'
                        : 'radar-col__bar';
                  return (
                    <div
                      key={bucket.start}
                      className="radar-col"
                      title={`Week of ${longDate(bucket.start)}: ${bucket.count} expiration${bucket.count === 1 ? '' : 's'}`}
                    >
                      {bucket.count > 0 && <span className="radar-col__count">{bucket.count}</span>}
                      <span className={barClass} style={{ height: `${Math.round(height)}px` }} />
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="radar-chart__xaxis" aria-hidden="true">
              {radar.buckets.map((bucket, index) => {
                const [day, month] = bucket.label.split(' ');
                return (
                  <div key={bucket.start} className={`radar-x${index === 0 ? ' radar-x--now' : ''}`}>
                    <span className="radar-x__day">{index === 0 ? 'NOW' : day}</span>
                    <span className="radar-x__month">{month}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="radar__meta">
        <span>
          <strong>{radar.upcomingCount}</strong> upcoming expiration
          {radar.upcomingCount === 1 ? '' : 's'}
        </span>
        {radar.laterCount > 0 && <span>+{radar.laterCount} beyond 8 weeks</span>}
      </div>

      {radar.events.length > 0 && (
        <ul className="nextup" aria-label="Next expirations">
          {radar.events.slice(0, 3).map((event) => (
            <li key={event.id} className="nextup__item">
              <StatusDot status={event.status} />
              <span className="nextup__date">{shortDateWithYear(event.date)}</span>
              <span className="nextup__name">
                {event.name}
                {event.legLabel ? <em> · {event.legLabel}</em> : null}
              </span>
              <span className="nextup__left">
                {event.status === 'EXPIRATION_DAY'
                  ? 'TODAY'
                  : event.tradingLeft === 1
                    ? '1 DAY LEFT'
                    : `${event.tradingLeft} DAYS LEFT`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
