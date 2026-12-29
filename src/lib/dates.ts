export type ISODate = string; // YYYY-MM-DD

const MS_PER_DAY = 86_400_000;

const MONTHS_SHORT = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
];

const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const WEEKDAYS_LONG = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

/** Canonical timezone for all date math, auto-register cutoffs, and UI display. */
export const DEFAULT_TIMEZONE = 'America/New_York';
export const NY_TIMEZONE = 'America/New_York';

export function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function isValidISODate(value: unknown): value is ISODate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/** Calendar dates are handled as UTC-noon-like values so DST never shifts a day. */
export function parseISODate(value: ISODate): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function toISODate(value: Date): ISODate {
  return `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
}

export function addDaysISO(value: ISODate, days: number): ISODate {
  const dt = parseISODate(value);
  dt.setUTCDate(dt.getUTCDate() + days);
  return toISODate(dt);
}

/** 0 = Sunday, 1 = Monday, ... 6 = Saturday */
export function weekdayOf(value: ISODate): number {
  return parseISODate(value).getUTCDay();
}

/** Trading days are Monday–Friday. Market holidays are intentionally ignored. */
export function isTradingDay(value: ISODate): boolean {
  const weekday = weekdayOf(value);
  return weekday >= 1 && weekday <= 5;
}

/**
 * NDOG registration eligibility: must be Mon–Thu (not Friday, not weekend)
 */
export function isValidNdogRegistrationDate(value: ISODate): boolean {
  const weekday = weekdayOf(value);
  return weekday >= 1 && weekday <= 4; // Mon–Thu only
}

export function isSunday(value: ISODate): boolean {
  return weekdayOf(value) === 0;
}

/** First trading day strictly after the given date. */
export function nextTradingDayAfter(value: ISODate): ISODate {
  let current = value;
  do {
    current = addDaysISO(current, 1);
  } while (!isTradingDay(current));
  return current;
}

/** Move forward `count` trading days after the starting date (weekends skipped). */
export function addTradingDaysAfter(start: ISODate, count: number): ISODate {
  let current = start;
  let done = 0;
  while (done < count) {
    current = addDaysISO(current, 1);
    if (isTradingDay(current)) done += 1;
  }
  return current;
}

/**
 * NWOG: registration is a Sunday; week 1 starts on the next Monday and the
 * 5/7/8-week expirations are the Fridays of those weeks.
 * Monday + 4 days + (weeks - 1) * 7.
 */
export function weeklyExpirationFromSunday(sunday: ISODate, weeks: number): ISODate {
  const monday = addDaysISO(sunday, 1);
  return addDaysISO(monday, 4 + (weeks - 1) * 7);
}

/** Whole calendar days from `from` to `to` (positive when `to` is later). */
export function calendarDaysBetween(from: ISODate, to: ISODate): number {
  return Math.round((parseISODate(to).getTime() - parseISODate(from).getTime()) / MS_PER_DAY);
}

export function shortDate(value: ISODate): string {
  const dt = parseISODate(value);
  return `${pad2(dt.getUTCDate())} ${MONTHS_SHORT[dt.getUTCMonth()]}`;
}

export function shortDateWithYear(value: ISODate): string {
  const dt = parseISODate(value);
  return `${shortDate(value)} ${dt.getUTCFullYear()}`;
}

export function longDate(value: ISODate): string {
  const dt = parseISODate(value);
  return `${WEEKDAYS_LONG[dt.getUTCDay()]}, ${pad2(dt.getUTCDate())} ${MONTHS_LONG[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}

export function weekdayName(value: ISODate): string {
  return WEEKDAYS_LONG[weekdayOf(value)];
}

export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Today's YYYY-MM-DD in the configured calendar timezone. It is evaluated
 * only when called (open, visibility change, action) — never on a timer.
 */
export function todayISOInTimeZone(timeZone: string, now: Date = new Date()): ISODate {
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const pick = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((part) => part.type === type)?.value ?? '';
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // fall through to the default calendar
  }
  if (zone !== DEFAULT_TIMEZONE) return todayISOInTimeZone(DEFAULT_TIMEZONE, now);
  return toISODate(now);
}

/** Parse "HH:MM" into { hours, minutes } or null when invalid. */
export function parseHHMM(value: string): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.test(value)
    ? value.match(/^(\d{1,2}):(\d{2})$/)
    : null;
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

/**
 * Today's YYYY-MM-DD in the America/New_York timezone. Evaluated only when
 * called — never on a timer.
 */
export function todayISOInNY(now: Date = new Date()): ISODate {
  return todayISOInTimeZone(NY_TIMEZONE, now);
}

/**
 * Returns true when the given wall-clock time (HH:MM) in New York has been
 * reached or passed on the given ISO date. Used for auto-register cutoffs.
 */
export function isAtOrAfterNYCutoff(isoDate: ISODate, hhmm: string, now: Date = new Date()): boolean {
  const cutoff = parseHHMM(hhmm);
  if (!cutoff) return false;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: NY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const pick = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');

  const nyYear = pick('year');
  const nyMonth = pick('month');
  const nyDay = pick('day');
  const nyHour = pick('hour');
  const nyMinute = pick('minute');

  const [dYear, dMonth, dDay] = isoDate.split('-').map(Number);
  if (nyYear !== dYear || nyMonth !== dMonth || nyDay !== dDay) return false;

  return nyHour > cutoff.hours || (nyHour === cutoff.hours && nyMinute >= cutoff.minutes);
}

/**
 * Every date from `start` (inclusive) to `end` (inclusive) as ISO strings.
 */
export function eachDayISO(start: ISODate, end: ISODate): ISODate[] {
  const out: ISODate[] = [];
  let current = start;
  while (current <= end) {
    out.push(current);
    current = addDaysISO(current, 1);
  }
  return out;
}

export function formatDateTimeInTimeZone(value: string | null | undefined, timeZone: string): string {
  if (!value) return 'Never';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return 'Never';
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(dt);
    const pick = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((part) => part.type === type)?.value ?? '';
    return `${pick('day')} ${pick('month')} ${pick('year')} · ${pick('hour')}:${pick('minute')}`;
  } catch {
    return dt.toISOString().slice(0, 16).replace('T', ' · ');
  }
}
