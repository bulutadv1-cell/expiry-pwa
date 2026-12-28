import {
  addDaysISO,
  addTradingDaysAfter,
  calendarDaysBetween,
  isSunday,
  isTradingDay,
  isValidISODate,
  isValidNdogRegistrationDate,
  nextTradingDayAfter,
  parseHHMM,
  shortDate,
  weekdayOf,
  weeklyExpirationFromSunday,
} from './dates';
import type { ISODate } from './dates';

export const KINDS = ['NDOG', 'NWOG', '1ST P.FVG', 'RTH/ORG'] as const;
export type Kind = (typeof KINDS)[number];

/**
 * Default rule constants (matching F:\expiration-bot-main\bot.py).
 * All are overridable from Settings and clamped to sane ranges.
 */
export const RTH_ORG_DEFAULT_TRADING_DAYS = 5;
export const NDOG_TRADING_DAYS_DEFAULT = 5;
export const PFVG_TRADING_DAYS_DEFAULT = 3;
export const NWOG_WEEKS_DEFAULT: [number, number, number] = [5, 7, 8];
export const MIN_RTH_ORG_TRADING_DAYS = 1;
export const MAX_TRADING_DAYS = 20;
export const MIN_NWOG_WEEK = 1;
export const MAX_NWOG_WEEK = 52;
export const AUTO_REGISTER_LOOKBACK_DEFAULT = 14;
export const MIN_AUTO_REGISTER_LOOKBACK = 1;
export const MAX_AUTO_REGISTER_LOOKBACK = 30;
export const NY_GAP_CUTOFF_DEFAULT = '18:00';
export const NY_SESSION_CUTOFF_DEFAULT = '09:30';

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

/** Canonical timezone — all date math, cutoffs, and display default to New York. */
export const DEFAULT_TIMEZONE = 'America/New_York';

export interface Settings {
  timezone: string;
  rthOrgTradingDays: number;
  ndogTradingDays: number;
  pfvgTradingDays: number;
  nwogWeeks: [number, number, number];
  autoRegisterLookbackDays: number;
  nyGapCutoff: string;
  nySessionCutoff: string;
  autoRegisterDue: boolean;
  autoDeleteExpired: boolean;
  sheetUrl: string;
  syncToken: string;
}

export const DEFAULT_SETTINGS: Settings = {
  timezone: DEFAULT_TIMEZONE,
  rthOrgTradingDays: RTH_ORG_DEFAULT_TRADING_DAYS,
  ndogTradingDays: NDOG_TRADING_DAYS_DEFAULT,
  pfvgTradingDays: PFVG_TRADING_DAYS_DEFAULT,
  nwogWeeks: NWOG_WEEKS_DEFAULT,
  autoRegisterLookbackDays: AUTO_REGISTER_LOOKBACK_DEFAULT,
  nyGapCutoff: NY_GAP_CUTOFF_DEFAULT,
  nySessionCutoff: NY_SESSION_CUTOFF_DEFAULT,
  autoRegisterDue: true,
  autoDeleteExpired: false,
  sheetUrl: '',
  syncToken: '',
};

export const TIMEZONE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'America/New_York', label: 'America/New_York — New York (default)' },
  { value: 'America/Chicago', label: 'America/Chicago — Chicago' },
  { value: 'Europe/London', label: 'Europe/London — London' },
  { value: 'Europe/Berlin', label: 'Europe/Berlin — Berlin' },
  { value: 'Asia/Tehran', label: 'Asia/Tehran — Iran' },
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
    short: `${PFVG_TRADING_DAYS_DEFAULT} trading days (incl. reg day)`,
    rule: `Expires ${PFVG_TRADING_DAYS_DEFAULT} trading days after registration, counting the registration day as day 1 (weekends and holidays skipped).`,
  },
  'RTH/ORG': {
    short: `${RTH_ORG_DEFAULT_TRADING_DAYS} trading days (incl. reg day)`,
    rule: `The registration date counts as day 1; expiration is on the ${RTH_ORG_DEFAULT_TRADING_DAYS}th trading day (configurable in Settings).`,
  },
};

export function kindRuleText(kind: Kind, settings: Settings): string {
  if (kind === 'NDOG') {
    return `Expires ${settings.ndogTradingDays} trading days after registration. START is the first trading day after registration.`;
  }
  if (kind === 'NWOG') {
    const [w5, w7, w8] = settings.nwogWeeks;
    return `Sundays only. Week 1 starts on the following Monday; expirations are the Fridays of weeks ${w5}, ${w7} and ${w8}.`;
  }
  if (kind === '1ST P.FVG') {
    const d = settings.pfvgTradingDays;
    return `Expires over ${d} trading days, counting the registration day as day 1 (weekends and holidays skipped).`;
  }
  // RTH/ORG
  const d = normalizeRthDays(settings.rthOrgTradingDays);
  return `The registration date counts as day 1; expiration falls on the ${d}th trading day (configurable in Settings).`;
}

