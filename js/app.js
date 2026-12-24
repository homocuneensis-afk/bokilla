/**
 * Bokilla – Main Application Controller
 * Connects Store (Google Sheets sync), normalize, covers, insights, charts, and lookup.
 */

import {
  getTodayOsloISO,
  getDisplayTitle,
  extractFacets,
  matchesSearch,
  parseTagsAndMood,
  formatTagsAndMood,
  PRESET_MOODS,
  PRESET_TEMPOS,
  bookToRawRow,
} from './normalize.js';
import { createCoverElement } from './covers.js';
import { Store, isValidAppsScriptUrl, encodeConnectHash } from './sync.js';
import {
  filterByScope,
  computeInsights,
  computeExpedition,
  pickTonightBooks,
  getCleanupItems,
} from './insights.js';
import { renderInsightsVisuals } from './charts.js';
import {
  searchBooksOnline,
  lookupAuthorWikidata,
  findDuplicates,
  startBarcodeScanner,
} from './lookup.js';

const VIEW_TITLES = {
  salon: 'Salongen',
  insights: 'Innsikt & Ekspedisjon',
  library: 'Biblioteket',
  register: 'Registrer & Rydd',
};

const state = {
  view: 'salon',
  libMode: 'gallery',
  libTab: 'all',
  regTab: 'add',
  search: '',
  filters: { shelf: '', genre: '', language: '', country: '', gender: '', year: '', decade: null, origLang: '', mood: '', tempo: '' },
  sort: 'nr-asc',
  tonightFilters: new Set(),
  tonightSeed: null,
  stopScanner: null,
  activeBookNr: null,
};

const store = new Store({
  onEvent: ({ type, message }) => showToast(message, type),
});

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatStars(rating) {
  if (rating === null || rating === undefined) return '';
  return `${Number(rating).toFixed(rating % 1 === 0 ? 0 : rating * 2 % 1 === 0 ? 1 : 2)} ★`;
}

function showToast(message, type = 'info') {
  const stack = document.getElementById('toast-stack');
  if (!stack || !message) return;
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, type === 'error' ? 5200 : 3400);
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  const ico = next === 'dark' ? '☀' : '☾';
  for (const id of ['btn-theme', 'btn-theme-mobile']) {
    const el = document.getElementById(id);
    if (el) el.textContent = ico;
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', next === 'dark' ? '#141917' : '#186B52');
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('is-active', v.id === `view-${view}`));
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
  const titleEl = document.getElementById('topbar-title');
  if (titleEl) titleEl.textContent = VIEW_TITLES[view] || 'Bokilla';
  if (view !== 'register' && state.stopScanner) {
    state.stopScanner();
    state.stopScanner = null;
    document.getElementById('scanner-box').hidden = true;
  }
  renderActiveView();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function updateSyncUI() {
  const dot = document.getElementById('sync-dot');
  const lbl = document.getElementById('sync-label');
  const onboarding = document.getElementById('onboarding-card');
  const previewBanner = document.getElementById('preview-banner');
  const offlineBanner = document.getElementById('offline-banner');

  const status = store.syncStatus;
  if (dot) dot.className = `sync-dot is-${status}`;
  const labels = {
    synced: store.lastSyncAt ? `Synkronisert · ${store.lastSyncAt.slice(11, 16) || 'nå'}` : 'Synkronisert',
    syncing: 'Synkroniserer…',
    preview: 'Forhåndsvisning (lokal)',
    unconfigured: 'Ikke tilkoblet',
    offline: 'Offline (kun lesing)',
    error: 'Synk-feil',
  };
  if (lbl) lbl.textContent = labels[status] || status;
  if (onboarding) onboarding.hidden = status !== 'unconfigured';
  if (previewBanner) previewBanner.hidden = status !== 'preview';
  if (offlineBanner) offlineBanner.hidden = status !== 'offline' && navigator.onLine !== false;
}

function populateDynamicFacets() {
  const facets = extractFacets(store.books);
  const fillSelect = (id, values, defaultLbl, cur) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = `<option value="">${defaultLbl}</option>` +
      values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    sel.value = cur || '';
  };
  fillSelect('filter-shelf', facets.shelves, 'Alle hyller', state.filters.shelf);
  fillSelect('filter-genre', facets.genres, 'Alle sjangre', state.filters.genre);
  fillSelect('filter-language', facets.editionLanguages, 'Alle utgavespråk', state.filters.language);
  fillSelect('filter-country', facets.countries, 'Alle land', state.filters.country);
  fillSelect('filter-gender', facets.genders, 'Alle kjønn', state.filters.gender);

  const fillDatalist = (id, values) => {
    const dl = document.getElementById(id);
    if (dl) dl.innerHTML = values.map((v) => `<option value="${esc(v)}"></option>`).join('');
  };
  fillDatalist('shelf-datalist', facets.shelves);
  fillDatalist('genre-datalist', facets.genres);
  fillDatalist('lang-datalist', [...new Set([...facets.editionLanguages, ...facets.originalLanguages])]);
  fillDatalist('country-datalist', facets.countries);

  const cleanupCount = getCleanupItems(store.books).length;
  const badge = document.getElementById('cleanup-badge');
  const tabCount = document.getElementById('cleanup-count-tab');
  if (badge) {
    badge.textContent = String(cleanupCount);
    badge.hidden = cleanupCount === 0;
  }
  if (tabCount) tabCount.textContent = String(cleanupCount);
}

function renderAll() {
  updateSyncUI();
  populateDynamicFacets();
  renderActiveView();
  if (state.activeBookNr !== null) {
    const b = store.books.find((x) => x.nr === state.activeBookNr);
    if (b) renderDrawer(b);
  }
}

function renderActiveView() {
  if (state.view === 'salon') renderSalon();
  else if (state.view === 'insights') renderInsightsView();
  else if (state.view === 'library') renderLibrary();
  else if (state.view === 'register') renderRegisterView();
}

/* =====================================================================
   VIEW 1: SALONGEN (HOME)
   ===================================================================== */
