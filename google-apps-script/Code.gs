/**
 * Bokilla – Toveis Google Apps Script JSON-bro for Google Sheets ("Bokkatalog").
 *
 * Sikkerhets- og redigeringsgarantier:
 * 1. Alle mutasjoner krever BOKILLA_TOKEN (>= 24 tegn i ScriptProperties), konstant-tid sammenligning.
 * 2. doGet(?action=ping) er uautentisert helsesjekk (nøkkelen sendes aldri i URL).
 * 3. list bruker ScriptLock for konsistent lesing, og er strengt skrivebeskyttet (ingen skriving under lesing).
 *    Rader lagt inn manuelt uten Nr. (men med tittel) returneres med Nr.: -rowIndex.
 * 4. patchBook, addBook, deleteBook og onEdit bruker ScriptLock + feltnivå-delta + tillatelsesliste.
 *    Info-status (formelkolonne O) og Nr. kan aldri overskrives av patchBook.
 * 5. Formelinjeksjon hindres (ledende ' foran strenger som starter med = + - @ \t \r).
 * 6. ISBN formateres som ren tekst (@) for å bevare ledende nuller.
 * 7. addBook skanner faktiske bokrader slik at forhåndsutfylt O2:O1000-formel ikke får appendRow til å hoppe til rad 1001.
 * 8. Støtter to leserprofiler (Moumi & Boubi) på samme rad + trygg sletting (deleteBook).
 */

const SHEET_NAME = 'Bokkatalog';
const TOKEN_PROP = 'BOKILLA_TOKEN';
const TIMEZONE = 'Europe/Oslo';

const HEADER_NR = 'Nr.';
const HEADER_ORIG_TITLE = 'Originaltittel';
const HEADER_ED_TITLE = 'Utgavetittel';
const HEADER_INFO_STATUS = 'Info-status';
const HEADER_ISBN = 'ISBN';

const PROFILE_HEADER_SETS = {
  moumi: {
    check: 'Lest (avkryss)',
    status: 'Lesestatus',
    dateRead: 'Dato lest',
    dateStarted: 'Dato startet',
    count: 'Antall ganger lest',
    note: 'Lese-notat',
  },
  boubi: {
    check: 'Lest (Boubi)',
    status: 'Lesestatus (Boubi)',
    dateRead: 'Dato lest (Boubi)',
    dateStarted: 'Dato startet (Boubi)',
    count: 'Antall ganger lest (Boubi)',
    note: 'Lese-notat (Boubi)',
  },
};

const BOOLEAN_HEADERS = new Set([
  'Lest (avkryss)',
  'Lest (Boubi)',
]);

const WRITABLE_HEADERS = new Set([
  'Hylle / Plassering',
  'Lest (avkryss)',
  'Originaltittel',
  'Forfatter / Redaktør',
  'Forfatter (Etternavn, Fornavn)',
  'Språk (utgave)',
  'Hovedsjanger',
  'Undertema / Stikkord',
  'Forlag',
  'Utgivelsesår',
  'Eierstatus',
  'Lesestatus',
  'Notater / Beskrivelse',
  'Dato lest',
  'Antall ganger lest',
  'Lese-notat',
  'Format',
  'Vurdering (★)',
  'ISBN',
  'Tags / Stemning',
  'Utgavetittel',
  'Originalspråk',
  'Forfatterkjønn',
  'Opprinnelsesland',
  'Sidetall',
  'Omslag-URL',
  'Dato startet',
  'Lesebord / Utlån',
  'Utlån',
  'Lesebord (Moumi)',
  'Lest (Boubi)',
  'Lesestatus (Boubi)',
  'Dato startet (Boubi)',
  'Dato lest (Boubi)',
  'Antall ganger lest (Boubi)',
  'Vurdering (Boubi)',
  'Lese-notat (Boubi)',
  'Lesebord (Boubi)',
]);

const NUMERIC_HEADERS = new Set([
  'Utgivelsesår',
  'Antall ganger lest',
  'Vurdering (★)',
  'Sidetall',
  'Antall ganger lest (Boubi)',
  'Vurdering (Boubi)',
]);

const DATE_HEADERS = new Set([
  'Dato lest',
  'Dato startet',
  'Dato lest (Boubi)',
  'Dato startet (Boubi)',
]);

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Bokilla')
    .addItem('Vis / Generer nøkkel', 'setupBokillaToken')
    .addItem('Roter nøkkel (lag ny)', 'rotateBokillaToken')
    .addSeparator()
    .addItem('Sikre filter over alle kolonner', 'repairFilterWidth')
    .addToUi();
  ensureFullWidthFilter_(getSheet_());
}

