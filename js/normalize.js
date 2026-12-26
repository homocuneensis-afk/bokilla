/**
 * Bokilla – Single bidirectional schema map & tolerant normalizer for Google Sheets rows.
 * Tolerates hand-typed Norwegian dates, comma decimals, truthy checkboxes, #REF!,
 * variant format names ("ebook", "e-bok", "Kindle"), and extra unknown columns.
 */

export const FIELD_TO_HEADER = {
  nr: 'Nr.',
  shelf: 'Hylle / Plassering',
  isRead: 'Lest (avkryss)',
  originalTitle: 'Originaltittel',
  author: 'Forfatter / Redaktør',
  authorSorted: 'Forfatter (Etternavn, Fornavn)',
  editionLanguage: 'Språk (utgave)',
  genre: 'Hovedsjanger',
  subtheme: 'Undertema / Stikkord',
  publisher: 'Forlag',
  year: 'Utgivelsesår',
  ownerStatus: 'Eierstatus',
  readStatus: 'Lesestatus',
  notes: 'Notater / Beskrivelse',
  infoStatus: 'Info-status',
  dateRead: 'Dato lest',
  readCount: 'Antall ganger lest',
  readingNote: 'Lese-notat',
  format: 'Format',
  rating: 'Vurdering (★)',
  isbn: 'ISBN',
  tagsRaw: 'Tags / Stemning',
  editionTitle: 'Utgavetittel',
  originalLanguage: 'Originalspråk',
  gender: 'Forfatterkjønn',
  country: 'Opprinnelsesland',
  pages: 'Sidetall',
  coverUrl: 'Omslag-URL',
  dateStarted: 'Dato startet',
  rawLoanOrTable: 'Lesebord / Utlån',
};

export const READ_ONLY_FIELDS = new Set(['nr', 'infoStatus']);

export const PRESET_MOODS = [
  'dark',
  'mysterious',
  'reflective',
  'emotional',
  'funny',
  'hopeful',
  'sad',
  'challenging',
  'tense',
  'informative',
];

export const PRESET_TEMPOS = ['slow', 'medium', 'fast'];

const NON_PHYSICAL_FORMAT_RE = /digital|e-?bo+k|kindle|pdf|epub|lydbok|audio/i;
const SHEET_ERROR_RE = /^#(REF|N\/A|VALUE|NAME|DIV\/0|ERROR)!?$|^Err:\d+/i;

/**
 * Returns today's date in Europe/Oslo timezone as YYYY-MM-DD (never UTC off-by-one).
 */
export function getTodayOsloISO(dateObj = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Oslo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dateObj);
}

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (SHEET_ERROR_RE.test(s)) return '';
  return s;
}

export function parseTruthy(val) {
  if (val === true || val === 1) return true;
  if (val === false || val === 0 || val === null || val === undefined) return false;
  const s = String(val).trim().toLowerCase();
  return s === 'true' || s === 'ja' || s === 'x' || s === '1' || s === 'lest' || s === '✓';
}

