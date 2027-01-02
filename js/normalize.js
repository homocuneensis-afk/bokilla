/**
 * Bokilla – Single bidirectional schema map & tolerant normalizer for Google Sheets rows.
 * Supports two personal reader profiles (Moumi – Thomas & Boubi – Emanuele) sharing one
 * physical catalog, plus household loans ("Utlån") and book lifecycle ("Gitt bort").
 */

export const PROFILES = {
  moumi: { id: 'moumi', shortName: 'Moumi', fullName: 'Moumi – Thomas' },
  boubi: { id: 'boubi', shortName: 'Boubi', fullName: 'Boubi – Emanuele' },
};

export const PROFILE_IDS = ['moumi', 'boubi'];

export const READER_FIELD_HEADERS = {
  moumi: {
    isRead: 'Lest (avkryss)',
    readStatus: 'Lesestatus',
    dateStarted: 'Dato startet',
    dateRead: 'Dato lest',
    readCount: 'Antall ganger lest',
    rating: 'Vurdering (★)',
    readingNote: 'Lese-notat',
    readingTableRaw: 'Lesebord (Moumi)',
  },
  boubi: {
    isRead: 'Lest (Boubi)',
    readStatus: 'Lesestatus (Boubi)',
    dateStarted: 'Dato startet (Boubi)',
    dateRead: 'Dato lest (Boubi)',
    readCount: 'Antall ganger lest (Boubi)',
    rating: 'Vurdering (Boubi)',
    readingNote: 'Lese-notat (Boubi)',
    readingTableRaw: 'Lesebord (Boubi)',
  },
};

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
  loanRaw: 'Utlån',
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

export const MOOD_LABELS = {
  dark: 'Mørk',
  mysterious: 'Mystisk',
  reflective: 'Ettertenksom',
  emotional: 'Følelsesladet',
  funny: 'Morsom',
  hopeful: 'Håpefull',
  sad: 'Trist',
  challenging: 'Krevende',
  tense: 'Spennende',
  informative: 'Lærerik',
};

export const TEMPO_LABELS = {
  slow: 'Rolig',
  medium: 'Middels',
  fast: 'Rask',
};

export function formatMoodLabel(mood) {
  const k = String(mood || '').trim().toLowerCase();
  return MOOD_LABELS[k] || (mood ? String(mood) : '');
}

export function formatTempoLabel(tempo) {
  const k = String(tempo || '').trim().toLowerCase();
  return TEMPO_LABELS[k] || (tempo ? String(tempo) : '');
}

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
  s = s.replace(/(\d)[\s\u00A0]+(?=\d{3}\b)/g, '$1');
  if (/^-?\d{1,3}(?:\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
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

  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      return { date: getTodayOsloISO(dt), precision: 'day' };
    }
  }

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

export function extractReadingPeriodDays(leseNotat) {
  const events = extractReadingEvents(leseNotat);
  if (!events.length) return null;
  return events[events.length - 1].days;
}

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

export function parseLoanInfo(loanRaw, ownerStatus = '', legacyRawLoanOrTable = '') {
  const rawPrimary = cleanStr(loanRaw);
  const rawLegacy = cleanStr(legacyRawLoanOrTable);
  const raw = rawPrimary || rawLegacy;
  const lowOwner = cleanStr(ownerStatus).toLowerCase();
  const onReadingTable = /^lesebord\b/i.test(rawLegacy) || /^lesebord\b/i.test(rawPrimary);
  let loanedTo = null;
  let loanDate = null;
  let loanNote = '';

  const parseSegment = (str) => {
    const m = str.match(/^(?:utlånt\s*:\s*)?([^()–-]+?)(?:\s*\(([^)]+)\))?(?:\s*[–-]\s*(.+))?$/i);
    if (!m) return null;
    return {
      borrower: m[1].trim(),
      date: m[2] ? parseSheetDate(m[2].trim()) : null,
      note: m[3] ? m[3].trim() : '',
    };
  };

  if (/^utlånt\s*:/i.test(raw)) {
    const parsed = parseSegment(raw);
    if (parsed && parsed.borrower) {
      loanedTo = parsed.borrower;
      loanDate = parsed.date;
      loanNote = parsed.note;
    }
  } else if (lowOwner === 'utlånt' && raw && !/^lesebord\b/i.test(raw)) {
    const parsed = parseSegment(raw);
    if (parsed && parsed.borrower) {
      loanedTo = parsed.borrower;
      loanDate = parsed.date;
      loanNote = parsed.note;
    }
  }

  return { onReadingTable, loanedTo, loanDate, loanNote };
}

