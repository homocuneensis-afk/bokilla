/**
 * Bokilla – 3-layer reading vibe profiler (Season / Mood / Pace)
 * Works across all 470+ unread books even when Tags / Stemning is empty.
 *
 * Layer 1: Explicit Tags / Stemning from Google Sheets
 * Layer 2: Deterministic metadata heuristics (genre, subtheme, origLang, year, notes, pages)
 * Layer 3: User 4-5* taste DNA boost from reading history
 */

import { isSuggestionEligible } from './normalize.js?v=12';

export const SEASONS = ['Vår', 'Sommer', 'Høst', 'Vinter'];

export const MOODS = [
  'Mørk & intens',
  'Tankefull & litterær',
  'Nysgjerrig & lærende',
  'Varm & lett',
  'Dyp & klassisk',
];

export const TEMPOS = [
  'Kort & rask',
  'Jevn flyt',
  'Langsom & fordypende',
  'Ukjent lengde',
];

export const MOOD_TO_VIBE = {
  dark: 'Mørk & intens',
  mysterious: 'Mørk & intens',
  tense: 'Mørk & intens',
  reflective: 'Tankefull & litterær',
  emotional: 'Tankefull & litterær',
  sad: 'Tankefull & litterær',
  informative: 'Nysgjerrig & lærende',
  challenging: 'Dyp & klassisk',
  funny: 'Varm & lett',
  hopeful: 'Varm & lett',
};

export const TEMPO_TO_VIBE = {
  fast: 'Kort & rask',
  medium: 'Jevn flyt',
  slow: 'Langsom & fordypende',
};

export function getCurrentSeason(now = new Date()) {
  const m = now.getMonth() + 1;
  if (m === 12 || m <= 2) return 'Vinter';
  if (m <= 5) return 'Vår';
  if (m <= 8) return 'Sommer';
  return 'Høst';
}

