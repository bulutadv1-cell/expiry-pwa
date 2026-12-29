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
var DASHBOARD_SHEET_NAME = 'Dashboard';
var LEGACY_EMPTY_SHEET_NAME = 'Sheet1';
var TOMBSTONES_SHEET_NAME = 'deletion_tombstones';
var TOMBSTONE_HEADERS = ['id', 'deleted_at'];
var CHANGE_SHEET_NAME = 'sync_changes';
var CHANGE_HEADERS = ['revision', 'type', 'id', 'record_json', 'changed_at'];
// Keep a bounded delta window. Devices older than this window receive a full snapshot.
var CHANGE_LOG_MAX_ENTRIES = 1500;
var CHANGE_LOG_RETAIN_ENTRIES = 1000;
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
var LOCK_TIMEOUT_MS = 10000;

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------

function doGet() {
  return json_({
    ok: true,
    service: 'expiry-sheets',
    actions: ['list', 'changes', 'upsert', 'delete', 'sync'],
    tokenRequired: Boolean(getScriptProperty_('SYNC_TOKEN')),
  });
}

function doPost(e) {
  // Reset request-local memoization in case Apps Script reuses a warm runtime.
  TOMBSTONE_INDEX_CACHE_ = null;
  try {
    var payload = parsePayload_(e);
    authorize_(payload);

    var action = text_(payload.action);
    if (['list', 'changes', 'upsert', 'delete', 'sync'].indexOf(action) === -1) {
      throw new Error('Unknown action. Use list, changes, upsert, delete or sync.');
    }

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
      throw new Error('Sync is busy because another request is still processing. Retry shortly.');
    }
    var rebuildDashboardAfterUnlock = false;
    try {
      var spreadsheet = getSpreadsheet_();
      var changeSheet = getChangeSheet_(spreadsheet);

      // Delta pulls are read-only after the initial change log bootstrap.
      // Avoid loading every registration and tombstone for every routine pull.
      if (action === 'changes') {
        var sinceRevision = Number(payload.sinceRevision);
        if (!Number.isFinite(sinceRevision) || sinceRevision < 0) throw new Error('sinceRevision must be a non-negative number.');
        if (changeSheet.getLastRow() <= 1) {
          var bootstrapSheet = getSheet_(spreadsheet);
          var bootstrapTombstones = getTombstoneSheet_(spreadsheet);
          ensureChangeLogInitialized_(changeSheet, readRecords_(bootstrapSheet), readTombstones_(bootstrapTombstones));
        }
        var requestedRevision = Math.floor(sinceRevision);
        var latestRevision = currentRevision_(changeSheet);
        var oldestRevision = oldestRetainedRevision_(changeSheet);
        // A compacted log cannot serve an older cursor. A cursor ahead of the server
        // also requires a snapshot rather than silently moving the client backwards.
        if ((oldestRevision > 0 && requestedRevision < oldestRevision - 1) || requestedRevision > latestRevision) {
          var snapshotSheet = getSheet_(spreadsheet);
          var snapshotTombstones = getTombstoneSheet_(spreadsheet);
          return json_({ ok: true, resetRequired: true, records: readRecords_(snapshotSheet), tombstones: readTombstones_(snapshotTombstones), revision: latestRevision });
        }
        return json_({ ok: true, resetRequired: false, changes: readChangesSince_(changeSheet, requestedRevision), revision: latestRevision });
      }

      var sheet = getSheet_(spreadsheet);
      var tombstoneSheet = getTombstoneSheet_(spreadsheet);
      var records = readRecords_(sheet);
      ensureChangeLogInitialized_(changeSheet, records, readTombstones_(tombstoneSheet));

      if (action === 'list') {
        return json_({ ok: true, records: records, tombstones: readTombstones_(tombstoneSheet), revision: currentRevision_(changeSheet) });
      }
      if (action === 'upsert') {
        if (!payload.record || typeof payload.record !== 'object') {
          throw new Error('Missing record object.');
        }
        var nextRecords = records.slice();
        var upserted = applyUpsert_(nextRecords, payload.record, tombstoneSheet);
        if (upserted) {
          rewriteSheet_(sheet, nextRecords);
          recordChangeDiff_(changeSheet, tombstoneSheet, records, nextRecords);
          rebuildDashboardAfterUnlock = true;
        }
        return json_({ ok: true, upserts: upserted, deletes: 0 });
      }

      if (action === 'delete') {
        var targetId = text_(payload.id);
        if (!targetId) throw new Error('Missing id.');
        // A repeated delete for an ID already covered by a permanent tombstone
        // must not create another change-log revision.
        var targetWasAlreadyDeleted = !!findTombstone_(tombstoneSheet, targetId);
        recordTombstone_(tombstoneSheet, targetId, new Date().toISOString());
        var kept = [];
        var removed = 0;
        for (var i = 0; i < records.length; i += 1) {
          if (records[i].id === targetId) removed += 1;
          else kept.push(records[i]);
        }
        if (removed > 0) {
          rewriteSheet_(sheet, kept);
          recordChangeDiff_(changeSheet, tombstoneSheet, records, kept);
          rebuildDashboardAfterUnlock = true;
        } else if (!targetWasAlreadyDeleted) {
          appendChange_(changeSheet, 'delete', targetId, null);
        }
        return json_({ ok: true, upserts: 0, deletes: removed });
      }

      // action === 'sync'
      var upsertsPayload = payload.upserts == null ? [] : payload.upserts;
      var deletesPayload = payload.deletes == null ? [] : payload.deletes;
      if (!Array.isArray(upsertsPayload)) throw new Error('"upserts" must be an array.');
      if (!Array.isArray(deletesPayload)) throw new Error('"deletes" must be an array.');

      // Validate the entire batch before persisting any tombstone or row mutation.
      for (var v = 0; v < upsertsPayload.length; v += 1) normalizeRecord_(upsertsPayload[v]);

      var working = records.slice();
      var deleteCount = 0;
      var changed = false;

      // Apply deletes first so an id present in both lists ends up upserted.
      for (var d = 0; d < deletesPayload.length; d += 1) {
        var deleteId = text_(deletesPayload[d]);
        if (!deleteId) continue;
        // Tombstones are permanent; only the first delete for an ID needs
        // a new delete event. Replayed offline queues become idempotent.
        var deleteWasAlreadyTombstoned = !!findTombstone_(tombstoneSheet, deleteId);
        recordTombstone_(tombstoneSheet, deleteId, new Date().toISOString());
        var before = working.length;
        working = working.filter(function (record) {
          return record.id !== deleteId;
        });
        var diff = before - working.length;
        if (diff > 0) {
          deleteCount += diff;
          changed = true;
        } else if (!deleteWasAlreadyTombstoned) {
          // Publish the first delete event even if the record is already absent.
          // Later retries are covered by the permanent tombstone and are no-ops.
          appendChange_(changeSheet, 'delete', deleteId, null);
          changed = true;
        }
      }

      var upsertCount = 0;
      for (var u = 0; u < upsertsPayload.length; u += 1) {
        if (!upsertsPayload[u] || typeof upsertsPayload[u] !== 'object') {
          throw new Error('Each upsert must be a record object.');
        }
        upsertCount += applyUpsert_(working, upsertsPayload[u], tombstoneSheet);
        changed = true;
      }

      if (changed) {
        rewriteSheet_(sheet, working);
        recordChangeDiff_(changeSheet, tombstoneSheet, records, working);
        rebuildDashboardAfterUnlock = true;
      }
      return json_({ ok: true, upserts: upsertCount, deletes: deleteCount });
    } finally {
      lock.releaseLock();
      if (rebuildDashboardAfterUnlock) rebuildDashboardSafe_();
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
  if (!expected) return;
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

function getSpreadsheet_() {
  var sheetId = getScriptProperty_('SHEET_ID');
  var spreadsheet = sheetId
    ? SpreadsheetApp.openById(sheetId)
    : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    throw new Error(
      'No spreadsheet available. Bind this script to a spreadsheet or set the SHEET_ID script property.',
    );
  }
  return spreadsheet;
}

function getSheet_(spreadsheet) {
  spreadsheet = spreadsheet || getSpreadsheet_();
  var sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setNumberFormat('@');
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
    formatRegistrationsSheet_(sheet);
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
    if (!id) continue;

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
  try {
    var parent = sheet.getParent();
    if (parent) return parent.getSpreadsheetTimeZone();
  } catch (error) {
    // ignore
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

  var oldRowCount = Math.max(sheet.getLastRow(), 1);
  sheet.getRange(1, 1, oldRowCount, HEADERS.length).clearContent();
  var range = sheet.getRange(1, 1, values.length, HEADERS.length);
  range.setNumberFormat('@');
  range.setValues(values);
  sheet.setFrozenRows(1);
  formatRegistrationsSheet_(sheet);
}

// Revisioned append-only log. The Apps Script lock serializes revision writes.
function getChangeSheet_(ss) {
  var sheet = ss.getSheetByName(CHANGE_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(CHANGE_SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, CHANGE_HEADERS.length).setNumberFormat('@');
    sheet.getRange(1, 1, 1, CHANGE_HEADERS.length).setValues([CHANGE_HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    var headers = sheet.getRange(1, 1, 1, CHANGE_HEADERS.length).getValues()[0];
    for (var i = 0; i < CHANGE_HEADERS.length; i += 1) if (text_(headers[i]) !== CHANGE_HEADERS[i]) throw new Error('Unexpected sync change log headers.');
  }
  return sheet;
}
function currentRevision_(sheet) {
  var last = sheet.getLastRow();
  return last < 2 ? 0 : (Number(sheet.getRange(last, 1).getValues()[0][0]) || 0);
}
function appendChange_(sheet, type, id, record) {
  var revision = currentRevision_(sheet) + 1;
  var row = [revision, type, id, record ? JSON.stringify(record) : '', new Date().toISOString()];
  var range = sheet.getRange(sheet.getLastRow() + 1, 1, 1, CHANGE_HEADERS.length);
  range.setNumberFormat('@'); range.setValues([row]);
  compactChangeLog_(sheet);
  return revision;
}
function oldestRetainedRevision_(sheet) {
  if (sheet.getLastRow() < 2) return 0;
  return Number(sheet.getRange(2, 1).getValue()) || 0;
}
function compactChangeLog_(sheet) {
  var entryCount = Math.max(0, sheet.getLastRow() - 1);
  if (entryCount <= CHANGE_LOG_MAX_ENTRIES) return;
  var removeCount = entryCount - CHANGE_LOG_RETAIN_ENTRIES;
  if (removeCount > 0) sheet.deleteRows(2, removeCount);
}
function ensureChangeLogInitialized_(sheet, records, tombstones) {
  if (sheet.getLastRow() > 1) return;
  for (var i = 0; i < records.length; i += 1) appendChange_(sheet, 'upsert', records[i].id, records[i]);
  for (var j = 0; j < tombstones.length; j += 1) appendChange_(sheet, 'delete', tombstones[j].id, null);
}
function recordChangeDiff_(sheet, tombstoneSheet, before, after) {
  var oldById = {}; var newById = {};
  before.forEach(function (r) { oldById[r.id] = r; });
  after.forEach(function (r) { newById[r.id] = r; });
  var now = new Date().toISOString();
  Object.keys(oldById).forEach(function (id) {
    if (!newById[id]) { recordTombstone_(tombstoneSheet, id, now); appendChange_(sheet, 'delete', id, null); }
  });
  Object.keys(newById).forEach(function (id) {
    if (!oldById[id] || JSON.stringify(oldById[id]) !== JSON.stringify(newById[id])) appendChange_(sheet, 'upsert', id, newById[id]);
  });
}
function readChangesSince_(sheet, sinceRevision) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  // After compaction, physical row numbers no longer equal revision + 1.
  // Scan the bounded retained window and return only revisions newer than the cursor.
  var values = sheet.getRange(2, 1, last - 1, CHANGE_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i += 1) {
    var revision = Number(values[i][0]) || 0; if (revision <= sinceRevision) continue;
    var type = text_(values[i][1]); var id = text_(values[i][2]); var record = null;
    if (type === 'upsert') { try { record = JSON.parse(text_(values[i][3])); } catch (error) { continue; } }
    if (id && (type === 'delete' || (type === 'upsert' && record))) out.push({ revision: revision, type: type, id: id, record: record, changed_at: timestampCell_(values[i][4]) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Permanent deletion tombstones — retained so stale offline clients cannot resurrect rows.
// ---------------------------------------------------------------------------

function getTombstoneSheet_(ss) {
  ss = ss || getSpreadsheet_();
  var sheet = ss.getSheetByName(TOMBSTONES_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(TOMBSTONES_SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, TOMBSTONE_HEADERS.length).setNumberFormat('@');
    sheet.getRange(1, 1, 1, TOMBSTONE_HEADERS.length).setValues([TOMBSTONE_HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    var headers = sheet.getRange(1, 1, 1, TOMBSTONE_HEADERS.length).getValues()[0];
    for (var i = 0; i < TOMBSTONE_HEADERS.length; i += 1) {
      if (text_(headers[i]) !== TOMBSTONE_HEADERS[i]) throw new Error('Unexpected deletion tombstone sheet headers.');
    }
  }
  return sheet;
}

function readTombstones_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, 2).getValues();
  var out = [];
  for (var i = 0; i < values.length; i += 1) {
    var id = text_(values[i][0]);
    var deletedAt = timestampCell_(values[i][1]);
    if (id && deletedAt) out.push({ id: id, deleted_at: deletedAt });
  }
  return out;
}

// Per-request index: avoids rereading the entire tombstone sheet for every upsert/delete.
var TOMBSTONE_INDEX_CACHE_ = null;

function findTombstone_(sheet, id) {
  if (!TOMBSTONE_INDEX_CACHE_) {
    TOMBSTONE_INDEX_CACHE_ = {};
    var last = sheet.getLastRow();
    if (last >= 2) {
      var values = sheet.getRange(2, 1, last - 1, 2).getValues();
      for (var i = 0; i < values.length; i += 1) {
        var rowId = text_(values[i][0]);
        if (rowId) TOMBSTONE_INDEX_CACHE_[rowId] = { row: i + 2, id: rowId, deleted_at: timestampCell_(values[i][1]) };
      }
    }
  }
  return TOMBSTONE_INDEX_CACHE_[id] || null;
}

function recordTombstone_(sheet, id, deletedAt) {
  if (!id) return;
  var existing = findTombstone_(sheet, id);
  if (existing) {
    if (Date.parse(deletedAt) > Date.parse(existing.deleted_at || '')) {
      sheet.getRange(existing.row, 2).setValue(deletedAt);
      TOMBSTONE_INDEX_CACHE_[id] = { row: existing.row, id: id, deleted_at: deletedAt };
    }
  } else {
    var newRow = sheet.getLastRow() + 1;
    var range = sheet.getRange(newRow, 1, 1, 2);
    range.setNumberFormat('@');
    range.setValues([[id, deletedAt]]);
    if (TOMBSTONE_INDEX_CACHE_) TOMBSTONE_INDEX_CACHE_[id] = { row: newRow, id: id, deleted_at: deletedAt };
  }
}

function removeTombstone_(sheet, id) {
  var existing = findTombstone_(sheet, id);
  if (existing) {
    sheet.deleteRow(existing.row);
    // Deleting a row shifts subsequent row numbers; rebuild lazily on next lookup.
    TOMBSTONE_INDEX_CACHE_ = null;
  }
}

// ---------------------------------------------------------------------------
// Record validation & mutations
// ---------------------------------------------------------------------------

function applyUpsert_(records, raw, tombstoneSheet) {
  var record = normalizeRecord_(raw);
  var tombstone = findTombstone_(tombstoneSheet, record.id);
  if (tombstone) {
    var deletedAt = Date.parse(tombstone.deleted_at || '');
    // Do not let a legacy or malformed client omit updated_at to bypass a permanent deletion.
    var incomingAt = Date.parse(text_(raw.updated_at));
    if (!Number.isFinite(deletedAt) || !Number.isFinite(incomingAt) || incomingAt <= deletedAt) return 0;
  }
  var collisions = [];

  for (var i = 0; i < records.length; i += 1) {
    var existing = records[i];
    var sameId = existing.id === record.id;
    var sameKey =
      existing.kind === record.kind && existing.registered_date === record.registered_date;
    if (sameId || sameKey) collisions.push(i);
  }

  // Last Write Wins: an older edit cannot replace a newer row merely because
  // its network request arrived later. An exact timestamp tie favors incoming.
  var incomingTime = Date.parse(record.updated_at || '');
  for (var c = 0; c < collisions.length; c += 1) {
    var currentTime = Date.parse(records[collisions[c]].updated_at || '');
    if (Number.isFinite(currentTime) && (!Number.isFinite(incomingTime) || currentTime > incomingTime)) {
      return 0;
    }
  }

  if (tombstone) removeTombstone_(tombstoneSheet, record.id);
  for (var j = collisions.length - 1; j >= 0; j -= 1) {
    records.splice(collisions[j], 1);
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
  var registrationWeekday = weekdayUtc_(registeredDate);
  if (kind === 'NWOG' && registrationWeekday !== 0) {
    throw new Error('NWOG registered_date must be a Sunday.');
  }
  if (kind === 'NDOG' && (registrationWeekday < 1 || registrationWeekday > 4)) {
    throw new Error('NDOG registered_date must be Monday through Thursday.');
  }
  if ((kind === '1ST P.FVG' || kind === 'RTH/ORG') && (registrationWeekday < 1 || registrationWeekday > 5)) {
    throw new Error(kind + ' registered_date must be a weekday (Monday through Friday).');
  }

  var ndogExpiration = optionalDate_(raw.ndog_expiration, 'ndog_expiration');
  var nwog5 = optionalDate_(raw.nwog_5_expiration, 'nwog_5_expiration');
  var nwog7 = optionalDate_(raw.nwog_7_expiration, 'nwog_7_expiration');
  var nwog8 = optionalDate_(raw.nwog_8_expiration, 'nwog_8_expiration');

  if (kind === 'NWOG') {
    ndogExpiration = '';
    nwog5 = weeklyExpirationFromSunday_(registeredDate, 5);
    nwog7 = weeklyExpirationFromSunday_(registeredDate, 7);
    nwog8 = weeklyExpirationFromSunday_(registeredDate, 8);
  } else {
    nwog5 = '';
    nwog7 = '';
    nwog8 = '';
    var tradingDays = kind === 'NDOG' ? 5 : kind === '1ST P.FVG' ? 2 : 4;
    ndogExpiration = addTradingDays_(registeredDate, tradingDays);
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

function addTradingDays_(isoDate, count) {
  var parts = isoDate.split('-');
  var date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  var added = 0;
  while (added < count) {
    date.setUTCDate(date.getUTCDate() + 1);
    var day = date.getUTCDay();
    if (day >= 1 && day <= 5) added += 1;
  }
  return date.getUTCFullYear() + '-' + pad2_(date.getUTCMonth() + 1) + '-' + pad2_(date.getUTCDate());
}

function weeklyExpirationFromSunday_(isoDate, weeks) {
  var parts = isoDate.split('-');
  var date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  date.setUTCDate(date.getUTCDate() + 5 + (weeks - 1) * 7);
  return date.getUTCFullYear() + '-' + pad2_(date.getUTCMonth() + 1) + '-' + pad2_(date.getUTCDate());
}

function shortDate_(isoDate) {
  var parts = isoDate.split('-');
  return pad2_(Number(parts[2])) + ' ' + MONTHS_SHORT[Number(parts[1]) - 1];
}

// ---------------------------------------------------------------------------
// Dashboard & styling (Jibyar-inspired)
// ---------------------------------------------------------------------------

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Expiry PWA')
      .addItem('بازسازی داشبورد', 'rebuildExpiryDashboard')
      .addItem('مرتب‌سازی بر اساس نزدیک‌ترین انقضا', 'sortRegistrationsByExpiry_')
      .addToUi();
  } catch (err) {
    // ignore outside UI context
  }
}

/**
 * Safely rebuild the dashboard after a successful mutation.
 * Errors are logged but never propagated so the PWA response is not broken.
 */
function rebuildDashboardSafe_() {
  try {
    rebuildExpiryDashboard();
  } catch (err) {
    Logger.log('Dashboard rebuild failed (non-fatal): ' + (err && err.message ? err.message : String(err)));
  }
}

function rebuildExpiryDashboard() {
  var ss = getSpreadsheet_();
  var regSheet = getSheet_();
  var dashSheet = ss.getSheetByName(DASHBOARD_SHEET_NAME);
  if (!dashSheet) {
    dashSheet = ss.insertSheet(DASHBOARD_SHEET_NAME, 0);
  } else {
    ss.setActiveSheet(dashSheet);
    ss.moveActiveSheet(1);
  }

  formatRegistrationsSheet_(regSheet);
  hideEmptyLegacySheet_(ss, regSheet);

  var records = readRecords_(regSheet);
  var today = startOfToday_();

  var stats = { total: records.length, expired: 0, soon: 0, active: 0 };
  var rows = [];

  for (var i = 0; i < records.length; i += 1) {
    var r = records[i];
    var nearest = nearestExpirationDate_(r);
    var daysLeft = nearest ? Math.round((nearest - today) / 86400000) : null;
    var status = 'بدون انقضا';

    if (daysLeft !== null) {
      if (daysLeft < 0) {
        status = 'منقضی‌شده';
        stats.expired += 1;
      } else if (daysLeft <= 3) {
        status = 'نزدیک انقضا';
        stats.soon += 1;
      } else {
        status = 'فعال';
        stats.active += 1;
      }
    }

    rows.push({
      display_name: r.display_name,
      kind: r.kind,
      registered_date: r.registered_date,
      nearest_str: nearest ? formatIsoDate_(nearest) : '-',
      days_left: daysLeft === null ? 999999 : daysLeft,
      days_label: daysLeft === null ? '-' : String(daysLeft),
      status: status,
    });
  }

  rows.sort(function (a, b) {
    return a.days_left - b.days_left;
  });

  dashSheet.clear();
  dashSheet.setRightToLeft(true);
  dashSheet.setHiddenGridlines(false);

  var maxCols = 6;
  var maxRows = Math.max(rows.length + 10, 26);
  var canvas = dashSheet.getRange(1, 1, maxRows, maxCols);
  canvas.setBackground('#f1f5f9').setFontFamily('Vazir').setVerticalAlignment('middle');

  // Row 1: Title banner
  dashSheet.getRange('A1:F1').merge()
    .setValue('داشبورد انقضا و وضعیت ثبت‌ها — Expiry PWA')
    .setBackground('#065f46')
    .setFontColor('#ffffff')
    .setFontSize(15)
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  dashSheet.setRowHeight(1, 42);

  // Row 2: Subtitle strip
  dashSheet.getRange('A2:F2').merge()
    .setValue('تاریخ امروز: ' + formatIsoDate_(today) + ' | مرتب‌شده بر اساس نزدیک‌ترین انقضا | منبع: registrations')
    .setBackground('#d1fae5')
    .setFontColor('#064e3b')
    .setFontSize(10)
    .setHorizontalAlignment('center');
  dashSheet.setRowHeight(2, 26);

  dashSheet.setRowHeight(3, 10);

  // Row 4-5: KPI cards
  var kpis = [
    { label: 'کل ثبت‌ها', val: stats.total, bg: '#e2e8f0', fg: '#0f172a', colStart: 1, colEnd: 1 },
    { label: 'منقضی‌شده', val: stats.expired, bg: '#fee2e2', fg: '#991b1b', colStart: 2, colEnd: 2 },
    { label: 'نزدیک انقضا (≤۳ روز)', val: stats.soon, bg: '#fef3c7', fg: '#92400e', colStart: 3, colEnd: 4 },
    { label: 'فعال', val: stats.active, bg: '#dcfce7', fg: '#166534', colStart: 5, colEnd: 6 },
  ];

  dashSheet.setRowHeight(4, 26);
  dashSheet.setRowHeight(5, 36);

  for (var k = 0; k < kpis.length; k += 1) {
    var card = kpis[k];
    var lblRange = dashSheet.getRange(4, card.colStart, 1, card.colEnd - card.colStart + 1);
    var valRange = dashSheet.getRange(5, card.colStart, 1, card.colEnd - card.colStart + 1);
    if (card.colEnd > card.colStart) {
      lblRange.merge();
      valRange.merge();
    }
    lblRange.setValue(card.label).setBackground(card.bg).setFontColor(card.fg)
      .setFontWeight('bold').setHorizontalAlignment('center')
      .setBorder(true, true, false, true, false, false, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);

    valRange.setValue(card.val).setBackground('#ffffff').setFontColor(card.fg)
      .setFontSize(16).setFontWeight('bold').setHorizontalAlignment('center')
      .setBorder(false, true, true, true, false, false, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);
  }

  dashSheet.setRowHeight(6, 12);

  // Row 7: Section header
  dashSheet.getRange('A7:F7').merge()
    .setValue('جدول وضعیت انقضا (بر اساس نزدیک‌ترین تاریخ)')
    .setBackground('#0f172a')
    .setFontColor('#ffffff')
    .setFontSize(11)
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  dashSheet.setRowHeight(7, 30);

  // Row 8: Table headers
  var tableHeaders = ['نام نمایشی', 'نوع', 'تاریخ ثبت', 'نزدیک‌ترین انقضا', 'روز مانده', 'وضعیت'];
  dashSheet.getRange(8, 1, 1, 6).setValues([tableHeaders])
    .setBackground('#1e3a8a')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setBorder(true, true, true, true, true, true, '#94a3b8', SpreadsheetApp.BorderStyle.SOLID);
  dashSheet.setRowHeight(8, 30);

  if (rows.length > 0) {
    var tableValues = rows.map(function (item) {
      return [
        item.display_name,
        item.kind,
        item.registered_date,
        item.nearest_str,
        item.days_label,
        item.status,
      ];
    });
    var dataRange = dashSheet.getRange(9, 1, tableValues.length, 6);
    dataRange.setValues(tableValues)
      .setHorizontalAlignment('center')
      .setBorder(true, true, true, true, true, true, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);

    for (var rIdx = 0; rIdx < rows.length; rIdx += 1) {
      var rowNum = 9 + rIdx;
      dashSheet.setRowHeight(rowNum, 26);
      var zebraBg = rIdx % 2 === 0 ? '#ffffff' : '#f8fafc';
      dashSheet.getRange(rowNum, 1, 1, 5).setBackground(zebraBg).setFontColor('#0f172a');

      var st = rows[rIdx].status;
      var bg = '#f1f5f9';
      var fg = '#334155';
      if (st === 'منقضی‌شده') { bg = '#fee2e2'; fg = '#991b1b'; }
      else if (st === 'نزدیک انقضا') { bg = '#fef3c7'; fg = '#92400e'; }
      else if (st === 'فعال') { bg = '#dcfce7'; fg = '#166534'; }
      dashSheet.getRange(rowNum, 6).setBackground(bg).setFontColor(fg).setFontWeight('bold');
    }
  }

  dashSheet.setFrozenRows(8);
  var widths = [28, 15, 16, 19, 13, 17];
  for (var w = 0; w < widths.length; w += 1) {
    dashSheet.setColumnWidth(w + 1, widths[w] * 7);
  }
}

function sortRegistrationsByExpiry_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) throw new Error('Another sync is running. Retry shortly.');
  try {
    var sheet = getSheet_();
    var records = readRecords_(sheet);
    records.sort(function (a, b) {
      var da = nearestExpirationDate_(a);
      var db = nearestExpirationDate_(b);
      var ta = da ? da.getTime() : 9e15;
      var tb = db ? db.getTime() : 9e15;
      return ta - tb;
    });
    rewriteSheet_(sheet, records);
  } finally {
    lock.releaseLock();
  }
  rebuildExpiryDashboard();
}

function formatRegistrationsSheet_(sheet) {
  var lastRow = Math.max(sheet.getLastRow(), 1);
  sheet.setRightToLeft(false);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, HEADERS.length)
    .setBackground('#0f172a')
    .setFontColor('#ffffff')
    .setFontFamily('Vazir')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 32);

  if (lastRow > 1) {
    var body = sheet.getRange(2, 1, lastRow - 1, HEADERS.length);
    body.setFontFamily('Vazir')
      .setVerticalAlignment('middle')
      .setBorder(true, true, true, true, true, true, '#e2e8f0', SpreadsheetApp.BorderStyle.SOLID);
    for (var r = 2; r <= lastRow; r += 1) {
      sheet.setRowHeight(r, 25);
      sheet.getRange(r, 1, 1, HEADERS.length)
        .setBackground(r % 2 === 0 ? '#ffffff' : '#f8fafc');
    }
  }
}

function hideEmptyLegacySheet_(ss, regSheet) {
  var legacy = ss.getSheetByName(LEGACY_EMPTY_SHEET_NAME);
  if (!legacy || legacy.getSheetId() === regSheet.getSheetId()) return;
  if (legacy.getLastRow() === 0 && legacy.getLastColumn() === 0) {
    legacy.hideSheet();
  }
}

function nearestExpirationDate_(record) {
  var fields = [
    record.ndog_expiration,
    record.nwog_5_expiration,
    record.nwog_7_expiration,
    record.nwog_8_expiration,
  ];
  var best = null;
  for (var i = 0; i < fields.length; i += 1) {
    var d = parseIsoDateLocal_(fields[i]);
    if (d && (!best || d.getTime() < best.getTime())) best = d;
  }
  return best;
}

function parseIsoDateLocal_(iso) {
  if (!isValidIsoDate_(iso)) return null;
  var p = iso.split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}

function startOfToday_() {
  var now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatIsoDate_(date) {
  return (
    date.getFullYear() +
    '-' +
    pad2_(date.getMonth() + 1) +
    '-' +
    pad2_(date.getDate())
  );
}