/**
 * Bokilla – Main Application Controller
 * Connects Store (Google Sheets sync), normalize, covers, insights, charts, and lookup.
 */

import {
  PROFILES,
  getTodayOsloISO,
  getDisplayTitle,
  extractFacets,
  matchesSearch,
  parseTagsAndMood,
  formatTagsAndMood,
  formatLoanString,
  isGivenAway,
  isReadingNow,
  isPausedReading,
  isRereading,
  formatMoodLabel,
  formatTempoLabel,
  projectCatalogForProfile,
  PRESET_MOODS,
  PRESET_TEMPOS,
  bookToRawRow,
  buildExpectedRaw,
  compareReadingListOrder,
  getOrderedReadingList,
  formatReadingTableCell,
} from './normalize.js?v=14';
import { createCoverElement } from './covers.js?v=14';
import { Store, isValidAppsScriptUrl, encodeConnectHash } from './sync.js?v=14';
import {
  computeInsights,
  computeExpedition,
  computeHouseholdComparison,
  pickTonightBooks,
  getCleanupItems,
  detectColumnMisalignment,
  groupReadingLogByYear,
} from './insights.js?v=14';
import { renderInsightsVisuals, renderHouseholdComparisonPanel } from './charts.js?v=14';
import {
  searchBooksOnline,
  lookupAuthorWikidata,
  findDuplicates,
  startBarcodeScanner,
} from './lookup.js?v=14';
import { getCurrentSeason, getVibeRecommendations } from './vibes.js?v=14';
import { BookWheel, buildWheelCandidates } from './wheel.js?v=14';

const APP_VERSION = 'v3.5 (build 14)';
const HEALED_KEY = `bokilla_healed_${APP_VERSION}`;

const VIEW_TITLES = {
  salon: 'Hjem',
  insights: 'Statistikk & mål',
  library: 'Bokhylla',
  register: 'Legg til & rydd',
};

const UI_STATE_KEY = 'bokilla_ui_state_v1';
const nbCollator = new Intl.Collator('nb', { sensitivity: 'base', numeric: true });
const osloTimeFmt = new Intl.DateTimeFormat('nb-NO', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit' });

const DEFAULT_FILTERS = {
  shelf: '', genre: '', language: '', country: '', gender: '', status: '',
  year: '', decade: null, origLang: '', mood: '', tempo: '', reader: '',
};

const state = {
  view: 'salon',
  libMode: 'gallery',
  libTab: 'all',
  regTab: 'add',
  search: '',
  filters: { ...DEFAULT_FILTERS },
  sort: 'nr-asc',
  libraryLimit: 240,
  tonightFilters: new Set(),
  tonightSeed: [],
  vibeFilters: { season: getCurrentSeason(), mood: '', tempo: '' },
  vibeBooks: [],
  wheelMode: 'all',
  wheelInstance: null,
  readingListLens: 'self',
  insightsLens: null,
  stopScanner: null,
  activeBookNr: null,
  lastFocusEl: null,
};

function saveUiState() {
  try {
    const { reader, ...persistedFilters } = state.filters;
    localStorage.setItem(UI_STATE_KEY, JSON.stringify({
      libMode: state.libMode,
      libTab: state.libTab,
      sort: state.sort,
      filters: persistedFilters,
    }));
  } catch {
    // ignore
  }
}

function loadUiState() {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.libMode) state.libMode = parsed.libMode;
    if (parsed.libTab) state.libTab = parsed.libTab;
    if (parsed.sort) state.sort = parsed.sort;
    if (parsed.filters) state.filters = { ...DEFAULT_FILTERS, ...parsed.filters, reader: '' };
  } catch {
    // ignore
  }
}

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

let deferredInstallPrompt = null;
function isStandalonePwa() {
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator.standalone === true
  );
}
function updateInstallButtonUI() {
  const btn = document.getElementById('btn-install-pwa');
  if (btn) btn.hidden = !deferredInstallPrompt || isStandalonePwa();
}
async function triggerInstallPwa() {
  if (!deferredInstallPrompt) return false;
  deferredInstallPrompt.prompt();
  try {
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    updateInstallButtonUI();
    if (choice?.outcome === 'accepted') {
      showToast('Installerer Bokilla på enheten din!', 'success');
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}
async function clearAppCacheAndReload() {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('bokilla-')).map((k) => caches.delete(k)));
    }
    sessionStorage.removeItem(HEALED_KEY);
  } catch {
    // ignore
  }
  window.location.replace(`${window.location.pathname}?fresh=${Date.now()}`);
}

function setTvMode(on) {
  const active = Boolean(on);
  if (active) {
    document.documentElement.dataset.tvMode = 'true';
    document.documentElement.requestFullscreen?.().catch(() => {});
    window.screen?.orientation?.lock?.('landscape').catch(() => {});
  } else {
    delete document.documentElement.dataset.tvMode;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    window.screen?.orientation?.unlock?.();
  }
  const exitBtn = document.getElementById('btn-exit-tv');
  if (exitBtn) exitBtn.hidden = !active;
}

function openCastModal() {
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  const isTv = document.documentElement.dataset.tvMode === 'true';
  openModal('Vis på TV / storskjerm', (body) => {
    body.innerHTML = `
      <div class="cast-steps">
        <p class="muted">Google Cast støtter ikke å åpne vanlige nettsider direkte uten egen TV-app, men speiling er allerede innebygd både på PC og mobil. Med <strong>storskjerm-visning</strong> skjules menyer og søkefelt slik at bøker, grafer og lykkehjul ser ryddige ut på TV-en.</p>
        <div class="cast-step-card">
          <strong>${isMobile ? 'På mobil (Android / iPhone)' : 'På PC (Chrome / Edge)'}</strong>
          <p class="muted" style="margin-top:4px">
            ${isMobile
              ? 'Dra ned hurtigmenyen på mobilen og velg <strong>Skjermcast</strong> / <strong>Smart View</strong> (eller AirPlay på iPhone), velg TV-en din og snu mobilen på tvers.'
              : 'Trykk <strong>⋮ → Lagre og del → Cast…</strong> øverst til høyre i Chrome og velg TV-en eller Chromecast-enheten din.'}
          </p>
        </div>
        <div class="form-actions" style="justify-content:flex-start">
          <button type="button" class="btn btn--primary" id="btn-toggle-tv">${isTv ? 'Avslutt storskjerm-visning' : '📺 Start storskjerm-visning (fullskjerm)'}</button>
        </div>
      </div>
    `;
    body.querySelector('#btn-toggle-tv').addEventListener('click', () => {
      setTvMode(!isTv);
      closeModal();
    });
  });
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  updateInstallButtonUI();
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  updateInstallButtonUI();
  showToast('Bokilla er installert som app!', 'success');
});

