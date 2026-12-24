/**
 * Bokilla – Multi-source online book lookup (Nasjonalbiblioteket, Open Library,
 * Google Books + Wikidata author enrichment with origin=* CORS), duplicate detector,
 * and mobile camera ISBN barcode scanner (BarcodeDetector primary + SRI html5-qrcode fallback).
 */

import { getDisplayTitle } from './normalize.js';

const HTML5_QRCODE_URL = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';
const HTML5_QRCODE_SRI = 'sha384-c9d8RFSL+u3exBOJ4Yp3HUJXS4znl9f+z66d1y54ig+ea249SpqR+w1wyvXz/lk+';

const GENDER_QIDS = { Q6581072: 'Kvinne', Q1052281: 'Kvinne', Q6581097: 'Mann', Q2449503: 'Mann', Q48270: 'Ikke-binær' };
const COUNTRY_MAP = {
  Norway: 'Norge', 'United Kingdom': 'Storbritannia', 'United States': 'USA', 'United States of America': 'USA',
  Italy: 'Italia', France: 'Frankrike', Germany: 'Tyskland', Japan: 'Japan', 'South Korea': 'Sør-Korea',
  Sweden: 'Sverige', Denmark: 'Danmark', Poland: 'Polen', Russia: 'Russland', Australia: 'Australia',
  Canada: 'Canada', Ireland: 'Irland', Netherlands: 'Nederland', Spain: 'Spania', Austria: 'Østerrike',
  Switzerland: 'Sveits', Iceland: 'Island', Belgium: 'Belgia', Hungary: 'Ungarn', Israel: 'Israel',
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

function toSortedAuthor(fullName) {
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
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    clearTimeout(t);
    return null;
  }
}