export function kindShortRule(kind: Kind, settings: Settings): string {
  if (kind === 'NDOG') return `+${settings.ndogTradingDays} trading days`;
  if (kind === 'NWOG') {
    const [w5, w7, w8] = settings.nwogWeeks;
    return `${w5} · ${w7} · ${w8} weeks`;
  }
  if (kind === '1ST P.FVG') return `${settings.pfvgTradingDays} trading days (incl. reg day)`;
  return `${normalizeRthDays(settings.rthOrgTradingDays)} trading days (incl. reg day)`;
}

export function normalizeRthDays(value: number): number {
  if (!Number.isFinite(value)) return RTH_ORG_DEFAULT_TRADING_DAYS;
  return Math.min(MAX_TRADING_DAYS, Math.max(MIN_RTH_ORG_TRADING_DAYS, Math.trunc(value)));
}

export function normalizeNdogDays(value: number): number {
  if (!Number.isFinite(value)) return NDOG_TRADING_DAYS_DEFAULT;
  return Math.min(MAX_TRADING_DAYS, Math.max(MIN_RTH_ORG_TRADING_DAYS, Math.trunc(value)));
}

export function normalizePfvgDays(value: number): number {
  if (!Number.isFinite(value)) return PFVG_TRADING_DAYS_DEFAULT;
  return Math.min(MAX_TRADING_DAYS, Math.max(MIN_RTH_ORG_TRADING_DAYS, Math.trunc(value)));
}

/** @deprecated Use normalizeNdogDays or normalizePfvgDays instead. */
export const normalizeNdpfDays = normalizeNdogDays;

export function normalizeNwogWeeks(value: unknown): [number, number, number] {
  const defaultWeeks = [...NWOG_WEEKS_DEFAULT];
  if (!Array.isArray(value) || value.length !== 3) return defaultWeeks as [number, number, number];
  const weeks = value.map((v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(MAX_NWOG_WEEK, Math.max(MIN_NWOG_WEEK, Math.trunc(n))) : defaultWeeks[value.indexOf(v)];
  });
  return [weeks[0], weeks[1], weeks[2]] as [number, number, number];
}

export function normalizeAutoRegisterLookback(value: number): number {
  if (!Number.isFinite(value)) return AUTO_REGISTER_LOOKBACK_DEFAULT;
  return Math.min(MAX_AUTO_REGISTER_LOOKBACK, Math.max(MIN_AUTO_REGISTER_LOOKBACK, Math.trunc(value)));
}

export function normalizeCutoff(value: string, fallback: string): string {
  const parsed = typeof value === 'string' ? parseHHMM(value) : null;
  return parsed ? `${String(parsed.hours).padStart(2, '0')}:${String(parsed.minutes).padStart(2, '0')}` : fallback;
}

export function logicalKey(kind: Kind, registeredDate: ISODate): string {
  return `${kind}|${registeredDate}`;
}

export function validateRegistrationInput(kind: Kind, registeredDate: string): string | null {
  if (!isValidISODate(registeredDate)) return 'Enter a valid registration date.';
  if (kind === 'NWOG' && !isSunday(registeredDate)) return 'NWOG accepts Sundays only.';
  if (kind === 'NDOG') {
    const weekday = weekdayOf(registeredDate);
    if (weekday === 0) return 'NDOG accepts only Monday–Thursday (not Sunday).';
    if (weekday === 5 || weekday === 6) return 'NDOG accepts only Monday–Thursday (not weekends).';
    if (!isValidNdogRegistrationDate(registeredDate)) return 'NDOG accepts only Monday–Thursday (not weekends).';
  }
  if (kind === '1ST P.FVG' || kind === 'RTH/ORG') {
    if (!isTradingDay(registeredDate)) {
      const weekday = weekdayOf(registeredDate);
      if (weekday === 0 || weekday === 6) return 'Registration allowed only on weekdays (Monday–Friday).';
      return 'Registration not allowed on market holidays.';
    }
  }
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
  ndogTradingDays?: number,
  pfvgTradingDays?: number,
): ISODate {
  if (kind === 'NDOG') {
    return addTradingDaysAfter(registeredDate, ndogTradingDays ?? NDOG_TRADING_DAYS_DEFAULT);
  }
  if (kind === '1ST P.FVG') {
    const days = pfvgTradingDays ?? PFVG_TRADING_DAYS_DEFAULT;
    return addTradingDaysAfter(registeredDate, Math.max(0, days - 1));
  }
  const days = normalizeRthDays(rthOrgTradingDays);
  return addTradingDaysAfter(registeredDate, Math.max(0, days - 1));
}

