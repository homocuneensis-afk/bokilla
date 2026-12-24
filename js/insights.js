/**
 * Bokilla – Insights Engine, Curated Recommendations, Shelf Expedition & 3×3 Hylle-bingo.
 * Enforces n >= 3 sample threshold for narrative trend cards, and uses non-self-invalidating
 * calendar-year boundary predicates for Hylle-bingo squares 1, 4, and 9.
 */

import { getTodayOsloISO, findDuplicateNumbers, isValidOwnerStatus } from './normalize.js';

export function filterByScope(books, scope = 'owned_physical') {
  return books.filter((b) => {
    const lowOwner = (b.ownerStatus || '').trim().toLowerCase();
    if (lowOwner === 'ønskeliste' || lowOwner === 'returnert / fjernet') return false;
    if (scope === 'owned_physical') {
      return (lowOwner === 'egen' || lowOwner === 'utlånt') && b.isPhysicalFormat;
    }
    return true;
  });
}

function getSeasonFromMonth(month) {
  if (month === 12 || month <= 2) return { key: 'vinter', label: 'Vinter', gen: 'vinteren' };
  if (month <= 5) return { key: 'var', label: 'Vår', gen: 'våren' };
  if (month <= 8) return { key: 'sommer', label: 'Sommer', gen: 'sommeren' };
  return { key: 'host', label: 'Høst', gen: 'høsten' };
}