function renderSalon() {
  const books = store.books;
  const exp = computeExpedition(books, store.config.annualGoal);
  const summary = document.getElementById('salon-summary');
  if (summary) {
    summary.textContent = `${exp.totalPhysicalRead} av ${exp.totalPhysicalOwned} egne fysiske bøker er lest — ${exp.untouchedShelvesCount} hyller venter fortsatt på sin første leser.`;
  }

  const kpis = document.getElementById('hero-kpis');
  if (kpis) {
    kpis.innerHTML = `
      <div class="kpi-card"><div class="kpi-card__val">${exp.readThisYearCount}/${exp.annualGoal}</div><div class="kpi-card__lbl">Lest i ${exp.currentYear}</div></div>
      <div class="kpi-card"><div class="kpi-card__val">${exp.ownShelfPct}%</div><div class="kpi-card__lbl">Fra egne hyller</div></div>
      <div class="kpi-card"><div class="kpi-card__val">${exp.completedBingoCount}/9</div><div class="kpi-card__lbl">Hylle-bingo</div></div>
      <div class="kpi-card"><div class="kpi-card__val">${exp.totalPhysicalUnread}</div><div class="kpi-card__lbl">Uleste i hylla</div></div>
    `;
  }

  // Reading Now (minimalist — NO page-number progress bar!)
  const readingNow = books.filter((b) => (b.readStatus || '').toLowerCase() === 'leser nå' && !b.isRead);
  const rnMeta = document.getElementById('reading-now-meta');
  if (rnMeta) rnMeta.textContent = readingNow.length ? `${readingNow.length} aktiv${readingNow.length > 1 ? 'e' : ''}` : 'Ingen aktive akkurat nå';
  const rnList = document.getElementById('reading-now-list');
  if (rnList) {
    rnList.innerHTML = '';
    if (!readingNow.length) {
      rnList.innerHTML = `<div class="panel-card"><p class="muted">Du holder ikke på med noen bok akkurat nå. Start en bok fra <strong>Lesebordet</strong> eller <strong>Oppdagelser</strong> nedenfor.</p></div>`;
    } else {
      for (const b of readingNow) {
        const card = document.createElement('article');
        card.className = 'reading-now-card';
        card.appendChild(createCoverElement(b, { size: 'sm' }));
        const body = document.createElement('div');
        body.className = 'reading-now-card__body';
        body.innerHTML = `
          <div class="reading-now-card__title">${esc(getDisplayTitle(b))}</div>
          <div class="muted">${esc(b.author || b.authorSorted)}${b.dateStarted ? ` · Startet ${esc(b.dateStarted)}` : ''}</div>
          <div class="reading-now-card__actions">
            <button type="button" class="btn btn--primary btn--sm" data-action="finish">Ferdiglest ✓</button>
            <button type="button" class="btn btn--ghost btn--sm" data-action="pause">Sett på pause</button>
          </div>
        `;
        body.querySelector('.reading-now-card__title').addEventListener('click', () => openDrawer(b.nr));
        body.querySelector('[data-action="finish"]').addEventListener('click', () => openFinishModal(b));
        body.querySelector('[data-action="pause"]').addEventListener('click', () => {
          store.patchBook(b.nr, { readStatus: 'På pause' }, b.originalTitle || b.editionTitle);
        });
        card.appendChild(body);
        rnList.appendChild(card);
      }
    }
  }

  // Lesebordet
  const onTable = books.filter((b) => b.onReadingTable && !b.isRead && (b.readStatus || '').toLowerCase() !== 'leser nå');
  const tableEl = document.getElementById('reading-table-list');
  if (tableEl) {
    tableEl.innerHTML = '';
    if (!onTable.length) {
      tableEl.innerHTML = `<p class="muted">Lesebordet er tomt — trykk <strong>+ Bord</strong> på en av anbefalingene nedenfor for å legge fram neste bok.</p>`;
    } else {
      for (const b of onTable) {
        const card = createBookCard(b, {
          extraButton: {
            label: 'Start lesing',
            onClick: () => startReading(b),
          },
        });
        tableEl.appendChild(card);
      }
    }
  }

  // Oppdagelser (Insight -> 3–4 concrete unread shelf picks)
  const insights = computeInsights(books, store.config.scope);
  const ic = document.getElementById('insights-cards');
  if (ic) {
    ic.innerHTML = '';
    for (const card of insights) {
      const el = document.createElement('article');
      el.className = 'insight-card';
      el.innerHTML = `
        <div class="insight-card__top">
          <span class="insight-card__badge">${esc(card.badge)}</span>
          <div class="insight-card__metric"><strong>${esc(card.metric)}</strong><span>${esc(card.metricLabel)}</span></div>
        </div>
        <h4>${esc(card.title)}</h4>
        <p>${esc(card.body)}</p>
        <div class="insight-recs"></div>
      `;
      const recsWrap = el.querySelector('.insight-recs');
      for (const r of card.recommendations) {
        const row = document.createElement('div');
        row.className = 'mini-rec';
        row.appendChild(createCoverElement(r, { size: 'xs' }));
        const info = document.createElement('div');
        info.className = 'mini-rec__info';
        info.innerHTML = `
          <div class="mini-rec__title">${esc(getDisplayTitle(r))}</div>
          <div class="mini-rec__sub">${esc(r.author || r.authorSorted)} · ${esc(r.shelf || 'Uten hylle')}${r.pages ? ` · ${r.pages} s` : ''}</div>
        `;
        info.addEventListener('click', () => openDrawer(r.nr));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn btn--sm ${r.onReadingTable ? 'btn--ghost' : 'btn--secondary'}`;
        btn.textContent = r.onReadingTable ? 'På bordet' : '+ Bord';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleReadingTable(r);
        });
        row.appendChild(info);
        row.appendChild(btn);
        recsWrap.appendChild(row);
      }
      ic.appendChild(el);
    }
  }

  renderTonightPicks();
}

function renderTonightPicks() {
  const filters = {};
  if (state.tonightFilters.has('short')) filters.maxPages = 220;
  if (state.tonightFilters.has('female')) filters.gender = 'Kvinne';
  if (state.tonightFilters.has('translated')) filters.translatedOnly = true;
  if (state.tonightFilters.has('untouched')) filters.untouchedShelfOnly = true;
  if (state.tonightFilters.has('dark')) filters.mood = 'dark';
  if (state.tonightFilters.has('slow')) filters.tempo = 'slow';

  const { totalMatches, picks } = pickTonightBooks(store.books, filters, 3);
  const countEl = document.getElementById('tonight-count');
  if (countEl) countEl.textContent = `${totalMatches} uleste bøker på hyllene dine matcher valgte filtre.`;
  const wrap = document.getElementById('tonight-picks');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (!picks.length) {
    wrap.innerHTML = '<p class="muted">Ingen treff med denne kombinasjonen — prøv å fjerne et filter.</p>';
    return;
  }
  for (const b of picks) {
    const el = document.createElement('article');
    el.className = 'pick-card';
    el.appendChild(createCoverElement(b, { size: 'sm' }));
    const body = document.createElement('div');
    body.className = 'pick-card__body';
    body.innerHTML = `
      <div class="pick-card__title">${esc(getDisplayTitle(b))}</div>
      <div class="muted" style="font-size:0.78rem">${esc(b.author || b.authorSorted)}</div>
      <div class="muted" style="font-size:0.74rem">${esc(b.shelf || '')}${b.pages ? ` · ${b.pages} s` : ''}</div>
      <div style="margin-top:auto;display:flex;gap:6px;padding-top:6px">
        <button type="button" class="btn btn--primary btn--sm" data-a="start">Start</button>
        <button type="button" class="btn btn--ghost btn--sm" data-a="table">+ Bord</button>
      </div>
    `;
    body.querySelector('.pick-card__title').addEventListener('click', () => openDrawer(b.nr));
    body.querySelector('[data-a="start"]').addEventListener('click', () => startReading(b));
    body.querySelector('[data-a="table"]').addEventListener('click', () => toggleReadingTable(b));
    el.appendChild(body);
    wrap.appendChild(el);
  }
}

/* =====================================================================
   VIEW 2: INNSIKT & EKSPEDISJON
   ===================================================================== */
function renderInsightsView() {
  const scope = store.config.scope;
  document.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('is-active', b.dataset.scope === scope));

  const exp = computeExpedition(store.books, store.config.annualGoal);
  const goalPct = Math.min(100, Math.round((exp.readThisYearCount * 100) / exp.annualGoal));
  const ownedPct = exp.totalPhysicalOwned ? Math.round((exp.totalPhysicalRead * 100) / exp.totalPhysicalOwned) : 0;

  const banner = document.getElementById('goal-banner');
  if (banner) {
    banner.innerHTML = `
      <div>
        <div class="goal-stat__val">${exp.readThisYearCount} / ${exp.annualGoal}</div>
        <div class="goal-stat__lbl">Årsmål ${exp.currentYear} (${goalPct}%)</div>
        <div class="goal-bar"><span style="width:${goalPct}%"></span></div>
      </div>
      <div>
        <div class="goal-stat__val">${exp.ownShelfPct}%</div>
        <div class="goal-stat__lbl">Lest fra egne fysiske hyller i ${exp.currentYear}</div>
        <div class="goal-bar"><span style="width:${exp.ownShelfPct}%"></span></div>
      </div>
      <div>
        <div class="goal-stat__val">${exp.totalPhysicalRead} / ${exp.totalPhysicalOwned}</div>
        <div class="goal-stat__lbl">Totalt utforsket i hyllene (${ownedPct}%)</div>
        <div class="goal-bar"><span style="width:${ownedPct}%"></span></div>
      </div>
      <div style="text-align:right">
        <button id="btn-edit-goal" class="btn btn--ghost" style="color:#fff;border-color:rgba(255,255,255,0.4)" type="button">Juster årsmål</button>
      </div>
    `;
    banner.querySelector('#btn-edit-goal').addEventListener('click', openSettingsModal);
  }

  document.getElementById('bingo-year').textContent = String(exp.currentYear);
  document.getElementById('bingo-score').textContent = `${exp.completedBingoCount} / 9`;
  document.getElementById('shelf-map-meta').textContent = `${exp.untouchedShelvesCount} urørte av ${exp.shelfMap.length} hyller`;

  const bingoGrid = document.getElementById('bingo-grid');
  if (bingoGrid) {
    bingoGrid.innerHTML = '';
    for (const sq of exp.bingo) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bingo-cell ${sq.done ? 'is-done' : ''}`;
      btn.innerHTML = `
        <div class="bingo-cell__top"><span>${esc(sq.title)}</span><span>${sq.done ? '✓' : '○'}</span></div>
        <div class="bingo-cell__desc">${esc(sq.description)}</div>
        <div class="bingo-cell__foot">${sq.done ? esc(getDisplayTitle(sq.matchedReadBook)) : `${sq.candidateBooks.length} uleste passer`}</div>
      `;
      btn.addEventListener('click', () => openBingoModal(sq));
      bingoGrid.appendChild(btn);
    }
  }

  renderInsightsVisuals(store.books, scope, {
    onFilterYear: (yr) => jumpToLibrary({ tab: 'read', search: yr }),
    onFilterGender: (g) => jumpToLibrary({ gender: g }),
    onFilterDecade: (dec) => {
      state.filters.decade = dec;
      jumpToLibrary({ tab: 'all' }, true);
    },
    onOpenBook: (nr) => openDrawer(nr),
    onFilterCountry: (c) => jumpToLibrary({ country: c }),
    onFilterLanguagePair: (ol, el) => jumpToLibrary({ origLang: ol, language: el }),
    onFilterMoodTempo: (m, t) => jumpToLibrary({ mood: m, tempo: t }),
    onFilterShelf: (shelf) => jumpToLibrary({ shelf, tab: 'owned' }),
  });
}

function jumpToLibrary(opts = {}, keepDecade = false) {
  state.filters = {
    shelf: opts.shelf || '',
    genre: opts.genre || '',
    language: opts.language || '',
    country: opts.country || '',
    gender: opts.gender || '',
    year: opts.year || '',
    decade: keepDecade ? state.filters.decade : null,
    origLang: opts.origLang || '',
    mood: opts.mood || '',
    tempo: opts.tempo || '',
  };
  if (opts.tab) state.libTab = opts.tab;
  if (typeof opts.search === 'string') {
    state.search = opts.search;
    document.getElementById('global-search').value = opts.search;
  }
  populateDynamicFacets();
  switchView('library');
}

/* =====================================================================
   VIEW 3: BIBLIOTEKET
   ===================================================================== */
function getFilteredLibraryBooks() {
  let list = store.books;
  const tab = state.libTab;
  list = list.filter((b) => {
    const lowOwner = (b.ownerStatus || '').toLowerCase();
    if (lowOwner === 'returnert / fjernet' && tab !== 'all') return false;
    if (tab === 'owned') return (lowOwner === 'egen' || lowOwner === 'utlånt') && b.isPhysicalFormat;
    if (tab === 'table') return b.onReadingTable;
    if (tab === 'unread') return !b.isRead && lowOwner !== 'ønskeliste' && lowOwner !== 'returnert / fjernet';
    if (tab === 'read') return b.isRead;
    if (tab === 'loaned') return lowOwner === 'utlånt';
    if (tab === 'borrowed') return lowOwner === 'lånt / digitalt' || (!b.isPhysicalFormat && lowOwner !== 'ønskeliste');
    if (tab === 'wishlist') return lowOwner === 'ønskeliste';
    return true;
  });

  if (state.filters.shelf) list = list.filter((b) => b.shelf === state.filters.shelf);
  if (state.filters.genre) list = list.filter((b) => b.genre === state.filters.genre);
  if (state.filters.language) list = list.filter((b) => b.editionLanguage === state.filters.language);
  if (state.filters.country) list = list.filter((b) => b.country === state.filters.country);
  if (state.filters.gender) list = list.filter((b) => b.gender === state.filters.gender);
  if (state.filters.origLang) list = list.filter((b) => b.originalLanguage === state.filters.origLang);
  if (state.filters.mood) list = list.filter((b) => b.moods.includes(state.filters.mood));
  if (state.filters.tempo) list = list.filter((b) => b.tempo === state.filters.tempo);
  if (state.filters.decade !== null) {
    const d0 = state.filters.decade;
    list = list.filter((b) => b.year && b.year >= d0 && b.year < d0 + 10);
  }
  if (state.search) list = list.filter((b) => matchesSearch(b, state.search));

  const s = state.sort;
  list = [...list].sort((a, b) => {
    if (s === 'title-asc') return getDisplayTitle(a).localeCompare(getDisplayTitle(b), 'nb');
    if (s === 'author-asc') return (a.authorSorted || a.author).localeCompare(b.authorSorted || b.author, 'nb');
    if (s === 'year-desc') return (b.year || 0) - (a.year || 0);
    if (s === 'dateRead-desc') return (b.dateRead || '').localeCompare(a.dateRead || '');
    if (s === 'rating-desc') return (b.rating || 0) - (a.rating || 0);
    if (s === 'pages-asc') return (a.pages || 99999) - (b.pages || 99999);
    return a.nr - b.nr;
  });

  return list;
}

function createBookCard(book, { extraButton = null } = {}) {
  const card = document.createElement('article');
  card.className = 'book-card';
  card.appendChild(createCoverElement(book, { size: 'md' }));

  const title = document.createElement('div');
  title.className = 'book-card__title';
  title.textContent = getDisplayTitle(book);
  card.appendChild(title);

  const author = document.createElement('div');
  author.className = 'book-card__author';
  author.textContent = book.author || book.authorSorted || 'Ukjent forfatter';
  card.appendChild(author);

  const meta = document.createElement('div');
  meta.className = 'book-card__meta';
  let statusHtml = '';
  if (book.isRead) statusHtml = `<span class="status-tag status-tag--read">Lest${book.rating ? ` ${formatStars(book.rating)}` : ''}</span>`;
  else if ((book.readStatus || '').toLowerCase() === 'leser nå') statusHtml = `<span class="status-tag status-tag--reading">Leser nå</span>`;
  else if ((book.ownerStatus || '').toLowerCase() === 'utlånt') statusHtml = `<span class="status-tag status-tag--loan">Utlånt</span>`;
  else if (book.onReadingTable) statusHtml = `<span class="status-tag status-tag--reading">Bord</span>`;
  else statusHtml = `<span class="status-tag">${esc(book.pages ? `${book.pages} s` : (book.year || 'Ulest'))}</span>`;
  meta.innerHTML = statusHtml + `<span>${esc(book.shelf ? book.shelf.split('(')[0].trim() : '')}</span>`;
  card.appendChild(meta);

  if (extraButton) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--primary btn--sm';
    btn.textContent = extraButton.label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      extraButton.onClick();
    });
    card.appendChild(btn);
  }

  card.addEventListener('click', () => openDrawer(book.nr));
  return card;
}