export function formatLoanString(borrower, dateISO = '', note = '') {
  const b = cleanStr(borrower);
  if (!b) return '';
  const d = parseSheetDate(dateISO);
  const n = cleanStr(note);
  let out = `Utlånt: ${b}`;
  if (d) out += ` (${d})`;
  if (n) out += ` – ${n}`;
  return out;
}

export function getDisplayTitle(book) {
  return book.editionTitle || book.originalTitle || 'Ukjent tittel';
}

export function isGivenAway(book) {
  return cleanStr(book?.ownerStatus).toLowerCase() === 'gitt bort';
}

export function isOwnedOnShelf(book) {
  const lowOwner = cleanStr(book?.ownerStatus).toLowerCase();
  return (lowOwner === 'egen' || lowOwner === 'utlånt') && Boolean(book?.isPhysicalFormat);
}

/**
 * Single centralized suggestion eligibility predicate shared by insights, vibes, and wheel.
 */
export function isSuggestionEligible(book, { includeNonPhysical = false } = {}) {
  if (!book || book.isRead) return false;
  const rs = cleanStr(book.readStatus).toLowerCase();
  if (rs === 'ikke lest ferdig (dnf)' || rs === 'leser nå' || rs === 'på pause') return false;
  const lowOwner = cleanStr(book.ownerStatus).toLowerCase();
  if (lowOwner === 'utlånt' || lowOwner === 'gitt bort' || lowOwner === 'ønskeliste' || lowOwner === 'returnert / fjernet') {
    return false;
  }
  if (!includeNonPhysical) {
    return lowOwner === 'egen' && Boolean(book.isPhysicalFormat);
  }
  return true;
}

export function findRawKey(rawObj, header) {
  if (!rawObj || typeof rawObj !== 'object' || !header) return null;
  if (Object.prototype.hasOwnProperty.call(rawObj, header)) return header;
  const target = String(header).trim().toLowerCase();
  for (const k of Object.keys(rawObj)) {
    if (k.trim().toLowerCase() === target) return k;
  }
  return null;
}

export function isReadingNow(bookOrReader) {
  return cleanStr(bookOrReader?.readStatus).toLowerCase() === 'leser nå';
}

export function isPausedReading(bookOrReader) {
  return cleanStr(bookOrReader?.readStatus).toLowerCase() === 'på pause';
}

export function isRereading(bookOrReader) {
  return Boolean(bookOrReader?.isRead) && (isReadingNow(bookOrReader) || isPausedReading(bookOrReader));
}