function showToast(message, type = 'info', action = null) {
  const stack = document.getElementById('toast-stack');
  if (!stack || !message) return;
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  const span = document.createElement('span');
  span.textContent = message;
  el.appendChild(span);
  if (action && action.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--ghost btn--sm';
    btn.style.marginLeft = '10px';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.onClick();
      el.remove();
    });
    el.appendChild(btn);
  }
  stack.appendChild(el);
  const timeout = action?.durationMs || (action ? 6500 : (type === 'error' ? 5200 : 3400));
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, timeout);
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
  document.querySelectorAll('[data-view]').forEach((b) => {
    const active = b.dataset.view === view;
    b.classList.toggle('is-active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const titleEl = document.getElementById('topbar-title');
  if (titleEl) titleEl.textContent = VIEW_TITLES[view] || 'Bokilla';
  if (view !== 'register' && state.stopScanner) {
    state.stopScanner();
    state.stopScanner = null;
    document.getElementById('scanner-box').hidden = true;
    const scanBtn = document.getElementById('btn-scan-barcode');
    if (scanBtn) scanBtn.disabled = false;
  }
  renderActiveView();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function updateSyncUI() {
  const dot = document.getElementById('sync-dot');
  const dotMobile = document.getElementById('sync-dot-mobile');
  const lbl = document.getElementById('sync-label');
  const pill = document.getElementById('sync-pill');
  const onboarding = document.getElementById('onboarding-card');
  const previewBanner = document.getElementById('preview-banner');
  const offlineBanner = document.getElementById('offline-banner');

  const status = store.syncStatus;
  const pending = store.getPendingOutboxCount ? store.getPendingOutboxCount() : 0;
  if (dot) dot.className = `sync-dot is-${status}`;
  if (dotMobile) dotMobile.className = `sync-dot sync-dot--mobile is-${status}`;
  let timeStr = 'nå';
  if (store.lastSyncAt) {
    try {
      timeStr = osloTimeFmt.format(new Date(store.lastSyncAt));
    } catch {
      timeStr = store.lastSyncAt.slice(11, 16) || 'nå';
    }
  }
  const labels = {
    synced: store.lastSyncAt ? `Synkronisert · ${timeStr}` : 'Synkronisert',
    syncing: 'Synkroniserer…',
    preview: 'Forhåndsvisning (lokal)',
    unconfigured: 'Ikke tilkoblet',
    offline: 'Offline (endringer i kø)',
    error: 'Synk-feil (klikk for detaljer)',
  };
  const pendingSuffix = pending > 0 ? ` · ${pending} i kø` : '';
  if (lbl) lbl.textContent = (labels[status] || status) + pendingSuffix;
  if (pill) pill.title = store.lastError || 'Synkroniseringsstatus';
  if (onboarding) onboarding.hidden = status !== 'unconfigured';
  if (previewBanner) previewBanner.hidden = status !== 'preview';
  if (offlineBanner) offlineBanner.hidden = status !== 'offline' && navigator.onLine !== false;
}

function populateDynamicFacets() {
  const facets = extractFacets(store.books);
  const fillSelect = (id, values, defaultLbl, cur) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const opts = [...values];
    const hasMissingCur = cur && !opts.includes(cur);
    sel.innerHTML = `<option value="">${defaultLbl}</option>` +
      opts.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('') +
      (hasMissingCur ? `<option value="${esc(cur)}">${esc(cur)} (ingen treff)</option>` : '');
    sel.value = cur || '';
  };
  fillSelect('filter-shelf', facets.shelves, 'Alle hyller', state.filters.shelf);
  fillSelect('filter-genre', facets.genres, 'Alle sjangre', state.filters.genre);
  fillSelect('filter-language', facets.editionLanguages, 'Alle utgavespråk', state.filters.language);
  fillSelect('filter-country', facets.countries, 'Alle land', state.filters.country);
  fillSelect('filter-gender', facets.genders, 'Alle kjønn', state.filters.gender);

  const statusSel = document.getElementById('filter-status');
  if (statusSel) statusSel.value = state.filters.status || '';

  const sortSel = document.getElementById('filter-sort');
  if (sortSel) sortSel.value = state.sort;

  const fillDatalist = (id, values) => {
    const dl = document.getElementById(id);
    if (dl) dl.innerHTML = values.map((v) => `<option value="${esc(v)}"></option>`).join('');
  };
  fillDatalist('shelf-datalist', facets.shelves);
  fillDatalist('genre-datalist', facets.genres);
  fillDatalist('lang-datalist', [...new Set([...facets.editionLanguages, ...facets.originalLanguages])]);
  fillDatalist('country-datalist', facets.countries);
  fillDatalist('borrower-datalist', facets.borrowers || []);

  const cleanupCount = getCleanupItems(store.books).length;
  const badge = document.getElementById('cleanup-badge');
  const tabCount = document.getElementById('cleanup-count-tab');
  if (badge) {
    badge.textContent = String(cleanupCount);
    badge.hidden = cleanupCount === 0;
  }
  if (tabCount) tabCount.textContent = String(cleanupCount);
}

function updateProfileUI() {
  const active = store.getActiveProfile();
  const partner = active === 'moumi' ? 'boubi' : 'moumi';
  document.querySelectorAll('.profile-pill[data-profile]').forEach((btn) => {
    const on = btn.dataset.profile === active;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  const eyebrow = document.getElementById('salon-eyebrow');
  if (eyebrow) eyebrow.textContent = `${PROFILES[active].fullName} · Felles bokhylle`;
  const partnerChip = document.getElementById('chip-tonight-partner');
  if (partnerChip) partnerChip.textContent = `${PROFILES[partner].shortName}s favoritter ★`;
  const wheelOpt = document.getElementById('wheel-opt-partner');
  if (wheelOpt) wheelOpt.textContent = `Anbefalt av ${PROFILES[partner].shortName} (4–5 ★)`;
  const pShort = PROFILES[partner].shortName;
  const optPRead = document.querySelector('#filter-status option[value="partner-read"]');
  if (optPRead) optPRead.textContent = `Lest av ${pShort}`;
  const optP4 = document.querySelector('#filter-status option[value="partner-4plus"]');
  if (optP4) optP4.textContent = `4–5 ★ fra ${pShort}`;
  const optPSort = document.querySelector('#filter-sort option[value="partnerRating-desc"]');
  if (optPSort) optPSort.textContent = `${pShort}s vurdering`;
}

let warnedMisalignment = false;
function renderAll(reason = 'update', meta = {}) {
  updateSyncUI();
  updateProfileUI();
  if (reason === 'status') return;
  if (reason === 'sync' && store.lastSyncChangedCount === 0 && store.books.length > 0) return;

  if (!warnedMisalignment && detectColumnMisalignment(store.books)) {
    warnedMisalignment = true;
    showToast('Advarsel: Kolonnene W:AM i Google Sheets ser ut til å være forskjøvet etter en delvis sortering. Bruk filteret over hele A:AM!', 'error');
  }

  if (meta && meta.oldNr !== undefined && state.activeBookNr === meta.oldNr && meta.newNr !== undefined) {
    state.activeBookNr = meta.newNr;
  }
  if (reason === 'profile') {
    state.insightsLens = store.getActiveProfile();
    state.readingListLens = 'self';
    state.filters.reader = '';
    state.tonightSeed = [];
    if (state.wheelInstance) state.wheelInstance.items = [];
  }
  populateDynamicFacets();
  renderActiveView();
  if (state.activeBookNr !== null) {
    const b = store.books.find((x) => x.nr === state.activeBookNr);
    if (b) renderDrawer(b);
    else closeDrawer();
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
  const exp = computeExpedition(books, store.getAnnualGoal());
  const summary = document.getElementById('salon-summary');
  if (summary) {
    summary.textContent = `${exp.totalPhysicalRead} av ${exp.totalPhysicalOwned} fysiske bøker er lest — ${exp.untouchedShelvesCount} hyller har ingen leste bøker ennå.`;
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

  // Reading Now + På pause (minimalist — NO page-number progress bar!)
  const readingNow = books.filter((b) => isReadingNow(b));
  const pausedBooks = books.filter((b) => isPausedReading(b));
  const rnMeta = document.getElementById('reading-now-meta');
  if (rnMeta) rnMeta.textContent = readingNow.length ? `${readingNow.length} aktiv${readingNow.length > 1 ? 'e' : ''}` : 'Ingen aktive akkurat nå';
  const rnList = document.getElementById('reading-now-list');
  if (rnList) {
    rnList.innerHTML = '';
    if (!readingNow.length && !pausedBooks.length) {
      rnList.innerHTML = `<div class="panel-card"><p class="muted">Ingen aktive bøker akkurat nå. Start en bok fra <strong>Leselista</strong> eller forslagene nedenfor.</p></div>`;
    } else {
      for (const b of readingNow) {
        const card = document.createElement('article');
        card.className = 'reading-now-card';
        card.appendChild(createCoverElement(b, { size: 'sm' }));
        const body = document.createElement('div');
        body.className = 'reading-now-card__body';
        body.innerHTML = `
          <button type="button" class="reading-now-card__title btn-link">${esc(getDisplayTitle(b))}</button>
          <div class="muted">${b.isRead ? 'Gjenlesing · ' : ''}${esc(b.author || b.authorSorted)}${b.dateStarted ? ` · Startet ${esc(b.dateStarted)}` : ''}</div>
          <div class="reading-now-card__actions">
            <button type="button" class="btn btn--primary btn--sm" data-action="finish">${b.isRead ? 'Ferdig gjenlest ✓' : 'Ferdiglest ✓'}</button>
            <button type="button" class="btn btn--ghost btn--sm" data-action="pause">Pause</button>
            ${b.isRead
              ? '<button type="button" class="btn btn--ghost btn--sm" data-action="cancel-reread">Avbryt gjenlesing</button>'
              : '<button type="button" class="btn btn--ghost btn--sm" data-action="dnf">DNF</button>'}
          </div>
        `;
        body.querySelector('.reading-now-card__title').addEventListener('click', () => openDrawer(b.nr));
        body.querySelector('[data-action="finish"]').addEventListener('click', () => openFinishModal(b));
        body.querySelector('[data-action="pause"]').addEventListener('click', async () => {
          await store.patchBook(b.nr, { readStatus: 'På pause' }, b.editionTitle || b.originalTitle, null, { queueOffline: true });
        });
        body.querySelector('[data-action="cancel-reread"]')?.addEventListener('click', () => cancelReread(b));
        body.querySelector('[data-action="dnf"]')?.addEventListener('click', async () => {
          await store.patchBook(b.nr, { readStatus: 'Ikke lest ferdig (DNF)' }, b.editionTitle || b.originalTitle, null, { queueOffline: true });
        });
        card.appendChild(body);
        rnList.appendChild(card);
      }
      for (const b of pausedBooks) {
        const card = document.createElement('article');
        card.className = 'reading-now-card';
        card.style.opacity = '0.82';
        card.appendChild(createCoverElement(b, { size: 'sm' }));
        const body = document.createElement('div');
        body.className = 'reading-now-card__body';
        body.innerHTML = `
          <button type="button" class="reading-now-card__title btn-link">${esc(getDisplayTitle(b))}</button>
          <div class="muted">${b.isRead ? 'Gjenlesing på pause' : 'På pause'} · ${esc(b.author || b.authorSorted)}${b.dateStarted ? ` · Startet ${esc(b.dateStarted)}` : ''}</div>
          <div class="reading-now-card__actions">
            <button type="button" class="btn btn--secondary btn--sm" data-action="resume">Fortsett</button>
            ${b.isRead
              ? '<button type="button" class="btn btn--ghost btn--sm" data-action="cancel-reread">Avbryt gjenlesing</button>'
              : '<button type="button" class="btn btn--ghost btn--sm" data-action="dnf">DNF</button>'}
          </div>
        `;
        body.querySelector('.reading-now-card__title').addEventListener('click', () => openDrawer(b.nr));
        body.querySelector('[data-action="resume"]').addEventListener('click', () => startReading(b));
        body.querySelector('[data-action="cancel-reread"]')?.addEventListener('click', () => cancelReread(b));
        body.querySelector('[data-action="dnf"]')?.addEventListener('click', async () => {
          await store.patchBook(b.nr, { readStatus: 'Ikke lest ferdig (DNF)' }, b.editionTitle || b.originalTitle, null, { queueOffline: true });
        });
        card.appendChild(body);
        rnList.appendChild(card);
      }
    }
  }

  // Leseliste (prioritized, per-user, with partner peek)
  renderReadingListSection();

  // Ute på lån (vises kun når minst én bok er utlånt)
  const activeLoans = books.filter((b) => (b.ownerStatus || '').toLowerCase() === 'utlånt');
  const loansSection = document.getElementById('active-loans-section');
  const loansList = document.getElementById('active-loans-list');
  const loansMeta = document.getElementById('active-loans-meta');
  if (loansSection && loansList) {
    loansSection.hidden = activeLoans.length === 0;
    if (loansMeta) loansMeta.textContent = `${activeLoans.length} ${activeLoans.length === 1 ? 'bok' : 'bøker'} utlånt akkurat nå`;
    loansList.innerHTML = '';
    const todayMs = Date.parse(`${getTodayOsloISO()}T00:00:00Z`);
    for (const b of activeLoans) {
      const card = document.createElement('article');
      card.className = 'loan-card';
      card.appendChild(createCoverElement(b, { size: 'xs' }));
      const body = document.createElement('div');
      body.className = 'loan-card__body';
      let daysTxt = '';
      if (b.loanDate) {
        const dMs = Date.parse(`${b.loanDate}T00:00:00Z`);
        if (!Number.isNaN(dMs) && todayMs >= dMs) {
          const days = Math.round((todayMs - dMs) / 86400000);
          daysTxt = ` (${days} ${days === 1 ? 'dag' : 'dager'})`;
        }
      }
      body.innerHTML = `
        <button type="button" class="loan-card__title btn-link">${esc(getDisplayTitle(b))}</button>
        <div class="muted" style="font-size:0.82rem">Utlånt til <strong>${esc(b.loanedTo || 'ukjent')}</strong>${b.loanDate ? ` · ${esc(b.loanDate)}${daysTxt}` : ''}</div>
        ${b.loanNote ? `<div class="muted" style="font-size:0.78rem">${esc(b.loanNote)}</div>` : ''}
        <div style="display:flex;gap:6px;margin-top:4px">
          <button type="button" class="btn btn--primary btn--sm" data-a="return">Levert tilbake ✓</button>
          <button type="button" class="btn btn--ghost btn--sm" data-a="edit-loan">Endre</button>
        </div>
      `;
      body.querySelector('.loan-card__title').addEventListener('click', () => openDrawer(b.nr));
      body.querySelector('[data-a="return"]').addEventListener('click', () => markLoanReturned(b));
      body.querySelector('[data-a="edit-loan"]').addEventListener('click', () => openLoanModal(b, true));
      card.appendChild(body);
      loansList.appendChild(card);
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
        info.tabIndex = 0;
        info.setAttribute('role', 'button');
        info.innerHTML = `
          <div class="mini-rec__title">${esc(getDisplayTitle(r))}</div>
          <div class="mini-rec__sub">${esc(r.author || r.authorSorted)} · ${esc(r.shelf || 'Uten hylle')}${r.pages ? ` · ${r.pages} s` : ''}</div>
        `;
        info.addEventListener('click', () => openDrawer(r.nr));
        info.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrawer(r.nr); }
        });
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn btn--sm ${r.onReadingTable ? 'btn--ghost' : 'btn--secondary'}`;
        btn.textContent = r.onReadingTable ? '✓ I leselista' : '+ Leseliste';
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          btn.disabled = true;
          await toggleReadingTable(r);
          btn.disabled = false;
        });
        row.appendChild(info);
        row.appendChild(btn);
        recsWrap.appendChild(row);
      }
      ic.appendChild(el);
    }
  }

  renderTonightPicks();
  renderVibesSection();
  renderWheelSection();
}

function getTonightFilterObject() {
  const filters = {};
  if (state.tonightFilters.has('short')) filters.maxPages = 220;
  if (state.tonightFilters.has('female')) filters.gender = 'Kvinne';
  if (state.tonightFilters.has('translated')) filters.translatedOnly = true;
  if (state.tonightFilters.has('untouched')) filters.untouchedShelfOnly = true;
  if (state.tonightFilters.has('dark')) filters.mood = 'dark';
  if (state.tonightFilters.has('slow')) filters.tempo = 'slow';
  if (state.tonightFilters.has('partner')) filters.partnerFavOnly = true;
  return filters;
}

function renderTonightPicks({ redraw = false } = {}) {
  const filters = getTonightFilterObject();
  if (redraw) state.tonightSeed = [];

  const allMatching = pickTonightBooks(store.books, filters, 999);
  const matchMap = new Map(allMatching.picks.map((b) => [b.nr, b]));
  let picks = (state.tonightSeed || []).map((nr) => matchMap.get(nr)).filter(Boolean);

  if (picks.length < 3) {
    const exclude = new Set(picks.map((b) => b.nr));
    const fill = pickTonightBooks(store.books, { ...filters, excludeNrs: exclude }, 3 - picks.length);
    picks = [...picks, ...fill.picks];
    state.tonightSeed = picks.map((b) => b.nr);
  }

  const countEl = document.getElementById('tonight-count');
  if (countEl) countEl.textContent = `${allMatching.totalMatches} uleste bøker passer valget.`;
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
      <button type="button" class="pick-card__title btn-link">${esc(getDisplayTitle(b))}</button>
      <div class="muted" style="font-size:0.78rem">${esc(b.author || b.authorSorted)}</div>
      <div class="muted" style="font-size:0.74rem">${esc(b.shelf || '')}${b.pages ? ` · ${b.pages} s` : ''}</div>
      <div style="margin-top:auto;display:flex;gap:6px;padding-top:6px">
        <button type="button" class="btn btn--primary btn--sm" data-a="start">Start</button>
        <button type="button" class="btn btn--ghost btn--sm" data-a="table">${b.onReadingTable ? '✓ I leselista' : '+ Leseliste'}</button>
      </div>
    `;
    body.querySelector('.pick-card__title').addEventListener('click', () => openDrawer(b.nr));
    body.querySelector('[data-a="start"]').addEventListener('click', () => startReading(b));
    body.querySelector('[data-a="table"]').addEventListener('click', () => toggleReadingTable(b));
    el.appendChild(body);
    wrap.appendChild(el);
  }
}

function renderVibesSection() {
  const sSel = document.getElementById('vibe-season');
  const mSel = document.getElementById('vibe-mood');
  const tSel = document.getElementById('vibe-tempo');
  if (sSel) sSel.value = state.vibeFilters.season;
  if (mSel) mSel.value = state.vibeFilters.mood;
  if (tSel) tSel.value = state.vibeFilters.tempo;

  const recs = getVibeRecommendations(store.books, { ...state.vibeFilters, limit: 8 });
  state.vibeBooks = recs.map((r) => r.book);

  const meta = document.getElementById('vibes-meta');
  if (meta) {
    const explicitCount = recs.filter((r) => r.vibe.isExplicit).length;
    meta.textContent = recs.length
      ? `${recs.length} forslag (${explicitCount} med egne stikkord, ${recs.length - explicitCount} valgt fra sjanger og tema).`
      : 'Ingen uleste bøker passet med disse valgene.';
  }

  const list = document.getElementById('vibes-list');
  if (!list) return;
  list.innerHTML = '';
  for (const { book, vibe, reason } of recs) {
    const el = document.createElement('article');
    el.className = 'pick-card';
    el.appendChild(createCoverElement(book, { size: 'sm' }));
    const body = document.createElement('div');
    body.className = 'pick-card__body';
    body.innerHTML = `
      <button type="button" class="pick-card__title btn-link">${esc(getDisplayTitle(book))}</button>
      <div class="muted" style="font-size:0.78rem">${esc(book.author || book.authorSorted)}</div>
      <div class="muted" style="font-size:0.74rem">${esc(reason)}${vibe.isExplicit ? ' · Egne stikkord' : ''}</div>
      <div style="margin-top:auto;display:flex;gap:6px;padding-top:6px">
        <button type="button" class="btn btn--primary btn--sm" data-a="start">Start</button>
        <button type="button" class="btn btn--ghost btn--sm" data-a="table">${book.onReadingTable ? '✓ I leselista' : '+ Leseliste'}</button>
      </div>
    `;
    body.querySelector('.pick-card__title').addEventListener('click', () => openDrawer(book.nr));
    body.querySelector('[data-a="start"]').addEventListener('click', () => startReading(book));
    body.querySelector('[data-a="table"]').addEventListener('click', () => toggleReadingTable(book));
    el.appendChild(body);
    list.appendChild(el);
  }
}

function renderWheelSection({ redraw = false } = {}) {
  const canvas = document.getElementById('book-wheel-canvas');
  if (!canvas) return;
  const modeSel = document.getElementById('wheel-mode');
  if (modeSel) modeSel.value = state.wheelMode;

  if (!state.wheelInstance) {
    state.wheelInstance = new BookWheel(canvas, (winner) => showWheelWinner(winner));
  }
  if (redraw || !state.wheelInstance.items.length) {
    const { slices } = buildWheelCandidates(store.books, {
      mode: state.wheelMode,
      vibeBooks: state.vibeBooks,
      maxSlices: 10,
    });
    state.wheelInstance.setItems(slices);
    const winEl = document.getElementById('wheel-winner');
    if (winEl) winEl.hidden = true;
  } else {
    state.wheelInstance.draw();
  }
}

function showWheelWinner(book) {
  const winEl = document.getElementById('wheel-winner');
  if (!winEl || !book) return;
  winEl.hidden = false;
  winEl.innerHTML = '';
  const row = document.createElement('div');
  row.style.display = 'flex';
  row.style.alignItems = 'flex-start';
  row.style.gap = '12px';
  row.appendChild(createCoverElement(book, { size: 'sm' }));
  const info = document.createElement('div');
  info.innerHTML = `
    <p class="eyebrow">Valgt bok</p>
    <h4>${esc(getDisplayTitle(book))}</h4>
    <p class="muted" style="font-size:0.84rem">${esc(book.author || book.authorSorted)}</p>
    <p class="muted" style="font-size:0.78rem">${esc(book.shelf || 'Ukjent hylle')}${book.pages ? ` · ${book.pages} s.` : ''}</p>
  `;
  row.appendChild(info);
  winEl.appendChild(row);

  const acts = document.createElement('div');
  acts.className = 'wheel-winner__actions';
  acts.innerHTML = `
    <button type="button" class="btn btn--primary btn--sm" data-w="start">Start lesing</button>
    <button type="button" class="btn btn--secondary btn--sm" data-w="table">${book.onReadingTable ? '✓ I leselista' : '+ Leseliste'}</button>
    <button type="button" class="btn btn--secondary btn--sm" data-w="open">Åpne detaljer</button>
    <button type="button" class="btn btn--ghost btn--sm" data-w="again">Spinn på nytt</button>
  `;
  acts.querySelector('[data-w="start"]').addEventListener('click', () => startReading(book));
  acts.querySelector('[data-w="table"]').addEventListener('click', () => {
    const cur = store.books.find((x) => x.nr === book.nr) || book;
    toggleReadingTable(cur);
    const fresh = store.books.find((x) => x.nr === book.nr) || cur;
    acts.querySelector('[data-w="table"]').textContent = fresh.onReadingTable ? '✓ I leselista' : '+ Leseliste';
  });
  acts.querySelector('[data-w="open"]').addEventListener('click', () => openDrawer(book.nr));
  acts.querySelector('[data-w="again"]').addEventListener('click', () => state.wheelInstance?.spin());
  winEl.appendChild(acts);
}

/* =====================================================================
   VIEW 2: INNSIKT & EKSPEDISJON
   ===================================================================== */
function renderInsightsView() {
  const scope = store.config.scope;
  const lens = state.insightsLens || store.getActiveProfile();
  document.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('is-active', b.dataset.scope === scope));
  document.querySelectorAll('[data-lens]').forEach((b) => b.classList.toggle('is-active', b.dataset.lens === lens));

  const viewBooks = lens === store.getActiveProfile()
    ? store.books
    : projectCatalogForProfile(store.books, lens);
  const goalVal = lens === 'household'
    ? store.getAnnualGoal('moumi') + store.getAnnualGoal('boubi')
    : store.getAnnualGoal(lens);

  const exp = computeExpedition(viewBooks, goalVal);
  const goalPct = Math.min(100, Math.round((exp.readThisYearCount * 100) / exp.annualGoal));
  const ownedPct = exp.totalPhysicalOwned ? Math.round((exp.totalPhysicalRead * 100) / exp.totalPhysicalOwned) : 0;

  const hhSection = document.getElementById('household-comparison-section');
  if (hhSection) {
    hhSection.hidden = lens !== 'household';
    if (lens === 'household') {
      renderHouseholdComparisonPanel(computeHouseholdComparison(store.books), (nr) => openDrawer(nr));
    }
  }

  const noticeEl = document.getElementById('insights-lens-notice');
  if (noticeEl) {
    const active = store.getActiveProfile();
    if (lens !== active) {
      const lensLabel = lens === 'household' ? 'Samlet (begge)' : (PROFILES[lens]?.fullName || lens);
      noticeEl.textContent = `Viser statistikk for ${lensLabel} — endringer du lagrer gjelder fortsatt din aktive profil (${PROFILES[active].shortName}).`;
      noticeEl.hidden = false;
    } else {
      noticeEl.hidden = true;
    }
  }

  const banner = document.getElementById('goal-banner');
  if (banner) {
    const goalLbl = lens === 'household' ? `Lesinger i ${exp.currentYear} (${goalPct}%)` : `Årsmål ${exp.currentYear} (${goalPct}%)`;
    banner.innerHTML = `
      <div>
        <div class="goal-stat__val">${exp.readThisYearCount} / ${exp.annualGoal}</div>
        <div class="goal-stat__lbl">${goalLbl}</div>
        <div class="goal-bar"><span style="width:${goalPct}%"></span></div>
      </div>
      <div>
        <div class="goal-stat__val">${exp.ownShelfPct}%</div>
        <div class="goal-stat__lbl">Andel fra egne hyller i ${exp.currentYear}</div>
        <div class="goal-bar"><span style="width:${exp.ownShelfPct}%"></span></div>
      </div>
      <div>
        <div class="goal-stat__val">${exp.totalPhysicalRead} / ${exp.totalPhysicalOwned}</div>
        <div class="goal-stat__lbl">Lest av egne hyller (${ownedPct}%)</div>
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

  const jump = (opts) => jumpToLibrary({
    ...opts,
    reader: lens !== store.getActiveProfile() ? lens : '',
  });
  renderInsightsVisuals(viewBooks, scope, {
    onFilterYear: (yr) => jump({ tab: 'read', year: yr, sort: 'dateRead-desc' }),
    onFilterGender: (g) => jump({ gender: g }),
    onFilterDecade: (dec) => jump({ decade: dec }),
    onOpenBook: (nr) => openDrawer(nr),
    onFilterCountry: (c) => jump({ country: c }),
    onFilterLanguagePair: (ol, el) => jump({ origLang: ol, language: el }),
    onFilterMoodTempo: (m, t) => jump({ mood: m, tempo: t }),
    onFilterShelf: (shelf) => jump({ shelf, tab: 'owned' }),
    onSearchAuthor: (name) => jump({ search: name }),
    onSearchText: (q) => jump({ search: q }),
  });
  renderReadingLog(viewBooks, scope);
}

function renderReadingLog(viewBooks, scope) {
  const listEl = document.getElementById('reading-log-list');
  const metaEl = document.getElementById('reading-log-meta');
  if (!listEl) return;
  const log = groupReadingLogByYear(viewBooks, scope);
  if (metaEl) metaEl.textContent = `${log.totalEntries} ${log.totalEntries === 1 ? 'lesing' : 'lesinger'}`;
  if (!log.groups.length) {
    listEl.innerHTML = '<div class="panel-card"><p class="muted">Ingen leste bøker i dette utvalget ennå.</p></div>';
    return;
  }
  listEl.innerHTML = log.groups
    .map((grp, idx) => `
      <details class="reading-log-year"${idx === 0 && grp.year !== null ? ' open' : ''}>
        <summary class="reading-log-year__head">
          <span>${esc(grp.label)}</span>
          <span class="muted">${grp.items.length} ${grp.items.length === 1 ? 'bok' : 'bøker'}</span>
        </summary>
        <div class="reading-log-year__items">
          ${grp.items.map((item) => {
            const title = getDisplayTitle(item.book);
            const author = item.book.author || item.book.authorSorted || 'Ukjent forfatter';
            const readerBadge = item.readerKey ? ` · ${esc(PROFILES[item.readerKey]?.shortName || item.readerKey)}` : '';
            const dateText = !item.endDate ? 'Uten dato' : (item.precision === 'year' ? item.endDate.slice(0, 4) : item.endDate);
            const ratingText = item.rating ? formatStars(item.rating) : '';
            return `<button type="button" class="reading-log-row" data-nr="${item.nr}">
              <span class="reading-log-row__main">
                <span class="reading-log-row__title">${esc(title)}</span>
                <span class="reading-log-row__sub">${esc(author)}${readerBadge}</span>
              </span>
              <span class="reading-log-row__meta">
                <span>${esc(dateText)}</span>
                ${ratingText ? `<span style="color:var(--gold)">${esc(ratingText)}</span>` : ''}
              </span>
            </button>`;
          }).join('')}
        </div>
      </details>
    `)
    .join('');

  listEl.querySelectorAll('.reading-log-row').forEach((btn) => {
    btn.addEventListener('click', () => openDrawer(Number(btn.dataset.nr)));
  });
}

function jumpToLibrary(opts = {}) {
  state.filters = {
    ...DEFAULT_FILTERS,
    shelf: opts.shelf || '',
    genre: opts.genre || '',
    language: opts.language || '',
    country: opts.country || '',
    gender: opts.gender || '',
    status: opts.status || '',
    year: opts.year || '',
    decade: opts.decade !== undefined ? opts.decade : null,
    origLang: opts.origLang || '',
    mood: opts.mood || '',
    tempo: opts.tempo || '',
    reader: opts.reader || '',
  };
  state.libTab = opts.tab || (store.config.scope === 'owned_physical' ? 'owned' : 'all');
  if (opts.sort) state.sort = opts.sort;
  state.search = typeof opts.search === 'string' ? opts.search : '';
  const searchEl = document.getElementById('global-search');
  if (searchEl) searchEl.value = state.search;
  state.libraryLimit = 240;
  saveUiState();
  populateDynamicFacets();
  switchView('library');
}

/* =====================================================================
   VIEW 3: BIBLIOTEKET
   ===================================================================== */
function getFilteredLibraryBooks() {
  let list = state.filters.reader
    ? projectCatalogForProfile(store.books, state.filters.reader)
    : store.books;
  const tab = state.libTab;
  list = list.filter((b) => {
    const lowOwner = (b.ownerStatus || '').toLowerCase();
    if (lowOwner === 'returnert / fjernet' && tab !== 'all') return false;
    if (tab === 'owned') return (lowOwner === 'egen' || lowOwner === 'utlånt') && b.isPhysicalFormat;
    if (tab === 'table') return b.onReadingTable && !isGivenAway(b);
    if (tab === 'unread') return !b.isRead && lowOwner !== 'ønskeliste' && lowOwner !== 'returnert / fjernet' && !isGivenAway(b);
    if (tab === 'read') return b.isRead;
    if (tab === 'loaned') return lowOwner === 'utlånt';
    if (tab === 'given_away') return isGivenAway(b);
    if (tab === 'borrowed') return lowOwner === 'lånt / digitalt' || (!b.isPhysicalFormat && lowOwner !== 'ønskeliste' && !isGivenAway(b));
    if (tab === 'wishlist') return lowOwner === 'ønskeliste';
    return true;
  });

  if (state.filters.shelf) list = list.filter((b) => b.shelf === state.filters.shelf);
  if (state.filters.genre) list = list.filter((b) => b.genre === state.filters.genre);
  if (state.filters.language) list = list.filter((b) => b.editionLanguage === state.filters.language);
  if (state.filters.country) list = list.filter((b) => b.country === state.filters.country);
  if (state.filters.gender) list = list.filter((b) => b.gender === state.filters.gender);
  if (state.filters.status) {
    const st = state.filters.status;
    if (st === 'reading-paused') list = list.filter((b) => isReadingNow(b) || isPausedReading(b));
    else if (st === 'dnf') list = list.filter((b) => (b.readStatus || '').trim().toLowerCase() === 'ikke lest ferdig (dnf)');
    else if (st === 'partner-read') list = list.filter((b) => Boolean(b.partner?.isRead));
    else if (st === 'partner-4plus') list = list.filter((b) => Boolean(b.partner?.isRead && b.partner.rating !== null && b.partner.rating >= 4));
    else if (st === 'both-read') list = list.filter((b) => Boolean(b.readers?.moumi?.isRead && b.readers?.boubi?.isRead));
  }
  if (state.filters.origLang) list = list.filter((b) => b.originalLanguage === state.filters.origLang);
  if (state.filters.mood) list = list.filter((b) => b.moods.includes(state.filters.mood));
  if (state.filters.tempo) list = list.filter((b) => b.tempo === state.filters.tempo);
  if (state.filters.year) {
    const yr = String(state.filters.year);
    list = list.filter((b) =>
      (b.dateRead && b.dateRead.startsWith(yr)) ||
      (b.readEvents && b.readEvents.some((ev) => ev.endDate && ev.endDate.startsWith(yr)))
    );
  }
  if (state.filters.decade !== null) {
    if (state.filters.decade === 'pre1870') {
      list = list.filter((b) => b.year && b.year < 1870);
    } else {
      const d0 = Number(state.filters.decade);
      list = list.filter((b) => b.year && b.year >= d0 && b.year < d0 + 10);
    }
  }
  if (state.search) list = list.filter((b) => matchesSearch(b, state.search));

  const effectiveSort = (state.libTab === 'table' && state.sort === 'nr-asc') ? 'readingList-asc' : state.sort;
  const sortProfile = state.filters.reader && state.filters.reader !== 'household'
    ? state.filters.reader
    : (state.filters.reader === 'household' ? null : store.getActiveProfile());
  list = [...list].sort((a, b) => {
    if (effectiveSort === 'readingList-asc') {
      const aOn = Boolean(a.onReadingTable);
      const bOn = Boolean(b.onReadingTable);
      if (aOn && bOn) return compareReadingListOrder(a, b, sortProfile);
      if (aOn !== bOn) return aOn ? -1 : 1;
      return a.nr - b.nr;
    }
    if (effectiveSort === 'title-asc') return nbCollator.compare(getDisplayTitle(a), getDisplayTitle(b));
    if (effectiveSort === 'author-asc') return nbCollator.compare(a.authorSorted || a.author, b.authorSorted || b.author);
    if (effectiveSort === 'year-desc') return (b.year || 0) - (a.year || 0);
    if (effectiveSort === 'dateRead-desc') return (b.dateRead || '').localeCompare(a.dateRead || '');
    if (effectiveSort === 'rating-desc') return (b.rating || 0) - (a.rating || 0);
    if (effectiveSort === 'partnerRating-desc') {
      return ((b.partner?.rating || 0) - (a.partner?.rating || 0)) ||
        (Number(Boolean(b.partner?.isRead)) - Number(Boolean(a.partner?.isRead))) ||
        nbCollator.compare(getDisplayTitle(a), getDisplayTitle(b));
    }
    if (effectiveSort === 'pages-asc') return (a.pages || 99999) - (b.pages || 99999);
    return a.nr - b.nr;
  });

  return list;
}

const EXCLUDED_DUP_OWNERS = new Set(['gitt bort', 'returnert / fjernet', 'ønskeliste']);

function getDuplicateWorkKey(book) {
  const lowOwner = String(book.ownerStatus || '').trim().toLowerCase();
  if (EXCLUDED_DUP_OWNERS.has(lowOwner)) return '';
  const normAuthor = String(book.authorSorted || book.author || '').trim().toLowerCase();
  const normTitle = String(book.originalTitle || book.editionTitle || '').trim().toLowerCase();
  if (!normAuthor || normAuthor === 'ukjent' || !normTitle || normTitle === 'ukjent') return '';
  return `${normAuthor}|${normTitle}`;
}

function buildDuplicateWorkCounts(books) {
  const counts = new Map();
  for (const b of books || []) {
    const key = getDuplicateWorkKey(b);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function createBookCard(book, { extraButton = null, dupCounts = null, readingListPosMap = null } = {}) {
  const card = document.createElement('article');
  card.className = 'book-card';

  const main = document.createElement('div');
  main.className = 'book-card__main';
  main.tabIndex = 0;
  main.setAttribute('role', 'button');
  main.setAttribute('aria-label', `${getDisplayTitle(book)} av ${book.author || book.authorSorted || 'ukjent forfatter'}`);
  main.appendChild(createCoverElement(book, { size: 'md' }));

  const title = document.createElement('div');
  title.className = 'book-card__title';
  title.textContent = getDisplayTitle(book);
  main.appendChild(title);

  const author = document.createElement('div');
  author.className = 'book-card__author';
  author.textContent = book.author || book.authorSorted || 'Ukjent forfatter';
  main.appendChild(author);

  const meta = document.createElement('div');
  meta.className = 'book-card__meta';
  let statusHtml = '';
  if (isGivenAway(book)) {
    statusHtml = `<span class="status-tag status-tag--given">Gitt bort${book.isRead ? ' · Lest' : ''}</span>`;
  } else if ((book.ownerStatus || '').toLowerCase() === 'utlånt') {
    statusHtml = `<span class="status-tag status-tag--loan">Utlånt${book.loanedTo ? `: ${esc(book.loanedTo)}` : ''}</span>`;
  } else if (isReadingNow(book)) {
    statusHtml = `<span class="status-tag status-tag--reading">${book.isRead ? 'Leser nå · Lest før' : 'Leser nå'}</span>`;
  } else if (isPausedReading(book)) {
    statusHtml = `<span class="status-tag status-tag--reading">${book.isRead ? 'På pause · Lest før' : 'På pause'}</span>`;
  } else if (book.isRead) {
    const rlPos = readingListPosMap?.get(book.nr);
    statusHtml = `<span class="status-tag status-tag--read">${book.onReadingTable ? `Leseliste${rlPos ? ` #${rlPos}` : ''} · ` : ''}Lest${book.readCount && book.readCount > 1 ? ` (${book.readCount}×)` : ''}${book.rating ? ` ${formatStars(book.rating)}` : ''}</span>`;
  } else if (book.onReadingTable) {
    const rlPos = readingListPosMap?.get(book.nr);
    statusHtml = `<span class="status-tag status-tag--reading">Leseliste${rlPos ? ` #${rlPos}` : ''}</span>`;
  } else {
    statusHtml = `<span class="status-tag">${esc(book.pages ? `${book.pages} s` : (book.year || 'Ulest'))}</span>`;
  }
  meta.innerHTML = statusHtml + `<span>${esc(book.shelf ? book.shelf.split('(')[0].trim() : '')}</span>`;
  main.appendChild(meta);

  if (book.partner && book.partnerProfile) {
    const pShort = PROFILES[book.partnerProfile]?.shortName || '';
    if (isReadingNow(book.partner)) {
      const pTag = document.createElement('span');
      pTag.className = 'partner-tag partner-tag--reading';
      pTag.textContent = `${pShort} leser nå${book.partner.isRead ? ' ↻' : ''}`;
      main.appendChild(pTag);
    } else if (book.partner.isRead) {
      const pTag = document.createElement('span');
      pTag.className = 'partner-tag';
      pTag.textContent = `${pShort}: ✓${book.partner.rating ? ` ${formatStars(book.partner.rating)}` : ''}`;
      main.appendChild(pTag);
    }
  }

  if (dupCounts) {
    const dupKey = getDuplicateWorkKey(book);
    const edLang = String(book.editionLanguage || '').trim();
    if (dupKey && (dupCounts.get(dupKey) || 0) >= 2 && edLang && edLang.toLowerCase() !== 'ukjent') {
      const langTag = document.createElement('span');
      langTag.className = 'partner-tag';
      langTag.textContent = edLang;
      main.appendChild(langTag);
    }
  }

  card.appendChild(main);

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

  card.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    openDrawer(book.nr);
  });
  main.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openDrawer(book.nr);
    }
  });
  return card;
}