function repairFilterWidth() {
  const sheet = getSheet_();
  ensureFullWidthFilter_(sheet);
  SpreadsheetApp.getUi().alert(
    'Filter oppdatert',
    'Filteret dekker nå alle kolonner og rader i Bokkatalog, slik at sortering alltid flytter hele raden samlet.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Ensures the sheet's BasicFilter always spans ALL columns (A..lastCol) and all rows,
 * preventing partial-column sorts. When preserveRowCriteria is true (e.g. onEdit),
 * active user filters are kept intact as long as column coverage is already full-width.
 */
function ensureFullWidthFilter_(sheet, preserveRowCriteria) {
  try {
    if (!sheet) return;
    const lastCol = sheet.getLastColumn();
    const maxRow = sheet.getMaxRows();
    if (lastCol < 1 || maxRow < 2) return;
    const existing = sheet.getFilter();
    if (existing) {
      const r = existing.getRange();
      const coversAllCols = r.getRow() === 1 && r.getColumn() === 1 && r.getNumColumns() >= lastCol;
      if (coversAllCols && (preserveRowCriteria || r.getNumRows() >= sheet.getLastRow())) {
        return;
      }
      existing.remove();
    }
    sheet.getRange(1, 1, maxRow, lastCol).createFilter();
  } catch (err) {
    // Ignore if called from read-only or restricted trigger context
  }
}

function setupBokillaToken() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty(TOKEN_PROP);
  if (!token || token.length < 24) {
    token = generateSecureToken_();
    props.setProperty(TOKEN_PROP, token);
  }
  SpreadsheetApp.getUi().alert(
    'Bokilla-nøkkel (hold privat)',
    'Lim denne nøkkelen inn under Innstillinger i Bokilla:\n\n' + token + '\n\n(Lengde: ' + token.length + ' tegn)',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function rotateBokillaToken() {
  const ui = SpreadsheetApp.getUi();
  const confirm = ui.alert(
    'Rotere Bokilla-nøkkel?',
    'Dette erstatter gammel nøkkel. Alle enheter (PC og mobil) må kobles til på nytt.',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;
  const token = generateSecureToken_();
  PropertiesService.getScriptProperties().setProperty(TOKEN_PROP, token);
  ui.alert('Ny Bokilla-nøkkel', token, ui.ButtonSet.OK);
}

function generateSecureToken_() {
  const bytes = [];
  for (let i = 0; i < 3; i++) {
    bytes.push(Utilities.getUuid().replace(/-/g, ''));
  }
  return bytes.join('').slice(0, 40);
}

function constantTimeEquals_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function verifyToken_(provided) {
  const expected = PropertiesService.getScriptProperties().getProperty(TOKEN_PROP);
  if (typeof expected !== 'string' || expected.length < 24) {
    return { ok: false, code: 'TOKEN_NOT_CONFIGURED', error: 'Kjør Bokilla → Vis / Generer nøkkel i Google Sheets først.' };
  }
  if (typeof provided !== 'string' || !constantTimeEquals_(expected, provided)) {
    return { ok: false, code: 'UNAUTHORIZED', error: 'Ugyldig Bokilla-nøkkel.' };
  }
  return { ok: true };
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error('Fant ikke fanen "' + SHEET_NAME + '".');
  return sheet;
}

function getHeaderMap_(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol < 1) return { headers: [], map: {} };
  const raw = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const headers = raw.map(h => String(h || '').trim());
  const map = {};
  headers.forEach((h, idx) => {
    if (h) map[h] = idx + 1;
  });
  return { headers, map };
}

function getSpreadsheetTimeZone_() {
  try {
    return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone() || TIMEZONE;
  } catch (e) {
    return TIMEZONE;
  }
}

function parsePositiveNr_(val) {
  if (val === '' || val === null || val === undefined) return 0;
  const n = Math.trunc(Number(val));
  return !isNaN(n) && n > 0 ? n : 0;
}

function formatCellValue_(header, val, tz) {
  if (val === null || val === undefined || val === '') return '';
  const zone = tz || TIMEZONE;
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, zone, 'yyyy-MM-dd');
  }
  if (BOOLEAN_HEADERS.has(header)) {
    if (typeof val === 'boolean') return val;
    const s = String(val).trim().toLowerCase();
    return s === 'true' || s === 'ja' || s === 'x' || s === '1';
  }
  return val;
}

function sanitizeForSheet_(header, val) {
  if (val === null || val === undefined || val === '') {
    return BOOLEAN_HEADERS.has(header) ? false : '';
  }
  if (BOOLEAN_HEADERS.has(header)) {
    return val === true || String(val).trim().toLowerCase() === 'true';
  }
  if (header === HEADER_ISBN) {
    return String(val).replace(/[^0-9Xx\-]/g, '').trim();
  }
  if (NUMERIC_HEADERS.has(header)) {
    if (typeof val === 'number' && !isNaN(val)) return val;
    const cleaned = String(val).trim().replace(',', '.');
    const n = Number(cleaned);
    return isNaN(n) ? '' : n;
  }
  if (DATE_HEADERS.has(header)) {
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const parts = s.split('-').map(Number);
      return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
    }
    return '';
  }
  const str = String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function needsTextFormat_(header, val) {
  if (header === HEADER_ISBN) return true;
  if (BOOLEAN_HEADERS.has(header) || NUMERIC_HEADERS.has(header) || DATE_HEADERS.has(header)) return false;
  const s = String(val || '').trim();
  if (!s) return false;
  return /^0\d+/.test(s) || /^[\d\s.,:\/+\-]+$/.test(s);
}

function rowToObject_(headers, rowValues, sheetRowIndex, tz) {
  const obj = {};
  headers.forEach((h, idx) => {
    if (!h) return;
    obj[h] = formatCellValue_(h, rowValues[idx], tz);
  });
  const nr = parsePositiveNr_(obj[HEADER_NR]);
  obj[HEADER_NR] = nr > 0 ? nr : -sheetRowIndex;
  return obj;
}

function hasTitle_(obj) {
  const t1 = String(obj[HEADER_ORIG_TITLE] || '').trim();
  const t2 = String(obj[HEADER_ED_TITLE] || '').trim();
  return t1 !== '' || t2 !== '';
}

function findMaxNr_(sheet, nrCol, lastRow) {
  if (!nrCol || lastRow < 2) return 0;
  const vals = sheet.getRange(2, nrCol, lastRow - 1, 1).getValues();
  let maxNr = 0;
  for (let i = 0; i < vals.length; i++) {
    const n = parsePositiveNr_(vals[i][0]);
    if (n > maxNr) maxNr = n;
  }
  return maxNr;
}

function findLastDataRow_(sheet, map, headerCount) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 1;
  const totalCols = headerCount || sheet.getLastColumn();
  if (totalCols < 1) return 1;
  const infoCol = map[HEADER_INFO_STATUS] || -1;
  const boolCols = new Set();
  BOOLEAN_HEADERS.forEach(h => {
    if (map[h]) boolCols.add(map[h]);
  });

  const vals = sheet.getRange(2, 1, lastRow - 1, totalCols).getValues();
  for (let r = vals.length - 1; r >= 0; r--) {
    const row = vals[r];
    for (let c = 0; c < row.length; c++) {
      const col1 = c + 1;
      if (col1 === infoCol) continue;
      const v = row[c];
      if (boolCols.has(col1) || v === false) {
        if (v === true || String(v).trim().toLowerCase() === 'true') return r + 2;
        continue;
      }
      if (String(v === null || v === undefined ? '' : v).trim() !== '') {
        return r + 2;
      }
    }
  }
  return 1;
}

