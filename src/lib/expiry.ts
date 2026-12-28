import {
  addDaysISO,
  addTradingDaysAfter,
  calendarDaysBetween,
  isSunday,
  isValidISODate,
  nextTradingDayAfter,
  shortDate,
  weekdayOf,
  weeklyExpirationFromSunday,
} from './dates';
import type { ISODate } from './dates';

export const KINDS = ['NDOG', 'NWOG', '1ST P.FVG', 'RTH/ORG'] as const;
export type Kind = (typeof KINDS)[number];

/**
 * RTH/ORG rule: number of trading days after the registration (key) day.
 * Default 3, matching F:\expiration-bot-main\bot.py. It can also be changed
 * at runtime from Settings, which recalculates existing RTH/ORG records.
 */
export const RTH_ORG_DEFAULT_TRADING_DAYS = 3;
export const MIN_RTH_ORG_TRADING_DAYS = 1;
export const MAX_RTH_ORG_TRADING_DAYS = 10;

/** Fields persisted locally and in Google Sheets (plus updated_at for sync). */
export interface Registration {
  id: string;
  kind: Kind;
  registered_date: ISODate;
  display_name: string;
  ndog_expiration?: ISODate; // NDOG, 1ST P.FVG, RTH/ORG
  nwog_5_expiration?: ISODate;
  nwog_7_expiration?: ISODate;
  nwog_8_expiration?: ISODate;
  updated_at: string;
}

export const DEFAULT_TIMEZONE = 'Asia/Tehran';

export interface Settings {
  timezone: string;
  rthOrgTradingDays: number;
  autoDeleteExpired: boolean;
  sheetUrl: string;
  syncToken: string;
}

export const DEFAULT_SETTINGS: Settings = {
  timezone: DEFAULT_TIMEZONE,
  rthOrgTradingDays: RTH_ORG_DEFAULT_TRADING_DAYS,
  autoDeleteExpired: false,
  sheetUrl: '',
  syncToken: '',
};

export const TIMEZONE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'Asia/Tehran', label: 'Asia/Tehran — Iran' },
  { value: 'America/New_York', label: 'America/New_York — New York' },
  { value: 'America/Chicago', label: 'America/Chicago — Chicago' },
  { value: 'Europe/London', label: 'Europe/London — London' },
  { value: 'Europe/Berlin', label: 'Europe/Berlin — Berlin' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai — Dubai' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo — Tokyo' },
  { value: 'UTC', label: 'UTC' },
];

export const KIND_RULES: Record<Kind, { short: string; rule: string }> = {
  NDOG: {
    short: '+5 trading days',
    rule: 'Expires 5 trading days after registration. START is the first trading day after registration.',
  },
  NWOG: {
    short: '5 · 7 · 8 weeks',
    rule: 'Sundays only. Week 1 starts on the following Monday; expirations are the Fridays of weeks 5, 7 and 8.',
  },
  '1ST P.FVG': {
    short: '2 trading days after',
    rule: 'Expires 2 trading days after registration (weekends skipped).',
  },
  'RTH/ORG': {
    short: 'Key day + trading days',
    rule: 'The registration date is the key day; expiration is a fixed number of trading days later.',
  },
};

export function kindRuleText(kind: Kind, rthOrgTradingDays: number): string {
  if (kind === 'RTH/ORG') {
    return `The registration date is the key day; expiration is ${normalizeRthDays(rthOrgTradingDays)} trading days later (configurable in Settings).`;
  }
  return KIND_RULES[kind].rule;
}

export function kindShortRule(kind: Kind, rthOrgTradingDays: number): string {
  if (kind === 'RTH/ORG') return `Key day + ${normalizeRthDays(rthOrgTradingDays)} trading days`;
  return KIND_RULES[kind].short;
}

export function normalizeRthDays(value: number): number {
  if (!Number.isFinite(value)) return RTH_ORG_DEFAULT_TRADING_DAYS;
  return Math.min(MAX_RTH_ORG_TRADING_DAYS, Math.max(MIN_RTH_ORG_TRADING_DAYS, Math.trunc(value)));
}