function renderLibrary() {
  document.querySelectorAll('[data-tab]').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === state.libTab));
  document.querySelectorAll('[data-libmode]').forEach((m) => m.classList.toggle('is-active', m.dataset.libmode === state.libMode));

  const list = getFilteredLibraryBooks();
  const meta = document.getElementById('library-result-meta');
  const activeExtras = [];
  if (state.filters.decade !== null) activeExtras.push(`${state.filters.decade}-årene`);
  if (state.filters.origLang) activeExtras.push(`Original: ${state.filters.origLang}`);
  if (state.filters.mood) activeExtras.push(`Stemning: ${state.filters.mood}`);
  if (state.filters.tempo) activeExtras.push(`Tempo: ${state.filters.tempo}`);
  if (meta) meta.textContent = `Viser ${list.length} av ${store.books.length} bøker${activeExtras.length ? ` · ${activeExtras.join(', ')}` : ''}`;

  const container = document.getElementById('library-container');
  if (!container) return;
  container.innerHTML = '';

  if (!list.length) {
    container.innerHTML = '<div class="panel-card"><p class="muted">Ingen bøker matcher filtrene dine.</p></div>';
    return;
  }

  if (state.libMode === 'gallery') {
    const grid = document.createElement('div');
    grid.className = 'gallery-grid';
    for (const b of list.slice(0, 240)) grid.appendChild(createBookCard(b));
    container.appendChild(grid);
    if (list.length > 240) {
      const more = document.createElement('p');
      more.className = 'muted';
      more.style.marginTop = '12px';
      more.textContent = `Viser første 240 av ${list.length} bøker — bruk søk eller filtre for å snevre inn.`;
      container.appendChild(more);
    }
  } else if (state.libMode === 'shelves') {
    const groups = new Map();
    for (const b of list) {
      const k = b.shelf || 'Uten hylle';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(b);
    }
    for (const [shelf, items] of groups.entries()) {
      const sec = document.createElement('section');
      sec.className = 'shelf-group';
      const readCnt = items.filter((i) => i.isRead).length;
      sec.innerHTML = `<h4 class="shelf-group__title"><span>${esc(shelf)}</span><span class="muted">${readCnt}/${items.length} lest</span></h4>`;
      const grid = document.createElement('div');
      grid.className = 'gallery-grid';
      for (const b of items) grid.appendChild(createBookCard(b));
      sec.appendChild(grid);
      container.appendChild(sec);
    }
  } else {
    const wrap = document.createElement('div');
    wrap.className = 'data-table-wrap';
    wrap.innerHTML = `
      <table class="data-table">
        <thead><tr><th>Nr.</th><th>Tittel</th><th>Forfatter</th><th>Hylle</th><th>År</th><th>Land</th><th>Status</th><th>★</th></tr></thead>
        <tbody>${list.map((b) => `
          <tr data-nr="${b.nr}">
            <td>${b.nr > 0 ? b.nr : 'Ny'}</td>
            <td><strong>${esc(getDisplayTitle(b))}</strong>${b.editionTitle && b.originalTitle && b.editionTitle !== b.originalTitle ? `<br><small class="muted">${esc(b.originalTitle)}</small>` : ''}</td>
            <td>${esc(b.author || b.authorSorted)}</td>
            <td>${esc(b.shelf)}</td>
            <td>${b.year || ''}</td>
            <td>${esc(b.country === 'Ukjent' ? '' : b.country)}</td>
            <td>${b.isRead ? 'Lest' : esc(b.readStatus || 'Ulest')}</td>
            <td>${b.rating ? formatStars(b.rating) : ''}</td>
          </tr>`).join('')}
        </tbody>
      </table>`;
    wrap.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => openDrawer(Number(tr.dataset.nr)));
    });
    container.appendChild(wrap);
  }
}