function copyInfoFormulaIfNeeded_(sheet, map, targetRow) {
  const infoCol = map[HEADER_INFO_STATUS];
  if (!infoCol || targetRow < 2) return;
  const cell = sheet.getRange(targetRow, infoCol);
  if (cell.getFormula()) return;
  const maxProbe = Math.min(10, Math.max(2, sheet.getLastRow()));
  let src = null;
  for (let r = 2; r <= maxProbe; r++) {
    if (r === targetRow) continue;
    const cand = sheet.getRange(r, infoCol);
    if (cand.getFormula()) {
      src = cand;
      break;
    }
  }
  if (src) {
    src.copyTo(cell);
  }
}

function copyCheckboxValidationIfNeeded_(sheet, map, targetRow) {
  if (targetRow < 2) return;
  BOOLEAN_HEADERS.forEach(h => {
    const col = map[h];
    if (!col) return;
    const cell = sheet.getRange(targetRow, col);
    if (cell.getDataValidation()) return;
    const rule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
    cell.setDataValidation(rule);
  });
}

function mergeLeseperiodeServer_(existingNote, startDate, endDate) {
  const existing = String(existingNote || '').trim();
  const s = String(startDate || '').trim();
  const e = String(endDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e) || s > e) {
    return existing;
  }
  const entry = 'Leseperiode: ' + s + '-' + e;
  if (existing.indexOf(entry) !== -1) return existing;
  return existing ? existing + '\n' + entry : entry;
}