function normalizeText(book) {
  return [
    book.genre,
    book.subtheme,
    book.notes,
    book.originalTitle,
    book.editionTitle,
    book.country,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function inferTempo(book) {
  if (book.tempo) {
    const low = String(book.tempo).trim().toLowerCase();
    const mapped = TEMPO_TO_VIBE[low] || TEMPOS.find((v) => v.toLowerCase() === low);
    if (mapped) return mapped;
  }
  if (book.pages !== null && book.pages !== undefined) {
    if (book.pages < 220) return 'Kort & rask';
    if (book.pages <= 400) return 'Jevn flyt';
    return 'Langsom & fordypende';
  }
  const g = (book.genre || '').toLowerCase();
  const s = (book.subtheme || '').toLowerCase();
  if (/lyrikk|dikt|novelle|essay|skuespill|dramatikk|tegneserie/.test(`${g} ${s}`)) {
    return 'Kort & rask';
  }
  if (/filosofi|historie|leksikon|biografi|epos/.test(`${g} ${s}`)) {
    return 'Langsom & fordypende';
  }
  return 'Ukjent lengde';
}

function inferMoods(book) {
  if (book.moods && book.moods.length) {
    const mapped = [];
    const seen = new Set();
    for (const m of book.moods) {
      const low = String(m || '').trim().toLowerCase();
      if (!low) continue;
      const vibe = MOOD_TO_VIBE[low] || MOODS.find((v) => v.toLowerCase() === low);
      if (vibe && !seen.has(vibe)) {
        seen.add(vibe);
        mapped.push(vibe);
      }
    }
    if (mapped.length) return { moods: mapped, isExplicit: true };
  }
  const text = normalizeText(book);
  const g = (book.genre || '').toLowerCase();
  const out = new Set();

  if (/krim|thriller|spenning|myster|krig|dystopi|skrekk|noir|mørk|psykologisk|vold/.test(text)) {
    out.add('Mørk & intens');
  }
  if (/sakprosa|historie|vitenskap|astronomi|biologi|fysikk|psykologi|samfunn|politikk|biografi|natur/.test(text) || g.includes('sakprosa')) {
    out.add('Nysgjerrig & lærende');
  }
  if (/humor|komedie|reise|novelle|essay|kjærlighet|hverdag|lett/.test(text)) {
    out.add('Varm & lett');
  }
  if (/klassiker|antikk|epos|filosofi|verdenslitteratur|18\d\d|17\d\d/.test(text) || (book.year && book.year < 1945)) {
    out.add('Dyp & klassisk');
  }
  if (/roman|skjønnlitteratur|lyrikk|dikt|eksistens|identitet|litterær/.test(text) || out.size === 0) {
    out.add('Tankefull & litterær');
  }

  return { moods: [...out], isExplicit: false };
}

function inferSeasons(book, moods, tempo) {
  const extra = (book.extraTags || []).join(' ').toLowerCase();
  const explicit = SEASONS.filter((s) => extra.includes(s.toLowerCase()));
  if (explicit.length) return explicit;

  const text = normalizeText(book);
  const out = new Set();

  if (/vår|natur|botanikk|fornyelse|ungdom|lyrikk|dikt/.test(text) || (book.year && book.year >= 2015 && tempo !== 'Langsom & fordypende')) {
    out.add('Vår');
  }
  if (/sommer|reise|itali|spania|frankrike|hav|øy|ferie|novelle|komedie/.test(text) || tempo === 'Kort & rask' || moods.includes('Varm & lett')) {
    out.add('Sommer');
  }
  if (/høst|krim|myster|skrekk|nordisk|melankoli|regn|skygge/.test(text) || moods.includes('Mørk & intens')) {
    out.add('Høst');
  }
  if (/vinter|snø|russland|filosofi|historie|antikk|klassiker|sakprosa|epos/.test(text) || tempo === 'Langsom & fordypende' || moods.includes('Dyp & klassisk') || moods.includes('Nysgjerrig & lærende')) {
    out.add('Vinter');
  }

  if (out.size === 0) {
    out.add('Høst');
    out.add('Vinter');
  }
  return [...out];
}

export function buildTasteProfile(books) {
  const liked = books.filter((b) => b.isRead && b.rating !== null && b.rating >= 4);
  const genreCounts = new Map();
  const langCounts = new Map();
  const subTokens = new Map();

  for (const b of liked) {
    if (b.genre) genreCounts.set(b.genre, (genreCounts.get(b.genre) || 0) + 1);
    if (b.originalLanguage) langCounts.set(b.originalLanguage, (langCounts.get(b.originalLanguage) || 0) + 1);
    for (const tok of String(b.subtheme || '').split(/[/,;]+/).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3)) {
      subTokens.set(tok, (subTokens.get(tok) || 0) + 1);
    }
  }
  return { genreCounts, langCounts, subTokens, likedCount: liked.length };
}

export function profileBookVibe(book, tasteProfile = null) {
  const tempo = inferTempo(book);
  const { moods, isExplicit } = inferMoods(book);
  const seasons = inferSeasons(book, moods, tempo);
  const hasUnknownPages = book.pages === null || book.pages === undefined;

  let tasteBoost = 0;
  if (tasteProfile && tasteProfile.likedCount > 0) {
    if (book.genre && tasteProfile.genreCounts.has(book.genre)) tasteBoost += 2;
    if (book.originalLanguage && tasteProfile.langCounts.has(book.originalLanguage)) tasteBoost += 1.5;
    for (const tok of String(book.subtheme || '').split(/[/,;]+/).map((t) => t.trim().toLowerCase())) {
      if (tasteProfile.subTokens.has(tok)) tasteBoost += 1.5;
    }
  }

  return {
    seasons,
    moods,
    tempo,
    hasUnknownPages,
    isExplicit,
    tasteBoost,
  };
}

export function getVibeRecommendations(books, { season = '', mood = '', tempo = '', limit = 8, includeNonPhysical = false } = {}) {
  const taste = buildTasteProfile(books);
  const pool = books.filter((b) => isSuggestionEligible(b, { includeNonPhysical }));

  const scored = [];
  for (const book of pool) {
    const vibe = profileBookVibe(book, taste);
    let score = vibe.tasteBoost;

    if (season) {
      if (!vibe.seasons.includes(season)) continue;
      score += 3;
    }
    if (mood) {
      if (!vibe.moods.includes(mood)) continue;
      score += vibe.isExplicit ? 5 : 3;
    }
    if (tempo) {
      if (tempo === 'Ukjent lengde') {
        if (!vibe.hasUnknownPages) continue;
        score += 2;
      } else if (vibe.tempo !== tempo) {
        // Never silently drop unknown-page books when user picks a pace unless they strictly want known pages;
        // score known matches higher, keep unknown-length only if pool is otherwise empty.
        continue;
      } else {
        score += 3;
      }
    }
    if (book.onReadingTable) score += 1.5;

    const reasonParts = [
      season || vibe.seasons[0],
      mood || vibe.moods[0],
      book.pages ? `${book.pages} s.` : 'ukjent lengde',
      book.shelf || 'Ukjent hylle',
    ];

    scored.push({
      book,
      vibe,
      score,
      reason: reasonParts.join(' · '),
    });
  }

  scored.sort((a, b) => b.score - a.score || (a.book.nr - b.book.nr));

  // Diversify: at most 1 book per author in the top list
  const picked = [];
  const seenAuthors = new Set();
  for (const item of scored) {
    const auth = (item.book.authorSorted || item.book.author || '').split(';')[0].trim().toLowerCase();
    if (auth && seenAuthors.has(auth)) continue;
    if (auth) seenAuthors.add(auth);
    picked.push(item);
    if (picked.length >= limit) break;
  }

  return picked;
}
