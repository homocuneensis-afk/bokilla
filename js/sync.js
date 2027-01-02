/**
 * Bokilla – State store, QR pairing, dual-profile projection, stale-while-revalidate startup,
 * background-edit-resilient field-level PATCH sync, deleteBook + Undo, and safe localStorage wrapper.
 */

import {
  READER_FIELD_HEADERS,
  normalizeBook,
  normalizeCatalog,
  projectCatalogForProfile,
  serializePatchForSheet,
  bookToRawRow,
  findRawKey,
  isRereading,
} from './normalize.js?v=14';

const CACHE_KEY = 'bokilla_cache_v1';
const CONFIG_KEY = 'bokilla_config_v1';
const OUTBOX_KEY = 'bokilla_outbox_v1';
const AUTO_SYNC_COOLDOWN_MS = 15000;
const GAS_TIMEOUT_MS = 30000;

export const DEFAULT_CONFIG = {
  apiUrl: '',
  token: '',
  activeProfile: 'moumi',
  annualGoal: 35,
  annualGoals: { moumi: 35, boubi: 25 },
  theme: 'light',
  scope: 'owned_physical',
};

export function isValidAppsScriptUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'script.google.com' &&
      /^\/(?:a\/macros\/[^/]+\/|macros\/)s\/[^/]+\/exec$/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function encodeConnectHash(apiUrl, token) {
  const payload = JSON.stringify({ apiUrl: apiUrl.trim(), token: token.trim() });
  const bytes = new TextEncoder().encode(payload);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return '#connect=' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeConnectHash(hashStr) {
  if (!hashStr || !hashStr.startsWith('#connect=')) return null;
  try {
    let b64 = hashStr.slice('#connect='.length).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (
      parsed &&
      typeof parsed.apiUrl === 'string' &&
      typeof parsed.token === 'string' &&
      isValidAppsScriptUrl(parsed.apiUrl) &&
      parsed.token.trim().length >= 24
    ) {
      return { apiUrl: parsed.apiUrl.trim(), token: parsed.token.trim() };
    }
  } catch {
    return null;
  }
  return null;
}

function makeDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage
  }
  return null;
}

