import { describe, expect, it } from 'vitest';
import { addDaysISO, todayISOInNY } from './dates';
import {
  createRegistrationWithSettings,
  DEFAULT_SETTINGS,
  evaluateRegistration,
  type Settings,
} from './expiry';
import { createDefaultState } from './storage';
import { runAutoRegister, type AutoRegisterResult } from './autoRegister';

function stateWith(settings: Partial<Settings> = {}) {
  return { ...createDefaultState(), settings: { ...DEFAULT_SETTINGS, ...settings } };
}

function resultOf(
  state: ReturnType<typeof stateWith>,
  settingsOverride: Partial<Settings> = {},
  now: Date = new Date('2026-12-28T00:00:00Z'),
): AutoRegisterResult {
  const settings = { ...state.settings, ...settingsOverride };
  return runAutoRegister(state, settings, now);
}

describe('autoRegister backfill', () => {
  it('creates NDOG only for Mon–Thu, not Fri/weekend after NY gap cutoff', () => {
    const now = new Date('2026-12-29T00:00:00Z'); // 19:00 NY on Dec 28 (Monday)
    const { created } = resultOf(stateWith(), {}, now);
    const ndogs = created.filter((r) => r.kind === 'NDOG');
    expect(ndogs.length).toBeGreaterThan(0);
    // All created NDOG dates should be Mon–Thu (0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat)
    for (const r of ndogs) {
      const wd = new Date(r.registered_date + 'T00:00:00Z').getUTCDay();
      expect(wd).toBeGreaterThanOrEqual(1);
      expect(wd).toBeLessThanOrEqual(4); // Mon–Thu
    }
  });

  it('creates NWOG for Sundays after NY gap cutoff', () => {
    const now = new Date('2026-12-29T00:00:00Z'); // after 18:00 NY on Dec 28 (Monday)
    const { created } = resultOf(stateWith(), {}, now);
    const nwogs = created.filter((r) => r.kind === 'NWOG');
    expect(nwogs.length).toBeGreaterThan(0);
    for (const r of nwogs) {
      const wd = new Date(r.registered_date + 'T00:00:00Z').getUTCDay();
      expect(wd).toBe(0); // Sunday
    }
  });

  it('creates 1ST P.FVG and RTH/ORG for weekdays after NY session cutoff', () => {
    const now = new Date('2026-12-29T00:00:00Z'); // after 09:30 NY on Dec 28
    const { created } = resultOf(stateWith(), {}, now);
    const pfvgs = created.filter((r) => r.kind === '1ST P.FVG');
    const rths = created.filter((r) => r.kind === 'RTH/ORG');
    expect(pfvgs.length).toBeGreaterThan(0);
    expect(rths.length).toBeGreaterThan(0);
    for (const r of [...pfvgs, ...rths]) {
      const wd = new Date(r.registered_date + 'T00:00:00Z').getUTCDay();
      expect(wd).toBeGreaterThanOrEqual(1);
      expect(wd).toBeLessThanOrEqual(5);
    }
  });

  it('does not create today for NDOG/NWOG when before NY gap cutoff (18:00)', () => {
    // Before 18:00 NY on Monday Dec 28: 2026-12-28T22:00Z = 17:00 EST Dec 28
    const now = new Date('2026-12-28T22:00:00Z');
    const todayNY = todayISOInNY(now); // 2026-12-28
    const { created } = resultOf(stateWith(), {}, now);
    const todayNdogNwog = created.filter(
      (r) => r.registered_date === todayNY && (r.kind === 'NDOG' || r.kind === 'NWOG'),
    );
    expect(todayNdogNwog).toHaveLength(0);
  });

  it('does not create today for PFVG/RTH when before NY session cutoff (09:30)', () => {
    // Before 09:30 NY on Monday Dec 28: 2026-12-28T13:00Z = 08:00 EST Dec 28
    const now = new Date('2026-12-28T13:00:00Z');
    const todayNY = todayISOInNY(now); // 2026-12-28
    const { created } = resultOf(stateWith(), {}, now);
    const todayPfvgRth = created.filter(
      (r) =>
        r.registered_date === todayNY &&
        (r.kind === '1ST P.FVG' || r.kind === 'RTH/ORG'),
    );
    expect(todayPfvgRth).toHaveLength(0);
  });

  it('skips already-registered logical keys', () => {
    const existing = createRegistrationWithSettings(
      'NDOG',
      '2026-12-28',
      DEFAULT_SETTINGS,
      'existing-id',
    );
    const state = stateWith();
    state.records = [existing];
    const now = new Date('2026-12-29T00:00:00Z');
    const { created, skipped } = resultOf(state, {}, now);
    const ndogForExisting = created.find(
      (r) => r.kind === 'NDOG' && r.registered_date === '2026-12-28',
    );
    expect(ndogForExisting).toBeUndefined();
    expect(skipped.some((s) => s.kind === 'NDOG' && s.date === '2026-12-28')).toBe(true);
  });

  it('uses the fixed 14-day lookback even when a legacy setting differs', () => {
    const now = new Date('2026-12-29T00:00:00Z');
    const { created } = resultOf(
      stateWith({ autoRegisterLookbackDays: 1 }),
      {},
      now,
    );
    const todayNY = todayISOInNY(now); // 2026-12-28 in NY
    const start = addDaysISO(todayNY, -14); // fixed 14-day lookback
    for (const r of created) {
      expect(r.registered_date >= start).toBe(true);
      expect(r.registered_date <= todayNY).toBe(true);
    }
  });

  it('never backfills registrations whose full expiration window has already passed', () => {
    const now = new Date('2026-12-29T00:00:00Z');
    const { created, skipped } = resultOf(stateWith(), {}, now);
    expect(created.every((record) => !evaluateRegistration(record, '2026-12-28', DEFAULT_SETTINGS).isExpired)).toBe(true);
    expect(skipped.some((item) => item.reason === 'already expired')).toBe(true);
    expect(created.some((record) => record.registered_date <= '2026-12-14')).toBe(false);
  });

  it('does not auto-register when autoRegisterDue is off', () => {
    const now = new Date('2026-12-29T00:00:00Z');
    const { created } = resultOf(
      stateWith({ autoRegisterDue: false }),
      {},
      now,
    );
    expect(created).toHaveLength(0);
  });

  it('NWOG evaluates as not expired until all 3 weeks pass', () => {
    const nwog = createRegistrationWithSettings('NWOG', '2026-08-16', DEFAULT_SETTINGS);
    const view = evaluateRegistration(nwog, '2026-09-18', DEFAULT_SETTINGS);
    expect(view.status).toBe('EXPIRATION_DAY');
    expect(view.isExpired).toBe(false);
    const expired = evaluateRegistration(nwog, '2026-10-12', DEFAULT_SETTINGS);
    expect(expired.status).toBe('EXPIRED');
    expect(expired.isExpired).toBe(true);
  });
});
