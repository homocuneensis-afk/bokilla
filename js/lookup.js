/**
 * Bokilla – Multi-source online book lookup (Nasjonalbiblioteket, Open Library,
 * Google Books + Wikidata author enrichment with origin=* CORS), duplicate detector,
 * and mobile camera ISBN barcode scanner (BarcodeDetector primary + SRI html5-qrcode fallback).
 */

import { getDisplayTitle, normalizeIsbn, isValidIsbn, isbnTo13 } from './normalize.js?v=11';

const HTML5_QRCODE_URL = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';
const HTML5_QRCODE_SRI = 'sha384-c9d8RFSL+u3exBOJ4Yp3HUJXS4znl9f+z66d1y54ig+ea249SpqR+w1wyvXz/lk+';

const GENDER_QIDS = { Q6581072: 'Kvinne', Q1052281: 'Kvinne', Q6581097: 'Mann', Q2449503: 'Mann', Q48270: 'Ikke-binær' };
const COUNTRY_MAP = {
  Norway: 'Norge', 'United Kingdom': 'Storbritannia', 'United States': 'USA', 'United States of America': 'USA',
  Italy: 'Italia', France: 'Frankrike', Germany: 'Tyskland', Japan: 'Japan', 'South Korea': 'Sør-Korea',
  Sweden: 'Sverige', Denmark: 'Danmark', Poland: 'Polen', Russia: 'Russland', Australia: 'Australia',
  Canada: 'Canada', Ireland: 'Irland', 'Republic of Ireland': 'Irland', Netherlands: 'Nederland',
  'Dutch Republic': 'Nederland', Spain: 'Spania', Austria: 'Østerrike', 'Austria–Hungary': 'Østerrike',
  Switzerland: 'Sveits', Iceland: 'Island', 'Icelandic Commonwealth': 'Island', Belgium: 'Belgia',
  Hungary: 'Ungarn', Israel: 'Israel', Greece: 'Hellas', 'Classical Athens': 'Hellas', 'Ionian League': 'Hellas',
  'Kingdom of England': 'Storbritannia', 'Kingdom of Great Britain': 'Storbritannia',
  'United Kingdom of Great Britain and Ireland': 'Storbritannia',
  'Kingdom of France': 'Frankrike', 'Kingdom of Prussia': 'Tyskland',
  'Duchy of Saxe-Weimar-Eisenach': 'Tyskland', 'Electorate of Saxony': 'Tyskland',
  'Kingdom of Württemberg': 'Tyskland', 'Republic of Florence': 'Italia',
  Chile: 'Chile', Argentina: 'Argentina', Romania: 'Romania', Iran: 'Iran',
  Brazil: 'Brasil', Mexico: 'Mexico', Czechia: 'Tsjekkia', 'Czech Republic': 'Tsjekkia',
  Portugal: 'Portugal', Finland: 'Finland',
};
const AUTHOR_WIKIDATA_OVERRIDES = {
  'chris kraus': { gender: 'Kvinne', country: 'USA', originalLanguage: 'Engelsk' },
  'hafiz': { gender: 'Mann', country: 'Iran', originalLanguage: 'Persisk' },
  'hafez': { gender: 'Mann', country: 'Iran', originalLanguage: 'Persisk' },
  'kazuo ishiguro': { gender: 'Mann', country: 'Storbritannia', originalLanguage: 'Engelsk' },
  'roald dahl': { gender: 'Mann', country: 'Storbritannia', originalLanguage: 'Engelsk' },
  'julio cortázar': { gender: 'Mann', country: 'Argentina', originalLanguage: 'Spansk' },
  'sigmund freud': { gender: 'Mann', country: 'Østerrike', originalLanguage: 'Tysk' },
  'thomas mann': { gender: 'Mann', country: 'Tyskland', originalLanguage: 'Tysk' },
  'stanisław lem': { gender: 'Mann', country: 'Polen', originalLanguage: 'Polsk' },
  'stanislaw lem': { gender: 'Mann', country: 'Polen', originalLanguage: 'Polsk' },
  'zerocalcare': { gender: 'Mann', country: 'Italia', originalLanguage: 'Italiensk' },
};
const LANG_MAP = {
  eng: 'Engelsk', en: 'Engelsk', nob: 'Norsk', nno: 'Norsk', nor: 'Norsk', no: 'Norsk',
  ita: 'Italiensk', it: 'Italiensk', fre: 'Fransk', fra: 'Fransk', fr: 'Fransk',
  ger: 'Tysk', deu: 'Tysk', de: 'Tysk', jpn: 'Japansk', ja: 'Japansk', kor: 'Koreansk', ko: 'Koreansk',
  swe: 'Svensk', sv: 'Svensk', dan: 'Dansk', da: 'Dansk', spa: 'Spansk', es: 'Spansk',
  pol: 'Polsk', pl: 'Polsk', rus: 'Russisk', ru: 'Russisk', dut: 'Nederlandsk', nld: 'Nederlandsk', nl: 'Nederlandsk',
  English: 'Engelsk', Norwegian: 'Norsk', Italian: 'Italiensk', French: 'Fransk', German: 'Tysk',
  Japanese: 'Japansk', Korean: 'Koreansk', Swedish: 'Svensk', Danish: 'Dansk', Polish: 'Polsk', Russian: 'Russisk',
};

