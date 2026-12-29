import { describe, expect, it } from 'vitest';
import { isTradingDay, weeklyExpirationFromSunday } from './dates';
import { createRegistration, evaluateRegistration, singleExpirationFor, tradingDaysRemaining, validateRegistrationInput } from './expiry';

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
