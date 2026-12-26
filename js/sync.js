/**
 * Bokilla – State store, QR pairing, stale-while-revalidate startup,
 * background-edit-resilient field-level PATCH sync, and safe localStorage wrapper.
 */

import {
  normalizeBook,
  normalizeCatalog,
  serializePatchForSheet,
  bookToRawRow,
} from './normalize.js';

const CACHE_KEY = 'bokilla_cache_v1';
const CONFIG_KEY = 'bokilla_config_v1';
const OUTBOX_KEY = 'bokilla_outbox_v1';
const AUTO_SYNC_COOLDOWN_MS = 15000;
const GAS_TIMEOUT_MS = 30000;

export const DEFAULT_CONFIG = {
  apiUrl: '',
  token: '',
  annualGoal: 35,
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
      parsed.pathname.startsWith('/macros/s/')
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

/**
 * Counts books whose meaningful fields changed between two catalog snapshots.
 */
export function diffCatalogCount(prevBooks, nextBooks) {
  if (!prevBooks.length && nextBooks.length) return nextBooks.length;
  const byNr = new Map(prevBooks.map((b) => [b.nr, JSON.stringify(b)]));
  let changed = 0;
  for (const nb of nextBooks) {
    const old = byNr.get(nb.nr);
    if (old !== JSON.stringify(nb)) changed++;
  }
  if (nextBooks.length < prevBooks.length) {
    changed += prevBooks.length - nextBooks.length;
  }
  return changed;
}

export class Store {
  constructor({ storage = makeDefaultStorage(), fetchImpl = (...a) => fetch(...a), onEvent = null } = {}) {
    this.storage = storage;
    this.fetchImpl = fetchImpl;
    this.onEvent = onEvent;
    this.listeners = new Set();

    this.config = { ...DEFAULT_CONFIG, ...(safeReadJSON(this.storage, CONFIG_KEY) || {}) };
    this.books = [];
    this.lastSyncAt = null;
    this.syncStatus = 'preview'; // synced | syncing | preview | unconfigured | offline | error
    this.lastError = '';
    this.lastAutoSyncAttempt = 0;
    this.mutationSeq = 0;
    this.syncPromise = null;
    this.lastSyncChangedCount = 0;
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

  isConfigured() {
    return isValidAppsScriptUrl(this.config.apiUrl) && String(this.config.token || '').trim().length >= 24;
  }

  isOnline() {
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
  }

  saveConfig(partial) {
    this.config = { ...this.config, ...partial };
    safeWriteJSON(this.storage, CONFIG_KEY, this.config);
    this.emit('config');
  }

  saveCache(serverTime = new Date().toISOString()) {
    this.lastSyncAt = serverTime;
    const rawRows = this.books.map(bookToRawRow);
    safeWriteJSON(this.storage, CACHE_KEY, { books: rawRows, serverTime });
  }

  /**
   * Checks #connect=<base64url> fragment BEFORE rendering, validates apiUrl,
   * persists credentials to localStorage, and strips location.hash immediately.
   */
  consumeConnectHash() {
    if (typeof window === 'undefined' || !window.location.hash.startsWith('#connect=')) return false;
    const hash = window.location.hash;
    // Always clear hash immediately so token never lingers in address bar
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

    // 1. Instant 0.1s startup from localStorage cache
    const cached = safeReadJSON(this.storage, CACHE_KEY);
    if (cached && Array.isArray(cached.books) && cached.books.length > 0) {
      this.books = normalizeCatalog(cached.books);
      this.lastSyncAt = cached.serverTime || null;
      this.syncStatus = this.isConfigured() ? (this.isOnline() ? 'synced' : 'offline') : 'preview';
      this.emit('cache');
    }

    // 2. If configured, fetch live catalog from Apps Script
    if (this.isConfigured()) {
      await this.syncNow({ background: true });
      return;
    }

    // 3. Otherwise try local preview snapshot (gitignored; only present locally)
    if (!this.books.length) {
      try {
        const resp = await this.fetchImpl('./data/local-preview.json', { cache: 'no-store' });
        if (resp.ok) {
          const data = await resp.json();
          const rawRows = Array.isArray(data) ? data : (data.books || []);
          this.books = normalizeCatalog(rawRows);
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

  queueOutboxPatch(entry) {
    const list = this.getOutbox().filter((x) => x.clientRequestId !== entry.clientRequestId);
    list.push({ ...entry, queuedAt: new Date().toISOString() });
    safeWriteJSON(this.storage, OUTBOX_KEY, list.slice(-25));
  }

  async flushOutbox() {
    if (!this.isConfigured() || !this.isOnline()) return 0;
    const queue = this.getOutbox();
    if (!queue.length) return 0;
    const remaining = [];
    let flushed = 0;
    for (const item of queue) {
      const res = await this.postGas(item.payload);
      if (res && res.ok && res.book) {
        flushed++;
        this.mutationSeq++;
        const updatedBook = normalizeBook(res.book);
        const idx = this.books.findIndex((b) => b.nr === item.nr || b.nr === updatedBook.nr);
        if (idx !== -1) this.books[idx] = updatedBook;
        else this.books.push(updatedBook);
      } else if (!res || res.code === 'NETWORK' || res.code === 'OFFLINE' || res.code === 'LOCK_TIMEOUT') {
        remaining.push(item);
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

        // Discard stale list snapshot if a local mutation completed while list was in flight
        if (this.mutationSeq !== startSeq) {
          this.syncStatus = 'synced';
          this.emit('status');
          return true;
        }

        const prevBooks = this.books;
        const nextBooks = normalizeCatalog(res.books || []);
        const changedCount = prevBooks.length ? diffCatalogCount(prevBooks, nextBooks) : nextBooks.length;
        this.lastSyncChangedCount = changedCount;

        this.books = nextBooks;
        this.lastError = '';
        this.syncStatus = 'synced';
        this.saveCache(res.serverTime || new Date().toISOString());
        this.emit('sync', { changedCount });

        if (changedCount > 0 && background && prevBooks.length > 0) {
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

  /**
   * Field-level delta PATCH. Accepts canonical Book camelCase dirty fields ONLY.
   * Preserves all untouched columns edited concurrently in Google Sheets.
   * Handles nr < 0 (manually added row without Nr.) by passing expectedTitle and
   * promoting the local book key to the returned permanent Nr.
   */
  async patchBook(nr, dirtyFields, expectedTitle = '', serverMerge = null, options = {}) {
    const patchFields = serializePatchForSheet(dirtyFields);
    const hasServerMerge = Boolean(serverMerge && serverMerge.finishTransition);
    if (!Object.keys(patchFields).length && !hasServerMerge) {
      return { ok: true, book: this.books.find((b) => b.nr === nr) || null };
    }

    // Preview mode (unconfigured local dev) — mutate local state & notify transparently
    if (!this.isConfigured()) {
      const idx = this.books.findIndex((b) => b.nr === nr);
      if (idx === -1) return { ok: false, code: 'NOT_FOUND', error: 'Fant ikke boken lokalt.' };
      const cur = { ...this.books[idx] };
      const mergedRaw = { ...bookToRawRow(cur), ...patchFields };
      if (hasServerMerge) {
        mergedRaw['Antall ganger lest'] = (cur.readCount || 0) + 1;
        if (serverMerge.startDate && serverMerge.endDate && serverMerge.startDate <= serverMerge.endDate) {
          const entry = `Leseperiode: ${serverMerge.startDate}-${serverMerge.endDate}`;
          const prevNote = String(mergedRaw['Lese-notat'] || '').trim();
          if (!prevNote.includes(entry)) {
            mergedRaw['Lese-notat'] = prevNote ? `${prevNote}\n${entry}` : entry;
          }
        }
      }
      const updated = normalizeBook(mergedRaw, idx);
      this.books[idx] = updated;
      this.mutationSeq++;
      this.saveCache();
      this.emit('local-edit', { oldNr: nr, newNr: updated.nr });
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
    if (hasServerMerge) payload.serverMerge = serverMerge;
    if (options.expectedValues) payload.expectedValues = serializePatchForSheet(options.expectedValues);

    if (!this.isOnline()) {
      if (options.queueOffline) {
        this.queueOutboxPatch({ nr, clientRequestId, payload });
        this.notify('info', 'Offline: endringen er lagt i kø og sendes når du er på nett igjen.');
        return { ok: false, code: 'QUEUED', error: 'Lagt i kø for synk når du er på nett.' };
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
        const liveBook = normalizeBook(res.live);
        const idx = this.books.findIndex((b) => b.nr === nr || b.nr === liveBook.nr);
        if (idx !== -1) this.books[idx] = liveBook;
        this.emit('patch', { oldNr: nr, newNr: liveBook.nr });
      }
      if (res && res.code === 'NETWORK' && options.queueOffline) {
        this.queueOutboxPatch({ nr, clientRequestId, payload });
        this.notify('info', 'Nettverksfeil: endringen er lagt i kø og sendes automatisk senere.');
        return { ok: false, code: 'QUEUED', error: 'Lagt i kø for synk.' };
      }
      this.notify('error', (res && res.error) || 'Kunne ikke lagre endringen.');
      return res || { ok: false, code: 'ERROR', error: 'Ukjent feil.' };
    }

    const updatedBook = normalizeBook(res.book);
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

  async addBook(canonicalFields, clientRequestId = generateRequestId()) {
    const sheetFields = serializePatchForSheet(canonicalFields);

    if (!this.isConfigured()) {
      const maxNr = this.books.reduce((m, b) => (b.nr > m ? b.nr : m), 0);
      const raw = { ...sheetFields, 'Nr.': maxNr + 1 };
      const added = normalizeBook(raw);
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
    let res = await this.postGas(payload);
    if (res && res.code === 'NETWORK') {
      res = await this.postGas(payload);
    }
    if (!res || !res.ok) {
      this.notify('error', (res && res.error) || 'Kunne ikke lagre ny bok.');
      return res || { ok: false, code: 'ERROR', error: 'Ukjent feil.' };
    }

    const added = normalizeBook(res.book);
    this.mutationSeq++;
    // Avoid duplicates if retry returned cached idempotent response
    const existingIdx = this.books.findIndex((b) => b.nr === added.nr);
    if (existingIdx !== -1) this.books[existingIdx] = added;
    else this.books.unshift(added);
    this.saveCache(res.serverTime || new Date().toISOString());
    this.syncStatus = 'synced';
    this.emit('add');
    return { ok: true, book: added };
  }
}