export function parseSheetNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  let s = cleanStr(val);
  if (!s) return null;
  // Strip spaces/NBSP between digit groups (Norwegian thousands separator: "1 024")
  s = s.replace(/(\d)[\s\u00A0]+(?=\d{3}\b)/g, '$1');
  // Treat dot-grouped thousands ("1.024", "12.345") as integer when no comma decimal is present
  if (/^-?\d{1,3}(?:\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  // Extract first number allowing Norwegian comma decimals
  const m = s.match(/-?\d+(?:[.,]\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function normalizeIsbn(raw) {
  let s = cleanStr(raw).replace(/[^0-9Xx]/g, '').toUpperCase();
  if (!s) return '';
  if (/^\d{9}$/.test(s)) {
    s = s.padStart(10, '0');
  }
  return s;
}

export function isValidIsbn(raw) {
  const s = normalizeIsbn(raw);
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += (10 - i) * Number(s[i]);
    sum += s[9] === 'X' ? 10 : Number(s[9]);
    return sum % 11 === 0;
  }
  if (/^(978|979)\d{10}$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += (i % 2 === 0 ? 1 : 3) * Number(s[i]);
    const check = (10 - (sum % 10)) % 10;
    return check === Number(s[12]);
  }
  return false;
}

export function isbnTo13(raw) {
  const s = normalizeIsbn(raw);
  if (/^(978|979)\d{10}$/.test(s)) return s;
  if (/^\d{9}[\dX]$/.test(s)) {
    const core = '978' + s.slice(0, 9);
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += (i % 2 === 0 ? 1 : 3) * Number(core[i]);
    const check = (10 - (sum % 10)) % 10;
    return core + String(check);
  }
  return s;
}

export function parseSheetYear(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    const y = Math.round(val);
    return y >= 1000 && y <= 2100 ? y : null;
  }
  const s = cleanStr(val);
  const m = s.match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
  return m ? Number(m[1]) : null;
}

export function parseSheetDateWithPrecision(val) {
  if (val === null || val === undefined || val === '') return { date: null, precision: null };
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return { date: getTodayOsloISO(val), precision: 'day' };
  }
  const s = cleanStr(val);
  if (!s) return { date: null, precision: null };

  // ISO timestamp with Z or explicit timezone offset -> convert to Europe/Oslo calendar date
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      return { date: getTodayOsloISO(dt), precision: 'day' };
    }
  }

  // ISO date or local ISO timestamp
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (iso) {
    const y = Number(iso[1]);
    const mo = Number(iso[2]);
    const d = Number(iso[3]);
    if (isValidYMD(y, mo, d)) {
      return { date: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, precision: 'day' };
    }
    return { date: null, precision: null };
  }

  // Norwegian DD.MM.YYYY or DD/MM/YYYY
  const no = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (no) {
    const d = Number(no[1]);
    const mo = Number(no[2]);
    const y = Number(no[3]);
    if (isValidYMD(y, mo, d)) {
      return { date: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, precision: 'day' };
    }
    return { date: null, precision: null };
  }

  // Year-only fallback
  const yr = s.match(/^(\d{4})$/);
  if (yr) {
    const y = Number(yr[1]);
    if (y >= 1900 && y <= 2100) return { date: `${y}-01-01`, precision: 'year' };
  }
  return { date: null, precision: null };
}

export function parseSheetDate(val) {
  return parseSheetDateWithPrecision(val).date;
}

