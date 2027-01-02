/**
 * Bokilla – Zero-dependency Headless Chrome/Edge CDP smoke test.
 * Requires Node.js 22+ (built-in fetch and global WebSocket).
 * Usage:
 *   node scripts/smoke_cdp.mjs
 *   node scripts/smoke_cdp.mjs --offline
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const offlineMode = process.argv.includes('--offline');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const SYNTHETIC_PREVIEW = {
  serverTime: '2026-12-28T12:00:00Z',
  books: [
    {
      'Nr.': 1,
      'Originaltittel': 'Testbok Én',
      'Utgavetittel': 'Testbok Én',
      'Forfatter / Redaktør': 'Forfatter A',
      'Forfatter (Etternavn, Fornavn)': 'A, Forfatter',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': true,
      'Lesestatus': 'Lest',
      'Dato lest': '2024-06-15',
      'Antall ganger lest': 1,
      'Hylle / Plassering': 'Stue 1',
      'Hovedsjanger': 'Roman',
      'Forfatterkjønn': 'Kvinne',
      'Opprinnelsesland': 'Norge',
      'Sidetall': 210,
      'Format': 'Paperback',
    },
    {
      'Nr.': 2,
      'Originaltittel': 'Testbok To',
      'Utgavetittel': 'Testbok To',
      'Forfatter / Redaktør': 'Forfatter B',
      'Forfatter (Etternavn, Fornavn)': 'B, Forfatter',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': true,
      'Lesestatus': 'Lest',
      'Dato lest': '2025-10-03',
      'Antall ganger lest': 1,
      'Hylle / Plassering': 'Stue 1',
      'Hovedsjanger': 'Sakprosa',
      'Forfatterkjønn': 'Mann',
      'Opprinnelsesland': 'Italia',
      'Sidetall': 320,
      'Format': 'Hardcover',
    },
    {
      'Nr.': 3,
      'Originaltittel': 'Testbok Tre',
      'Utgavetittel': 'Testbok Tre',
      'Forfatter / Redaktør': 'Forfatter C',
      'Forfatter (Etternavn, Fornavn)': 'C, Forfatter',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': false,
      'Lesestatus': 'Ulest',
      'Hylle / Plassering': 'Soverom 2',
      'Hovedsjanger': 'Roman',
      'Forfatterkjønn': 'Kvinne',
      'Opprinnelsesland': 'Frankrike',
      'Sidetall': 150,
      'Format': 'Paperback',
    },
    {
      'Nr.': 4,
      'Originaltittel': 'Testbok Fire',
      'Utgavetittel': 'Testbok Fire',
      'Forfatter / Redaktør': 'Forfatter D',
      'Forfatter (Etternavn, Fornavn)': 'D, Forfatter',
      'Eierstatus': 'Egen',
      'Lest (avkryss)': false,
      'Lesestatus': 'Leser nå',
      'Lesebord (Moumi)': 'Lesebord',
      'Hylle / Plassering': 'Stue 2',
      'Hovedsjanger': 'Essay',
      'Forfatterkjønn': 'Mann',
      'Opprinnelsesland': 'Sverige',
      'Sidetall': 190,
      'Format': 'Paperback',
    },
  ],
};

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('Could not find Chrome/Edge executable. Set CHROME_PATH environment variable.');
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname === '/') pathname = '/index.html';

      if (pathname === '/data/local-preview.json') {
        const previewPath = path.join(rootDir, 'data', 'local-preview.json');
        res.writeHead(200, { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store' });
        if (fs.existsSync(previewPath)) {
          fs.createReadStream(previewPath).pipe(res);
        } else {
          res.end(JSON.stringify(SYNTHETIC_PREVIEW));
        }
        return;
      }

      const filePath = path.resolve(rootDir, '.' + pathname);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function launchBrowser(bin, userDataDir) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ];
    const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrBuf = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`Timed out waiting for DevTools URL. Stderr:\n${stderrBuf}`));
    }, 15000);

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, browserWsUrl: m[1] });
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early (code ${code}). Stderr:\n${stderrBuf}`));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error)})`));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const browserBin = findBrowser();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bokilla-cdp-'));
  const { server, origin } = await startStaticServer();
  let proc = null;
  let client = null;
  const runtimeErrors = [];
  const cspViolations = [];

  try {
    const launched = await launchBrowser(browserBin, userDataDir);
    proc = launched.proc;
    const debugOrigin = launched.browserWsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
    const targetResp = await fetch(`${debugOrigin}/json/new?about:blank`, { method: 'PUT' });
    const target = await targetResp.json();
    client = new CdpClient(target.webSocketDebuggerUrl);
    await client.connect();

    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Log.enable');
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

    client.on('Runtime.exceptionThrown', (params) => {
      runtimeErrors.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Unknown exception');
    });
    client.on('Log.entryAdded', (params) => {
      const entry = params.entry || {};
      const txt = `${entry.source || ''}: ${entry.text || ''}`;
      if (/content security policy/i.test(txt)) cspViolations.push(txt);
    });

    if (offlineMode) {
      await client.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] });
      client.on('Fetch.requestPaused', async (params) => {
        try {
          await client.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' });
        } catch { /* ignore */ }
      });
    }

    const loadDone = new Promise((resolve) => {
      client.on('Page.loadEventFired', resolve);
    });
    await client.send('Page.navigate', { url: origin });
    await Promise.race([loadDone, sleep(15000)]);
    await sleep(600);

    // Wait for catalog data to render
    await client.eval(`new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (document.querySelector('#reading-table-list .reading-list-row, #hero-kpis .kpi-card') || Date.now() - t0 > 6000) resolve();
        else setTimeout(tick, 100);
      };
      tick();
    })`);

    // Check 1: Service Worker ready + installability errors
    await client.eval(`Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 6000))])`);
    const installRes = await client.send('Page.getInstallabilityErrors');
    const installErrors = installRes.installabilityErrors || [];
    if (installErrors.length > 0) {
      throw new Error(`Installability errors: ${JSON.stringify(installErrors)}`);
    }
    console.log(`  PASS  Check 1: Installability errors = []`);

    // Check 3: TV mode on/off
    await client.eval(`document.getElementById('btn-tv-mode').click()`);
    await sleep(100);
    await client.eval(`document.getElementById('btn-toggle-tv').click()`);
    await sleep(150);
    const tvOn = await client.eval(`document.documentElement.dataset.tvMode === 'true'`);
    if (!tvOn) throw new Error('TV mode did not turn on');
    await client.eval(`document.getElementById('btn-exit-tv').click()`);
    await sleep(150);
    const tvOff = await client.eval(`!document.documentElement.dataset.tvMode`);
    if (!tvOff) throw new Error('TV mode did not turn off');
    console.log(`  PASS  Check 3: TV mode toggles on/off`);

    // Check 4: Drawer -> Edit -> Cancel keeps drawer open
    const openedFromTable = await client.eval(`(() => {
      const card = document.querySelector('#reading-table-list .reading-list-row__title, #reading-table-list .book-card');
      if (card) { card.click(); return true; }
      return false;
    })()`);
    if (!openedFromTable) {
      await client.eval(`document.querySelector('.nav-btn[data-view="library"]').click()`);
      await sleep(250);
      const clickedLib = await client.eval(`(() => {
        const card = document.querySelector('#library-container .book-card');
        if (card) { card.click(); return true; }
        return false;
      })()`);
      if (!clickedLib) throw new Error('No book card found to open drawer for Check 4');
    }
    await sleep(150);
    await client.eval(`document.querySelector('#drawer-content [data-a="edit"]').click()`);
    await sleep(150);
    await client.eval(`document.getElementById('btn-cancel-edit').click()`);
    await sleep(200);
    const drawerStillOpen = await client.eval(`!document.getElementById('drawer-backdrop').hidden && document.getElementById('modal-backdrop').hidden`);
    if (!drawerStillOpen) throw new Error('Drawer closed unexpectedly after canceling Edit modal');
    await client.eval(`document.getElementById('btn-close-drawer').click()`);
    await sleep(150);
    console.log(`  PASS  Check 4: Drawer -> Edit -> Cancel keeps drawer open`);

    // Check 5: Active Boubi -> Insights -> lens Moumi -> click chart bar (or DOM fallback offline) -> Library shows Leser: Moumi
    await client.eval(`document.querySelector('.profile-pill[data-profile="boubi"]').click()`);
    await sleep(150);
    await client.eval(`document.querySelector('.nav-btn[data-view="insights"]').click()`);
    await sleep(300);
    await client.eval(`document.querySelector('[data-lens="moumi"]').click()`);
    await sleep(350);

    const hasChart = await client.eval(`Boolean(window.Chart && window.Chart.getChart(document.getElementById('chart-timeline-years')))`);
    if (hasChart) {
      const point = await client.eval(`(() => {
        const canvas = document.getElementById('chart-timeline-years');
        canvas.scrollIntoView({ block: 'center' });
        const chart = window.Chart.getChart(canvas);
        const meta = chart.getDatasetMeta(0);
        const idx = chart.data.datasets[0].data.findIndex((v) => v > 0);
        if (idx === -1 || !meta?.data?.[idx]) return null;
        const bar = meta.data[idx];
        const rect = canvas.getBoundingClientRect();
        return { x: rect.left + bar.x, y: rect.top + (bar.y + bar.base) / 2 };
      })()`);
      if (!point) throw new Error('Could not find non-zero bar in #chart-timeline-years');
      await sleep(100);
      await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    } else {
      const clickedFallback = await client.eval(`(() => {
        const el = document.querySelector('#editorial-shelf-map [data-shelf], #editorial-countries [data-country]');
        if (el) { el.scrollIntoView({ block: 'center' }); el.click(); return true; }
        return false;
      })()`);
      if (!clickedFallback) throw new Error('Neither Chart.js nor editorial fallback element available for Check 5');
    }
    await sleep(300);
    const chipOk = await client.eval(`(() => {
      const chips = document.getElementById('active-filter-chips')?.textContent || '';
      const cards = document.querySelectorAll('#library-container .book-card').length;
      return { chips, cards, view: document.getElementById('view-library')?.classList.contains('is-active') === true };
    })()`);
    if (!chipOk.view || !chipOk.chips.includes('Leser: Moumi') || chipOk.cards < 1) {
      throw new Error(`Check 5 failed: ${JSON.stringify(chipOk)}`);
    }
    console.log(`  PASS  Check 5: Cross-profile Insights -> Library jump shows "Leser: Moumi" (${chipOk.cards} cards, ${hasChart ? 'Chart.js click' : 'DOM fallback'})`);

    // Check 6: Bingo -> click candidate -> modal hides and drawer stays open after tick
    await client.eval(`document.querySelector('.profile-pill[data-profile="moumi"]').click()`);
    await sleep(150);
    await client.eval(`document.querySelector('.nav-btn[data-view="insights"]').click()`);
    await sleep(300);
    const recClicked = await client.eval(`(async () => {
      const cells = [...document.querySelectorAll('#bingo-grid .bingo-cell')];
      const ordered = [
        ...cells.filter((c) => !c.classList.contains('is-done') && /([1-9]\\d*)\\s+uleste passer/.test(c.textContent || '')),
        ...cells.filter((c) => c.classList.contains('is-done')),
        ...cells,
      ];
      for (const cell of ordered) {
        cell.click();
        await new Promise((r) => setTimeout(r, 80));
        const info = document.querySelector('#modal-body .mini-rec__info');
        if (info) { info.click(); return true; }
        document.getElementById('btn-close-modal')?.click();
        await new Promise((r) => setTimeout(r, 80));
      }
      return false;
    })()`);
    if (!recClicked) throw new Error('Could not find a Bingo cell with clickable candidate inside modal');
    await sleep(250);
    const bingoResult = await client.eval(`({
      modalHidden: document.getElementById('modal-backdrop').hidden,
      drawerHidden: document.getElementById('drawer-backdrop').hidden,
    })`);
    if (!bingoResult.modalHidden || bingoResult.drawerHidden) {
      throw new Error(`Check 6 failed: ${JSON.stringify(bingoResult)}`);
    }
    console.log(`  PASS  Check 6: Bingo -> candidate opens drawer cleanly without closing`);

    // Check 7: R3.5/R3.6 – Reading log, #filter-status, no nested button inside role="button", and modal Tab focus trap
    const logOk = await client.eval(`Boolean(document.getElementById('reading-log-section') && document.querySelectorAll('#reading-log-list .reading-log-year').length >= 1)`);
    if (!logOk) throw new Error('Check 7 failed: #reading-log-section missing or empty');

    await client.eval(`document.querySelector('.nav-btn[data-view="library"]').click()`);
    await sleep(200);
    const libA11y = await client.eval(`({
      hasStatusFilter: Boolean(document.getElementById('filter-status')),
      nestedButtons: document.querySelectorAll('[role="button"] button').length,
    })`);
    if (!libA11y.hasStatusFilter || libA11y.nestedButtons !== 0) {
      throw new Error(`Check 7 failed (library): ${JSON.stringify(libA11y)}`);
    }

    await client.eval(`document.querySelector('.nav-btn[data-view="salon"]').click()`);
    await sleep(150);
    const salonNested = await client.eval(`document.querySelectorAll('[role="button"] button').length`);
    if (salonNested !== 0) {
      throw new Error(`Check 7 failed (salon nested buttons): ${salonNested}`);
    }

    await client.eval(`document.getElementById('btn-settings').click()`);
    await sleep(150);
    const trapOk = await client.eval(`(() => {
      const root = document.querySelector('#modal-backdrop .modal');
      const focusables = [...root.querySelectorAll(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])'
      )].filter((el) => !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0);
      if (focusables.length < 2) return { ok: false, reason: 'too few focusables' };
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      last.focus();
      const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
      return { ok: document.activeElement === first && ev.defaultPrevented, activeId: document.activeElement?.id, firstId: first.id };
    })()`);
    await client.eval(`document.getElementById('btn-close-modal').click()`);
    await sleep(100);
    if (!trapOk.ok) {
      throw new Error(`Check 7 failed (focus trap): ${JSON.stringify(trapOk)}`);
    }
    console.log(`  PASS  Check 7: Reading log, #filter-status, 0 nested buttons, modal Tab focus trap`);

    // Check 8: v3.5 Leseliste E2E (picker add 2, bump up, partner peek isolation, remove, 0 nested buttons)
    const rlInitCount = await client.eval(`document.querySelectorAll('#reading-table-list .reading-list-row').length`);
    await client.eval(`document.getElementById('btn-open-reading-list-picker').click()`);
    await sleep(150);
    const addedTwo = await client.eval(`(() => {
      const btns = [...document.querySelectorAll('#rl-picker-list button[data-picker-nr]')].filter((b) => /Legg til/.test(b.textContent || ''));
      if (btns.length < 2) return false;
      const t1 = btns[0].closest('.mini-rec').querySelector('.mini-rec__title').textContent;
      const t2 = btns[1].closest('.mini-rec').querySelector('.mini-rec__title').textContent;
      btns[0].click();
      btns[1].click();
      return { t1, t2 };
    })()`);
    if (!addedTwo || !addedTwo.t1 || !addedTwo.t2) {
      throw new Error(`Check 8 failed: fewer than 2 unread books in picker (${JSON.stringify(addedTwo)})`);
    }
    await client.eval(`document.getElementById('btn-rl-picker-done').click()`);
    await sleep(200);
    const afterAdd = await client.eval(`({
      count: document.querySelectorAll('#reading-table-list .reading-list-row').length,
      titles: [...document.querySelectorAll('#reading-table-list .reading-list-row__title')].map((el) => el.textContent),
      ranks: [...document.querySelectorAll('#reading-table-list .reading-list-row__rank')].map((el) => el.textContent.trim()),
      nested: document.querySelectorAll('[role="button"] button').length,
    })`);
    if (afterAdd.count !== rlInitCount + 2 || afterAdd.nested !== 0 || afterAdd.ranks[0] !== '1' || afterAdd.ranks[1] !== '2') {
      throw new Error(`Check 8 failed after add: ${JSON.stringify({ rlInitCount, afterAdd })}`);
    }
    // Bump row 2 up to row 1
    const secondBeforeBump = afterAdd.titles[1];
    await client.eval(`document.querySelectorAll('#reading-table-list .reading-list-row')[1].querySelector('[data-rl-act="up"]').click()`);
    await sleep(150);
    const firstAfterBump = await client.eval(`document.querySelectorAll('#reading-table-list .reading-list-row__title')[0]?.textContent || ''`);
    if (firstAfterBump !== secondBeforeBump) {
      throw new Error(`Check 8 failed bump up: expected "${secondBeforeBump}", got "${firstAfterBump}"`);
    }
    // Partner peek isolation (Boubi must not contain Moumi's newly added title)
    await client.eval(`document.getElementById('btn-rllens-partner').click()`);
    await sleep(150);
    const partnerHasAdded = await client.eval(`(() => {
      const titles = [...document.querySelectorAll('#reading-table-list .reading-list-row__title')].map((el) => el.textContent);
      return titles.includes(${JSON.stringify(addedTwo.t1)}) || titles.includes(${JSON.stringify(addedTwo.t2)});
    })()`);
    if (partnerHasAdded) {
      throw new Error('Check 8 failed: Moumi reading list leaked into Boubi peek');
    }
    // Switch back to self and remove top item
    await client.eval(`document.getElementById('btn-rllens-self').click()`);
    await sleep(150);
    await client.eval(`document.querySelectorAll('#reading-table-list .reading-list-row')[0].querySelector('[data-rl-act="remove"]').click()`);
    await sleep(150);
    const afterRemove = await client.eval(`({
      count: document.querySelectorAll('#reading-table-list .reading-list-row').length,
      nested: document.querySelectorAll('[role="button"] button').length,
    })`);
    if (afterRemove.count !== rlInitCount + 1 || afterRemove.nested !== 0) {
      throw new Error(`Check 8 failed after remove: ${JSON.stringify({ rlInitCount, afterRemove })}`);
    }
    console.log(`  PASS  Check 8: Leseliste E2E (picker +2, bump up, partner peek isolation, remove, 0 nested buttons)`);

    // Check 2: Verify zero runtime exceptions and zero CSP violations
    if (runtimeErrors.length > 0) {
      throw new Error(`Runtime exceptions: ${runtimeErrors.join(' | ')}`);
    }
    if (cspViolations.length > 0) {
      throw new Error(`CSP violations: ${cspViolations.join(' | ')}`);
    }
    console.log(`  PASS  Check 2: 0 Runtime exceptions, 0 CSP violations (${offlineMode ? 'offline mode' : 'online mode'})`);
    console.log(`\nALL 8 CDP SMOKE CHECKS PASSED (${offlineMode ? 'offline' : 'online'}).`);
  } finally {
    client?.close();
    if (proc) {
      try { proc.kill(); } catch { /* ignore */ }
    }
    await new Promise((r) => server.close(r));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

run().catch((err) => {
  console.error(`SMOKE FAILED: ${err.message}`);
  process.exit(1);
});
