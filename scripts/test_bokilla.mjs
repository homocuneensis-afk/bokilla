/**
 * Bokilla – Automated Unit & Background-Edit Resilience Test Suite (Node.js ESM)
 * Run with: node scripts/test_bokilla.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizeBook,
  normalizeCatalog,
  projectCatalogForProfile,
  serializePatchForSheet,
  parseSheetDate,
  parseSheetDateWithPrecision,
  parseSheetNumber,
  normalizeIsbn,
  isValidIsbn,
  extractReadingEvents,
  extractReadingPeriodDays,
  mergeLeseperiode,
  getTodayOsloISO,
  matchesSearch,
  parseLoanInfo,
  formatLoanString,
  bookToRawRow,
  isReadingNow,
  isPausedReading,
  isRereading,
  formatMoodLabel,
  formatTempoLabel,
  buildExpectedRaw,
  parseReadingTableCell,
  formatReadingTableCell,
  compareReadingListOrder,
  getOrderedReadingList,
  PRESET_MOODS,
  PRESET_TEMPOS,
} from '../js/normalize.js';
import { Store, diffCatalogCount, isValidAppsScriptUrl, encodeConnectHash, decodeConnectHash } from '../js/sync.js';
import { computeInsights, computeExpedition, computeHouseholdComparison, filterByScope, getCleanupItems, pickTonightBooks, detectColumnMisalignment, groupReadingLogByYear } from '../js/insights.js';
import { computeTimelineStats, collectReadEventsForCharts } from '../js/charts.js';
import { getVibeRecommendations, MOOD_TO_VIBE, TEMPO_TO_VIBE, profileBookVibe } from '../js/vibes.js';
import { buildWheelCandidates } from '../js/wheel.js';
import { createClothCoverSVG, getPaletteForBook } from '../js/covers.js';
import { uninvertAuthorName, findDuplicates, searchBooksOnline } from '../js/lookup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const previewPath = path.resolve(__dirname, '../data/local-preview.json');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`  PASS  ${name}`);
  passed++;
}

function makeMemoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

console.log('=== Bokilla Unit & Resilience Tests ===');

await test('Norwegian dates, Europe/Oslo midnight, and invalid date resilience', () => {
  assert.equal(parseSheetDate('24.12.2026'), '2026-12-24');
  assert.equal(parseSheetDate('3/5/2025'), '2025-05-03');
  assert.equal(parseSheetDate('2026-12-13T00:00:00.000Z'), '2026-12-13');
  assert.equal(parseSheetDate('2024'), '2024-01-01');
  assert.equal(parseSheetDate('ikke en dato'), null);
  assert.equal(parseSheetDate('32.13.2026'), null);

  // At 23:30 UTC on Dec 24, Europe/Oslo (UTC+1) is ALREADY Dec 25!
  const osloNextDay = new Date('2026-12-24T23:30:00Z');
  assert.equal(getTodayOsloISO(osloNextDay), '2026-12-25');
  assert.equal(parseSheetDate('2026-12-31T23:00:00.000Z'), '2027-01-01');
  assert.equal(parseSheetDateWithPrecision('2024').precision, 'year');
});

await test('Comma decimals, #REF! resilience, checked Lest without Lesestatus, and ebook regex', () => {
  const raw = {
    'Nr.': 999,
    'Hylle / Plassering': 'Nattbordet',
    'Lest (avkryss)': 'Ja',
    'Lesestatus': '',
    'Originaltittel': 'Testbok',
    'Vurdering (★)': '4,25',
    'Utgivelsesår': 'ca. 1998',
    'Format': 'ebook',
    'Info-status': '#REF!',
    'Lese-notat': 'Bra bok\nLeseperiode: 2026-11-01-2026-11-10',
    'Lesebord / Utlån': 'lesebord',
  };
  const b = normalizeBook(raw);
  assert.equal(b.shelf, 'Nattbordet');
  assert.equal(b.isRead, true);
  assert.equal(b.rating, 4.25);
  assert.equal(b.year, 1998);
  assert.equal(b.isPhysicalFormat, false);
  assert.equal(b.infoStatus, '');
  assert.equal(b.readingPeriodDays, 10);
  assert.equal(b.onReadingTable, true);
  assert.equal(parseSheetNumber('#N/A'), null);
});

await test('Leseperiode edge cases (null, backdated, re-read preservation)', () => {
  assert.equal(mergeLeseperiode('Fin bok', '', '2026-12-24'), 'Fin bok');
  assert.equal(mergeLeseperiode('Fin bok', '2026-12-25', '2026-12-24'), 'Fin bok'); // backdated
  assert.equal(
    mergeLeseperiode('Leseperiode: 2024-01-01-2024-01-10', '2026-12-01', '2026-12-10'),
    'Leseperiode: 2024-01-01-2024-01-10\nLeseperiode: 2026-12-01-2026-12-10'
  );
  assert.equal(
    extractReadingPeriodDays('Leseperiode: 2024-01-01-2024-01-10\nLeseperiode: 2026-12-01-2026-12-05'),
    5
  );
  assert.equal(parseLoanInfo('', 'Utlånt').loanedTo, null);
  assert.equal(parseLoanInfo('Utlånt: Marte (2026-12-20)', 'Utlånt').loanedTo, 'Marte');
});

await test('serializePatchForSheet blocks read-only Nr. and Info-status', () => {
  const out = serializePatchForSheet({
    nr: 123,
    infoStatus: 'Fake',
    readStatus: 'Leser nå',
    dateStarted: '2026-12-24',
  });
  assert.deepEqual(out, { 'Lesestatus': 'Leser nå', 'Dato startet': '2026-12-24' });
});

await test('QR #connect= hash validation and encoding round-trip', () => {
  const url = 'https://script.google.com/macros/s/AKfycbx123456789/exec';
  const tok = 'a'.repeat(32);
  assert.equal(isValidAppsScriptUrl(url), true);
  assert.equal(isValidAppsScriptUrl('https://evil.example.com/macros/s/x/exec'), false);
  const hash = encodeConnectHash(url, tok);
  assert.deepEqual(decodeConnectHash(hash), { apiUrl: url, token: tok });
  assert.equal(decodeConnectHash(encodeConnectHash('https://evil.com/x', tok)), null);
});

await test('Ferdiglest delta-only patch preserves concurrent Sheets Notater & Lesebord/Utlån', async () => {
  const calls = [];
  const serverRow = {
    'Nr.': 42,
    'Hylle / Plassering': 'Bilde 1',
    'Lest (avkryss)': false,
    'Originaltittel': 'Test',
    'Utgavetittel': 'Test',
    'Notater / Beskrivelse': 'Gammelt notat',
    'Lesebord / Utlån': 'Utlånt: Per (2026-12-01)',
    'Antall ganger lest': 0,
  };
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (body.action === 'list') {
      return { ok: true, text: async () => JSON.stringify({ ok: true, books: [serverRow], serverTime: '2026-12-24T12:00:00Z' }) };
    }
    if (body.action === 'patchBook') {
      // Simulate concurrent background edit made in Google Sheets BEFORE patch arrives
      const live = { ...serverRow, 'Notater / Beskrivelse': 'Endret i Sheets!' };
      Object.assign(live, body.patchFields);
      if (body.serverMerge?.finishTransition) live['Antall ganger lest'] = (live['Antall ganger lest'] || 0) + 1;
      return { ok: true, text: async () => JSON.stringify({ ok: true, book: live, serverTime: '2026-12-24T12:01:00Z' }) };
    }
    return { ok: true, text: async () => JSON.stringify({ ok: false }) };
  };

  const store = new Store({ storage: makeMemoryStorage(), fetchImpl: fakeFetch });
  store.saveConfig({ apiUrl: 'https://script.google.com/macros/s/abc/exec', token: 'x'.repeat(32) });
  await store.syncNow({ force: true });
  const res = await store.patchBook(
    42,
    { isRead: true, readStatus: 'Lest', dateRead: '2026-12-24' },
    'Test',
    { finishTransition: true, startDate: '2026-12-20', endDate: '2026-12-24' }
  );
  assert.equal(res.ok, true);
  assert.equal(res.book.notes, 'Endret i Sheets!');
  assert.equal(res.book.rawLoanOrTable, 'Utlånt: Per (2026-12-01)');
  assert.equal(res.book.readCount, 1);
  // Assert untouched field was NOT included in patchFields
  const patchCall = calls.find((c) => c.action === 'patchBook');
  assert.equal('Notater / Beskrivelse' in patchCall.patchFields, false);
  assert.equal('Lesebord / Utlån' in patchCall.patchFields, false);
});

await test('Manual blank-Nr row (nr < 0) promotes to permanent Nr. and handles STALE_ID', async () => {
  let step = 0;
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'patchBook' && step === 0) {
      step++;
      return {
        ok: true,
        text: async () => JSON.stringify({
          ok: true,
          book: { 'Nr.': 570, 'Originaltittel': 'Manuell Bok', 'Lesestatus': 'Leser nå' },
          serverTime: '2026-12-24T12:05:00Z',
        }),
      };
    }
    if (body.action === 'patchBook' && step === 1) {
      return { ok: true, text: async () => JSON.stringify({ ok: false, code: 'STALE_ID', error: 'Raden fikk nytt Nr.' }) };
    }
    return { ok: true, text: async () => JSON.stringify({ ok: true, books: [], serverTime: '2026-12-24T12:06:00Z' }) };
  };

  const store = new Store({ storage: makeMemoryStorage(), fetchImpl: fakeFetch });
  store.saveConfig({ apiUrl: 'https://script.google.com/macros/s/abc/exec', token: 'y'.repeat(32) });
  store.books = normalizeCatalog([{ 'Nr.': -571, 'Originaltittel': 'Manuell Bok' }]);
  const res = await store.patchBook(-571, { readStatus: 'Leser nå' }, 'Manuell Bok');
  assert.equal(res.ok, true);
  assert.equal(store.books[0].nr, 570);

  const stale = await store.patchBook(-572, { readStatus: 'Leser nå' }, 'Annen Bok');
  assert.equal(stale.code, 'STALE_ID');
});

await test('Bingo stability after completing Squares 1, 4, and 9', () => {
  const year = getTodayOsloISO().slice(0, 4);
  const sample = normalizeCatalog([
    { 'Nr.': 1, 'Hylle / Plassering': 'Hylle A', 'Originaltittel': 'Fav Bok', 'Forfatter (Etternavn, Fornavn)': 'Skram, Amalie', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Dato lest': '2025-05-01', 'Vurdering (★)': 5, 'Opprinnelsesland': 'Norge', 'Forfatterkjønn': 'Kvinne' },
    // First-ever book read on Urørt hylle + new country Japan + distinct 5★ revisit
    { 'Nr.': 2, 'Hylle / Plassering': 'Urørt B', 'Originaltittel': 'Ny H', 'Forfatter (Etternavn, Fornavn)': 'Skram, Amalie', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Dato lest': `${year}-03-10`, 'Opprinnelsesland': 'Japan', 'Forfatterkjønn': 'Kvinne', 'Originalspråk': 'Japansk', 'Språk (utgave)': 'Engelsk' },
  ]);
  const exp = computeExpedition(sample, 35, `${year}-06-15`);
  assert.equal(exp.bingo.length, 9);
  assert.equal(exp.bingo.find((b) => b.id === 'untouched-shelf').done, true, 'Square 1 must stay done');
  assert.equal(exp.bingo.find((b) => b.id === 'five-star-return').done, true, 'Square 4 must match distinct book');
  assert.equal(exp.bingo.find((b) => b.id === 'new-country').done, true, 'Square 9 must stay done');
});

await test('Bokilla v2: Lest uten dato, comma Leseperiode, ISBN, vibes, wheel, DNF exclusion, covers & lookup', () => {
  // Lest uten dato: counted in totalPhysicalRead, excluded from readThisYearCount
  const noDateSample = normalizeCatalog([
    { 'Nr.': 1, 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Lesestatus': 'Lest', 'Dato lest': '', 'Originaltittel': 'Gammel bok' },
    { 'Nr.': 2, 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Lesestatus': 'Lest', 'Dato lest': '2026-05-01', 'Originaltittel': 'Årets bok' },
  ]);
  const expNoDate = computeExpedition(noDateSample, 35, '2026-08-01');
  assert.equal(expNoDate.totalPhysicalRead, 2);
  assert.equal(expNoDate.readThisYearCount, 1);

  // Comma-separated re-read Leseperiode
  const evs = extractReadingEvents('Leseperiode: 2026-12-06-2026-12-13, 2025-09-12-2025-09-16');
  assert.equal(evs.length, 2);
  assert.equal(evs[0].endDate, '2025-09-16');
  assert.equal(evs[1].endDate, '2026-12-13');

  // ISBN & Norwegian thousands separator
  assert.equal(normalizeIsbn('99448882'), '99448882');
  assert.equal(normalizeIsbn('099448882'), '0099448882');
  assert.equal(isValidIsbn('9780140032193'), false);
  assert.equal(parseSheetNumber('1.024'), 1024);

  // Vibes & Wheel exclude DNF and Leser nå
  const poolSample = normalizeCatalog([
    { 'Nr.': 1, 'Eierstatus': 'Egen', 'Hovedsjanger': 'Roman', 'Lesestatus': 'Ikke lest ferdig (DNF)', 'Originaltittel': 'DNF Bok' },
    { 'Nr.': 2, 'Eierstatus': 'Egen', 'Hovedsjanger': 'Roman', 'Lesestatus': 'Leser nå', 'Originaltittel': 'Aktiv Bok' },
    { 'Nr.': 3, 'Eierstatus': 'Egen', 'Hovedsjanger': 'Roman', 'Lesestatus': '', 'Originaltittel': 'Ulest Bok' },
    { 'Nr.': 4, 'Eierstatus': 'Returnert / Fjernet', 'Originaltittel': 'Ukjent', 'Forfatter / Redaktør': 'Ukjent' },
  ]);
  assert.equal(pickTonightBooks(poolSample, {}, 5).totalMatches, 1);
  assert.equal(buildWheelCandidates(poolSample, { mode: 'all' }).totalPool, 1);
  assert.equal(getVibeRecommendations(poolSample, { season: '', mood: '', tempo: '' }).length, 1);
  assert.equal(getCleanupItems(poolSample).length, 0);

  // Covers XSS escape & Lookup Unicode/uninvert
  const svg = createClothCoverSVG({ originalTitle: '<script>alert(1)</script>', author: 'Test', genre: 'Roman' });
  assert.equal(svg.includes('<script>'), false);
  assert.equal(uninvertAuthorName('Fosse, Jon'), 'Jon Fosse');
  const dups = findDuplicates({ editionTitle: 'Café', author: 'Test' }, normalizeCatalog([{ 'Nr.': 9, 'Originaltittel': 'Cafe', 'Forfatter / Redaktør': 'Test' }]));
  assert.equal(dups.length, 1);
});

await test('Bokilla v3: Dual profiles (Moumi & Boubi), Gitt bort vs Delete/Undo, Utlån & Partner Picks', async () => {
  const dualRow = {
    'Nr.': 101,
    'Hylle / Plassering': 'Bilde 1',
    'Originaltittel': 'Fellesbok',
    'Utgavetittel': 'Fellesbok',
    'Forfatter / Redaktør': 'Forfatter A',
    'Eierstatus': 'Egen',
    'Hovedsjanger': 'Roman',
    'Tags / Stemning': 'Stemning: dark | Tempo: slow',
    'Lest (avkryss)': true,
    'Lesestatus': 'Lest',
    'Dato lest': '2026-04-10',
    'Vurdering (★)': 5,
    'Lese-notat': 'Fantastisk',
    'Lesebord (Moumi)': '',
    'Lest (Boubi)': false,
    'Lesestatus (Boubi)': '',
    'Lesebord (Boubi)': 'Lesebord',
  };
  const asMoumi = normalizeBook(dualRow, 0, 'moumi');
  assert.equal(asMoumi.isRead, true);
  assert.equal(asMoumi.rating, 5);
  assert.equal(asMoumi.onReadingTable, false);
  assert.equal(asMoumi.partner.isRead, false);
  assert.equal(asMoumi.partner.onReadingTable, true);

  const asBoubi = projectCatalogForProfile([asMoumi], 'boubi')[0];
  assert.equal(asBoubi.isRead, false);
  assert.equal(asBoubi.onReadingTable, true);
  assert.equal(asBoubi.partner.isRead, true);
  assert.equal(asBoubi.partner.rating, 5);

  // serializePatchForSheet as boubi must write to (Boubi) columns only
  const patchBoubi = serializePatchForSheet({ isRead: true, rating: 4.5, onReadingTable: false }, 'boubi');
  assert.deepEqual(patchBoubi, {
    'Lest (Boubi)': true,
    'Vurdering (Boubi)': 4.5,
    'Lesebord (Boubi)': '',
  });
  const roundRaw = bookToRawRow(asMoumi);
  assert.equal(roundRaw['Lest (avkryss)'], true);
  assert.equal(roundRaw['Lesebord (Boubi)'], 'Lesebord');

  // Partner picks & wheel
  const partnerPool = normalizeCatalog([
    { ...dualRow, 'Lesebord (Boubi)': '' },
    { ...dualRow, 'Nr.': 102, 'Originaltittel': 'Bok 2', 'Utgavetittel': 'Bok 2', 'Lesebord (Boubi)': '' },
    { ...dualRow, 'Nr.': 103, 'Originaltittel': 'Bok 3', 'Utgavetittel': 'Bok 3', 'Lesebord (Boubi)': '' },
  ], 'boubi');
  assert.equal(pickTonightBooks(partnerPool, { partnerFavOnly: true }, 3).totalMatches, 3);
  assert.equal(buildWheelCandidates(partnerPool, { mode: 'partner' }).totalPool, 3);

  // Gitt bort: excluded from owned_physical/suggestions/wheel, retained in reading stats (scope='all')
  const givenBook = normalizeBook({ ...dualRow, 'Nr.': 104, 'Eierstatus': 'Gitt bort' }, 0, 'moumi');
  assert.equal(filterByScope([givenBook], 'owned_physical').length, 0);
  assert.equal(filterByScope([givenBook], 'all').length, 1);
  assert.equal(pickTonightBooks([givenBook], {}, 5).totalMatches, 0);
  assert.equal(buildWheelCandidates([givenBook], { mode: 'all' }).totalPool, 0);
  assert.equal(getVibeRecommendations([givenBook], { season: '', mood: '', tempo: '' }).length, 0);
  assert.equal(getCleanupItems([givenBook]).length, 0);

  // Loan formatting & parsing
  const loanStr = formatLoanString('Marte', '2026-12-27', 'hyttetur');
  assert.equal(loanStr, 'Utlånt: Marte (2026-12-27) – hyttetur');
  const parsedLoan = parseLoanInfo(loanStr, 'Utlånt', '');
  assert.equal(parsedLoan.loanedTo, 'Marte');
  assert.equal(parsedLoan.loanDate, '2026-12-27');
  assert.equal(parsedLoan.loanNote, 'hyttetur');

  // Store deleteBook + restoreDeletedBook + profile switch
  const calls = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (body.action === 'deleteBook') {
      return { ok: true, text: async () => JSON.stringify({ ok: true, deletedNr: body.nr, deletedBook: dualRow, serverTime: '2026-12-27T12:00:00Z' }) };
    }
    if (body.action === 'addBook') {
      return { ok: true, text: async () => JSON.stringify({ ok: true, book: { ...body.fields, 'Nr.': body.preferredNr || 101 }, serverTime: '2026-12-27T12:01:00Z' }) };
    }
    return { ok: true, text: async () => JSON.stringify({ ok: false }) };
  };
  const store = new Store({ storage: makeMemoryStorage(), fetchImpl: fakeFetch });
  store.saveConfig({ apiUrl: 'https://script.google.com/macros/s/abc/exec', token: 'z'.repeat(32) });
  store.books = normalizeCatalog([dualRow], 'moumi');
  store.setActiveProfile('boubi');
  assert.equal(store.books[0].isRead, false);
  const delRes = await store.deleteBook(101, 'Fellesbok');
  assert.equal(delRes.ok, true);
  assert.equal(store.books.length, 0);
  const restRes = await store.restoreDeletedBook(delRes.deletedRaw);
  assert.equal(restRes.ok, true);
  assert.equal(store.books.length, 1);
  assert.equal(store.books[0].readers.moumi.isRead, true);

  // Household comparison
  const hh = computeHouseholdComparison([asMoumi]);
  assert.equal(hh.ownedTotal, 1);
  assert.equal(hh.moumiReadOwned, 1);
  assert.equal(hh.boubiReadOwned, 0);
  assert.equal(hh.eitherReadOwned, 1);
  assert.equal(hh.bothReadOwned, 0);
});

await test('Bokilla v3.1: Offline FIFO outbox, optimistic UI, paused vibes, household 5★ & Workspace URL', async () => {
  // Workspace Apps Script URL validation
  assert.equal(isValidAppsScriptUrl('https://script.google.com/a/macros/example.com/s/AKfycbx123/exec'), true);
  assert.equal(isValidAppsScriptUrl('https://script.google.com/macros/s/AKfycbx123/dev'), false);

  // Centralized eligibility excludes På pause across vibes too
  const pausedRow = { 'Nr.': 200, 'Eierstatus': 'Egen', 'Hovedsjanger': 'Roman', 'Lesestatus': 'På pause', 'Originaltittel': 'Pausebok' };
  const pausedNorm = normalizeCatalog([pausedRow], 'moumi');
  assert.equal(getVibeRecommendations(pausedNorm, { season: '', mood: '', tempo: '' }).length, 0);

  // Household lens sums per-reader 2026 reads & keeps hasAnyFiveStar when ratings are 5 and 4 (avg 4.5)
  const hhRows = normalizeCatalog([
    {
      'Nr.': 201,
      'Eierstatus': 'Egen',
      'Originaltittel': 'Felles 5/4',
      'Forfatter (Etternavn, Fornavn)': 'Fosse, Jon',
      'Lest (avkryss)': true,
      'Lesestatus': 'Lest',
      'Dato lest': '2026-03-01',
      'Vurdering (★)': 5,
      'Lest (Boubi)': true,
      'Lesestatus (Boubi)': 'Lest',
      'Dato lest (Boubi)': '2026-04-01',
      'Vurdering (Boubi)': 4,
    },
    {
      'Nr.': 202,
      'Eierstatus': 'Egen',
      'Originaltittel': 'Felles gjenbesøk',
      'Forfatter (Etternavn, Fornavn)': 'Fosse, Jon',
      'Lest (avkryss)': true,
      'Lesestatus': 'Lest',
      'Dato lest': '2026-05-01',
    },
  ], 'household');
  assert.equal(hhRows[0].rating, 4.5);
  assert.equal(hhRows[0].hasAnyFiveStar, true);
  const hhExp = computeExpedition(hhRows, 60, '2026-08-01');
  assert.equal(hhExp.readThisYearCount, 3, 'Household should count 2 reads of Nr. 201 + 1 read of Nr. 202');
  assert.equal(hhExp.bingo.find((b) => b.id === 'five-star-return').done, true, 'Square 4 should match when either partner rated 5★');

  // Optimistic offline queue + strict FIFO ordering + promoted Nr. + CONFLICT handling
  let online = false;
  const sentActions = [];
  const notifications = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    sentActions.push({ nr: body.nr, patchFields: body.patchFields });
    if (body.nr === -570 && body.patchFields['Lesestatus'] === 'Leser nå') {
      return { ok: true, text: async () => JSON.stringify({ ok: true, apiVersion: '3.0', book: { 'Nr.': 570, 'Originaltittel': 'Ny manuell', 'Lesestatus': 'Leser nå' } }) };
    }
    if (body.nr === 570 && body.patchFields['Lesebord (Moumi)'] === 'Lesebord') {
      return { ok: true, text: async () => JSON.stringify({ ok: true, apiVersion: '3.0', book: { 'Nr.': 570, 'Originaltittel': 'Ny manuell', 'Lesestatus': 'Leser nå', 'Lesebord (Moumi)': 'Lesebord' } }) };
    }
    return { ok: true, text: async () => JSON.stringify({ ok: false, code: 'CONFLICT', error: 'Konflikt oppdaget', live: { 'Nr.': 570, 'Originaltittel': 'Ny manuell', 'Lesestatus': 'På pause' } }) };
  };
  const store = new Store({
    storage: makeMemoryStorage(),
    fetchImpl: fakeFetch,
    onEvent: (ev) => notifications.push(ev),
  });
  store.isOnline = () => online;
  store.saveConfig({ apiUrl: 'https://script.google.com/macros/s/abc/exec', token: 'q'.repeat(32) });
  store.books = normalizeCatalog([{ 'Nr.': -570, 'Originaltittel': 'Ny manuell' }], 'moumi');

  const q1 = await store.patchBook(-570, { readStatus: 'Leser nå' }, 'Ny manuell', null, { queueOffline: true });
  assert.equal(q1.queued, true);
  assert.equal(store.books[0].readStatus, 'Leser nå', 'Optimistic UI update must apply immediately while offline');
  const q2 = await store.patchBook(-570, { onReadingTable: true }, 'Ny manuell', null, { queueOffline: true });
  assert.equal(q2.queued, true);
  assert.equal(store.getPendingOutboxCount(), 2);

  online = true;
  const flushed = await store.flushOutbox();
  assert.equal(flushed, 2);
  assert.equal(sentActions[0].nr, -570);
  assert.equal(sentActions[1].nr, 570, 'Second queued item must reuse promoted positive Nr.');
  assert.equal(store.getPendingOutboxCount(), 0);
});

await test('Re-reading lifecycle: Lest tidligere + Leser nå / På pause / Lesebordet / Ferdig gjenlest', async () => {
  const baseRow = {
    'Nr.': 301,
    'Eierstatus': 'Egen',
    'Hovedsjanger': 'Roman',
    'Originaltittel': 'Gjenlesingsbok',
    'Utgavetittel': 'Gjenlesingsbok',
    'Lest (avkryss)': true,
    'Lesestatus': 'Lest',
    'Dato lest': '2024-05-10',
    'Antall ganger lest': 1,
    'Vurdering (★)': 5,
    'Lese-notat': '',
    'Lesebord (Moumi)': '',
  };

  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.action === 'patchBook') {
      const live = { ...baseRow, ...body.patchFields };
      if (body.serverMerge?.finishTransition) {
        live['Antall ganger lest'] = (baseRow['Antall ganger lest'] || 0) + 1;
        if (body.serverMerge.startDate && body.serverMerge.endDate) {
          live['Lese-notat'] = `Leseperiode: ${body.serverMerge.startDate}-${body.serverMerge.endDate}`;
        }
      }
      return { ok: true, text: async () => JSON.stringify({ ok: true, apiVersion: '3.0', book: live }) };
    }
    return { ok: true, text: async () => JSON.stringify({ ok: false }) };
  };

  const store = new Store({ storage: makeMemoryStorage(), fetchImpl: fakeFetch });
  store.saveConfig({ apiUrl: 'https://script.google.com/macros/s/abc/exec', token: 'r'.repeat(32) });
  store.books = normalizeCatalog([baseRow], 'moumi');

  // 1. Place previously-read book on Lesebordet -> eligible for Wheel table mode
  await store.patchBook(301, { onReadingTable: true }, 'Gjenlesingsbok');
  assert.equal(buildWheelCandidates(store.books, { mode: 'table' }).totalPool, 1);

  // 2. Start re-reading: keeps isRead === true while Leser nå === true
  await store.patchBook(301, { readStatus: 'Leser nå', dateStarted: '2026-12-27', onReadingTable: false }, 'Gjenlesingsbok');
  const active = store.books[0];
  assert.equal(active.isRead, true);
  assert.equal(isReadingNow(active), true);
  assert.equal(isRereading(active), true);
  assert.equal(computeExpedition(store.books, 35, '2026-12-27').totalPhysicalRead, 1);
  assert.equal(pickTonightBooks(store.books, {}, 5).totalMatches, 0);
  assert.equal(getVibeRecommendations(store.books, { season: '', mood: '', tempo: '' }).length, 0);
  assert.equal(buildWheelCandidates(store.books, { mode: 'all' }).totalPool, 0);

  // 3. Pause re-reading -> still isRead + isPausedReading + isRereading
  await store.patchBook(301, { readStatus: 'På pause' }, 'Gjenlesingsbok');
  assert.equal(store.books[0].isRead, true);
  assert.equal(isPausedReading(store.books[0]), true);
  assert.equal(isRereading(store.books[0]), true);

  // 4. Finish re-reading -> increments readCount to 2, updates dateRead, appends Leseperiode
  await store.patchBook(
    301,
    { isRead: true, readStatus: 'Lest', dateRead: '2026-12-30', dateStarted: '' },
    'Gjenlesingsbok',
    { finishTransition: true, startDate: '2026-12-27', endDate: '2026-12-30' }
  );
  assert.equal(store.books[0].readCount, 2);
  assert.equal(store.books[0].dateRead, '2026-12-30');
  assert.equal(isRereading(store.books[0]), false);
  assert.ok(store.books[0].readingNote.includes('Leseperiode: 2026-12-27-2026-12-30'));
  assert.equal(computeExpedition(store.books, 35, '2026-12-30').readThisYearCount, 1);

  // 5. Merge readEvents when Lese-notat has older Leseperiode and Dato lest has newer date
  const mergedEvBook = normalizeBook({
    ...baseRow,
    'Lese-notat': 'Leseperiode: 2025-02-15-2025-02-19',
    'Dato lest': '2026-12-27',
  });
  assert.deepEqual(mergedEvBook.readEvents.map((e) => e.endDate), ['2025-02-19', '2026-12-27']);

  // 6. Cancel re-read restores Lest while preserving original read history
  store.books = normalizeCatalog([{ ...baseRow, 'Lesestatus': 'Leser nå', 'Dato startet': '2026-12-27' }], 'moumi');
  await store.patchBook(301, { readStatus: 'Lest', dateStarted: '' }, 'Gjenlesingsbok');
  assert.equal(store.books[0].isRead, true);
  assert.equal(isRereading(store.books[0]), false);
  assert.equal(store.books[0].readCount, 1);
  assert.equal(store.books[0].dateRead, '2024-05-10');
  assert.equal(store.books[0].rating, 5);

  // 7. Norwegian mood/tempo display labels preserve underlying English tags
  assert.equal(formatMoodLabel('dark'), 'Mørk');
  assert.equal(formatMoodLabel('reflective'), 'Ettertenksom');
  assert.equal(formatTempoLabel('slow'), 'Rolig');
  assert.equal(formatTempoLabel('fast'), 'Rask');
});

if (fs.existsSync(previewPath)) {
  await test('Real local-preview.json schema parity, dual-title search, vibes & insights', () => {
    const raw = JSON.parse(fs.readFileSync(previewPath, 'utf-8'));
    assert.ok(Array.isArray(raw.books), 'local-preview.json must contain { books: RawRow[], serverTime }');
    assert.ok(typeof raw.serverTime === 'string');
    const catalog = normalizeCatalog(raw.books);
    assert.ok(catalog.length >= 560);

    // Dual-title search checks
    const picnic = catalog.filter((b) => matchesSearch(b, 'Roadside Picnic'));
    assert.ok(picnic.some((b) => b.originalTitle.includes('Пикник')), 'Roadside Picnic must match Cyrillic original');
    const homo = catalog.filter((b) => matchesSearch(b, 'Homo Deus'));
    assert.ok(homo.some((b) => b.originalTitle.includes('ההיסטוריה')), 'Homo Deus must match Hebrew original');

    const insights = computeInsights(catalog, 'owned_physical', '2026-12-26');
    assert.ok(insights.length >= 4, 'Should generate at least 4 data-backed insight cards');
    const autumnVibes = getVibeRecommendations(catalog, { season: 'Høst', limit: 8 });
    assert.equal(autumnVibes.length, 8, 'Vibes must return 8 unread recommendations even when Tags/Stemning is empty');
    const exp = computeExpedition(catalog, 35, '2026-12-26');
    assert.equal(exp.bingo.length, 9);
    assert.ok(exp.shelfMap.length >= 17);
    assert.ok(getCleanupItems(catalog).length >= 1);
    assert.ok(filterByScope(catalog, 'owned_physical').length <= catalog.length);

    // Row-alignment & bibliographic accuracy guardrails
    assert.equal(detectColumnMisalignment(catalog), false, 'Catalog W:AD must be aligned with A:V');
    const byNr = new Map(catalog.map((b) => [b.nr, b]));
    assert.equal(byNr.get(226)?.editionTitle, 'Ogni maledetto lunedì su due');
    assert.equal(byNr.get(226)?.author, 'Zerocalcare');
    assert.equal(byNr.get(226)?.country, 'Italia');
    assert.equal(byNr.get(5)?.editionTitle, 'Images');
    assert.equal(byNr.get(5)?.author, 'David Lynch');
    assert.equal(byNr.get(430)?.editionTitle, 'Tyvens dagbok');
    assert.equal(byNr.get(489)?.editionTitle, 'Tragediens fødsel');
    assert.equal(byNr.get(500)?.editionTitle, 'Essays. Første bok');
    assert.equal(byNr.get(432)?.country, 'Polen');
    assert.equal(byNr.get(432)?.originalLanguage, 'Polsk');
    assert.equal(byNr.get(260)?.editionTitle, 'Mesteren og Margarita');
    assert.equal(byNr.get(133)?.editionTitle, 'Til fyret');
    assert.equal(byNr.get(404)?.originalLanguage, 'Ungarsk');
    assert.equal(byNr.get(165)?.originalLanguage, 'Tysk');
    const kraus = catalog.find((b) => (b.editionTitle || b.originalTitle) === 'I Love Dick');
    assert.equal(kraus?.gender, 'Kvinne');
    assert.equal(kraus?.country, 'USA');
    const ishiguro = catalog.find((b) => b.authorSorted === 'Ishiguro, Kazuo');
    assert.equal(ishiguro?.originalLanguage, 'Engelsk');

    // Simulate a partial-sort scramble (rotating editionTitle by 10 rows) and ensure detector catches it!
    const scrambled = catalog.map((b, i) => ({
      ...b,
      editionTitle: catalog[(i + 10) % catalog.length].editionTitle,
    }));
    assert.equal(detectColumnMisalignment(scrambled), true, 'Misalignment detector must catch partial-sort scramble');

    // R1.6 real-data check: Moumi gets >0 tonight matches for dark mood & slow tempo
    const moumiCatalog = projectCatalogForProfile(catalog, 'moumi');
    assert.ok(pickTonightBooks(moumiCatalog, { mood: 'dark' }).totalMatches > 0, 'Moumi must get >0 hits for mood=dark');
    assert.ok(pickTonightBooks(moumiCatalog, { tempo: 'slow' }).totalMatches > 0, 'Moumi must get >0 hits for tempo=slow');
  });
} else {
  console.log('  SKIP  local-preview.json not present yet (run enrich_catalog.py first)');
}

await test('R1.1: Version parity across index.html, sw.js, js/app.js, and all JS relative imports', () => {
  const rootDir = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const cssVer = html.match(/\.\/css\/styles\.css\?v=(\d+)/)?.[1];
  const appVer = html.match(/\.\/js\/app\.js\?v=(\d+)/)?.[1];
  assert.ok(cssVer && appVer, 'index.html must version both styles.css and app.js');
  assert.equal(cssVer, appVer, 'index.html CSS and JS versions must match');
  const expected = cssVer;

  const sw = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const swCacheVer = sw.match(/const CACHE_VERSION = 'bokilla-shell-v(\d+)';/)?.[1];
  assert.equal(swCacheVer, expected, 'sw.js CACHE_VERSION must match index.html');
  const shellBlock = sw.match(/const SHELL_FILES = \[([\s\S]*?)\];/)?.[1] || '';
  const shellAssetMatches = [...shellBlock.matchAll(/'(\.\/(?:css|js)\/[^']+)'/g)];
  assert.ok(shellAssetMatches.length >= 10, 'SHELL_FILES must include CSS and JS entries');
  for (const m of shellAssetMatches) {
    assert.equal(m[1].match(/\?v=(\d+)$/)?.[1], expected, `SHELL_FILES entry ${m[1]} must use ?v=${expected}`);
  }
  assert.match(sw, /!\/\\\.\(\?:js\|css\)\$\/i\.test\(url\.pathname\)/, 'sw.js must skip ignoreSearch for .js/.css');

  const appJs = fs.readFileSync(path.join(rootDir, 'js', 'app.js'), 'utf8');
  const appBuild = appJs.match(/const APP_VERSION = 'v[^']+ \(build (\d+)\)';/)?.[1];
  assert.equal(appBuild, expected, 'js/app.js APP_VERSION build number must match index.html');
  assert.match(appJs, /const HEALED_KEY = `bokilla_healed_\$\{APP_VERSION\}`;/, 'HEALED_KEY must derive from APP_VERSION');

  const jsDir = path.join(rootDir, 'js');
  for (const file of fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(jsDir, file), 'utf8');
    const imports = [...src.matchAll(/from ['"](\.\/[^'"]+\.js(?:\?v=\d+)?)['"]/g)];
    for (const im of imports) {
      const ver = im[1].match(/\?v=(\d+)$/)?.[1];
      assert.equal(ver, expected, `js/${file} import ${im[1]} must use ?v=${expected}`);
    }
  }
});

await test('R1.2: Raw snapshot (_raw), buildExpectedRaw, rawSchemaAuthoritative, and diffCatalogCount', async () => {
  const raw = {
    'Nr.': 10,
    'Originaltittel': 'Testbok',
    'Opprinnelsesland': '',
    'Lest (avkryss)': false,
    'Antall ganger lest': 0,
    'Eierstatus': 'Egen',
    'Lesebord / Utlån': 'Utlånt: Ola',
    'Utlån': '',
  };
  const b = normalizeBook(raw, 0, 'moumi');
  assert.equal(b.country, 'Ukjent');
  assert.equal(b._raw['Opprinnelsesland'], '');
  assert.equal(b._raw['Lest (avkryss)'], false);

  const exp = buildExpectedRaw(b, ['country', 'isRead', 'readCount', 'loanRaw'], 'moumi');
  assert.deepEqual(exp, { 'Opprinnelsesland': '', 'Utlån': '' }, 'false/0 skipped temporarily; empty strings preserved');
  assert.deepEqual(buildExpectedRaw({ ...b, _raw: null }, ['country'], 'moumi'), {});

  // diffCatalogCount ignores differences solely in _raw
  const bCopy = { ...b, _raw: { ...b._raw, 'Opprinnelsesland': '  ' } };
  assert.equal(diffCatalogCount([b], [bCopy]), 0);

  // Store.init() with legacy build-10 cache lacking rawSchema: 2 keeps _raw = null even after local edit
  const mem = makeMemoryStorage();
  mem.setItem('bokilla_cache_v1', JSON.stringify({ books: [raw], serverTime: '2026-01-01T00:00:00Z' }));
  const legacyStore = new Store({ storage: mem, fetchImpl: async () => ({ ok: false }) });
  await legacyStore.init();
  assert.equal(legacyStore.books[0]._raw, null);
  assert.equal(legacyStore.rawSchemaAuthoritative, false);
  await legacyStore.patchBook(10, { notes: 'Lokal' }, 'Testbok');
  assert.equal(legacyStore.books[0]._raw, null);
  assert.equal(JSON.parse(mem.getItem('bokilla_cache_v1')).rawSchema, undefined);

  // patchBook sends expectedRaw verbatim and omits payload.expectedValues when {}
  const sentPayloads = [];
  const onlineStore = new Store({
    storage: makeMemoryStorage(),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      sentPayloads.push(body);
      if (body.action === 'list') {
        return { ok: true, text: async () => JSON.stringify({ ok: true, apiVersion: '3.0', books: [raw], serverTime: '2026-01-01T00:00:00Z' }) };
      }
      return { ok: true, text: async () => JSON.stringify({ ok: true, book: { ...raw, 'Opprinnelsesland': 'Norge' }, serverTime: '2026-01-01T00:01:00Z' }) };
    },
  });
  onlineStore.saveConfig({ apiUrl: 'https://script.google.com/macros/s/ABCDEFGHIJKLMNOPQRST/exec', token: 'x'.repeat(28) });
  await onlineStore.syncNow({ background: false, force: true });
  assert.equal(onlineStore.rawSchemaAuthoritative, true);
  await onlineStore.patchBook(10, { country: 'Norge' }, 'Testbok', null, { expectedRaw: { 'Opprinnelsesland': '' } });
  assert.deepEqual(sentPayloads[1].expectedValues, { 'Opprinnelsesland': '' });
  await onlineStore.patchBook(10, { notes: 'Ingen exp' }, 'Testbok', null, { expectedRaw: {} });
  assert.equal('expectedValues' in sentPayloads[2], false);
});

await test('R1.5: Undated reread increments readCount and mirrors server baseCount rule', async () => {
  const mem = makeMemoryStorage();
  const s = new Store({ storage: mem, fetchImpl: async () => ({ ok: false }) });
  s.books = normalizeCatalog([
    { 'Nr.': 1, 'Originaltittel': 'Reread', 'Lest (avkryss)': true, 'Lesestatus': 'Leser nå', 'Antall ganger lest': 1, 'Eierstatus': 'Egen' },
    { 'Nr.': 2, 'Originaltittel': 'ZeroCount', 'Lest (avkryss)': true, 'Lesestatus': 'Lest', 'Antall ganger lest': 0, 'Eierstatus': 'Egen' },
    { 'Nr.': 3, 'Originaltittel': 'AlreadyRead', 'Lest (avkryss)': true, 'Lesestatus': 'Lest', 'Antall ganger lest': 2, 'Eierstatus': 'Egen' },
  ], 'moumi');

  const r1 = await s.patchBook(1, { isRead: true, readStatus: 'Lest' }, 'Reread', { finishTransition: true, startDate: '', endDate: '' });
  assert.equal(r1.book.readCount, 2, 'Leser nå + Lest tidligere without date increments readCount');

  const r2 = await s.patchBook(2, { isRead: true, readStatus: 'Lest' }, 'ZeroCount', { finishTransition: true, startDate: '', endDate: '', explicitReread: true });
  assert.equal(r2.book.readCount, 2, 'readCount=0 on already-read book mirrors server baseCount=1 -> 2');

  const r3 = await s.patchBook(3, { isRead: true, readStatus: 'Lest' }, 'AlreadyRead', { finishTransition: true, startDate: '', endDate: '' });
  assert.equal(r3.book.readCount, 2, 'finishTransition without date and without explicitReread/isRereading does not increment');
});

await test('R1.6: MOOD_TO_VIBE / TEMPO_TO_VIBE cover all presets and handle custom tags safely', () => {
  for (const m of PRESET_MOODS) {
    assert.ok(MOOD_TO_VIBE[m], `Missing MOOD_TO_VIBE mapping for "${m}"`);
  }
  for (const t of PRESET_TEMPOS) {
    assert.ok(TEMPO_TO_VIBE[t], `Missing TEMPO_TO_VIBE mapping for "${t}"`);
  }
  const darkBook = normalizeBook({
    'Nr.': 1, 'Originaltittel': 'Dark Story', 'Eierstatus': 'Egen', 'Tags / Stemning': 'Stemning: dark | Tempo: slow',
  }, 0, 'moumi');
  const recs = getVibeRecommendations([darkBook], { mood: 'Mørk & intens', tempo: 'Langsom & fordypende' });
  assert.equal(recs.length, 1);

  const customBook = normalizeBook({
    'Nr.': 2, 'Originaltittel': 'Custom Tag', 'Eierstatus': 'Egen', 'Tags / Stemning': 'Stemning: ukjenttag | Tempo: ukjenttempo', 'Sidetall': 180,
  }, 0, 'moumi');
  const prof = profileBookVibe(customBook);
  assert.ok(prof.moods.length >= 1 && prof.moods.every((x) => typeof x === 'string' && x.length > 0));
  assert.equal(prof.isExplicit, false);
  assert.equal(prof.tempo, 'Kort & rask');
});

await test('R1.8: Suggestion eligibility allowlist excludes Lånt/Digitalt and Egen (digital)', () => {
  const books = normalizeCatalog([
    { 'Nr.': 1, 'Originaltittel': 'Owned Paper', 'Eierstatus': 'Egen', 'Format': 'Paperback' },
    { 'Nr.': 2, 'Originaltittel': 'Borrowed Paper', 'Eierstatus': 'Lånt / Digitalt', 'Format': 'Paperback' },
    { 'Nr.': 3, 'Originaltittel': 'Owned Digital Blank Format', 'Eierstatus': 'Egen (digital)', 'Format': '' },
  ], 'moumi');
  assert.deepEqual(buildWheelCandidates(books, { mode: 'all' }).slices.map((b) => b.nr), [1]);
  assert.deepEqual(getVibeRecommendations(books).map((r) => r.book.nr), [1]);
  assert.deepEqual(pickTonightBooks(books, {}).picks.map((b) => b.nr), [1]);
});

await test('R1.9: Outbox caps at 100 with error notify, and storage failure returns STORAGE_ERROR', async () => {
  const events = [];
  const mem = makeMemoryStorage();
  const s = new Store({ storage: mem, onEvent: (e) => events.push(e) });
  for (let i = 1; i <= 105; i++) {
    assert.equal(s.queueOutboxPatch({ nr: i, clientRequestId: `req-${i}`, payload: {} }), true);
  }
  assert.equal(s.getPendingOutboxCount(), 100);
  assert.equal(s.getOutbox()[0].clientRequestId, 'req-6');
  assert.ok(events.some((e) => e.type === 'error' && /100/.test(e.message)));

  const throwingStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
  const failEvents = [];
  const prevOnline = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const failStore = new Store({ storage: throwingStorage, onEvent: (e) => failEvents.push(e) });
  failStore.config.apiUrl = 'https://script.google.com/macros/s/ABCDEFGHIJKLMNOPQRST/exec';
  failStore.config.token = 'x'.repeat(28);
  failStore.books = normalizeCatalog([{ 'Nr.': 1, 'Originaltittel': 'FailSave', 'Eierstatus': 'Egen' }], 'moumi');
  failStore.isOnline = () => false;
  assert.equal(failStore.queueOutboxPatch({ nr: 1, clientRequestId: 'r1', payload: {} }), false);
  const res = await failStore.patchBook(1, { notes: 'Skal ikke lagres' }, 'FailSave', null, { queueOffline: true });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'STORAGE_ERROR');
  assert.equal(failStore.books[0].notes, '');
  assert.ok(failEvents.some((e) => e.type === 'error'));
  if (prevOnline) Object.defineProperty(globalThis, 'navigator', prevOnline);
});

await test('R2.4: Optional originalTitle in getCleanupItems, searchBooksOnline, and covers palette hash', async () => {
  const sample = normalizeCatalog([
    { 'Nr.': 1, 'Utgavetittel': 'Ny utgave', 'Originaltittel': '', 'Forfatter / Redaktør': 'Ola Nordmann', 'Eierstatus': 'Egen', 'Språk (utgave)': 'Norsk' },
    { 'Nr.': 2, 'Utgavetittel': '', 'Originaltittel': '', 'Forfatter / Redaktør': 'Ola Nordmann', 'Eierstatus': 'Egen', 'Språk (utgave)': 'Norsk' },
  ], 'moumi');
  const cleanup = getCleanupItems(sample);
  assert.equal(cleanup.some((it) => it.book.nr === 1 && it.reasons.includes('incomplete')), false, 'editionTitle alone must not trigger incomplete');
  assert.equal(cleanup.some((it) => it.book.nr === 2 && it.reasons.includes('incomplete')), true, 'both titles empty must trigger incomplete');

  const palA = getPaletteForBook({ editionTitle: 'Alpha Novel', originalTitle: '', author: 'X', genre: 'Roman' });
  const palB = getPaletteForBook({ editionTitle: 'Alpha Novel', originalTitle: 'Alpha Novel', author: 'X', genre: 'Roman' });
  assert.equal(palA.bg, palB.bg, 'getPaletteForBook must hash display title when originalTitle is empty');

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('api.nb.no')) {
      const isIsbnQuery = u.includes('9780141036144');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          _embedded: {
            items: isIsbnQuery
              ? []
              : [{ metadata: { title: 'NB Bok', creators: ['Nordmann, Ola'], languages: ['nob'], originInfo: { publisher: 'Pax', issued: '2024' } } }],
          },
        }),
      };
    }
    if (u.includes('openlibrary.org/search.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          docs: [{ title: 'OL Search Bok', author_name: ['Jane Doe'], first_publish_year: 2020, language: ['eng'] }],
        }),
      };
    }
    if (u.includes('openlibrary.org/api/books')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          'ISBN:9780141036144': { title: 'OL ISBN Bok', authors: [{ name: 'George Orwell' }], publish_date: '2008' },
        }),
      };
    }
    if (u.includes('googleapis.com/books')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ volumeInfo: { title: 'GB Bok', authors: ['Ada Lovelace'], language: 'en', publishedDate: '2021' } }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    const textHits = await searchBooksOnline('test bok');
    assert.ok(textHits.length >= 3, 'Should return NB + OL Search + GB hits');
    for (const h of textHits) {
      assert.equal(h.originalTitle, '', `Hit from ${h.source} must leave originalTitle empty`);
      assert.ok(h.editionTitle, `Hit from ${h.source} must have editionTitle`);
    }
    const isbnHits = await searchBooksOnline('9780141036144');
    assert.ok(isbnHits.some((h) => h.source === 'Open Library'), 'Should include Open Library ISBN hit');
    for (const h of isbnHits) {
      assert.equal(h.originalTitle, '', `ISBN hit from ${h.source} must leave originalTitle empty`);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('R2.5: enrich_catalog.py aborts fast when W1 is not Utgavetittel (post-1B guard)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bokilla-r25-'));
  const tmpXlsx = path.join(tmpDir, 'post1b.xlsx');
  try {
    const makeXlsx = spawnSync('python', [
      '-c',
      `import openpyxl, sys; wb=openpyxl.Workbook(); ws=wb.active; ws.title='Bokkatalog'; hdrs=['H']*39; hdrs[0]='Nr.'; hdrs[3]='Utgavetittel'; hdrs[22]='Originaltittel'; ws.append(hdrs); ws.append([1]+[None]*38); wb.save(sys.argv[1])`,
      tmpXlsx,
    ], { encoding: 'utf8' });
    assert.equal(makeXlsx.status, 0, `Failed to build temp xlsx: ${makeXlsx.stderr}`);

    const res = spawnSync('python', [
      path.resolve(__dirname, 'enrich_catalog.py'),
      '--input', tmpXlsx,
      '--cache', path.join(tmpDir, 'cache.json'),
      '--batch-out', path.join(tmpDir, 'batch.json'),
      '--preview-out', path.join(tmpDir, 'preview.json'),
    ], { encoding: 'utf8' });
    assert.notEqual(res.status, 0, 'enrich_catalog.py must abort on post-1B headers');
    assert.match(`${res.stdout}\n${res.stderr}`, /Utgavetittel|1B/i, 'Error message should explain 1B / Utgavetittel guard');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('R3.1a: New Year rollover (0-book currentYear, monthly denom, 365-day runway, Bingo sq1 fallback)', () => {
  const sample = normalizeCatalog([
    { 'Nr.': 1, 'Utgavetittel': 'Bok A', 'Forfatter / Redaktør': 'A', 'Hylle / Plassering': 'Hylle 1', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Dato lest': '2026-01-10', 'Format': 'Paperback' },
    { 'Nr.': 2, 'Utgavetittel': 'Bok B', 'Forfatter / Redaktør': 'B', 'Hylle / Plassering': 'Hylle 1', 'Eierstatus': 'Egen', 'Lest (avkryss)': false, 'Format': 'Paperback' },
    { 'Nr.': 3, 'Utgavetittel': 'Bok C', 'Forfatter / Redaktør': 'C', 'Hylle / Plassering': 'Hylle 2', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Dato lest': '2026-06-20', 'Format': 'Paperback' },
    { 'Nr.': 4, 'Utgavetittel': 'Bok D', 'Forfatter / Redaktør': 'D', 'Hylle / Plassering': 'Hylle 2', 'Eierstatus': 'Egen', 'Lest (avkryss)': false, 'Format': 'Paperback' },
    { 'Nr.': 5, 'Utgavetittel': 'Bok E', 'Forfatter / Redaktør': 'E', 'Hylle / Plassering': 'Hylle 2', 'Eierstatus': 'Egen', 'Lest (avkryss)': false, 'Format': 'Paperback' },
    { 'Nr.': 6, 'Utgavetittel': 'Bok F', 'Forfatter / Redaktør': 'F', 'Hylle / Plassering': 'Hylle 2', 'Eierstatus': 'Egen', 'Lest (avkryss)': false, 'Format': 'Paperback' },
  ], 'moumi');

  const tl = computeTimelineStats(sample.filter((b) => b.isRead), '2027-01-05');
  assert.equal(tl.hasEnough, true);
  assert.deepEqual(tl.years, ['2026', '2027']);
  assert.deepEqual(tl.counts, [2, 0]);
  assert.equal(tl.latestYear, '2027');
  // Jan (idx 0): 1 read in 2026 / (1 completed year + 1 current year) = 0.5
  assert.equal(tl.monthlyAvg[0], 0.5);
  // Jun (idx 5): 1 read in 2026 / 1 completed year = 1.0
  assert.equal(tl.monthlyAvg[5], 1.0);

  // Bingo Square 1 falls back to least-explored shelf (Hylle 2: 1/4 vs Hylle 1: 1/2)
  const exp = computeExpedition(sample, 20, '2027-01-05');
  const sq1 = exp.bingo.find((b) => b.id === 'untouched-shelf');
  assert.equal(sq1.title, 'Minst utforskede hylle');
  assert.match(sq1.description, /Hylle 2/);
  assert.equal(sq1.candidateBooks.length, 3);

  // Rolling 365-day TBR runway: on 2027-02-01 only Bok C (2026-06-20) is inside 365 days; floor is 6
  const runwayPool = normalizeCatalog(
    Array.from({ length: 12 }, (_, i) => ({
      'Nr.': 100 + i,
      'Utgavetittel': `Ulest ${i}`,
      'Hylle / Plassering': 'Hylle X',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': false,
      'Format': 'Paperback',
    })),
    'moumi'
  );
  const recent8 = normalizeCatalog(
    Array.from({ length: 8 }, (_, i) => ({
      'Nr.': 200 + i,
      'Utgavetittel': `Lest ${i}`,
      'Hylle / Plassering': 'Hylle X',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': true,
      'Dato lest': `2026-10-0${i + 1}`,
      'Format': 'Paperback',
    })),
    'moumi'
  );
  const old5 = normalizeCatalog(
    Array.from({ length: 5 }, (_, i) => ({
      'Nr.': 300 + i,
      'Utgavetittel': `Gammel ${i}`,
      'Hylle / Plassering': 'Hylle X',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': true,
      'Dato lest': `2025-10-0${i + 1}`,
      'Format': 'Paperback',
    })),
    'moumi'
  );
  const ins = computeInsights([...runwayPool, ...recent8, ...old5], 'owned_physical', '2027-01-10');
  const tbr = ins.find((c) => c.id === 'tbr-runway');
  assert.ok(tbr, 'tbr-runway insight card should be present');
  assert.match(tbr.body, /8 bøker i året/, 'Rolling 365-day pace should count only the 8 recent reads');
});

await test('R3.2: collectReadEventsForCharts expands multi-year readEvents and handles year precision', () => {
  const sample = normalizeCatalog([
    {
      'Nr.': 1,
      'Utgavetittel': 'Gjenlest bok',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': true,
      'Dato lest': '2026-08-10',
      'Lese-notat': 'Leseperiode: 2026-08-01-2026-08-10\nLeseperiode: 2024-03-01-2024-03-09',
    },
    {
      'Nr.': 2,
      'Utgavetittel': 'Bare år',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': true,
      'Dato lest': '2023',
    },
  ], 'moumi');
  const allEvs = collectReadEventsForCharts(sample, { allowYearPrecision: true });
  assert.equal(allEvs.length, 3, 'Should expand 2 reread events + 1 year-only event');
  const dayEvs = collectReadEventsForCharts(sample, { allowYearPrecision: false });
  assert.equal(dayEvs.length, 2, 'Should exclude year-only event when allowYearPrecision=false');
});

await test('R3.3 & R3.5: http->https coverUrl upgrade and groupReadingLogByYear ordering', () => {
  const upgraded = normalizeBook({
    'Nr.': 1,
    'Utgavetittel': 'CoverTest',
    'Omslag-URL': 'http://books.google.com/books/content?id=abc',
    'Eierstatus': 'Egen',
  }, 0, 'moumi');
  assert.equal(upgraded.coverUrl, 'https://books.google.com/books/content?id=abc');

  const logBooks = normalizeCatalog([
    { 'Nr.': 1, 'Utgavetittel': 'Uten dato', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Format': 'Paperback' },
    { 'Nr.': 2, 'Utgavetittel': 'To tusen tjuefire', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Dato lest': '2024-05-01', 'Format': 'Paperback' },
    { 'Nr.': 3, 'Utgavetittel': 'To tusen tjueseks', 'Eierstatus': 'Egen', 'Lest (avkryss)': true, 'Dato lest': '2026-11-12', 'Lese-notat': 'Leseperiode: 2026-11-01-2026-11-12\nLeseperiode: 2023-02-01-2023-02-04', 'Format': 'Paperback' },
  ], 'moumi');
  const log = groupReadingLogByYear(logBooks, 'owned_physical');
  assert.equal(log.totalEntries, 4);
  assert.deepEqual(log.groups.map((g) => g.label), ['2026', '2024', '2023', 'Uten dato']);
});

await test('v3.5 Leseliste: parse/format, ranking order, profile isolation, coalesced sync & race cancellation', async () => {
  // Parsing & formatting edge cases
  assert.deepEqual(parseReadingTableCell('Lesebord 1'), { onReadingTable: true, readingTableRank: 1 });
  assert.deepEqual(parseReadingTableCell('Lesebord #12'), { onReadingTable: true, readingTableRank: 12 });
  assert.deepEqual(parseReadingTableCell('3'), { onReadingTable: true, readingTableRank: 3 });
  assert.deepEqual(parseReadingTableCell('1'), { onReadingTable: true, readingTableRank: 1 });
  assert.deepEqual(parseReadingTableCell('Lesebord'), { onReadingTable: true, readingTableRank: null });
  assert.deepEqual(parseReadingTableCell('Ja'), { onReadingTable: true, readingTableRank: null });
  assert.deepEqual(parseReadingTableCell(''), { onReadingTable: false, readingTableRank: null });
  assert.deepEqual(parseReadingTableCell('0'), { onReadingTable: false, readingTableRank: null });
  assert.deepEqual(parseReadingTableCell('', 'Lesebord 2'), { onReadingTable: true, readingTableRank: 2 });
  assert.deepEqual(parseReadingTableCell('', 'Lesebord'), { onReadingTable: true, readingTableRank: null });

  assert.equal(formatReadingTableCell(false, 1), '');
  assert.equal(formatReadingTableCell(true, null), 'Lesebord');
  assert.equal(formatReadingTableCell(true, 0), 'Lesebord');
  assert.equal(formatReadingTableCell(true, 4), 'Lesebord 4');

  // Ordering, profile isolation, and exclusion of Gitt bort & Leser nå
  const rows = normalizeCatalog([
    { 'Nr.': 1, 'Utgavetittel': 'Unranked Legacy', 'Eierstatus': 'Egen', 'Lesebord (Moumi)': 'Lesebord' },
    { 'Nr.': 2, 'Utgavetittel': 'Rank 2', 'Eierstatus': 'Egen', 'Lesebord (Moumi)': 'Lesebord 2', 'Lesebord (Boubi)': 'Lesebord 1' },
    { 'Nr.': 3, 'Utgavetittel': 'Rank 1', 'Eierstatus': 'Egen', 'Lesebord (Moumi)': 'Lesebord 1' },
    { 'Nr.': 4, 'Utgavetittel': 'Given Away', 'Eierstatus': 'Gitt bort', 'Lesebord (Moumi)': 'Lesebord 1' },
    { 'Nr.': 5, 'Utgavetittel': 'Reading Now', 'Eierstatus': 'Egen', 'Lesestatus': 'Leser nå', 'Lesebord (Moumi)': 'Lesebord 1' },
  ], 'moumi');

  assert.deepEqual(getOrderedReadingList(rows, { profile: 'moumi' }).map((b) => b.nr), [3, 2, 1]);
  assert.deepEqual(getOrderedReadingList(rows, { profile: 'moumi', includeReadingNow: true }).map((b) => b.nr), [3, 5, 2, 1]);
  assert.deepEqual(getOrderedReadingList(rows, { profile: 'boubi' }).map((b) => b.nr), [2]);
  assert.ok(compareReadingListOrder(rows[2], rows[1], 'moumi') < 0);

  // Serialization & round-trip with readingTableRank
  assert.deepEqual(
    serializePatchForSheet({ onReadingTable: true, readingTableRank: 2 }, 'boubi'),
    { 'Lesebord (Boubi)': 'Lesebord 2' }
  );
  assert.deepEqual(
    serializePatchForSheet({ onReadingTable: false, readingTableRank: 2 }, 'moumi'),
    { 'Lesebord (Moumi)': '' }
  );
  assert.deepEqual(
    buildExpectedRaw(rows[1], ['readingTableRank', 'onReadingTable'], 'boubi'),
    { 'Lesebord (Boubi)': 'Lesebord 1' }
  );
  const rawRound = bookToRawRow(rows[1]);
  assert.equal(rawRound['Lesebord (Moumi)'], 'Lesebord 2');
  assert.equal(rawRound['Lesebord (Boubi)'], 'Lesebord 1');

  // Store.updateReadingListRanks coalescing, cancellation, and offline outbox
  let online = true;
  const sent = [];
  const s = new Store({
    storage: makeMemoryStorage(),
    rankDebounceMs: 10,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      sent.push({ nr: body.nr, patchFields: body.patchFields });
      return {
        ok: true,
        text: async () => JSON.stringify({
          ok: true,
          apiVersion: '3.0',
          book: { 'Nr.': body.nr, 'Utgavetittel': `Bok ${body.nr}`, 'Eierstatus': 'Egen', ...body.patchFields },
          serverTime: '2027-01-02T18:00:00Z',
        }),
      };
    },
  });
  s.isOnline = () => online;
  s.saveConfig({ apiUrl: 'https://script.google.com/macros/s/ABCDEFGHIJKLMNOPQRST/exec', token: 'r'.repeat(32) });
  s.books = normalizeCatalog([
    { 'Nr.': 10, 'Utgavetittel': 'Bok 10', 'Eierstatus': 'Egen', 'Lesebord (Moumi)': 'Lesebord 1' },
    { 'Nr.': 11, 'Utgavetittel': 'Bok 11', 'Eierstatus': 'Egen', 'Lesebord (Moumi)': 'Lesebord 2' },
  ], 'moumi');

  // Rapid double-bump coalesces to final state
  s.updateReadingListRanks([{ nr: 10, onReadingTable: true, readingTableRank: 2 }, { nr: 11, onReadingTable: true, readingTableRank: 1 }], { profile: 'moumi' });
  s.updateReadingListRanks([{ nr: 10, onReadingTable: true, readingTableRank: 1 }, { nr: 11, onReadingTable: true, readingTableRank: 2 }], { profile: 'moumi' });
  assert.equal(s.books[0].readingTableRank, 1);
  await s.flushPendingRankPatches();
  assert.equal(sent.length, 2, 'Rapid rank updates must coalesce to 1 request per book');
  assert.deepEqual(sent.find((x) => x.nr === 10).patchFields, { 'Lesebord (Moumi)': 'Lesebord 1' });

  // Direct patchBook({ onReadingTable: false }) cancels pending rank patch (no resurrection race!)
  sent.length = 0;
  s.updateReadingListRanks([{ nr: 10, onReadingTable: true, readingTableRank: 3 }], { profile: 'moumi' });
  await s.patchBook(10, { onReadingTable: false, readStatus: 'Leser nå' }, 'Bok 10');
  await s.flushPendingRankPatches();
  assert.equal(sent.length, 1, 'Pending rank patch must be cancelled by direct patchBook');
  assert.equal(sent[0].patchFields['Lesebord (Moumi)'], '');

  // Offline coalescing into outbox + flush when back online
  sent.length = 0;
  online = false;
  s.updateReadingListRanks([{ nr: 11, onReadingTable: true, readingTableRank: 1 }], { profile: 'moumi' });
  s.updateReadingListRanks([{ nr: 11, onReadingTable: true, readingTableRank: 3 }], { profile: 'moumi' });
  assert.equal(s.getPendingOutboxCount(), 1, 'Offline rank updates for same book must coalesce in outbox');
  online = true;
  const flushed = await s.flushOutbox();
  assert.equal(flushed, 1);
  assert.equal(sent[0].patchFields['Lesebord (Moumi)'], 'Lesebord 3');
});

console.log(`\nALL ${passed} TESTS PASSED.`);