export function parseReadingTableCell(cellVal, legacyRawLoanOrTable = '') {
  const s = cleanStr(cellVal);
  if (s) {
    const labeled = s.match(/^lesebord\s*#?:?\s*(\d+)$/i);
    if (labeled) {
      const n = Math.round(Number(labeled[1]));
      if (Number.isFinite(n) && n >= 1) return { onReadingTable: true, readingTableRank: n };
    }
    const bareNum = s.match(/^#?(\d+)$/);
    if (bareNum) {
      const n = Math.round(Number(bareNum[1]));
      if (Number.isFinite(n) && n >= 1) return { onReadingTable: true, readingTableRank: n };
      return { onReadingTable: false, readingTableRank: null };
    }
    if (/^lesebord\b/i.test(s) || parseTruthy(s)) {
      return { onReadingTable: true, readingTableRank: null };
    }
    return { onReadingTable: false, readingTableRank: null };
  }
  const leg = cleanStr(legacyRawLoanOrTable);
  if (leg) {
    const labeled = leg.match(/^lesebord\s*#?:?\s*(\d+)$/i);
    if (labeled) {
      const n = Math.round(Number(labeled[1]));
      if (Number.isFinite(n) && n >= 1) return { onReadingTable: true, readingTableRank: n };
    }
    if (/^lesebord\b/i.test(leg)) {
      return { onReadingTable: true, readingTableRank: null };
    }
  }
  return { onReadingTable: false, readingTableRank: null };
}

export function formatReadingTableCell(onReadingTable, readingTableRank = null) {
  if (!onReadingTable) return '';
  const n = readingTableRank !== null && readingTableRank !== undefined && readingTableRank !== ''
    ? Number(readingTableRank)
    : NaN;
  if (Number.isFinite(n) && n >= 1) return `Lesebord ${Math.round(n)}`;
  return 'Lesebord';
}

export function compareReadingListOrder(a, b, profile = null) {
  const raObj = profile && a?.readers?.[profile] ? a.readers[profile] : a;
  const rbObj = profile && b?.readers?.[profile] ? b.readers[profile] : b;
  const ra = Number.isFinite(raObj?.readingTableRank) && raObj.readingTableRank >= 1
    ? raObj.readingTableRank
    : Number.POSITIVE_INFINITY;
  const rb = Number.isFinite(rbObj?.readingTableRank) && rbObj.readingTableRank >= 1
    ? rbObj.readingTableRank
    : Number.POSITIVE_INFINITY;
  return (ra - rb) || ((a?.nr || 0) - (b?.nr || 0));
}

export function getOrderedReadingList(books, { profile = null, includeReadingNow = false } = {}) {
  if (!Array.isArray(books)) return [];
  const filtered = books.filter((b) => {
    if (!b || isGivenAway(b)) return false;
    if (cleanStr(b.ownerStatus).toLowerCase() === 'returnert / fjernet') return false;
    const r = profile && b.readers?.[profile] ? b.readers[profile] : b;
    if (!r?.onReadingTable) return false;
    if (!includeReadingNow && isReadingNow(r)) return false;
    return true;
  });
  return filtered.sort((a, b) => compareReadingListOrder(a, b, profile));
}

function normalizeReaderState(readVal, headersMap, legacyRawLoanOrTable = '') {
  const readStatus = cleanStr(readVal(headersMap.readStatus));
  const isRead = parseTruthy(readVal(headersMap.isRead)) || readStatus.toLowerCase() === 'lest';
  const readingNote = cleanStr(readVal(headersMap.readingNote));
  const ratingRaw = parseSheetNumber(readVal(headersMap.rating));
  const rating = ratingRaw !== null && ratingRaw >= 0 && ratingRaw <= 5 ? Math.round(ratingRaw * 4) / 4 : null;
  const readCountRaw = parseSheetNumber(readVal(headersMap.readCount));
  const readCount = readCountRaw !== null && readCountRaw >= 0 ? Math.round(readCountRaw) : (isRead ? 1 : null);
  const { date: dateRead, precision: dateReadPrecision } = parseSheetDateWithPrecision(readVal(headersMap.dateRead));
  const dateStarted = parseSheetDate(readVal(headersMap.dateStarted));
  const readingEvents = extractReadingEvents(readingNote);
  const readingPeriodDays = readingEvents.length ? readingEvents[readingEvents.length - 1].days : null;
  const readEvents = readingEvents.map((ev) => ({ ...ev, precision: 'day' }));
  if (isRead && dateRead && !readEvents.some((ev) => ev.endDate === dateRead)) {
    readEvents.push({ startDate: null, endDate: dateRead, days: null, precision: dateReadPrecision });
    readEvents.sort((a, b) => (a.endDate || '').localeCompare(b.endDate || ''));
  }

  const { onReadingTable, readingTableRank } = parseReadingTableCell(
    readVal(headersMap.readingTableRaw),
    legacyRawLoanOrTable
  );

  return {
    isRead,
    readStatus,
    dateStarted,
    dateRead,
    dateReadPrecision,
    readCount,
    rating,
    readingNote,
    readingPeriodDays,
    readingEvents,
    readEvents,
    onReadingTable,
    readingTableRank,
  };
}

export function projectBookForProfile(book, profile = 'moumi') {
  if (!book || !book.readers) return book;
  if (profile === 'household') {
    const m = book.readers.moumi;
    const b = book.readers.boubi;
    const isRead = m.isRead || b.isRead;
    const readEvents = [...m.readEvents, ...b.readEvents].sort((a, x) => (a.endDate || '').localeCompare(x.endDate || ''));
    const readingEvents = [...m.readingEvents, ...b.readingEvents].sort((a, x) => (a.endDate || '').localeCompare(x.endDate || ''));
    const dates = [m.dateRead, b.dateRead].filter(Boolean).sort();
    const dateRead = dates.length ? dates[dates.length - 1] : null;
    const dateReadPrecision = dateRead
      ? (dateRead === m.dateRead ? m.dateReadPrecision : b.dateReadPrecision)
      : null;
    const ratings = [m.rating, b.rating].filter((r) => r !== null && r !== undefined);
    const rating = ratings.length
      ? Math.round((ratings.reduce((s, v) => s + v, 0) / ratings.length) * 4) / 4
      : null;
    const readStatus = (isReadingNow(m) || isReadingNow(b))
      ? 'Leser nå'
      : ((!isRead && (isPausedReading(m) || isPausedReading(b)))
        ? 'På pause'
        : (isRead ? 'Lest' : (m.readStatus || b.readStatus || '')));
    return {
      ...book,
      activeProfile: 'household',
      partnerProfile: null,
      partner: null,
      isRead,
      readStatus,
      dateStarted: m.dateStarted || b.dateStarted || null,
      dateRead,
      dateReadPrecision,
      readCount: (m.readCount || 0) + (b.readCount || 0) || null,
      rating,
      hasAnyFiveStar: m.rating === 5 || b.rating === 5,
      readingNote: [m.readingNote ? `Moumi: ${m.readingNote}` : '', b.readingNote ? `Boubi: ${b.readingNote}` : ''].filter(Boolean).join('\n'),
      readingPeriodDays: readingEvents.length ? readingEvents[readingEvents.length - 1].days : null,
      readingEvents,
      readEvents,
      onReadingTable: m.onReadingTable || b.onReadingTable,
      readingTableRank: (() => {
        const ranks = [m.readingTableRank, b.readingTableRank].filter((r) => Number.isFinite(r) && r >= 1);
        return ranks.length ? Math.min(...ranks) : null;
      })(),
    };
  }

  const p = profile === 'boubi' ? 'boubi' : 'moumi';
  const other = p === 'moumi' ? 'boubi' : 'moumi';
  const reader = book.readers[p];
  return {
    ...book,
    activeProfile: p,
    partnerProfile: other,
    partner: book.readers[other],
    ...reader,
  };
}

export function projectCatalogForProfile(books, profile = 'moumi') {
  if (!Array.isArray(books)) return [];
  return books.map((b) => projectBookForProfile(b, profile));
}

export function normalizeBook(raw, fallbackIdx = 0, activeProfile = 'moumi') {
  const readVal = (header) => {
    const rk = findRawKey(raw, header);
    return rk !== null ? raw[rk] : '';
  };

  const nrParsed = parseSheetNumber(readVal(FIELD_TO_HEADER.nr));
  const nr = nrParsed !== null ? Math.trunc(nrParsed) : -(fallbackIdx + 2);
  const format = cleanStr(readVal(FIELD_TO_HEADER.format));
  const isPhysicalFormat = !format || !NON_PHYSICAL_FORMAT_RE.test(format);
  const tagsRaw = cleanStr(readVal(FIELD_TO_HEADER.tagsRaw));
  const { moods, tempo, extraTags } = parseTagsAndMood(tagsRaw);
  const ownerStatus = cleanStr(readVal(FIELD_TO_HEADER.ownerStatus));
  const rawLoanOrTable = cleanStr(readVal(FIELD_TO_HEADER.rawLoanOrTable));
  const loanRaw = cleanStr(readVal(FIELD_TO_HEADER.loanRaw));
  const { loanedTo, loanDate, loanNote } = parseLoanInfo(loanRaw, ownerStatus, rawLoanOrTable);
  const pagesRaw = parseSheetNumber(readVal(FIELD_TO_HEADER.pages));
  const pages = pagesRaw !== null && pagesRaw >= 1 && pagesRaw <= 10000 ? Math.round(pagesRaw) : null;
  const coverUrlRaw = cleanStr(readVal(FIELD_TO_HEADER.coverUrl)).replace(/^http:\/\//i, 'https://');
  const coverUrl = /^https:\/\//i.test(coverUrlRaw) ? coverUrlRaw : '';
  const isbn = normalizeIsbn(readVal(FIELD_TO_HEADER.isbn));
  const isbnValid = isbn ? isValidIsbn(isbn) : true;

  const readers = {
    moumi: normalizeReaderState(readVal, READER_FIELD_HEADERS.moumi, rawLoanOrTable),
    boubi: normalizeReaderState(readVal, READER_FIELD_HEADERS.boubi, ''),
  };

  const baseBook = {
    nr,
    shelf: cleanStr(readVal(FIELD_TO_HEADER.shelf)),
    originalTitle: cleanStr(readVal(FIELD_TO_HEADER.originalTitle)),
    author: cleanStr(readVal(FIELD_TO_HEADER.author)),
    authorSorted: cleanStr(readVal(FIELD_TO_HEADER.authorSorted)),
    editionLanguage: cleanStr(readVal(FIELD_TO_HEADER.editionLanguage)),
    genre: cleanStr(readVal(FIELD_TO_HEADER.genre)),
    subtheme: cleanStr(readVal(FIELD_TO_HEADER.subtheme)),
    publisher: cleanStr(readVal(FIELD_TO_HEADER.publisher)),
    year: parseSheetYear(readVal(FIELD_TO_HEADER.year)),
    ownerStatus,
    notes: cleanStr(readVal(FIELD_TO_HEADER.notes)),
    infoStatus: cleanStr(readVal(FIELD_TO_HEADER.infoStatus)),
    format,
    isPhysicalFormat,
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
    rawLoanOrTable,
    loanRaw: loanRaw || (/^utlånt\s*:/i.test(rawLoanOrTable) ? rawLoanOrTable : ''),
    loanedTo,
    loanDate,
    loanNote,
    readers,
    _raw: raw && typeof raw === 'object' ? { ...raw } : null,
  };

  return projectBookForProfile(baseBook, activeProfile);
}

export function normalizeCatalog(rawRows, activeProfile = 'moumi') {
  if (!Array.isArray(rawRows)) return [];
  const books = [];
  for (let i = 0; i < rawRows.length; i++) {
    const b = normalizeBook(rawRows[i], i, activeProfile);
    if (b.originalTitle || b.editionTitle || b.nr > 0) {
      books.push(b);
    }
  }
  return books;
}

/**
 * Translates canonical camelCase dirty fields to exact Norwegian sheet headers
 * for the specified reader profile. Explicitly skips read-only fields (nr, infoStatus).
 */
export function serializePatchForSheet(dirtyFields, profile = 'moumi') {
  const out = {};
  if (!dirtyFields || typeof dirtyFields !== 'object') return out;
  const p = profile === 'boubi' ? 'boubi' : 'moumi';
  const rMap = READER_FIELD_HEADERS[p];

  for (const [key, value] of Object.entries(dirtyFields)) {
    if (READ_ONLY_FIELDS.has(key)) continue;
    if (key === 'onReadingTable' || key === 'readingTableRank') {
      if (Object.prototype.hasOwnProperty.call(out, rMap.readingTableRaw)) continue;
      const hasRank = Object.prototype.hasOwnProperty.call(dirtyFields, 'readingTableRank');
      const hasBool = Object.prototype.hasOwnProperty.call(dirtyFields, 'onReadingTable');
      const rawRank = hasRank ? dirtyFields.readingTableRank : null;
      const numRank = rawRank !== null && rawRank !== undefined && rawRank !== '' ? Number(rawRank) : NaN;
      const validRank = Number.isFinite(numRank) && numRank >= 1 ? Math.round(numRank) : null;
      const boolVal = hasBool ? Boolean(dirtyFields.onReadingTable) : Boolean(validRank !== null);
      out[rMap.readingTableRaw] = formatReadingTableCell(boolVal, validRank);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(rMap, key)) {
      const hdr = rMap[key];
      out[hdr] = value === null || value === undefined ? '' : value;
      continue;
    }
    const header = FIELD_TO_HEADER[key];
    if (!header) continue;
    out[header] = value === null || value === undefined ? '' : value;
  }
  return out;
}

export function buildExpectedRaw(book, dirtyKeys, profile = 'moumi') {
  const out = {};
  if (!book || !book._raw || typeof book._raw !== 'object' || !Array.isArray(dirtyKeys)) {
    return out;
  }
  const p = profile === 'boubi' ? 'boubi' : 'moumi';
  const rMap = READER_FIELD_HEADERS[p];

  for (const key of dirtyKeys) {
    if (READ_ONLY_FIELDS.has(key)) continue;
    const canonicalHeader = (key === 'onReadingTable' || key === 'readingTableRank')
      ? rMap.readingTableRaw
      : (Object.prototype.hasOwnProperty.call(rMap, key) ? rMap[key] : FIELD_TO_HEADER[key]);
    if (!canonicalHeader) continue;
    const rk = findRawKey(book._raw, canonicalHeader);
    const rawVal = rk !== null ? book._raw[rk] : '';
    // Temporary compatibility guard for pre-B1 Code.gs where false/0 are coerced to ''
    if (rawVal === false || rawVal === 0) continue;
    out[canonicalHeader] = rawVal === null || rawVal === undefined ? '' : rawVal;
  }
  return out;
}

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
    borrowers: uniq(books.map((b) => b.loanedTo)),
    moods: [...allMoods].sort((a, b) => a.localeCompare(b, 'nb')),
  };
}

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
    book.readStatus || '',
    book.readingNote,
    book.readers?.moumi?.readingNote || '',
    book.readers?.boubi?.readingNote || '',
    book.tagsRaw,
    book.isbn,
    book.loanedTo || '',
    book.loanNote || '',
    String(book.year || ''),
    String(book.nr > 0 ? book.nr : ''),
  ].join(' ').toLowerCase();

  return tokens.every((t) => haystack.includes(t));
}