/** Expiration for single-expiration kinds using full settings. */
export function singleExpirationForSettings(
  kind: Exclude<Kind, 'NWOG'>,
  registeredDate: ISODate,
  settings: Settings,
): ISODate {
  return singleExpirationFor(
    kind,
    registeredDate,
    settings.rthOrgTradingDays,
    settings.ndogTradingDays,
    settings.pfvgTradingDays,
  );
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
  ndogTradingDays?: number,
  pfvgTradingDays?: number,
  nwogWeeks: [number, number, number] = NWOG_WEEKS_DEFAULT,
): Registration {
  const base: Registration = {
    id,
    kind,
    registered_date: registeredDate,
    display_name: buildDisplayName(kind, registeredDate),
    updated_at: updatedAt,
  };

  if (kind === 'NWOG') {
    const [w5, w7, w8] = nwogWeeks;
    return {
      ...base,
      nwog_5_expiration: weeklyExpirationFromSunday(registeredDate, w5),
      nwog_7_expiration: weeklyExpirationFromSunday(registeredDate, w7),
      nwog_8_expiration: weeklyExpirationFromSunday(registeredDate, w8),
    };
  }

  return {
    ...base,
    ndog_expiration: singleExpirationFor(kind, registeredDate, rthOrgTradingDays, ndogTradingDays, pfvgTradingDays),
  };
}