function isValidYMD(y, m, d) {
  if (y < 1800 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Parses all reading periods from Leseperiode: ... (supports both multi-line and comma-separated pairs).
 * Returns array sorted ascending by endDate.
 */
export function extractReadingEvents(leseNotat) {
  const s = cleanStr(leseNotat);
  if (!s) return [];
  const events = [];
  const seen = new Set();
  for (const line of s.split(/\r?\n/)) {
    if (!/Leseperiode:/i.test(line)) continue;
    for (const m of line.matchAll(/(\d{4}-\d{2}-\d{2})\s*[-–]\s*(\d{4}-\d{2}-\d{2})/g)) {
      const startDate = m[1];
      const endDate = m[2];
      const d1 = Date.parse(`${startDate}T00:00:00Z`);
      const d2 = Date.parse(`${endDate}T00:00:00Z`);
      if (Number.isNaN(d1) || Number.isNaN(d2) || d2 < d1) continue;
      const key = `${startDate}|${endDate}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({
        startDate,
        endDate,
        days: Math.round((d2 - d1) / 86400000) + 1,
      });
    }
  }
  events.sort((a, b) => a.endDate.localeCompare(b.endDate) || a.startDate.localeCompare(b.startDate));
  return events;
}

/**
 * Extracts reading duration in days from Leseperiode: YYYY-MM-DD-YYYY-MM-DD.
 * Uses the latest valid Leseperiode entry by endDate if multiple re-reads exist.
 */
export function extractReadingPeriodDays(leseNotat) {
  const events = extractReadingEvents(leseNotat);
  if (!events.length) return null;
  return events[events.length - 1].days;
}

/**
 * Appends Leseperiode: <start>-<end> only when startDate exists and startDate <= endDate.
 * Preserves existing note text and any prior Leseperiode entries for re-reads.
 */
export function mergeLeseperiode(existingNote, startDate, endDate) {
  const existing = cleanStr(existingNote);
  const s = parseSheetDate(startDate);
  const e = parseSheetDate(endDate);
  if (!s || !e || s > e) return existing;
  const entry = `Leseperiode: ${s}-${e}`;
  if (existing.includes(entry)) return existing;
  return existing ? `${existing}\n${entry}` : entry;
}

export function parseTagsAndMood(str) {
  const s = cleanStr(str);
  if (!s) return { moods: [], tempo: null, extraTags: [] };

  const moods = [];
  let tempo = null;
  const extraTags = [];

  const parts = s.split('|').map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const moodMatch = part.match(/^Stemning:\s*(.+)$/i);
    const tempoMatch = part.match(/^Tempo:\s*(.+)$/i);
    if (moodMatch) {
      moodMatch[1].split(',').map((m) => m.trim().toLowerCase()).filter(Boolean).forEach((m) => {
        if (!moods.includes(m)) moods.push(m);
      });
    } else if (tempoMatch) {
      tempo = tempoMatch[1].trim().toLowerCase() || null;
    } else {
      part.split(',').map((t) => t.trim()).filter(Boolean).forEach((t) => {
        if (!extraTags.includes(t)) extraTags.push(t);
      });
    }
  }
  return { moods, tempo, extraTags };
}

export function formatTagsAndMood(moods = [], tempo = null, extraTags = []) {
  const segments = [];
  const cleanMoods = [...new Set(moods.map((m) => String(m).trim().toLowerCase()).filter(Boolean))];
  if (cleanMoods.length) segments.push(`Stemning: ${cleanMoods.join(', ')}`);
  if (tempo && String(tempo).trim()) segments.push(`Tempo: ${String(tempo).trim().toLowerCase()}`);
  const cleanExtra = [...new Set(extraTags.map((t) => String(t).trim()).filter(Boolean))];
  if (cleanExtra.length) segments.push(cleanExtra.join(', '));
  return segments.join(' | ');
}

export function parseLoanInfo(rawStr, ownerStatus = '') {
  const raw = cleanStr(rawStr);
  const lowOwner = cleanStr(ownerStatus).toLowerCase();
  const onReadingTable = /^lesebord\b/i.test(raw);
  let loanedTo = null;
  let loanDate = null;

  const loanMatch = raw.match(/^utlånt\s*:\s*([^()]+?)(?:\s*\(([^)]+)\))?$/i);
  if (loanMatch) {
    loanedTo = loanMatch[1].trim();
    loanDate = loanMatch[2] ? parseSheetDate(loanMatch[2].trim()) : null;
  } else if (lowOwner === 'utlånt') {
    loanedTo = raw && !onReadingTable ? raw : null;
  }

  return { onReadingTable, loanedTo, loanDate };
}

export function getDisplayTitle(book) {
  return book.editionTitle || book.originalTitle || 'Ukjent tittel';
}

export function normalizeBook(raw, fallbackIdx = 0) {
  const readVal = (header) => {
    if (raw && Object.prototype.hasOwnProperty.call(raw, header)) return raw[header];
    // Case-insensitive & trimmed fallback
    if (raw) {
      const target = header.trim().toLowerCase();
      for (const k of Object.keys(raw)) {
        if (k.trim().toLowerCase() === target) return raw[k];
      }
    }
    return '';
  };

  const nrParsed = parseSheetNumber(readVal(FIELD_TO_HEADER.nr));
  const nr = nrParsed !== null ? Math.trunc(nrParsed) : -(fallbackIdx + 2);
  const readStatus = cleanStr(readVal(FIELD_TO_HEADER.readStatus));
  const isRead = parseTruthy(readVal(FIELD_TO_HEADER.isRead)) || readStatus.toLowerCase() === 'lest';
  const format = cleanStr(readVal(FIELD_TO_HEADER.format));
  const isPhysicalFormat = !format || !NON_PHYSICAL_FORMAT_RE.test(format);
  const readingNote = cleanStr(readVal(FIELD_TO_HEADER.readingNote));
  const tagsRaw = cleanStr(readVal(FIELD_TO_HEADER.tagsRaw));
  const { moods, tempo, extraTags } = parseTagsAndMood(tagsRaw);
  const ownerStatus = cleanStr(readVal(FIELD_TO_HEADER.ownerStatus));
  const rawLoanOrTable = cleanStr(readVal(FIELD_TO_HEADER.rawLoanOrTable));
  const { onReadingTable, loanedTo, loanDate } = parseLoanInfo(rawLoanOrTable, ownerStatus);
  const ratingRaw = parseSheetNumber(readVal(FIELD_TO_HEADER.rating));
  const rating = ratingRaw !== null && ratingRaw >= 0 && ratingRaw <= 5 ? Math.round(ratingRaw * 4) / 4 : null;
  const pagesRaw = parseSheetNumber(readVal(FIELD_TO_HEADER.pages));
  const pages = pagesRaw !== null && pagesRaw >= 1 && pagesRaw <= 10000 ? Math.round(pagesRaw) : null;
  const readCountRaw = parseSheetNumber(readVal(FIELD_TO_HEADER.readCount));
  const readCount = readCountRaw !== null && readCountRaw >= 0 ? Math.round(readCountRaw) : (isRead ? 1 : null);
  const coverUrlRaw = cleanStr(readVal(FIELD_TO_HEADER.coverUrl));
  const coverUrl = /^https:\/\//i.test(coverUrlRaw) ? coverUrlRaw : '';
  const isbn = normalizeIsbn(readVal(FIELD_TO_HEADER.isbn));
  const isbnValid = isbn ? isValidIsbn(isbn) : true;
  const { date: dateRead, precision: dateReadPrecision } = parseSheetDateWithPrecision(readVal(FIELD_TO_HEADER.dateRead));
  const readingEvents = extractReadingEvents(readingNote);
  const readingPeriodDays = readingEvents.length ? readingEvents[readingEvents.length - 1].days : null;
  const readEvents = readingEvents.length
    ? readingEvents.map((ev) => ({ ...ev, precision: 'day' }))
    : (isRead && dateRead ? [{ startDate: null, endDate: dateRead, days: null, precision: dateReadPrecision }] : []);

  return {
    nr,
    shelf: cleanStr(readVal(FIELD_TO_HEADER.shelf)),
    isRead,
    originalTitle: cleanStr(readVal(FIELD_TO_HEADER.originalTitle)),
    author: cleanStr(readVal(FIELD_TO_HEADER.author)),
    authorSorted: cleanStr(readVal(FIELD_TO_HEADER.authorSorted)),
    editionLanguage: cleanStr(readVal(FIELD_TO_HEADER.editionLanguage)),
    genre: cleanStr(readVal(FIELD_TO_HEADER.genre)),
    subtheme: cleanStr(readVal(FIELD_TO_HEADER.subtheme)),
    publisher: cleanStr(readVal(FIELD_TO_HEADER.publisher)),
    year: parseSheetYear(readVal(FIELD_TO_HEADER.year)),
    ownerStatus,
    readStatus,
    notes: cleanStr(readVal(FIELD_TO_HEADER.notes)),
    infoStatus: cleanStr(readVal(FIELD_TO_HEADER.infoStatus)),
    dateRead,
    dateReadPrecision,
    readCount,
    readingNote,
    readingPeriodDays,
    readingEvents,
    readEvents,
    format,
    isPhysicalFormat,
    rating,
    isbn,
    isbnValid,
    tagsRaw,
    moods,
    tempo,
    extraTags,
    editionTitle: cleanStr(readVal(FIELD_TO_HEADER.editionTitle)),
    originalLanguage: cleanStr(readVal(FIELD_TO_HEADER.originalLanguage)),
    gender: cleanStr(readVal(FIELD_TO_HEADER.gender)) || 'Ukjent',
    country: cleanStr(readVal(FIELD_TO_HEADER.country)) || 'Ukjent',
    pages,
    coverUrl,
    dateStarted: parseSheetDate(readVal(FIELD_TO_HEADER.dateStarted)),
    rawLoanOrTable,
    onReadingTable,
    loanedTo,
    loanDate,
  };
}

export function normalizeCatalog(rawRows) {
  if (!Array.isArray(rawRows)) return [];
  const books = [];
  for (let i = 0; i < rawRows.length; i++) {
    const b = normalizeBook(rawRows[i], i);
    if (b.originalTitle || b.editionTitle || b.nr > 0) {
      books.push(b);
    }
  }
  return books;
}

/**
 * Translates canonical camelCase dirty fields to exact Norwegian sheet headers.
 * Explicitly skips read-only formula/PK fields (nr, infoStatus).
 */
export function serializePatchForSheet(dirtyFields) {
  const out = {};
  if (!dirtyFields || typeof dirtyFields !== 'object') return out;
  for (const [key, value] of Object.entries(dirtyFields)) {
    if (READ_ONLY_FIELDS.has(key)) continue;
    const header = FIELD_TO_HEADER[key];
    if (!header) continue;
    out[header] = value === null || value === undefined ? '' : value;
  }
  return out;
}

/**
 * Computes duplicate positive Nr. numbers across the catalog for Oppryddingskø.
 */
export function findDuplicateNumbers(books) {
  const counts = new Map();
  for (const b of books) {
    if (b.nr > 0) counts.set(b.nr, (counts.get(b.nr) || 0) + 1);
  }
  const dups = new Set();
  for (const [nr, c] of counts.entries()) {
    if (c > 1) dups.add(nr);
  }
  return dups;
}

/**
 * Derives unique dynamic facets directly from live spreadsheet values.
 */
export function extractFacets(books) {
  const uniq = (arr) => [...new Set(arr.filter((v) => v && v !== 'Ukjent'))].sort((a, b) => a.localeCompare(b, 'nb'));
  const allMoods = new Set(PRESET_MOODS);
  for (const b of books) for (const m of b.moods) allMoods.add(m);
  return {
    shelves: uniq(books.map((b) => b.shelf)),
    genres: uniq(books.map((b) => b.genre)),
    editionLanguages: uniq(books.map((b) => b.editionLanguage)),
    originalLanguages: uniq(books.map((b) => b.originalLanguage)),
    countries: uniq(books.map((b) => b.country)),
    genders: uniq(books.map((b) => b.gender)),
    formats: uniq(books.map((b) => b.format)),
    ownerStatuses: uniq(books.map((b) => b.ownerStatus)),
    moods: [...allMoods].sort((a, b) => a.localeCompare(b, 'nb')),
  };
}

/**
 * Dual-title search helper matching both Utgavetittel and Originaltittel plus metadata.
 */
export function matchesSearch(book, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const haystack = [
    book.editionTitle,
    book.originalTitle,
    book.author,
    book.authorSorted,
    book.shelf,
    book.genre,
    book.subtheme,
    book.publisher,
    book.country,
    book.editionLanguage,
    book.originalLanguage,
    book.notes,
    book.readingNote,
    book.tagsRaw,
    book.isbn,
    book.loanedTo || '',
    String(book.year || ''),
    String(book.nr > 0 ? book.nr : ''),
  ].join(' ').toLowerCase();

  return tokens.every((t) => haystack.includes(t));
}

export function isValidOwnerStatus(status) {
  const known = new Set([
    'egen',
    'utlånt',
    'lånt / digitalt',
    'ønskeliste',
    'bibliotekeksemplar (sjekk)',
    'returnert / fjernet',
  ]);
  return known.has(cleanStr(status).toLowerCase());
}

/**
 * Converts a Book back to a RawRow shape for local preview persistence.
 */
export function bookToRawRow(book) {
  const raw = {};
  for (const [k, header] of Object.entries(FIELD_TO_HEADER)) {
    raw[header] = book[k] === null || book[k] === undefined ? '' : book[k];
  }
  return raw;
}
