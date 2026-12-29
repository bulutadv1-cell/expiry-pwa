import {
  addDaysISO,
  eachDayISO,
  isAtOrAfterNYCutoff,
  isSunday,
  isTradingDay,
  type ISODate,
  todayISOInNY,
  weekdayOf,
} from './dates';
import {
  createRegistrationWithSettings,
  DEFAULT_SETTINGS,
  evaluateRegistration,
  type Kind,
  type Registration,
  type Settings,
} from './expiry';
import { enqueueUpsert, type AppState } from './storage';

export interface AutoRegisterResult {
  state: AppState;
  created: Registration[];
  skipped: Array<{ kind: Kind; date: ISODate; reason: string }>;
}

/**
 * Effective registration date: if the New York cutoff for the session has
 * already passed today, today is eligible; otherwise only up to yesterday.
 */
function effectiveToday(todayNY: ISODate, cutoff: string, now: Date): ISODate {
  return isAtOrAfterNYCutoff(todayNY, cutoff, now) ? todayNY : addDaysISO(todayNY, -1);
}

/**
 * Event-driven auto-registration with full backfill.
 *
 * Runs only when invoked (app open, visibility change, online, manual sync)
 * — never on a timer. Creates a registration for every eligible date in the
 * lookback window whose logical key (kind + registered_date) is not already
 * present, and enqueues each new record for sync.
 */
export function runAutoRegister(
  state: AppState,
  settings: Settings,
  now: Date = new Date(),
): AutoRegisterResult {
  const todayNY = todayISOInNY(now);
  const lookback = 14;
  const startDate = addDaysISO(todayNY, -lookback);

  const gapCutoff = '18:00';
  const sessionCutoff = '09:30';

  // Effective "today" per cutoff: if after cutoff, today is eligible;
  // otherwise stop at yesterday.
  const gapToday = effectiveToday(todayNY, gapCutoff, now);
  const sessionToday = effectiveToday(todayNY, sessionCutoff, now);

  const dates = eachDayISO(startDate, todayNY);

  const existingKeys = new Set(state.records.map((r) => `${r.kind}|${r.registered_date}`));

  let next: AppState = state;
  const created: Registration[] = [];
  const skipped: Array<{ kind: Kind; date: ISODate; reason: string }> = [];

  const registerIfMissing = (
    kind: Kind,
    date: ISODate,
    eligible: boolean,
    reason: string,
  ): void => {
    if (!settings.autoRegisterDue || !eligible) return;
    const key = `${kind}|${date}`;
    if (existingKeys.has(key)) {
      skipped.push({ kind, date, reason });
      return;
    }
    const record = createRegistrationWithSettings(kind, date, settings);
    // Backfill must never create a record whose complete expiry window has
    // already passed. Otherwise auto-delete removes it immediately and the
    // next startup recreates it, producing an upsert/delete loop.
    if (evaluateRegistration(record, todayNY, settings).isExpired) {
      skipped.push({ kind, date, reason: 'already expired' });
      existingKeys.add(key);
      return;
    }
    existingKeys.add(key);
    next = enqueueUpsert({ ...next, records: [record, ...next.records] }, record);
    created.push(record);
  };

  for (const date of dates) {
    const isWeekday = isTradingDay(date);

    // NDOG: Mon–Thu, not Friday/weekend, after NY gap cutoff (default 18:00)
    registerIfMissing(
      'NDOG',
      date,
      (weekdayOf(date) >= 1 && weekdayOf(date) <= 4) && date <= gapToday,
      'already registered',
    );

    // NWOG: Sundays only, after NY gap cutoff (default 18:00)
    registerIfMissing(
      'NWOG',
      date,
      isSunday(date) && date <= gapToday,
      'already registered',
    );

    // 1ST P.FVG and RTH/ORG: Mon–Fri, after NY session cutoff (default 09:30)
    if (isWeekday && date <= sessionToday) {
      registerIfMissing('1ST P.FVG', date, true, 'already registered');
      registerIfMissing('RTH/ORG', date, true, 'already registered');
    }
  }

  return { state: next, created, skipped };
}

export function runAutoRegisterDefault(
  state: AppState,
  now: Date = new Date(),
): AutoRegisterResult {
  return runAutoRegister(state, DEFAULT_SETTINGS, now);
}