function renderActiveFilterChips() {
  const wrap = document.getElementById('active-filter-chips');
  if (!wrap) return;
  const chips = [];
  if (state.filters.reader) {
    const rLabel = state.filters.reader === 'household'
      ? 'Samlet'
      : (PROFILES[state.filters.reader]?.shortName || state.filters.reader);
    chips.push({ key: 'reader', label: `Leser: ${rLabel}` });
  }
  if (state.filters.year) chips.push({ key: 'year', label: `Lest år: ${state.filters.year}` });
  if (state.filters.decade !== null) {
    chips.push({ key: 'decade', label: state.filters.decade === 'pre1870' ? 'Før 1870' : `${state.filters.decade}-årene` });
  }
  if (state.filters.origLang) chips.push({ key: 'origLang', label: `Original: ${state.filters.origLang}` });
  if (state.filters.mood) chips.push({ key: 'mood', label: `Stemning: ${formatMoodLabel(state.filters.mood)}` });
  if (state.filters.tempo) chips.push({ key: 'tempo', label: `Tempo: ${formatTempoLabel(state.filters.tempo)}` });
  if (state.filters.status) {
    const partnerShort = PROFILES[store.getActiveProfile() === 'moumi' ? 'boubi' : 'moumi']?.shortName || 'samboer';
    const STATUS_LABELS = {
      'reading-paused': 'Status: Leser nå / På pause',
      'dnf': 'Status: DNF',
      'partner-read': `Lest av ${partnerShort}`,
      'partner-4plus': `4–5 ★ fra ${partnerShort}`,
      'both-read': 'Lest av begge',
    };
    chips.push({ key: 'status', label: STATUS_LABELS[state.filters.status] || state.filters.status });
  }
  if (state.search) chips.push({ key: 'search', label: `Søk: "${state.search}"` });

  wrap.innerHTML = '';
  wrap.hidden = chips.length === 0;
  for (const ch of chips) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-chip';
    btn.innerHTML = `${esc(ch.label)} <span aria-hidden="true">×</span>`;
    btn.addEventListener('click', () => {
      if (ch.key === 'search') {
        state.search = '';
        const inp = document.getElementById('global-search');
        if (inp) inp.value = '';
      } else if (ch.key === 'decade') {
        state.filters.decade = null;
      } else {
        state.filters[ch.key] = '';
      }
      saveUiState();
      populateDynamicFacets();
      renderLibrary();
    });
    wrap.appendChild(btn);
  }
}

