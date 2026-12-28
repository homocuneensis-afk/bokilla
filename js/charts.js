/**
 * Bokilla – Rich, theme-aware Chart.js 4.4.7 graphs (with destroy() lifecycle
 * & sparse-data empty states) + custom editorial visual components:
 * Origin Countries, Translation Bridge, 17-Shelf Exploration Map & Mood×Tempo Matrix.
 */

import { filterByScope, getShelfStats, getTopAuthorsStats } from './insights.js?v=13';
import { formatMoodLabel, formatTempoLabel, getTodayOsloISO } from './normalize.js?v=13';

const chartRegistry = new Map();

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

function getThemePalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    ink: v('--ink', '#1D2420'),
    muted: v('--muted', '#636B65'),
    border: v('--border', 'rgba(29,36,32,0.12)'),
    surface: v('--surface', '#FCFBF7'),
    accent: v('--accent', '#186B52'),
    accentSoft: v('--accent-soft', 'rgba(24,107,82,0.28)'),
    terra: v('--terra', '#C2593F'),
    terraSoft: v('--terra-soft', 'rgba(194,89,63,0.3)'),
    gold: v('--gold', '#C59B38'),
    slate: v('--chart-slate', '#4A6375'),
    plum: v('--chart-plum', '#7C4D63'),
  };
}

export function destroyAllCharts() {
  for (const [, instance] of chartRegistry.entries()) {
    try {
      instance.destroy();
    } catch {
      // ignore
    }
  }
  chartRegistry.clear();
}

function mountChart(canvasId, config, ariaSummary = '') {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const parent = canvas.parentElement;
  if (typeof window === 'undefined' || !window.Chart) {
    if (parent && !parent.querySelector('.chart-offline-note')) {
      canvas.hidden = true;
      const note = document.createElement('p');
      note.className = 'chart-offline-note';
      note.textContent = 'Krever én gangs nettilgang for å laste interaktive grafer (Chart.js).';
      parent.appendChild(note);
    }
    return null;
  }

  canvas.hidden = false;
  if (parent) {
    const note = parent.querySelector('.chart-offline-note');
    if (note) note.remove();
  }
  canvas.setAttribute('role', 'img');
  if (ariaSummary) canvas.setAttribute('aria-label', ariaSummary);

  if (chartRegistry.has(canvasId)) {
    try {
      chartRegistry.get(canvasId).destroy();
    } catch {
      // ignore
    }
    chartRegistry.delete(canvasId);
  }

  const inst = new window.Chart(canvas.getContext('2d'), config);
  chartRegistry.set(canvasId, inst);
  return inst;
}

function setEmptyState(containerId, show, message) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const empty = el.querySelector('.chart-empty');
  const canvas = el.querySelector('canvas');
  if (show) {
    if (canvas) canvas.hidden = true;
    if (empty) {
      empty.textContent = message;
      empty.hidden = false;
    }
  } else {
    if (canvas) canvas.hidden = false;
    if (empty) empty.hidden = true;
  }
}

function baseChartOptions(pal, { horizontal = false, stacked = false, onBarClick = null } = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: prefersReducedMotion() ? false : { duration: 420 },
    indexAxis: horizontal ? 'y' : 'x',
    onClick: onBarClick
      ? (evt, elements, chart) => {
          if (elements && elements.length) {
            const idx = elements[0].index;
            const dsIdx = elements[0].datasetIndex;
            onBarClick(chart.data.labels[idx], chart.data.datasets[dsIdx]?.label || '', idx);
          }
        }
      : undefined,
    plugins: {
      legend: {
        labels: {
          color: pal.ink,
          boxWidth: 12,
          boxHeight: 12,
          font: { family: "'Plus Jakarta Sans', system-ui, sans-serif", size: 11.5 },
        },
      },
      tooltip: {
        backgroundColor: pal.ink,
        titleColor: pal.surface,
        bodyColor: pal.surface,
        padding: 10,
        cornerRadius: 8,
        titleFont: { family: "'Plus Jakarta Sans', system-ui, sans-serif", weight: '600' },
        bodyFont: { family: "'Plus Jakarta Sans', system-ui, sans-serif" },
      },
    },
    scales: {
      x: {
        stacked,
        grid: { color: pal.border, drawTicks: false },
        ticks: { color: pal.muted, font: { size: 11 } },
      },
      y: {
        stacked,
        beginAtZero: true,
        grid: { color: pal.border, drawTicks: false },
        ticks: { color: pal.muted, font: { size: 11 }, precision: 0 },
      },
    },
  };
}

/**
 * Renders all Chart.js graphs and custom editorial visualizations in the Insights room.
 */