export async function lookupAuthorWikidata(name) {
  if (!name || name.length < 2) return { gender: '', country: '', originalLanguage: '' };
  const q = encodeURIComponent(name.split(';')[0].trim());
  const search = await fetchJsonSafe(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${q}&language=en&limit=4&type=item&format=json&origin=*`
  );
  if (!search || !search.search || !search.search.length) return { gender: '', country: '', originalLanguage: '' };

  const good = search.search.find((s) => /author|writer|novelist|poet|philosopher|artist|forfatter/i.test(s.description || '')) || search.search[0];
  const entRes = await fetchJsonSafe(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${good.id}&props=claims&format=json&origin=*`
  );
  const claims = entRes?.entities?.[good.id]?.claims || {};
  const firstQid = (p) => claims[p]?.[0]?.mainsnak?.datavalue?.value?.id || '';

  const gender = GENDER_QIDS[firstQid('P21')] || '';
  const refIds = [firstQid('P27'), firstQid('P103'), firstQid('P1412')].filter(Boolean);
  let country = '';
  let originalLanguage = '';
  if (refIds.length) {
    const lblRes = await fetchJsonSafe(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${refIds.join('|')}&props=labels&languages=en&format=json&origin=*`
    );
    const getLbl = (id) => lblRes?.entities?.[id]?.labels?.en?.value || '';
    const cEn = getLbl(firstQid('P27'));
    country = COUNTRY_MAP[cEn] || cEn;
    const lEn = getLbl(firstQid('P103')) || getLbl(firstQid('P1412'));
    originalLanguage = LANG_MAP[lEn] || '';
  }
  return { gender, country, originalLanguage };
}

export async function searchBooksOnline(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (!query) return [];
  const digits = query.replace(/[^0-9Xx]/g, '');
  const isIsbn = (digits.length === 10 || digits.length === 13) && /^[0-9Xx-]+$/.test(query);

  const enc = encodeURIComponent(isIsbn ? digits : query);
  const [nbData, olData, gbData] = await Promise.all([
    fetchJsonSafe(`https://api.nb.no/catalog/v1/items?q=${enc}&filter=mediatype:b%C3%B8ker&size=4`),
    isIsbn
      ? fetchJsonSafe(`https://openlibrary.org/api/books?bibkeys=ISBN:${digits}&format=json&jscmd=data`)
      : fetchJsonSafe(`https://openlibrary.org/search.json?q=${enc}&limit=5`),
    fetchJsonSafe(`https://www.googleapis.com/books/v1/volumes?q=${isIsbn ? 'isbn:' + digits : enc}&maxResults=5`),
  ]);

  const results = [];

  // Nasjonalbiblioteket
  for (const item of nbData?._embedded?.items || []) {
    const m = item.metadata || {};
    const title = (m.title || '').split(' : ')[0].trim();
    if (!title) continue;
    const author = (m.creators || [])[0] || '';
    const isbn = (m.identifiers?.isbn13?.[0] || m.identifiers?.isbn10?.[0] || (isIsbn ? digits : '')).replace(/[^0-9Xx]/g, '');
    const rawLang = (m.languages || [])[0];
    const langCode = typeof rawLang === 'string' ? rawLang : (rawLang?.code || rawLang?.language || '');
    let thumb = item._links?.thumbnail_custom?.href || '';
    if (thumb) thumb = thumb.replace('{width}', '320').replace('{height}', '480');
    results.push({
      source: 'Nasjonalbiblioteket',
      editionTitle: title,
      originalTitle: title,
      author,
      authorSorted: toSortedAuthor(author),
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
    const author = (b.authors || []).map((a) => a.name).join(', ');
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
      isbn: digits.toUpperCase(),
      coverUrl: b.cover?.large || b.cover?.medium || `https://covers.openlibrary.org/b/isbn/${digits}-M.jpg?default=false`,
      notes: '',
    });
  } else if (olData?.docs) {
    for (const d of olData.docs.slice(0, 5)) {
      const author = (d.author_name || []).slice(0, 2).join(', ');
      const isbn = (d.isbn || [])[0] || '';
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
    const author = (vi.authors || []).join(', ');
    const ids = vi.industryIdentifiers || [];
    const isbn = (ids.find((i) => i.type === 'ISBN_13') || ids.find((i) => i.type === 'ISBN_10'))?.identifier || (isIsbn ? digits : '');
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
      isbn: isbn.toUpperCase(),
      coverUrl: thumb,
      notes: (vi.description || '').slice(0, 240),
    });
  }

  // Deduplicate by ISBN or normalized title+author
  const seen = new Set();
  return results.filter((r) => {
    if (!r.editionTitle) return false;
    const key = r.isbn ? `isbn:${r.isbn}` : `ta:${r.editionTitle.toLowerCase()}|${r.author.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);
}

/**
 * Checks whether a candidate book already exists in the catalog.
 */
export function findDuplicates(candidate, catalog) {
  const cIsbn = String(candidate.isbn || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  const cTitles = [candidate.editionTitle, candidate.originalTitle]
    .map((t) => String(t || '').toLowerCase().replace(/[^\w\sæøå]/g, '').trim())
    .filter((t) => t.length >= 2);
  const cSurname = String(candidate.authorSorted || candidate.author || '')
    .split(',')[0]
    .trim()
    .split(/\s+/)
    .pop()
    .toLowerCase();

  const hits = [];
  for (const b of catalog) {
    if (cIsbn && b.isbn && cIsbn === b.isbn) {
      hits.push({ book: b, reason: 'Samme ISBN' });
      continue;
    }
    const bTitles = [getDisplayTitle(b), b.originalTitle]
      .map((t) => String(t || '').toLowerCase().replace(/[^\w\sæøå]/g, '').trim())
      .filter(Boolean);
    const titleMatch = cTitles.some((ct) => bTitles.some((bt) => bt === ct));
    if (titleMatch) {
      const bAuthor = `${b.authorSorted} ${b.author}`.toLowerCase();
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
export async function startBarcodeScanner(containerEl, videoEl, onDetected, onError) {
  let stopped = false;
  let stream = null;
  let rafId = null;
  let html5Scanner = null;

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

  if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia) {
    try {
      const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      videoEl.srcObject = stream;
      videoEl.hidden = false;
      await videoEl.play();
      const tick = async () => {
        if (stopped) return;
        try {
          const codes = await detector.detect(videoEl);
          if (codes && codes.length) {
            const val = codes[0].rawValue;
            await stop();
            onDetected(val);
            return;
          }
        } catch {
          // Ignore single-frame error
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
        await stop();
        onDetected(decodedText);
      },
      () => {}
    );
  } catch (err) {
    await stop();
    onError(err?.message || 'Strekkodeskanner er ikke tilgjengelig offline. Skriv ISBN manuelt.');
  }

  return stop;
}