function renderLibrary() {
  document.querySelectorAll('[data-tab]').forEach((t) => {
    const active = t.dataset.tab === state.libTab;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('[data-libmode]').forEach((m) => {
    const active = m.dataset.libmode === state.libMode;
    m.classList.toggle('is-active', active);
    m.setAttribute('aria-pressed', String(active));
  });

  renderActiveFilterChips();
  const list = getFilteredLibraryBooks();
  const dupCounts = buildDuplicateWorkCounts(store.books);
  const posProfile = state.filters.reader && state.filters.reader !== 'household'
    ? state.filters.reader
    : store.getActiveProfile();
  const readingListPosMap = getReadingListPositionMap(posProfile);
  const meta = document.getElementById('library-result-meta');
  if (meta) meta.textContent = `Viser ${Math.min(list.length, state.libMode === 'gallery' ? state.libraryLimit : list.length)} av ${list.length} treff (${store.books.length} totalt)`;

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
    const cardOpts = state.libTab === 'loaned'
      ? (b) => ({ dupCounts, readingListPosMap, extraButton: { label: 'Levert tilbake ✓', onClick: () => markLoanReturned(b) } })
      : () => ({ dupCounts, readingListPosMap });
    for (const b of list.slice(0, state.libraryLimit)) grid.appendChild(createBookCard(b, cardOpts(b)));
    container.appendChild(grid);
    if (list.length > state.libraryLimit) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn btn--secondary btn--load-more';
      moreBtn.textContent = `Vis flere (${list.length - state.libraryLimit} gjenstår)`;
      moreBtn.addEventListener('click', () => {
        state.libraryLimit += 240;
        renderLibrary();
      });
      container.appendChild(moreBtn);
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
      for (const b of items) grid.appendChild(createBookCard(b, { dupCounts, readingListPosMap }));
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
          <tr data-nr="${b.nr}" tabindex="0" role="button">
            <td>${b.nr > 0 ? b.nr : 'Ny'}</td>
            <td><strong>${esc(getDisplayTitle(b))}</strong>${b.editionTitle && b.originalTitle && b.editionTitle !== b.originalTitle ? `<br><small class="muted">${esc(b.originalTitle)}</small>` : ''}</td>
            <td>${esc(b.author || b.authorSorted)}</td>
            <td>${esc(b.shelf)}</td>
            <td>${b.year || ''}</td>
            <td>${esc(b.country === 'Ukjent' ? '' : b.country)}</td>
            <td>${isReadingNow(b) ? (b.isRead ? 'Leser nå (lest før)' : 'Leser nå') : (isPausedReading(b) ? (b.isRead ? 'På pause (lest før)' : 'På pause') : (b.isRead ? `Lest${b.readCount && b.readCount > 1 ? ` (${b.readCount}×)` : ''}` : esc(b.readStatus || 'Ulest')))}</td>
            <td>${b.rating ? formatStars(b.rating) : ''}</td>
          </tr>`).join('')}
        </tbody>
      </table>`;
    wrap.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => openDrawer(Number(tr.dataset.nr)));
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrawer(Number(tr.dataset.nr)); }
      });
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
    'invalid-isbn': 'Ugyldig ISBN',
    'isbn-lang-mismatch': 'Engelsk ISBN på ikke-engelsk utgave',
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
             <button type="button" class="btn btn--secondary btn--sm" data-c="given">Gitt bort</button>`
          : ''}
        <button type="button" class="btn btn--ghost btn--sm" data-c="edit">Rediger / Fyll inn</button>
        <button type="button" class="btn btn--ghost btn--sm" data-c="delete" style="color:var(--terra)">Slett rad</button>
      </div>
    `;
    const expTitle = book.editionTitle || book.originalTitle;
    row.querySelector('[data-c="own"]')?.addEventListener('click', () => store.patchBook(book.nr, { ownerStatus: 'Egen' }, expTitle));
    row.querySelector('[data-c="borrowed"]')?.addEventListener('click', () => store.patchBook(book.nr, { ownerStatus: 'Lånt / Digitalt' }, expTitle));
    row.querySelector('[data-c="given"]')?.addEventListener('click', () => store.patchBook(book.nr, { ownerStatus: 'Gitt bort' }, expTitle));
    row.querySelector('[data-c="edit"]')?.addEventListener('click', () => openEditModal(book));
    row.querySelector('[data-c="delete"]')?.addEventListener('click', () => openRemoveBookModal(book));
    wrap.appendChild(row);
  }
}

/* =====================================================================
   ACTIONS, DRAWER & MODALS
   ===================================================================== */
async function startReading(book) {
  const patch = { readStatus: 'Leser nå' };
  if ((book.isRead && !isPausedReading(book) && !isReadingNow(book)) || !book.dateStarted) {
    patch.dateStarted = getTodayOsloISO();
  }
  if (book.onReadingTable) {
    patch.onReadingTable = false;
    if (store.getActiveProfile() === 'moumi' && /^lesebord\b/i.test(book.rawLoanOrTable || '')) {
      patch.rawLoanOrTable = '';
    }
  }
  return store.patchBook(book.nr, patch, book.editionTitle || book.originalTitle, null, { queueOffline: true });
}

async function cancelReread(book) {
  return store.patchBook(
    book.nr,
    { readStatus: 'Lest', dateStarted: '' },
    book.editionTitle || book.originalTitle,
    null,
    { queueOffline: true }
  );
}

function getReadingListPositionMap(profile = store.getActiveProfile()) {
  const ordered = getOrderedReadingList(store.books, { profile });
  const map = new Map();
  ordered.forEach((b, idx) => map.set(b.nr, idx + 1));
  return map;
}

function addBookToReadingList(book, { silent = false } = {}) {
  const p = store.getActiveProfile();
  const allOnList = getOrderedReadingList(store.books, { profile: p, includeReadingNow: true });
  if (allOnList.some((x) => x.nr === book.nr)) {
    return { ok: true, alreadyOnList: true };
  }
  const hasUnranked = allOnList.some((x) => {
    const r = x.readers?.[p] || x;
    return !Number.isFinite(r.readingTableRank) || r.readingTableRank < 1;
  });
  const updates = [];
  let nextRank = 1;
  if (hasUnranked) {
    allOnList.forEach((item, i) => {
      updates.push({ nr: item.nr, onReadingTable: true, readingTableRank: i + 1 });
    });
    nextRank = allOnList.length + 1;
  } else {
    const maxRank = allOnList.reduce((m, x) => {
      const r = x.readers?.[p] || x;
      return Math.max(m, Number(r.readingTableRank) || 0);
    }, 0);
    nextRank = maxRank + 1;
  }
  updates.push({ nr: book.nr, onReadingTable: true, readingTableRank: nextRank });
  const res = store.updateReadingListRanks(updates, { profile: p });
  if (!silent && res.ok) {
    const visIdx = getOrderedReadingList(store.books, { profile: p }).findIndex((x) => x.nr === book.nr);
    const posLabel = visIdx >= 0 ? visIdx + 1 : nextRank;
    showToast(`La «${getDisplayTitle(book)}» til i leselista (#${posLabel}).`, 'success');
  }
  return res;
}

function restoreBookToReadingListIndex(nr, targetIndex) {
  const p = store.getActiveProfile();
  const targetBook = store.books.find((x) => x.nr === nr);
  if (!targetBook) return;
  const cur = getOrderedReadingList(store.books, { profile: p, includeReadingNow: true })
    .filter((x) => x.nr !== nr);
  const clamped = Math.max(0, Math.min(targetIndex, cur.length));
  cur.splice(clamped, 0, targetBook);
  const updates = [];
  cur.forEach((item, i) => {
    const r = item.readers?.[p] || item;
    if (formatReadingTableCell(true, i + 1) !== formatReadingTableCell(r.onReadingTable, r.readingTableRank)) {
      updates.push({ nr: item.nr, onReadingTable: true, readingTableRank: i + 1 });
    }
  });
  if (updates.length) store.updateReadingListRanks(updates, { profile: p });
}

function removeBookFromReadingList(book, { withUndo = true } = {}) {
  const p = store.getActiveProfile();
  const prevOrdered = getOrderedReadingList(store.books, { profile: p, includeReadingNow: true });
  const prevIdx = prevOrdered.findIndex((x) => x.nr === book.nr);
  const clearLegacyTable = p === 'moumi' && /^lesebord\b/i.test(book.rawLoanOrTable || '');
  const res = store.updateReadingListRanks(
    [{ nr: book.nr, onReadingTable: false, readingTableRank: null, clearLegacyTable }],
    { profile: p }
  );
  if (withUndo && res.ok) {
    showToast(`«${getDisplayTitle(book)}» fjernet fra leselista.`, 'info', {
      label: 'Angre',
      durationMs: 7000,
      onClick: () => restoreBookToReadingListIndex(book.nr, Math.max(0, prevIdx)),
    });
  }
  return res;
}

function moveReadingListItem(nr, direction) {
  const p = store.getActiveProfile();
  const visible = getOrderedReadingList(store.books, { profile: p, includeReadingNow: false });
  const idx = visible.findIndex((x) => x.nr === nr);
  if (idx === -1) return;
  const targetIdx = direction === 'top' ? 0 : (direction === 'up' ? idx - 1 : idx + 1);
  if (targetIdx < 0 || targetIdx >= visible.length || targetIdx === idx) return;

  const [moved] = visible.splice(idx, 1);
  visible.splice(targetIdx, 0, moved);

  const activeOnTable = getOrderedReadingList(store.books, { profile: p, includeReadingNow: true })
    .filter((b) => isReadingNow(b.readers?.[p] || b));
  const combined = [...visible, ...activeOnTable];

  const updates = [];
  combined.forEach((item, i) => {
    const r = item.readers?.[p] || item;
    if (formatReadingTableCell(true, i + 1) !== formatReadingTableCell(r.onReadingTable, r.readingTableRank)) {
      updates.push({ nr: item.nr, onReadingTable: true, readingTableRank: i + 1 });
    }
  });
  if (updates.length) {
    store.updateReadingListRanks(updates, { profile: p });
  }
  const nextBtn =
    document.querySelector(`#reading-table-list [data-rl-nr="${nr}"][data-rl-act="${direction}"]:not(:disabled)`) ||
    document.querySelector(`#reading-table-list [data-rl-nr="${nr}"][data-rl-act]:not(:disabled)`);
  nextBtn?.focus();
}

function renderReadingListSection() {
  const active = store.getActiveProfile();
  const partner = active === 'moumi' ? 'boubi' : 'moumi';
  const myList = getOrderedReadingList(store.books, { profile: active });
  const partnerList = getOrderedReadingList(store.books, { profile: partner });
  const myPosMap = new Map(myList.map((b, i) => [b.nr, i + 1]));
  const viewingPartner = state.readingListLens === 'partner';
  const shownList = viewingPartner ? partnerList : myList;

  const selfBtn = document.getElementById('btn-rllens-self');
  const partnerBtn = document.getElementById('btn-rllens-partner');
  if (selfBtn) {
    selfBtn.textContent = `Min liste (${myList.length})`;
    selfBtn.classList.toggle('is-active', !viewingPartner);
    selfBtn.setAttribute('aria-pressed', String(!viewingPartner));
  }
  if (partnerBtn) {
    partnerBtn.textContent = `${PROFILES[partner].shortName} (${partnerList.length})`;
    partnerBtn.classList.toggle('is-active', viewingPartner);
    partnerBtn.setAttribute('aria-pressed', String(viewingPartner));
  }

  const metaEl = document.getElementById('reading-table-meta');
  if (metaEl) {
    if (viewingPartner) {
      metaEl.textContent = `Viser ${PROFILES[partner].fullName} sin leseliste${partnerList.length ? ` (${partnerList.length} ${partnerList.length === 1 ? 'bok' : 'bøker'})` : ''}`;
    } else {
      metaEl.textContent = myList.length
        ? `${myList.length} ${myList.length === 1 ? 'bok' : 'bøker'} i prioritert rekkefølge`
        : 'Planlegg hva du vil lese fremover';
    }
  }

  const listEl = document.getElementById('reading-table-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  if (!shownList.length) {
    const empty = document.createElement('div');
    empty.className = 'panel-card reading-list-empty';
    if (viewingPartner) {
      empty.innerHTML = `<p class="muted">${esc(PROFILES[partner].shortName)} har ingen bøker i leselista ennå.</p>`;
    } else {
      empty.innerHTML = `
        <p class="muted">Leselista di er tom — legg til bøker du vil lese videre, og flytt dem opp og ned i rekkefølge.</p>
        <button type="button" class="btn btn--secondary btn--sm" id="btn-empty-rl-add">+ Legg til bok</button>
      `;
      empty.querySelector('#btn-empty-rl-add')?.addEventListener('click', () => openReadingListPickerModal());
    }
    listEl.appendChild(empty);
    return;
  }

  shownList.forEach((b, idx) => {
    const pos = idx + 1;
    const row = document.createElement('article');
    row.className = 'reading-list-row';
    row.setAttribute('role', 'listitem');

    const rankEl = document.createElement('span');
    rankEl.className = `reading-list-row__rank${idx === 0 ? ' is-top' : ''}`;
    rankEl.setAttribute('aria-label', `Plass ${pos}`);
    rankEl.textContent = String(pos);
    row.appendChild(rankEl);

    row.appendChild(createCoverElement(b, { size: 'xs' }));

    const main = document.createElement('div');
    main.className = 'reading-list-row__main';
    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'reading-list-row__title btn-link';
    titleBtn.textContent = getDisplayTitle(b);
    titleBtn.addEventListener('click', () => openDrawer(b.nr));
    main.appendChild(titleBtn);

    const sub = document.createElement('div');
    sub.className = 'reading-list-row__sub';
    const subParts = [b.author || b.authorSorted || 'Ukjent forfatter'];
    if (b.shelf) subParts.push(b.shelf.split('(')[0].trim());
    if (b.pages) subParts.push(`${b.pages} s.`);
    sub.textContent = subParts.join(' · ');
    main.appendChild(sub);

    const tags = document.createElement('div');
    tags.className = 'reading-list-row__tags';
    const activeReader = b.readers?.[active] || b;
    const partnerReader = b.readers?.[partner];
    const isLoaned = (b.ownerStatus || '').toLowerCase() === 'utlånt';
    if (isPausedReading(viewingPartner ? partnerReader : activeReader)) {
      tags.insertAdjacentHTML('beforeend', '<span class="status-tag status-tag--reading">På pause</span>');
    }
    if ((viewingPartner ? partnerReader : activeReader)?.isRead) {
      tags.insertAdjacentHTML('beforeend', '<span class="status-tag status-tag--read">Gjenlesing</span>');
    }
    if (isLoaned) {
      tags.insertAdjacentHTML('beforeend', `<span class="status-tag status-tag--loan">Utlånt${b.loanedTo ? `: ${esc(b.loanedTo)}` : ''}</span>`);
    }
    if (!viewingPartner && partnerReader) {
      const pShort = PROFILES[partner].shortName;
      if (partnerReader.onReadingTable) {
        tags.insertAdjacentHTML('beforeend', `<span class="partner-tag">Også i ${esc(pShort)}s liste</span>`);
      } else if (partnerReader.isRead) {
        tags.insertAdjacentHTML('beforeend', `<span class="partner-tag">${esc(pShort)}: ✓${partnerReader.rating ? ` ${esc(formatStars(partnerReader.rating))}` : ''}</span>`);
      }
    }
    if (tags.children.length) main.appendChild(tags);
    row.appendChild(main);

    const actions = document.createElement('div');
    actions.className = 'reading-list-row__actions';

    if (!viewingPartner) {
      const moveWrap = document.createElement('div');
      moveWrap.className = 'reading-list-row__move';
      const displayTitleEsc = esc(getDisplayTitle(b));
      if (idx >= 2) {
        moveWrap.insertAdjacentHTML(
          'beforeend',
          `<button type="button" class="icon-btn icon-btn--sm" data-rl-nr="${b.nr}" data-rl-act="top" title="Flytt øverst" aria-label="Flytt ${displayTitleEsc} øverst">⤒</button>`
        );
      }
      moveWrap.insertAdjacentHTML(
        'beforeend',
        `<button type="button" class="icon-btn icon-btn--sm" data-rl-nr="${b.nr}" data-rl-act="up" ${idx === 0 ? 'disabled' : ''} title="Flytt opp" aria-label="Flytt ${displayTitleEsc} opp">↑</button>` +
        `<button type="button" class="icon-btn icon-btn--sm" data-rl-nr="${b.nr}" data-rl-act="down" ${idx === shownList.length - 1 ? 'disabled' : ''} title="Flytt ned" aria-label="Flytt ${displayTitleEsc} ned">↓</button>`
      );
      moveWrap.querySelector('[data-rl-act="top"]')?.addEventListener('click', () => moveReadingListItem(b.nr, 'top'));
      moveWrap.querySelector('[data-rl-act="up"]')?.addEventListener('click', () => moveReadingListItem(b.nr, 'up'));
      moveWrap.querySelector('[data-rl-act="down"]')?.addEventListener('click', () => moveReadingListItem(b.nr, 'down'));
      actions.appendChild(moveWrap);

      if (!isLoaned) {
        const startBtn = document.createElement('button');
        startBtn.type = 'button';
        startBtn.className = 'btn btn--primary btn--sm';
        startBtn.dataset.rlAct = 'start';
        startBtn.textContent = isPausedReading(activeReader) ? 'Fortsett' : (activeReader.isRead ? 'Les på nytt' : 'Start');
        startBtn.addEventListener('click', () => startReading(b));
        actions.appendChild(startBtn);
      }

      const remBtn = document.createElement('button');
      remBtn.type = 'button';
      remBtn.className = 'icon-btn icon-btn--sm reading-list-row__remove';
      remBtn.dataset.rlAct = 'remove';
      remBtn.title = 'Fjern fra leselista';
      remBtn.setAttribute('aria-label', `Fjern ${getDisplayTitle(b)} fra leselista`);
      remBtn.textContent = '✕';
      remBtn.addEventListener('click', () => removeBookFromReadingList(b));
      actions.appendChild(remBtn);
    } else {
      const myPos = myPosMap.get(b.nr);
      if (myPos) {
        const badge = document.createElement('span');
        badge.className = 'status-tag status-tag--read';
        badge.textContent = `✓ I din liste (#${myPos})`;
        actions.appendChild(badge);
      } else {
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn btn--secondary btn--sm';
        addBtn.dataset.rlAct = 'add-mine';
        addBtn.textContent = '+ I min liste';
        addBtn.addEventListener('click', () => addBookToReadingList(b));
        actions.appendChild(addBtn);
      }
    }

    row.appendChild(actions);
    listEl.appendChild(row);
  });
}