function findTargetRow_(sheet, map, headers, lastDataRow, targetNrRaw, expectedTitle) {
  const nrCol = map[HEADER_NR];
  const origCol = map[HEADER_ORIG_TITLE];
  const edCol = map[HEADER_ED_TITLE];
  const targetNr = !isNaN(Number(targetNrRaw)) ? Math.trunc(Number(targetNrRaw)) : NaN;

  if (targetNr < 0) {
    const allRows = lastDataRow >= 2 ? sheet.getRange(2, 1, lastDataRow - 1, headers.length).getValues() : [];
    const guessIdx = Math.abs(targetNr) - 2;
    const rowMatchesTitle = (rVals) => {
      if (!expectedTitle) return false;
      const t1 = origCol ? String(rVals[origCol - 1] || '').trim() : '';
      const t2 = edCol ? String(rVals[edCol - 1] || '').trim() : '';
      return t1 === expectedTitle || t2 === expectedTitle;
    };
    const isBlankNr = (rVals) => parsePositiveNr_(rVals[nrCol - 1]) === 0;

    if (guessIdx >= 0 && guessIdx < allRows.length && isBlankNr(allRows[guessIdx]) && rowMatchesTitle(allRows[guessIdx])) {
      return { ok: true, matchedRowIdx: guessIdx, needsStampNr: true, targetNr };
    }
    const blankMatches = [];
    const stampedMatches = [];
    for (let i = 0; i < allRows.length; i++) {
      if (rowMatchesTitle(allRows[i])) {
        if (isBlankNr(allRows[i])) blankMatches.push(i);
        else stampedMatches.push(i);
      }
    }
    if (blankMatches.length > 1) {
      return { ok: false, code: 'AMBIGUOUS_MATCH', error: 'Flere rader uten Nr. har samme tittel. Fyll inn unikt Nr. i Google Sheets først.' };
    }
    if (blankMatches.length === 1) {
      return { ok: true, matchedRowIdx: blankMatches[0], needsStampNr: true, targetNr };
    }
    if (stampedMatches.length > 0) {
      return { ok: false, code: 'STALE_ID', error: 'Raden fikk nettopp tildelt et Nr. i Google Sheets – oppdaterer listen.' };
    }
    return { ok: false, code: 'NOT_FOUND', error: 'Fant ikke den manuelle raden i Google Sheets.' };
  }

  if (!isNaN(targetNr) && targetNr > 0) {
    const nrVals = lastDataRow >= 2 ? sheet.getRange(2, nrCol, lastDataRow - 1, 1).getValues() : [];
    const hits = [];
    for (let i = 0; i < nrVals.length; i++) {
      if (parsePositiveNr_(nrVals[i][0]) === targetNr) hits.push(i);
    }
    if (hits.length === 0) {
      return { ok: false, code: 'NOT_FOUND', error: 'Rad med Nr. ' + targetNr + ' ble ikke funnet.' };
    }
    if (hits.length > 1) {
      return { ok: false, code: 'DUPLICATE_NR', error: 'Flere rader deler Nr. ' + targetNr + '. Rett opp duplikatet i Google Sheets først.' };
    }
    return { ok: true, matchedRowIdx: hits[0], needsStampNr: false, targetNr };
  }

  return { ok: false, code: 'INVALID_NR', error: 'Ugyldig Nr.: ' + targetNrRaw };
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Unauthenticated lightweight health check. Never put BOKILLA_TOKEN in URL!
 */
function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || 'ping';
  if (action === 'ping') {
    return jsonResponse_({ ok: true, app: 'Bokilla', version: '3.0' });
  }
  return jsonResponse_({ ok: false, code: 'USE_POST', error: 'Bruk POST med nøkkel i body for dataoperasjoner.' });
}

/**
 * Main CORS-safe POST endpoint (expects Content-Type: text/plain;charset=utf-8).
 */
