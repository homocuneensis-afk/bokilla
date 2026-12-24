/**
 * Bokilla – Toveis Google Apps Script JSON-bro for Google Sheets ("Bokkatalog").
 *
 * Sikkerhets- og redigeringsgarantier:
 * 1. Alle mutasjoner krever BOKILLA_TOKEN (>= 24 tegn i ScriptProperties), konstant-tid sammenligning.
 * 2. doGet(?action=ping) er uautentisert helsesjekk (nøkkelen sendes aldri i URL).
 * 3. list er strengt skrivebeskyttet (ingen ScriptLock / ingen skriving under lesing).
 *    Rader lagt inn manuelt uten Nr. (men med tittel) returneres med Nr.: -rowIndex.
 * 4. patchBook, addBook og onEdit bruker ScriptLock + feltnivå-delta + tillatelsesliste.
 *    Info-status (formelkolonne O) og Nr. kan aldri overskrives av patchBook.
 * 5. Formelinjeksjon hindres (ledende ' foran strenger som starter med = + - @ \t \r).
 * 6. ISBN formateres som ren tekst (@) for å bevare ledende nuller.
 * 7. addBook skanner faktiske bokrader (Nr./Originaltittel/Utgavetittel) slik at
 *    forhåndsutfylt O2:O1000-formel ikke får appendRow til å hoppe til rad 1001.
 */

const SHEET_NAME = 'Bokkatalog';
const TOKEN_PROP = 'BOKILLA_TOKEN';
const TIMEZONE = 'Europe/Oslo';

const HEADER_NR = 'Nr.';
const HEADER_ORIG_TITLE = 'Originaltittel';
const HEADER_ED_TITLE = 'Utgavetittel';
const HEADER_READ_CHECK = 'Lest (avkryss)';
const HEADER_READ_STATUS = 'Lesestatus';
const HEADER_DATE_READ = 'Dato lest';
const HEADER_DATE_STARTED = 'Dato startet';
const HEADER_READ_COUNT = 'Antall ganger lest';
const HEADER_READING_NOTE = 'Lese-notat';
const HEADER_INFO_STATUS = 'Info-status';
const HEADER_ISBN = 'ISBN';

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
]);

const NUMERIC_HEADERS = new Set([
  'Utgivelsesår',
  'Antall ganger lest',
  'Vurdering (★)',
  'Sidetall',
]);

const DATE_HEADERS = new Set(['Dato lest', 'Dato startet']);

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Bokilla')
    .addItem('Vis / Generer nøkkel', 'setupBokillaToken')
    .addItem('Roter nøkkel (lag ny)', 'rotateBokillaToken')
    .addToUi();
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
    if (h) map[h] = idx + 1; // 1-based column index
  });
  return { headers, map };
}

function formatCellValue_(header, val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    if (DATE_HEADERS.has(header)) {
      return Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd');
    }
    return Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd');
  }
  if (header === HEADER_READ_CHECK) {
    if (typeof val === 'boolean') return val;
    const s = String(val).trim().toLowerCase();
    return s === 'true' || s === 'ja' || s === 'x' || s === '1';
  }
  return val;
}

function sanitizeForSheet_(header, val) {
  if (val === null || val === undefined || val === '') return '';
  if (header === HEADER_READ_CHECK) {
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
    return s;
  }
  const str = String(val);
  // Prevent formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function rowToObject_(headers, rowValues, sheetRowIndex) {
  const obj = {};
  headers.forEach((h, idx) => {
    if (!h) return;
    obj[h] = formatCellValue_(h, rowValues[idx]);
  });
  const nrVal = obj[HEADER_NR];
  const hasNr = nrVal !== '' && nrVal !== null && nrVal !== undefined && !isNaN(Number(nrVal));
  if (!hasNr) {
    obj[HEADER_NR] = -sheetRowIndex;
  } else {
    obj[HEADER_NR] = Number(nrVal);
  }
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
    const n = Number(vals[i][0]);
    if (!isNaN(n) && n > maxNr) maxNr = Math.floor(n);
  }
  return maxNr;
}