function openReadingListPickerModal() {
  const active = store.getActiveProfile();
  const partner = active === 'moumi' ? 'boubi' : 'moumi';
  const partnerShort = PROFILES[partner].shortName;
  let mode = 'unread-owned';
  let query = '';

  openModal(`Legg til i leselista (${PROFILES[active].shortName})`, (body) => {
    body.innerHTML = `
      <div class="reading-picker">
        <input type="search" id="rl-picker-search" class="reading-picker__search" placeholder="Søk tittel, forfatter eller hylle…" autocomplete="off" />
        <div class="filter-chips" id="rl-picker-chips" style="margin-bottom:0">
          <button type="button" class="chip is-active" data-rlfilter="unread-owned" aria-pressed="true">Uleste i egne hyller</button>
          <button type="button" class="chip" data-rlfilter="partner-fav" aria-pressed="false">Lest av ${esc(partnerShort)}</button>
          <button type="button" class="chip" data-rlfilter="all" aria-pressed="false">Hele katalogen</button>
        </div>
        <p class="muted" id="rl-picker-meta" style="font-size:0.78rem"></p>
        <div id="rl-picker-list" class="reading-picker-list"></div>
        <div class="form-actions" style="margin-top:4px">
          <button type="button" class="btn btn--primary" id="btn-rl-picker-done">Ferdig</button>
        </div>
      </div>
    `;

    const searchEl = body.querySelector('#rl-picker-search');
    const metaEl = body.querySelector('#rl-picker-meta');
    const listEl = body.querySelector('#rl-picker-list');

    const renderPickerList = () => {
      const myPosMap = getReadingListPositionMap(active);
      let pool = store.books.filter((b) => {
        if (isGivenAway(b)) return false;
        const lowOwner = (b.ownerStatus || '').toLowerCase();
        if (lowOwner === 'returnert / fjernet') return false;
        if (isReadingNow(b)) return false;
        if (mode === 'unread-owned') {
          return !b.isRead && lowOwner === 'egen' && Boolean(b.isPhysicalFormat);
        }
        if (mode === 'partner-fav') {
          return Boolean(b.partner?.isRead);
        }
        return true;
      });
      if (query.trim()) {
        pool = pool.filter((b) => matchesSearch(b, query));
      }
      pool.sort((a, b) => {
        const aOn = myPosMap.has(a.nr) ? 1 : 0;
        const bOn = myPosMap.has(b.nr) ? 1 : 0;
        if (aOn !== bOn) return aOn - bOn;
        if (Boolean(a.isRead) !== Boolean(b.isRead)) return a.isRead ? 1 : -1;
        return nbCollator.compare(getDisplayTitle(a), getDisplayTitle(b));
      });

      const shown = pool.slice(0, 30);
      if (metaEl) {
        metaEl.textContent = pool.length
          ? `Viser ${shown.length} av ${pool.length} bøker — nye bøker legges nederst i leselista.`
          : 'Ingen bøker matcher søket.';
      }
      listEl.innerHTML = '';
      for (const b of shown) {
        const row = document.createElement('div');
        row.className = 'mini-rec';
        row.appendChild(createCoverElement(b, { size: 'xs' }));

        const info = document.createElement('div');
        info.className = 'mini-rec__info';
        info.tabIndex = 0;
        info.setAttribute('role', 'button');
        const partnerBadge = b.partner?.isRead
          ? ` · ${partnerShort}: ✓${b.partner.rating ? ` ${formatStars(b.partner.rating)}` : ''}`
          : '';
        info.innerHTML = `
          <div class="mini-rec__title">${esc(getDisplayTitle(b))}</div>
          <div class="mini-rec__sub">${esc(b.author || b.authorSorted || 'Ukjent')}${b.shelf ? ` · ${esc(b.shelf.split('(')[0].trim())}` : ''}${b.pages ? ` · ${b.pages} s.` : ''}${esc(partnerBadge)}</div>
        `;
        const openFromPicker = () => {
          const opener = state.lastFocusEl;
          document.getElementById('modal-backdrop').hidden = true;
          updateBodyModalLock();
          if (history.state?.bokillaLayer === 'modal') {
            try { history.replaceState({ bokillaLayer: 'drawer' }, ''); } catch { /* ignore */ }
          }
          openDrawer(b.nr, true);
          state.lastFocusEl = opener;
        };
        info.addEventListener('click', openFromPicker);
        info.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFromPicker(); }
        });

        const pos = myPosMap.get(b.nr);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn btn--sm ${pos ? 'btn--ghost' : 'btn--secondary'}`;
        btn.dataset.pickerNr = String(b.nr);
        btn.textContent = pos ? `✓ Nr. ${pos} · Fjern` : '+ Legg til';
        btn.addEventListener('click', () => {
          const fresh = store.books.find((x) => x.nr === b.nr) || b;
          if (fresh.onReadingTable) {
            removeBookFromReadingList(fresh, { withUndo: false });
          } else {
            addBookToReadingList(fresh, { silent: true });
          }
          renderPickerList();
        });

        row.appendChild(info);
        row.appendChild(btn);
        listEl.appendChild(row);
      }
    };

    searchEl.addEventListener('input', () => {
      query = searchEl.value;
      renderPickerList();
    });
    body.querySelectorAll('#rl-picker-chips .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        mode = ch.dataset.rlfilter;
        body.querySelectorAll('#rl-picker-chips .chip').forEach((x) => {
          const on = x.dataset.rlfilter === mode;
          x.classList.toggle('is-active', on);
          x.setAttribute('aria-pressed', String(on));
        });
        renderPickerList();
      });
    });
    body.querySelector('#btn-rl-picker-done').addEventListener('click', () => closeModal());
    renderPickerList();
  });
}

async function toggleReadingTable(book) {
  if (book.onReadingTable) {
    return removeBookFromReadingList(book);
  }
  return addBookToReadingList(book);
}

function updateBodyModalLock() {
  const drawerOpen = !document.getElementById('drawer-backdrop').hidden;
  const modalOpen = !document.getElementById('modal-backdrop').hidden;
  document.body.classList.toggle('modal-open', drawerOpen || modalOpen);
}

function openDrawer(nr, fromHistory = false) {
  const book = store.books.find((b) => b.nr === nr);
  if (!book) return;
  if (!fromHistory && state.activeBookNr === null) {
    state.lastFocusEl = document.activeElement;
    try { history.pushState({ bokillaLayer: 'drawer' }, ''); } catch { /* ignore */ }
  }
  state.activeBookNr = nr;
  renderDrawer(book);
  document.getElementById('drawer-backdrop').hidden = false;
  updateBodyModalLock();
  document.getElementById('btn-close-drawer')?.focus();
}

function closeDrawer(fromPopState = false) {
  if (document.getElementById('drawer-backdrop').hidden) return;
  state.activeBookNr = null;
  document.getElementById('drawer-backdrop').hidden = true;
  updateBodyModalLock();
  if (!fromPopState && history.state?.bokillaLayer === 'drawer') {
    try { history.back(); } catch { /* ignore */ }
  }
  if (document.getElementById('modal-backdrop').hidden && state.lastFocusEl?.focus) {
    state.lastFocusEl.focus();
    state.lastFocusEl = null;
  }
}

function renderDrawer(book) {
  const wrap = document.getElementById('drawer-content');
  const displayTitle = getDisplayTitle(book);
  const showOrig = book.originalTitle && book.originalTitle !== displayTitle;
  const loanLabel =
    book.ownerStatus.toLowerCase() === 'utlånt'
      ? (book.loanedTo ? `Utlånt til ${book.loanedTo}${book.loanDate ? ` (${book.loanDate})` : ''}${book.loanNote ? ` – ${book.loanNote}` : ''}` : 'Utlånt (ukjent låntaker)')
      : book.ownerStatus;

  wrap.innerHTML = '';
  if (state.view === 'library' && state.filters.reader && state.filters.reader !== store.getActiveProfile()) {
    const activeShort = PROFILES[store.getActiveProfile()]?.shortName || store.getActiveProfile();
    wrap.insertAdjacentHTML(
      'beforeend',
      `<p class="muted" style="font-size:0.82rem;margin-bottom:8px">Viser status for aktiv profil (${esc(activeShort)}).</p>`
    );
  }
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
      ${isRereading(book)
        ? `<span class="status-tag status-tag--reading">${esc(book.readStatus)} (gjenlesing)</span>
           <span class="status-tag status-tag--read">Lest tidligere${book.readCount && book.readCount > 1 ? ` (${book.readCount}×)` : ''}</span>`
        : `<span class="status-tag ${book.isRead ? 'status-tag--read' : 'status-tag--reading'}">${book.isRead ? `Lest${book.readCount && book.readCount > 1 ? ` (${book.readCount}×)` : ''}` : esc(book.readStatus || 'Ulest')}</span>`}
      ${book.rating ? `<span class="status-tag" style="color:var(--gold)">${formatStars(book.rating)}</span>` : ''}
      ${book.onReadingTable ? (() => {
        const pos = getReadingListPositionMap(store.getActiveProfile()).get(book.nr);
        return `<span class="status-tag status-tag--reading">I leselista${pos ? ` (#${pos})` : ''}</span>`;
      })() : ''}
      ${isGivenAway(book) ? '<span class="status-tag status-tag--given">Gitt bort</span>' : ''}
      ${(book.ownerStatus || '').toLowerCase() === 'utlånt' ? `<span class="status-tag status-tag--loan">Utlånt${book.loanedTo ? `: ${esc(book.loanedTo)}` : ''}</span>` : ''}
    </div>
  `;
  hero.appendChild(info);
  wrap.appendChild(hero);

  const actions = document.createElement('div');
  actions.className = 'drawer-actions';
  const lowOwner = (book.ownerStatus || '').toLowerCase();
  const canLoan = (lowOwner === 'egen' || lowOwner === 'utlånt') && book.isPhysicalFormat;
  const lowStatus = (book.readStatus || '').toLowerCase();
  actions.innerHTML = `
    ${!isReadingNow(book) ? `<button class="btn btn--primary" data-a="start">${isPausedReading(book) ? 'Fortsett lesing' : (book.isRead ? 'Les på nytt' : 'Start lesing')}</button>` : ''}
    ${isReadingNow(book) ? '<button class="btn btn--secondary" data-a="pause">Sett på pause</button>' : ''}
    <button class="btn btn--primary" data-a="finish">${isRereading(book) ? 'Ferdig gjenlest ✓' : (book.isRead ? 'Logg gjenlesing ✓' : 'Ferdiglest ✓')}</button>
    ${!isGivenAway(book) ? `<button class="btn btn--secondary" data-a="table">${book.onReadingTable ? 'Fjern fra leselista' : '+ Leseliste'}</button>` : ''}
    ${isRereading(book) ? '<button class="btn btn--ghost" data-a="cancel-reread">Avbryt gjenlesing</button>' : ''}
    ${!book.isRead && lowStatus !== 'ikke lest ferdig (dnf)' ? '<button class="btn btn--ghost" data-a="dnf">DNF</button>' : ''}
    ${canLoan ? `<button class="btn btn--ghost" data-a="loan">${lowOwner === 'utlånt' ? 'Levert tilbake ✓' : 'Lån ut…'}</button>` : ''}
    ${lowOwner === 'utlånt' ? '<button class="btn btn--ghost" data-a="edit-loan">Endre lån</button>' : ''}
    ${isGivenAway(book) ? '<button class="btn btn--secondary" data-a="restore-shelf">Legg tilbake i hylla</button>' : ''}
    <button class="btn btn--ghost" data-a="edit">Rediger</button>
    <button class="btn btn--ghost" data-a="remove" style="color:var(--terra)">Gi bort / Slett…</button>
  `;
  actions.querySelector('[data-a="start"]')?.addEventListener('click', () => startReading(book));
  actions.querySelector('[data-a="pause"]')?.addEventListener('click', () => {
    store.patchBook(book.nr, { readStatus: 'På pause' }, book.editionTitle || book.originalTitle, null, { queueOffline: true });
  });
  actions.querySelector('[data-a="finish"]').addEventListener('click', () => openFinishModal(book));
  actions.querySelector('[data-a="table"]')?.addEventListener('click', () => toggleReadingTable(book));
  actions.querySelector('[data-a="cancel-reread"]')?.addEventListener('click', () => cancelReread(book));
  actions.querySelector('[data-a="dnf"]')?.addEventListener('click', () => {
    store.patchBook(book.nr, { readStatus: 'Ikke lest ferdig (DNF)' }, book.editionTitle || book.originalTitle, null, { queueOffline: true });
  });
  actions.querySelector('[data-a="loan"]')?.addEventListener('click', () => {
    if (lowOwner === 'utlånt') markLoanReturned(book);
    else openLoanModal(book, false);
  });
  actions.querySelector('[data-a="edit-loan"]')?.addEventListener('click', () => openLoanModal(book, true));
  actions.querySelector('[data-a="restore-shelf"]')?.addEventListener('click', () => {
    store.patchBook(book.nr, { ownerStatus: 'Egen' }, book.editionTitle || book.originalTitle);
  });
  actions.querySelector('[data-a="edit"]').addEventListener('click', () => openEditModal(book));
  actions.querySelector('[data-a="remove"]').addEventListener('click', () => openRemoveBookModal(book));
  wrap.appendChild(actions);

  if (book.partner && book.partnerProfile) {
    const pName = PROFILES[book.partnerProfile]?.fullName || 'Samboer';
    const p = book.partner;
    const parts = [];
    if (isReadingNow(p) || isPausedReading(p)) parts.push(p.readStatus);
    if (p.isRead) parts.push(`Lest${p.readCount && p.readCount > 1 ? ` (${p.readCount}×)` : ''}${p.dateRead ? ` (${p.dateRead})` : ''}`);
    else if (p.readStatus && !isReadingNow(p) && !isPausedReading(p)) parts.push(p.readStatus);
    if (!parts.length) parts.push('Ulest');
    if (p.rating) parts.push(formatStars(p.rating));
    if (p.onReadingTable) {
      const partnerPos = getReadingListPositionMap(book.partnerProfile).get(book.nr);
      parts.push(`I leselista${partnerPos ? ` (#${partnerPos})` : ''}`);
    }
    wrap.insertAdjacentHTML(
      'beforeend',
      `<div class="drawer-partner-box">
        <strong>${esc(pName)}:</strong> ${esc(parts.join(' · '))}
        ${p.readingNote ? `<div class="muted" style="margin-top:4px;white-space:pre-line">${esc(p.readingNote)}</div>` : ''}
      </div>`
    );
  }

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
  if (document.getElementById('modal-backdrop').hidden) {
    if (document.getElementById('drawer-backdrop').hidden) {
      state.lastFocusEl = document.activeElement;
    }
    try { history.pushState({ bokillaLayer: 'modal' }, ''); } catch { /* ignore */ }
  }
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = '';
  renderBodyFn(body);
  document.getElementById('modal-backdrop').hidden = false;
  updateBodyModalLock();
  const firstInput = body.querySelector('input, select, textarea, button');
  if (firstInput) firstInput.focus();
  else document.getElementById('btn-close-modal')?.focus();
}

function closeModal(fromPopState = false) {
  const backdrop = document.getElementById('modal-backdrop');
  if (backdrop.hidden) return;
  backdrop.hidden = true;
  updateBodyModalLock();
  if (!fromPopState && history.state?.bokillaLayer === 'modal') {
    try { history.back(); } catch { /* ignore */ }
  }
  if (!document.getElementById('drawer-backdrop').hidden) {
    document.getElementById('btn-close-drawer')?.focus();
  } else if (state.lastFocusEl?.focus) {
    state.lastFocusEl.focus();
    state.lastFocusEl = null;
  }
}

function openFinishModal(book) {
  const { moods: initMoods, tempo: initTempo, extraTags: initExtra } = parseTagsAndMood(book.tagsRaw);
  const selectedMoods = new Set(initMoods);
  let selectedTempo = initTempo || '';
  const allMoods = [...new Set([...PRESET_MOODS, ...initMoods])];

  openModal(`${book.isRead ? 'Ferdig gjenlest' : 'Ferdiglest'}: ${getDisplayTitle(book)}`, (body) => {
    body.innerHTML = `
      <form id="finish-form" class="form-grid">
        <div class="span-2">
          <label class="check-inline" style="margin-bottom:8px">
            <input type="checkbox" name="noDate" id="finish-no-date" />
            Lest tidligere (uten dato — påvirker ikke årsmål eller tidslinje)
          </label>
          <label>Dato lest<input type="date" name="dateRead" value="${getTodayOsloISO()}" required /></label>
        </div>
        <label class="span-2">Vurdering (kvartstjerner)
          <div class="star-picker">
            <input type="range" name="rating" min="0" max="5" step="0.25" value="${book.rating || 0}" />
            <strong id="finish-rating-val">${book.rating ? formatStars(book.rating) : 'Ikke satt'}</strong>
          </div>
        </label>
        <div class="span-2">
          <small class="muted"><strong>Stemning</strong></small>
          <div class="filter-chips" id="finish-moods" style="margin-top:6px">
            ${allMoods.map((m) => `<button type="button" class="chip ${selectedMoods.has(m) ? 'is-active' : ''}" data-m="${esc(m)}" aria-pressed="${selectedMoods.has(m)}">${esc(formatMoodLabel(m))}</button>`).join('')}
          </div>
        </div>
        <div class="span-2">
          <small class="muted"><strong>Tempo</strong></small>
          <div class="filter-chips" id="finish-tempos" style="margin-top:6px">
            ${PRESET_TEMPOS.map((t) => `<button type="button" class="chip ${selectedTempo === t ? 'is-active' : ''}" data-t="${t}" aria-pressed="${selectedTempo === t}">${esc(formatTempoLabel(t))}</button>`).join('')}
          </div>
        </div>
        <label class="span-2">Egne tags (kommaseparert, f.eks. høst, klassiker)
          <input type="text" name="extraTags" value="${esc(initExtra.join(', '))}" placeholder="Valgfritt" />
        </label>
        <label class="span-2">Lese-notat
          <textarea name="readingNote" rows="2" placeholder="Kort inntrykk eller sitat…">${esc(book.readingNote || '')}</textarea>
        </label>
        <div class="span-2 form-actions">
          <button type="button" class="btn btn--ghost" id="btn-cancel-finish">Avbryt</button>
          <button type="submit" class="btn btn--primary" id="btn-submit-finish">Lagre ferdiglest ✓</button>
        </div>
      </form>
    `;

    const noDateChk = body.querySelector('#finish-no-date');
    const dateInput = body.querySelector('[name="dateRead"]');
    noDateChk.addEventListener('change', () => {
      dateInput.disabled = noDateChk.checked;
      dateInput.required = !noDateChk.checked;
      if (noDateChk.checked) dateInput.value = '';
      else if (!dateInput.value) dateInput.value = getTodayOsloISO();
    });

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
        const on = ch.classList.toggle('is-active');
        ch.setAttribute('aria-pressed', String(on));
      });
    });

    body.querySelectorAll('#finish-tempos .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        const t = ch.dataset.t;
        selectedTempo = selectedTempo === t ? '' : t;
        body.querySelectorAll('#finish-tempos .chip').forEach((x) => {
          const on = x.dataset.t === selectedTempo;
          x.classList.toggle('is-active', on);
          x.setAttribute('aria-pressed', String(on));
        });
      });
    });

    body.querySelector('#btn-cancel-finish').addEventListener('click', () => closeModal());
    body.querySelector('#finish-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = body.querySelector('#btn-submit-finish');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Lagrer…';

      const chosenDate = noDateChk.checked ? '' : (dateInput.value || getTodayOsloISO());
      const preservedDate = noDateChk.checked && book.isRead && book.dateRead ? book.dateRead : chosenDate;
      const newRating = Number(rInput.value);
      const customTags = body.querySelector('[name="extraTags"]').value
        .split(',').map((s) => s.trim()).filter(Boolean);
      const nextTags = formatTagsAndMood([...selectedMoods], selectedTempo || null, customTags);
      const newNote = body.querySelector('[name="readingNote"]').value.trim();

      const prevSnapshot = {
        isRead: book.isRead,
        readStatus: book.readStatus || '',
        dateRead: book.dateRead || '',
        dateStarted: book.dateStarted || '',
        rating: book.rating ?? '',
        readCount: book.readCount ?? '',
        tagsRaw: book.tagsRaw || '',
        readingNote: book.readingNote || '',
        onReadingTable: Boolean(book.onReadingTable),
        readingTableRank: book.readingTableRank ?? null,
      };

      const dirty = {
        isRead: true,
        readStatus: 'Lest',
        dateRead: preservedDate,
        dateStarted: '',
      };
      const expectedKeys = [];
      if (book.onReadingTable) {
        dirty.onReadingTable = false;
        if (store.getActiveProfile() === 'moumi' && /^lesebord\b/i.test(book.rawLoanOrTable || '')) {
          dirty.rawLoanOrTable = '';
        }
      }
      if (newRating !== (book.rating || 0)) dirty.rating = newRating === 0 ? '' : newRating;
      if (nextTags !== book.tagsRaw) {
        dirty.tagsRaw = nextTags;
        expectedKeys.push('tagsRaw');
      }
      if (newNote !== (book.readingNote || '').trim()) dirty.readingNote = newNote;

      const activeProfile = store.getActiveProfile();
      const expectedRaw = expectedKeys.length ? buildExpectedRaw(book, expectedKeys, activeProfile) : {};
      const res = await store.patchBook(
        book.nr,
        dirty,
        book.editionTitle || book.originalTitle,
        { finishTransition: true, startDate: book.dateStarted || '', endDate: chosenDate, explicitReread: Boolean(book.isRead) },
        { queueOffline: true, ...(Object.keys(expectedRaw).length ? { expectedRaw } : {}) }
      );
      if (res && res.ok) {
        closeModal();
        showToast(
          res.queued
            ? `«${getDisplayTitle(book)}» markert som lest (lagt i offline-kø).`
            : `«${getDisplayTitle(book)}» markert som lest!`,
          res.queued ? 'info' : 'success',
          {
            label: 'Angre',
            onClick: () => store.patchBook(
              res.newNr ?? book.nr,
              prevSnapshot,
              book.editionTitle || book.originalTitle,
              null,
              { queueOffline: true }
            ),
          }
        );
      } else {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Lagre ferdiglest ✓';
      }
    });
  });
}