/* =====================================================================
   VIEW 4: REGISTRER & OPPRYDDINGSKØ
   ===================================================================== */
function renderRegisterView() {
  document.querySelectorAll('[data-regtab]').forEach((b) => b.classList.toggle('is-active', b.dataset.regtab === state.regTab));
  document.getElementById('reg-add-panel').hidden = state.regTab !== 'add';
  document.getElementById('reg-cleanup-panel').hidden = state.regTab !== 'cleanup';
  if (state.regTab === 'cleanup') renderCleanupQueue();
}

function renderCleanupQueue() {
  const wrap = document.getElementById('cleanup-list');
  if (!wrap) return;
  const items = getCleanupItems(store.books);
  if (!items.length) {
    wrap.innerHTML = '<p class="muted">Alt ser rent og pent ut! Ingen bøker i oppryddingskøen.</p>';
    return;
  }

  const reasonLabels = {
    'duplicate-nr': 'Duplisert Nr.',
    'library-check': 'Bibliotekeksemplar (sjekk)',
    'owner-status': 'Ukjent / mangler eierstatus',
    'incomplete': 'Mangler tittel / forfatter',
  };

  wrap.innerHTML = '';
  for (const { book, reasons } of items) {
    const row = document.createElement('div');
    row.className = 'cleanup-row';
    row.innerHTML = `
      <div class="cleanup-row__info">
        <strong>${esc(getDisplayTitle(book))}</strong> <span class="muted">· ${esc(book.author || 'Ukjent')} · Nr. ${book.nr > 0 ? book.nr : '(mangler)'}</span>
        <div class="muted" style="font-size:0.76rem">${esc(book.shelf)} · ${reasons.map((r) => reasonLabels[r]).join(' · ')}</div>
      </div>
      <div class="cleanup-row__actions">
        ${reasons.includes('library-check') || reasons.includes('owner-status')
          ? `<button type="button" class="btn btn--primary btn--sm" data-c="own">Min egen</button>
             <button type="button" class="btn btn--ghost btn--sm" data-c="borrowed">Lånt / Digitalt</button>
             <button type="button" class="btn btn--secondary btn--sm" data-c="return">Fjern / Ikke min</button>`
          : ''}
        <button type="button" class="btn btn--ghost btn--sm" data-c="edit">Rediger / Fyll inn</button>
      </div>
    `;
    const expTitle = book.originalTitle || book.editionTitle;
    row.querySelector('[data-c="own"]')?.addEventListener('click', () => store.patchBook(book.nr, { ownerStatus: 'Egen' }, expTitle));
    row.querySelector('[data-c="borrowed"]')?.addEventListener('click', () => store.patchBook(book.nr, { ownerStatus: 'Lånt / Digitalt' }, expTitle));
    row.querySelector('[data-c="return"]')?.addEventListener('click', () => store.patchBook(book.nr, { ownerStatus: 'Returnert / Fjernet' }, expTitle));
    row.querySelector('[data-c="edit"]')?.addEventListener('click', () => openEditModal(book));
    wrap.appendChild(row);
  }
}