function doPost(e) {
  let body;
  try {
    const raw = (e && e.postData && e.postData.contents) || '';
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse_({ ok: false, code: 'INVALID_JSON', error: 'Ugyldig JSON-forespørsel.' });
  }

  const auth = verifyToken_(body && body.token);
  if (!auth.ok) return jsonResponse_(auth);

  const action = String(body.action || '');
  try {
    if (action === 'list') return jsonResponse_(handleList_());
    if (action === 'addBook') return jsonResponse_(handleAddBook_(body));
    if (action === 'patchBook') return jsonResponse_(handlePatchBook_(body));
    if (action === 'deleteBook') return jsonResponse_(handleDeleteBook_(body));
    return jsonResponse_({ ok: false, code: 'UNKNOWN_ACTION', error: 'Ukjent handling: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, code: 'SERVER_ERROR', error: String(err && err.message || err) });
  }
}

/**
 * Strictly READ-ONLY list handler.
 */
function handleList_() {
  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(10000);
  if (!hasLock) {
    return {
      ok: false,
      code: 'LOCK_TIMEOUT',
      error: 'Regnearket oppdateres akkurat nå – prøv igjen om et øyeblikk.',
    };
  }
  try {
    const sheet = getSheet_();
    const tz = getSpreadsheetTimeZone_();
    const { headers, map } = getHeaderMap_(sheet);
    const lastRow = findLastDataRow_(sheet, map, headers.length);
    const books = [];
    if (lastRow >= 2 && headers.length > 0) {
      const data = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
      for (let i = 0; i < data.length; i++) {
        const sheetRow = i + 2;
        const rowObj = rowToObject_(headers, data[i], sheetRow, tz);
        if (rowObj[HEADER_NR] > 0 || hasTitle_(rowObj)) {
          books.push(rowObj);
        }
      }
    }
    return {
      ok: true,
      apiVersion: '3.0',
      books: books,
      serverTime: new Date().toISOString(),
    };
  } finally {
    lock.releaseLock();
  }
}

function handleAddBook_(body) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Regnearket er opptatt – prøv igjen om et øyeblikk.' };
  }

  try {
    const reqId = typeof body.clientRequestId === 'string' ? body.clientRequestId.trim() : '';
    const scriptCache = CacheService.getScriptCache();
    if (reqId) {
      const cached = scriptCache.get('add_' + reqId);
      if (cached) return JSON.parse(cached);
    }

    const sheet = getSheet_();
    const tz = getSpreadsheetTimeZone_();
    const { headers, map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    if (!nrCol) throw new Error('Mangler kolonnen "' + HEADER_NR + '".');

    const lastDataRow = findLastDataRow_(sheet, map, headers.length);
    const targetRow = lastDataRow + 1;
    if (targetRow > sheet.getMaxRows()) {
      sheet.insertRowsAfter(sheet.getMaxRows(), 100);
    }

    let newNr = findMaxNr_(sheet, nrCol, lastDataRow) + 1;
    const preferredNr = parsePositiveNr_(body.preferredNr);
    if (preferredNr > 0 && lastDataRow >= 2) {
      const nrVals = sheet.getRange(2, nrCol, lastDataRow - 1, 1).getValues();
      const exists = nrVals.some(r => parsePositiveNr_(r[0]) === preferredNr);
      if (!exists) newNr = preferredNr;
    } else if (preferredNr > 0) {
      newNr = preferredNr;
    }

    const fields = body.fields || {};
    const infoCol = map[HEADER_INFO_STATUS] || -1;
    const rowArr = new Array(headers.length).fill('');
    rowArr[nrCol - 1] = newNr;

    // Initialize boolean checkbox columns to false unless explicitly set
    BOOLEAN_HEADERS.forEach(h => {
      const col = map[h];
      if (col) rowArr[col - 1] = false;
    });

    Object.keys(fields).forEach(h => {
      const trimmed = String(h).trim();
      if (!WRITABLE_HEADERS.has(trimmed)) return;
      const col = map[trimmed];
      if (!col) return;
      if (needsTextFormat_(trimmed, fields[h])) {
        sheet.getRange(targetRow, col).setNumberFormat('@');
      }
      rowArr[col - 1] = sanitizeForSheet_(trimmed, fields[h]);
    });

    if (infoCol > 0 && infoCol <= headers.length) {
      if (infoCol > 1) {
        sheet.getRange(targetRow, 1, 1, infoCol - 1).setValues([rowArr.slice(0, infoCol - 1)]);
      }
      if (infoCol < headers.length) {
        sheet.getRange(targetRow, infoCol + 1, 1, headers.length - infoCol).setValues([rowArr.slice(infoCol)]);
      }
    } else {
      sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowArr]);
    }

    copyInfoFormulaIfNeeded_(sheet, map, targetRow);
    copyCheckboxValidationIfNeeded_(sheet, map, targetRow);
    ensureFullWidthFilter_(sheet);
    SpreadsheetApp.flush();

    const freshValues = sheet.getRange(targetRow, 1, 1, headers.length).getValues()[0];
    const resp = {
      ok: true,
      apiVersion: '3.0',
      book: rowToObject_(headers, freshValues, targetRow, tz),
      serverTime: new Date().toISOString(),
    };
    if (reqId) scriptCache.put('add_' + reqId, JSON.stringify(resp), 600);
    return resp;
  } finally {
    lock.releaseLock();
  }
}