async function markLoanReturned(book) {
  const prevLoan = book.loanRaw || '';
  const prevLegacy = /^utlånt\s*:/i.test(book.rawLoanOrTable || '') ? book.rawLoanOrTable : null;
  const patch = { ownerStatus: 'Egen', loanRaw: '' };
  if (prevLegacy !== null) patch.rawLoanOrTable = '';
  const res = await store.patchBook(
    book.nr,
    patch,
    book.editionTitle || book.originalTitle,
    null,
    { expectedRaw: buildExpectedRaw(book, ['ownerStatus', 'loanRaw'], store.getActiveProfile()) }
  );
  if (res && res.ok) {
    showToast(`«${getDisplayTitle(book)}» er markert levert tilbake.`, 'success', {
      label: 'Angre',
      onClick: () => {
        const undo = { ownerStatus: 'Utlånt', loanRaw: prevLoan };
        if (prevLegacy !== null) undo.rawLoanOrTable = prevLegacy;
        store.patchBook(book.nr, undo, book.editionTitle || book.originalTitle);
      },
    });
  }
}

function openLoanModal(book, editExisting = false) {
  if (!editExisting && book.ownerStatus.toLowerCase() === 'utlånt') {
    markLoanReturned(book);
    return;
  }
  openModal(`${editExisting ? 'Endre utlån' : 'Lån ut'}: ${getDisplayTitle(book)}`, (body) => {
    body.innerHTML = `
      <form id="loan-form" class="form-grid">
        <label class="span-2">Utlånt til (navn)<input name="borrower" list="borrower-datalist" value="${esc(book.loanedTo || '')}" required placeholder="F.eks. Marte" /></label>
        <label class="span-2">Dato utlånt<input name="date" type="date" value="${esc(book.loanDate || getTodayOsloISO())}" /></label>
        <label class="span-2">Kommentar (valgfritt)<input name="note" value="${esc(book.loanNote || '')}" placeholder="F.eks. Lånt på hyttetur" /></label>
        <div class="span-2 form-actions">
          <button type="button" class="btn btn--ghost" id="btn-cancel-loan">Avbryt</button>
          <button type="submit" class="btn btn--primary" id="btn-submit-loan">${editExisting ? 'Oppdater utlån' : 'Marker som utlånt'}</button>
        </div>
      </form>
    `;
    body.querySelector('#btn-cancel-loan').addEventListener('click', () => closeModal());
    body.querySelector('#loan-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = body.querySelector('#btn-submit-loan');
      btn.disabled = true;
      btn.textContent = 'Lagrer…';
      const name = body.querySelector('[name="borrower"]').value.trim();
      const d = body.querySelector('[name="date"]').value || getTodayOsloISO();
      const note = body.querySelector('[name="note"]').value.trim();
      const res = await store.patchBook(
        book.nr,
        { ownerStatus: 'Utlånt', loanRaw: formatLoanString(name, d, note) },
        book.editionTitle || book.originalTitle,
        null,
        { expectedRaw: buildExpectedRaw(book, ['ownerStatus', 'loanRaw'], store.getActiveProfile()) }
      );
      if (res && res.ok) closeModal();
      else {
        btn.disabled = false;
        btn.textContent = editExisting ? 'Oppdater utlån' : 'Marker som utlånt';
      }
    });
  });
}