/* =====================================================================
   ACTIONS, DRAWER & MODALS
   ===================================================================== */
async function startReading(book) {
  await store.patchBook(
    book.nr,
    { readStatus: 'Leser nå', dateStarted: getTodayOsloISO() },
    book.originalTitle || book.editionTitle
  );
}

async function toggleReadingTable(book) {
  const nextVal = book.onReadingTable ? '' : 'Lesebord';
  await store.patchBook(book.nr, { rawLoanOrTable: nextVal }, book.originalTitle || book.editionTitle);
}

function openDrawer(nr) {
  const book = store.books.find((b) => b.nr === nr);
  if (!book) return;
  state.activeBookNr = nr;
  renderDrawer(book);
  document.getElementById('drawer-backdrop').hidden = false;
}

function closeDrawer() {
  state.activeBookNr = null;
  document.getElementById('drawer-backdrop').hidden = true;
}

function renderDrawer(book) {
  const wrap = document.getElementById('drawer-content');
  const displayTitle = getDisplayTitle(book);
  const showOrig = book.originalTitle && book.originalTitle !== displayTitle;
  const loanLabel =
    book.ownerStatus.toLowerCase() === 'utlånt'
      ? (book.loanedTo ? `Utlånt til ${book.loanedTo}${book.loanDate ? ` (${book.loanDate})` : ''}` : 'Utlånt (ukjent låntaker)')
      : book.ownerStatus;

  wrap.innerHTML = '';
  const hero = document.createElement('div');
  hero.className = 'drawer-hero';
  hero.appendChild(createCoverElement(book, { size: 'lg' }));
  const info = document.createElement('div');
  info.style.flex = '1';
  info.innerHTML = `
    <p class="eyebrow">${esc(book.genre || 'Bok')}${book.year ? ` · ${book.year}` : ''}</p>
    <h2 id="drawer-title" style="font-size:1.55rem;line-height:1.18">${esc(displayTitle)}</h2>
    ${showOrig ? `<p class="muted" style="margin-top:4px;font-style:italic">Originaltittel: ${esc(book.originalTitle)}</p>` : ''}
    <p style="margin-top:8px;font-weight:600">${esc(book.author || book.authorSorted || 'Ukjent forfatter')}</p>
    <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">
      <span class="status-tag ${book.isRead ? 'status-tag--read' : 'status-tag--reading'}">${book.isRead ? 'Lest' : esc(book.readStatus || 'Ulest')}</span>
      ${book.rating ? `<span class="status-tag" style="color:var(--gold)">${formatStars(book.rating)}</span>` : ''}
      ${book.onReadingTable ? '<span class="status-tag status-tag--reading">På Lesebordet</span>' : ''}
    </div>
  `;
  hero.appendChild(info);
  wrap.appendChild(hero);

  const actions = document.createElement('div');
  actions.className = 'drawer-actions';
  actions.innerHTML = `
    ${!book.isRead && (book.readStatus || '').toLowerCase() !== 'leser nå' ? '<button class="btn btn--primary" data-a="start">Start lesing</button>' : ''}
    <button class="btn btn--primary" data-a="finish">${book.isRead ? 'Logg gjenlesing ✓' : 'Ferdiglest ✓'}</button>
    <button class="btn btn--secondary" data-a="table">${book.onReadingTable ? 'Ta av bordet' : '+ Lesebord'}</button>
    <button class="btn btn--ghost" data-a="loan">${book.ownerStatus.toLowerCase() === 'utlånt' ? 'Marker levert tilbake' : 'Utlånt til venn'}</button>
    <button class="btn btn--ghost" data-a="edit">Rediger</button>
  `;
  actions.querySelector('[data-a="start"]')?.addEventListener('click', () => startReading(book));
  actions.querySelector('[data-a="finish"]').addEventListener('click', () => openFinishModal(book));
  actions.querySelector('[data-a="table"]').addEventListener('click', () => toggleReadingTable(book));
  actions.querySelector('[data-a="loan"]').addEventListener('click', () => openLoanModal(book));
  actions.querySelector('[data-a="edit"]').addEventListener('click', () => openEditModal(book));
  wrap.appendChild(actions);

  const grid = document.createElement('div');
  grid.className = 'drawer-meta-grid';
  const metaItems = [
    ['Hylle', book.shelf],
    ['Eierstatus', loanLabel],
    ['Utgavespråk', book.editionLanguage],
    ['Originalspråk', book.originalLanguage],
    ['Forfatterkjønn', book.gender],
    ['Opprinnelsesland', book.country],
    ['Sidetall', book.pages ? `${book.pages} sider` : ''],
    ['Format', book.format],
    ['Forlag', book.publisher],
    ['ISBN', book.isbn],
    ['Dato startet', book.dateStarted],
    ['Dato lest', book.dateRead],
    ['Antall ganger lest', book.readCount],
    ['Lesetid', book.readingPeriodDays ? `${book.readingPeriodDays} dager` : ''],
  ].filter(([, v]) => v !== null && v !== undefined && v !== '');
  grid.innerHTML = metaItems.map(([k, v]) => `<div class="drawer-meta-item"><small>${esc(k)}</small>${esc(v)}</div>`).join('');
  wrap.appendChild(grid);

  if (book.notes) {
    wrap.insertAdjacentHTML('beforeend', `<div style="margin-top:12px"><small class="muted"><strong>Notater / Beskrivelse</strong></small><p style="font-size:0.88rem;margin-top:4px">${esc(book.notes)}</p></div>`);
  }
  if (book.readingNote) {
    wrap.insertAdjacentHTML('beforeend', `<div style="margin-top:12px"><small class="muted"><strong>Lese-notat</strong></small><p style="font-size:0.88rem;margin-top:4px;white-space:pre-line">${esc(book.readingNote)}</p></div>`);
  }
  if (book.tagsRaw) {
    wrap.insertAdjacentHTML('beforeend', `<div style="margin-top:12px"><small class="muted"><strong>Stemning / Tags</strong></small><p style="font-size:0.86rem;margin-top:4px">${esc(book.tagsRaw)}</p></div>`);
  }
}

function openModal(title, renderBodyFn) {
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = '';
  renderBodyFn(body);
  document.getElementById('modal-backdrop').hidden = false;
}

function closeModal() {
  document.getElementById('modal-backdrop').hidden = true;
}