function findLastDataRow_(sheet, map) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 1;
  const checkCols = [map[HEADER_NR], map[HEADER_ORIG_TITLE], map[HEADER_ED_TITLE]].filter(Boolean);
  let maxData = 1;
  checkCols.forEach(col => {
    const vals = sheet.getRange(2, col, lastRow - 1, 1).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      if (String(vals[i][0] || '').trim() !== '') {
        if (i + 2 > maxData) maxData = i + 2;
        break;
      }
    }
  });
  return maxData;
}

function copyInfoFormulaIfNeeded_(sheet, map, targetRow) {
  const infoCol = map[HEADER_INFO_STATUS];
  if (!infoCol || targetRow <= 1000) return;
  const cell = sheet.getRange(targetRow, infoCol);
  if (cell.getFormula()) return;
  const src = sheet.getRange(2, infoCol);
  if (src.getFormula()) {
    src.copyTo(cell);
  }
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

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Unauthenticated lightweight health check. Never put BOKILLA_TOKEN in URL!
 */
function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || 'ping';
  if (action === 'ping') {
    return jsonResponse_({ ok: true, app: 'Bokilla', version: '1.0' });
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
    if (action === 'list') {
      return jsonResponse_(handleList_());
    }
    if (action === 'addBook') {
      return jsonResponse_(handleAddBook_(body));
    }
    if (action === 'patchBook') {
      return jsonResponse_(handlePatchBook_(body));
    }
    return jsonResponse_({ ok: false, code: 'UNKNOWN_ACTION', error: 'Ukjent handling: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, code: 'SERVER_ERROR', error: String(err && err.message || err) });
  }
}

/**
 * Strictly READ-ONLY list handler (no ScriptLock, no writes).
 */
function handleList_() {
  const sheet = getSheet_();
  const { headers, map } = getHeaderMap_(sheet);
  const lastRow = findLastDataRow_(sheet, map);
  const books = [];
  if (lastRow >= 2 && headers.length > 0) {
    const data = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    for (let i = 0; i < data.length; i++) {
      const sheetRow = i + 2;
      const rowObj = rowToObject_(headers, data[i], sheetRow);
      // Include rows with a positive Nr. or at least a title
      if (rowObj[HEADER_NR] > 0 || hasTitle_(rowObj)) {
        books.push(rowObj);
      }
    }
  }
  return {
    ok: true,
    books: books,
    serverTime: new Date().toISOString(),
  };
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
      if (cached) {
        return JSON.parse(cached);
      }
    }

    const sheet = getSheet_();
    const { headers, map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    if (!nrCol) throw new Error('Mangler kolonnen "' + HEADER_NR + '".');

    const lastDataRow = findLastDataRow_(sheet, map);
    const targetRow = lastDataRow + 1;
    const newNr = findMaxNr_(sheet, nrCol, lastDataRow) + 1;
    const fields = body.fields || {};

    sheet.getRange(targetRow, nrCol).setValue(newNr);

    Object.keys(fields).forEach(h => {
      const trimmed = String(h).trim();
      if (!WRITABLE_HEADERS.has(trimmed)) return;
      const col = map[trimmed];
      if (!col) return;
      const cell = sheet.getRange(targetRow, col);
      if (trimmed === HEADER_ISBN) cell.setNumberFormat('@');
      cell.setValue(sanitizeForSheet_(trimmed, fields[h]));
    });

    copyInfoFormulaIfNeeded_(sheet, map, targetRow);
    SpreadsheetApp.flush();

    const freshValues = sheet.getRange(targetRow, 1, 1, headers.length).getValues()[0];
    const resp = {
      ok: true,
      book: rowToObject_(headers, freshValues, targetRow),
      serverTime: new Date().toISOString(),
    };
    if (reqId) {
      scriptCache.put('add_' + reqId, JSON.stringify(resp), 600);
    }
    return resp;
  } finally {
    lock.releaseLock();
  }
}

function handlePatchBook_(body) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Regnearket er opptatt – prøv igjen om et øyeblikk.' };
  }

  try {
    const sheet = getSheet_();
    const { headers, map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    const origCol = map[HEADER_ORIG_TITLE];
    const edCol = map[HEADER_ED_TITLE];
    if (!nrCol) throw new Error('Mangler kolonnen "' + HEADER_NR + '".');

    const lastDataRow = findLastDataRow_(sheet, map);
    const targetNr = Number(body.nr);
    const expectedTitle = String(body.expectedTitle || '').trim();
    const allRows = lastDataRow >= 2 ? sheet.getRange(2, 1, lastDataRow - 1, headers.length).getValues() : [];

    let matchedRowIdx = -1; // 0-based index into allRows
    let needsStampNr = false;

    if (targetNr < 0) {
      // Manually added row whose Nr. was blank when `list` ran
      const guessIdx = Math.abs(targetNr) - 2;
      const rowMatchesTitle = (rVals) => {
        if (!expectedTitle) return false;
        const t1 = origCol ? String(rVals[origCol - 1] || '').trim() : '';
        const t2 = edCol ? String(rVals[edCol - 1] || '').trim() : '';
        return t1 === expectedTitle || t2 === expectedTitle;
      };
      const isBlankNr = (rVals) => String(rVals[nrCol - 1] || '').trim() === '';

      if (guessIdx >= 0 && guessIdx < allRows.length && isBlankNr(allRows[guessIdx]) && rowMatchesTitle(allRows[guessIdx])) {
        matchedRowIdx = guessIdx;
        needsStampNr = true;
      } else {
        // Fallback scan for blank-Nr rows matching expectedTitle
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
          matchedRowIdx = blankMatches[0];
          needsStampNr = true;
        } else if (stampedMatches.length > 0) {
          return { ok: false, code: 'STALE_ID', error: 'Raden fikk nettopp tildelt et Nr. i Google Sheets – oppdaterer listen.' };
        } else {
          return { ok: false, code: 'NOT_FOUND', error: 'Fant ikke den manuelle raden i Google Sheets.' };
        }
      }
    } else if (!isNaN(targetNr) && targetNr > 0) {
      const hits = [];
      for (let i = 0; i < allRows.length; i++) {
        if (Number(allRows[i][nrCol - 1]) === targetNr) {
          hits.push(i);
        }
      }
      if (hits.length === 0) {
        return { ok: false, code: 'NOT_FOUND', error: 'Rad med Nr. ' + targetNr + ' ble ikke funnet.' };
      }
      if (hits.length > 1) {
        return { ok: false, code: 'DUPLICATE_NR', error: 'Flere rader deler Nr. ' + targetNr + '. Rett opp duplikatet i Google Sheets først.' };
      }
      matchedRowIdx = hits[0];
    } else {
      return { ok: false, code: 'INVALID_NR', error: 'Ugyldig Nr.: ' + body.nr };
    }

    const sheetRow = matchedRowIdx + 2;
    if (needsStampNr) {
      const newNr = findMaxNr_(sheet, nrCol, lastDataRow) + 1;
      sheet.getRange(sheetRow, nrCol).setValue(newNr);
    }

    const patchFields = body.patchFields || {};
    Object.keys(patchFields).forEach(h => {
      const trimmed = String(h).trim();
      if (!WRITABLE_HEADERS.has(trimmed)) return;
      const col = map[trimmed];
      if (!col) return;
      const cell = sheet.getRange(sheetRow, col);
      if (trimmed === HEADER_ISBN) cell.setNumberFormat('@');
      cell.setValue(sanitizeForSheet_(trimmed, patchFields[h]));
    });

    // Server-side safe merge for Ferdiglest transition (preserves concurrent Sheets edits!)
    const serverMerge = body.serverMerge || {};
    if (serverMerge.finishTransition) {
      const liveRow = sheet.getRange(sheetRow, 1, 1, headers.length).getValues()[0];
      const countCol = map[HEADER_READ_COUNT];
      if (countCol) {
        const currentCount = Number(liveRow[countCol - 1]) || 0;
        sheet.getRange(sheetRow, countCol).setValue(currentCount + 1);
      }
      const noteCol = map[HEADER_READING_NOTE];
      if (noteCol && serverMerge.startDate && serverMerge.endDate) {
        const liveNote = liveRow[noteCol - 1];
        const merged = mergeLeseperiodeServer_(liveNote, serverMerge.startDate, serverMerge.endDate);
        if (merged !== String(liveNote || '').trim()) {
          sheet.getRange(sheetRow, noteCol).setValue(sanitizeForSheet_(HEADER_READING_NOTE, merged));
        }
      }
    }

    copyInfoFormulaIfNeeded_(sheet, map, sheetRow);
    SpreadsheetApp.flush();

    const freshValues = sheet.getRange(sheetRow, 1, 1, headers.length).getValues()[0];
    return {
      ok: true,
      book: rowToObject_(headers, freshValues, sheetRow),
      serverTime: new Date().toISOString(),
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Convenience trigger for direct edits inside Google Sheets.
 * - Multi-row safe (iterates e.range.getValues()).
 * - Uses ScriptLock + local incrementing nextNr++ to avoid duplicate Nr.
 * - Auto-stamps Dato lest, Lesestatus="Lest", and Antall ganger lest=1 when checked true.
 * - Sets Lesestatus="Ulest" when unchecked (preserving Dato lest).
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
    const { map } = getHeaderMap_(sheet);
    const nrCol = map[HEADER_NR];
    const readCol = map[HEADER_READ_CHECK];
    const statusCol = map[HEADER_READ_STATUS];
    const dateCol = map[HEADER_DATE_READ];
    const countCol = map[HEADER_READ_COUNT];
    const origCol = map[HEADER_ORIG_TITLE];
    const edCol = map[HEADER_ED_TITLE];

    const startCol = e.range.getColumn();
    const numCols = e.range.getNumColumns();
    const endCol = startCol + numCols - 1;
    const values = e.range.getValues();
    const today = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
    const lastDataRow = findLastDataRow_(sheet, map);
    let nextNr = findMaxNr_(sheet, nrCol, Math.max(lastDataRow, startRow + numRows - 1)) + 1;

    for (let r = 0; r < numRows; r++) {
      const sheetRow = startRow + r;
      if (sheetRow <= 1) continue;

      // 1) Handle Lest (avkryss) checkbox edits
      if (readCol && readCol >= startCol && readCol <= endCol) {
        const val = values[r][readCol - startCol];
        const checked = val === true || String(val).trim().toLowerCase() === 'true';
        if (checked) {
          if (statusCol) {
            const sc = sheet.getRange(sheetRow, statusCol);
            if (!String(sc.getValue() || '').trim()) sc.setValue('Lest');
          }
          if (dateCol) {
            const dc = sheet.getRange(sheetRow, dateCol);
            if (!String(dc.getValue() || '').trim()) {
              const p = today.split('-').map(Number);
              dc.setValue(new Date(p[0], p[1] - 1, p[2], 12, 0, 0));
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

      // 2) Auto-assign Nr. if title entered on a row with blank Nr.
      const editedTitle =
        (origCol && origCol >= startCol && origCol <= endCol && String(values[r][origCol - startCol] || '').trim() !== '') ||
        (edCol && edCol >= startCol && edCol <= endCol && String(values[r][edCol - startCol] || '').trim() !== '');
      if (nrCol && editedTitle) {
        const nrCell = sheet.getRange(sheetRow, nrCol);
        if (String(nrCell.getValue() || '').trim() === '') {
          nrCell.setValue(nextNr++);
        }
        copyInfoFormulaIfNeeded_(sheet, map, sheetRow);
      }
    }
  } finally {
    lock.releaseLock();
  }
}