function openRemoveBookModal(book) {
  const m = book.readers?.moumi;
  const bb = book.readers?.boubi;
  const hasHistory = Boolean(m?.isRead || bb?.isRead || m?.rating || bb?.rating || m?.readingNote || bb?.readingNote);
  const expTitle = book.editionTitle || book.originalTitle;

  openModal(`Gi bort eller slett: ${getDisplayTitle(book)}`, (body) => {
    body.innerHTML = `
      <div class="remove-choices">
        <div class="remove-choice-card">
          <h4>📦 Gitt bort / ute av samlingen (behold lesehistorikk)</h4>
          <p class="muted" style="font-size:0.84rem">Boka tas bort fra bokhyllene og forslag/lykkehjul, men all lesehistorikk, datoer og stjernevurderinger for både Moumi og Boubi beholdes i statistikken.</p>
          <label>Valgfritt notat (f.eks. hvem som fikk den)<input type="text" id="give-away-note" placeholder="F.eks. Gitt bort til Anders" /></label>
          <div class="form-actions" style="justify-content:flex-start">
            <button type="button" class="btn btn--primary" id="btn-mark-given" ${isGivenAway(book) ? 'disabled' : ''}>${isGivenAway(book) ? 'Allerede merket som gitt bort' : 'Merk som gitt bort'}</button>
          </div>
        </div>

        <div class="remove-choice-card remove-choice-card--danger">
          <h4>🗑️ Slett permanent fra Google Sheets</h4>
          <p class="muted" style="font-size:0.84rem">Fjerner hele raden fra <code>Bokkatalog</code>. Bruk dette for feilregistreringer eller duplikater.</p>
          ${hasHistory ? `
            <p style="font-size:0.84rem;color:var(--terra);font-weight:600">Advarsel: ${m?.isRead && bb?.isRead ? 'Både Moumi og Boubi' : (m?.isRead ? 'Moumi' : 'Boubi')} har registrert lesehistorikk eller vurdering på denne boka! Vurder «Merk som gitt bort» over i stedet.</p>
            <label class="check-inline" style="font-size:0.84rem">
              <input type="checkbox" id="confirm-perm-delete" />
              Jeg vil slette raden og all lesehistorikk permanent
            </label>
          ` : ''}
          <div class="form-actions" style="justify-content:flex-start">
            <button type="button" class="btn btn--danger" id="btn-perm-delete" ${hasHistory ? 'disabled' : ''}>Slett bok permanent</button>
          </div>
        </div>
      </div>
    `;

    const giveBtn = body.querySelector('#btn-mark-given');
    giveBtn?.addEventListener('click', async () => {
      giveBtn.disabled = true;
      giveBtn.textContent = 'Lagrer…';
      const noteText = body.querySelector('#give-away-note').value.trim();
      const prevOwner = book.ownerStatus;
      const prevLoan = book.loanRaw || '';
      const prevNotes = book.notes || '';
      const patch = { ownerStatus: 'Gitt bort', loanRaw: '' };
      if (book.onReadingTable) patch.onReadingTable = false;
      if (noteText) {
        const entry = /^gitt bort/i.test(noteText) ? noteText : `Gitt bort: ${noteText}`;
        patch.notes = prevNotes ? `${prevNotes}\n${entry}` : entry;
      }
      const res = await store.patchBook(
        book.nr,
        patch,
        expTitle,
        null,
        { expectedRaw: buildExpectedRaw(book, ['ownerStatus', 'loanRaw'], store.getActiveProfile()) }
      );
      if (res && res.ok) {
        closeModal();
        showToast(`«${getDisplayTitle(book)}» er merket som gitt bort (historikk bevart).`, 'success', {
          label: 'Angre',
          durationMs: 9000,
          onClick: () => store.patchBook(book.nr, { ownerStatus: prevOwner, loanRaw: prevLoan, notes: prevNotes }, expTitle),
        });
      } else {
        giveBtn.disabled = false;
        giveBtn.textContent = 'Merk som gitt bort';
      }
    });

    const delBtn = body.querySelector('#btn-perm-delete');
    const chk = body.querySelector('#confirm-perm-delete');
    if (chk && delBtn) {
      chk.addEventListener('change', () => {
        delBtn.disabled = !chk.checked;
      });
    }
    delBtn?.addEventListener('click', async () => {
      const hadDrawer = !document.getElementById('drawer-backdrop').hidden;
      delBtn.disabled = true;
      delBtn.textContent = 'Sletter…';
      const res = await store.deleteBook(book.nr, expTitle);
      if (res && res.ok) {
        document.getElementById('modal-backdrop').hidden = true;
        document.getElementById('drawer-backdrop').hidden = true;
        state.activeBookNr = null;
        updateBodyModalLock();
        if (state.lastFocusEl?.focus) {
          state.lastFocusEl.focus();
          state.lastFocusEl = null;
        }
        if (history.state?.bokillaLayer === 'modal') {
          try { history.go(hadDrawer ? -2 : -1); } catch { /* ignore */ }
        }
        showToast(`Slettet «${getDisplayTitle(book)}» fra katalogen.`, 'info', res.deletedRaw ? {
          label: 'Angre',
          durationMs: 11000,
          onClick: () => store.restoreDeletedBook(res.deletedRaw),
        } : null);
      } else {
        delBtn.disabled = hasHistory && !chk?.checked;
        delBtn.textContent = 'Slett bok permanent';
      }
    });
  });
}