function openFinishModal(book) {
  const { moods: initMoods, tempo: initTempo, extraTags } = parseTagsAndMood(book.tagsRaw);
  const selectedMoods = new Set(initMoods);
  let selectedTempo = initTempo || '';
  const allMoods = [...new Set([...PRESET_MOODS, ...initMoods])];

  openModal(`Ferdiglest: ${getDisplayTitle(book)}`, (body) => {
    body.innerHTML = `
      <form id="finish-form" class="form-grid">
        <label class="span-2">Dato lest<input type="date" name="dateRead" value="${getTodayOsloISO()}" required /></label>
        <label class="span-2">Vurdering (kvartstjerner)
          <div class="star-picker">
            <input type="range" name="rating" min="0" max="5" step="0.25" value="${book.rating || 0}" />
            <strong id="finish-rating-val">${book.rating ? formatStars(book.rating) : 'Ikke satt'}</strong>
          </div>
        </label>
        <div class="span-2">
          <small class="muted"><strong>Stemning</strong></small>
          <div class="filter-chips" id="finish-moods" style="margin-top:6px">
            ${allMoods.map((m) => `<button type="button" class="chip ${selectedMoods.has(m) ? 'is-active' : ''}" data-m="${esc(m)}">${esc(m)}</button>`).join('')}
          </div>
        </div>
        <div class="span-2">
          <small class="muted"><strong>Tempo</strong></small>
          <div class="filter-chips" id="finish-tempos" style="margin-top:6px">
            ${PRESET_TEMPOS.map((t) => `<button type="button" class="chip ${selectedTempo === t ? 'is-active' : ''}" data-t="${t}">${t}</button>`).join('')}
          </div>
        </div>
        <div class="span-2 form-actions">
          <button type="button" class="btn btn--ghost" id="btn-cancel-finish">Avbryt</button>
          <button type="submit" class="btn btn--primary">Lagre ferdiglest ✓</button>
        </div>
      </form>
    `;

    const rInput = body.querySelector('[name="rating"]');
    const rLbl = body.querySelector('#finish-rating-val');
    rInput.addEventListener('input', () => {
      const val = Number(rInput.value);
      rLbl.textContent = val > 0 ? formatStars(val) : 'Ikke satt';
    });

    body.querySelectorAll('#finish-moods .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        const m = ch.dataset.m;
        if (selectedMoods.has(m)) selectedMoods.delete(m);
        else selectedMoods.add(m);
        ch.classList.toggle('is-active');
      });
    });

    body.querySelectorAll('#finish-tempos .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        const t = ch.dataset.t;
        selectedTempo = selectedTempo === t ? '' : t;
        body.querySelectorAll('#finish-tempos .chip').forEach((x) => x.classList.toggle('is-active', x.dataset.t === selectedTempo));
      });
    });

    body.querySelector('#btn-cancel-finish').addEventListener('click', closeModal);
    body.querySelector('#finish-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const chosenDate = body.querySelector('[name="dateRead"]').value || getTodayOsloISO();
      const newRating = Number(rInput.value);
      const nextTags = formatTagsAndMood([...selectedMoods], selectedTempo || null, extraTags);

      // Delta-only dirty patch preserving untouched background edits in Google Sheets!
      const dirty = {
        isRead: true,
        readStatus: 'Lest',
        dateRead: chosenDate,
        dateStarted: '', // clear so next re-read starts fresh
      };
      if (book.onReadingTable) dirty.rawLoanOrTable = '';
      if (newRating > 0 && newRating !== book.rating) dirty.rating = newRating;
      if (nextTags !== book.tagsRaw) dirty.tagsRaw = nextTags;

      closeModal();
      await store.patchBook(
        book.nr,
        dirty,
        book.originalTitle || book.editionTitle,
        { finishTransition: true, startDate: book.dateStarted || '', endDate: chosenDate }
      );
    });
  });
}

function openLoanModal(book) {
  if (book.ownerStatus.toLowerCase() === 'utlånt') {
    store.patchBook(book.nr, { ownerStatus: 'Egen', rawLoanOrTable: '' }, book.originalTitle || book.editionTitle);
    return;
  }
  openModal(`Lån ut: ${getDisplayTitle(book)}`, (body) => {
    body.innerHTML = `
      <form id="loan-form" class="form-grid">
        <label class="span-2">Utlånt til (navn)<input name="borrower" required placeholder="F.eks. Marte" /></label>
        <label class="span-2">Dato utlånt<input name="date" type="date" value="${getTodayOsloISO()}" /></label>
        <div class="span-2 form-actions">
          <button type="submit" class="btn btn--primary">Marker som utlånt</button>
        </div>
      </form>
    `;
    body.querySelector('#loan-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = body.querySelector('[name="borrower"]').value.trim();
      const d = body.querySelector('[name="date"]').value || getTodayOsloISO();
      closeModal();
      await store.patchBook(
        book.nr,
        { ownerStatus: 'Utlånt', rawLoanOrTable: `Utlånt: ${name} (${d})` },
        book.originalTitle || book.editionTitle
      );
    });
  });
}

function openEditModal(book) {
  const editable = [
    ['editionTitle', 'Utgavetittel', 'text'],
    ['originalTitle', 'Originaltittel', 'text'],
    ['author', 'Forfatter / Redaktør', 'text'],
    ['authorSorted', 'Forfatter (Etternavn, Fornavn)', 'text'],
    ['shelf', 'Hylle / Plassering', 'text'],
    ['ownerStatus', 'Eierstatus', 'text'],
    ['genre', 'Hovedsjanger', 'text'],
    ['subtheme', 'Undertema / Stikkord', 'text'],
    ['editionLanguage', 'Språk (utgave)', 'text'],
    ['originalLanguage', 'Originalspråk', 'text'],
    ['gender', 'Forfatterkjønn', 'text'],
    ['country', 'Opprinnelsesland', 'text'],
    ['publisher', 'Forlag', 'text'],
    ['year', 'Utgivelsesår', 'number'],
    ['pages', 'Sidetall', 'number'],
    ['format', 'Format', 'text'],
    ['isbn', 'ISBN', 'text'],
    ['coverUrl', 'Omslag-URL (https://)', 'url'],
    ['notes', 'Notater / Beskrivelse', 'textarea'],
    ['readingNote', 'Lese-notat', 'textarea'],
  ];

  openModal(`Rediger: ${getDisplayTitle(book)}`, (body) => {
    const form = document.createElement('form');
    form.className = 'form-grid';
    form.innerHTML = editable
      .map(([k, lbl, type]) => {
        const val = book[k] ?? '';
        if (type === 'textarea') {
          return `<label class="span-2">${lbl}<textarea name="${k}" rows="2">${esc(val)}</textarea></label>`;
        }
        return `<label>${lbl}<input name="${k}" type="${type}" value="${esc(val)}" /></label>`;
      })
      .join('') + `<div class="span-2 form-actions"><button type="button" class="btn btn--ghost" id="btn-cancel-edit">Avbryt</button><button type="submit" class="btn btn--primary">Lagre endringer</button></div>`;

    form.querySelector('#btn-cancel-edit').addEventListener('click', closeModal);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      // Compute strict diff against current live book object!
      const dirty = {};
      for (const [k, , type] of editable) {
        const rawNew = form.querySelector(`[name="${k}"]`).value.trim();
        const prev = book[k] === null || book[k] === undefined ? '' : String(book[k]).trim();
        if (rawNew !== prev) {
          dirty[k] = type === 'number' ? (rawNew === '' ? '' : Number(rawNew)) : rawNew;
        }
      }
      closeModal();
      if (Object.keys(dirty).length) {
        await store.patchBook(book.nr, dirty, book.originalTitle || book.editionTitle);
      } else {
        showToast('Ingen endringer å lagre.', 'info');
      }
    });
    body.appendChild(form);
  });
}

function openBingoModal(sq) {
  openModal(`Hylle-bingo: ${sq.title}`, (body) => {
    if (sq.done && sq.matchedReadBook) {
      body.innerHTML = `<p><strong>Fullført!</strong> Du låste opp denne ruten med <em>${esc(getDisplayTitle(sq.matchedReadBook))}</em> (${esc(sq.matchedReadBook.dateRead || '')}).</p>`;
    } else {
      body.innerHTML = `<p class="muted">${esc(sq.description)} — ${sq.candidateBooks.length} uleste bøker i hyllene dine matcher:</p>`;
    }
    const list = document.createElement('div');
    list.className = 'insight-recs';
    for (const b of sq.candidateBooks.slice(0, 10)) {
      const row = document.createElement('div');
      row.className = 'mini-rec';
      row.appendChild(createCoverElement(b, { size: 'xs' }));
      const info = document.createElement('div');
      info.className = 'mini-rec__info';
      info.innerHTML = `<div class="mini-rec__title">${esc(getDisplayTitle(b))}</div><div class="mini-rec__sub">${esc(b.author || b.authorSorted)} · ${esc(b.shelf)}</div>`;
      info.addEventListener('click', () => { closeModal(); openDrawer(b.nr); });
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--secondary btn--sm';
      btn.textContent = b.onReadingTable ? 'På bordet' : '+ Bord';
      btn.addEventListener('click', () => toggleReadingTable(b));
      row.appendChild(info);
      row.appendChild(btn);
      list.appendChild(row);
    }
    body.appendChild(list);
  });
}

