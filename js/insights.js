/**
 * Bokilla – Insights Engine, Curated Recommendations, Shelf Expedition & 3×3 Hylle-bingo.
 * Enforces n >= 3 sample threshold for narrative trend cards, and uses non-self-invalidating
 * calendar-year boundary predicates for Hylle-bingo squares 1, 4, and 9.
 */

import { getTodayOsloISO, findDuplicateNumbers, isValidOwnerStatus, isSuggestionEligible, isPausedReading, PROFILES } from './normalize.js?v=13';
import { MOOD_TO_VIBE, TEMPO_TO_VIBE, profileBookVibe } from './vibes.js?v=13';

export function filterByScope(books, scope = 'owned_physical') {
  return books.filter((b) => {
    const lowOwner = (b.ownerStatus || '').trim().toLowerCase();
    if (lowOwner === 'ønskeliste' || lowOwner === 'returnert / fjernet') return false;
    if (scope === 'owned_physical') {
      return (lowOwner === 'egen' || lowOwner === 'utlånt') && b.isPhysicalFormat;
    }
    if (lowOwner === 'gitt bort') {
      return b.isRead || Boolean((b.readStatus || '').trim());
    }
    return true;
  });
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededShuffle(arr, seedStr) {
  const copy = [...arr];
  let s = hashSeed(seedStr) || 1;
  for (let i = copy.length - 1; i > 0; i--) {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickDiverseBooks(pool, usedNrs, count = 4, seedStr = 'bokilla') {
  const available = seededShuffle(
    pool.filter((b) => !usedNrs.has(b.nr)),
    seedStr
  );
  const picked = [];
  const seenAuthors = new Set();
  for (const b of available) {
    const auth = (b.authorSorted || b.author || '').split(';')[0].trim().toLowerCase();
    if (auth && seenAuthors.has(auth)) continue;
    if (auth) seenAuthors.add(auth);
    picked.push(b);
    usedNrs.add(b.nr);
    if (picked.length >= count) break;
  }
  return picked;
}

function getSeasonFromMonth(month) {
  if (month === 12 || month <= 2) return { key: 'vinter', label: 'Vinter', gen: 'vinteren', cap: 'Vinteren' };
  if (month <= 5) return { key: 'var', label: 'Vår', gen: 'våren', cap: 'Våren' };
  if (month <= 8) return { key: 'sommer', label: 'Sommer', gen: 'sommeren', cap: 'Sommeren' };
  return { key: 'host', label: 'Høst', gen: 'høsten', cap: 'Høsten' };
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
export function computeInsights(allBooks, scope = 'owned_physical', todayISO = getTodayOsloISO()) {
  const scoped = filterByScope(allBooks, scope);
  const ownedUnread = scoped.filter(isSuggestionEligible);
  const readBooks = scoped.filter((b) => b.isRead);
  const cards = [];
  const usedNrs = new Set();
  const weekSeed = todayISO.slice(0, 7); // stable within month/week
  const scopeNoun = scope === 'owned_physical' ? 'i samlingen du eier' : 'i utvalget';

  // 1. Seasonal author-gender shift (n >= 8, baseline = read female share, recent seasons preferred)
  const genderRead = readBooks.filter((b) => b.gender === 'Kvinne' || b.gender === 'Mann');
  const readFemalePct = genderRead.length
    ? (genderRead.filter((b) => b.gender === 'Kvinne').length * 100) / genderRead.length
    : 0;

  const datedEvents = [];
  for (const b of genderRead) {
    const evs = b.readEvents && b.readEvents.length ? b.readEvents : (b.dateRead ? [{ endDate: b.dateRead, precision: b.dateReadPrecision }] : []);
    for (const ev of evs) {
      if (ev.endDate && ev.precision !== 'year') {
        datedEvents.push({ book: b, endDate: ev.endDate });
      }
    }
  }
  if (datedEvents.length >= 8) {
    const buckets = new Map();
    for (const { book: b, endDate } of datedEvents) {
      const y = Number(endDate.slice(0, 4));
      const m = Number(endDate.slice(5, 7));
      const s = getSeasonFromMonth(m);
      const winterStart = m === 12 ? y : y - 1;
      const seasonSortKey = s.key === 'vinter' ? `${winterStart}-12` : `${y}-${String(m <= 5 ? 3 : m <= 8 ? 6 : 9).padStart(2, '0')}`;
      const label = s.key === 'vinter'
        ? `${s.cap} ${winterStart}/${String(winterStart + 1).slice(2)}`
        : `${s.cap} ${y}`;
      const key = `${s.key}-${s.key === 'vinter' ? winterStart : y}`;
      if (!buckets.has(key)) buckets.set(key, { key, label, sortKey: seasonSortKey, female: 0, total: 0 });
      const entry = buckets.get(key);
      entry.total++;
      if (b.gender === 'Kvinne') entry.female++;
    }
    const sortedRecent = [...buckets.values()]
      .filter((e) => e.total >= 8)
      .sort((a, b) => b.sortKey.localeCompare(a.sortKey))
      .slice(0, 6);
    sortedRecent.sort((a, b) => Math.abs((b.female * 100) / b.total - readFemalePct) - Math.abs((a.female * 100) / a.total - readFemalePct));
    const top = sortedRecent[0];
    if (top) {
      const pct = Math.round((top.female * 100) / top.total);
      const basePctR = Math.round(readFemalePct);
      // Recommend under-represented gender relative to baseline (never reinforce male over-representation)
      const genderOwned = scoped.filter((b) => b.gender === 'Kvinne' || b.gender === 'Mann');
      const ownedFemalePct = genderOwned.length
        ? Math.round((genderOwned.filter((b) => b.gender === 'Kvinne').length * 100) / genderOwned.length)
        : 0;
      const targetGender = ownedFemalePct < 45 ? 'Kvinne' : (pct >= basePctR ? 'Mann' : 'Kvinne');
      const recs = pickDiverseBooks(
        ownedUnread.filter((b) => b.gender === targetGender),
        usedNrs,
        4,
        `${weekSeed}-gender`
      );
      if (recs.length) {
        cards.push({
          id: 'seasonal-gender',
          badge: 'Årstid',
          title:
            pct >= basePctR
              ? `${top.label} leste du spesielt mye av kvinnelige forfattere`
              : `${top.label} leste du nesten bare mannlige forfattere`,
          body: `${top.female} av ${top.total} bøker med kjent kjønn du leste ${top.label.toLowerCase()} (${pct}%) var skrevet av kvinner, mot ${basePctR}% ellers (${ownedFemalePct}% ${scopeNoun}).`,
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
      authorStats.set(b.authorSorted, { author: b.authorSorted, read: [], unread: [], bestRating: 0, hasRating: false });
    }
    const entry = authorStats.get(b.authorSorted);
    if (b.isRead) {
      entry.read.push(b);
      if (b.rating !== null && b.rating > 0) {
        entry.hasRating = true;
        if (b.rating > entry.bestRating) entry.bestRating = b.rating;
      }
    } else if (isSuggestionEligible(b)) {
      entry.unread.push(b);
    }
  }
  const allReadWaiting = [...authorStats.values()].filter((a) => a.read.length >= 1 && a.unread.length >= 1);
  const likedAuthors = allReadWaiting
    .filter((a) => (!a.hasRating || a.bestRating > 2.5) && (a.bestRating >= 4 || a.read.length >= 2))
    .sort((a, b) => (b.bestRating - a.bestRating) || (b.unread.length - a.unread.length));

  const authorPool = likedAuthors.length >= 3 ? likedAuthors : allReadWaiting.filter((a) => !a.hasRating || a.bestRating > 2.5);
  const isRatedMode = likedAuthors.length >= 3;
  if (authorPool.length >= 3) {
    const totalWaitingBooks = authorPool.reduce((s, a) => s + a.unread.length, 0);
    const topNames = authorPool.slice(0, 3).map((a) => a.author.split(',')[0]).join(', ');
    const recs = pickDiverseBooks(
      authorPool.flatMap((a) => a.unread),
      usedNrs,
      4,
      `${weekSeed}-authors`
    );
    cards.push({
      id: 'liked-authors-waiting',
      badge: isRatedMode ? 'Favorittforfattere' : 'Lest før',
      title: isRatedMode
        ? `Uleste bøker av ${authorPool.length} forfattere du liker godt`
        : `Mer ulest av ${authorPool.length} forfattere du har lest før`,
      body: `Det står ${totalWaitingBooks} uleste bøker i hylla fra blant annet ${topNames}.`,
      metric: `${authorPool.length}`,
      metricLabel: 'forfattere med ulest',
      recommendations: recs,
    });
  }

  // 3. Untouched / sleeping shelves (0% read)
  const shelfStats = getShelfStats(scoped);
  const untouched = shelfStats.filter((s) => s.read === 0 && s.total >= 3);
  if (untouched.length >= 1) {
    const biggest = untouched[0];
    const eligible = biggest.unreadBooks.filter(isSuggestionEligible);
    const recs = pickDiverseBooks(eligible, usedNrs, 4, `${weekSeed}-shelf`);
    if (recs.length) {
      cards.push({
        id: 'sleeping-shelves',
        badge: 'Urørte hyller',
        title: `${untouched.length} ${untouched.length === 1 ? 'hylle har' : 'hyller har'} ingen leste bøker ennå`,
        body: `I «${biggest.shelf}» står det ${biggest.total} bøker uten at noen av dem er lest ennå.`,
        metric: `${untouched.length}`,
        metricLabel: 'urørte hyller',
        recommendations: recs,
      });
    }
  }

  // 4. Country blind spots (owned >= 5, read === 0 or very low)
  const countryStats = new Map();
  for (const b of scoped) {
    if (!b.country || b.country === 'Ukjent') continue;
    if (!countryStats.has(b.country)) countryStats.set(b.country, { country: b.country, total: 0, read: 0, unread: [] });
    const e = countryStats.get(b.country);
    e.total++;
    if (b.isRead) e.read++;
    else if (isSuggestionEligible(b)) e.unread.push(b);
  }
  const blindSpots = [...countryStats.values()]
    .filter((c) => c.total >= 5 && c.read / c.total < 0.12 && c.unread.length >= 3)
    .sort((a, b) => (a.read - b.read) || (b.total - a.total));
  if (blindSpots.length) {
    const bs = blindSpots[0];
    const readPhrase = bs.read === 0 ? 'men har ikke lest noen av dem' : `men har bare lest ${bs.read} av dem`;
    const recs = pickDiverseBooks(bs.unread, usedNrs, 4, `${weekSeed}-country`);
    if (recs.length) {
      cards.push({
        id: 'country-blindspot',
        badge: 'Lite lest land',
        title: `Mange bøker fra ${bs.country}, men få er lest`,
        body: `Det står ${bs.total} bøker fra ${bs.country} ${scopeNoun}, ${readPhrase}.`,
        metric: `${bs.read}/${bs.total}`,
        metricLabel: bs.country,
        recommendations: recs,
      });
    }
  }

  // 5. Translation bridge insight (literary genres prioritized)
  const translatedOwned = scoped.filter(isTranslated);
  const translatedRead = readBooks.filter(isTranslated);
  if (translatedOwned.length >= 10 && readBooks.length >= 3) {
    const owPct = Math.round((translatedOwned.length * 100) / Math.max(scoped.length, 1));
    const rdPct = Math.round((translatedRead.length * 100) / Math.max(readBooks.length, 1));
    const literaryRe = /^(roman|noveller|lyrikk|dramatikk)/i;
    const nonEngLit = ownedUnread.filter((b) => isTranslated(b) && !/engelsk/i.test(b.originalLanguage) && literaryRe.test(b.genre || ''));
    const nonEngAll = ownedUnread.filter((b) => isTranslated(b) && !/engelsk/i.test(b.originalLanguage));
    const transPool = nonEngLit.length >= 3 ? nonEngLit : (nonEngAll.length >= 3 ? nonEngAll : ownedUnread.filter(isTranslated));
    const recs = pickDiverseBooks(transPool, usedNrs, 4, `${weekSeed}-trans`);
    if (recs.length) {
      cards.push({
        id: 'translation-bridge',
        badge: 'Oversettelser',
        title: `${rdPct}% av bøkene du har lest er oversatt`,
        body: `${owPct}% av bøkene ${scopeNoun} er oversatt fra et annet originalspråk. Her er noen uleste oversettelser fra hylla.`,
        metric: `${rdPct}%`,
        metricLabel: 'oversatt (lest)',
        recommendations: recs,
      });
    }
  }

  // 6. Reading pace & short weekend gems (exact median)
  const withDuration = readBooks.filter((b) => b.readingPeriodDays && b.readingPeriodDays > 0 && b.readingPeriodDays < 180);
  const shortUnread = ownedUnread.filter((b) => b.pages && b.pages >= 60 && b.pages <= 220);
  if (withDuration.length >= 3 && shortUnread.length >= 3) {
    const sorted = [...withDuration].sort((a, b) => a.readingPeriodDays - b.readingPeriodDays);
    const mid = Math.floor(sorted.length / 2);
    const medianDays = sorted.length % 2 === 1
      ? sorted[mid].readingPeriodDays
      : Math.round((sorted[mid - 1].readingPeriodDays + sorted[mid].readingPeriodDays) / 2);
    const recs = pickDiverseBooks(shortUnread, usedNrs, 4, `${weekSeed}-pace`);
    if (recs.length) {
      cards.push({
        id: 'reading-pace',
        badge: 'Lesetid & korte bøker',
        title: `Du bruker vanligvis rundt ${medianDays} ${medianDays === 1 ? 'dag' : 'dager'} på en bok`,
        body: `Median fra ${withDuration.length} leste bøker med start- og sluttdato. Lyst på en kortere bok? Du har ${shortUnread.length} uleste mellom 60 og 220 sider.`,
        metric: `${medianDays} d`,
        metricLabel: 'median lesetid',
        recommendations: recs,
      });
    }
  }

  // 7. Paused books ("Plukk opp igjen")
  const pausedBooks = scoped.filter((b) => isPausedReading(b));
  if (pausedBooks.length) {
    cards.push({
      id: 'paused-pickup',
      badge: 'På pause',
      title: `${pausedBooks.length} ${pausedBooks.length === 1 ? 'bok står' : 'bøker står'} på pause`,
      body: 'Bøker du har begynt på og lagt på vent.',
      metric: `${pausedBooks.length}`,
      metricLabel: 'på pause',
      recommendations: pausedBooks.slice(0, 4),
    });
  }

  // 8. Del 6: 5★-DNA-matcher (profile 5★ books & score unread)
  const fiveStar = readBooks.filter((b) => b.rating === 5 || b.hasAnyFiveStar);
  if (fiveStar.length >= 3 && ownedUnread.length >= 4) {
    const genreW = new Map();
    const langW = new Map();
    const subW = new Map();
    for (const b of fiveStar) {
      if (b.genre) genreW.set(b.genre, (genreW.get(b.genre) || 0) + 1);
      if (b.originalLanguage) langW.set(b.originalLanguage, (langW.get(b.originalLanguage) || 0) + 1);
      for (const t of String(b.subtheme || '').split(/[/,;]+/).map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 3)) {
        subW.set(t, (subW.get(t) || 0) + 1);
      }
    }
    const dnaScored = ownedUnread
      .filter((b) => !usedNrs.has(b.nr))
      .map((b) => {
        let sc = (genreW.get(b.genre) || 0) * 2 + (langW.get(b.originalLanguage) || 0) * 1.5;
        for (const t of String(b.subtheme || '').split(/[/,;]+/).map((s) => s.trim().toLowerCase())) {
          if (subW.has(t)) sc += subW.get(t) * 2;
        }
        return { book: b, sc };
      })
      .filter((x) => x.sc > 0)
      .sort((a, b) => b.sc - a.sc);
    const recs = pickDiverseBooks(dnaScored.slice(0, 24).map((x) => x.book), usedNrs, 4, `${weekSeed}-dna`);
    if (recs.length) {
      cards.push({
        id: 'five-star-dna',
        badge: 'Dine femmere',
        title: 'Uleste bøker som ligner på dem du har gitt 5 ★',
        body: `Valgt ut fra sjanger, språk og tema på de ${fiveStar.length} bøkene du har gitt toppkarakter.`,
        metric: `${fiveStar.length}★`,
        metricLabel: '5 ★-bøker',
        recommendations: recs,
      });
    }
  }

  // 9. Del 6: TBR-rullebane (motivational runway – rolling 365 days)
  const todayMs = Date.parse(`${todayISO}T00:00:00Z`);
  const cutoffMs = todayMs - 365 * 86400000;
  const curYrStr = todayISO.slice(0, 4);
  let readsLast365 = 0;
  for (const b of readBooks) {
    const evs = b.readEvents && b.readEvents.length
      ? b.readEvents
      : (b.dateRead ? [{ endDate: b.dateRead, precision: b.dateReadPrecision }] : []);
    for (const ev of evs) {
      if (!ev.endDate) continue;
      if (ev.precision === 'year') {
        if (ev.endDate.slice(0, 4) === curYrStr) readsLast365++;
      } else {
        const ms = Date.parse(`${ev.endDate}T00:00:00Z`);
        if (Number.isFinite(ms) && ms >= cutoffMs && ms <= todayMs) readsLast365++;
      }
    }
  }
  const annualPace = Math.max(6, readsLast365);
  if (ownedUnread.length >= 10) {
    const yearsLeft = (ownedUnread.length / annualPace).toFixed(1).replace('.', ',');
    const biggestUnreadShelf = [...shelfStats].sort((a, b) => b.unread - a.unread)[0];
    const shelfMonths = biggestUnreadShelf ? Math.max(1, Math.round((biggestUnreadShelf.unread / annualPace) * 12)) : 0;
    cards.push({
      id: 'tbr-runway',
      badge: 'Leselager',
      title: `Uleste bøker i hylla holder i rundt ${yearsLeft} år`,
      body: biggestUnreadShelf
        ? `Med rundt ${annualPace} bøker i året tar bare «${biggestUnreadShelf.shelf}» (${biggestUnreadShelf.unread} uleste) omtrent ${shelfMonths} måneder.`
        : `${ownedUnread.length} uleste bøker står klare ${scopeNoun}.`,
      metric: `${yearsLeft} år`,
      metricLabel: 'i eget tempo',
      recommendations: biggestUnreadShelf ? pickDiverseBooks(biggestUnreadShelf.unreadBooks.filter(isSuggestionEligible), usedNrs, 4, `${weekSeed}-tbr`) : [],
    });
  }

  // 10. Partner favorites ("Anbefalt hjemmefra")
  const partnerReadUnread = ownedUnread.filter((b) => b.partner && b.partner.isRead);
  if (partnerReadUnread.length >= 3) {
    const partnerKey = partnerReadUnread[0].partnerProfile;
    const partnerName = PROFILES[partnerKey]?.shortName || 'Samboeren';
    const highRated = partnerReadUnread.filter((b) => b.partner.rating !== null && b.partner.rating >= 4);
    const pool = highRated.length >= 3 ? highRated : partnerReadUnread;
    const sorted = [...pool].sort((a, b) => (b.partner.rating || 0) - (a.partner.rating || 0));
    const recs = pickDiverseBooks(sorted, usedNrs, 4, `${weekSeed}-partner-${partnerKey}`);
    if (recs.length) {
      cards.push({
        id: 'partner-favorites',
        badge: `Lest av ${partnerName}`,
        title: `${partnerName} har lest ${partnerReadUnread.length} bøker i hylla som du har til gode`,
        body: highRated.length >= 3
          ? `${highRated.length} av dem fikk 4–5 ★ fra ${partnerName}.`
          : `Her er noen av bøkene ${partnerName} allerede har lest.`,
        metric: `${highRated.length || partnerReadUnread.length}`,
        metricLabel: highRated.length ? `${partnerName} 4–5★` : `${partnerName} lest`,
        recommendations: recs,
      });
    }
  }

  return cards;
}

export function computeHouseholdComparison(books) {
  const owned = filterByScope(books, 'owned_physical');
  const allWithHistory = filterByScope(books, 'all');
  let moumiReadOwned = 0;
  let boubiReadOwned = 0;
  let eitherReadOwned = 0;
  let bothReadOwned = 0;

  for (const b of owned) {
    const m = Boolean(b.readers?.moumi?.isRead);
    const bb = Boolean(b.readers?.boubi?.isRead);
    if (m) moumiReadOwned++;
    if (bb) boubiReadOwned++;
    if (m || bb) eitherReadOwned++;
    if (m && bb) bothReadOwned++;
  }

  const sharedReads = [];
  for (const b of allWithHistory) {
    const m = b.readers?.moumi;
    const bb = b.readers?.boubi;
    if (m?.isRead && bb?.isRead) {
      const mRat = m.rating;
      const bRat = bb.rating;
      const diff = mRat !== null && bRat !== null ? Math.abs(mRat - bRat) : null;
      const avgRating = mRat !== null && bRat !== null ? (mRat + bRat) / 2 : (mRat ?? bRat ?? null);
      sharedReads.push({ book: b, moumiRating: mRat, boubiRating: bRat, diff, avgRating });
    }
  }

  return {
    ownedTotal: owned.length,
    moumiReadOwned,
    boubiReadOwned,
    eitherReadOwned,
    bothReadOwned,
    untouchedByBothOwned: owned.length - eitherReadOwned,
    sharedReads,
  };
}

/**
 * Top authors by owned books (read vs. unread) for Insights (P2 #3).
 */
export function getTopAuthorsStats(allBooks, scope = 'owned_physical', limit = 10) {
  const scoped = filterByScope(allBooks, scope);
  const map = new Map();
  for (const b of scoped) {
    if (!isRealAuthor(b.authorSorted)) continue;
    if (!map.has(b.authorSorted)) map.set(b.authorSorted, { author: b.authorSorted, total: 0, read: 0, unread: 0 });
    const e = map.get(b.authorSorted);
    e.total++;
    if (b.isRead) e.read++;
    else e.unread++;
  }
  return [...map.values()]
    .filter((a) => a.total >= 2)
    .sort((a, b) => (b.total - a.total) || (b.unread - a.unread))
    .slice(0, limit);
}

/**
 * Computes annual goal, own-shelf %, 17-shelf map, and non-self-invalidating 3×3 Hylle-bingo.
 */
export function computeExpedition(allBooks, annualGoal = 35, todayISO = getTodayOsloISO()) {
  const currentYear = Number(todayISO.slice(0, 4));
  const physicalOwned = filterByScope(allBooks, 'owned_physical');
  const activeAll = filterByScope(allBooks, 'all');

  const isHousehold = allBooks.some((b) => b.activeProfile === 'household');
  const readerReadInYear = (r, yr) => {
    if (!r || !r.isRead) return false;
    if (r.readEvents && r.readEvents.length) {
      return r.readEvents.some((ev) => ev.endDate && ev.endDate.startsWith(String(yr)));
    }
    return Boolean(r.dateRead && r.dateRead.startsWith(String(yr)));
  };

  const hasReadInYear = (b, yr) => {
    if (!b.isRead) return false;
    if (b.readEvents && b.readEvents.length) {
      return b.readEvents.some((ev) => ev.endDate && ev.endDate.startsWith(String(yr)));
    }
    return Boolean(b.dateRead && b.dateRead.startsWith(String(yr)));
  };

  const readThisYear = activeAll.filter((b) => hasReadInYear(b, currentYear));
  const readThisYearOwnShelf = readThisYear.filter(
    (b) => ['egen', 'utlånt'].includes((b.ownerStatus || '').toLowerCase()) && b.isPhysicalFormat
  );
  const readThisYearCount = isHousehold
    ? activeAll.reduce((sum, b) => sum + (readerReadInYear(b.readers?.moumi, currentYear) ? 1 : 0) + (readerReadInYear(b.readers?.boubi, currentYear) ? 1 : 0), 0)
    : readThisYear.length;
  const readThisYearOwnShelfCount = isHousehold
    ? activeAll
        .filter((b) => ['egen', 'utlånt'].includes((b.ownerStatus || '').toLowerCase()) && b.isPhysicalFormat)
        .reduce((sum, b) => sum + (readerReadInYear(b.readers?.moumi, currentYear) ? 1 : 0) + (readerReadInYear(b.readers?.boubi, currentYear) ? 1 : 0), 0)
    : readThisYearOwnShelf.length;
  const ownShelfPct = readThisYearCount
    ? Math.round((readThisYearOwnShelfCount * 100) / readThisYearCount)
    : 0;

  const shelfMap = getShelfStats(physicalOwned);
  const untouchedShelvesCount = shelfMap.filter((s) => s.read === 0).length;

  // Compute earliest read year per shelf & per country (for stable non-self-invalidating bingo squares)
  const earliestShelfRead = new Map();
  const earliestCountryRead = new Map();
  const fiveStarAuthorsBefore = new Map(); // authorSorted -> Set<nr>

  for (const b of activeAll) {
    if (!b.isRead) continue;
    if ((b.rating === 5 || b.hasAnyFiveStar) && isRealAuthor(b.authorSorted)) {
      if (!fiveStarAuthorsBefore.has(b.authorSorted)) fiveStarAuthorsBefore.set(b.authorSorted, new Set());
      fiveStarAuthorsBefore.get(b.authorSorted).add(b.nr);
    }
  }

  for (const b of physicalOwned) {
    if (!b.isRead) continue;
    const yr = b.readEvents?.length
      ? Number(b.readEvents[0].endDate.slice(0, 4))
      : (b.dateRead ? Number(b.dateRead.slice(0, 4)) : 0);
    const shelf = b.shelf || 'Uten hylle';
    if (!earliestShelfRead.has(shelf) || yr < earliestShelfRead.get(shelf)) {
      earliestShelfRead.set(shelf, yr);
    }
    if (b.country && b.country !== 'Ukjent') {
      if (!earliestCountryRead.has(b.country) || yr < earliestCountryRead.get(b.country)) {
        earliestCountryRead.set(b.country, yr);
      }
    }
  }

  const unreadOwned = physicalOwned.filter((b) => !b.isRead && b.ownerStatus.toLowerCase() !== 'utlånt');

  // Square 1: Urørt hylle — shelf whose FIRST-EVER read book was finished in currentYear
  // Falls back to "Minst utforskede hylle" when no untouched shelves remain.
  let sq1Title = 'Urørt hylle';
  let sq1Desc = 'Les første bok fra en hylle uten leste bøker';
  let sq1Match = readThisYearOwnShelf.find((b) => earliestShelfRead.get(b.shelf || 'Uten hylle') === currentYear);
  let sq1Candidates = unreadOwned.filter((b) => !earliestShelfRead.has(b.shelf || 'Uten hylle'));
  if (!sq1Match && sq1Candidates.length === 0) {
    const wasReadBeforeYear = (b) => {
      if (!b.isRead) return false;
      if (!hasReadInYear(b, currentYear)) return true;
      if (b.readEvents && b.readEvents.some((ev) => ev.endDate && Number(ev.endDate.slice(0, 4)) < currentYear)) return true;
      return Boolean(b.dateRead && Number(b.dateRead.slice(0, 4)) < currentYear);
    };
    const shelfAgg = new Map();
    for (const b of physicalOwned) {
      const sh = b.shelf || 'Uten hylle';
      if (!shelfAgg.has(sh)) shelfAgg.set(sh, { shelf: sh, total: 0, priorRead: 0, hasEligibleTarget: 0 });
      const entry = shelfAgg.get(sh);
      entry.total++;
      if (wasReadBeforeYear(b)) entry.priorRead++;
      if (unreadOwned.some((u) => u.nr === b.nr) || (readThisYearOwnShelf.some((r) => r.nr === b.nr) && !wasReadBeforeYear(b))) {
        entry.hasEligibleTarget++;
      }
    }
    const eligibleShelves = [...shelfAgg.values()].filter((s) => s.hasEligibleTarget > 0);
    eligibleShelves.sort((a, b) =>
      (a.priorRead / a.total) - (b.priorRead / b.total) ||
      (b.total - b.priorRead) - (a.total - a.priorRead) ||
      a.shelf.localeCompare(b.shelf, 'nb')
    );
    const leastShelf = eligibleShelves[0];
    if (leastShelf) {
      sq1Title = 'Minst utforskede hylle';
      sq1Desc = `Les en bok fra «${leastShelf.shelf}» (${leastShelf.priorRead}/${leastShelf.total} lest før ${currentYear})`;
      sq1Match = readThisYearOwnShelf.find((b) => (b.shelf || 'Uten hylle') === leastShelf.shelf && !wasReadBeforeYear(b)) || null;
      sq1Candidates = unreadOwned.filter((b) => (b.shelf || 'Uten hylle') === leastShelf.shelf);
    }
  }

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
    { id: 'untouched-shelf', title: sq1Title, description: sq1Desc, done: Boolean(sq1Match), matchedReadBook: sq1Match || null, candidateBooks: sq1Candidates },
    { id: 'female-voice', title: 'Kvinnelig forfatter', description: 'Les en bok av en kvinnelig forfatter', done: Boolean(sq2Match), matchedReadBook: sq2Match || null, candidateBooks: sq2Candidates },
    { id: 'translated', title: 'Oversatt', description: 'Les en bok oversatt fra et annet språk', done: Boolean(sq3Match), matchedReadBook: sq3Match || null, candidateBooks: sq3Candidates },
    { id: 'five-star-return', title: 'Mer fra en favoritt', description: 'Les en ny bok av en forfatter du har gitt 5 ★', done: Boolean(sq4Match), matchedReadBook: sq4Match || null, candidateBooks: sq4Candidates },
    { id: 'short-book', title: 'Under 200 sider', description: 'Les en bok på under 200 sider', done: Boolean(sq5Match), matchedReadBook: sq5Match || null, candidateBooks: sq5Candidates },
    { id: 'time-capsule', title: 'Utgitt før 1960', description: 'Les en bok utgitt før 1960', done: Boolean(sq6Match), matchedReadBook: sq6Match || null, candidateBooks: sq6Candidates },
    { id: 'non-english-ed', title: 'Ikke på engelsk', description: 'Les en bok på norsk, italiensk eller et annet ikke-engelsk språk', done: Boolean(sq7Match), matchedReadBook: sq7Match || null, candidateBooks: sq7Candidates },
    { id: 'nonfiction-phil', title: 'Sakprosa eller filosofi', description: 'Les en bok innen sakprosa eller filosofi', done: Boolean(sq8Match), matchedReadBook: sq8Match || null, candidateBooks: sq8Candidates },
    { id: 'new-country', title: 'Nytt land', description: 'Les din første bok fra et nytt land', done: Boolean(sq9Match), matchedReadBook: sq9Match || null, candidateBooks: sq9Candidates },
  ];

  const completedBingoCount = bingo.filter((c) => c.done).length;
  const totalPhysicalRead = physicalOwned.filter((b) => b.isRead).length;

  return {
    currentYear,
    annualGoal: Math.max(1, Number(annualGoal) || 35),
    readThisYearCount,
    readThisYearOwnShelfCount,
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

  let pool = owned.filter((b) => isSuggestionEligible(b) && !b.onReadingTable);

  if (filters.maxPages) {
    pool = pool.filter((b) => (b.pages && b.pages <= filters.maxPages) || (filters.includeUnknownPages && !b.pages));
  }
  if (filters.gender) pool = pool.filter((b) => b.gender === filters.gender);
  if (filters.translatedOnly) pool = pool.filter(isTranslated);
  if (filters.untouchedShelfOnly) pool = pool.filter((b) => untouchedSet.has(b.shelf));
  if (filters.mood) {
    const mLow = filters.mood.toLowerCase();
    const mappedMood = MOOD_TO_VIBE[mLow];
    pool = pool.filter((b) =>
      b.moods.includes(mLow) ||
      Boolean(mappedMood && profileBookVibe(b).moods.includes(mappedMood))
    );
  }
  if (filters.tempo) {
    const tLow = filters.tempo.toLowerCase();
    const mappedTempo = TEMPO_TO_VIBE[tLow];
    pool = pool.filter((b) =>
      b.tempo === tLow ||
      Boolean(mappedTempo && profileBookVibe(b).tempo === mappedTempo)
    );
  }
  if (filters.genre) pool = pool.filter((b) => b.genre.toLowerCase() === filters.genre.toLowerCase());
  if (filters.partnerFavOnly) {
    pool = pool.filter((b) => b.partner?.isRead && (b.partner.rating === null || b.partner.rating >= 4));
  }
  if (filters.excludeNrs instanceof Set) pool = pool.filter((b) => !filters.excludeNrs.has(b.nr));

  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return { totalMatches: pool.length, picks: copy.slice(0, count) };
}

/**
 * Detects whether columns W:AD have been misaligned relative to A:V by a partial-column sort in Google Sheets.
 */
export function detectColumnMisalignment(books) {
  let sameLangChecked = 0;
  let zeroWordOverlap = 0;
  for (const b of books) {
    const ol = (b.originalLanguage || '').trim().toLowerCase();
    const el = (b.editionLanguage || '').trim().toLowerCase();
    if (!ol || !el || ol === 'ukjent' || ol !== el) continue;
    const ot = (b.originalTitle || '').trim().toLowerCase();
    const et = (b.editionTitle || '').trim().toLowerCase();
    if (!ot || !et || ot === 'ukjent') continue;
    sameLangChecked++;
    if (ot === et) continue;
    const w1 = new Set(ot.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3));
    const w2 = new Set(et.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3));
    if (w1.size && w2.size && ![...w1].some((w) => w2.has(w))) {
      zeroWordOverlap++;
    }
  }
  return sameLangChecked >= 20 && zeroWordOverlap / sameLangChecked > 0.15;
}

/**
 * Collects rows needing cleanup in Oppryddingskø.
 */
export function getCleanupItems(books) {
  const dupSet = findDuplicateNumbers(books);
  const items = [];
  for (const b of books) {
    const lowOwner = (b.ownerStatus || '').toLowerCase();
    if (lowOwner === 'returnert / fjernet' || lowOwner === 'gitt bort') continue;
    const lowTitle = (b.editionTitle || b.originalTitle || '').toLowerCase();
    const lowAuthor = (b.author || '').toLowerCase();
    const reasons = [];
    if (dupSet.has(b.nr)) reasons.push('duplicate-nr');
    if (lowOwner === 'bibliotekeksemplar (sjekk)') reasons.push('library-check');
    if (!lowOwner || !isValidOwnerStatus(b.ownerStatus)) reasons.push('owner-status');
    if (b.isbn && !b.isbnValid) reasons.push('invalid-isbn');
    if (
      b.isbn &&
      b.isbnValid &&
      /^(9780|9781|[01]\d{8}[\dX]$)/.test(b.isbn) &&
      b.editionLanguage &&
      !/engelsk|ukjent/i.test(b.editionLanguage)
    ) {
      reasons.push('isbn-lang-mismatch');
    }
    if (!lowTitle || lowTitle === 'ukjent' || lowTitle.startsWith('[') || lowAuthor === 'ukjent' || b.authorSorted === '[Ukjent – sjekk hylle]') {
      reasons.push('incomplete');
    }
    if (reasons.length) {
      items.push({ book: b, reasons });
    }
  }
  return items;
}

/**
 * Groups completed reads by calendar year (newest first, undated last) for the collapsible yearly reading log.
 */
export function groupReadingLogByYear(books, scope = 'owned_physical') {
  const scoped = filterByScope(books, scope);
  const isHousehold = books.some((b) => b.activeProfile === 'household');
  const map = new Map();
  let totalEntries = 0;

  const pushEntry = (entry) => {
    const key = entry.year || '__undated__';
    if (!map.has(key)) map.set(key, { year: entry.year, label: entry.year || 'Uten dato', items: [] });
    map.get(key).items.push(entry);
    totalEntries++;
  };

  const pushReaderEntries = (b, rState, readerKey) => {
    if (!rState || !rState.isRead) return;
    const evs = rState.readEvents && rState.readEvents.length
      ? rState.readEvents
      : (rState.dateRead ? [{ endDate: rState.dateRead, precision: rState.dateReadPrecision }] : []);
    if (evs.length) {
      for (const ev of evs) {
        if (!ev.endDate) continue;
        pushEntry({
          book: b,
          nr: b.nr,
          endDate: ev.endDate,
          precision: ev.precision || null,
          year: ev.endDate.slice(0, 4),
          rating: rState.rating,
          readerKey,
        });
      }
    } else {
      pushEntry({
        book: b,
        nr: b.nr,
        endDate: '',
        precision: null,
        year: null,
        rating: rState.rating,
        readerKey,
      });
    }
  };

  for (const b of scoped) {
    if (isHousehold) {
      pushReaderEntries(b, b.readers?.moumi, 'moumi');
      pushReaderEntries(b, b.readers?.boubi, 'boubi');
    } else {
      pushReaderEntries(b, b, null);
    }
  }

  const groups = [...map.values()].sort((a, b) => {
    if (a.year === null) return 1;
    if (b.year === null) return -1;
    return Number(b.year) - Number(a.year);
  });
  for (const g of groups) {
    g.items.sort((a, b) =>
      (b.endDate || '').localeCompare(a.endDate || '') ||
      String(a.book.editionTitle || a.book.originalTitle || '').localeCompare(
        String(b.book.editionTitle || b.book.originalTitle || ''),
        'nb'
      )
    );
  }
  return { totalEntries, groups };
}
