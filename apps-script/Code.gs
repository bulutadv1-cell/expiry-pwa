/**
 * Expiry PWA — Google Sheets sync endpoint (Apps Script Web App)
 * ----------------------------------------------------------------
 * Sheet: "registrations"
 * Headers (row 1, columns A–I):
 *   id | kind | registered_date | display_name | ndog_expiration |
 *   nwog_5_expiration | nwog_7_expiration | nwog_8_expiration | updated_at
 *
 * Optional Script Properties (Project Settings → Script properties):
 *   SHEET_ID    Target spreadsheet ID. Omit when the script is bound to the sheet.
 *   SYNC_TOKEN  Shared secret. When set, every action must send the same "token".
 *
 * Actions (POST JSON, sent as text/plain to avoid a CORS preflight):
 *   { action: "list",   token? }                          -> { ok, records }
 *   { action: "upsert", token?, record: {...} }           -> { ok, upserts: 1 }
 *   { action: "delete", token?, id: "..." }               -> { ok, deletes: 0|1 }
 *   { action: "sync",   token?, upserts: [...], deletes: [...] }
 *                                                         -> { ok, upserts, deletes }
 *
 * Every action runs under LockService.getScriptLock() so concurrent devices
 * cannot overwrite each other's rows. Records are unique by id, and the
 * logical key (kind, registered_date) is kept unique by replacing a colliding
 * row with the newly upserted record.
 */

'use strict';

var SHEET_NAME = 'registrations';
var HEADERS = [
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
var KINDS = ['NDOG', 'NWOG', '1ST P.FVG', 'RTH/ORG'];
var MONTHS_SHORT = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
];
var LOCK_TIMEOUT_MS = 30000;

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------

function doGet() {
  return json_({
    ok: true,
    service: 'expiry-sheets',
    actions: ['list', 'upsert', 'delete', 'sync'],
    tokenRequired: Boolean(getScriptProperty_('SYNC_TOKEN')),
  });
}

