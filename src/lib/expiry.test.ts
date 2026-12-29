import { describe, expect, it } from 'vitest';
import { isTradingDay, weeklyExpirationFromSunday } from './dates';
import { buildWeeklyRadar, calendarDaysRemaining, collectKinds, countByStatus, createRegistration, DEFAULT_LIST_CONTROLS, evaluateRegistration, filterAndSortViews, previewRegistration, singleExpirationFor, sortViews, statusForExpiration, tradingDaysRemaining, validateRegistrationInput } from './expiry';

describe('fixed expiration rules', () => {
  it('uses five trading days after NDOG registration', () => expect(singleExpirationFor('NDOG', '2026-08-18')).toBe('2026-08-25'));
  it('uses three trading days for 1ST P.FVG, counting registration as day one', () => expect(singleExpirationFor('1ST P.FVG', '2026-08-18')).toBe('2026-08-20'));
  it('uses five trading days for RTH/ORG, counting registration as day one', () => expect(singleExpirationFor('RTH/ORG', '2026-08-18')).toBe('2026-08-24'));
  it('uses NWOG weeks 5, 7 and 8', () => expect([5,7,8].map(w => weeklyExpirationFromSunday('2026-08-16', w))).toEqual(['2026-09-18','2026-10-02','2026-10-09']));
  it('counts weekday market holidays as trading days', () => { expect(isTradingDay('2026-12-25')).toBe(true); expect(tradingDaysRemaining('2026-12-28','2026-12-24')).toBe(2); });
  it('allows NDOG on Mon-Thu holidays but not Fri or weekends', () => { expect(validateRegistrationInput('NDOG','2026-01-19')).toBeNull(); expect(validateRegistrationInput('NDOG','2026-01-16')).not.toBeNull(); expect(validateRegistrationInput('NDOG','2026-01-17')).not.toBeNull(); });
  it('allows P.FVG and RTH/ORG on weekday holidays', () => { expect(validateRegistrationInput('1ST P.FVG','2026-01-19')).toBeNull(); expect(validateRegistrationInput('RTH/ORG','2026-01-19')).toBeNull(); });
  it('keeps NWOG active until all fixed legs pass', () => { const record=createRegistration('NWOG','2026-08-16'); expect(evaluateRegistration(record,'2026-10-09').isExpired).toBe(false); expect(evaluateRegistration(record,'2026-10-10').isExpired).toBe(true); });
});


describe('status, progress, filtering and ordering regressions', () => {
  it('maps expiration dates to all four statuses and countdown values', () => {
    const expiration = '2026-08-21';
    expect(statusForExpiration(expiration, '2026-08-17')).toBe('ACTIVE');
    expect(statusForExpiration(expiration, '2026-08-20')).toBe('EXPIRING_SOON');
    expect(statusForExpiration(expiration, '2026-08-21')).toBe('EXPIRATION_DAY');
    expect(statusForExpiration(expiration, '2026-08-22')).toBe('EXPIRED');
    expect(calendarDaysRemaining(expiration, '2026-08-17')).toBe(4);
  });

  it('keeps the NWOG next-leg countdown and progress windows intact', () => {
    const record = createRegistration('NWOG', '2026-08-16', 5, 'nwog-progress', '');
    const first = evaluateRegistration(record, '2026-09-17');
    expect(first.primaryLeg.label).toBe('5 WEEKS');
    expect(first.totalTradingDays).toBe(25);
    expect(first.progress).toBeCloseTo(24 / 25, 5);
    const second = evaluateRegistration(record, '2026-09-21');
    expect(second.primaryLeg.label).toBe('7 WEEKS');
    expect(second.totalTradingDays).toBe(10);
    expect(second.progress).toBeCloseTo(0.1, 5);
  });

  it('counts registration statuses and preserves the original model ordering', () => {
    const rows = [
      createRegistration('NDOG', '2026-08-18', 5, 'active', ''),
      createRegistration('1ST P.FVG', '2026-08-19', 5, 'soon', ''),
      createRegistration('NWOG', '2026-06-07', 5, 'expired', ''),
    ];
    const views = rows.map((row) => evaluateRegistration(row, '2026-08-20'));
    expect(countByStatus(views)).toMatchObject({ total: 3, active: 1, expiringSoon: 1, expired: 1, open: 2 });
    expect(sortViews(views).map((view) => view.record.id)).toEqual(['active', 'soon', 'expired']);
  });

  it('keeps search filters and expiry sorting functional', () => {
    const rows = [
      createRegistration('NDOG', '2026-08-18', 5, 'ndog-active', ''),
      createRegistration('NWOG', '2026-08-16', 5, 'nwog-active', ''),
      createRegistration('1ST P.FVG', '2026-08-19', 5, 'pfvg-soon', ''),
      createRegistration('RTH/ORG', '2026-08-10', 5, 'rth-expired', ''),
    ];
    const views = rows.map((row) => evaluateRegistration(row, '2026-08-20'));
    expect(filterAndSortViews(views, DEFAULT_LIST_CONTROLS)).toHaveLength(4);
    expect(filterAndSortViews(views, { ...DEFAULT_LIST_CONTROLS, kindFilter: 'NDOG' }).map(v => v.record.id)).toEqual(['ndog-active']);
    expect(filterAndSortViews(views, { ...DEFAULT_LIST_CONTROLS, statusFilter: 'EXPIRING_SOON' }).map(v => v.record.id)).toEqual(['pfvg-soon']);
  });

  it('keeps radar buckets and NWOG preview legs available', () => {
    const nwog = createRegistration('NWOG', '2026-08-16', 5, 'nwog-radar', '');
    const preview = previewRegistration('NWOG', '2026-08-16', 5, '2026-09-17');
    expect(preview.legs.map(leg => leg.label)).toEqual(['5 WEEKS', '7 WEEKS', '8 WEEKS']);
    const radar = buildWeeklyRadar([evaluateRegistration(nwog, '2026-08-24')], '2026-08-24', 8);
    expect(radar.buckets).toHaveLength(8);
    expect(radar.upcomingCount).toBe(3);
    expect(collectKinds([evaluateRegistration(nwog, '2026-08-24')])).toEqual(['NWOG']);
  });
});
