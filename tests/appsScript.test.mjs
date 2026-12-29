import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(
  fileURLToPath(new URL('../apps-script/Code.gs', import.meta.url)),
  'utf8',
);

const HEADERS = [
  'id',
  'kind',
  'registered_date',
  'display_name',
  'ndog_expiration',
  'nwog_5_expiration',
  'nwog_7_expiration',
  'nwog_8_expiration',
  'updated_at',
];

/**
 * Minimal in-memory Google Apps Script environment for Code.gs. It models the
 * SpreadsheetApp range/sheet methods used by the endpoint, the script lock and
 * script properties so the real file can run unchanged inside Node's vm.
 */
function createHarness({
  token = '',
  sheetId = '',
  activeSheet = true,
  initialRows = null,
  timeZone = 'Asia/Tehran',
} = {}) {
  const properties = new Map();
  if (token) properties.set('SYNC_TOKEN', token);
  if (sheetId) properties.set('SHEET_ID', sheetId);

  const env = {
    lockHeld: false,
    lockWaits: 0,
    lockReleases: 0,
    lockWaitMs: [],
    dashboardClearsWhileLocked: 0,
    openByIdCalls: [],
  };

  let spreadsheet;

  class FakeRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet;
      this.row = row;
      this.col = col;
      this.numRows = numRows;
      this.numCols = numCols;
    }

    getValues() {
      const values = [];
      for (let r = 0; r < this.numRows; r += 1) {
        const row = [];
        for (let c = 0; c < this.numCols; c += 1) {
          row.push(this.sheet.getCell(this.row + r, this.col + c));
        }
        values.push(row);
      }
      return values;
    }

    setValues(values) {
      if (!Array.isArray(values) || values.length !== this.numRows) {
        throw new Error('FakeRange.setValues: row count mismatch');
      }
      for (let r = 0; r < this.numRows; r += 1) {
        if (!Array.isArray(values[r]) || values[r].length !== this.numCols) {
          throw new Error('FakeRange.setValues: column count mismatch');
        }
        for (let c = 0; c < this.numCols; c += 1) {
          this.sheet.setCell(this.row + r, this.col + c, values[r][c]);
        }
      }
    }

    setNumberFormat(format) {
      for (let r = 0; r < this.numRows; r += 1) {
        for (let c = 0; c < this.numCols; c += 1) {
          this.sheet.formats.set(`${this.row + r},${this.col + c}`, format);
        }
      }
      return this;
    }

    clearContent() {
      for (let r = 0; r < this.numRows; r += 1) {
        for (let c = 0; c < this.numCols; c += 1) {
          this.sheet.setCell(this.row + r, this.col + c, '');
        }
      }
    }

    setBackground() { return this; }
    setFontColor() { return this; }
    setFontFamily() { return this; }
    setFontSize() { return this; }
    setFontWeight() { return this; }
    setHorizontalAlignment() { return this; }
    setVerticalAlignment() { return this; }
    setBorder() { return this; }
    merge() { return this; }
    setValue() { return this; }
  }

  class FakeSheet {
    constructor(name) {
      this.name = name;
      this.data = [];
      this.formats = new Map();
      this.frozenRows = 0;
    }

    getParent() {
      return spreadsheet;
    }

    getCell(row, col) {
      const value = this.data[row - 1]?.[col - 1];
      return value === undefined || value === null ? '' : value;
    }

    setCell(row, col, value) {
      while (this.data.length < row) this.data.push([]);
      const target = this.data[row - 1];
      while (target.length < col) target.push('');
      target[col - 1] = value;
    }

    getLastRow() {
      for (let r = this.data.length - 1; r >= 0; r -= 1) {
        const row = this.data[r] ?? [];
        if (row.some((value) => value !== '' && value !== null && value !== undefined)) {
          return r + 1;
        }
      }
      return 0;
    }

    getRange(row, col, numRows = 1, numCols = 1) {
      return new FakeRange(this, row, col, numRows, numCols);
    }

    setFrozenRows(count) {
      this.frozenRows = count;
    }

    setRightToLeft() {
      return this;
    }

    setRowHeight() {
      return this;
    }

    clear() {
      if (this.name === 'Dashboard' && env.lockHeld) env.dashboardClearsWhileLocked += 1;
      this.data = [];
      return this;
    }

    setHiddenGridlines() {
      return this;
    }

    getSheetId() {
      return 0;
    }

    hideSheet() {
      return this;
    }

    getLastColumn() {
      return this.data.reduce((max, row) => Math.max(max, row.length), 0);
    }

    deleteRow(row) {
      this.data.splice(row - 1, 1);
    }
  }

  spreadsheet = {
    sheets: new Map(),
    getSpreadsheetTimeZone: () => timeZone,
    getSheetByName(name) {
      return this.sheets.get(name) ?? null;
    },
    insertSheet(name) {
      const sheet = new FakeSheet(name);
      this.sheets.set(name, sheet);
      return sheet;
    },
    setActiveSheet() {},
    moveActiveSheet() {},
  };

  if (initialRows) {
    const sheet = new FakeSheet('registrations');
    sheet.data = initialRows.map((row) => row.slice());
    spreadsheet.sheets.set('registrations', sheet);
  }

  const SpreadsheetApp = {
    getActiveSpreadsheet: () => (activeSheet ? spreadsheet : null),
    openById(id) {
      env.openByIdCalls.push(id);
      if (sheetId && id === sheetId) return spreadsheet;
      throw new Error('Unknown spreadsheet id.');
    },
    BorderStyle: {
      SOLID: 'SOLID',
      DASHED: 'DASHED',
      DOTTED: 'DOTTED',
      DOUBLE: 'DOUBLE',
      NONE: 'NONE',
    },
  };

  const LockService = {
    getScriptLock() {
      return {
        tryLock(ms) {
          env.lockWaits += 1;
          env.lockWaitMs.push(ms);
          if (env.lockHeld) return false;
          env.lockHeld = true;
          return true;
        },
        releaseLock() {
          if (!env.lockHeld) throw new Error('Fake lock is not held.');
          env.lockHeld = false;
          env.lockReleases += 1;
        },
      };
    },
  };

  const PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (key) => (properties.has(key) ? properties.get(key) : null),
    }),
  };

  const ContentService = {
    MimeType: { JSON: 'application/json' },
    createTextOutput(text) {
      return {
        text,
        mimeType: 'text/plain',
        setMimeType(mimeType) {
          this.mimeType = mimeType;
          return this;
        },
      };
    },
  };

  const Utilities = {
    formatDate(date, tz, format) {
      if (format !== 'yyyy-MM-dd') throw new Error(`Unsupported fake date format: ${format}`);
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(date);
      const pick = (type) => parts.find((part) => part.type === type)?.value ?? '';
      return `${pick('year')}-${pick('month')}-${pick('day')}`;
    },
  };

  const Session = { getScriptTimeZone: () => 'Asia/Tehran' };

  const Logger = { log() {} };

  const api = vm.runInNewContext(`${SOURCE}\n;({ doGet: doGet, doPost: doPost });`, {
    SpreadsheetApp,
    LockService,
    PropertiesService,
    ContentService,
    Utilities,
    Session,
    Logger,
    console,
  });

  const post = (payload) => {
    const contents = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const output = api.doPost({ postData: { contents, type: 'text/plain' } });
    return JSON.parse(output.text);
  };

  const get = () => JSON.parse(api.doGet().text);

  return {
    api,
    env,
    post,
    get,
    sheet: () => spreadsheet.sheets.get('registrations') ?? null,
  };
}

