import { describe, expect, it } from 'vitest';
import {
  addDaysISO,
  addTradingDaysAfter,
  isTradingDay,
  nextTradingDayAfter,
  shortDate,
  todayISOInTimeZone,
  weeklyExpirationFromSunday,
} from './dates';
import {
  buildDisplayName,
  buildWeeklyRadar,
  calendarDaysRemaining,
  collectKinds,
  countByStatus,
  createRegistration,
  DEFAULT_LIST_CONTROLS,
  evaluateRegistration,
  filterAndSortViews,
  logicalKey,
  previewRegistration,
  singleExpirationFor,
  sortViews,
  statusForExpiration,
  tradingDaysRemaining,
  validateRegistrationInput,
} from './expiry';
import type { ListControls, Registration } from './expiry';

describe('trading day math', () => {
  it('treats Monday–Friday as trading days and weekends as non-trading', () => {
    expect(isTradingDay('2026-08-17')).toBe(true); // Monday
    expect(isTradingDay('2026-08-21')).toBe(true); // Friday
    expect(isTradingDay('2026-08-22')).toBe(false); // Saturday
    expect(isTradingDay('2026-08-23')).toBe(false); // Sunday
  });

  it('skips weekends when adding trading days', () => {
    expect(addTradingDaysAfter('2026-08-21', 1)).toBe('2026-08-24'); // Fri + 1 = Mon
    expect(addTradingDaysAfter('2026-08-18', 5)).toBe('2026-08-25'); // Tue + 5 = next Tue
    expect(nextTradingDayAfter('2026-08-21')).toBe('2026-08-24');
    expect(nextTradingDayAfter('2026-08-18')).toBe('2026-08-19');
  });

  it('computes NWOG weekly expirations on Fridays', () => {
    const sunday = '2026-08-16';
    expect(weeklyExpirationFromSunday(sunday, 5)).toBe('2026-09-18');
    expect(weeklyExpirationFromSunday(sunday, 7)).toBe('2026-10-02');
    expect(weeklyExpirationFromSunday(sunday, 8)).toBe('2026-10-09');
  });
});

describe('expiration rules', () => {
  it('NDOG expires 5 trading days after registration', () => {
    expect(singleExpirationFor('NDOG', '2026-08-18')).toBe('2026-08-25'); // 5 trading days, registered date NOT included
    const record = createRegistration('NDOG', '2026-08-18', 3, 'id-1', '2026-08-18T10:00:00.000Z');
    expect(record.ndog_expiration).toBe('2026-08-25');
    expect(record.display_name).toBe('NDOG 18 AUG');
    const view = evaluateRegistration(record, '2026-08-18');
    expect(view.startDate).toBe('2026-08-19');
    expect(view.status).toBe('ACTIVE');
    expect(view.tradingLeft).toBe(5);
    expect(view.calendarLeft).toBe(7);
  });

  it('1ST P.FVG expires over 3 trading days counting the registration day as day 1', () => {
    // PFVG_TRADING_DAYS_DEFAULT = 3 -> addTradingDaysAfter(regDate, 2)
    // Aug 18 Tue + 2 trading days = Aug 20 Thu
    expect(singleExpirationFor('1ST P.FVG', '2026-08-18')).toBe('2026-08-20');
    // Aug 20 Thu + 2 trading days = Aug 24 Mon
    expect(singleExpirationFor('1ST P.FVG', '2026-08-20')).toBe('2026-08-24');
  });

  it('RTH/ORG defaults to 5 trading days (incl. reg day) and accepts a configurable count', () => {
    // RTH_ORG_DEFAULT_TRADING_DAYS = 5 -> addTradingDaysAfter(regDate, 4)
    // Aug 18 Tue + 4 trading days = Aug 24 Mon
    expect(singleExpirationFor('RTH/ORG', '2026-08-18')).toBe('2026-08-24');
    // explicit 5 -> same result
    expect(singleExpirationFor('RTH/ORG', '2026-08-18', 5)).toBe('2026-08-24');
    const custom = createRegistration('RTH/ORG', '2026-08-18', 5, 'id-2', '');
    expect(custom.ndog_expiration).toBe('2026-08-24');
  });

  it('NWOG requires a Sunday and stores 5/7/8-week expirations', () => {
    expect(validateRegistrationInput('NWOG', '2026-08-16')).toBeNull();
    expect(validateRegistrationInput('NWOG', '2026-08-17')).toMatch(/Sundays only/);
    const record = createRegistration('NWOG', '2026-08-16', 3, 'id-3', '');
    expect(record.nwog_5_expiration).toBe('2026-09-18');
    expect(record.nwog_7_expiration).toBe('2026-10-02');
    expect(record.nwog_8_expiration).toBe('2026-10-09');
    expect(record.ndog_expiration).toBeUndefined();
    expect(record.display_name).toBe('NWOG 16 AUG');
  });

  it('rejects malformed dates and builds a logical unique key', () => {
    expect(validateRegistrationInput('NDOG', '2026-02-30')).toMatch(/valid/);
    expect(validateRegistrationInput('NDOG', '')).toMatch(/valid/);
    expect(logicalKey('NDOG', '2026-08-18')).toBe('NDOG|2026-08-18');
    expect(buildDisplayName('RTH/ORG', '2026-08-18')).toBe('RTH/ORG 18 AUG');
  });

  it('rejects NDOG registration on Friday, weekend', () => {
    // Friday (weekday === 5)
    expect(validateRegistrationInput('NDOG', '2026-08-21')).toBe('NDOG accepts only Monday–Thursday (not weekends).');
    // Weekend - Saturday (weekday 6)
    expect(validateRegistrationInput('NDOG', '2026-08-22')).toBe('NDOG accepts only Monday–Thursday (not weekends).');
    // Sunday (weekday 0)
    expect(validateRegistrationInput('NDOG', '2026-08-23')).toBe('NDOG accepts only Monday–Thursday (not Sunday).');
  });
});