function openSettingsModal() {
  const cfg = store.config;
  openModal('Innstillinger & Google Sheets-kobling', (body) => {
    body.innerHTML = `
      <form id="settings-form" class="form-grid">
        <label class="span-2">Google Apps Script Nettapp-URL (slutter på /exec)
          <input name="apiUrl" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(cfg.apiUrl)}" />
        </label>
        <label class="span-2">Bokilla-nøkkel (minst 24 tegn, fra menyen Bokilla → Vis / Generer nøkkel)
          <input name="token" type="password" value="${esc(cfg.token)}" />
        </label>
        <label>Årsmål (antall bøker)
          <input name="annualGoal" type="number" min="1" max="500" value="${cfg.annualGoal || 35}" />
        </label>
        <label>Tema
          <select name="theme">
            <option value="light" ${cfg.theme === 'light' ? 'selected' : ''}>Lys Boksalong</option>
            <option value="dark" ${cfg.theme === 'dark' ? 'selected' : ''}>Mørk Leselampe</option>
          </select>
        </label>
        <div class="span-2 form-actions">
          <button type="button" class="btn btn--ghost" id="btn-export-json">Eksporter JSON</button>
          <button type="submit" class="btn btn--primary">Lagre og synkroniser</button>
        </div>
      </form>
      <div id="qr-section" style="border-top:1px solid var(--border);padding-top:14px"></div>
    `;

    const qrSec = body.querySelector('#qr-section');
    if (store.isConfigured()) {
      const pairingUrl = `${window.location.origin}${window.location.pathname}${encodeConnectHash(cfg.apiUrl, cfg.token)}`;
      qrSec.innerHTML = `
        <h4 style="margin-bottom:6px">Koble til mobil (QR-kode)</h4>
        <p class="muted" style="font-size:0.8rem;margin-bottom:10px">Skann med mobilkameraet for å overføre tilkobling og nøkkel privat. (Nøkkelen ligger kun i URL-fragmentet og slettes umiddelbart fra adressefeltet.)</p>
        <div id="qr-target" class="qr-preview"></div>
        <div style="text-align:center;margin-top:10px">
          <button type="button" class="btn btn--ghost btn--sm" id="btn-copy-pair">Kopier koblingslenke</button>
        </div>
      `;
      const qrTarget = qrSec.querySelector('#qr-target');
      if (window.qrcode) {
        const qr = window.qrcode(0, 'M');
        qr.addData(pairingUrl);
        qr.make();
        qrTarget.innerHTML = qr.createImgTag(4, 6);
      } else {
        qrTarget.innerHTML = '<p class="muted" style="padding:10px">QR-generator ikke lastet offline — bruk kopier-knappen.</p>';
      }
      qrSec.querySelector('#btn-copy-pair').addEventListener('click', () => {
        navigator.clipboard?.writeText(pairingUrl).then(
          () => showToast('Koblingslenke kopiert!', 'success'),
          () => showToast('Kunne ikke kopiere automatisk.', 'error')
        );
      });
    } else {
      qrSec.innerHTML = '<p class="muted" style="font-size:0.82rem">Se <code>google-apps-script/OPPSETT.md</code> for 2-minutters veiledning til å opprette Nettapp-URL og privat nøkkel. Vil du bytte nøkkel senere? Velg <em>Bokilla → Roter nøkkel</em> i Google Sheets.</p>';
    }

    body.querySelector('#btn-export-json').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ books: store.books.map(bookToRawRow), exportedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `bokilla-backup-${getTodayOsloISO()}.json`;
      a.click();
    });

    body.querySelector('#settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const apiUrl = body.querySelector('[name="apiUrl"]').value.trim();
      const token = body.querySelector('[name="token"]').value.trim();
      const annualGoal = Math.max(1, Number(body.querySelector('[name="annualGoal"]').value) || 35);
      const theme = body.querySelector('[name="theme"]').value === 'dark' ? 'dark' : 'light';

      if (apiUrl && !isValidAppsScriptUrl(apiUrl)) {
        showToast('URL må starte med https://script.google.com/macros/s/', 'error');
        return;
      }
      if (token && token.length < 24) {
        showToast('Nøkkelen må være minst 24 tegn.', 'error');
        return;
      }

      store.saveConfig({ apiUrl, token, annualGoal, theme });
      applyTheme(theme);
      closeModal();
      if (store.isConfigured()) {
        await store.syncNow({ background: false, force: true });
      } else {
        renderAll();
      }
    });
  });
}

/* =====================================================================
   EVENT WIRING & BOOTSTRAP
   ===================================================================== */