export function renderInsightsVisuals(allBooks, scope, callbacks = {}) {
  destroyAllCharts();
  const scoped = filterByScope(allBooks, scope);
  const readBooks = scoped.filter((b) => b.isRead);
  const pal = getThemePalette();

  // 1. Reading Timeline (Monthly over last 24 months or Yearly)
  renderTimelineChart(readBooks, pal, callbacks.onFilterYear);

  // 2. Author Gender Balance: Owned vs. Read & Seasonal
  renderGenderCharts(scoped, readBooks, pal, callbacks.onFilterGender);

  // 3. Publication Decades (1870s–2020s stacked: read vs unread)
  renderDecadeChart(scoped, pal, callbacks.onFilterDecade);

  // 4. Book Length (Sidetall) & Reading Duration (Leseperiode) scatter
  renderLengthDurationChart(readBooks, pal, callbacks.onOpenBook);

  // 5. Editorial: Origin Countries (owned vs read)
  renderCountriesPanel(scoped, pal, callbacks.onFilterCountry);

  // 6. Editorial: Translation Bridge (Originalspråk -> Språk (utgave))
  renderTranslationBridge(scoped, callbacks.onFilterLanguagePair);

  // 7. Editorial: Mood × Tempo Matrix
  renderMoodTempoMatrix(scoped, callbacks.onFilterMoodTempo);

  // 8. Interactive 17-Shelf Exploration Map
  renderShelfMap(filterByScope(allBooks, 'owned_physical'), callbacks.onFilterShelf);

  // 9. Del 6 + P2: Top Authors, Subtheme Map, Book-Age Time Machine, Reading Rhythm & Language Journey
  renderTopAuthorsPanel(allBooks, scope, callbacks.onSearchAuthor);
  renderSubthemePanel(scoped, callbacks.onSearchText);
  renderBookAgeChart(readBooks, pal, callbacks.onOpenBook);
  renderLanguageJourneyChart(readBooks, scoped, pal, callbacks.onFilterLanguagePair);
  renderReadingRhythmPanel(readBooks);
}

export function collectReadEventsForCharts(readBooks, { allowYearPrecision = true } = {}) {
  const events = [];
  for (const b of readBooks || []) {
    const evs = b.readEvents && b.readEvents.length
      ? b.readEvents
      : (b.dateRead ? [{ endDate: b.dateRead, precision: b.dateReadPrecision }] : []);
    for (const ev of evs) {
      if (!ev.endDate) continue;
      if (!allowYearPrecision && ev.precision === 'year') continue;
      events.push({ book: b, endDate: ev.endDate, precision: ev.precision || null });
    }
  }
  return events;
}

export function computeTimelineStats(readBooks, todayISO = getTodayOsloISO()) {
  const events = collectReadEventsForCharts(readBooks, { allowYearPrecision: true });
  if (events.length < 2) return { hasEnough: false };

  const currentYear = Number(todayISO.slice(0, 4));
  const currentMonthIdx = Math.max(0, Math.min(11, Number(todayISO.slice(5, 7)) - 1));

  const yearMap = new Map();
  for (const ev of events) {
    const y = Number(ev.endDate.slice(0, 4));
    yearMap.set(y, (yearMap.get(y) || 0) + 1);
  }
  const minY = Math.min(...yearMap.keys());
  const maxY = Math.max(...yearMap.keys(), currentYear);
  const years = [];
  for (let y = minY; y <= maxY; y++) years.push(String(y));
  const counts = years.map((y) => yearMap.get(Number(y)) || 0);
  const movingAvg = counts.map((_, i) => {
    const slice = counts.slice(Math.max(0, i - 1), Math.min(counts.length, i + 2));
    return Number((slice.reduce((s, v) => s + v, 0) / slice.length).toFixed(1));
  });

  const latestYear = String(maxY);
  const latestYearNum = Number(latestYear);
  const monthlyLatest = new Array(12).fill(0);
  const monthlySum = new Array(12).fill(0);
  const completedDayYears = new Set();

  for (const ev of events) {
    if (ev.precision === 'year') continue;
    const yrNum = Number(ev.endDate.slice(0, 4));
    const mIdx = Number(ev.endDate.slice(5, 7)) - 1;
    if (mIdx < 0 || mIdx >= 12) continue;
    if (yrNum === latestYearNum) monthlyLatest[mIdx]++;
    if (yrNum < currentYear) {
      completedDayYears.add(yrNum);
      monthlySum[mIdx]++;
    } else if (yrNum === currentYear && mIdx <= currentMonthIdx) {
      monthlySum[mIdx]++;
    }
  }
  const monthlyAvg = monthlySum.map((v, mIdx) => {
    const denom = mIdx <= currentMonthIdx
      ? Math.max(1, completedDayYears.size + 1)
      : Math.max(1, completedDayYears.size);
    return Number((v / denom).toFixed(1));
  });

  return { hasEnough: true, years, counts, movingAvg, latestYear, monthlyLatest, monthlyAvg };
}