describe('status and countdown', () => {
  const expiration = '2026-08-21'; // Friday

  it('maps dates to ACTIVE / EXPIRING SOON / EXPIRATION DAY / EXPIRED', () => {
    expect(tradingDaysRemaining(expiration, '2026-08-17')).toBe(4);
    expect(statusForExpiration(expiration, '2026-08-17')).toBe('ACTIVE');
    expect(statusForExpiration(expiration, '2026-08-20')).toBe('EXPIRING_SOON');
    expect(tradingDaysRemaining(expiration, '2026-08-20')).toBe(1);
    expect(statusForExpiration(expiration, '2026-08-21')).toBe('EXPIRATION_DAY');
    expect(statusForExpiration(expiration, '2026-08-22')).toBe('EXPIRED');
  });

  it('counts calendar days and returns zero at/after expiration', () => {
    expect(calendarDaysRemaining(expiration, '2026-08-17')).toBe(4);
    expect(calendarDaysRemaining(expiration, '2026-08-21')).toBe(0);
    expect(calendarDaysRemaining(expiration, '2026-08-25')).toBe(0);
  });

  it('produces EXPIRES TODAY and NO LONGER VALID countdown phrases', () => {
    const record = createRegistration('NDOG', '2026-08-18', 3, 'id', '');
    const day = evaluateRegistration(record, '2026-08-25');
    expect(day.countdownPrimary).toBe('EXPIRES TODAY');
    expect(day.countdownSecondary).toBeNull();
    const expired = evaluateRegistration(record, '2026-08-26');
    expect(expired.countdownPrimary).toBe('NO LONGER VALID');
    const soon = evaluateRegistration(record, '2026-08-24');
    expect(soon.status).toBe('EXPIRING_SOON');
    expect(soon.countdownPrimary).toBe('1 TRADING DAY LEFT');
    expect(soon.countdownSecondary).toBe('1 CALENDAR DAY LEFT');
  });

  it('marks NWOG expired only after all three dates have passed', () => {
    const record = createRegistration('NWOG', '2026-08-16', 3, 'nwog', '');
    const leg5Day = evaluateRegistration(record, '2026-09-18');
    expect(leg5Day.status).toBe('EXPIRATION_DAY');
    expect(leg5Day.isExpired).toBe(false);
    expect(leg5Day.primaryLeg.label).toBe('5 WEEKS');

    const between = evaluateRegistration(record, '2026-09-19');
    expect(between.isExpired).toBe(false);
    expect(between.status).toBe('ACTIVE');
    expect(between.primaryLeg.label).toBe('7 WEEKS');

    const eightWeekDay = evaluateRegistration(record, '2026-10-09');
    expect(eightWeekDay.status).toBe('EXPIRATION_DAY');
    expect(eightWeekDay.isExpired).toBe(false);

    const expired = evaluateRegistration(record, '2026-10-12');
    expect(expired.status).toBe('EXPIRED');
    expect(expired.isExpired).toBe(true);
    expect(expired.countdownPrimary).toBe('NO LONGER VALID');
    expect(expired.legs.every((leg) => leg.isExpired)).toBe(true);
  });

  it('tracks progress from the start of each active leg window', () => {
    const ndog = createRegistration('NDOG', '2026-08-18', 3, 'p1', ''); // expires Aug 25
    const ndogView = evaluateRegistration(ndog, '2026-08-20'); // 3 of 5 trading days left
    expect(ndogView.tradingLeft).toBe(3);
    expect(ndogView.totalTradingDays).toBe(5);
    expect(ndogView.progress).toBeCloseTo(0.4, 5);

    const nwog = createRegistration('NWOG', '2026-08-16', 3, 'p2', '');
    const firstLeg = evaluateRegistration(nwog, '2026-09-17'); // 1 of 24 trading days left (Labor Day Sep 7 excluded)
    expect(firstLeg.primaryLeg.label).toBe('5 WEEKS');
    expect(firstLeg.progress).toBeCloseTo(23 / 24, 5);

    const secondLeg = evaluateRegistration(nwog, '2026-09-21'); // 9 of 10 trading days left
    expect(secondLeg.primaryLeg.label).toBe('7 WEEKS');
    expect(secondLeg.totalTradingDays).toBe(10);
    expect(secondLeg.progress).toBeCloseTo(0.1, 5);

    const thirdLeg = evaluateRegistration(nwog, '2026-10-05'); // 4 of 5 trading days left
    expect(thirdLeg.primaryLeg.label).toBe('8 WEEKS');
    expect(thirdLeg.totalTradingDays).toBe(5);
    expect(thirdLeg.progress).toBeCloseTo(0.2, 5);
  });

  it('counts statuses across registrations', () => {
    const rows: Registration[] = [
      createRegistration('NDOG', '2026-08-18', 3, 'a', ''), // expires Aug 25
      createRegistration('1ST P.FVG', '2026-08-19', 3, 'b', ''), // expires Aug 21
      createRegistration('NWOG', '2026-06-07', 3, 'c', ''), // all legs expired by Aug 22
    ];
    const views = rows.map((row) => evaluateRegistration(row, '2026-08-20'));
    const counts = countByStatus(views);
    expect(counts.total).toBe(3);
    expect(counts.active).toBe(1);
    expect(counts.expiringSoon).toBe(1);
    expect(counts.expirationDay).toBe(0);
    expect(counts.expired).toBe(1);
    expect(counts.open).toBe(2);
  });

  it('tradingDaysRemaining skips market holidays (e.g. Christmas 2026-12-25)', () => {
    // 1ST P.FVG registered Wed Dec 23, expires Mon Dec 28 (3 trading days incl. reg day)
    // Trading days in (Dec 23, Dec 28]: Dec 24 Thu, Dec 25 Fri=HOLIDAY(skip), Dec 28 Mon = 2
    expect(tradingDaysRemaining('2026-12-28', '2026-12-23')).toBe(2);
    // From Dec 24: only Dec 28 is a trading day before expiration = 1
    expect(tradingDaysRemaining('2026-12-28', '2026-12-24')).toBe(1);
    // Dec 25 is Christmas (Friday holiday): next trading day is Dec 28 = 1
    expect(tradingDaysRemaining('2026-12-28', '2026-12-25')).toBe(1);
    // Dec 26 Sat: only Dec 28 = 1
    expect(tradingDaysRemaining('2026-12-28', '2026-12-26')).toBe(1);
    // Dec 28 === expiration → 0
    expect(tradingDaysRemaining('2026-12-28', '2026-12-28')).toBe(0);
  });

  it('statusForExpiration handles holiday week correctly for 1ST P.FVG', () => {
    // Expiration on Mon Dec 28 (registered Dec 23 with PFVG=3)
    expect(statusForExpiration('2026-12-28', '2026-12-23')).toBe('ACTIVE');
    expect(statusForExpiration('2026-12-28', '2026-12-24')).toBe('EXPIRING_SOON');
    expect(statusForExpiration('2026-12-28', '2026-12-25')).toBe('EXPIRING_SOON');
    expect(statusForExpiration('2026-12-28', '2026-12-28')).toBe('EXPIRATION_DAY');
    expect(statusForExpiration('2026-12-28', '2026-12-29')).toBe('EXPIRED');
  });
});