export function uninvertAuthorName(name) {
  const s = String(name || '').split(';')[0].trim();
  if (!s || !s.includes(',')) return s;
  const [last, ...rest] = s.split(',');
  const first = rest.join(',').trim();
  return first ? `${first} ${last.trim()}` : last.trim();
}

export function toSortedAuthor(fullName) {
  const s = String(fullName || '').split(';')[0].trim();
  if (!s || s.includes(',')) return s;
  const parts = s.split(/\s+/);
  if (parts.length < 2) return s;
  const last = parts.pop();
  return `${last}, ${parts.join(' ')}`;
}

async function fetchJsonSafe(url, timeoutMs = 7000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(t);
    if (!resp.ok) return { ok: false, status: resp.status, data: null };
    return { ok: true, status: resp.status, data: await resp.json() };
  } catch {
    clearTimeout(t);
    return { ok: false, status: 0, data: null };
  }
}

export async function lookupAuthorWikidata(name) {
  if (!name || name.length < 2) return { gender: '', country: '', originalLanguage: '' };
  const cleanName = uninvertAuthorName(name);
  const ov = AUTHOR_WIKIDATA_OVERRIDES[cleanName.toLowerCase()];
  if (ov) return { ...ov };
  const q = encodeURIComponent(cleanName);
  const searchRes = await fetchJsonSafe(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${q}&language=en&limit=4&type=item&format=json&origin=*`
  );
  const search = searchRes.data;
  if (!search || !search.search || !search.search.length) return { gender: '', country: '', originalLanguage: '' };

  const good = search.search.find((s) => /author|writer|novelist|poet|philosopher|artist|forfatter/i.test(s.description || '')) || search.search[0];
  const entRes = await fetchJsonSafe(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${good.id}&props=claims&format=json&origin=*`
  );
  const claims = entRes.data?.entities?.[good.id]?.claims || {};
  const pickClaimQid = (p) => {
    const arr = (claims[p] || []).filter((c) => c.rank !== 'deprecated');
    if (!arr.length) return '';
    const active = arr.filter((c) => !c.qualifiers?.P582);
    const pool = active.length ? active : arr;
    const preferred = pool.find((c) => c.rank === 'preferred') || pool[0];
    return preferred?.mainsnak?.datavalue?.value?.id || '';
  };

  const gender = GENDER_QIDS[pickClaimQid('P21')] || '';
  const countryId = pickClaimQid('P27');
  const langId = pickClaimQid('P103') || pickClaimQid('P1412');
  const refIds = [countryId, langId].filter(Boolean);
  let country = '';
  let originalLanguage = '';
  if (refIds.length) {
    const lblRes = await fetchJsonSafe(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${refIds.join('|')}&props=labels&languages=nb|en&format=json&origin=*`
    );
    const getLbl = (id) => {
      const labels = lblRes.data?.entities?.[id]?.labels;
      return labels?.en?.value || labels?.nb?.value || '';
    };
    const cRaw = getLbl(countryId);
    const cNb = lblRes.data?.entities?.[countryId]?.labels?.nb?.value || '';
    country = COUNTRY_MAP[cRaw] || cNb || cRaw;
    const lRaw = getLbl(langId);
    originalLanguage = LANG_MAP[lRaw] || '';
  }
  return { gender, country, originalLanguage };
}

export async function searchBooksOnline(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (!query) return [];
  const digits = normalizeIsbn(query);
  const isIsbn = (digits.length === 10 || digits.length === 13) && /^[0-9Xx\s-]+$/.test(query);

  const enc = encodeURIComponent(isIsbn ? digits : query);
  const [nbRes, olRes, gbRes] = await Promise.all([
    fetchJsonSafe(`https://api.nb.no/catalog/v1/items?q=${enc}&filter=mediatype:b%C3%B8ker&size=4`),
    isIsbn
      ? fetchJsonSafe(`https://openlibrary.org/api/books?bibkeys=ISBN:${digits}&format=json&jscmd=data`)
      : fetchJsonSafe(`https://openlibrary.org/search.json?q=${enc}&limit=5&fields=key,title,author_name,first_publish_year,isbn,publisher,number_of_pages_median,cover_i,language`),
    fetchJsonSafe(`https://www.googleapis.com/books/v1/volumes?q=${isIsbn ? 'isbn:' + digits : enc}&maxResults=5`),
  ]);

  const warnings = [];
  if (gbRes.status === 429) warnings.push('Google Books utilgjengelig (kvote overskredet)');
  if (!nbRes.ok && !olRes.ok && !gbRes.ok) warnings.push('Ingen kontakt med bokdatabaser (sjekk nettforbindelsen)');

  const nbData = nbRes.data;
  const olData = olRes.data;
  const gbData = gbRes.data;
  const results = [];

  // Nasjonalbiblioteket
  for (const item of nbData?._embedded?.items || []) {
    const m = item.metadata || {};
    const title = (m.title || '').split(' : ')[0].trim();
    if (!title) continue;
    const rawCreators = (m.creators || []).slice(0, 2);
    const author = rawCreators.map(uninvertAuthorName).filter(Boolean).join('; ');
    const isbn = normalizeIsbn(m.identifiers?.isbn13?.[0] || m.identifiers?.isbn10?.[0] || (isIsbn ? digits : ''));
    const rawLang = (m.languages || [])[0];
    const langCode = typeof rawLang === 'string' ? rawLang : (rawLang?.code || rawLang?.language || '');
    let thumb = item._links?.thumbnail_custom?.href || '';
    if (thumb) thumb = thumb.replace('{width}', '320').replace('{height}', '480');
    results.push({
      source: 'Nasjonalbiblioteket',
      editionTitle: title,
      originalTitle: title,
      author,
      authorSorted: rawCreators[0] ? toSortedAuthor(rawCreators[0]) : '',
      publisher: (m.originInfo?.publisher || '').replace(/[,.]+$/, ''),
      year: m.originInfo?.issued ? Number(String(m.originInfo.issued).slice(0, 4)) || null : null,
      editionLanguage: LANG_MAP[langCode] || 'Norsk',
      pages: m.pageCount ? Number(m.pageCount) || null : null,
      isbn,
      coverUrl: /^https:\/\//i.test(thumb) ? thumb : '',
      notes: '',
    });
  }

  // Open Library
  if (isIsbn && olData?.[`ISBN:${digits}`]) {
    const b = olData[`ISBN:${digits}`];
    const author = (b.authors || []).map((a) => a.name).join('; ');
    results.push({
      source: 'Open Library',
      editionTitle: b.title || '',
      originalTitle: b.title || '',
      author,
      authorSorted: toSortedAuthor(author),
      publisher: b.publishers?.[0]?.name || '',
      year: b.publish_date ? Number(String(b.publish_date).match(/\d{4}/)?.[0]) || null : null,
      editionLanguage: '',
      pages: b.number_of_pages || null,
      isbn: digits,
      coverUrl: b.cover?.large || b.cover?.medium || `https://covers.openlibrary.org/b/isbn/${digits}-M.jpg?default=false`,
      notes: '',
    });
  } else if (olData?.docs) {
    for (const d of olData.docs.slice(0, 5)) {
      const author = (d.author_name || []).slice(0, 2).join('; ');
      const isbn = normalizeIsbn((d.isbn || [])[0] || '');
      results.push({
        source: 'Open Library',
        editionTitle: d.title || '',
        originalTitle: d.title || '',
        author,
        authorSorted: toSortedAuthor(author),
        publisher: (d.publisher || [])[0] || '',
        year: d.first_publish_year || null,
        editionLanguage: LANG_MAP[(d.language || [])[0]] || '',
        pages: d.number_of_pages_median || null,
        isbn,
        coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg?default=false` : '',
        notes: '',
      });
    }
  }

  // Google Books
  for (const item of gbData?.items || []) {
    const vi = item.volumeInfo || {};
    const author = (vi.authors || []).join('; ');
    const ids = vi.industryIdentifiers || [];
    const isbn = normalizeIsbn((ids.find((i) => i.type === 'ISBN_13') || ids.find((i) => i.type === 'ISBN_10'))?.identifier || (isIsbn ? digits : ''));
    let thumb = vi.imageLinks?.thumbnail || '';
    if (thumb.startsWith('http://')) thumb = 'https://' + thumb.slice(7);
    results.push({
      source: 'Google Books',
      editionTitle: vi.title || '',
      originalTitle: vi.title || '',
      author,
      authorSorted: toSortedAuthor(author),
      publisher: vi.publisher || '',
      year: vi.publishedDate ? Number(String(vi.publishedDate).slice(0, 4)) || null : null,
      editionLanguage: LANG_MAP[vi.language] || '',
      pages: vi.pageCount || null,
      isbn,
      coverUrl: thumb,
      notes: (vi.description || '').slice(0, 240),
    });
  }

  // Deduplicate by ISBN-13 or normalized title+author
  const seen = new Set();
  const deduped = results.filter((r) => {
    if (!r.editionTitle) return false;
    const key = r.isbn ? `isbn:${isbnTo13(r.isbn)}` : `ta:${r.editionTitle.toLowerCase()}|${r.author.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);
  deduped.warnings = warnings;
  return deduped;
}

function normMatchText(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim();
}

/**
 * Checks whether a candidate book already exists in the catalog.
 */
export function findDuplicates(candidate, catalog) {
  const cIsbn13 = candidate.isbn ? isbnTo13(candidate.isbn) : '';
  const cTitles = [candidate.editionTitle, candidate.originalTitle]
    .map(normMatchText)
    .filter((t) => t.length >= 2);
  const cSurname = normMatchText(
    String(candidate.authorSorted || candidate.author || '')
      .split(';')[0]
      .split(',')[0]
      .trim()
      .split(/\s+/)
      .pop() || ''
  );

  const hits = [];
  for (const b of catalog) {
    if (cIsbn13 && b.isbn && cIsbn13 === isbnTo13(b.isbn)) {
      hits.push({ book: b, reason: 'Samme ISBN' });
      continue;
    }
    const bTitles = [getDisplayTitle(b), b.originalTitle]
      .map(normMatchText)
      .filter(Boolean);
    const titleMatch = cTitles.some((ct) => bTitles.some((bt) => bt === ct));
    if (titleMatch) {
      const bAuthor = normMatchText(`${b.authorSorted} ${b.author}`);
      if (!cSurname || cSurname.length < 2 || bAuthor.includes(cSurname)) {
        hits.push({ book: b, reason: 'Lik tittel og forfatter' });
      }
    }
  }
  return hits;
}

function loadHtml5Qrcode(timeoutMs = 4000) {
  if (window.Html5Qrcode) return Promise.resolve(window.Html5Qrcode);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = HTML5_QRCODE_URL;
    script.integrity = HTML5_QRCODE_SRI;
    script.crossOrigin = 'anonymous';
    const timer = setTimeout(() => {
      reject(new Error('Tidsavbrudd ved lasting av strekkodeskanner (sjekk nettforbindelsen eller skriv ISBN manuelt).'));
    }, timeoutMs);
    script.onload = () => {
      clearTimeout(timer);
      if (window.Html5Qrcode) resolve(window.Html5Qrcode);
      else reject(new Error('Strekkodeskanner utilgjengelig.'));
    };
    script.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Kunne ikke laste strekkodeskanner offline. Skriv inn ISBN manuelt.'));
    };
    document.head.appendChild(script);
  });
}

/**
 * Starts camera ISBN barcode scanner using native BarcodeDetector first,
 * falling back to SRI-verified html5-qrcode with 4s timeout.
 */
export async function startBarcodeScanner(containerEl, videoEl, onDetected, onError, controller = null) {
  let stopped = false;
  let stream = null;
  let rafId = null;
  let html5Scanner = null;
  let lastDetectAt = 0;

  const stop = async () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (html5Scanner) {
      try {
        await html5Scanner.stop();
        html5Scanner.clear();
      } catch {
        // Ignore stop errors
      }
      html5Scanner = null;
    }
  };
  if (controller) controller.stop = stop;

  let hasNativeEan = false;
  if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia) {
    try {
      const supported = typeof window.BarcodeDetector.getSupportedFormats === 'function'
        ? await window.BarcodeDetector.getSupportedFormats()
        : ['ean_13'];
      hasNativeEan = Array.isArray(supported) && supported.includes('ean_13');
    } catch {
      hasNativeEan = false;
    }
  }

  if (hasNativeEan) {
    try {
      const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (stopped) {
        await stop();
        return stop;
      }
      videoEl.srcObject = stream;
      videoEl.hidden = false;
      await videoEl.play();
      const tick = async (ts) => {
        if (stopped) return;
        if (ts - lastDetectAt >= 100) {
          lastDetectAt = ts;
          try {
            const codes = await detector.detect(videoEl);
            if (codes && codes.length) {
              const val = codes[0].rawValue;
              if (isValidIsbn(val)) {
                await stop();
                onDetected(normalizeIsbn(val));
                return;
              }
            }
          } catch {
            // Ignore single-frame error
          }
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return stop;
    } catch (err) {
      await stop();
      onError(err?.message || 'Kunne ikke starte kameraet. Skriv ISBN manuelt.');
      return stop;
    }
  }

  // Fallback: lazy-loaded SRI html5-qrcode (e.g., iOS Safari / Firefox)
  try {
    videoEl.hidden = true;
    const Html5Qrcode = await loadHtml5Qrcode(4000);
    const readerId = containerEl.id || 'qr-reader-fallback';
    containerEl.id = readerId;
    html5Scanner = new Html5Qrcode(readerId);
    await html5Scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 240, height: 110 } },
      async (decodedText) => {
        const clean = normalizeIsbn(decodedText);
        if (!isValidIsbn(clean)) return;
        await stop();
        onDetected(clean);
      },
      () => {}
    );
  } catch (err) {
    await stop();
    onError(err?.message || 'Strekkodeskanner er ikke tilgjengelig offline. Skriv ISBN manuelt.');
  }

  return stop;
}