function valuesEqual_(header, a, b) {
  const sa = a === null || a === undefined ? '' : String(a).trim();
  const sb = b === null || b === undefined ? '' : String(b).trim();
  if (BOOLEAN_HEADERS.has(header)) {
    const la = sa.toLowerCase();
    const lb = sb.toLowerCase();
    const truthy = { 'true': true, 'ja': true, 'x': true, '1': true };
    const falsy = { 'false': true, '': true };
    const aIsBool = Boolean(truthy[la] || falsy[la]);
    const bIsBool = Boolean(truthy[lb] || falsy[lb]);
    if (aIsBool && bIsBool) return Boolean(truthy[la]) === Boolean(truthy[lb]);
    return sa === sb;
  }
  if (NUMERIC_HEADERS.has(header)) {
    if (sa !== '' && sb !== '') {
      const na = Number(sa.replace(',', '.'));
      const nb = Number(sb.replace(',', '.'));
      if (isFinite(na) && isFinite(nb)) return na === nb;
    }
    return sa === sb;
  }
  return sa === sb;
}

function handlePatchBook_(body) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Regnearket er opptatt – prøv igjen om et øyeblikk.' };
  }

  try {
    const reqId = typeof body.clientRequestId === 'string' ? body.clientRequestId.trim() : '';
    const scriptCache = CacheService.getScriptCache();
    if (reqId) {
      const cached = scriptCache.get('patch_' + reqId);
      if (cached) return JSON.parse(cached);
    }

    const sheet = getSheet_();
    const tz = getSpreadsheetTimeZone_();
    const { headers, map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    if (!nrCol) throw new Error('Mangler kolonnen "' + HEADER_NR + '".');

    const lastDataRow = findLastDataRow_(sheet, map, headers.length);
    const expectedTitle = String(body.expectedTitle || '').trim();
    const found = findTargetRow_(sheet, map, headers, lastDataRow, body.nr, expectedTitle);
    if (!found.ok) return found;

    const sheetRow = found.matchedRowIdx + 2;
    if (found.needsStampNr) {
      const newNr = findMaxNr_(sheet, nrCol, lastDataRow) + 1;
      sheet.getRange(sheetRow, nrCol).setValue(newNr);
    }

    const liveRow = sheet.getRange(sheetRow, 1, 1, headers.length).getValues()[0];
    const patchFields = body.patchFields || {};
    const expectedValues = body.expectedValues || null;

    if (expectedValues) {
      const patchKeys = Object.keys(patchFields);
      for (let i = 0; i < patchKeys.length; i++) {
        const h = patchKeys[i];
        const trimmed = String(h).trim();
        if (!WRITABLE_HEADERS.has(trimmed) || !(h in expectedValues)) continue;
        const col = map[trimmed];
        if (!col) continue;
        const liveRawVal = formatCellValue_(trimmed, liveRow[col - 1], tz);
        const liveRaw = liveRawVal === null || liveRawVal === undefined ? '' : liveRawVal;
        if (!valuesEqual_(trimmed, liveRaw, expectedValues[h]) && !valuesEqual_(trimmed, liveRaw, patchFields[h])) {
          return {
            ok: false,
            code: 'CONFLICT',
            error: 'Feltet "' + trimmed + '" ble endret i Google Sheets imens. Oppdaterer og viser ny verdi.',
            live: rowToObject_(headers, liveRow, sheetRow, tz),
          };
        }
      }
    }

    const serverMerge = body.serverMerge || {};
    const profileKey = serverMerge.profile === 'boubi' ? 'boubi' : 'moumi';
    const pHeaders = PROFILE_HEADER_SETS[profileKey];

    const startCol = map[pHeaders.dateStarted];
    const readCol = map[pHeaders.check];
    const statusCol = map[pHeaders.status];
    const dateCol = map[pHeaders.dateRead];
    const countCol = map[pHeaders.count];
    const noteCol = map[pHeaders.note];

    const liveStart = startCol ? String(formatCellValue_(pHeaders.dateStarted, liveRow[startCol - 1], tz) || '').trim() : '';
    const liveStatus = statusCol ? String(liveRow[statusCol - 1] || '').trim().toLowerCase() : '';
    const liveAlreadyRead = (readCol && formatCellValue_(pHeaders.check, liveRow[readCol - 1], tz) === true)
      || (liveStatus === 'lest');
    const liveDateRead = dateCol ? String(formatCellValue_(pHeaders.dateRead, liveRow[dateCol - 1], tz) || '').trim() : '';
    const liveCount = countCol ? (Number(liveRow[countCol - 1]) || 0) : 0;

    Object.keys(patchFields).forEach(h => {
      const trimmed = String(h).trim();
      if (!WRITABLE_HEADERS.has(trimmed)) return;
      const col = map[trimmed];
      if (!col) return;
      const cell = sheet.getRange(sheetRow, col);
      if (needsTextFormat_(trimmed, patchFields[h])) cell.setNumberFormat('@');
      cell.setValue(sanitizeForSheet_(trimmed, patchFields[h]));
    });

    if (serverMerge.finishTransition) {
      const endDate = String(serverMerge.endDate || '').trim();
      const effectiveStart = liveStart || String(serverMerge.startDate || '').trim();
      const gjenleser = Boolean(serverMerge.explicitReread) || (liveAlreadyRead && (liveStatus === 'leser nå' || liveStatus === 'på pause'));
      const skipIncrement = !gjenleser && ((liveAlreadyRead && !endDate) || (liveAlreadyRead && endDate && liveDateRead === endDate));

      if (countCol && !skipIncrement) {
        const baseCount = (liveAlreadyRead && liveCount === 0) ? 1 : liveCount;
        sheet.getRange(sheetRow, countCol).setValue(baseCount + 1);
      }
      if (noteCol && effectiveStart && endDate) {
        const liveNote = Object.prototype.hasOwnProperty.call(patchFields, pHeaders.note)
          ? patchFields[pHeaders.note]
          : liveRow[noteCol - 1];
        const merged = mergeLeseperiodeServer_(liveNote, effectiveStart, endDate);
        if (merged !== String(liveNote || '').trim()) {
          sheet.getRange(sheetRow, noteCol).setValue(sanitizeForSheet_(pHeaders.note, merged));
        }
      }
    }

    copyInfoFormulaIfNeeded_(sheet, map, sheetRow);
    copyCheckboxValidationIfNeeded_(sheet, map, sheetRow);
    SpreadsheetApp.flush();

    const freshValues = sheet.getRange(sheetRow, 1, 1, headers.length).getValues()[0];
    const resp = {
      ok: true,
      apiVersion: '3.0',
      book: rowToObject_(headers, freshValues, sheetRow, tz),
      serverTime: new Date().toISOString(),
    };
    if (reqId) scriptCache.put('patch_' + reqId, JSON.stringify(resp), 600);
    return resp;
  } finally {
    lock.releaseLock();
  }
}