describe('preview and radar', () => {
  it('previews NWOG legs with statuses', () => {
    const preview = previewRegistration('NWOG', '2026-08-16', 3, '2026-09-17');
    expect(preview.legs.map((leg) => leg.label)).toEqual(['5 WEEKS', '7 WEEKS', '8 WEEKS']);
    expect(preview.legs[0].status).toBe('EXPIRING_SOON');
    expect(preview.overallStatus).toBe('EXPIRING_SOON');
    expect(preview.isExpired).toBe(false);
  });

  it('buckets upcoming expirations into weekly radar bars with urgent flags', () => {
    const ndog = createRegistration('NDOG', '2026-08-18', 3, 'a', ''); // Aug 25
    const nwog = createRegistration('NWOG', '2026-08-16', 3, 'b', ''); // Sep 18 / Oct 2 / Oct 9
    const today = '2026-08-24'; // Monday: NDOG has exactly 1 trading day left
    const views = [ndog, nwog].map((row) => evaluateRegistration(row, today));
    const radar = buildWeeklyRadar(views, today, 8);
    expect(radar.buckets).toHaveLength(8);
    expect(radar.upcomingCount).toBe(4);
    expect(radar.laterCount).toBe(0);
    expect(radar.buckets[0].count).toBe(1); // NDOG 25 Aug in week of 24 Aug
    expect(radar.buckets[0].urgent).toBe(true);
    expect(radar.buckets[3].count).toBe(1); // NWOG 5 weeks (18 Sep)
    expect(radar.buckets[3].urgent).toBe(false);
    expect(radar.buckets[5].count).toBe(1); // NWOG 7 weeks (2 Oct)
    expect(radar.buckets[6].count).toBe(1); // NWOG 8 weeks (9 Oct)
    expect(radar.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(4);
    expect(radar.maxCount).toBe(1);
  });
});

describe('sortViews', () => {
  it('groups registrations by model order with open records first', () => {
    const today = '2026-08-20';
    const rows: Registration[] = [
      // open
      createRegistration('1ST P.FVG', '2026-08-18', 3, 'open-pfvg', ''), // expires Aug 20
      createRegistration('RTH/ORG', '2026-08-18', 3, 'open-rth', ''), // expires Aug 21
      createRegistration('NWOG', '2026-08-16', 3, 'open-nwog', ''), // 5 weeks -> Sep 18
      createRegistration('NDOG', '2026-08-18', 3, 'open-ndog', ''), // expires Aug 25
      // expired
      createRegistration('1ST P.FVG', '2026-08-10', 3, 'exp-pfvg', ''), // expired Aug 12
      createRegistration('NWOG', '2026-06-07', 3, 'exp-nwog', ''), // all legs expired
      createRegistration('RTH/ORG', '2026-08-10', 3, 'exp-rth', ''), // expired Aug 13
      createRegistration('NDOG', '2026-08-06', 3, 'exp-ndog-old', ''), // expired Aug 13
      createRegistration('NDOG', '2026-08-03', 3, 'exp-ndog-new', ''), // expired Aug 10
    ];
    const views = rows.map((row) => evaluateRegistration(row, today));
    const sorted = sortViews(views);

    expect(sorted.map((view) => view.record.id)).toEqual([
      'open-ndog',
      'open-nwog',
      'open-rth',
      'open-pfvg',
      'exp-ndog-old',
      'exp-ndog-new',
      'exp-nwog',
      'exp-rth',
      'exp-pfvg',
    ]);
  });

  it('sorts open records of the same model by expiration then newest registration first', () => {
    const today = '2026-08-20';
    const rows: Registration[] = [
      createRegistration('NDOG', '2026-08-18', 3, 'later', ''), // expires Aug 25
      createRegistration('NDOG', '2026-08-17', 3, 'sooner', ''), // expires Aug 24
    ];
    const sorted = sortViews(rows.map((row) => evaluateRegistration(row, today)));
    expect(sorted.map((view) => view.record.id)).toEqual(['sooner', 'later']);
  });
});

describe('calendar helpers', () => {
  it('computes today in a timezone and formats short dates', () => {
    const instant = new Date('2026-08-18T22:30:00.000Z'); // 03:00 next day in Tehran; 18:30 same day in New York (EDT)
    expect(todayISOInTimeZone('Asia/Tehran', instant)).toBe('2026-08-19');
    expect(todayISOInTimeZone('America/New_York', instant)).toBe('2026-08-18');
    expect(todayISOInTimeZone('UTC', instant)).toBe('2026-08-18');
    expect(shortDate('2026-08-18')).toBe('18 AUG');
    expect(addDaysISO('2026-08-31', 1)).toBe('2026-09-01');
  });
});

describe('filterAndSortViews', () => {
  const today = '2026-08-20';
  const rows: Registration[] = [
    createRegistration('NDOG', '2026-08-18', 3, 'ndog-1', ''), // expires Aug 25 → ACTIVE
    createRegistration('NWOG', '2026-08-16', 3, 'nwog-1', ''), // 5w Sep 18 → ACTIVE
    createRegistration('1ST P.FVG', '2026-08-19', 3, 'pfvg-1', ''), // expires Aug 21 → EXPIRING_SOON
    createRegistration('RTH/ORG', '2026-08-10', 3, 'rth-exp', ''), // expired Aug 13 → EXPIRED
    createRegistration('NDOG', '2026-08-06', 3, 'ndog-exp', ''), // expired Aug 13 → EXPIRED
  ];
  const views = rows.map((r) => evaluateRegistration(r, today));

  it('returns all views with default controls', () => {
    const result = filterAndSortViews(views, DEFAULT_LIST_CONTROLS);
    expect(result).toHaveLength(5);
  });

  it('filters by kind', () => {
    const controls: ListControls = { ...DEFAULT_LIST_CONTROLS, kindFilter: 'NDOG' };
    const result = filterAndSortViews(views, controls);
    expect(result).toHaveLength(2);
    expect(result.every((v) => v.record.kind === 'NDOG')).toBe(true);
  });

  it('filters by status ACTIVE', () => {
    const controls: ListControls = { ...DEFAULT_LIST_CONTROLS, statusFilter: 'ACTIVE' };
    const result = filterAndSortViews(views, controls);
    expect(result).toHaveLength(2);
    expect(result.map((v) => v.record.id)).toEqual(expect.arrayContaining(['ndog-1', 'nwog-1']));
  });

  it('filters by status EXPIRING_SOON includes EXPIRATION_DAY', () => {
    const controls: ListControls = { ...DEFAULT_LIST_CONTROLS, statusFilter: 'EXPIRING_SOON' };
    const result = filterAndSortViews(views, controls);
    expect(result).toHaveLength(1);
    expect(result[0].record.id).toBe('pfvg-1');
  });

  it('sorts by nearest expiry ascending by default', () => {
    const result = filterAndSortViews(views, DEFAULT_LIST_CONTROLS);
    const nonExpired = result.filter((v) => !v.isExpired);
    expect(nonExpired[0].record.id).toBe('pfvg-1'); // Aug 21
    expect(nonExpired[1].record.id).toBe('ndog-1'); // Aug 25
  });

  it('reverses expiry order with desc direction for non-expired', () => {
    const asc: ListControls = { ...DEFAULT_LIST_CONTROLS, sortDirection: 'asc' };
    const desc: ListControls = { ...DEFAULT_LIST_CONTROLS, sortDirection: 'desc' };
    const ascResult = filterAndSortViews(views, asc);
    const descResult = filterAndSortViews(views, desc);
    // Non-expired records have distinct expiry dates, so desc reverses their order
    const ascNonExpired = ascResult.filter((v) => !v.isExpired);
    const descNonExpired = descResult.filter((v) => !v.isExpired);
    expect(descNonExpired.map((v) => v.record.id)).toEqual(ascNonExpired.map((v) => v.record.id).reverse());
  });

  it('combines kind + status filters', () => {
    const controls: ListControls = {
      ...DEFAULT_LIST_CONTROLS,
      kindFilter: 'NDOG',
      statusFilter: 'ACTIVE',
    };
    const result = filterAndSortViews(views, controls);
    expect(result).toHaveLength(1);
    expect(result[0].record.id).toBe('ndog-1');
  });
});

describe('collectKinds', () => {
  it('returns kinds present in views in canonical order', () => {
    const today = '2026-08-20';
    const rows = [
      createRegistration('RTH/ORG', '2026-08-18', 3, 'a', ''),
      createRegistration('NDOG', '2026-08-18', 3, 'b', ''),
    ];
    const views = rows.map((r) => evaluateRegistration(r, today));
    expect(collectKinds(views)).toEqual(['NDOG', 'RTH/ORG']);
  });

  it('returns empty array for no views', () => {
    expect(collectKinds([])).toEqual([]);
  });
});