export function isValidOwnerStatus(status) {
  const known = new Set([
    'egen',
    'utlånt',
    'gitt bort',
    'lånt / digitalt',
    'ønskeliste',
    'bibliotekeksemplar (sjekk)',
    'returnert / fjernet',
    'egen (digital)',
    'ikke i eie / lånt',
  ]);
  return known.has(cleanStr(status).toLowerCase());
}

/**
 * Converts a Book back to a full RawRow shape preserving BOTH Moumi and Boubi reader data.
 */
export function bookToRawRow(book) {
  const raw = {};
  for (const [k, header] of Object.entries(FIELD_TO_HEADER)) {
    raw[header] = book[k] === null || book[k] === undefined ? '' : book[k];
  }
  if (book.readers) {
    for (const p of PROFILE_IDS) {
      const r = book.readers[p];
      const h = READER_FIELD_HEADERS[p];
      if (!r || !h) continue;
      raw[h.isRead] = Boolean(r.isRead);
      raw[h.readStatus] = r.readStatus || '';
      raw[h.dateStarted] = r.dateStarted || '';
      raw[h.dateRead] = r.dateRead || '';
      raw[h.readCount] = r.readCount === null || r.readCount === undefined ? '' : r.readCount;
      raw[h.rating] = r.rating === null || r.rating === undefined ? '' : r.rating;
      raw[h.readingNote] = r.readingNote || '';
      raw[h.readingTableRaw] = formatReadingTableCell(r.onReadingTable, r.readingTableRank);
    }
  }
  return raw;
}
