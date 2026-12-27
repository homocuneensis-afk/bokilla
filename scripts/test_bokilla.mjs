/**
 * Bokilla – Automated Unit & Background-Edit Resilience Test Suite (Node.js ESM)
 * Run with: node scripts/test_bokilla.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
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
} from '../js/normalize.js';
import { Store, isValidAppsScriptUrl, encodeConnectHash, decodeConnectHash } from '../js/sync.js';
import { computeInsights, computeExpedition, computeHouseholdComparison, filterByScope, getCleanupItems, pickTonightBooks, detectColumnMisalignment } from '../js/insights.js';
import { getVibeRecommendations } from '../js/vibes.js';
import { buildWheelCandidates } from '../js/wheel.js';
import { createClothCoverSVG } from '../js/covers.js';
import { uninvertAuthorName, findDuplicates } from '../js/lookup.js';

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
    const kraus = catalog.find((b) => b.originalTitle === 'I Love Dick');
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
  });
} else {
  console.log('  SKIP  local-preview.json not present yet (run enrich_catalog.py first)');
}

console.log(`\nALL ${passed} TESTS PASSED.`);