function handleDeleteBook_(body) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Regnearket er opptatt – prøv igjen om et øyeblikk.' };
  }

  try {
    const reqId = typeof body.clientRequestId === 'string' ? body.clientRequestId.trim() : '';
    const scriptCache = CacheService.getScriptCache();
    if (reqId) {
      const cached = scriptCache.get('del_' + reqId);
      if (cached) return JSON.parse(cached);
    }

    const sheet = getSheet_();
    const tz = getSpreadsheetTimeZone_();
    const { headers, map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    const origCol = map[HEADER_ORIG_TITLE];
    const edCol = map[HEADER_ED_TITLE];
    if (!nrCol) throw new Error('Mangler kolonnen "' + HEADER_NR + '".');

    const lastDataRow = findLastDataRow_(sheet, map, headers.length);
    const expectedTitle = String(body.expectedTitle || '').trim();
    const found = findTargetRow_(sheet, map, headers, lastDataRow, body.nr, expectedTitle);
    if (!found.ok) return found;

    const sheetRow = found.matchedRowIdx + 2;
    const rowVals = sheet.getRange(sheetRow, 1, 1, headers.length).getValues()[0];

    if (found.targetNr > 0 && expectedTitle) {
      const t1 = origCol ? String(rowVals[origCol - 1] || '').trim().toLowerCase() : '';
      const t2 = edCol ? String(rowVals[edCol - 1] || '').trim().toLowerCase() : '';
      const expLow = expectedTitle.toLowerCase();
      if ((t1 || t2) && t1 !== expLow && t2 !== expLow) {
        return {
          ok: false,
          code: 'TITLE_MISMATCH',
          error: 'Tittelen i Google Sheets stemte ikke med boken du prøvde å slette. Oppdater listen først.',
        };
      }
    }

    const deletedBook = rowToObject_(headers, rowVals, sheetRow, tz);
    sheet.deleteRow(sheetRow);
    if (sheet.getMaxRows() < 1000) {
      const prevMax = sheet.getMaxRows();
      const padCount = 1000 - prevMax;
      sheet.insertRowsAfter(prevMax, padCount);
      for (let pr = prevMax + 1; pr <= prevMax + padCount; pr++) {
        copyInfoFormulaIfNeeded_(sheet, map, pr);
      }
    }
    ensureFullWidthFilter_(sheet, false);
    SpreadsheetApp.flush();

    const resp = {
      ok: true,
      apiVersion: '3.0',
      deletedNr: found.targetNr,
      deletedBook: deletedBook,
      serverTime: new Date().toISOString(),
    };
    if (reqId) scriptCache.put('del_' + reqId, JSON.stringify(resp), 600);
    return resp;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Convenience trigger for direct edits inside Google Sheets.
 * - Multi-row safe.
 * - Auto-syncs Lest checkbox -> Lesestatus, Dato lest, Antall ganger lest for BOTH Moumi and Boubi.
 * - Auto-assigns Nr. when a title is entered on a blank-Nr row.
 */
function onEdit(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  if (!sheet || sheet.getName() !== SHEET_NAME) return;

  const startRow = e.range.getRow();
  const numRows = e.range.getNumRows();
  if (startRow + numRows - 1 <= 1) return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return;

  try {
    ensureFullWidthFilter_(sheet, true);
    const { map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    const origCol = map[HEADER_ORIG_TITLE];
    const edCol = map[HEADER_ED_TITLE];

    const startCol = e.range.getColumn();
    const numCols = e.range.getNumColumns();
    const endCol = startCol + numCols - 1;
    const values = e.range.getValues();
    const today = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
    let nextNr = null;

    const profileConfigs = [PROFILE_HEADER_SETS.moumi, PROFILE_HEADER_SETS.boubi];

    for (let r = 0; r < numRows; r++) {
      const sheetRow = startRow + r;
      if (sheetRow <= 1) continue;

      for (let p = 0; p < profileConfigs.length; p++) {
        const cfg = profileConfigs[p];
        const readCol = map[cfg.check];
        if (!readCol || readCol < startCol || readCol > endCol) continue;

        const statusCol = map[cfg.status];
        const dateCol = map[cfg.dateRead];
        const countCol = map[cfg.count];
        const val = values[r][readCol - startCol];
        const checked = val === true || String(val).trim().toLowerCase() === 'true';

        if (checked) {
          if (statusCol) {
            const sc = sheet.getRange(sheetRow, statusCol);
            const curStatus = String(sc.getValue() || '').trim().toLowerCase();
            if (!curStatus || curStatus === 'ulest') sc.setValue('Lest');
          }
          if (dateCol) {
            const dc = sheet.getRange(sheetRow, dateCol);
            if (!String(dc.getValue() || '').trim()) {
              const dtParts = today.split('-').map(Number);
              dc.setValue(new Date(dtParts[0], dtParts[1] - 1, dtParts[2], 12, 0, 0));
            }
          }
          if (countCol) {
            const cc = sheet.getRange(sheetRow, countCol);
            if (!String(cc.getValue() || '').trim()) cc.setValue(1);
          }
        } else {
          if (statusCol) {
            const sc = sheet.getRange(sheetRow, statusCol);
            if (String(sc.getValue() || '').trim().toLowerCase() === 'lest') {
              sc.setValue('Ulest');
            }
          }
        }
      }

      const editedTitle =
        (origCol && origCol >= startCol && origCol <= endCol && String(values[r][origCol - startCol] || '').trim() !== '') ||
        (edCol && edCol >= startCol && edCol <= endCol && String(values[r][edCol - startCol] || '').trim() !== '');
      if (nrCol && editedTitle) {
        const nrCell = sheet.getRange(sheetRow, nrCol);
        if (String(nrCell.getValue() || '').trim() === '') {
          if (nextNr === null) {
            const lastDataRow = findLastDataRow_(sheet, map);
            nextNr = findMaxNr_(sheet, nrCol, Math.max(lastDataRow, startRow + numRows - 1)) + 1;
          }
          nrCell.setValue(nextNr++);
        }
        copyInfoFormulaIfNeeded_(sheet, map, sheetRow);
        copyCheckboxValidationIfNeeded_(sheet, map, sheetRow);
      }
    }
  } finally {
    lock.releaseLock();
  }
}