function openEditModal(book) {
  const activeProfile = store.getActiveProfile();
  const OWNER_OPTS = ['Egen', 'Utlånt', 'Gitt bort', 'Ønskeliste', 'Lånt / Digitalt', 'Bibliotekeksemplar (sjekk)', 'Returnert / Fjernet'];
  const GENDER_OPTS = ['Ukjent', 'Kvinne', 'Mann', 'Ikke-binær', 'Flere / Antologi'];
  const FORMAT_OPTS = ['Paperback', 'Hardcover', 'Digital', 'Lydbok'];
  const STATUS_OPTS = ['', 'Ulest', 'Leser nå', 'På pause', 'Lest', 'Ikke lest ferdig (DNF)'];

  const personalFields = [
    ['readStatus', 'Lesestatus', 'select', STATUS_OPTS],
    ['dateStarted', 'Dato startet', 'date'],
    ['dateRead', 'Dato lest', 'date'],
    ['rating', 'Vurdering (0–5)', 'number', { min: 0, max: 5, step: 0.25 }],
    ['readCount', 'Antall ganger lest', 'number', { min: 0, max: 99, step: 1 }],
    ['readingNote', 'Lese-notat', 'textarea'],
  ];

  const sharedFields = [
    ['editionTitle', 'Tittel (på utgaven)', 'text'],
    ['originalTitle', 'Originaltittel (valgfritt, ved oversettelse)', 'text'],
    ['author', 'Forfatter / Redaktør', 'text'],
    ['authorSorted', 'Forfatter (Etternavn, Fornavn)', 'text'],
    ['shelf', 'Hylle / Plassering', 'text', 'shelf-datalist'],
    ['ownerStatus', 'Eierstatus', 'select', OWNER_OPTS],
    ['genre', 'Hovedsjanger', 'text', 'genre-datalist'],
    ['subtheme', 'Undertema / Stikkord', 'text'],
    ['editionLanguage', 'Språk (utgave)', 'text', 'lang-datalist'],
    ['originalLanguage', 'Originalspråk', 'text', 'lang-datalist'],
    ['gender', 'Forfatterkjønn', 'select', GENDER_OPTS],
    ['country', 'Opprinnelsesland', 'text', 'country-datalist'],
    ['publisher', 'Forlag', 'text'],
    ['year', 'Utgivelsesår', 'number', { min: 1000, max: 2100, step: 1 }],
    ['pages', 'Sidetall', 'number', { min: 1, max: 10000, step: 1 }],
    ['format', 'Format', 'select', FORMAT_OPTS],
    ['isbn', 'ISBN', 'text'],
    ['coverUrl', 'Omslag-URL (http/https)', 'url'],
    ['tagsRaw', 'Tags / Stemning (felles)', 'text'],
    ['notes', 'Notater / Beskrivelse (felles)', 'textarea'],
  ];

  const editable = [...personalFields, ...sharedFields];
  const renderField = ([k, lbl, type, extra]) => {
    const val = book[k] ?? '';
    if (type === 'textarea') {
      return `<label class="span-2">${lbl}<textarea name="${k}" rows="2">${esc(val)}</textarea></label>`;
    }
    if (type === 'select') {
      const opts = [...extra];
      const cur = String(val);
      if (cur && !opts.includes(cur)) opts.push(cur);
      return `<label>${lbl}<select name="${k}">${opts.map((o) => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(o || '(blank)')}</option>`).join('')}</select></label>`;
    }
    if (type === 'number' && extra) {
      return `<label>${lbl}<input name="${k}" type="number" min="${extra.min}" max="${extra.max}" step="${extra.step}" value="${esc(val)}" /></label>`;
    }
    const listAttr = typeof extra === 'string' ? ` list="${extra}"` : '';
    return `<label>${lbl}<input name="${k}" type="${type}"${listAttr} value="${esc(val)}" /></label>`;
  };

  openModal(`Rediger: ${getDisplayTitle(book)}`, (body) => {
    const form = document.createElement('form');
    form.className = 'form-grid';
    form.innerHTML =
      `<h4 class="form-section-title span-2">Personlig lesing (${esc(PROFILES[activeProfile].fullName)})</h4>` +
      `<label class="check-inline span-2"><input type="checkbox" name="isRead" ${book.isRead ? 'checked' : ''} />Har lest boka tidligere (kan kombineres med «Leser nå» eller «På pause» ved gjenlesing)</label>` +
      personalFields.map(renderField).join('') +
      `<h4 class="form-section-title span-2">Felles bokinformasjon (deles av Moumi &amp; Boubi)</h4>` +
      sharedFields.map(renderField).join('') +
      `<div id="edit-loan-fields" class="span-2 form-grid"${book.ownerStatus.toLowerCase() === 'utlånt' ? '' : ' hidden'}>
        <label>Utlånt til (navn)<input name="loanBorrower" type="text" list="borrower-datalist" value="${esc(book.loanedTo || '')}" placeholder="F.eks. Marte" /></label>
        <label>Dato utlånt<input name="loanDate" type="date" value="${esc(book.loanDate || getTodayOsloISO())}" /></label>
        <label class="span-2">Utlånskommentar (valgfritt)<input name="loanNote" type="text" value="${esc(book.loanNote || '')}" placeholder="F.eks. Lånt på hyttetur" /></label>
      </div>` +
      `<div class="span-2 form-actions"><button type="button" class="btn btn--ghost" id="btn-cancel-edit">Avbryt</button><button type="submit" class="btn btn--primary" id="btn-submit-edit">Lagre endringer</button></div>`;

    const isReadInput = form.querySelector('input[name="isRead"]');
    const statusSelect = form.querySelector('select[name="readStatus"]');
    const ownerSelect = form.querySelector('select[name="ownerStatus"]');
    const loanBox = form.querySelector('#edit-loan-fields');
    const borrowerInput = form.querySelector('input[name="loanBorrower"]');
    const loanDateInput = form.querySelector('input[name="loanDate"]');
    const loanNoteInput = form.querySelector('input[name="loanNote"]');
    const syncLoanVisibility = () => {
      const isLoaned = ownerSelect?.value === 'Utlånt';
      if (loanBox) loanBox.hidden = !isLoaned;
      if (borrowerInput) borrowerInput.required = isLoaned;
    };
    ownerSelect?.addEventListener('change', syncLoanVisibility);
    syncLoanVisibility();

    if (isReadInput && statusSelect) {
      statusSelect.addEventListener('change', () => {
        const v = statusSelect.value;
        if (v === 'Lest') isReadInput.checked = true;
        else if (v === 'Ulest' || v === '') isReadInput.checked = false;
      });
      isReadInput.addEventListener('change', () => {
        if (!isReadInput.checked && statusSelect.value === 'Lest') {
          statusSelect.value = '';
        }
      });
    }

    form.querySelector('#btn-cancel-edit').addEventListener('click', () => closeModal());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const effStart = form.querySelector('[name="dateStarted"]').value.trim();
      const effRead = form.querySelector('[name="dateRead"]').value.trim();
      const curStatus = (statusSelect?.value || '').trim().toLowerCase();
      if (effStart && effRead && effStart > effRead && curStatus !== 'leser nå' && curStatus !== 'på pause') {
        showToast('«Dato startet» kan ikke være etter «Dato lest».', 'error');
        form.querySelector('[name="dateStarted"]').focus();
        return;
      }

      const dirty = {};
      if (isReadInput && isReadInput.checked !== Boolean(book.isRead)) {
        dirty.isRead = isReadInput.checked;
      }
      for (const [k, , type] of editable) {
        let rawNew = form.querySelector(`[name="${k}"]`).value.trim();
        if (k === 'coverUrl') rawNew = rawNew.replace(/^http:\/\//i, 'https://');
        const prev = book[k] === null || book[k] === undefined ? '' : String(book[k]).trim();
        if (rawNew !== prev) {
          dirty[k] = type === 'number' ? (rawNew === '' ? '' : Number(rawNew)) : rawNew;
        }
      }
      const nextOwner = (ownerSelect?.value || '').trim();
      if (nextOwner === 'Utlånt') {
        const bName = (borrowerInput?.value || '').trim();
        if (!bName) {
          showToast('Skriv inn hvem boka er utlånt til.', 'error');
          borrowerInput?.focus();
          return;
        }
        const nextLoanRaw = formatLoanString(
          bName,
          loanDateInput?.value || getTodayOsloISO(),
          (loanNoteInput?.value || '').trim()
        );
        if (nextLoanRaw !== (book.loanRaw || '')) {
          dirty.loanRaw = nextLoanRaw;
        }
      } else {
        if (book.loanRaw) dirty.loanRaw = '';
        if (/^utlånt\s*:/i.test(book.rawLoanOrTable || '')) dirty.rawLoanOrTable = '';
      }
      if (!Object.keys(dirty).length) {
        closeModal();
        showToast('Ingen endringer å lagre.', 'info');
        return;
      }

      const submitBtn = form.querySelector('#btn-submit-edit');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Lagrer…';

      const expectedRaw = buildExpectedRaw(book, Object.keys(dirty), activeProfile);
      const res = await store.patchBook(book.nr, dirty, book.editionTitle || book.originalTitle, null, { expectedRaw });
      if (res && res.ok) {
        closeModal();
      } else {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Lagre endringer';
      }
    });
    body.appendChild(form);
  });
}

function openBingoModal(sq) {
  openModal(`Hylle-bingo: ${sq.title}`, (body) => {
    if (sq.done && sq.matchedReadBook) {
      body.innerHTML = `<p><strong>Fullført med</strong> <em>${esc(getDisplayTitle(sq.matchedReadBook))}</em>${sq.matchedReadBook.dateRead ? ` (${esc(sq.matchedReadBook.dateRead)})` : ''}.</p>`;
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
      info.tabIndex = 0;
      info.setAttribute('role', 'button');
      info.innerHTML = `<div class="mini-rec__title">${esc(getDisplayTitle(b))}</div><div class="mini-rec__sub">${esc(b.author || b.authorSorted)} · ${esc(b.shelf)}</div>`;
      info.addEventListener('click', () => {
        const opener = state.lastFocusEl;
        document.getElementById('modal-backdrop').hidden = true;
        updateBodyModalLock();
        if (history.state?.bokillaLayer === 'modal') {
          try { history.replaceState({ bokillaLayer: 'drawer' }, ''); } catch { /* ignore */ }
        }
        openDrawer(b.nr, true);
        state.lastFocusEl = opener;
      });
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--secondary btn--sm';
      btn.textContent = b.onReadingTable ? '✓ I leselista' : '+ Leseliste';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const cur = store.books.find((x) => x.nr === b.nr) || b;
        await toggleReadingTable(cur);
        const fresh = store.books.find((x) => x.nr === b.nr) || cur;
        btn.textContent = fresh.onReadingTable ? '✓ I leselista' : '+ Leseliste';
        btn.disabled = false;
      });
      row.appendChild(info);
      row.appendChild(btn);
      list.appendChild(row);
    }
    body.appendChild(list);
  });
}

function openSettingsModal() {
  const cfg = store.config;
  const activeProfile = store.getActiveProfile();
  openModal('Innstillinger & Google Sheets-kobling', (body) => {
    body.innerHTML = `
      <form id="settings-form" class="form-grid">
        <label class="span-2">Aktiv leserprofil på denne enheten
          <select name="activeProfile">
            <option value="moumi" ${activeProfile === 'moumi' ? 'selected' : ''}>Moumi – Thomas</option>
            <option value="boubi" ${activeProfile === 'boubi' ? 'selected' : ''}>Boubi – Emanuele</option>
          </select>
        </label>
        <label>Årsmål – Moumi (bøker)
          <input name="goalMoumi" type="number" min="1" max="500" value="${store.getAnnualGoal('moumi')}" />
        </label>
        <label>Årsmål – Boubi (bøker)
          <input name="goalBoubi" type="number" min="1" max="500" value="${store.getAnnualGoal('boubi')}" />
        </label>
        <label class="span-2">Google Apps Script Nettapp-URL (slutter på /exec)
          <input name="apiUrl" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(cfg.apiUrl)}" />
        </label>
        <label class="span-2">Bokilla-nøkkel (minst 24 tegn, fra menyen Bokilla → Vis / Generer nøkkel)
          <input name="token" type="password" value="${esc(cfg.token)}" />
        </label>
        <label class="span-2">Tema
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
      <div id="pwa-section" class="pwa-status-box" style="margin-top:14px"></div>
    `;

    const pwaSec = body.querySelector('#pwa-section');
    if (pwaSec) {
      const renderPwaBox = async () => {
        const swCtrl = Boolean(navigator.serviceWorker?.controller);
        let manifestOk = false;
        try {
          const mr = await fetch('./manifest.webmanifest', { cache: 'no-store' });
          manifestOk = mr.ok;
        } catch {
          manifestOk = false;
        }
        const statusLine = `Versjon: ${APP_VERSION} · Manifest: ${manifestOk ? 'OK' : 'feil'} · Offline-motor: ${swCtrl ? 'aktiv' : 'laster'}`;
        if (isStandalonePwa()) {
          pwaSec.innerHTML = `<strong>✓ Mobil-app (PWA)</strong><span class="muted">${esc(statusLine)}</span><span class="muted">Bokilla kjører allerede som installert app på denne enheten.</span><div class="pwa-status-box__actions"><button type="button" class="btn btn--ghost btn--sm" id="btn-reset-cache">Tving full oppdatering</button></div>`;
        } else if (deferredInstallPrompt) {
          pwaSec.innerHTML = `<strong>Mobil-app (PWA)</strong><span class="muted">${esc(statusLine)}</span><span class="muted">Klar til å installeres som egen app uten nettleserfelt.</span><div class="pwa-status-box__actions"><button type="button" class="btn btn--primary btn--sm" id="btn-settings-install">📲 Installer Bokilla som app</button><button type="button" class="btn btn--ghost btn--sm" id="btn-reset-cache">Tving full oppdatering</button></div>`;
          pwaSec.querySelector('#btn-settings-install')?.addEventListener('click', async () => {
            await triggerInstallPwa();
            closeModal();
          });
        } else {
          pwaSec.innerHTML = `<strong>Mobil-app (PWA)</strong><span class="muted">${esc(statusLine)}</span><span class="muted">Hvis Chrome ikke viser installasjonsknappen ennå, trykk <strong>Tving full oppdatering</strong> nedenfor, og åpne siden i en vanlig Chrome-fane (ikke Inkognito eller inne i en annen app).</span><div class="pwa-status-box__actions"><button type="button" class="btn btn--secondary btn--sm" id="btn-reset-cache">Tving full oppdatering</button></div>`;
        }
        pwaSec.querySelector('#btn-reset-cache')?.addEventListener('click', () => clearAppCacheAndReload());
      };
      renderPwaBox();
    }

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
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bokilla-backup-${getTodayOsloISO()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    body.querySelector('#settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const apiUrl = body.querySelector('[name="apiUrl"]').value.trim();
      const token = body.querySelector('[name="token"]').value.trim();
      const nextProfile = body.querySelector('[name="activeProfile"]').value === 'boubi' ? 'boubi' : 'moumi';
      const goalMoumi = Math.max(1, Number(body.querySelector('[name="goalMoumi"]').value) || 35);
      const goalBoubi = Math.max(1, Number(body.querySelector('[name="goalBoubi"]').value) || 25);
      const theme = body.querySelector('[name="theme"]').value === 'dark' ? 'dark' : 'light';

      if ((apiUrl && !token) || (!apiUrl && token)) {
        showToast('Fyll ut både Nettapp-URL og Bokilla-nøkkel (eller tøm begge).', 'error');
        return;
      }
      if (apiUrl && !isValidAppsScriptUrl(apiUrl)) {
        showToast('URL må være en gyldig Google Apps Script /exec-lenke.', 'error');
        return;
      }
      if (token && token.length < 24) {
        showToast('Nøkkelen må være minst 24 tegn.', 'error');
        return;
      }

      applyTheme(theme);
      store.saveConfig({
        apiUrl,
        token,
        annualGoal: goalMoumi,
        annualGoals: { moumi: goalMoumi, boubi: goalBoubi },
        theme,
      });
      store.setActiveProfile(nextProfile);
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

  let searchSeq = 0;
  let wikidataSeq = 0;
  const ensureReqId = () => {
    if (!form.dataset.reqId) {
      form.dataset.reqId = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return form.dataset.reqId;
  };
  ensureReqId();

  const runSearch = async (query) => {
    if (!query) return;
    const seq = ++searchSeq;
    resultsEl.innerHTML = '<p class="muted">Søker i Nasjonalbiblioteket, Open Library og Google Books…</p>';
    const hits = await searchBooksOnline(query);
    if (seq !== searchSeq) return;
    const warnHtml = hits.warnings?.length
      ? `<p class="muted" style="font-size:0.8rem;color:var(--terra)">${esc(hits.warnings.join(' · '))}</p>`
      : '';
    if (!hits.length) {
      resultsEl.innerHTML = `${warnHtml}<p class="muted">Ingen treff — fyll inn feltene manuelt nedenfor.</p>`;
      return;
    }
    resultsEl.innerHTML = warnHtml;
    const clearFields = ['editionTitle', 'originalTitle', 'author', 'authorSorted', 'publisher', 'year', 'editionLanguage', 'pages', 'isbn', 'coverUrl', 'notes'];
    for (const h of hits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lookup-item';
      btn.innerHTML = `
        ${h.coverUrl ? `<img src="${esc(h.coverUrl)}" alt="" referrerpolicy="no-referrer" />` : '<div style="width:42px;height:62px;background:var(--bg-elevated);border-radius:4px"></div>'}
        <div style="min-width:0">
          <strong style="display:block;font-size:0.86rem">${esc(h.editionTitle)}</strong>
          <small class="muted">${esc(h.author)} · ${esc(h.year || '')} · ${esc(h.source)}</small>
        </div>
      `;
      btn.addEventListener('click', async () => {
        for (const k of clearFields) {
          const el = form.querySelector(`[name="${k}"]`);
          if (el) el.value = h[k] ? h[k] : '';
        }
        checkDup();
        // Enrich author gender/country/original language via Wikidata (with race guard & non-destructive fill)
        if (h.author) {
          const wdSeq = ++wikidataSeq;
          const wd = await lookupAuthorWikidata(h.author);
          if (wdSeq !== wikidataSeq) return;
          const gEl = form.querySelector('[name="gender"]');
          if (wd.gender && gEl && (!gEl.value || gEl.value === 'Ukjent')) gEl.value = wd.gender;
          const cEl = form.querySelector('[name="country"]');
          if (wd.country && cEl && !cEl.value.trim()) cEl.value = wd.country;
          const olEl = form.querySelector('[name="originalLanguage"]');
          if (wd.originalLanguage && olEl && !olEl.value.trim()) olEl.value = wd.originalLanguage;
        }
        showToast('Hentet bok- og forfatterdetaljer!', 'success');
      });
      resultsEl.appendChild(btn);
    }
  };

  document.getElementById('btn-lookup-search').addEventListener('click', () => runSearch(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(input.value); } });

  const scanBtn = document.getElementById('btn-scan-barcode');
  scanBtn.addEventListener('click', async () => {
    if (state.stopScanner) return;
    scanBtn.disabled = true;
    const box = document.getElementById('scanner-box');
    const video = document.getElementById('scanner-video');
    const container = document.getElementById('qr-reader-fallback');
    const status = document.getElementById('scanner-status');
    box.hidden = false;
    status.textContent = 'Skanner etter strekkode (EAN-13 / ISBN)…';
    const ctrl = { stop: null };
    state.stopScanner = async () => {
      if (ctrl.stop) await ctrl.stop();
      scanBtn.disabled = false;
    };
    const stopFn = await startBarcodeScanner(
      container,
      video,
      (code) => {
        state.stopScanner = null;
        scanBtn.disabled = false;
        box.hidden = true;
        input.value = code;
        showToast(`Skannet ISBN: ${code}`, 'success');
        runSearch(code);
      },
      (errMsg) => {
        state.stopScanner = null;
        scanBtn.disabled = false;
        status.textContent = errMsg;
        showToast(errMsg, 'error');
        input.focus();
      },
      ctrl
    );
    if (!ctrl.stop) ctrl.stop = stopFn;
  });

  document.getElementById('btn-stop-scanner').addEventListener('click', async () => {
    if (state.stopScanner) {
      await state.stopScanner();
      state.stopScanner = null;
    }
    scanBtn.disabled = false;
    document.getElementById('scanner-box').hidden = true;
  });

  form.querySelectorAll('input').forEach((inp) => inp.addEventListener('blur', checkDup));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
    const origTxt = submitBtn.textContent;
    submitBtn.textContent = 'Lagrer…';

    try {
      const fd = new FormData(form);
      const fields = {
        editionTitle: String(fd.get('editionTitle') || '').trim(),
        originalTitle: String(fd.get('originalTitle') || '').trim(),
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
        coverUrl: String(fd.get('coverUrl') || '').trim().replace(/^http:\/\//i, 'https://'),
        notes: String(fd.get('notes') || '').trim(),
        onReadingTable: Boolean(fd.get('addToTable')),
      };
      const res = await store.addBook(fields, ensureReqId());
      if (res && res.ok) {
        form.reset();
        delete form.dataset.reqId;
        ensureReqId();
        resultsEl.innerHTML = '';
        dupEl.hidden = true;
        showToast(`Registrerte «${fields.editionTitle}»!`, 'success');
      }
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = origTxt;
    }
  });
}

function wireEvents() {
  document.getElementById('btn-install-pwa')?.addEventListener('click', () => triggerInstallPwa());
  document.querySelectorAll('.profile-pill[data-profile]').forEach((b) => {
    b.addEventListener('click', () => store.setActiveProfile(b.dataset.profile));
  });
  document.querySelectorAll('[data-lens]').forEach((b) => {
    b.addEventListener('click', () => {
      state.insightsLens = b.dataset.lens;
      renderInsightsView();
    });
  });
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  document.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => {
    store.saveConfig({ scope: b.dataset.scope });
  }));
  document.querySelectorAll('[data-libmode]').forEach((b) => b.addEventListener('click', () => {
    state.libMode = b.dataset.libmode;
    saveUiState();
    renderLibrary();
  }));
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    state.libTab = b.dataset.tab;
    state.libraryLimit = 240;
    saveUiState();
    renderLibrary();
  }));
  document.querySelectorAll('[data-regtab]').forEach((b) => b.addEventListener('click', () => {
    state.regTab = b.dataset.regtab;
    renderRegisterView();
  }));

  const searchInput = document.getElementById('global-search');
  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = searchInput.value;
      state.libraryLimit = 240;
      if (state.search && state.view !== 'library') switchView('library');
      else if (state.view === 'library') renderLibrary();
    }, 150);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      const trapRoot = !document.getElementById('modal-backdrop').hidden
        ? document.querySelector('#modal-backdrop .modal')
        : (!document.getElementById('drawer-backdrop').hidden ? document.querySelector('#drawer-backdrop .drawer') : null);
      if (trapRoot) {
        const focusables = [...trapRoot.querySelectorAll(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])'
        )].filter((el) => !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0);
        if (!focusables.length) {
          e.preventDefault();
        } else {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !trapRoot.contains(document.activeElement))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !trapRoot.contains(document.activeElement))) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    } else if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
      e.preventDefault();
      searchInput.focus();
    } else if (e.key === 'Escape') {
      if (!document.getElementById('modal-backdrop').hidden) closeModal();
      else if (!document.getElementById('drawer-backdrop').hidden) closeDrawer();
      else if (document.documentElement.dataset.tvMode === 'true') setTvMode(false);
    }
  });

  window.addEventListener('popstate', (event) => {
    const layer = event.state?.bokillaLayer || null;
    if (!document.getElementById('modal-backdrop').hidden) {
      closeModal(true);
    } else if (!document.getElementById('drawer-backdrop').hidden && layer !== 'drawer') {
      closeDrawer(true);
    }
  });

  for (const [id, key] of [
    ['filter-shelf', 'shelf'],
    ['filter-genre', 'genre'],
    ['filter-language', 'language'],
    ['filter-country', 'country'],
    ['filter-gender', 'gender'],
    ['filter-status', 'status'],
  ]) {
    document.getElementById(id).addEventListener('change', (e) => {
      state.filters[key] = e.target.value;
      state.libraryLimit = 240;
      saveUiState();
      populateDynamicFacets();
      renderLibrary();
    });
  }
  document.getElementById('filter-sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    saveUiState();
    renderLibrary();
  });
  document.getElementById('btn-clear-filters').addEventListener('click', () => {
    state.search = '';
    searchInput.value = '';
    state.filters = { ...DEFAULT_FILTERS };
    state.libTab = 'all';
    state.libraryLimit = 240;
    saveUiState();
    populateDynamicFacets();
    renderLibrary();
  });

  document.querySelectorAll('#tonight-filters .chip').forEach((ch) => {
    ch.addEventListener('click', () => {
      const f = ch.dataset.tfilter;
      if (state.tonightFilters.has(f)) state.tonightFilters.delete(f);
      else state.tonightFilters.add(f);
      const active = ch.classList.toggle('is-active');
      ch.setAttribute('aria-pressed', String(active));
      renderTonightPicks({ redraw: true });
    });
  });
  document.getElementById('btn-tonight-draw').addEventListener('click', () => renderTonightPicks({ redraw: true }));

  // Leseliste (v3.5)
  document.getElementById('btn-open-reading-list-picker')?.addEventListener('click', () => openReadingListPickerModal());
  document.querySelectorAll('#reading-list-lens-group [data-rllens]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.readingListLens = btn.dataset.rllens === 'partner' ? 'partner' : 'self';
      renderReadingListSection();
    });
  });

  // Vibes (Del 1.3)
  for (const [id, key] of [['vibe-season', 'season'], ['vibe-mood', 'mood'], ['vibe-tempo', 'tempo']]) {
    document.getElementById(id)?.addEventListener('change', (e) => {
      state.vibeFilters[key] = e.target.value;
      renderVibesSection();
      if (state.wheelMode === 'vibe') renderWheelSection({ redraw: true });
    });
  }
  document.getElementById('btn-vibes-to-wheel')?.addEventListener('click', () => {
    state.wheelMode = 'vibe';
    renderWheelSection({ redraw: true });
    document.querySelector('.wheel-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  // Wheel of Fortune (Del 1.2)
  document.getElementById('wheel-mode')?.addEventListener('change', (e) => {
    state.wheelMode = e.target.value;
    renderWheelSection({ redraw: true });
  });
  document.getElementById('btn-wheel-redraw')?.addEventListener('click', () => renderWheelSection({ redraw: true }));
  document.getElementById('btn-wheel-spin')?.addEventListener('click', () => state.wheelInstance?.spin());

  const toggleTheme = () => {
    const next = store.config.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    store.saveConfig({ theme: next });
  };
  document.getElementById('btn-theme').addEventListener('click', toggleTheme);
  document.getElementById('btn-theme-mobile').addEventListener('click', toggleTheme);

  const doSync = () => store.syncNow({ background: false, force: true });
  document.getElementById('btn-sync-now').addEventListener('click', doSync);
  document.getElementById('btn-sync-mobile').addEventListener('click', doSync);
  document.getElementById('btn-offline-retry').addEventListener('click', doSync);
  document.getElementById('sync-pill')?.addEventListener('click', () => {
    if (store.lastError) showToast(store.lastError, 'error');
  });

  for (const id of ['btn-settings', 'btn-settings-mobile', 'btn-onboarding-settings', 'btn-preview-connect']) {
    document.getElementById(id)?.addEventListener('click', openSettingsModal);
  }
  document.getElementById('btn-tv-mode')?.addEventListener('click', openCastModal);
  document.getElementById('btn-tv-mobile')?.addEventListener('click', openCastModal);
  document.getElementById('btn-exit-tv')?.addEventListener('click', () => setTvMode(false));
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.documentElement.dataset.tvMode === 'true') {
      setTvMode(false);
    }
  });

  document.getElementById('btn-close-drawer').addEventListener('click', () => closeDrawer());
  document.getElementById('drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'drawer-backdrop') closeDrawer();
  });
  document.getElementById('btn-close-modal').addEventListener('click', () => closeModal());
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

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
  try {
    const params = new URLSearchParams(window.location.search);
    if ((params.has('oppdater') || params.has('fresh')) && !sessionStorage.getItem(HEALED_KEY)) {
      sessionStorage.setItem(HEALED_KEY, '1');
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith('bokilla-')).map((k) => caches.delete(k)));
      }
      params.delete('oppdater');
      params.delete('fresh');
      const qs = params.toString();
      const cleanUrl = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
      window.location.replace(cleanUrl);
      return;
    }
  } catch {
    // ignore
  }

  loadUiState();
  applyTheme(store.config.theme);
  wireEvents();
  store.subscribe((s, reason, meta) => renderAll(reason, meta));

  if ('serviceWorker' in navigator && /^https?:/.test(window.location.protocol)) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      showToast('Ny versjon av Bokilla er klar!', 'info', {
        label: 'Last inn på nytt',
        onClick: () => { reloading = true; window.location.reload(); },
      });
    });
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }

  updateInstallButtonUI();

  await store.init();
  renderAll();
}

boot();