function doPost(e) {
  try {
    var payload = parsePayload_(e);
    authorize_(payload);

    var action = text_(payload.action);
    if (['list', 'upsert', 'delete', 'sync'].indexOf(action) === -1) {
      throw new Error('Unknown action. Use list, upsert, delete or sync.');
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(LOCK_TIMEOUT_MS);
    try {
      var sheet = getSheet_();
      var records = readRecords_(sheet);

      if (action === 'list') {
        return json_({ ok: true, records: records });
      }

      if (action === 'upsert') {
        if (!payload.record || typeof payload.record !== 'object') {
          throw new Error('Missing record object.');
        }
        var nextRecords = records.slice();
        var upserted = applyUpsert_(nextRecords, payload.record);
        rewriteSheet_(sheet, nextRecords);
        return json_({ ok: true, upserts: upserted, deletes: 0 });
      }

      if (action === 'delete') {
        var targetId = text_(payload.id);
        if (!targetId) throw new Error('Missing id.');
        var kept = [];
        var removed = 0;
        for (var i = 0; i < records.length; i += 1) {
          if (records[i].id === targetId) removed += 1;
          else kept.push(records[i]);
        }
        if (removed > 0) rewriteSheet_(sheet, kept);
        return json_({ ok: true, upserts: 0, deletes: removed });
      }

      // action === 'sync'
      var upsertsPayload = payload.upserts == null ? [] : payload.upserts;
      var deletesPayload = payload.deletes == null ? [] : payload.deletes;
      if (!Array.isArray(upsertsPayload)) throw new Error('"upserts" must be an array.');
      if (!Array.isArray(deletesPayload)) throw new Error('"deletes" must be an array.');

      var working = records.slice();
      var deleteCount = 0;
      var changed = false;

      // Apply deletes first so an id present in both lists ends up upserted.
      for (var d = 0; d < deletesPayload.length; d += 1) {
        var deleteId = text_(deletesPayload[d]);
        if (!deleteId) continue;
        var before = working.length;
        working = working.filter(function (record) {
          return record.id !== deleteId;
        });
        var diff = before - working.length;
        if (diff > 0) {
          deleteCount += diff;
          changed = true;
        }
      }

      var upsertCount = 0;
      for (var u = 0; u < upsertsPayload.length; u += 1) {
        if (!upsertsPayload[u] || typeof upsertsPayload[u] !== 'object') {
          throw new Error('Each upsert must be a record object.');
        }
        upsertCount += applyUpsert_(working, upsertsPayload[u]);
        changed = true;
      }

      if (changed) rewriteSheet_(sheet, working);
      return json_({ ok: true, upserts: upsertCount, deletes: deleteCount });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return json_({ ok: false, error: errorMessage_(error) });
  }
}

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

function parsePayload_(e) {
  var raw = '';
  if (e && e.postData && typeof e.postData.contents === 'string') {
    raw = e.postData.contents;
  }
  if (!raw) throw new Error('Request body is empty. Send JSON with an "action" field.');
  var parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('Request body is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object.');
  }
  return parsed;
}

function authorize_(payload) {
  var expected = getScriptProperty_('SYNC_TOKEN');
  if (!expected) return; // Token is optional; when SYNC_TOKEN is unset, access follows the deployment.
  var provided = text_(payload.token);
  if (provided !== expected) {
    throw new Error('Invalid access token.');
  }
}

function getScriptProperty_(key) {
  var value = PropertiesService.getScriptProperties().getProperty(key);
  return value == null ? '' : String(value).trim();
}

function text_(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value.trim() : String(value).trim();
}

function errorMessage_(error) {
  if (error && error.message) return String(error.message);
  return String(error);
}

function json_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

// ---------------------------------------------------------------------------
// Sheet access
// ---------------------------------------------------------------------------

function getSheet_() {
  var sheetId = getScriptProperty_('SHEET_ID');
  var spreadsheet = sheetId
    ? SpreadsheetApp.openById(sheetId)
    : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    throw new Error(
      'No spreadsheet available. Bind this script to a spreadsheet or set the SHEET_ID script property.',
    );
  }

  var sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setNumberFormat('@');
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
    return sheet;
  }

  var headerValues = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
  for (var i = 0; i < HEADERS.length; i += 1) {
    if (text_(headerValues[i]) !== HEADERS[i]) {
      throw new Error(
        'Unexpected header in row 1 of sheet "' +
          SHEET_NAME +
          '". Expected: ' +
          HEADERS.join(', '),
      );
    }
  }
  return sheet;
}

function readRecords_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var timeZone = getSheetTimeZone_(sheet);
  var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  var records = [];

  for (var r = 0; r < values.length; r += 1) {
    var row = values[r];
    var id = text_(row[0]);
    if (!id) continue; // Ignore fully blank or malformed rows without an id.

    records.push({
      id: id,
      kind: text_(row[1]),
      registered_date: dateCell_(row[2], timeZone),
      display_name: text_(row[3]),
      ndog_expiration: dateCell_(row[4], timeZone),
      nwog_5_expiration: dateCell_(row[5], timeZone),
      nwog_7_expiration: dateCell_(row[6], timeZone),
      nwog_8_expiration: dateCell_(row[7], timeZone),
      updated_at: timestampCell_(row[8]),
    });
  }
  return records;
}

function getSheetTimeZone_(sheet) {
  // Any Date values read from the sheet were serialized in the spreadsheet's
  // time zone; standalone scripts fall back to the script time zone.
  try {
    var parent = sheet.getParent();
    if (parent) return parent.getSpreadsheetTimeZone();
  } catch (error) {
    // ignore and use the script time zone
  }
  return Session.getScriptTimeZone() || 'UTC';
}

function dateCell_(value, timeZone) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, timeZone, 'yyyy-MM-dd');
  }
  return text_(value);
}

function timestampCell_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return value.toISOString();
  }
  return text_(value);
}