export function logicalKey(kind: Kind, registeredDate: ISODate): string {
  return `${kind}|${registeredDate}`;
}

export function validateRegistrationInput(kind: Kind, registeredDate: string): string | null {
  if (!isValidISODate(registeredDate)) return 'Enter a valid registration date.';
  if (kind === 'NWOG' && !isSunday(registeredDate)) return 'NWOG accepts Sundays only.';
  return null;
}

export function buildDisplayName(kind: Kind, registeredDate: ISODate): string {
  return `${kind} ${shortDate(registeredDate)}`;
}

/** Expiration for single-expiration kinds. NWOG is handled separately. */
export function singleExpirationFor(
  kind: Exclude<Kind, 'NWOG'>,
  registeredDate: ISODate,
  rthOrgTradingDays: number = RTH_ORG_DEFAULT_TRADING_DAYS,
): ISODate {
  if (kind === 'NDOG') return addTradingDaysAfter(registeredDate, 5);
  if (kind === '1ST P.FVG') return addTradingDaysAfter(registeredDate, 2);
  return addTradingDaysAfter(registeredDate, normalizeRthDays(rthOrgTradingDays));
}

export function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to the random id below
  }
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createRegistration(
  kind: Kind,
  registeredDate: ISODate,
  rthOrgTradingDays: number = RTH_ORG_DEFAULT_TRADING_DAYS,
  id: string = newId(),
  updatedAt: string = new Date().toISOString(),
): Registration {
  const base: Registration = {
    id,
    kind,
    registered_date: registeredDate,
    display_name: buildDisplayName(kind, registeredDate),
    updated_at: updatedAt,
  };

  if (kind === 'NWOG') {
    return {
      ...base,
      nwog_5_expiration: weeklyExpirationFromSunday(registeredDate, 5),
      nwog_7_expiration: weeklyExpirationFromSunday(registeredDate, 7),
      nwog_8_expiration: weeklyExpirationFromSunday(registeredDate, 8),
    };
  }

  return {
    ...base,
    ndog_expiration: singleExpirationFor(kind, registeredDate, rthOrgTradingDays),
  };
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value.trim() : String(value).trim();
}

function asKind(value: unknown): Kind | null {
  return KINDS.includes(value as Kind) ? (value as Kind) : null;
}

/**
 * Validate and normalize a record coming from localStorage, the sync queue,
 * or Google Sheets. Missing expiration fields are derived from the rule.
 */