function renderTimelineChart(readBooks, pal, onFilterYear, todayISO = getTodayOsloISO()) {
  const stats = computeTimelineStats(readBooks, todayISO);
  setEmptyState('chart-timeline-card', !stats.hasEnough, 'Trenger minst 2 leste bøker med «Dato lest» for å vise lesetidslinje.');
  setEmptyState('chart-timeline-months-card', !stats.hasEnough, 'Trenger minst 2 daterte lesinger for å vise månedsmønster.');
  if (!stats.hasEnough) return;

  const { years, counts, movingAvg, latestYear, monthlyLatest, monthlyAvg } = stats;
  const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Des'];

  const opts = baseChartOptions(pal, {
    onBarClick: (label) => {
      if (onFilterYear && /^\d{4}$/.test(label)) onFilterYear(label);
    },
  });

  mountChart('chart-timeline-years', {
    type: 'bar',
    data: {
      labels: years,
      datasets: [
        {
          label: 'Leste bøker per år',
          data: counts,
          backgroundColor: pal.accent,
          borderRadius: 6,
          maxBarThickness: 48,
        },
        {
          type: 'line',
          label: '3-års snitt',
          data: movingAvg,
          borderColor: pal.terra,
          backgroundColor: pal.terra,
          tension: 0.32,
          pointRadius: 4,
          borderWidth: 2,
        },
      ],
    },
    options: opts,
  }, `Lesetidslinje per år fra ${years[0]} til ${latestYear}`);

  mountChart('chart-timeline-months', {
    type: 'bar',
    data: {
      labels: monthLabels,
      datasets: [
        {
          label: `${latestYear}`,
          data: monthlyLatest,
          backgroundColor: pal.accent,
          borderRadius: 5,
        },
        {
          label: 'Snitt per år',
          data: monthlyAvg,
          backgroundColor: pal.accentSoft,
          borderRadius: 5,
        },
      ],
    },
    options: baseChartOptions(pal),
  }, `Månedlig lesing i ${latestYear} sammenlignet med årssnitt`);
}

function renderGenderCharts(scoped, readBooks, pal, onFilterGender) {
  const validG = (g) => g && g !== 'Ukjent';
  const ownedG = scoped.filter((b) => validG(b.gender));
  setEmptyState('chart-gender-card', ownedG.length < 2, 'Ingen forfatterkjønn registrert ennå i dette utvalget.');
  if (ownedG.length < 2) return;

  const cats = ['Kvinne', 'Mann', 'Ikke-binær', 'Flere / Antologi'].filter(
    (c) => ownedG.some((b) => b.gender === c)
  );
  const ownedPct = cats.map((c) => Math.round((ownedG.filter((b) => b.gender === c).length * 100) / Math.max(ownedG.length, 1)));
  const readG = readBooks.filter((b) => validG(b.gender));
  const readPct = cats.map((c) => (readG.length ? Math.round((readG.filter((b) => b.gender === c).length * 100) / readG.length) : 0));

  const opts = baseChartOptions(pal, {
    onBarClick: (label) => onFilterGender && onFilterGender(label),
  });
  opts.scales.y.max = 100;
  opts.scales.y.ticks.callback = (val) => `${val}%`;

  mountChart('chart-gender', {
    type: 'bar',
    data: {
      labels: cats,
      datasets: [
        { label: 'Andel du eier (%)', data: ownedPct, backgroundColor: pal.slate, borderRadius: 6 },
        { label: 'Andel du har lest (%)', data: readPct, backgroundColor: pal.terra, borderRadius: 6 },
      ],
    },
    options: opts,
  });

  // Seasonal gender split
  const seasons = [
    { key: 'vinter', label: 'Vinter', months: [12, 1, 2] },
    { key: 'var', label: 'Vår', months: [3, 4, 5] },
    { key: 'sommer', label: 'Sommer', months: [6, 7, 8] },
    { key: 'host', label: 'Høst', months: [9, 10, 11] },
  ];
  const genderEvents = collectReadEventsForCharts(
    readBooks.filter((b) => b.gender === 'Kvinne' || b.gender === 'Mann'),
    { allowYearPrecision: false }
  );
  setEmptyState('chart-gender-season-card', genderEvents.length < 2, 'Trenger minst 2 daterte bøker med kjønn for sesonggraf.');
  if (genderEvents.length >= 2) {
    mountChart('chart-gender-season', {
      type: 'bar',
      data: {
        labels: seasons.map((s) => s.label),
        datasets: [
          {
            label: 'Kvinne',
            data: seasons.map((s) => genderEvents.filter((ev) => ev.book.gender === 'Kvinne' && s.months.includes(Number(ev.endDate.slice(5, 7)))).length),
            backgroundColor: pal.terra,
            borderRadius: 4,
          },
          {
            label: 'Mann',
            data: seasons.map((s) => genderEvents.filter((ev) => ev.book.gender === 'Mann' && s.months.includes(Number(ev.endDate.slice(5, 7)))).length),
            backgroundColor: pal.accent,
            borderRadius: 4,
          },
        ],
      },
      options: baseChartOptions(pal, { stacked: true }),
    }, 'Forfatterkjønn fordelt på årstid');
  }
}