function rewriteSheet_(sheet, records) {
  var values = [HEADERS];
  for (var i = 0; i < records.length; i += 1) {
    var record = records[i];
    values.push([
      record.id,
      record.kind,
      record.registered_date,
      record.display_name,
      record.ndog_expiration || '',
      record.nwog_5_expiration || '',
      record.nwog_7_expiration || '',
      record.nwog_8_expiration || '',
      record.updated_at || '',
    ]);
  }

  // Rewrite columns A–I inside the script lock so dates/ids stay plain text
  // and removed rows do not linger at the bottom. Other columns are untouched.
  var oldRowCount = Math.max(sheet.getLastRow(), 1);
  sheet.getRange(1, 1, oldRowCount, HEADERS.length).clearContent();
  var range = sheet.getRange(1, 1, values.length, HEADERS.length);
  range.setNumberFormat('@');
  range.setValues(values);
  sheet.setFrozenRows(1);
}

// ---------------------------------------------------------------------------
// Record validation & mutations
// ---------------------------------------------------------------------------

/**
 * Apply one incoming record in place. Every record with the same id (including
 * legacy duplicate rows) or the same logical key (kind + registered_date) is
 * removed, then the normalized incoming record is appended. Returns 1.
 */
function applyUpsert_(records, raw) {
  var record = normalizeRecord_(raw);

  for (var i = records.length - 1; i >= 0; i -= 1) {
    var existing = records[i];
    var sameId = existing.id === record.id;
    var sameKey =
      existing.kind === record.kind && existing.registered_date === record.registered_date;
    if (sameId || sameKey) records.splice(i, 1);
  }

  records.push(record);
  return 1;
}

function normalizeRecord_(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Record must be an object.');

  var id = text_(raw.id);
  if (!id) throw new Error('Record id is required.');
  if (id.length > 200) throw new Error('Record id is too long.');

  var kind = text_(raw.kind);
  if (KINDS.indexOf(kind) === -1) {
    throw new Error('Invalid kind "' + kind + '". Expected NDOG, NWOG, 1ST P.FVG or RTH/ORG.');
  }

  var registeredDate = text_(raw.registered_date);
  if (!isValidIsoDate_(registeredDate)) {
    throw new Error('registered_date must be a valid YYYY-MM-DD date.');
  }
  if (kind === 'NWOG' && weekdayUtc_(registeredDate) !== 0) {
    throw new Error('NWOG registered_date must be a Sunday.');
  }

  var ndogExpiration = optionalDate_(raw.ndog_expiration, 'ndog_expiration');
  var nwog5 = optionalDate_(raw.nwog_5_expiration, 'nwog_5_expiration');
  var nwog7 = optionalDate_(raw.nwog_7_expiration, 'nwog_7_expiration');
  var nwog8 = optionalDate_(raw.nwog_8_expiration, 'nwog_8_expiration');

  // Keep only the columns that belong to the record's kind.
  if (kind === 'NWOG') {
    ndogExpiration = '';
  } else {
    nwog5 = '';
    nwog7 = '';
    nwog8 = '';
  }

  var displayName = text_(raw.display_name) || kind + ' ' + shortDate_(registeredDate);
  var updatedAt = text_(raw.updated_at) || new Date().toISOString();

  return {
    id: id,
    kind: kind,
    registered_date: registeredDate,
    display_name: displayName,
    ndog_expiration: ndogExpiration,
    nwog_5_expiration: nwog5,
    nwog_7_expiration: nwog7,
    nwog_8_expiration: nwog8,
    updated_at: updatedAt,
  };
}

function optionalDate_(value, fieldName) {
  var candidate = text_(value);
  if (!candidate) return '';
  if (!isValidIsoDate_(candidate)) {
    throw new Error(fieldName + ' must be a valid YYYY-MM-DD date or empty.');
  }
  return candidate;
}

function pad2_(value) {
  return value < 10 ? '0' + value : String(value);
}

function isValidIsoDate_(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  var parts = value.split('-');
  var year = Number(parts[0]);
  var month = Number(parts[1]);
  var day = Number(parts[2]);
  var date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function weekdayUtc_(isoDate) {
  var parts = isoDate.split('-');
  return new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))).getUTCDay();
}

function shortDate_(isoDate) {
  var parts = isoDate.split('-');
  return pad2_(Number(parts[2])) + ' ' + MONTHS_SHORT[Number(parts[1]) - 1];
}