/** Create a registration using full settings. */
export function createRegistrationWithSettings(
  kind: Kind,
  registeredDate: ISODate,
  settings: Settings,
  id: string = newId(),
  updatedAt: string = new Date().toISOString(),
): Registration {
  return createRegistration(
    kind,
    registeredDate,
    settings.rthOrgTradingDays,
    id,
    updatedAt,
    settings.ndogTradingDays,
    settings.pfvgTradingDays,
    settings.nwogWeeks,
  );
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
export function sanitizeRecord(
  raw: unknown,
  rthOrgTradingDays: number = RTH_ORG_DEFAULT_TRADING_DAYS,
  ndogTradingDays?: number,
  pfvgTradingDays?: number,
  nwogWeeks: [number, number, number] = NWOG_WEEKS_DEFAULT,
): Registration | null {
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
    const [w5, w7, w8] = nwogWeeks;
    return {
      id,
      kind,
      registered_date: registeredDate,
      display_name: displayName,
      nwog_5_expiration: isValidISODate(e5) ? e5 : weeklyExpirationFromSunday(registeredDate, w5),
      nwog_7_expiration: isValidISODate(e7) ? e7 : weeklyExpirationFromSunday(registeredDate, w7),
      nwog_8_expiration: isValidISODate(e8) ? e8 : weeklyExpirationFromSunday(registeredDate, w8),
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
      : singleExpirationFor(kind, registeredDate, rthOrgTradingDays, ndogTradingDays, pfvgTradingDays),
    updated_at: updatedAt,
  };
}

/** Sanitize using full settings. */
export function sanitizeRecordWithSettings(raw: unknown, settings: Settings): Registration | null {
  return sanitizeRecord(
    raw,
    settings.rthOrgTradingDays,
    settings.ndogTradingDays,
    settings.pfvgTradingDays,
    settings.nwogWeeks,
  );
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
    if (isTradingDay(current)) count += 1;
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

export function evaluateRegistration(
  record: Registration,
  today: ISODate,
  settings: Settings = DEFAULT_SETTINGS,
): RegistrationView {
  const rthDays = normalizeRthDays(settings.rthOrgTradingDays);
  const ndogDays = settings.ndogTradingDays;
  const pfvgDays = settings.pfvgTradingDays;
  const [w5, w7, w8] = settings.nwogWeeks;

  let legs: ExpirationLeg[];
  if (record.kind === 'NWOG') {
    // All three dates must be in the past before the registration is EXPIRED.
    legs = [
      buildLeg(
        'nwog_5_expiration',
        `${w5} WEEKS`,
        record.nwog_5_expiration ?? weeklyExpirationFromSunday(record.registered_date, w5),
        false,
        today,
      ),
      buildLeg(
        'nwog_7_expiration',
        `${w7} WEEKS`,
        record.nwog_7_expiration ?? weeklyExpirationFromSunday(record.registered_date, w7),
        false,
        today,
      ),
      buildLeg(
        'nwog_8_expiration',
        `${w8} WEEKS`,
        record.nwog_8_expiration ?? weeklyExpirationFromSunday(record.registered_date, w8),
        true,
        today,
      ),
    ];
  } else {
    const expiration =
      record.ndog_expiration ?? singleExpirationFor(record.kind, record.registered_date, rthDays, ndogDays, pfvgDays);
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

/** Model order used across the REGISTRATIONS list. */
const KIND_ORDER: Kind[] = ['NDOG', 'NWOG', 'RTH/ORG', '1ST P.FVG'];

function kindRank(kind: Kind): number {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
}

/**
 * Open registrations first, then expired ones at the end.
 * Inside each block records are grouped by model (NDOG, NWOG, RTH/ORG, 1ST P.FVG).
 * Open records sort by primary expiration (soonest first), then newest registration first.
 * Expired records sort by model, then by the last expiration date (newest first).
 */
export function sortViews(views: RegistrationView[]): RegistrationView[] {
  return [...views].sort((a, b) => {
    if (a.isExpired !== b.isExpired) return a.isExpired ? 1 : -1;
    const aRank = kindRank(a.record.kind);
    const bRank = kindRank(b.record.kind);
    if (aRank !== bRank) return aRank - bRank;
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

// ---------------------------------------------------------------------------
// Quick filter & sort controls for the REGISTRATIONS panel
// ---------------------------------------------------------------------------

export type StatusFilter = 'ALL' | 'ACTIVE' | 'EXPIRING_SOON';
export type SortDirection = 'asc' | 'desc';

export interface ListControls {
  kindFilter: 'ALL' | Kind;
  statusFilter: StatusFilter;
  sortDirection: SortDirection;
}

export const DEFAULT_LIST_CONTROLS: ListControls = {
  kindFilter: 'ALL',
  statusFilter: 'ALL',
  sortDirection: 'asc',
};

/** Collect every distinct kind present in the data (including any future kinds). */
export function collectKinds(views: RegistrationView[]): Kind[] {
  const seen = new Set<Kind>();
  for (const v of views) seen.add(v.record.kind);
  // Return in canonical order, then any extras alphabetically
  const canonical = KIND_ORDER.filter((k) => seen.has(k));
  const extras = [...seen].filter((k) => !KIND_ORDER.includes(k)).sort();
  return [...canonical, ...extras];
}

function matchesStatus(view: RegistrationView, status: StatusFilter): boolean {
  if (status === 'ALL') return true;
  if (status === 'ACTIVE') return !view.isExpired && view.status === 'ACTIVE';
  if (status === 'EXPIRING_SOON') return !view.isExpired && (view.status === 'EXPIRING_SOON' || view.status === 'EXPIRATION_DAY');
  return true;
}

/**
 * Pure function: filters and sorts views based on UI controls.
 * Sorts by nearest expiration, respecting sortDirection.
 * Does NOT mutate the input array.
 */
export function filterAndSortViews(views: RegistrationView[], controls: ListControls): RegistrationView[] {
  const filtered = views.filter((v) => {
    if (controls.kindFilter !== 'ALL' && v.record.kind !== controls.kindFilter) return false;
    if (!matchesStatus(v, controls.statusFilter)) return false;
    return true;
  });

  return filtered.sort((a, b) => {
    // Open first, then expired
    if (a.isExpired !== b.isExpired) return a.isExpired ? 1 : -1;
    // Nearest expiration
    const aDate = a.primaryLeg.date ?? '';
    const bDate = b.primaryLeg.date ?? '';
    let cmp = 0;
    if (!aDate && !bDate) cmp = 0;
    else if (!aDate) cmp = 1;
    else if (!bDate) cmp = -1;
    else cmp = aDate < bDate ? -1 : aDate > bDate ? 1 : 0;
    return controls.sortDirection === 'desc' ? -cmp : cmp;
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
  ndogTradingDays?: number,
  pfvgTradingDays?: number,
  nwogWeeks: [number, number, number] = NWOG_WEEKS_DEFAULT,
): RegistrationPreview {
  const preview = createRegistration(
    kind,
    registeredDate,
    rthOrgTradingDays,
    'preview',
    '',
    ndogTradingDays,
    pfvgTradingDays,
    nwogWeeks,
  );
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    rthOrgTradingDays,
    ndogTradingDays: ndogTradingDays ?? NDOG_TRADING_DAYS_DEFAULT,
    pfvgTradingDays: pfvgTradingDays ?? PFVG_TRADING_DAYS_DEFAULT,
    nwogWeeks,
  };
  const view = evaluateRegistration(preview, today, settings);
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

/** Preview using full settings. */
export function previewRegistrationWithSettings(
  kind: Kind,
  registeredDate: ISODate,
  settings: Settings,
  today: ISODate,
): RegistrationPreview {
  return previewRegistration(
    kind,
    registeredDate,
    settings.rthOrgTradingDays,
    today,
    settings.ndogTradingDays,
    settings.pfvgTradingDays,
    settings.nwogWeeks,
  );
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