function isRealAuthor(authorSorted) {
  if (!authorSorted) return false;
  return !/\[|ukjent|redaksjon|diverse|lonely planet/i.test(authorSorted);
}

export function getShelfStats(books) {
  const map = new Map();
  for (const b of books) {
    const shelf = b.shelf || 'Uten hylle';
    if (!map.has(shelf)) map.set(shelf, { shelf, total: 0, read: 0, unread: 0, unreadBooks: [] });
    const entry = map.get(shelf);
    entry.total++;
    if (b.isRead) entry.read++;
    else {
      entry.unread++;
      entry.unreadBooks.push(b);
    }
  }
  return [...map.values()]
    .map((e) => ({ ...e, pct: e.total ? Math.round((e.read * 100) / e.total) : 0 }))
    .sort((a, b) => b.total - a.total);
}

function isTranslated(book) {
  const ol = (book.originalLanguage || '').trim().toLowerCase();
  const el = (book.editionLanguage || '').trim().toLowerCase();
  if (!ol || !el || ol === 'ukjent' || el === 'ukjent') return false;
  // Multi-language edition like "Engelsk / Fransk" isn't counted as pure mismatch if it contains original
  if (el.includes(ol)) return false;
  return ol !== el;
}

/**
 * Generates narrative Norwegian insight cards backed by real statistics,
 * each paired with 3–4 concrete unread books already on the user's shelves.
 */
export function computeInsights(allBooks, scope = 'owned_physical') {
  const scoped = filterByScope(allBooks, scope);
  const ownedUnread = scoped.filter((b) => !b.isRead && b.ownerStatus.toLowerCase() !== 'utlånt');
  const readBooks = scoped.filter((b) => b.isRead);
  const cards = [];

  // 1. Seasonal author-gender shift (n >= 3 threshold!)
  const genderOwned = scoped.filter((b) => b.gender === 'Kvinne' || b.gender === 'Mann');
  const ownedFemalePct = genderOwned.length
    ? (genderOwned.filter((b) => b.gender === 'Kvinne').length * 100) / genderOwned.length
    : 0;

  const datedGenderRead = readBooks.filter(
    (b) => b.dateRead && (b.gender === 'Kvinne' || b.gender === 'Mann')
  );
  if (datedGenderRead.length >= 6) {
    // Group by year+season
    const buckets = new Map();
    for (const b of datedGenderRead) {
      const y = Number(b.dateRead.slice(0, 4));
      const m = Number(b.dateRead.slice(5, 7));
      const s = getSeasonFromMonth(m);
      const seasonYear = m === 12 ? y + 1 : y;
      const key = `${seasonYear}-${s.key}`;
      if (!buckets.has(key)) buckets.set(key, { key, label: `${s.gen} ${seasonYear}`, female: 0, total: 0 });
      const entry = buckets.get(key);
      entry.total++;
      if (b.gender === 'Kvinne') entry.female++;
    }
    const candidates = [...buckets.values()].filter((e) => e.total >= 3);
    candidates.sort((a, b) => Math.abs((b.female * 100) / b.total - ownedFemalePct) - Math.abs((a.female * 100) / a.total - ownedFemalePct));
    const top = candidates[0];
    if (top) {
      const pct = Math.round((top.female * 100) / top.total);
      const ownedPctR = Math.round(ownedFemalePct);
      const targetGender = pct >= ownedPctR ? 'Kvinne' : 'Mann';
      const recs = ownedUnread
        .filter((b) => b.gender === targetGender)
        .sort((a, b) => (a.pages || 999) - (b.pages || 999))
        .slice(0, 4);
      if (recs.length) {
        cards.push({
          id: 'seasonal-gender',
          badge: 'Sesongmønster',
          title:
            targetGender === 'Kvinne'
              ? `På ${top.label} leste du ekstra mange kvinnelige forfattere`
              : `På ${top.label} dominerte mannlige stemmer lesningen din`,
          body: `${pct}% av bøkene med kjent forfatterkjønn du leste på ${top.label} (${top.female} av ${top.total}) var av kvinner — mot ${ownedPctR}% i samlingen du eier.`,
          metric: `${pct}%`,
          metricLabel: 'andel kvinner',
          recommendations: recs,
        });
      }
    }
  }

  // 2. Liked authors with unread books waiting on the shelves
  const authorStats = new Map();
  for (const b of scoped) {
    if (!isRealAuthor(b.authorSorted)) continue;
    if (!authorStats.has(b.authorSorted)) {
      authorStats.set(b.authorSorted, { author: b.authorSorted, read: [], unread: [], bestRating: 0 });
    }
    const entry = authorStats.get(b.authorSorted);
    if (b.isRead) {
      entry.read.push(b);
      if (b.rating && b.rating > entry.bestRating) entry.bestRating = b.rating;
    } else if (b.ownerStatus.toLowerCase() !== 'utlånt') {
      entry.unread.push(b);
    }
  }
  const waitingAuthors = [...authorStats.values()]
    .filter((a) => a.read.length >= 1 && a.unread.length >= 1)
    .sort((a, b) => (b.bestRating - a.bestRating) || (b.unread.length - a.unread.length));

  if (waitingAuthors.length >= 3) {
    const totalWaitingBooks = waitingAuthors.reduce((s, a) => s + a.unread.length, 0);
    const topNames = waitingAuthors.slice(0, 3).map((a) => a.author.split(',')[0]).join(', ');
    const recs = waitingAuthors.slice(0, 4).map((a) => a.unread[0]);
    cards.push({
      id: 'liked-authors-waiting',
      badge: 'Skjulte favoritter',
      title: `${waitingAuthors.length} forfattere du liker venter fortsatt i hylla`,
      body: `Du har allerede ${totalWaitingBooks} uleste bøker fra forfattere du har lest (bl.a. ${topNames}). Perfekt for et trygt gjenbesøk.`,
      metric: `${waitingAuthors.length}`,
      metricLabel: 'forfattere med ulest',
      recommendations: recs,
    });
  }

  // 3. Untouched / sleeping shelves (0% read)
  const shelfStats = getShelfStats(scoped);
  const untouched = shelfStats.filter((s) => s.read === 0 && s.total >= 3);
  if (untouched.length >= 1) {
    const biggest = untouched[0];
    const recs = biggest.unreadBooks.slice(0, 4);
    cards.push({
      id: 'sleeping-shelves',
      badge: 'Uutforsket rom',
      title: `${untouched.length} hele ${untouched.length === 1 ? 'hylle er' : 'hyller er'} fortsatt helt urørte`,
      body: `«${biggest.shelf}» har ${biggest.total} bøker og 0% lest. Å plukke bare én herfra låser opp en helt ny del av biblioteket ditt.`,
      metric: `${untouched.length}`,
      metricLabel: 'urørte hyller',
      recommendations: recs,
    });
  }

  // 4. Country blind spots (owned >= 5, read === 0 or very low)
  const countryStats = new Map();
  for (const b of scoped) {
    if (!b.country || b.country === 'Ukjent') continue;
    if (!countryStats.has(b.country)) countryStats.set(b.country, { country: b.country, total: 0, read: 0, unread: [] });
    const e = countryStats.get(b.country);
    e.total++;
    if (b.isRead) e.read++;
    else e.unread.push(b);
  }
  const blindSpots = [...countryStats.values()]
    .filter((c) => c.total >= 5 && c.read / c.total < 0.12 && c.unread.length >= 3)
    .sort((a, b) => (a.read - b.read) || (b.total - a.total));
  if (blindSpots.length) {
    const bs = blindSpots[0];
    cards.push({
      id: 'country-blindspot',
      badge: 'Blindspor på kartet',
      title: `${bs.country} står sterkt i hylla, men leses sjelden`,
      body: `Du eier ${bs.total} bøker av forfattere fra ${bs.country}, men har bare lest ${bs.read} av dem. Kanskje en av disse bør på lesebordet?`,
      metric: `${bs.read}/${bs.total}`,
      metricLabel: bs.country,
      recommendations: bs.unread.slice(0, 4),
    });
  }

  // 5. Translation bridge insight (n >= 3)
  const translatedOwned = scoped.filter(isTranslated);
  const translatedRead = readBooks.filter(isTranslated);
  if (translatedOwned.length >= 10 && readBooks.length >= 3) {
    const owPct = Math.round((translatedOwned.length * 100) / Math.max(scoped.length, 1));
    const rdPct = Math.round((translatedRead.length * 100) / Math.max(readBooks.length, 1));
    const nonEngTrans = ownedUnread.filter((b) => isTranslated(b) && !/engelsk/i.test(b.originalLanguage));
    const recs = (nonEngTrans.length >= 3 ? nonEngTrans : ownedUnread.filter(isTranslated)).slice(0, 4);
    if (recs.length) {
      cards.push({
        id: 'translation-bridge',
        badge: 'Oversettelsesbroen',
        title: `${rdPct}% av det du leser er oversatt litteratur`,
        body: `Av bøkene du eier er ${owPct}% oversatt fra et annet originalspråk til utgaven du har i hylla. Her er noen uleste oversettelser som venter.`,
        metric: `${rdPct}%`,
        metricLabel: 'oversatt (lest)',
        recommendations: recs,
      });
    }
  }

  // 6. Reading pace & short weekend gems (n >= 3 durations)
  const withDuration = readBooks.filter((b) => b.readingPeriodDays && b.readingPeriodDays > 0 && b.readingPeriodDays < 180);
  const shortUnread = ownedUnread.filter((b) => b.pages && b.pages >= 60 && b.pages <= 220);
  if (withDuration.length >= 3 && shortUnread.length >= 3) {
    const sorted = [...withDuration].sort((a, b) => a.readingPeriodDays - b.readingPeriodDays);
    const medianDays = sorted[Math.floor(sorted.length / 2)].readingPeriodDays;
    cards.push({
      id: 'reading-pace',
      badge: 'Leserytme & lengde',
      title: `Median lesetid per bok er ${medianDays} ${medianDays === 1 ? 'dag' : 'dager'}`,
      body: `Basert på ${withDuration.length} registrerte leseperioder. Vil du ha en rask seier i helgen? Du har ${shortUnread.length} uleste bøker under 220 sider.`,
      metric: `${medianDays} d`,
      metricLabel: 'median lesetid',
      recommendations: shortUnread.sort((a, b) => (a.pages || 999) - (b.pages || 999)).slice(0, 4),
    });
  }

  return cards;
}

/**
 * Computes annual goal, own-shelf %, 17-shelf map, and non-self-invalidating 3×3 Hylle-bingo.
 */
export function computeExpedition(allBooks, annualGoal = 35) {
  const currentYear = Number(getTodayOsloISO().slice(0, 4));
  const physicalOwned = filterByScope(allBooks, 'owned_physical');
  const activeAll = filterByScope(allBooks, 'all');

  const readThisYear = activeAll.filter((b) => b.isRead && b.dateRead && b.dateRead.startsWith(String(currentYear)));
  const readThisYearOwnShelf = readThisYear.filter(
    (b) => ['egen', 'utlånt'].includes((b.ownerStatus || '').toLowerCase()) && b.isPhysicalFormat
  );
  const ownShelfPct = readThisYear.length
    ? Math.round((readThisYearOwnShelf.length * 100) / readThisYear.length)
    : 0;

  const shelfMap = getShelfStats(physicalOwned);
  const untouchedShelvesCount = shelfMap.filter((s) => s.read === 0).length;

  // Compute earliest read year per shelf & per country (for stable non-self-invalidating bingo squares)
  const earliestShelfRead = new Map();
  const earliestCountryRead = new Map();
  const fiveStarAuthorsBefore = new Map(); // authorSorted -> Set<nr>

  for (const b of physicalOwned) {
    if (!b.isRead) continue;
    const yr = b.dateRead ? Number(b.dateRead.slice(0, 4)) : 0; // 0 = read previously (date unknown)
    const shelf = b.shelf || 'Uten hylle';
    if (!earliestShelfRead.has(shelf) || yr < earliestShelfRead.get(shelf)) {
      earliestShelfRead.set(shelf, yr);
    }
    if (b.country && b.country !== 'Ukjent') {
      if (!earliestCountryRead.has(b.country) || yr < earliestCountryRead.get(b.country)) {
        earliestCountryRead.set(b.country, yr);
      }
    }
    if (b.rating === 5 && isRealAuthor(b.authorSorted)) {
      if (!fiveStarAuthorsBefore.has(b.authorSorted)) fiveStarAuthorsBefore.set(b.authorSorted, new Set());
      fiveStarAuthorsBefore.get(b.authorSorted).add(b.nr);
    }
  }

  const unreadOwned = physicalOwned.filter((b) => !b.isRead && b.ownerStatus.toLowerCase() !== 'utlånt');

  // Square 1: Urørt hylle — shelf whose FIRST-EVER read book was finished in currentYear
  const sq1Match = readThisYearOwnShelf.find((b) => earliestShelfRead.get(b.shelf || 'Uten hylle') === currentYear);
  const sq1Candidates = unreadOwned.filter((b) => !earliestShelfRead.has(b.shelf || 'Uten hylle'));

  // Square 2: Kvinnelig stemme
  const sq2Match = readThisYearOwnShelf.find((b) => b.gender === 'Kvinne');
  const sq2Candidates = unreadOwned.filter((b) => b.gender === 'Kvinne');

  // Square 3: Oversatt litteratur
  const sq3Match = readThisYearOwnShelf.find(isTranslated);
  const sq3Candidates = unreadOwned.filter(isTranslated);

  // Square 4: 5★-gjenbesøk — DISTINCT book read in currentYear by an author with a 5★ book
  const sq4Match = readThisYearOwnShelf.find((b) => {
    const fiveSet = fiveStarAuthorsBefore.get(b.authorSorted);
    if (!fiveSet) return false;
    return [...fiveSet].some((fiveNr) => fiveNr !== b.nr);
  });
  const sq4Candidates = unreadOwned.filter((b) => fiveStarAuthorsBefore.has(b.authorSorted));

  // Square 5: Kort bok (< 200 sider)
  const sq5Match = readThisYearOwnShelf.find((b) => b.pages && b.pages < 200);
  const sq5Candidates = unreadOwned.filter((b) => b.pages && b.pages < 200);

  // Square 6: Tidskapsel (utgitt før 1960)
  const sq6Match = readThisYearOwnShelf.find((b) => b.year && b.year < 1960);
  const sq6Candidates = unreadOwned.filter((b) => b.year && b.year < 1960);

  // Square 7: Ikke-engelsk utgave (case-insensitive, excludes "Ukjent")
  const isNonEngEdition = (b) => b.editionLanguage && !/engelsk|ukjent/i.test(b.editionLanguage);
  const sq7Match = readThisYearOwnShelf.find(isNonEngEdition);
  const sq7Candidates = unreadOwned.filter(isNonEngEdition);

  // Square 8: Sakprosa eller filosofi (case-insensitive)
  const isNonFictionOrPhil = (b) => ['sakprosa', 'filosofi & teori'].includes((b.genre || '').toLowerCase());
  const sq8Match = readThisYearOwnShelf.find(isNonFictionOrPhil);
  const sq8Candidates = unreadOwned.filter(isNonFictionOrPhil);

  // Square 9: Nytt opprinnelsesland — country whose FIRST-EVER read book was finished in currentYear
  const sq9Match = readThisYearOwnShelf.find(
    (b) => b.country && b.country !== 'Ukjent' && earliestCountryRead.get(b.country) === currentYear
  );
  const sq9Candidates = unreadOwned.filter(
    (b) => b.country && b.country !== 'Ukjent' && !earliestCountryRead.has(b.country)
  );

  const bingo = [
    { id: 'untouched-shelf', title: 'Urørt hylle', description: 'Les den aller første boka fra en urørt hylle', done: Boolean(sq1Match), matchedReadBook: sq1Match || null, candidateBooks: sq1Candidates },
    { id: 'female-voice', title: 'Kvinnelig stemme', description: 'Les en bok av en kvinnelig forfatter', done: Boolean(sq2Match), matchedReadBook: sq2Match || null, candidateBooks: sq2Candidates },
    { id: 'translated', title: 'Oversatt bok', description: 'Les en bok oversatt fra et annet originalspråk', done: Boolean(sq3Match), matchedReadBook: sq3Match || null, candidateBooks: sq3Candidates },
    { id: 'five-star-return', title: '5★-gjenbesøk', description: 'Les en ny bok av en forfatter du ga 5★', done: Boolean(sq4Match), matchedReadBook: sq4Match || null, candidateBooks: sq4Candidates },
    { id: 'short-book', title: 'Kort perle', description: 'Les en bok under 200 sider', done: Boolean(sq5Match), matchedReadBook: sq5Match || null, candidateBooks: sq5Candidates },
    { id: 'time-capsule', title: 'Tidskapsel', description: 'Les en bok utgitt før 1960', done: Boolean(sq6Match), matchedReadBook: sq6Match || null, candidateBooks: sq6Candidates },
    { id: 'non-english-ed', title: 'Annet utgavespråk', description: 'Les en utgave på norsk, italiensk eller annet ikke-engelsk språk', done: Boolean(sq7Match), matchedReadBook: sq7Match || null, candidateBooks: sq7Candidates },
    { id: 'nonfiction-phil', title: 'Sakprosa & filosofi', description: 'Les en bok i Sakprosa eller Filosofi & teori', done: Boolean(sq8Match), matchedReadBook: sq8Match || null, candidateBooks: sq8Candidates },
    { id: 'new-country', title: 'Nytt land', description: 'Les første bok noensinne fra et nytt opprinnelsesland', done: Boolean(sq9Match), matchedReadBook: sq9Match || null, candidateBooks: sq9Candidates },
  ];

  const completedBingoCount = bingo.filter((c) => c.done).length;
  const totalPhysicalRead = physicalOwned.filter((b) => b.isRead).length;

  return {
    currentYear,
    annualGoal: Math.max(1, Number(annualGoal) || 35),
    readThisYearCount: readThisYear.length,
    readThisYearOwnShelfCount: readThisYearOwnShelf.length,
    ownShelfPct,
    totalPhysicalOwned: physicalOwned.length,
    totalPhysicalRead,
    totalPhysicalUnread: physicalOwned.length - totalPhysicalRead,
    shelfMap,
    untouchedShelvesCount,
    bingo,
    completedBingoCount,
  };
}

/**
 * Interactive "Hva frister i kveld?" recommender.
 */
export function pickTonightBooks(books, filters = {}, count = 3) {
  const owned = filterByScope(books, 'owned_physical');
  const shelfStats = getShelfStats(owned);
  const untouchedSet = new Set(shelfStats.filter((s) => s.read === 0).map((s) => s.shelf));

  let pool = owned.filter((b) => !b.isRead && b.ownerStatus.toLowerCase() !== 'utlånt' && !b.onReadingTable);

  if (filters.maxPages) pool = pool.filter((b) => b.pages && b.pages <= filters.maxPages);
  if (filters.gender) pool = pool.filter((b) => b.gender === filters.gender);
  if (filters.translatedOnly) pool = pool.filter(isTranslated);
  if (filters.untouchedShelfOnly) pool = pool.filter((b) => untouchedSet.has(b.shelf));
  if (filters.mood) pool = pool.filter((b) => b.moods.includes(filters.mood.toLowerCase()));
  if (filters.tempo) pool = pool.filter((b) => b.tempo === filters.tempo.toLowerCase());
  if (filters.genre) pool = pool.filter((b) => b.genre.toLowerCase() === filters.genre.toLowerCase());

  // Shuffle deterministically-random for surprise discovery
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return { totalMatches: pool.length, picks: copy.slice(0, count) };
}

/**
 * Collects rows needing cleanup in Oppryddingskø.
 */
export function getCleanupItems(books) {
  const dupSet = findDuplicateNumbers(books);
  const items = [];
  for (const b of books) {
    const lowOwner = (b.ownerStatus || '').toLowerCase();
    const lowTitle = (b.originalTitle || '').toLowerCase();
    const lowAuthor = (b.author || '').toLowerCase();
    const reasons = [];
    if (dupSet.has(b.nr)) reasons.push('duplicate-nr');
    if (lowOwner === 'bibliotekeksemplar (sjekk)') reasons.push('library-check');
    if (!lowOwner || !isValidOwnerStatus(b.ownerStatus)) reasons.push('owner-status');
    if (!lowTitle || lowTitle === 'ukjent' || lowTitle.startsWith('[') || lowAuthor === 'ukjent' || b.authorSorted === '[Ukjent – sjekk hylle]') {
      reasons.push('incomplete');
    }
    if (reasons.length) {
      items.push({ book: b, reasons });
    }
  }
  return items;
}
