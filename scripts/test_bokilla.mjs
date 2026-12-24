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
  serializePatchForSheet,
  parseSheetDate,
  parseSheetNumber,
  extractReadingPeriodDays,
  mergeLeseperiode,
  getTodayOsloISO,
  matchesSearch,
  parseLoanInfo,
} from '../js/normalize.js';
import { Store, isValidAppsScriptUrl, encodeConnectHash, decodeConnectHash } from '../js/sync.js';
import { computeInsights, computeExpedition, filterByScope, getCleanupItems } from '../js/insights.js';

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
  const exp = computeExpedition(sample, 35);
  assert.equal(exp.bingo.length, 9);
  assert.equal(exp.bingo.find((b) => b.id === 'untouched-shelf').done, true, 'Square 1 must stay done');
  assert.equal(exp.bingo.find((b) => b.id === 'five-star-return').done, true, 'Square 4 must match distinct book');
  assert.equal(exp.bingo.find((b) => b.id === 'new-country').done, true, 'Square 9 must stay done');
});

if (fs.existsSync(previewPath)) {
  await test('Real 569-book local-preview.json schema parity, dual-title search & insights', () => {
    const raw = JSON.parse(fs.readFileSync(previewPath, 'utf-8'));
    assert.ok(Array.isArray(raw.books), 'local-preview.json must contain { books: RawRow[], serverTime }');
    assert.ok(typeof raw.serverTime === 'string');
    const catalog = normalizeCatalog(raw.books);
    assert.equal(catalog.length, 569);

    // Dual-title search checks
    const picnic = catalog.filter((b) => matchesSearch(b, 'Roadside Picnic'));
    assert.ok(picnic.some((b) => b.originalTitle.includes('Пикник')), 'Roadside Picnic must match Cyrillic original');
    const homo = catalog.filter((b) => matchesSearch(b, 'Homo Deus'));
    assert.ok(homo.some((b) => b.originalTitle.includes('ההיסטוריה')), 'Homo Deus must match Hebrew original');

    const insights = computeInsights(catalog, 'owned_physical');
    assert.ok(insights.length >= 3, 'Should generate at least 3 data-backed insight cards');
    const exp = computeExpedition(catalog, 35);
    assert.equal(exp.bingo.length, 9);
    assert.ok(exp.shelfMap.length >= 17);
    assert.ok(getCleanupItems(catalog).length >= 24);
    assert.ok(filterByScope(catalog, 'owned_physical').length <= catalog.length);
  });
} else {
  console.log('  SKIP  local-preview.json not present yet (run enrich_catalog.py first)');
}

console.log(`\nALL ${passed} TESTS PASSED.`);