function safeReadJSON(storage, key) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function safeWriteJSON(storage, key, value) {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function generateRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function diffCatalogCount(prevBooks, nextBooks) {
  if (!prevBooks.length && nextBooks.length) return nextBooks.length;
  const stripRaw = (b) => {
    if (!b || typeof b !== 'object') return b;
    const { _raw, ...rest } = b;
    return rest;
  };
  const byNr = new Map(prevBooks.map((b) => [b.nr, JSON.stringify(stripRaw(b))]));
  let changed = 0;
  for (const nb of nextBooks) {
    const old = byNr.get(nb.nr);
    if (old !== JSON.stringify(stripRaw(nb))) changed++;
  }
  if (nextBooks.length < prevBooks.length) {
    changed += prevBooks.length - nextBooks.length;
  }
  return changed;
}

export class Store {
  constructor({ storage = makeDefaultStorage(), fetchImpl = (...a) => fetch(...a), onEvent = null, rankDebounceMs = 320 } = {}) {
    this.storage = storage;
    this.fetchImpl = fetchImpl;
    this.onEvent = onEvent;
    this.listeners = new Set();
    this.rawSchemaAuthoritative = false;

    const saved = safeReadJSON(this.storage, CONFIG_KEY) || {};
    const goals = {
      ...DEFAULT_CONFIG.annualGoals,
      ...(saved.annualGoals || {}),
    };
    if (!saved.annualGoals && saved.annualGoal) {
      goals.moumi = Math.max(1, Number(saved.annualGoal) || 35);
    }
    this.config = { ...DEFAULT_CONFIG, ...saved, annualGoals: goals };
    this.books = [];
    this.lastSyncAt = null;
    this.syncStatus = 'preview';
    this.lastError = '';
    this.lastAutoSyncAttempt = 0;
    this.mutationSeq = 0;
    this.syncPromise = null;
    this.lastSyncChangedCount = 0;
    this.serverApiVersion = null;
    this._warnedOldBackend = false;

    this._pendingRankPatches = new Map();
    this._rankGen = new Map();
    this._rankFlushTimer = null;
    this._rankFlushPromise = null;
    this._rankDebounceMs = rankDebounceMs;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'update', meta = {}) {
    for (const fn of this.listeners) fn(this, reason, meta);
  }

  notify(type, message, extra = {}) {
    if (this.onEvent) this.onEvent({ type, message, ...extra });
  }

  getActiveProfile() {
    return this.config.activeProfile === 'boubi' ? 'boubi' : 'moumi';
  }

  setActiveProfile(profile) {
    const next = profile === 'boubi' ? 'boubi' : 'moumi';
    if (this.getActiveProfile() === next) return;
    this.config = { ...this.config, activeProfile: next };
    safeWriteJSON(this.storage, CONFIG_KEY, this.config);
    this.books = projectCatalogForProfile(this.books, next);
    this.emit('profile', { profile: next });
  }

  getAnnualGoal(profile = this.getActiveProfile()) {
    const p = profile === 'boubi' ? 'boubi' : 'moumi';
    const g = this.config.annualGoals?.[p];
    if (g && Number.isFinite(Number(g))) return Math.max(1, Number(g));
    return p === 'boubi' ? 25 : Math.max(1, Number(this.config.annualGoal) || 35);
  }

  setAnnualGoal(goal, profile = this.getActiveProfile()) {
    const p = profile === 'boubi' ? 'boubi' : 'moumi';
    const clean = Math.max(1, Math.round(Number(goal) || 35));
    const annualGoals = { ...this.config.annualGoals, [p]: clean };
    this.saveConfig({ annualGoals, ...(p === 'moumi' ? { annualGoal: clean } : {}) });
  }

  isConfigured() {
    return isValidAppsScriptUrl(this.config.apiUrl) && String(this.config.token || '').trim().length >= 24;
  }

  isOnline() {
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
  }

  saveConfig(partial) {
    this.config = {
      ...this.config,
      ...partial,
      annualGoals: {
        ...DEFAULT_CONFIG.annualGoals,
        ...(this.config.annualGoals || {}),
        ...(partial.annualGoals || {}),
      },
    };
    safeWriteJSON(this.storage, CONFIG_KEY, this.config);
    this.emit('config');
  }

  saveCache(serverTime = new Date().toISOString()) {
    this.lastSyncAt = serverTime;
    const rawRows = this.books.map((b) => (b._raw && typeof b._raw === 'object' ? b._raw : bookToRawRow(b)));
    const payload = { books: rawRows, serverTime };
    if (this.rawSchemaAuthoritative) payload.rawSchema = 2;
    safeWriteJSON(this.storage, CACHE_KEY, payload);
  }

  consumeConnectHash() {
    if (typeof window === 'undefined' || !window.location.hash.startsWith('#connect=')) return false;
    const hash = window.location.hash;
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // Ignore in restricted environments
    }
    const creds = decodeConnectHash(hash);
    if (!creds) {
      this.notify('error', 'Ugyldig QR-koblingslenke. Kontroller at lenken kommer fra din egen Bokilla-app.');
      return false;
    }
    if (
      this.isConfigured() &&
      (creds.apiUrl !== this.config.apiUrl || creds.token !== this.config.token) &&
      typeof window.confirm === 'function'
    ) {
      const m = creds.apiUrl.match(/\/macros\/s\/([^/]+)/);
      const scriptId = m ? `${m[1].slice(0, 12)}…` : 'ukjent';
      const ok = window.confirm(`Denne enheten er allerede koblet til Bokilla. Vil du bytte til ny kobling (script ${scriptId})?`);
      if (!ok) {
        this.notify('info', 'Behold eksisterende kobling.');
        return false;
      }
    }
    this.saveConfig({ apiUrl: creds.apiUrl, token: creds.token });
    this.notify('success', 'Enheten er koblet til Google Sheets!');
    return true;
  }

  async init() {
    this.consumeConnectHash();
    const profile = this.getActiveProfile();

    const cached = safeReadJSON(this.storage, CACHE_KEY);
    if (cached && Array.isArray(cached.books) && cached.books.length > 0) {
      const isAuth = cached.rawSchema === 2;
      this.rawSchemaAuthoritative = isAuth;
      this.books = normalizeCatalog(cached.books, profile);
      if (!isAuth) {
        for (const b of this.books) b._raw = null;
      }
      this.lastSyncAt = cached.serverTime || null;
      this.syncStatus = this.isConfigured() ? (this.isOnline() ? 'synced' : 'offline') : 'preview';
      this.emit('cache');
    }

    if (this.isConfigured()) {
      await this.syncNow({ background: true });
      return;
    }

    if (!this.books.length) {
      try {
        const resp = await this.fetchImpl('./data/local-preview.json', { cache: 'no-store' });
        if (resp.ok) {
          const data = await resp.json();
          const rawRows = Array.isArray(data) ? data : (data.books || []);
          this.books = normalizeCatalog(rawRows, profile);
          this.rawSchemaAuthoritative = true;
          this.lastSyncAt = (data && data.serverTime) || new Date().toISOString();
          this.syncStatus = 'preview';
          this.emit('preview');
          return;
        }
      } catch {
        // Expected 404 on fresh unconfigured GitHub Pages deploy
      }
      this.syncStatus = 'unconfigured';
      this.emit('unconfigured');
    } else {
      this.syncStatus = 'preview';
      this.emit('preview');
    }
  }

  async postGas(payload, timeoutMs = GAS_TIMEOUT_MS) {
    if (!this.isConfigured()) {
      return { ok: false, code: 'PREVIEW', error: 'Koble til Google Sheets i Innstillinger for å lagre permanent.' };
    }
    if (!this.isOnline()) {
      return { ok: false, code: 'OFFLINE', error: 'Krever nettforbindelse for å lagre til Google Sheets.' };
    }

    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let resp;
    try {
      resp = await this.fetchImpl(this.config.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...payload, token: this.config.token }),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      const isAbort = err && err.name === 'AbortError';
      return {
        ok: false,
        code: 'NETWORK',
        error: isAbort
          ? 'Tidsavbrudd mot Google Apps Script – sjekk nettforbindelsen og prøv igjen.'
          : 'Nettverksfeil – endringen ble ikke lagret.',
      };
    } finally {
      if (timer) clearTimeout(timer);
    }

    let text = '';
    try {
      text = await resp.text();
    } catch {
      return { ok: false, code: 'NETWORK', error: `Kunne ikke lese svar fra server (HTTP ${resp.status}).` };
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      const isHtml = /<html|<!doctype/i.test(text);
      return {
        ok: false,
        code: 'NON_JSON_RESPONSE',
        error: isHtml
          ? `Google returnerte en HTML-side (HTTP ${resp.status}) i stedet for JSON. Sjekk at Apps Script er utrullt med Tilgang: «Alle» og riktig /exec-URL.`
          : `Uventet svar fra Google Apps Script (HTTP ${resp.status}).`,
      };
    }
    return data;
  }

  getOutbox() {
    const list = safeReadJSON(this.storage, OUTBOX_KEY);
    return Array.isArray(list) ? list : [];
  }

  getPendingOutboxCount() {
    return this.getOutbox().length;
  }

  queueOutboxPatch(entry) {
    const list = this.getOutbox().filter((x) => x.clientRequestId !== entry.clientRequestId);
    list.push({ ...entry, queuedAt: new Date().toISOString() });
    if (list.length > 100) {
      this.notify('error', 'Offline-køen er full (maks 100 endringer) – de eldste usendte endringene ble forkastet.');
    }
    const ok = safeWriteJSON(this.storage, OUTBOX_KEY, list.slice(-100));
    if (!ok) {
      this.notify('error', 'Kunne ikke lagre endringen i lokal offline-kø (lagring full eller blokkert).');
      return false;
    }
    return true;
  }

  applyLocalPatch_(nr, patchFields, profile, serverMerge = null) {
    const idx = this.books.findIndex((b) => b.nr === nr);
    if (idx === -1) return null;
    const cur = this.books[idx];
    const hadAuthRaw = Boolean(cur._raw && typeof cur._raw === 'object');
    const mergedRaw = { ...(hadAuthRaw ? cur._raw : bookToRawRow(cur)) };
    const getRaw = (header) => {
      const rk = findRawKey(mergedRaw, header);
      return rk !== null ? mergedRaw[rk] : '';
    };
    const setRaw = (header, value) => {
      const rk = findRawKey(mergedRaw, header);
      mergedRaw[rk !== null ? rk : header] = value;
    };
    for (const [h, v] of Object.entries(patchFields || {})) {
      setRaw(h, v);
    }
    if (serverMerge && serverMerge.finishTransition) {
      const rHeaders = READER_FIELD_HEADERS[profile];
      const readerCur = cur.readers?.[profile] || cur;
      const endDate = String(serverMerge.endDate || '').trim();
      const gjenleser = Boolean(serverMerge.explicitReread) || isRereading(readerCur);
      const skipIncrement =
        !gjenleser &&
        ((readerCur.isRead && !endDate) ||
          (readerCur.isRead && endDate && readerCur.dateRead === endDate));
      if (!skipIncrement) {
        const baseCount = (readerCur.isRead && (!readerCur.readCount || readerCur.readCount === 0))
          ? 1
          : (readerCur.readCount || 0);
        setRaw(rHeaders.readCount, baseCount + 1);
      }
      if (serverMerge.startDate && endDate && serverMerge.startDate <= endDate) {
        const entry = `Leseperiode: ${serverMerge.startDate}-${endDate}`;
        const prevNote = String(getRaw(rHeaders.readingNote) || '').trim();
        if (!prevNote.includes(entry)) {
          setRaw(rHeaders.readingNote, prevNote ? `${prevNote}\n${entry}` : entry);
        }
      }
    }
    const updated = normalizeBook(mergedRaw, idx, this.getActiveProfile());
    if (!hadAuthRaw) updated._raw = null;
    this.books[idx] = updated;
    this.mutationSeq++;
    this.saveCache();
    this.emit('local-edit', { oldNr: nr, newNr: updated.nr });
    return updated;
  }

  async flushOutbox() {
    if (!this.isConfigured() || !this.isOnline()) return 0;
    const queue = this.getOutbox();
    if (!queue.length) return 0;
    const remaining = [];
    const promotedNrs = new Map();
    let flushed = 0;
    const activeProfile = this.getActiveProfile();
    const RETRYABLE_CODES = new Set([
      'NETWORK',
      'OFFLINE',
      'LOCK_TIMEOUT',
      'NON_JSON_RESPONSE',
      'SERVER_ERROR',
      'UNAUTHORIZED',
      'TOKEN_NOT_CONFIGURED',
    ]);

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (promotedNrs.has(item.nr)) {
        const newNr = promotedNrs.get(item.nr);
        item.nr = newNr;
        if (item.payload) item.payload.nr = newNr;
      }
      const res = await this.postGas(item.payload);
      if (res && res.ok && res.book) {
        flushed++;
        this.mutationSeq++;
        const updatedBook = normalizeBook(res.book, 0, activeProfile);
        if (item.nr < 0 && updatedBook.nr > 0) {
          promotedNrs.set(item.nr, updatedBook.nr);
        }
        const idx = this.books.findIndex((b) => b.nr === item.nr || b.nr === updatedBook.nr);
        if (idx !== -1) this.books[idx] = updatedBook;
        else this.books.push(updatedBook);
      } else if (!res || RETRYABLE_CODES.has(res.code)) {
        remaining.push(...queue.slice(i));
        if (res && (res.code === 'UNAUTHORIZED' || res.code === 'TOKEN_NOT_CONFIGURED')) {
          this.notify('error', res.error || 'Ugyldig nøkkel — ventende endringer er beholdt i kø.');
        }
        break;
      } else {
        if (res.code === 'CONFLICT' && res.live) {
          const liveBook = normalizeBook(res.live, 0, activeProfile);
          const idx = this.books.findIndex((b) => b.nr === item.nr || b.nr === liveBook.nr);
          if (idx !== -1) this.books[idx] = liveBook;
        }
        this.notify('error', res.error || 'En ventende offline-endring kunne ikke lagres og ble hoppet over.');
      }
    }
    safeWriteJSON(this.storage, OUTBOX_KEY, remaining);
    if (flushed > 0) {
      this.saveCache();
      this.emit('patch');
      this.notify('success', `Sendte ${flushed} ventende ${flushed === 1 ? 'endring' : 'endringer'} til Google Sheets.`);
    }
    return flushed;
  }

  _cancelPendingRank(nr, profile = null) {
    const profiles = profile ? [profile] : ['moumi', 'boubi'];
    for (const p of profiles) {
      const key = `${p}:${nr}`;
      this._rankGen.set(key, (this._rankGen.get(key) || 0) + 1);
      this._pendingRankPatches.delete(key);
    }
  }

  _queueCoalescedRankOutbox(nr, expectedTitle, profile, patchFields) {
    const rHeader = READER_FIELD_HEADERS[profile]?.readingTableRaw;
    const allowedHeaders = new Set([rHeader, 'Lesebord / Utlån'].filter(Boolean));
    const list = this.getOutbox();
    let updatedInPlace = false;
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      if (item.nr !== nr || item.payload?.action !== 'patchBook') continue;
      const keys = Object.keys(item.payload.patchFields || {});
      if (keys.length > 0 && keys.every((k) => allowedHeaders.has(k))) {
        item.payload.patchFields = { ...item.payload.patchFields, ...patchFields };
        item.queuedAt = new Date().toISOString();
        updatedInPlace = true;
        break;
      }
      break;
    }
    if (updatedInPlace) {
      if (!safeWriteJSON(this.storage, OUTBOX_KEY, list)) {
        this.notify('error', 'Kunne ikke lagre endringen i lokal offline-kø (lagring full eller blokkert).');
        return false;
      }
      return true;
    }
    const clientRequestId = generateRequestId();
    const payload = { action: 'patchBook', clientRequestId, nr, patchFields };
    if (nr < 0 && expectedTitle) payload.expectedTitle = expectedTitle;
    return this.queueOutboxPatch({ nr, clientRequestId, payload });
  }

  updateReadingListRanks(updates, { profile = this.getActiveProfile() } = {}) {
    if (!Array.isArray(updates) || !updates.length) {
      return { ok: true, count: 0 };
    }
    const p = profile === 'boubi' ? 'boubi' : 'moumi';
    const activeProfile = this.getActiveProfile();
    const changed = [];

    for (const u of updates) {
      if (!u || typeof u.nr !== 'number') continue;
      const idx = this.books.findIndex((b) => b.nr === u.nr);
      if (idx === -1) continue;
      const cur = this.books[idx];
      const onTable = Boolean(u.onReadingTable);
      const dirty = {
        onReadingTable: onTable,
        readingTableRank: onTable ? (u.readingTableRank ?? null) : null,
      };
      if (u.clearLegacyTable && p === 'moumi') {
        dirty.rawLoanOrTable = '';
      }
      const patchFields = serializePatchForSheet(dirty, p);
      if (!Object.keys(patchFields).length) continue;

      const hadAuthRaw = Boolean(cur._raw && typeof cur._raw === 'object');
      const mergedRaw = { ...(hadAuthRaw ? cur._raw : bookToRawRow(cur)) };
      for (const [h, v] of Object.entries(patchFields)) {
        const rk = findRawKey(mergedRaw, h);
        mergedRaw[rk !== null ? rk : h] = v;
      }
      const updated = normalizeBook(mergedRaw, idx, activeProfile);
      if (!hadAuthRaw) updated._raw = null;
      this.books[idx] = updated;
      changed.push({
        nr: updated.nr,
        expectedTitle: updated.editionTitle || updated.originalTitle,
        patchFields,
      });
    }

    if (!changed.length) return { ok: true, count: 0 };

    this.mutationSeq++;
    this.saveCache();
    this.emit('local-edit');

    if (!this.isConfigured()) {
      return { ok: true, count: changed.length, preview: true };
    }

    if (!this.isOnline()) {
      let ok = true;
      for (const ch of changed) {
        if (!this._queueCoalescedRankOutbox(ch.nr, ch.expectedTitle, p, ch.patchFields)) {
          ok = false;
        }
      }
      this.emit('status');
      return { ok, count: changed.length, queued: true };
    }

    for (const ch of changed) {
      const key = `${p}:${ch.nr}`;
      const gen = (this._rankGen.get(key) || 0) + 1;
      this._rankGen.set(key, gen);
      const existing = this._pendingRankPatches.get(key);
      this._pendingRankPatches.set(key, {
        key,
        nr: ch.nr,
        profile: p,
        patchFields: { ...(existing?.patchFields || {}), ...ch.patchFields },
        expectedTitle: ch.expectedTitle,
        gen,
      });
    }

    if (this._rankFlushTimer) clearTimeout(this._rankFlushTimer);
    this._rankFlushTimer = setTimeout(() => {
      this._rankFlushTimer = null;
      this.flushPendingRankPatches();
    }, this._rankDebounceMs);

    return { ok: true, count: changed.length, scheduled: true };
  }

  async flushPendingRankPatches() {
    if (this._rankFlushTimer) {
      clearTimeout(this._rankFlushTimer);
      this._rankFlushTimer = null;
    }
    if (this._rankFlushPromise) {
      await this._rankFlushPromise;
    }
    if (!this._pendingRankPatches.size) return 0;

    this._rankFlushPromise = (async () => {
      let flushed = 0;
      const promotedNrs = new Map();
      const RETRYABLE_RANK_CODES = new Set(['NETWORK', 'LOCK_TIMEOUT', 'OFFLINE']);

      while (this._pendingRankPatches.size > 0) {
        const firstIter = this._pendingRankPatches.entries().next();
        if (firstIter.done) break;
        const [key, entry] = firstIter.value;
        this._pendingRankPatches.delete(key);

        const targetNr = promotedNrs.has(entry.nr) ? promotedNrs.get(entry.nr) : entry.nr;
        const payload = {
          action: 'patchBook',
          clientRequestId: generateRequestId(),
          nr: targetNr,
          patchFields: entry.patchFields,
        };
        if (targetNr < 0 && entry.expectedTitle) payload.expectedTitle = entry.expectedTitle;

        if (!this.isConfigured()) continue;
        if (!this.isOnline()) {
          this._queueCoalescedRankOutbox(targetNr, entry.expectedTitle, entry.profile, entry.patchFields);
          continue;
        }

        const res = await this.postGas(payload);
        const latestGen = this._rankGen.get(key) || 0;
        const isStillLatest = latestGen === entry.gen && !this._pendingRankPatches.has(key);

        if (res && res.ok && res.book) {
          flushed++;
          const updatedBook = normalizeBook(res.book, 0, this.getActiveProfile());
          if (targetNr < 0 && updatedBook.nr > 0) {
            promotedNrs.set(targetNr, updatedBook.nr);
          }
          if (isStillLatest) {
            const idx = this.books.findIndex((b) => b.nr === targetNr || b.nr === updatedBook.nr);
            if (idx !== -1) this.books[idx] = updatedBook;
            else this.books.push(updatedBook);
            this.mutationSeq++;
            this.saveCache(res.serverTime || new Date().toISOString());
            this.syncStatus = 'synced';
            this.emit('patch', { oldNr: targetNr, newNr: updatedBook.nr });
          }
        } else if (!res || RETRYABLE_RANK_CODES.has(res.code)) {
          if (isStillLatest) {
            this._queueCoalescedRankOutbox(targetNr, entry.expectedTitle, entry.profile, entry.patchFields);
            this.emit('status');
          }
        } else if (isStillLatest) {
          this.notify('error', (res && res.error) || 'Kunne ikke lagre rekkefølge i leselista.');
        }
      }
      return flushed;
    })();

    try {
      return await this._rankFlushPromise;
    } finally {
      this._rankFlushPromise = null;
    }
  }

  async syncNow({ background = false, force = false } = {}) {
    if (!this.isConfigured()) {
      this.syncStatus = this.books.length ? 'preview' : 'unconfigured';
      this.emit('status');
      return false;
    }
    if (!this.isOnline()) {
      this.syncStatus = 'offline';
      this.emit('status');
      return false;
    }
    if (this.syncPromise) {
      return this.syncPromise;
    }

    const now = Date.now();
    if (background && !force && now - this.lastAutoSyncAttempt < AUTO_SYNC_COOLDOWN_MS) {
      return false;
    }
    this.lastAutoSyncAttempt = now;

    this.syncPromise = (async () => {
      await this.flushPendingRankPatches();
      await this.flushOutbox();
      const prevStatus = this.syncStatus;
      const startSeq = this.mutationSeq;
      this.syncStatus = 'syncing';
      this.emit('status');

      try {
        const res = await this.postGas({ action: 'list' });
        if (!res || !res.ok) {
          this.syncStatus = 'error';
          this.lastError = (res && res.error) || 'Kunne ikke hente katalogen.';
          this.emit('status');
          if (!background || prevStatus === 'synced') this.notify('error', this.lastError);
          return false;
        }

        if (this.mutationSeq !== startSeq) {
          this.syncStatus = 'synced';
          this.emit('status');
          return true;
        }

        const prevBooks = this.books;
        const nextBooks = normalizeCatalog(res.books || [], this.getActiveProfile());
        const changedCount = prevBooks.length ? diffCatalogCount(prevBooks, nextBooks) : nextBooks.length;
        this.lastSyncChangedCount = changedCount;

        this.books = nextBooks;
        this.lastError = '';
        this.syncStatus = 'synced';
        this.serverApiVersion = res.apiVersion || null;
        this.rawSchemaAuthoritative = true;
        this.saveCache(res.serverTime || new Date().toISOString());
        this.emit('sync', { changedCount });

        if (
          !res.apiVersion &&
          Array.isArray(res.books) &&
          res.books.length > 0 &&
          !Object.prototype.hasOwnProperty.call(res.books[0], 'Lest (Boubi)') &&
          !this._warnedOldBackend
        ) {
          this._warnedOldBackend = true;
          this.notify('error', 'Google Apps Script kjører gammel versjon. Oppdater Code.gs (Manage deployments → New version) så Boubi-profilen og sletting fungerer.');
        } else if (changedCount > 0 && background && prevBooks.length > 0) {
          this.notify('info', `Hentet ${changedCount} ${changedCount === 1 ? 'endring' : 'endringer'} fra Google Sheets.`);
        } else if (!background) {
          this.notify('success', `Synkronisert (${nextBooks.length} bøker).`);
        }
        return true;
      } catch (err) {
        this.syncStatus = 'error';
        this.lastError = String((err && err.message) || 'Nettverksfeil under synkronisering.');
        this.emit('status');
        if (!background || prevStatus === 'synced') this.notify('error', this.lastError);
        return false;
      } finally {
        this.syncPromise = null;
      }
    })();

    return this.syncPromise;
  }

  async patchBook(nr, dirtyFields, expectedTitle = '', serverMerge = null, options = {}) {
    const profile = options.profile || this.getActiveProfile();
    if (dirtyFields && ('onReadingTable' in dirtyFields || 'readingTableRank' in dirtyFields)) {
      this._cancelPendingRank(nr, profile);
    }
    const patchFields = serializePatchForSheet(dirtyFields, profile);
    const hasServerMerge = Boolean(serverMerge && serverMerge.finishTransition);
    if (!Object.keys(patchFields).length && !hasServerMerge) {
      return { ok: true, book: this.books.find((b) => b.nr === nr) || null };
    }

    if (!this.isConfigured()) {
      const updated = this.applyLocalPatch_(nr, patchFields, profile, hasServerMerge ? serverMerge : null);
      if (!updated) return { ok: false, code: 'NOT_FOUND', error: 'Fant ikke boken lokalt.' };
      this.notify('info', 'Lagret lokalt i forhåndsvisning (koble til Google Sheets for permanent lagring).');
      return { ok: true, book: updated, oldNr: nr, newNr: updated.nr, preview: true };
    }

    const clientRequestId = options.clientRequestId || generateRequestId();
    const payload = {
      action: 'patchBook',
      clientRequestId,
      nr,
      patchFields,
    };
    if (nr < 0 && expectedTitle) payload.expectedTitle = expectedTitle;
    if (hasServerMerge) payload.serverMerge = { ...serverMerge, profile };
    if (options.expectedRaw && Object.keys(options.expectedRaw).length) {
      payload.expectedValues = options.expectedRaw;
    }

    if (!this.isOnline()) {
      if (options.queueOffline) {
        if (!this.queueOutboxPatch({ nr, clientRequestId, payload })) {
          return { ok: false, code: 'STORAGE_ERROR', error: 'Kunne ikke lagre endringen i lokal offline-kø.' };
        }
        const updated = this.applyLocalPatch_(nr, patchFields, profile, hasServerMerge ? serverMerge : null);
        this.notify('info', 'Offline: endringen er vist lokalt og lagt i kø til du er på nett igjen.');
        return { ok: true, queued: true, code: 'QUEUED', book: updated, oldNr: nr, newNr: updated?.nr ?? nr };
      }
      const msg = 'Krever nettforbindelse for å lagre til Google Sheets.';
      this.notify('error', msg);
      return { ok: false, code: 'OFFLINE', error: msg };
    }

    let res = await this.postGas(payload);
    if (res && res.code === 'STALE_ID' && !options._retriedStale) {
      await this.syncNow({ background: true, force: true });
      const freshMatch = this.books.find((b) =>
        (expectedTitle && (b.originalTitle === expectedTitle || b.editionTitle === expectedTitle)) || b.nr === nr
      );
      if (freshMatch && freshMatch.nr !== nr) {
        return this.patchBook(freshMatch.nr, dirtyFields, expectedTitle, serverMerge, {
          ...options,
          clientRequestId,
          _retriedStale: true,
        });
      }
    }

    if (!res || !res.ok) {
      if (res && res.code === 'CONFLICT' && res.live) {
        const liveBook = normalizeBook(res.live, 0, this.getActiveProfile());
        const idx = this.books.findIndex((b) => b.nr === nr || b.nr === liveBook.nr);
        if (idx !== -1) this.books[idx] = liveBook;
        this.emit('patch', { oldNr: nr, newNr: liveBook.nr });
      }
      if (res && res.code === 'NETWORK' && options.queueOffline) {
        if (!this.queueOutboxPatch({ nr, clientRequestId, payload })) {
          return { ok: false, code: 'STORAGE_ERROR', error: 'Kunne ikke lagre endringen i lokal offline-kø.' };
        }
        const updated = this.applyLocalPatch_(nr, patchFields, profile, hasServerMerge ? serverMerge : null);
        this.notify('info', 'Nettverksfeil: endringen er vist lokalt og sendes automatisk senere.');
        return { ok: true, queued: true, code: 'QUEUED', book: updated, oldNr: nr, newNr: updated?.nr ?? nr };
      }
      this.notify('error', (res && res.error) || 'Kunne ikke lagre endringen.');
      return res || { ok: false, code: 'ERROR', error: 'Ukjent feil.' };
    }

    const updatedBook = normalizeBook(res.book, 0, this.getActiveProfile());
    this.mutationSeq++;
    const idx = this.books.findIndex((b) => b.nr === nr || b.nr === updatedBook.nr);
    if (idx !== -1) {
      this.books[idx] = updatedBook;
    } else {
      this.books.push(updatedBook);
    }
    this.saveCache(res.serverTime || new Date().toISOString());
    this.syncStatus = 'synced';
    this.emit('patch', { oldNr: nr, newNr: updatedBook.nr });
    return { ok: true, book: updatedBook, oldNr: nr, newNr: updatedBook.nr };
  }

  async addBook(canonicalFields, clientRequestId = generateRequestId(), preferredNr = null) {
    const profile = this.getActiveProfile();
    const sheetFields = serializePatchForSheet(canonicalFields, profile);

    if (!this.isConfigured()) {
      const maxNr = this.books.reduce((m, b) => (b.nr > m ? b.nr : m), 0);
      const nrToUse = preferredNr && preferredNr > 0 && !this.books.some((b) => b.nr === preferredNr)
        ? preferredNr
        : maxNr + 1;
      const raw = { ...sheetFields, 'Nr.': nrToUse };
      const added = normalizeBook(raw, 0, profile);
      this.books.unshift(added);
      this.mutationSeq++;
      this.saveCache();
      this.emit('add');
      this.notify('info', 'Lagt til lokalt i forhåndsvisning (koble til Google Sheets for permanent lagring).');
      return { ok: true, book: added, preview: true };
    }

    if (!this.isOnline()) {
      const msg = 'Krever nettforbindelse for å registrere ny bok i Google Sheets.';
      this.notify('error', msg);
      return { ok: false, code: 'OFFLINE', error: msg };
    }

    const payload = { action: 'addBook', clientRequestId, fields: sheetFields };
    if (preferredNr && preferredNr > 0) payload.preferredNr = preferredNr;
    let res = await this.postGas(payload);
    if (res && res.code === 'NETWORK') {
      res = await this.postGas(payload);
    }
    if (!res || !res.ok) {
      this.notify('error', (res && res.error) || 'Kunne ikke lagre ny bok.');
      return res || { ok: false, code: 'ERROR', error: 'Ukjent feil.' };
    }

    const added = normalizeBook(res.book, 0, profile);
    this.mutationSeq++;
    const existingIdx = this.books.findIndex((b) => b.nr === added.nr);
    if (existingIdx !== -1) this.books[existingIdx] = added;
    else this.books.unshift(added);
    this.saveCache(res.serverTime || new Date().toISOString());
    this.syncStatus = 'synced';
    this.emit('add');
    return { ok: true, book: added };
  }

  async deleteBook(nr, expectedTitle = '', clientRequestId = generateRequestId()) {
    this._cancelPendingRank(nr);
    const existing = this.books.find((b) => b.nr === nr);
    const deletedRaw = existing ? (existing._raw || bookToRawRow(existing)) : null;

    if (!this.isConfigured()) {
      if (!existing) return { ok: false, code: 'NOT_FOUND', error: 'Fant ikke boken lokalt.' };
      this.books = this.books.filter((b) => b.nr !== nr);
      this.mutationSeq++;
      this.saveCache();
      this.emit('delete', { nr });
      this.notify('info', 'Slettet lokalt i forhåndsvisning.');
      return { ok: true, deletedNr: nr, deletedRaw, preview: true };
    }

    if (!this.isOnline()) {
      const msg = 'Krever nettforbindelse for å slette en bok fra Google Sheets.';
      this.notify('error', msg);
      return { ok: false, code: 'OFFLINE', error: msg };
    }

    const payload = { action: 'deleteBook', clientRequestId, nr, expectedTitle };
    const res = await this.postGas(payload);
    if (!res || !res.ok) {
      this.notify('error', (res && res.error) || 'Kunne ikke slette boken.');
      return res || { ok: false, code: 'ERROR', error: 'Ukjent feil.' };
    }

    this.books = this.books.filter((b) => b.nr !== nr);
    this.mutationSeq++;
    this.saveCache(res.serverTime || new Date().toISOString());
    this.syncStatus = 'synced';
    this.emit('delete', { nr });
    return {
      ok: true,
      deletedNr: nr,
      deletedRaw: res.deletedBook || deletedRaw,
    };
  }

  async restoreDeletedBook(rawRow, clientRequestId = generateRequestId()) {
    if (!rawRow || typeof rawRow !== 'object') {
      return { ok: false, code: 'INVALID_ROW', error: 'Mangler bokdata å gjenopprette.' };
    }
    const profile = this.getActiveProfile();
    const preferredNr = Number(rawRow['Nr.']) > 0 ? Math.trunc(Number(rawRow['Nr.'])) : null;

    if (!this.isConfigured()) {
      const restored = normalizeBook(rawRow, 0, profile);
      if (!this.books.some((b) => b.nr === restored.nr)) {
        this.books.unshift(restored);
      }
      this.mutationSeq++;
      this.saveCache();
      this.emit('add');
      this.notify('success', 'Gjenopprettet boken lokalt.');
      return { ok: true, book: restored, preview: true };
    }

    if (!this.isOnline()) {
      const msg = 'Krever nettforbindelse for å gjenopprette boken i Google Sheets.';
      this.notify('error', msg);
      return { ok: false, code: 'OFFLINE', error: msg };
    }

    const payload = { action: 'addBook', clientRequestId, fields: rawRow };
    if (preferredNr) payload.preferredNr = preferredNr;
    const res = await this.postGas(payload);
    if (!res || !res.ok) {
      this.notify('error', (res && res.error) || 'Kunne ikke gjenopprette boken.');
      return res || { ok: false, code: 'ERROR', error: 'Ukjent feil.' };
    }
    const restored = normalizeBook(res.book, 0, profile);
    this.mutationSeq++;
    const existingIdx = this.books.findIndex((b) => b.nr === restored.nr);
    if (existingIdx !== -1) this.books[existingIdx] = restored;
    else this.books.unshift(restored);
    this.saveCache(res.serverTime || new Date().toISOString());
    this.syncStatus = 'synced';
    this.emit('add');
    this.notify('success', 'Boken ble gjenopprettet i Google Sheets.');
    return { ok: true, book: restored };
  }
}
