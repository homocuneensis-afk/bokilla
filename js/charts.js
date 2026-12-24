/**
 * Bokilla – Rich, theme-aware Chart.js 4.4.7 graphs (with destroy() lifecycle
 * & sparse-data empty states) + custom editorial visual components:
 * Origin Countries, Translation Bridge, 17-Shelf Exploration Map & Mood×Tempo Matrix.
 */

import { filterByScope, getShelfStats } from './insights.js';

const chartRegistry = new Map();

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

function mountChart(canvasId, config) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  if (typeof window === 'undefined' || !window.Chart) {
    const parent = canvas.parentElement;
    if (parent && !parent.querySelector('.chart-offline-note')) {
      canvas.hidden = true;
      const note = document.createElement('p');
      note.className = 'chart-offline-note';
      note.textContent = 'Krever én gangs nettilgang for å laste interaktive grafer (Chart.js).';
      parent.appendChild(note);
    }
    return null;
  }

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
    animation: { duration: 420 },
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
}

function renderTimelineChart(readBooks, pal, onFilterYear) {
  const dated = readBooks.filter((b) => b.dateRead);
  setEmptyState('chart-timeline-card', dated.length < 2, 'Trenger minst 2 leste bøker med «Dato lest» for å vise lesetidslinje.');
  if (dated.length < 2) return;

  const yearMap = new Map();
  for (const b of dated) {
    const y = b.dateRead.slice(0, 4);
    yearMap.set(y, (yearMap.get(y) || 0) + 1);
  }
  const years = [...yearMap.keys()].sort();
  const counts = years.map((y) => yearMap.get(y));

  // Monthly breakdown for most recent active year (or last 12 months)
  const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Des'];
  const latestYear = years[years.length - 1];
  const monthlyLatest = new Array(12).fill(0);
  const monthlyAllAvg = new Array(12).fill(0);
  for (const b of dated) {
    const mIdx = Number(b.dateRead.slice(5, 7)) - 1;
    if (mIdx >= 0 && mIdx < 12) {
      monthlyAllAvg[mIdx]++;
      if (b.dateRead.startsWith(latestYear)) monthlyLatest[mIdx]++;
    }
  }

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
          label: 'Trend',
          data: counts,
          borderColor: pal.terra,
          backgroundColor: pal.terra,
          tension: 0.32,
          pointRadius: 4,
          borderWidth: 2,
        },
      ],
    },
    options: opts,
  });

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
          label: 'Alle år samlet',
          data: monthlyAllAvg,
          backgroundColor: pal.accentSoft,
          borderRadius: 5,
        },
      ],
    },
    options: baseChartOptions(pal),
  });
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
  const datedKM = readBooks.filter((b) => b.dateRead && (b.gender === 'Kvinne' || b.gender === 'Mann'));
  if (datedKM.length >= 2) {
    mountChart('chart-gender-season', {
      type: 'bar',
      data: {
        labels: seasons.map((s) => s.label),
        datasets: [
          {
            label: 'Kvinne',
            data: seasons.map((s) => datedKM.filter((b) => b.gender === 'Kvinne' && s.months.includes(Number(b.dateRead.slice(5, 7)))).length),
            backgroundColor: pal.terra,
            borderRadius: 4,
          },
          {
            label: 'Mann',
            data: seasons.map((s) => datedKM.filter((b) => b.gender === 'Mann' && s.months.includes(Number(b.dateRead.slice(5, 7)))).length),
            backgroundColor: pal.accent,
            borderRadius: 4,
          },
        ],
      },
      options: baseChartOptions(pal, { stacked: true }),
    });
  }
}

function renderDecadeChart(scoped, pal, onFilterDecade) {
  const withYear = scoped.filter((b) => b.year && b.year >= 1870 && b.year <= 2030);
  setEmptyState('chart-decade-card', withYear.length < 2, 'Trenger utgivelsesår på minst 2 bøker.');
  if (withYear.length < 2) return;

  const decadeMap = new Map();
  for (const b of withYear) {
    const dec = `${Math.floor(b.year / 10) * 10}`;
    if (!decadeMap.has(dec)) decadeMap.set(dec, { read: 0, unread: 0 });
    if (b.isRead) decadeMap.get(dec).read++;
    else decadeMap.get(dec).unread++;
  }
  const labels = [...decadeMap.keys()].sort();
  mountChart('chart-decades', {
    type: 'bar',
    data: {
      labels: labels.map((d) => `${d}-årene`),
      datasets: [
        { label: 'Lest', data: labels.map((d) => decadeMap.get(d).read), backgroundColor: pal.accent, borderRadius: 4 },
        { label: 'Ulest', data: labels.map((d) => decadeMap.get(d).unread), backgroundColor: pal.accentSoft, borderRadius: 4 },
      ],
    },
    options: baseChartOptions(pal, {
      stacked: true,
      onBarClick: (lbl) => onFilterDecade && onFilterDecade(Number(lbl.slice(0, 4))),
    }),
  });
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
      ${tempos.map((t) => `<div class="matrix-head">${tempoLabel[t]}</div>`).join('')}
      ${topMoods
        .map(
          (m, ri) => `
          <div class="matrix-label">${escapeHtml(m)}</div>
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

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