function makeRecord(overrides = {}) {
  return {
    id: 'rec-1',
    kind: 'NDOG',
    registered_date: '2026-08-18',
    display_name: '',
    ndog_expiration: '2026-08-25',
    nwog_5_expiration: '',
    nwog_7_expiration: '',
    nwog_8_expiration: '',
    updated_at: '2026-08-18T12:00:00.000Z',
    ...overrides,
  };
}

describe('Apps Script endpoint (apps-script/Code.gs)', () => {
  it('describes the service and requires the optional token before taking the lock', () => {
    const app = createHarness({ token: 'secret' });
    const info = app.get();
    expect(info).toMatchObject({ ok: true, service: 'expiry-sheets', tokenRequired: true });
    expect(info.actions).toEqual(['list', 'changes', 'upsert', 'delete', 'sync']);

    expect(app.post({ action: 'list' })).toEqual({ ok: false, error: 'Invalid access token.' });
    expect(app.post({ action: 'list', token: 'wrong' })).toEqual({
      ok: false,
      error: 'Invalid access token.',
    });
    expect(app.env.lockWaits).toBe(0);

    expect(app.post({ action: 'list', token: 'secret' })).toEqual({ ok: true, records: [], tombstones: [], revision: 0 });
    expect(app.env.lockWaitMs).toEqual([10000]);
    expect(app.env.lockWaits).toBe(1);
    expect(app.env.lockReleases).toBe(1);
    expect(app.env.lockHeld).toBe(false);

    const sheet = app.sheet();
    expect(sheet.data[0]).toEqual(HEADERS);
    expect(sheet.frozenRows).toBe(1);
    expect(sheet.formats.get('1,1')).toBe('@');

    const open = createHarness();
    expect(open.get().tokenRequired).toBe(false);
    expect(open.post({ action: 'list' })).toEqual({ ok: true, records: [], tombstones: [], revision: 0 });
  });

  it('returns JSON errors for bad requests and always releases the lock', () => {
    const app = createHarness({ token: 'secret' });
    app.post({ action: 'list', token: 'secret' });

    expect(app.post('')).toEqual({
      ok: false,
      error: 'Request body is empty. Send JSON with an "action" field.',
    });
    expect(app.post('{nope')).toEqual({ ok: false, error: 'Request body is not valid JSON.' });
    expect(app.post('[]')).toEqual({
      ok: false,
      error: 'Request body must be a JSON object.',
    });
    expect(app.post({ action: 'archive', token: 'secret' })).toEqual({
      ok: false,
      error: 'Unknown action. Use list, changes, upsert, delete or sync.',
    });

    const before = app.post({ action: 'list', token: 'secret' }).records;
    const invalid = app.post({
      action: 'upsert',
      token: 'secret',
      record: makeRecord({
        id: 'bad-nwog',
        kind: 'NWOG',
        registered_date: '2026-08-17', // Monday
        ndog_expiration: '',
        nwog_5_expiration: '2026-09-18',
      }),
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toMatch(/Sunday/);
    expect(app.post({ action: 'list', token: 'secret' }).records).toEqual(before);
    expect(app.env.lockHeld).toBe(false);
    expect(app.env.lockReleases).toBe(app.env.lockWaits);
  });

  it('upserts by id and keeps the (kind, registered_date) key unique', () => {
    const app = createHarness();
    const upsert = (record) => app.post({ action: 'upsert', record });
    const list = () => app.post({ action: 'list' }).records;

    expect(upsert(makeRecord({ id: 'r1' }))).toEqual({ ok: true, upserts: 1, deletes: 0 });
    expect(app.env.dashboardClearsWhileLocked).toBe(0);
    expect(list()).toHaveLength(1);
    expect(list()[0]).toMatchObject({
      id: 'r1',
      display_name: 'NDOG 18 AUG',
      registered_date: '2026-08-18',
      ndog_expiration: '2026-08-25',
      nwog_5_expiration: '',
    });
    expect(app.sheet().formats.get('2,1')).toBe('@');
    expect(app.sheet().formats.get('2,3')).toBe('@');

    // A different id for the same kind + date replaces the previous row.
    expect(
      upsert(makeRecord({ id: 'r2', display_name: 'NDOG 18 AUG (REPLACED)' })),
    ).toEqual({ ok: true, upserts: 1, deletes: 0 });
    let records = list();
    expect(records.map((row) => row.id)).toEqual(['r2']);
    expect(records[0].display_name).toBe('NDOG 18 AUG (REPLACED)');
    expect(app.sheet().getLastRow()).toBe(2);

    // The same id can move to a new date without leaving a duplicate behind.
    expect(
      upsert(
        makeRecord({
          id: 'r2',
          registered_date: '2026-08-19',
          ndog_expiration: '2026-08-26',
          display_name: 'NDOG 19 AUG',
        }),
      ),
    ).toEqual({ ok: true, upserts: 1, deletes: 0 });
    records = list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: 'r2',
      registered_date: '2026-08-19',
      ndog_expiration: '2026-08-26',
    });
    expect(app.sheet().getLastRow()).toBe(2);

    // NWOG keeps only the weekly fields; the other kinds never keep weekly fields.
    const nwog = makeRecord({
      id: 'nw',
      kind: 'NWOG',
      registered_date: '2026-08-16',
      display_name: '',
      ndog_expiration: '2027-01-01',
      nwog_5_expiration: '2026-09-18',
      nwog_7_expiration: '2026-10-02',
      nwog_8_expiration: '2026-10-09',
    });
    expect(upsert(nwog)).toEqual({ ok: true, upserts: 1, deletes: 0 });
    records = list();
    expect(records.find((row) => row.id === 'nw')).toEqual({
      id: 'nw',
      kind: 'NWOG',
      registered_date: '2026-08-16',
      display_name: 'NWOG 16 AUG',
      ndog_expiration: '',
      nwog_5_expiration: '2026-09-18',
      nwog_7_expiration: '2026-10-02',
      nwog_8_expiration: '2026-10-09',
      updated_at: '2026-08-18T12:00:00.000Z',
    });

    expect(
      upsert(
        makeRecord({
          id: 'single',
          kind: '1ST P.FVG',
          ndog_expiration: '2026-08-20',
          nwog_5_expiration: '2026-09-18',
          nwog_7_expiration: '2026-10-02',
          nwog_8_expiration: '2026-10-09',
        }),
      ),
    ).toEqual({ ok: true, upserts: 1, deletes: 0 });
    const single = list().find((row) => row.id === 'single');
    expect(single).toMatchObject({
      kind: '1ST P.FVG',
      ndog_expiration: '2026-08-20',
      nwog_5_expiration: '',
      nwog_7_expiration: '',
      nwog_8_expiration: '',
    });
  });

  it('removes legacy duplicate rows sharing the incoming id', () => {
    const duplicateA = makeRecord({ id: 'dup', display_name: 'DUP A' });
    const duplicateB = makeRecord({
      id: 'dup',
      registered_date: '2026-08-19',
      ndog_expiration: '2026-08-26',
      display_name: 'DUP B',
    });
    const toRow = (record) => HEADERS.map((header) => record[header] ?? '');
    const app = createHarness({
      initialRows: [HEADERS.slice(), toRow(duplicateA), toRow(duplicateB)],
    });

    expect(app.post({ action: 'list' }).records).toHaveLength(2);

    const replacement = makeRecord({
      id: 'dup',
      registered_date: '2026-08-20',
      ndog_expiration: '2026-08-27',
      display_name: 'DUP REPLACED',
    });
    expect(app.post({ action: 'upsert', record: replacement })).toEqual({
      ok: true,
      upserts: 1,
      deletes: 0,
    });

    const records = app.post({ action: 'list' }).records;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: 'dup',
      registered_date: '2026-08-20',
      display_name: 'DUP REPLACED',
    });
    expect(app.sheet().data.filter((row) => row[0] === 'dup')).toHaveLength(1);
  });

  it('rejects invalid records without changing the sheet', () => {
    const app = createHarness({ token: 'secret' });
    const upsert = (record) => app.post({ action: 'upsert', token: 'secret', record });
    expect(upsert(makeRecord({ id: 'base', display_name: 'BASE' })).ok).toBe(true);
    const before = app.post({ action: 'list', token: 'secret' }).records;

    const cases = [
      [null, /Missing record object/],
      [makeRecord({ id: '   ' }), /Record id is required/],
      [makeRecord({ id: 'x'.repeat(201) }), /too long/],
      [makeRecord({ id: 'x', kind: 'SPX' }), /Invalid kind/],
      [makeRecord({ id: 'x', registered_date: '2026-02-30' }), /registered_date/],
      [makeRecord({ id: 'x', registered_date: '18 AUG 2026' }), /registered_date/],
      [
        makeRecord({
          id: 'x',
          kind: 'NWOG',
          registered_date: '2026-08-17',
          ndog_expiration: '',
          nwog_5_expiration: '2026-09-18',
          nwog_7_expiration: '2026-10-02',
          nwog_8_expiration: '2026-10-09',
        }),
        /Sunday/,
      ],
      [makeRecord({ id: 'x', ndog_expiration: '2026-13-01' }), /ndog_expiration/],
      [makeRecord({ id: 'x', nwog_5_expiration: 'not-a-date' }), /nwog_5_expiration/],
      [makeRecord({ id: 'x', nwog_7_expiration: '2026-10-02T00:00:00Z' }), /nwog_7_expiration/],
    ];

    for (const [record, pattern] of cases) {
      const result = upsert(record);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(pattern);
    }

    expect(app.post({ action: 'list', token: 'secret' }).records).toEqual(before);
    expect(app.env.lockHeld).toBe(false);
    expect(app.env.lockReleases).toBe(app.env.lockWaits);
  });

  it('deletes by id and applies batch sync deletes before upserts', () => {
    const app = createHarness();
    const upsert = (record) => app.post({ action: 'upsert', record });
    const list = () => app.post({ action: 'list' }).records;

    upsert(makeRecord({ id: 'a', display_name: 'A' }));
    upsert(
      makeRecord({
        id: 'b',
        kind: 'NWOG',
        registered_date: '2026-08-16',
        ndog_expiration: '',
        nwog_5_expiration: '2026-09-18',
        nwog_7_expiration: '2026-10-02',
        nwog_8_expiration: '2026-10-09',
      }),
    );
    upsert(
      makeRecord({
        id: 'c',
        kind: '1ST P.FVG',
        registered_date: '2026-08-18',
        ndog_expiration: '2026-08-20',
      }),
    );

    expect(app.post({ action: 'delete', id: 'missing' })).toEqual({
      ok: true,
      upserts: 0,
      deletes: 0,
    });
    expect(app.post({ action: 'delete', id: 'a' })).toEqual({
      ok: true,
      upserts: 0,
      deletes: 1,
    });
    expect(app.post({ action: 'delete' })).toEqual({ ok: false, error: 'Missing id.' });
    expect(list().map((row) => row.id).sort()).toEqual(['b', 'c']);

    const newRth = makeRecord({
      id: 'd',
      kind: 'RTH/ORG',
      registered_date: '2026-08-18',
      ndog_expiration: '2026-08-21',
      display_name: 'RTH/ORG 18 AUG',
    });
    const updatedC = makeRecord({
      id: 'c',
      kind: '1ST P.FVG',
      registered_date: '2026-08-18',
      ndog_expiration: '2026-08-20',
      display_name: '1ST P.FVG UPDATED',
    });

    expect(
      app.post({
        action: 'sync',
        deletes: ['b', 'not-there'],
        upserts: [newRth, updatedC],
      }),
    ).toEqual({ ok: true, upserts: 2, deletes: 1 });

    let records = list();
    expect(records.map((row) => row.id).sort()).toEqual(['c', 'd']);
    expect(records.find((row) => row.id === 'c').display_name).toBe('1ST P.FVG UPDATED');

    // A delete tombstone blocks an older upsert for the same id in the same batch.
    expect(
      app.post({
        action: 'sync',
        deletes: ['d'],
        upserts: [{ ...newRth, display_name: 'RTH/ORG STALE RE-ADD' }],
      }),
    ).toEqual({ ok: true, upserts: 0, deletes: 1 });
    records = list();
    expect(records.some((row) => row.id === 'd')).toBe(false);

    // An intentional recreation with a newer timestamp clears the tombstone.
    expect(app.post({ action: 'upsert', record: { ...newRth, updated_at: '2099-01-01T00:00:00.000Z', display_name: 'RTH/ORG RE-ADDED' } })).toMatchObject({ ok: true, upserts: 1 });
    records = list();
    expect(records.find((row) => row.id === 'd').display_name).toBe('RTH/ORG RE-ADDED');

    expect(app.post({ action: 'sync', upserts: [], deletes: [] })).toEqual({
      ok: true,
      upserts: 0,
      deletes: 0,
    });
    expect(app.post({ action: 'sync', upserts: 'nope', deletes: [] })).toEqual({
      ok: false,
      error: '"upserts" must be an array.',
    });
    expect(app.post({ action: 'sync', upserts: [], deletes: {} })).toEqual({
      ok: false,
      error: '"deletes" must be an array.',
    });
    expect(app.env.lockHeld).toBe(false);
    expect(app.env.lockReleases).toBe(app.env.lockWaits);
  });

  it('enforces canonical expiry dates and weekday registration rules server-side', () => {
    const app = createHarness();
    const ndog = makeRecord({ id: 'canonical-ndog', ndog_expiration: '2099-01-01' });
    expect(app.post({ action: 'upsert', record: ndog })).toMatchObject({ ok: true, upserts: 1 });
    expect(app.post({ action: 'list' }).records[0].ndog_expiration).toBe('2026-08-25');

    const pfvg = makeRecord({ id: 'canonical-pfvg', kind: '1ST P.FVG', ndog_expiration: '2099-01-01' });
    expect(app.post({ action: 'upsert', record: pfvg })).toMatchObject({ ok: true, upserts: 1 });
    expect(app.post({ action: 'list' }).records.find(row => row.id === 'canonical-pfvg').ndog_expiration).toBe('2026-08-20');

    const badFridayNdog = app.post({ action: 'upsert', record: makeRecord({ id: 'bad-friday', registered_date: '2026-08-21' }) });
    expect(badFridayNdog.ok).toBe(false);
    const badWeekendRth = app.post({ action: 'upsert', record: makeRecord({ id: 'bad-weekend', kind: 'RTH/ORG', registered_date: '2026-08-22' }) });
    expect(badWeekendRth.ok).toBe(false);
    // A weekday US holiday is still accepted because weekday rules ignore market holidays.
    expect(app.post({ action: 'upsert', record: makeRecord({ id: 'holiday-ndog', registered_date: '2026-01-19' }) }).ok).toBe(true);
  });

  it('rejects tombstoned upserts without a valid updated_at timestamp', () => {
    const app = createHarness();
    const record = makeRecord({ id: 'no-timestamp', updated_at: '2026-08-18T12:00:00.000Z' });
    app.post({ action: 'upsert', record });
    app.post({ action: 'delete', id: 'no-timestamp' });
    expect(app.post({ action: 'upsert', record: { ...record, updated_at: '' } })).toMatchObject({ ok: true, upserts: 0 });
    expect(app.post({ action: 'list' }).records).toHaveLength(0);
    expect(app.post({ action: 'list' }).tombstones).toHaveLength(1);
  });

  it('retains deletion tombstones and rejects stale offline upserts', () => {
    const app = createHarness();
    const oldRecord = makeRecord({ id: 'offline-old', updated_at: '2026-08-18T12:00:00.000Z' });
    expect(app.post({ action: 'upsert', record: oldRecord }).ok).toBe(true);
    expect(app.post({ action: 'delete', id: 'offline-old' }).deletes).toBe(1);
    const snapshot = app.post({ action: 'list' });
    expect(snapshot.records).toHaveLength(0);
    expect(snapshot.tombstones).toHaveLength(1);
    expect(snapshot.tombstones[0].id).toBe('offline-old');

    // An offline client with an older copy cannot recreate the deleted row.
    expect(app.post({ action: 'upsert', record: oldRecord })).toMatchObject({ ok: true, upserts: 0 });
    expect(app.post({ action: 'list' }).records).toHaveLength(0);

    // An intentional, newer recreation clears the tombstone.
    const newer = { ...oldRecord, updated_at: '2099-01-01T00:00:00.000Z', display_name: 'NEWER' };
    expect(app.post({ action: 'upsert', record: newer })).toMatchObject({ ok: true, upserts: 1 });
    expect(app.post({ action: 'list' }).tombstones).toHaveLength(0);
    expect(app.post({ action: 'list' }).records[0].display_name).toBe('NEWER');
  });

  it('leaves the sheet untouched when any record in a sync batch is invalid', () => {
    const app = createHarness();
    app.post({ action: 'upsert', record: makeRecord({ id: 'existing' }) });
    const before = app.post({ action: 'list' }).records;
    const rowsBefore = app.sheet().data.map((row) => row.slice());

    const result = app.post({
      action: 'sync',
      deletes: ['existing'],
      upserts: [
        makeRecord({ id: 'valid-new', registered_date: '2026-08-19', ndog_expiration: '2026-08-26' }),
        makeRecord({ id: 'invalid', registered_date: 'not-a-date' }),
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/registered_date/);
    expect(app.post({ action: 'list' }).records).toEqual(before);
    expect(app.sheet().data).toEqual(rowsBefore);
    expect(app.env.lockHeld).toBe(false);
  });

  it('reads existing rows with Date cells and preserves columns outside A–I', () => {
    const existingRows = [
      HEADERS.slice(),
      [
        'legacy-1',
        'NDOG',
        new Date('2026-08-17T20:30:00.000Z'), // 2026-08-18 00:00 in Asia/Tehran
        '',
        new Date('2026-08-24T20:30:00.000Z'), // 2026-08-25 00:00 in Asia/Tehran
        '',
        '',
        '',
        new Date('2026-08-18T08:00:00.000Z'),
      ],
      [],
      [],
      [],
    ];
    existingRows[4][9] = 'keep this note'; // Column J, far below the table

    const app = createHarness({ initialRows: existingRows });
    expect(app.post({ action: 'list' }).records).toEqual([
      {
        id: 'legacy-1',
        kind: 'NDOG',
        registered_date: '2026-08-18',
        display_name: '', // readRecords_ returns stored values; the client fills a missing name.
        ndog_expiration: '2026-08-25',
        nwog_5_expiration: '',
        nwog_7_expiration: '',
        nwog_8_expiration: '',
        updated_at: '2026-08-18T08:00:00.000Z',
      },
    ]);
    expect(app.sheet().getLastRow()).toBe(5);

    app.post({
      action: 'upsert',
      record: makeRecord({
        id: 'new-1',
        registered_date: '2026-08-19',
        ndog_expiration: '2026-08-26',
      }),
    });
    const sheet = app.sheet();
    expect(sheet.data[0]).toEqual(HEADERS);
    expect(sheet.data[1][0]).toBe('legacy-1');
    expect(sheet.data[2][0]).toBe('new-1');
    expect(sheet.data[3].slice(0, HEADERS.length).every((cell) => cell === '')).toBe(true);
    expect(sheet.data[4][9]).toBe('keep this note');
    expect(app.post({ action: 'list' }).records.map((row) => row.id)).toEqual([
      'legacy-1',
      'new-1',
    ]);
  });

  it('uses SHEET_ID for standalone scripts, otherwise the bound spreadsheet', () => {
    const standalone = createHarness({ sheetId: 'sheet-123', activeSheet: false });
    expect(standalone.post({ action: 'list' })).toEqual({ ok: true, records: [], tombstones: [], revision: 0 });
    expect(standalone.env.openByIdCalls).toEqual(['sheet-123']);
    expect(standalone.sheet().data[0]).toEqual(HEADERS);

    const unbound = createHarness({ activeSheet: false });
    const failed = unbound.post({ action: 'list' });
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/No spreadsheet available/);
    expect(unbound.env.lockHeld).toBe(false);
    expect(unbound.env.lockReleases).toBe(unbound.env.lockWaits);
  });

  it('rejects a sheet whose header row does not match the schema', () => {
    const wrongHeaders = HEADERS.map((header) => (header === 'display_name' ? 'name' : header));
    const app = createHarness({ initialRows: [wrongHeaders] });
    const result = app.post({ action: 'list' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Unexpected header in row 1/);
    expect(result.error).toContain('registrations');
    expect(app.env.lockHeld).toBe(false);
    expect(app.env.lockReleases).toBe(app.env.lockWaits);
  });
});