function renderDecadeChart(scoped, pal, onFilterDecade) {
  const withYear = scoped.filter((b) => b.year && b.year >= 1000 && b.year <= 2030);
  setEmptyState('chart-decade-card', withYear.length < 2, 'Trenger utgivelsesår på minst 2 bøker.');
  if (withYear.length < 2) return;

  const decadeMap = new Map();
  for (const b of withYear) {
    const dec = b.year < 1870 ? '<1870' : `${Math.floor(b.year / 10) * 10}`;
    if (!decadeMap.has(dec)) decadeMap.set(dec, { read: 0, unread: 0 });
    if (b.isRead) decadeMap.get(dec).read++;
    else decadeMap.get(dec).unread++;
  }
  const labels = [...decadeMap.keys()].sort((a, b) => {
    if (a === '<1870') return -1;
    if (b === '<1870') return 1;
    return Number(a) - Number(b);
  });
  mountChart('chart-decades', {
    type: 'bar',
    data: {
      labels: labels.map((d) => (d === '<1870' ? 'Før 1870' : `${d}-årene`)),
      datasets: [
        { label: 'Lest', data: labels.map((d) => decadeMap.get(d).read), backgroundColor: pal.accent, borderRadius: 4 },
        { label: 'Ulest', data: labels.map((d) => decadeMap.get(d).unread), backgroundColor: pal.accentSoft, borderRadius: 4 },
      ],
    },
    options: baseChartOptions(pal, {
      stacked: true,
      onBarClick: (lbl) => {
        if (!onFilterDecade) return;
        if (lbl === 'Før 1870') onFilterDecade('pre1870');
        else onFilterDecade(Number(lbl.slice(0, 4)));
      },
    }),
  }, 'Utgivelsestiår for lest og ulest');
}

function renderLengthDurationChart(readBooks, pal, onOpenBook) {
  const pts = readBooks
    .filter((b) => b.pages && b.pages >= 20 && b.readingPeriodDays && b.readingPeriodDays >= 1 && b.readingPeriodDays <= 120)
    .map((b) => ({
      x: b.pages,
      y: b.readingPeriodDays,
      label: b.editionTitle || b.originalTitle,
      book: b,
    }));

  setEmptyState(
    'chart-scatter-card',
    pts.length < 2,
    'Logg både «Sidetall» og «Leseperiode» på minst 2 leste bøker for å se lesetempo.'
  );
  if (pts.length < 2) return;

  const opts = baseChartOptions(pal);
  opts.scales.x.title = { display: true, text: 'Sidetall', color: pal.muted, font: { size: 11 } };
  opts.scales.y.title = { display: true, text: 'Dager lest', color: pal.muted, font: { size: 11 } };
  opts.plugins.tooltip.callbacks = {
    label: (ctx) => {
      const p = ctx.raw;
      return `${p.label}: ${p.x} s · ${p.y} d`;
    },
  };
  opts.onClick = (evt, elements) => {
    if (onOpenBook && elements && elements.length) {
      const p = pts[elements[0].index];
      if (p?.book) onOpenBook(p.book.nr);
    }
  };

  mountChart('chart-length-duration', {
    type: 'scatter',
    data: {
      datasets: [
        {
          label: 'Leste bøker (sider vs. dager)',
          data: pts,
          backgroundColor: pal.terra,
          borderColor: pal.surface,
          borderWidth: 1.5,
          pointRadius: 6,
          pointHoverRadius: 8,
        },
      ],
    },
    options: opts,
  });
}

function renderCountriesPanel(scoped, pal, onFilterCountry) {
  const el = document.getElementById('editorial-countries');
  if (!el) return;
  const map = new Map();
  for (const b of scoped) {
    if (!b.country || b.country === 'Ukjent') continue;
    if (!map.has(b.country)) map.set(b.country, { country: b.country, total: 0, read: 0 });
    const e = map.get(b.country);
    e.total++;
    if (b.isRead) e.read++;
  }
  const top = [...map.values()].sort((a, b) => b.total - a.total).slice(0, 12);
  if (!top.length) {
    el.innerHTML = '<p class="chart-empty">Ingen opprinnelsesland registrert i dette utvalget.</p>';
    return;
  }
  const max = top[0].total;
  el.innerHTML = top
    .map((c) => {
      const wTot = Math.max(4, Math.round((c.total * 100) / max));
      const wRead = c.total ? Math.round((c.read * 100) / c.total) : 0;
      return `<button type="button" class="bar-row" data-country="${escapeAttr(c.country)}" title="Klikk for å filtrere på ${escapeAttr(c.country)}">
        <span class="bar-row__label">${escapeHtml(c.country)}</span>
        <span class="bar-row__track">
          <span class="bar-row__fill" style="width:${wTot}%">
            <span class="bar-row__read" style="width:${wRead}%"></span>
          </span>
        </span>
        <span class="bar-row__meta">${c.read}/${c.total}</span>
      </button>`;
    })
    .join('');

  el.querySelectorAll('[data-country]').forEach((btn) => {
    btn.addEventListener('click', () => onFilterCountry && onFilterCountry(btn.dataset.country));
  });
}