function bindLookupAndAddForm() {
  const input = document.getElementById('lookup-input');
  const resultsEl = document.getElementById('lookup-results');
  const dupEl = document.getElementById('duplicate-warning');
  const form = document.getElementById('add-book-form');

  const checkDup = () => {
    const candidate = {
      editionTitle: form.querySelector('[name="editionTitle"]').value,
      originalTitle: form.querySelector('[name="originalTitle"]').value,
      author: form.querySelector('[name="author"]').value,
      authorSorted: form.querySelector('[name="authorSorted"]').value,
      isbn: form.querySelector('[name="isbn"]').value,
    };
    const hits = findDuplicates(candidate, store.books);
    if (hits.length) {
      dupEl.hidden = false;
      dupEl.innerHTML = `<strong>Mulig duplikat funnet:</strong> ${hits.map((h) => `${esc(getDisplayTitle(h.book))} (${esc(h.reason)}, hylle: ${esc(h.book.shelf || 'Ukjent')})`).join(' · ')}`;
    } else {
      dupEl.hidden = true;
    }
  };

  const runSearch = async (query) => {
    if (!query) return;
    resultsEl.innerHTML = '<p class="muted">Søker i Nasjonalbiblioteket, Open Library og Google Books…</p>';
    const hits = await searchBooksOnline(query);
    if (!hits.length) {
      resultsEl.innerHTML = '<p class="muted">Ingen treff — fyll inn feltene manuelt nedenfor.</p>';
      return;
    }
    resultsEl.innerHTML = '';
    for (const h of hits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lookup-item';
      btn.innerHTML = `
        ${h.coverUrl ? `<img src="${esc(h.coverUrl)}" alt="" referrerpolicy="no-referrer" />` : '<div style="width:42px;height:62px;background:var(--bg-elevated);border-radius:4px"></div>'}
        <div style="min-width:0">
          <strong style="display:block;font-size:0.86rem">${esc(h.editionTitle)}</strong>
          <small class="muted">${esc(h.author)} · ${h.year || ''} · ${esc(h.source)}</small>
        </div>
      `;
      btn.addEventListener('click', async () => {
        for (const k of ['editionTitle', 'originalTitle', 'author', 'authorSorted', 'publisher', 'year', 'editionLanguage', 'pages', 'isbn', 'coverUrl', 'notes']) {
          const el = form.querySelector(`[name="${k}"]`);
          if (el && h[k]) el.value = h[k];
        }
        checkDup();
        // Enrich author gender/country/original language via Wikidata (origin=*)
        if (h.author) {
          const wd = await lookupAuthorWikidata(h.author);
          if (wd.gender) form.querySelector('[name="gender"]').value = wd.gender;
          if (wd.country) form.querySelector('[name="country"]').value = wd.country;
          if (wd.originalLanguage && !form.querySelector('[name="originalLanguage"]').value) {
            form.querySelector('[name="originalLanguage"]').value = wd.originalLanguage;
          }
        }
        showToast('Hentet bok- og forfatterdetaljer!', 'success');
      });
      resultsEl.appendChild(btn);
    }
  };

  document.getElementById('btn-lookup-search').addEventListener('click', () => runSearch(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(input.value); } });

  document.getElementById('btn-scan-barcode').addEventListener('click', async () => {
    const box = document.getElementById('scanner-box');
    const video = document.getElementById('scanner-video');
    const container = document.getElementById('qr-reader-fallback');
    const status = document.getElementById('scanner-status');
    box.hidden = false;
    status.textContent = 'Skanner etter strekkode (EAN-13 / ISBN)…';
    state.stopScanner = await startBarcodeScanner(
      container,
      video,
      (code) => {
        box.hidden = true;
        input.value = code;
        showToast(`Skannet ISBN: ${code}`, 'success');
        runSearch(code);
      },
      (errMsg) => {
        status.textContent = errMsg;
        showToast(errMsg, 'error');
        input.focus();
      }
    );
  });

  document.getElementById('btn-stop-scanner').addEventListener('click', async () => {
    if (state.stopScanner) {
      await state.stopScanner();
      state.stopScanner = null;
    }
    document.getElementById('scanner-box').hidden = true;
  });

  form.querySelectorAll('input').forEach((inp) => inp.addEventListener('blur', checkDup));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const fields = {
      editionTitle: String(fd.get('editionTitle') || '').trim(),
      originalTitle: String(fd.get('originalTitle') || fd.get('editionTitle') || '').trim(),
      author: String(fd.get('author') || '').trim(),
      authorSorted: String(fd.get('authorSorted') || '').trim(),
      shelf: String(fd.get('shelf') || '').trim(),
      ownerStatus: String(fd.get('ownerStatus') || 'Egen'),
      genre: String(fd.get('genre') || '').trim(),
      subtheme: String(fd.get('subtheme') || '').trim(),
      editionLanguage: String(fd.get('editionLanguage') || '').trim(),
      originalLanguage: String(fd.get('originalLanguage') || '').trim(),
      gender: String(fd.get('gender') || 'Ukjent'),
      country: String(fd.get('country') || '').trim(),
      publisher: String(fd.get('publisher') || '').trim(),
      year: fd.get('year') ? Number(fd.get('year')) : '',
      pages: fd.get('pages') ? Number(fd.get('pages')) : '',
      format: String(fd.get('format') || 'Paperback'),
      isbn: String(fd.get('isbn') || '').trim(),
      coverUrl: String(fd.get('coverUrl') || '').trim(),
      notes: String(fd.get('notes') || '').trim(),
      rawLoanOrTable: fd.get('addToTable') ? 'Lesebord' : '',
    };
    const res = await store.addBook(fields);
    if (res.ok) {
      form.reset();
      resultsEl.innerHTML = '';
      dupEl.hidden = true;
      showToast(`Registrerte «${fields.editionTitle}»!`, 'success');
    }
  });
}

function wireEvents() {
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  document.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => {
    store.saveConfig({ scope: b.dataset.scope });
    renderInsightsView();
  }));
  document.querySelectorAll('[data-libmode]').forEach((b) => b.addEventListener('click', () => {
    state.libMode = b.dataset.libmode;
    renderLibrary();
  }));
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    state.libTab = b.dataset.tab;
    renderLibrary();
  }));
  document.querySelectorAll('[data-regtab]').forEach((b) => b.addEventListener('click', () => {
    state.regTab = b.dataset.regtab;
    renderRegisterView();
  }));

  const searchInput = document.getElementById('global-search');
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    if (state.search && state.view !== 'library') switchView('library');
    else if (state.view === 'library') renderLibrary();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
      e.preventDefault();
      searchInput.focus();
    } else if (e.key === 'Escape') {
      closeDrawer();
      closeModal();
    }
  });

  for (const [id, key] of [
    ['filter-shelf', 'shelf'],
    ['filter-genre', 'genre'],
    ['filter-language', 'language'],
    ['filter-country', 'country'],
    ['filter-gender', 'gender'],
  ]) {
    document.getElementById(id).addEventListener('change', (e) => {
      state.filters[key] = e.target.value;
      renderLibrary();
    });
  }
  document.getElementById('filter-sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderLibrary();
  });
  document.getElementById('btn-clear-filters').addEventListener('click', () => {
    state.search = '';
    searchInput.value = '';
    state.filters = { shelf: '', genre: '', language: '', country: '', gender: '', year: '', decade: null, origLang: '', mood: '', tempo: '' };
    state.libTab = 'all';
    populateDynamicFacets();
    renderLibrary();
  });

  document.querySelectorAll('#tonight-filters .chip').forEach((ch) => {
    ch.addEventListener('click', () => {
      const f = ch.dataset.tfilter;
      if (state.tonightFilters.has(f)) state.tonightFilters.delete(f);
      else state.tonightFilters.add(f);
      ch.classList.toggle('is-active');
      renderTonightPicks();
    });
  });
  document.getElementById('btn-tonight-draw').addEventListener('click', renderTonightPicks);

  const toggleTheme = () => {
    const next = store.config.theme === 'dark' ? 'light' : 'dark';
    store.saveConfig({ theme: next });
    applyTheme(next);
    if (state.view === 'insights') renderInsightsView();
  };
  document.getElementById('btn-theme').addEventListener('click', toggleTheme);
  document.getElementById('btn-theme-mobile').addEventListener('click', toggleTheme);

  const doSync = () => store.syncNow({ background: false, force: true });
  document.getElementById('btn-sync-now').addEventListener('click', doSync);
  document.getElementById('btn-sync-mobile').addEventListener('click', doSync);
  document.getElementById('btn-offline-retry').addEventListener('click', doSync);

  for (const id of ['btn-settings', 'btn-settings-mobile', 'btn-onboarding-settings', 'btn-preview-connect']) {
    document.getElementById(id)?.addEventListener('click', openSettingsModal);
  }

  document.getElementById('btn-close-drawer').addEventListener('click', closeDrawer);
  document.getElementById('drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'drawer-backdrop') closeDrawer();
  });
  document.getElementById('btn-close-modal').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  // Auto-revalidate when switching back from Google Sheets (15s cooldown in Store)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') store.syncNow({ background: true });
  });
  window.addEventListener('focus', () => store.syncNow({ background: true }));
  window.addEventListener('online', () => {
    updateSyncUI();
    store.syncNow({ background: true, force: true });
  });
  window.addEventListener('offline', () => {
    store.syncStatus = 'offline';
    updateSyncUI();
  });

  bindLookupAndAddForm();
}

async function boot() {
  applyTheme(store.config.theme);
  wireEvents();
  store.subscribe(() => renderAll());

  if ('serviceWorker' in navigator && /^https?:/.test(window.location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  await store.init();
  renderAll();
}

boot();