export function sanitizeRecord(raw: unknown, rthOrgTradingDays: number): Registration | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;

  const id = text(candidate.id);
  const kind = asKind(candidate.kind);
  const registeredDate = text(candidate.registered_date);
  if (!id || !kind || !isValidISODate(registeredDate)) return null;
  if (kind === 'NWOG' && !isSunday(registeredDate)) return null;

  const displayName = text(candidate.display_name) || buildDisplayName(kind, registeredDate);
  const updatedAt = text(candidate.updated_at);

  if (kind === 'NWOG') {
    const e5 = text(candidate.nwog_5_expiration);
    const e7 = text(candidate.nwog_7_expiration);
    const e8 = text(candidate.nwog_8_expiration);
    return {
      id,
      kind,
      registered_date: registeredDate,
      display_name: displayName,
      nwog_5_expiration: isValidISODate(e5) ? e5 : weeklyExpirationFromSunday(registeredDate, 5),
      nwog_7_expiration: isValidISODate(e7) ? e7 : weeklyExpirationFromSunday(registeredDate, 7),
      nwog_8_expiration: isValidISODate(e8) ? e8 : weeklyExpirationFromSunday(registeredDate, 8),
      updated_at: updatedAt,
    };
  }

  const storedExpiration = text(candidate.ndog_expiration);
  return {
    id,
    kind,
    registered_date: registeredDate,
    display_name: displayName,
    ndog_expiration: isValidISODate(storedExpiration)
      ? storedExpiration
      : singleExpirationFor(kind, registeredDate, rthOrgTradingDays),
    updated_at: updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Status & countdown
// ---------------------------------------------------------------------------

export type ExpirationStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRATION_DAY' | 'EXPIRED';

export const STATUS_LABEL: Record<ExpirationStatus, string> = {
  ACTIVE: 'ACTIVE',
  EXPIRING_SOON: 'EXPIRING SOON',
  EXPIRATION_DAY: 'EXPIRATION DAY',
  EXPIRED: 'EXPIRED',
};

/** Trading days remaining: counts trading days in (today, expiration]. */
export function tradingDaysRemaining(expiration: ISODate, today: ISODate): number {
  if (today >= expiration) return 0;
  let current = today;
  let count = 0;
  while (current < expiration) {
    current = addDaysISO(current, 1);
    if (weekdayOf(current) >= 1 && weekdayOf(current) <= 5) count += 1;
  }
  return count;
}

export function calendarDaysRemaining(expiration: ISODate, today: ISODate): number {
  if (today >= expiration) return 0;
  return calendarDaysBetween(today, expiration);
}

export function statusForExpiration(expiration: ISODate, today: ISODate): ExpirationStatus {
  if (today > expiration) return 'EXPIRED';
  if (today === expiration) return 'EXPIRATION_DAY';
  return tradingDaysRemaining(expiration, today) <= 1 ? 'EXPIRING_SOON' : 'ACTIVE';
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 'S'}`;
}

export function countdownPhrases(
  status: ExpirationStatus,
  tradingLeft: number,
  calendarLeft: number,
): { primary: string; secondary: string | null } {
  if (status === 'EXPIRED') return { primary: 'NO LONGER VALID', secondary: null };
  if (status === 'EXPIRATION_DAY') return { primary: 'EXPIRES TODAY', secondary: null };
  return {
    primary: `${plural(tradingLeft, 'TRADING DAY')} LEFT`,
    secondary: `${plural(calendarLeft, 'CALENDAR DAY')} LEFT`,
  };
}

export type LegField =
  | 'ndog_expiration'
  | 'nwog_5_expiration'
  | 'nwog_7_expiration'
  | 'nwog_8_expiration';

export interface ExpirationLeg {
  field: LegField;
  label: string; // 'EXPIRATION' for single kinds, otherwise '5 WEEKS' / '7 WEEKS' / '8 WEEKS'
  date: ISODate;
  status: ExpirationStatus;
  statusLabel: string;
  tradingLeft: number;
  calendarLeft: number;
  countdownPrimary: string;
  countdownSecondary: string | null;
  isFinal: boolean;
  isExpired: boolean;
}

export interface RegistrationView {
  record: Registration;
  legs: ExpirationLeg[];
  primaryLeg: ExpirationLeg;
  status: ExpirationStatus;
  statusLabel: string;
  tradingLeft: number;
  calendarLeft: number;
  countdownPrimary: string;
  countdownSecondary: string | null;
  isExpired: boolean;
  nextDate: ISODate | null;
  startDate: ISODate | null;
  weekOneStart: ISODate | null;
  totalTradingDays: number;
  progress: number; // 0..1, trading-day progress toward the primary expiration
}

function buildLeg(
  field: LegField,
  label: string,
  date: ISODate,
  isFinal: boolean,
  today: ISODate,
): ExpirationLeg {
  const status = statusForExpiration(date, today);
  const tradingLeft = tradingDaysRemaining(date, today);
  const calendarLeft = calendarDaysRemaining(date, today);
  const phrases = countdownPhrases(status, tradingLeft, calendarLeft);
  return {
    field,
    label,
    date,
    status,
    statusLabel: STATUS_LABEL[status],
    tradingLeft,
    calendarLeft,
    countdownPrimary: phrases.primary,
    countdownSecondary: phrases.secondary,
    isFinal,
    isExpired: status === 'EXPIRED',
  };
}

export function evaluateRegistration(record: Registration, today: ISODate): RegistrationView {
  const rthDays = RTH_ORG_DEFAULT_TRADING_DAYS;

  let legs: ExpirationLeg[];
  if (record.kind === 'NWOG') {
    // All three dates must be in the past before the registration is EXPIRED.
    legs = [
      buildLeg(
        'nwog_5_expiration',
        '5 WEEKS',
        record.nwog_5_expiration ?? weeklyExpirationFromSunday(record.registered_date, 5),
        false,
        today,
      ),
      buildLeg(
        'nwog_7_expiration',
        '7 WEEKS',
        record.nwog_7_expiration ?? weeklyExpirationFromSunday(record.registered_date, 7),
        false,
        today,
      ),
      buildLeg(
        'nwog_8_expiration',
        '8 WEEKS',
        record.nwog_8_expiration ?? weeklyExpirationFromSunday(record.registered_date, 8),
        true,
        today,
      ),
    ];
  } else {
    const expiration =
      record.ndog_expiration ?? singleExpirationFor(record.kind, record.registered_date, rthDays);
    legs = [buildLeg('ndog_expiration', 'EXPIRATION', expiration, true, today)];
  }

  const isExpired =
    record.kind === 'NWOG'
      ? legs.every((leg) => leg.isExpired)
      : legs[0].isExpired;

  // For NWOG the overall status follows the next leg that has not expired yet.
  // Once the 5-week leg passes, the 7-week leg becomes the primary countdown.
  const primaryLeg = isExpired ? legs[legs.length - 1] : (legs.find((leg) => !leg.isExpired) ?? legs[legs.length - 1]);
  const status: ExpirationStatus = isExpired ? 'EXPIRED' : primaryLeg.status;
  const countdown = countdownPhrases(status, primaryLeg.tradingLeft, primaryLeg.calendarLeft);

  // Progress runs from the start of the active leg's window to its expiration.
  // For NWOG each leg starts where the previous leg ended (or at registration
  // for the 5-week leg), so the bar resets cleanly for 7-week and 8-week legs.
  let windowStart = record.registered_date;
  if (record.kind === 'NWOG') {
    const primaryIndex = legs.findIndex((leg) => leg.field === primaryLeg.field);
    if (primaryIndex > 0) windowStart = legs[primaryIndex - 1].date;
  }
  const totalTradingDays = tradingDaysRemaining(primaryLeg.date, windowStart);
  const progress =
    totalTradingDays > 0
      ? Math.min(1, Math.max(0, 1 - primaryLeg.tradingLeft / totalTradingDays))
      : 1;

  return {
    record,
    legs,
    primaryLeg,
    status,
    statusLabel: STATUS_LABEL[status],
    tradingLeft: primaryLeg.tradingLeft,
    calendarLeft: primaryLeg.calendarLeft,
    countdownPrimary: countdown.primary,
    countdownSecondary: countdown.secondary,
    isExpired,
    nextDate: isExpired ? null : primaryLeg.date,
    startDate: record.kind === 'NDOG' ? nextTradingDayAfter(record.registered_date) : null,
    weekOneStart: record.kind === 'NWOG' ? addDaysISO(record.registered_date, 1) : null,
    totalTradingDays,
    progress,
  };
}

export interface StatusCounts {
  active: number;
  expiringSoon: number;
  expirationDay: number;
  expired: number;
  open: number;
  total: number;
}

export function countByStatus(views: RegistrationView[]): StatusCounts {
  const counts: StatusCounts = {
    active: 0,
    expiringSoon: 0,
    expirationDay: 0,
    expired: 0,
    open: 0,
    total: views.length,
  };
  for (const view of views) {
    if (view.status === 'ACTIVE') counts.active += 1;
    else if (view.status === 'EXPIRING_SOON') counts.expiringSoon += 1;
    else if (view.status === 'EXPIRATION_DAY') counts.expirationDay += 1;
    else counts.expired += 1;
    if (!view.isExpired) counts.open += 1;
  }
  return counts;
}

/** Open registrations first by next expiration; expired ones at the end, newest first. */
export function sortViews(views: RegistrationView[]): RegistrationView[] {
  return [...views].sort((a, b) => {
    if (a.isExpired !== b.isExpired) return a.isExpired ? 1 : -1;
    if (!a.isExpired) {
      const aDate = a.primaryLeg.date;
      const bDate = b.primaryLeg.date;
      if (aDate !== bDate) return aDate < bDate ? -1 : 1;
      return a.record.registered_date < b.record.registered_date ? 1 : -1;
    }
    const aLast = a.legs[a.legs.length - 1].date;
    const bLast = b.legs[b.legs.length - 1].date;
    if (aLast !== bLast) return aLast > bLast ? -1 : 1;
    return 0;
  });
}

export interface PreviewLeg {
  label: string;
  date: ISODate;
  status: ExpirationStatus;
  statusLabel: string;
}

export interface RegistrationPreview {
  legs: PreviewLeg[];
  overallStatus: ExpirationStatus;
  isExpired: boolean;
}

export function previewRegistration(
  kind: Kind,
  registeredDate: ISODate,
  rthOrgTradingDays: number,
  today: ISODate,
): RegistrationPreview {
  const preview = createRegistration(kind, registeredDate, rthOrgTradingDays, 'preview', '');
  const view = evaluateRegistration(preview, today);
  return {
    legs: view.legs.map((leg) => ({
      label: kind === 'NWOG' ? leg.label : 'EXPIRATION',
      date: leg.date,
      status: leg.status,
      statusLabel: leg.statusLabel,
    })),
    overallStatus: view.status,
    isExpired: view.isExpired,
  };
}

// ---------------------------------------------------------------------------
// Expiration radar (next 8 weeks)
// ---------------------------------------------------------------------------

export interface RadarEvent {
  id: string;
  registrationId: string;
  name: string;
  kind: Kind;
  legLabel: string;
  date: ISODate;
  status: ExpirationStatus;
  urgent: boolean; // EXPIRING SOON or EXPIRATION DAY → orange alert indicator
  tradingLeft: number;
  calendarLeft: number;
}

export interface RadarBucket {
  start: ISODate;
  label: string;
  count: number;
  urgent: boolean;
}

export interface RadarData {
  buckets: RadarBucket[];
  maxCount: number;
  upcomingCount: number;
  laterCount: number;
  events: RadarEvent[];
}

export function collectUpcomingEvents(views: RegistrationView[], today: ISODate): RadarEvent[] {
  const events: RadarEvent[] = [];
  for (const view of views) {
    for (const leg of view.legs) {
      if (leg.date < today) continue;
      events.push({
        id: `${view.record.id}:${leg.field}`,
        registrationId: view.record.id,
        name: view.record.display_name,
        kind: view.record.kind,
        legLabel: view.record.kind === 'NWOG' ? leg.label : '',
        date: leg.date,
        status: leg.status,
        urgent: leg.status === 'EXPIRING_SOON' || leg.status === 'EXPIRATION_DAY',
        tradingLeft: leg.tradingLeft,
        calendarLeft: leg.calendarLeft,
      });
    }
  }
  return events.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function buildWeeklyRadar(
  views: RegistrationView[],
  today: ISODate,
  weeks: number = 8,
): RadarData {
  const events = collectUpcomingEvents(views, today);

  // Week buckets start on Monday. JS weekday: Sunday = 0.
  const weekday = weekdayOf(today);
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
  const firstMonday = addDaysISO(today, mondayOffset);
  const rangeEnd = addDaysISO(firstMonday, weeks * 7);

  const buckets: RadarBucket[] = Array.from({ length: weeks }, (_, index) => {
    const start = addDaysISO(firstMonday, index * 7);
    return { start, label: shortDate(start), count: 0, urgent: false };
  });

  let laterCount = 0;
  for (const event of events) {
    if (event.date >= rangeEnd) {
      laterCount += 1;
      continue;
    }
    const bucket = buckets.find(
      (item) => event.date >= item.start && event.date < addDaysISO(item.start, 7),
    );
    if (!bucket) continue;
    bucket.count += 1;
    if (event.urgent) bucket.urgent = true;
  }

  const maxCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  return {
    buckets,
    maxCount,
    upcomingCount: events.length,
    laterCount,
    events,
  };
}