function renderTranslationBridge(scoped, onFilterLanguagePair) {
  const el = document.getElementById('editorial-translations');
  if (!el) return;
  const map = new Map();
  for (const b of scoped) {
    const ol = (b.originalLanguage || '').trim();
    const elLang = (b.editionLanguage || '').trim();
    if (!ol || !elLang || ol === 'Ukjent' || elLang === 'Ukjent') continue;
    if (ol.toLowerCase() === elLang.toLowerCase() || elLang.toLowerCase().includes(ol.toLowerCase())) continue;
    const key = `${ol} → ${elLang}`;
    if (!map.has(key)) map.set(key, { key, ol, el: elLang, count: 0, read: 0 });
    const entry = map.get(key);
    entry.count++;
    if (b.isRead) entry.read++;
  }
  const top = [...map.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  if (!top.length) {
    el.innerHTML = '<p class="chart-empty">Ingen oversettelsespar funnet i dette utvalget.</p>';
    return;
  }
  const max = top[0].count;
  el.innerHTML = top
    .map((t) => {
      const pct = Math.max(8, Math.round((t.count * 100) / max));
      return `<button type="button" class="bridge-row" data-ol="${escapeAttr(t.ol)}" data-el="${escapeAttr(t.el)}">
        <span class="bridge-row__flow"><strong>${escapeHtml(t.ol)}</strong> <span class="bridge-arrow">→</span> ${escapeHtml(t.el)}</span>
        <span class="bar-row__track"><span class="bar-row__fill bar-row__fill--terra" style="width:${pct}%"></span></span>
        <span class="bar-row__meta">${t.read}/${t.count}</span>
      </button>`;
    })
    .join('');

  el.querySelectorAll('.bridge-row').forEach((btn) => {
    btn.addEventListener('click', () => onFilterLanguagePair && onFilterLanguagePair(btn.dataset.ol, btn.dataset.el));
  });
}

function renderMoodTempoMatrix(scoped, onFilterMoodTempo) {
  const el = document.getElementById('editorial-mood-matrix');
  if (!el) return;
  const tagged = scoped.filter((b) => b.moods.length > 0 || b.tempo);
  if (tagged.length < 2) {
    el.innerHTML = '<p class="chart-empty">Legg til stemning og tempo på flere bøker for å fylle stemningsmatrisen.</p>';
    return;
  }

  const moodCounts = new Map();
  for (const b of tagged) for (const m of b.moods) moodCounts.set(m, (moodCounts.get(m) || 0) + 1);
  const topMoods = [...moodCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 7).map((e) => e[0]);
  const tempos = ['slow', 'medium', 'fast'];
  const tempoLabel = { slow: 'Rolig', medium: 'Middels', fast: 'Rask' };

  let maxCell = 1;
  const grid = topMoods.map((m) =>
    tempos.map((t) => {
      const c = tagged.filter((b) => b.moods.includes(m) && b.tempo === t).length;
      if (c > maxCell) maxCell = c;
      return c;
    })
  );

  el.innerHTML = `
    <div class="matrix-grid">
      <div class="matrix-head"></div>
      ${tempos.map((t) => `<div class="matrix-head">${formatTempoLabel(t)}</div>`).join('')}
      ${topMoods
        .map(
          (m, ri) => `
          <div class="matrix-label">${escapeHtml(formatMoodLabel(m))}</div>
          ${tempos
            .map((t, ci) => {
              const c = grid[ri][ci];
              const alpha = c ? (0.18 + 0.72 * (c / maxCell)).toFixed(2) : '0';
              return `<button type="button" class="matrix-cell ${c ? 'is-filled' : ''}" data-mood="${escapeAttr(m)}" data-tempo="${t}" style="${c ? `--cell-alpha:${alpha}` : ''}" ${c ? '' : 'disabled'}>${c || '·'}</button>`;
            })
            .join('')}
        `
        )
        .join('')}
    </div>`;

  el.querySelectorAll('.matrix-cell.is-filled').forEach((btn) => {
    btn.addEventListener('click', () => onFilterMoodTempo && onFilterMoodTempo(btn.dataset.mood, btn.dataset.tempo));
  });
}

export function renderShelfMap(physicalOwned, onFilterShelf) {
  const el = document.getElementById('editorial-shelf-map');
  if (!el) return;
  const stats = getShelfStats(physicalOwned);
  el.innerHTML = stats
    .map((s) => {
      const untouched = s.read === 0;
      return `<button type="button" class="shelf-tile ${untouched ? 'is-untouched' : ''}" data-shelf="${escapeAttr(s.shelf)}">
        <div class="shelf-tile__top">
          <span class="shelf-tile__name">${escapeHtml(s.shelf)}</span>
          <span class="shelf-tile__badge">${untouched ? 'Urørt' : `${s.pct}%`}</span>
        </div>
        <div class="shelf-tile__bar"><span style="width:${s.pct}%"></span></div>
        <div class="shelf-tile__meta">${s.read} av ${s.total} lest</div>
      </button>`;
    })
    .join('');

  el.querySelectorAll('[data-shelf]').forEach((btn) => {
    btn.addEventListener('click', () => onFilterShelf && onFilterShelf(btn.dataset.shelf));
  });
}

function renderTopAuthorsPanel(allBooks, scope, onSearchAuthor) {
  const el = document.getElementById('editorial-top-authors');
  if (!el) return;
  const top = getTopAuthorsStats(allBooks, scope, 10);
  if (!top.length) {
    el.innerHTML = '<p class="chart-empty">Ingen forfattere med 2+ bøker i dette utvalget.</p>';
    return;
  }
  const max = top[0].total;
  el.innerHTML = top
    .map((a) => {
      const wTot = Math.max(6, Math.round((a.total * 100) / max));
      const wRead = a.total ? Math.round((a.read * 100) / a.total) : 0;
      const shortName = a.author.split(';')[0];
      return `<button type="button" class="bar-row" data-author="${escapeAttr(shortName)}" title="Klikk for å se bøker av ${escapeAttr(shortName)}">
        <span class="bar-row__label">${escapeHtml(shortName)}</span>
        <span class="bar-row__track">
          <span class="bar-row__fill" style="width:${wTot}%">
            <span class="bar-row__read" style="width:${wRead}%"></span>
          </span>
        </span>
        <span class="bar-row__meta">${a.read}/${a.total}</span>
      </button>`;
    })
    .join('');
  el.querySelectorAll('[data-author]').forEach((btn) => {
    btn.addEventListener('click', () => onSearchAuthor && onSearchAuthor(btn.dataset.author.split(',')[0].trim()));
  });
}

function renderSubthemePanel(scoped, onSearchText) {
  const el = document.getElementById('editorial-subthemes');
  if (!el) return;
  const map = new Map();
  for (const b of scoped) {
    const tokens = String(b.subtheme || '')
      .split(/[/,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3 && s.toLowerCase() !== 'ukjent');
    const seenBook = new Set();
    for (const tok of tokens) {
      const key = tok.toLowerCase();
      if (seenBook.has(key)) continue;
      seenBook.add(key);
      if (!map.has(key)) map.set(key, { label: tok, total: 0, read: 0 });
      const e = map.get(key);
      e.total++;
      if (b.isRead) e.read++;
    }
  }
  const top = [...map.values()].sort((a, b) => b.total - a.total).slice(0, 12);
  if (!top.length) {
    el.innerHTML = '<p class="chart-empty">Ingen undertemaer registrert i utvalget.</p>';
    return;
  }
  const max = top[0].total;
  el.innerHTML = top
    .map((t) => {
      const wTot = Math.max(6, Math.round((t.total * 100) / max));
      const wRead = t.total ? Math.round((t.read * 100) / t.total) : 0;
      return `<button type="button" class="bar-row" data-subtheme="${escapeAttr(t.label)}">
        <span class="bar-row__label">${escapeHtml(t.label)}</span>
        <span class="bar-row__track">
          <span class="bar-row__fill" style="width:${wTot}%">
            <span class="bar-row__read" style="width:${wRead}%"></span>
          </span>
        </span>
        <span class="bar-row__meta">${t.read}/${t.total}</span>
      </button>`;
    })
    .join('');
  el.querySelectorAll('[data-subtheme]').forEach((btn) => {
    btn.addEventListener('click', () => onSearchText && onSearchText(btn.dataset.subtheme));
  });
}

function renderBookAgeChart(readBooks, pal, onOpenBook) {
  const events = collectReadEventsForCharts(
    readBooks.filter((b) => b.year && b.year >= 1400 && b.year <= 2030),
    { allowYearPrecision: true }
  );
  const pts = events.map((ev) => {
    const yr = Number(ev.endDate.slice(0, 4));
    const x = ev.precision === 'year' ? yr + 0.5 : yr + (Number(ev.endDate.slice(5, 7)) - 1) / 12;
    const dateLabel = ev.precision === 'year' ? String(yr) : ev.endDate;
    return {
      x,
      y: ev.book.year,
      label: `${ev.book.editionTitle || ev.book.originalTitle} (${ev.book.year}, lest ${dateLabel})`,
      book: ev.book,
    };
  });
  setEmptyState('chart-age-card', pts.length < 3, 'Trenger minst 3 daterte bøker med utgivelsesår for å vise grafen.');
  if (pts.length < 3) return;

  const opts = baseChartOptions(pal);
  opts.scales.x.title = { display: true, text: 'Lest (år)', color: pal.muted, font: { size: 11 } };
  opts.scales.x.ticks.callback = (val) => `${Math.floor(val)}`;
  opts.scales.y.beginAtZero = false;
  opts.scales.y.title = { display: true, text: 'Utgivelsesår', color: pal.muted, font: { size: 11 } };
  opts.plugins.tooltip.callbacks = { label: (ctx) => ctx.raw.label };
  opts.onClick = (evt, elements) => {
    if (onOpenBook && elements && elements.length) {
      const p = pts[elements[0].index];
      if (p?.book) onOpenBook(p.book.nr);
    }
  };

  mountChart('chart-book-age', {
    type: 'scatter',
    data: {
      datasets: [
        {
          label: 'Utgivelsesår vs. lesedato',
          data: pts,
          backgroundColor: pal.plum,
          borderColor: pal.surface,
          borderWidth: 1.2,
          pointRadius: 5.5,
          pointHoverRadius: 8,
        },
      ],
    },
    options: opts,
  }, 'Lesedato mot utgivelsesår');
}

function renderLanguageJourneyChart(readBooks, scoped, pal) {
  const langEvents = collectReadEventsForCharts(
    readBooks.filter((b) => b.editionLanguage && b.editionLanguage !== 'Ukjent'),
    { allowYearPrecision: true }
  );
  setEmptyState('chart-lang-journey-card', langEvents.length < 3, 'Trenger minst 3 daterte leste bøker med utgavespråk.');
  if (langEvents.length < 3) return;

  const years = [...new Set(langEvents.map((ev) => ev.endDate.slice(0, 4)))].sort();
  const langCounts = new Map();
  for (const ev of langEvents) {
    const l = ev.book.editionLanguage.split('/')[0].trim();
    langCounts.set(l, (langCounts.get(l) || 0) + 1);
  }
  const topLangs = [...langCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map((e) => e[0]);
  const colors = [pal.accent, pal.terra, pal.gold, pal.slate];

  mountChart('chart-lang-journey', {
    type: 'bar',
    data: {
      labels: years,
      datasets: topLangs.map((lang, idx) => ({
        label: lang,
        data: years.map((yr) => langEvents.filter((ev) => ev.endDate.startsWith(yr) && ev.book.editionLanguage.split('/')[0].trim() === lang).length),
        backgroundColor: colors[idx % colors.length],
        borderRadius: 4,
      })),
    },
    options: baseChartOptions(pal, { stacked: true }),
  }, 'Leste språk per år');

  const passportEl = document.getElementById('editorial-lang-passport');
  if (passportEl) {
    const origMap = new Map();
    for (const b of scoped) {
      const ol = (b.originalLanguage || '').trim();
      if (!ol || ol === 'Ukjent') continue;
      if (!origMap.has(ol)) origMap.set(ol, { lang: ol, total: 0, read: 0 });
      const e = origMap.get(ol);
      e.total++;
      if (b.isRead) e.read++;
    }
    const stamps = [...origMap.values()].filter((x) => x.total >= 3).sort((a, b) => b.total - a.total).slice(0, 8);
    passportEl.innerHTML = stamps
      .map((s) => `<span class="passport-chip"><strong>${escapeHtml(s.lang)}</strong> ${s.read}/${s.total}</span>`)
      .join('');
  }
}

function renderReadingRhythmPanel(readBooks) {
  const el = document.getElementById('editorial-reading-rhythm');
  if (!el) return;
  const allEvs = [];
  for (const b of readBooks) {
    for (const ev of b.readingEvents || []) {
      allEvs.push({ ...ev, title: b.editionTitle || b.originalTitle });
    }
  }
  allEvs.sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (allEvs.length < 2) {
    el.innerHTML = '<p class="chart-empty">Logg minst 2 leseperioder for å se leserytme og pauser.</p>';
    return;
  }

  let longestGap = 0;
  let longestGapInfo = '';
  let overlaps = 0;
  for (let i = 1; i < allEvs.length; i++) {
    const prevEnd = Date.parse(`${allEvs[i - 1].endDate}T00:00:00Z`);
    const curStart = Date.parse(`${allEvs[i].startDate}T00:00:00Z`);
    const gap = Math.round((curStart - prevEnd) / 86400000) - 1;
    if (gap < 0) overlaps++;
    if (gap > longestGap) {
      longestGap = gap;
      longestGapInfo = `${allEvs[i - 1].endDate} → ${allEvs[i].startDate}`;
    }
  }

  const recent = allEvs.slice(-6).reverse();
  el.innerHTML = `
    <div class="rhythm-kpis">
      <div class="rhythm-kpi"><strong>${allEvs.length}</strong><span>Registrerte perioder</span></div>
      <div class="rhythm-kpi"><strong>${overlaps}</strong><span>Parallelle lesinger</span></div>
      <div class="rhythm-kpi"><strong>${longestGap} d</strong><span>Lengste pause (${escapeHtml(longestGapInfo || '–')})</span></div>
    </div>
    <div class="rhythm-strip">
      ${recent
        .map(
          (ev) => `<div class="rhythm-row">
            <span class="rhythm-row__title">${escapeHtml(ev.title)}</span>
            <span class="rhythm-row__dates">${ev.startDate} → ${ev.endDate} (${ev.days} d)</span>
          </div>`
        )
        .join('')}
    </div>`;
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

export function renderHouseholdComparisonPanel(comparison, onOpenBook) {
  const wrap = document.getElementById('household-comparison-panel');
  if (!wrap || !comparison) return;
  const pct = (n) => (comparison.ownedTotal ? Math.round((n * 100) / comparison.ownedTotal) : 0);

  const favs = [...comparison.sharedReads]
    .filter((s) => s.avgRating !== null)
    .sort((a, b) => (b.avgRating - a.avgRating) || ((a.diff ?? 9) - (b.diff ?? 9)))
    .slice(0, 6);

  const diffs = [...comparison.sharedReads]
    .filter((s) => s.diff !== null && s.diff >= 0.75)
    .sort((a, b) => b.diff - a.diff)
    .slice(0, 5);

  wrap.innerHTML = `
    <div class="household-bars">
      <div class="household-bar-row">
        <span>Moumi – Thomas</span>
        <div class="bar-row__track"><div class="bar-row__fill" style="width:${pct(comparison.moumiReadOwned)}%"></div></div>
        <strong>${comparison.moumiReadOwned} / ${comparison.ownedTotal} (${pct(comparison.moumiReadOwned)}%)</strong>
      </div>
      <div class="household-bar-row">
        <span>Boubi – Emanuele</span>
        <div class="bar-row__track"><div class="bar-row__fill bar-row__fill--terra" style="width:${pct(comparison.boubiReadOwned)}%"></div></div>
        <strong>${comparison.boubiReadOwned} / ${comparison.ownedTotal} (${pct(comparison.boubiReadOwned)}%)</strong>
      </div>
      <div class="household-bar-row">
        <span>Husstanden samlet (minst én har lest)</span>
        <div class="bar-row__track"><div class="bar-row__fill" style="width:${pct(comparison.eitherReadOwned)}%;background:var(--gold)"></div></div>
        <strong>${comparison.eitherReadOwned} / ${comparison.ownedTotal} (${pct(comparison.eitherReadOwned)}%)</strong>
      </div>
    </div>
    <p class="muted" style="margin-top:10px;font-size:0.84rem">
      Dere har lest <strong>${comparison.bothReadOwned}</strong> felles bøker, og har fortsatt <strong>${comparison.untouchedByBothOwned}</strong> bøker i hylla som ingen av dere har lest ennå.
    </p>
    ${comparison.sharedReads.length ? `
      <div class="household-lists">
        <div>
          <h4 style="font-size:0.95rem;margin-bottom:6px">Felles leste bøker (${comparison.sharedReads.length})</h4>
          <div class="rhythm-strip">
            ${(favs.length ? favs : comparison.sharedReads.slice(0, 6)).map((s) => `
              <button type="button" class="rhythm-row btn-link" data-nr="${s.book.nr}" style="width:100%">
                <span class="rhythm-row__title">${escapeHtml(s.book.editionTitle || s.book.originalTitle)}</span>
                <span class="rhythm-row__dates">Moumi: ${s.moumiRating ?? '✓'} · Boubi: ${s.boubiRating ?? '✓'}</span>
              </button>
            `).join('')}
          </div>
        </div>
        ${diffs.length ? `
          <div>
            <h4 style="font-size:0.95rem;margin-bottom:6px">Størst uenighet i vurdering</h4>
            <div class="rhythm-strip">
              ${diffs.map((s) => `
                <button type="button" class="rhythm-row btn-link" data-nr="${s.book.nr}" style="width:100%">
                  <span class="rhythm-row__title">${escapeHtml(s.book.editionTitle || s.book.originalTitle)}</span>
                  <span class="rhythm-row__dates">Moumi ${s.moumiRating}★ vs Boubi ${s.boubiRating}★</span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    ` : ''}
  `;

  wrap.querySelectorAll('[data-nr]').forEach((btn) => {
    btn.addEventListener('click', () => onOpenBook && onOpenBook(Number(btn.dataset.nr)));
  });
}
